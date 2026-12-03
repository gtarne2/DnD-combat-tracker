// R113: the map side of projector moments, the kill flash and the dying heartbeat. Each screen
// draws them with local items, which only that screen sees and which never touch the shared
// scene, so the animation costs no network traffic and leaves nothing behind for the DM to
// clean up.
import OBR, { buildShape } from "./obr-sdk-3.1.0.js";
import { BEAT_MS, FLASH_MS, MOMENTS, flashFrame, heartbeatFrame } from "./moments.js";
import { MARKER, tokenCircle } from "./tokens.js";

const FRAME_MS = 50;
const WHITE = "#ffffff";
const RED = "#e0483a";

/** Flash the tokens with these item IDs. Tokens this screen can't see (hidden, or not on
 * this scene) are skipped. Resolves when the flash is over and its items are gone. */
export async function flashTokens(ids) {
  const wanted = (ids || []).filter(Boolean);
  if (!wanted.length) return;
  const tokens = (await OBR.scene.items.getItems(wanted)).filter((t) => t.visible !== false);
  if (!tokens.length) return;
  const dpi = await OBR.scene.grid.getDpi();
  const parts = [];
  for (const token of tokens) {
    const { diameter, centre, scale } = tokenCircle(token, dpi);
    const shape = (colour, fill) => buildShape()
      .width(diameter)
      .height(diameter)
      .scale({ x: scale, y: scale })
      .position(centre)
      .shapeType("CIRCLE")
      .fillColor(fill ? colour : "#000000")
      .fillOpacity(0)
      .strokeColor(colour)
      .strokeOpacity(fill ? 0 : 1)
      .strokeWidth(fill ? 0 : Math.max(6, dpi * 0.08))
      .layer("ATTACHMENT") // under fog, so a fogged token is not given away
      .zIndex(1e6)
      .locked(true)
      .disableHit(true)
      .build();
    parts.push({ disc: shape(WHITE, true), ring: shape(RED, false), scale });
  }
  await OBR.scene.local.addItems(parts.flatMap((p) => [p.disc, p.ring]));
  const byId = new Map(parts.flatMap((p) => [[p.disc.id, { part: p, disc: true }], [p.ring.id, { part: p, disc: false }]]));
  const started = performance.now();
  try {
    for (;;) {
      const t = Math.min(1, (performance.now() - started) / FLASH_MS);
      const frame = flashFrame(t);
      await OBR.scene.local.updateItems([...byId.keys()], (drafts) => {
        for (const draft of drafts) {
          const { part, disc } = byId.get(draft.id);
          if (disc) draft.style.fillOpacity = frame.disc;
          else {
            draft.style.strokeOpacity = frame.ringOpacity;
            draft.scale = { x: part.scale * frame.ringScale, y: part.scale * frame.ringScale };
          }
        }
      });
      if (t >= 1) break;
      await new Promise((resolve) => setTimeout(resolve, FRAME_MS));
    }
  } finally {
    await OBR.scene.local.deleteItems([...byId.keys()]).catch(() => {});
  }
}

// The heartbeat: a red ring on each dying player's token, beating until the token's "dying"
// veil goes (stable, healed, dead, or the fight ended). The veil itself dims the token; the DM's
// extension keeps it in step with the tracker, so every screen can follow the scene alone.
const DYING = "veil:dying";
const beats = new Map(); // token id -> { ring id, key }
let pulseOn = true;
let beatTimer = null;
let beatBusy = false;

function ringFor(token, dpi) {
  const { diameter, centre, scale } = tokenCircle(token, dpi);
  return buildShape()
    .width(diameter)
    .height(diameter)
    .scale({ x: scale, y: scale })
    .position(centre)
    .shapeType("CIRCLE")
    .fillOpacity(0)
    .strokeColor(RED)
    .strokeOpacity(0.25)
    .strokeWidth(Math.max(6, dpi * 0.07))
    .layer("ATTACHMENT")
    .zIndex(1e6)
    .locked(true)
    .disableHit(true)
    .build();
}

async function syncBeats() {
  if (beatBusy) return;
  beatBusy = true;
  try {
    let want = new Map();
    if (pulseOn) {
      const veils = await OBR.scene.items.getItems((item) => item.metadata?.[MARKER] === DYING && item.visible !== false && item.attachedTo);
      const tokens = veils.length ? await OBR.scene.items.getItems(veils.map((v) => v.attachedTo)) : [];
      want = new Map(tokens.filter((t) => t.visible !== false).map((t) => [t.id, t]));
    }
    const dpi = want.size ? await OBR.scene.grid.getDpi() : 0;
    const drop = [];
    const add = [];
    for (const [id, beat] of beats) {
      const token = want.get(id);
      const key = token && JSON.stringify([token.position, token.scale, token.image?.width, token.grid, dpi]);
      if (key === beat.key) continue;
      drop.push(beat.ring);
      beats.delete(id);
    }
    for (const [id, token] of want) {
      if (beats.has(id)) continue;
      const ring = ringFor(token, dpi);
      add.push(ring);
      beats.set(id, { ring: ring.id, scale: ring.scale.x, key: JSON.stringify([token.position, token.scale, token.image?.width, token.grid, dpi]) });
    }
    if (drop.length) await OBR.scene.local.deleteItems(drop);
    if (add.length) await OBR.scene.local.addItems(add);
    if (beats.size && !beatTimer) beatTimer = setInterval(beat, 70);
    if (!beats.size && beatTimer) {
      clearInterval(beatTimer);
      beatTimer = null;
    }
  } catch {
    // The scene may be closing; the next change tries again.
  } finally {
    beatBusy = false;
  }
}

let beating = false;
async function beat() {
  if (beating || !beats.size) return;
  beating = true;
  try {
    const frame = heartbeatFrame(performance.now() % (BEAT_MS * 1000));
    const byRing = new Map([...beats.values()].map((b) => [b.ring, b]));
    await OBR.scene.local.updateItems([...byRing.keys()], (drafts) => {
      for (const draft of drafts) {
        const base = byRing.get(draft.id).scale;
        draft.scale = { x: base * frame.scale, y: base * frame.scale };
        draft.style.strokeOpacity = frame.opacity;
      }
    });
  } catch {
    // A ring that went with its scene is cleared on the next sync.
  } finally {
    beating = false;
  }
}

/** Start following dying tokens on this screen. The DM's setting arrives in room metadata. */
export async function startHeartbeats() {
  const follow = (metadata) => {
    const next = metadata?.[MOMENTS]?.pulse !== false;
    if (next !== pulseOn) {
      pulseOn = next;
      syncBeats();
    }
  };
  follow(await OBR.room.getMetadata().catch(() => ({})));
  OBR.room.onMetadataChange(follow);
  OBR.scene.items.onChange(() => syncBeats());
  OBR.scene.onReadyChange((ready) => {
    if (!ready) beats.clear();
    syncBeats();
  });
  if (await OBR.scene.isReady().catch(() => false)) syncBeats();
}
