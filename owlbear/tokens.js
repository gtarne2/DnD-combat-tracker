// Stage O2: tracker rows as Owlbear tokens. Runs in the DM's background page only.
//
// Each token carries LINK metadata naming the tracker room and row. Metadata is visible to
// every player, so it holds IDs and the last applied reveal state, never names or stats.
// Token names are the player-facing alias even while hidden: Owlbear does not show hidden
// items to players, and the name is what they will see on reveal.
import OBR, { buildImage, buildLabel, buildShape } from "./obr-sdk-3.1.0.js";

export const LINK = "com.aurora-tracker/link";
export const MARKER = "com.aurora-tracker/marker";
const BASE = new URL(".", import.meta.url).href;
const ART_KEY = "aurora-obr-art";
const HIDDEN_NAME = "Enemy";
/** Ring markers, in the style of Owlbear's own Colored Rings extension: whose turn it is
 * (outermost) and down. Colours come from that extension's palette. */
export const TURN = "ring-turn";
export const DOWN = "ring-down";
export const BLOODIED = "ring-bloodied";
export const RINGS = [
  { kind: TURN, colour: "#ffd433", name: "Current turn" },
  { kind: BLOODIED, colour: "#ff9f1a", name: "Bloodied" },
  { kind: DOWN, colour: "#ff4d4d", name: "Down" },
];
const HP_BAR = "hp-bar";
/** R98: a dark veil over a down token, with a skull for enemies and companions. */
const VEIL = "veil:";
/** R104: the token's name, drawn by us on Owlbear's Text layer so it sits above every marker. */
const NAME = "name";
/**
 * R104: the stacking order of markers on Owlbear's Attachment layer, bottom first: the veil,
 * the rings (turn, Bloodied, Down), the HP bar, then condition badges on top. Names are on the
 * Text layer, above all of them.
 */
const Z = { veil: 0, ring: 1, track: 2, fill: 3, badge: 4 };
function markerZ(kind) {
  const text = String(kind || "");
  if (text.startsWith(VEIL)) return Z.veil;
  if (text.startsWith(CONDITION)) return Z.badge;
  if (text === HP_BAR + ":track") return Z.track;
  if (text === HP_BAR + ":fill") return Z.fill;
  if (RINGS.some((ring) => ring.kind === text)) return Z.ring;
  return null;
}

/** R91: optional token markers, off by default because the table keeps HP secret. Kept in
 * this browser: a Bloodied ring on enemies at or below half HP, and HP bars on player tokens
 * for players who share vitals. Neither shows a number. */
const MARKER_SETTINGS_KEY = "aurora-obr-token-markers";
export function loadMarkerSettings() {
  try { return { bloodied: false, hpBars: false, ...JSON.parse(localStorage.getItem(MARKER_SETTINGS_KEY) || "{}") }; }
  catch { return { bloodied: false, hpBars: false }; }
}
/** R98: the DM dashboard's Settings decide once the helper sends them; a helper without
 * them leaves the choice kept in this browser. */
export function markerSettings(table) {
  const sent = table?.markers;
  if (sent && typeof sent === "object") return { bloodied: Boolean(sent.bloodied), hpBars: Boolean(sent.hp_bars), fromDashboard: true };
  return { ...loadMarkerSettings(), fromDashboard: false };
}
export function saveMarkerSettings(settings) {
  try { localStorage.setItem(MARKER_SETTINGS_KEY, JSON.stringify(settings)); } catch {}
}
const CELLS = { tiny: 0.5, small: 1, medium: 1, large: 2, huge: 3, gargantuan: 4 };

/** Art is remembered per monster template, player or companion. */
export function artKey(row) {
  if (row.kind === "enemy") return row.template ? `template:${row.template.key}` : `enemy:${row.id}`;
  if (row.kind === "player") return `member:${row.member_id}`;
  return `companion:${row.member_id}:${row.local_id}`;
}

/** Classes with a bundled default token, by the slug in token-class-<slug>.png. */
export const CLASS_TOKENS = ["artificer", "barbarian", "bard", "blood-hunter", "cleric", "druid", "fighter", "monk", "paladin", "ranger", "rogue", "sorcerer", "warlock", "wizard"];

/** The first known class in an Aurora class field such as "Artificer (Battle Smith) / Wizard". */
export function classSlug(text) {
  const words = String(text || "").toLowerCase().replace(/[^a-z]+/g, " ");
  let best = null;
  for (const slug of CLASS_TOKENS) {
    const at = words.indexOf(slug.replace("-", " "));
    if (at >= 0 && (!best || at < best.at)) best = { slug, at };
  }
  return best?.slug || null;
}

/** A shared default for every row of the same kind: creature type for monsters, class for players. */
export function groupKey(row) {
  if (row.kind === "enemy") {
    const type = String(row.template?.type || "").trim().toLowerCase();
    return type ? `type:${type}` : null;
  }
  if (row.kind === "player") {
    const slug = classSlug(row.look?.class);
    return slug ? `class:${slug}` : null;
  }
  return null;
}

/** What Owlbear's asset picker searches for first: the creature type or class, which match its built-in art. */
export function artSearch(row) {
  if (row.kind === "enemy") return row.template?.type || row.template?.name || "";
  if (row.kind === "player") {
    const slug = classSlug(row.look?.class);
    return slug ? slug.replace("-", " ") : row.name || "";
  }
  return row.name || "";
}

/**
 * Remember art the DM picked for one row (one monster template, player or companion). R104: a
 * pick no longer becomes a default for its creature type, so a second monster of the same type
 * keeps its own art. `portrait` marks a pick that is the player's uploaded portrait.
 */
export function chooseArt(row, download, portrait = null) {
  saveArt(artKey(row), download, portrait);
}

/**
 * The art a row's token should have, best first: the DM's pick for this row (which may be the
 * player's uploaded portrait), the bundled class icon, a placeholder. Owlbear refuses inline
 * images, so a player's portrait reaches the map only through Owlbear's own upload (R104).
 */
export function artFor(row, art = loadArt()) {
  if (art[artKey(row)]) return art[artKey(row)];
  const group = groupKey(row);
  if (row.kind === "player" && group) return placeholder(group.slice("class:".length), `token-class-`);
  // R98: the enemy default has its own name, so tokens still showing the old art pick it up.
  return placeholder(row.kind === "enemy" ? "monster" : row.kind);
}

/**
 * R104: whether the player's portrait should be offered for upload: they share one, and the
 * DM has not already put this same portrait on their token.
 */
export function portraitWaiting(row, art = loadArt()) {
  if (row.kind !== "player" || !row.look?.portrait) return false;
  return art[artKey(row)]?.portrait !== artTag(row.look.portrait);
}

/** The portrait as a file for Owlbear's upload, and the name to find it by in the picker. */
export function portraitFile(row) {
  const url = String(row.look?.portrait || "");
  const match = /^data:(image\/(png|jpeg|webp));base64,(.*)$/.exec(url);
  if (!match) return null;
  const bytes = Uint8Array.from(atob(match[3]), (c) => c.charCodeAt(0));
  const name = `${row.name || "Player"} portrait`;
  return { name, file: new File([bytes], `${name}.${match[2] === "jpeg" ? "jpg" : match[2]}`, { type: match[1] }) };
}

/** A short fingerprint of an image URL, kept in token metadata to notice art changes. */
export function artTag(url) {
  let hash = 5381;
  for (let i = 0; i < url.length; i += 1) hash = ((hash * 33) ^ url.charCodeAt(i)) >>> 0;
  return `${url.length.toString(36)}-${hash.toString(36)}`;
}

export function loadArt() {
  try { return JSON.parse(localStorage.getItem(ART_KEY) || "{}"); } catch { return {}; }
}

export function saveArt(key, download, portrait = null) {
  const art = loadArt();
  if (download) {
    art[key] = { image: download.image, grid: download.grid, scale: download.scale, ...(portrait ? { portrait } : {}) };
  } else {
    delete art[key];
  }
  try { localStorage.setItem(ART_KEY, JSON.stringify(art)); } catch {}
}

/** Grid cells across for a creature size such as "Large". Unknown sizes are one cell. */
export function cellsFor(size) {
  return CELLS[String(size || "").trim().toLowerCase()] || 1;
}

/** The name players see on a token once it is visible. */
export function publicName(row) {
  if (row.kind === "enemy") return row.name || HIDDEN_NAME;
  return row.name || "Unknown";
}

function textFor(name) {
  return { plainText: name, richText: [{ type: "paragraph", children: [{ text: name }] }] };
}

function placeholder(kind, prefix = "token-") {
  return {
    image: { url: `${BASE}${prefix}${kind}.png`, mime: "image/png", width: 256, height: 256 },
    grid: { dpi: 256, offset: { x: 128, y: 128 } },
    scale: { x: 1, y: 1 },
  };
}

function buildToken(row, room, position, art, forceHidden = false, kept = null) {
  const usual = artFor(row, art);
  // R109: a prepared fight's token comes back with the picture and size it had when saved.
  const chosen = kept || usual;
  const cells = row.kind === "enemy" && !kept ? cellsFor(row.template?.size) : 1;
  const base = chosen.scale || { x: 1, y: 1 };
  const name = publicName(row);
  const hidden = row.kind === "enemy" && (forceHidden || !row.revealed);
  // A kept picture that isn't the row's usual art is marked as the DM's own, so syncArt leaves it.
  const tag = chosen.image.url === usual.image.url ? artTag(chosen.image.url) : "kept";
  const built = buildImage(chosen.image, chosen.grid)
    .name(name)
    // R104: the name is our own label above the markers (syncNames), not Owlbear's, which
    // draws under every attachment.
    .plainText("")
    .textItemType("LABEL")
    .position(position)
    .scale({ x: base.x * cells, y: base.y * cells })
    .layer("CHARACTER")
    .visible(!hidden)
    .locked(false)
    .rotation(kept?.rotation || 0)
    .metadata({ [LINK]: { room, row: row.id, kind: row.kind, created: true, revealed: !hidden, art: tag } })
    .build();
  return built;
}

// R109: each Owlbear scene gets our own tag in its metadata, so a saved token spot is only
// used on the map it was saved on.
export const SCENE = "com.aurora-tracker/scene";
export async function sceneTag(create = false) {
  if (!(await OBR.scene.isReady())) return null;
  const tag = (await OBR.scene.getMetadata())?.[SCENE]?.tag;
  if (typeof tag === "string" && /^[A-Za-z0-9-]{1,64}$/.test(tag)) return tag;
  if (!create) return null;
  const fresh = crypto.randomUUID();
  await OBR.scene.setMetadata({ [SCENE]: { tag: fresh } });
  return fresh;
}

/** The picture a saved spot keeps, in the shape artFor returns, or null. */
function keptArt(spot) {
  const art = spot?.art;
  if (!art) return null;
  return {
    image: { url: art.url, mime: art.mime, width: art.width, height: art.height },
    grid: { dpi: art.dpi, offset: { x: art.offset_x, y: art.offset_y } },
    scale: { x: art.scale_x, y: art.scale_y },
    rotation: art.rotation || 0,
  };
}

/** Where each linked enemy token stands now, and its picture, for the helper (R109). */
export async function tokenSpots(table, scene) {
  if (!scene) return [];
  const enemies = new Set(table.encounter.rows.filter((row) => row.kind === "enemy").map((row) => row.id));
  const items = await OBR.scene.items.getItems((item) => item.type === "IMAGE" && Boolean(linkOf(item, table.room_id)));
  const spots = [];
  for (const item of items) {
    const row = linkOf(item, table.room_id).row;
    if (!enemies.has(row)) continue;
    const spot = { x: item.position.x, y: item.position.y, scene };
    const image = item.image;
    if (image && /^https:\/\//.test(image.url) && image.url.length <= 2048) {
      spot.art = {
        url: image.url, mime: image.mime, width: image.width, height: image.height,
        dpi: item.grid.dpi, offset_x: item.grid.offset.x, offset_y: item.grid.offset.y,
        scale_x: item.scale.x, scale_y: item.scale.y, rotation: item.rotation || 0,
      };
    }
    spots.push({ row, spot });
  }
  return spots;
}

export function linkOf(item, room) {
  const link = item.metadata?.[LINK];
  return link && link.room === room ? link : null;
}

/** Linked token IDs by row ID, for the popover. */
export async function linkedRows(room) {
  const items = await OBR.scene.items.getItems((item) => Boolean(item.metadata?.[LINK]));
  const map = {};
  for (const item of items) {
    const link = linkOf(item, room);
    if (link) map[link.row] = item.id;
  }
  return map;
}

/** The owner's token for a companion row, when it is on the map. */
async function ownerToken(table, row, onMap) {
  if (row.kind !== "companion") return null;
  const owner = table.encounter.rows.find((r) => r.kind === "player" && r.member_id === row.member_id);
  const id = owner && onMap[owner.id];
  return id ? (await OBR.scene.items.getItems([id]))[0] || null : null;
}

// Cells around a token, nearest first: right, left, below, above, then the diagonals.
const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];

/**
 * Put tokens for the given rows on the map. A companion goes in a free cell beside its owner's
 * token when that token is on the map; the rest go in a row of cells around the DM's view centre.
 */
export async function addTokens(table, rowIds, { hidden = false, near = null, scene = null } = {}) {
  if (!(await OBR.scene.isReady())) throw new Error("Open a scene in Owlbear first.");
  const room = table.room_id;
  const onMap = await linkedRows(room);
  // R111: a lair's turn has no token.
  const rows = table.encounter.rows.filter((row) => rowIds.includes(row.id) && !onMap[row.id] && row.kind !== "lair");
  if (!rows.length) return 0;
  const dpi = await OBR.scene.grid.getDpi();
  const art = loadArt();
  const items = [];
  const loose = [];
  // Spots already taken by a character token or one placed in this call.
  const characters = await OBR.scene.items.getItems((item) => item.layer === "CHARACTER");
  const taken = characters.map((item) => item.position);
  const free = (spot) => !taken.some((p) => Math.abs(p.x - spot.x) < dpi / 2 && Math.abs(p.y - spot.y) < dpi / 2);
  for (const row of rows) {
    // R109: a loaded prepared fight puts the token back where it stood, on the same map.
    if (row.spot && scene && row.spot.scene === scene) {
      const spot = { x: row.spot.x, y: row.spot.y };
      taken.push(spot);
      items.push(buildToken(row, room, spot, art, hidden, keptArt(row.spot)));
      continue;
    }
    const owner = await ownerToken(table, row, onMap);
    if (!owner) {
      loose.push(row);
      continue;
    }
    let spot = null;
    for (const [dx, dy] of AROUND) {
      const at = await OBR.scene.grid.snapPosition({ x: owner.position.x + dx * dpi, y: owner.position.y + dy * dpi }, 1, false, true);
      if (free(at)) { spot = at; break; }
    }
    spot ||= await OBR.scene.grid.snapPosition({ x: owner.position.x + dpi, y: owner.position.y }, 1, false, true);
    taken.push(spot);
    items.push(buildToken(row, room, spot, art, hidden));
  }
  if (loose.length) {
    const width = await OBR.viewport.getWidth();
    const height = await OBR.viewport.getHeight();
    // Beside a given token (one square to its right), or in the middle of the DM's view.
    const centre = near ? { x: near.x + dpi, y: near.y } : await OBR.viewport.inverseTransformPoint({ x: width / 2, y: height / 2 });
    const sizes = loose.map((row) => (row.kind === "enemy" ? cellsFor(row.template?.size) : 1));
    const span = sizes.reduce((sum, cells) => sum + Math.max(1, cells), 0) * dpi;
    let x = centre.x - span / 2;
    for (const [index, row] of loose.entries()) {
      const cells = Math.max(1, sizes[index]);
      const odd = cells % 2 === 1;
      const spot = await OBR.scene.grid.snapPosition({ x: x + (cells * dpi) / 2, y: centre.y }, 1, !odd, odd);
      items.push(buildToken(row, room, spot, art, hidden));
      x += cells * dpi;
    }
  }
  await OBR.scene.items.addItems(items);
  return items.length;
}

/** Remove the tokens this extension created for the rows; unlink the DM's own tokens. */
export async function removeTokens(room, rowIds) {
  const items = await OBR.scene.items.getItems((item) => {
    const link = linkOf(item, room);
    return Boolean(link && rowIds.includes(link.row));
  });
  await unlinkOrDelete(items, room);
}

async function unlinkOrDelete(items, room) {
  const created = items.filter((item) => linkOf(item, room)?.created).map((item) => item.id);
  const adopted = items.filter((item) => !linkOf(item, room)?.created).map((item) => item.id);
  if (created.length) {
    const markers = await markersFor(created);
    await OBR.scene.items.deleteItems([...created, ...markers.map((m) => m.id)]);
  }
  if (adopted.length) {
    const markers = await markersFor(adopted);
    if (markers.length) await OBR.scene.items.deleteItems(markers.map((m) => m.id));
    await OBR.scene.items.updateItems(adopted, (drafts) => {
      for (const draft of drafts) {
        // R104: give back the Owlbear label the token had before we drew its name.
        const label = draft.metadata[LINK]?.label;
        if (label && draft.text && !draft.text.plainText) Object.assign(draft.text, textFor(label));
        delete draft.metadata[LINK];
      }
    });
  }
}

/** Link a token the DM already placed to a tracker row. A hidden enemy's token is hidden. */
export async function linkToken(itemId, room, row) {
  const revealed = row.kind !== "enemy" || Boolean(row.revealed);
  await OBR.scene.items.updateItems([itemId], (drafts) => {
    for (const draft of drafts) {
      // R104: the token's own label moves into our name marker, above the rings and badges.
      const label = draft.text?.plainText || draft.name || "";
      draft.metadata[LINK] = { room, row: row.id, kind: row.kind, created: false, revealed, ...(label ? { label } : {}) };
      if (draft.text?.plainText) Object.assign(draft.text, textFor(""));
      if (row.kind === "enemy") draft.visible = revealed;
    }
  });
}

/**
 * Link each tracker player's own token without a click: an unlinked character token created
 * by the Owlbear player matched to that tracker player. Skipped when there are several.
 */
export async function adoptPlayerTokens(table, matches) {
  if (!(await OBR.scene.isReady())) return 0;
  const room = table.room_id;
  const onMap = await linkedRows(room);
  const waiting = table.encounter.rows.filter((row) => row.kind === "player" && !onMap[row.id]);
  if (!waiting.length) return 0;
  const free = await OBR.scene.items.getItems((item) => item.layer === "CHARACTER" && !item.metadata?.[LINK]);
  let linked = 0;
  for (const row of waiting) {
    const owners = Object.keys(matches).filter((player) => matches[player] === row.member_id);
    const mine = free.filter((item) => owners.includes(item.createdUserId));
    if (mine.length !== 1) continue;
    await linkToken(mine[0].id, room, row);
    free.splice(free.indexOf(mine[0]), 1);
    linked += 1;
  }
  return linked;
}

export async function unlinkToken(itemId, room) {
  const items = await OBR.scene.items.getItems([itemId]);
  const adopted = items.map((item) => ({ ...item, metadata: { ...item.metadata, [LINK]: { ...item.metadata[LINK], created: false } } }));
  await unlinkOrDelete(adopted, room);
}

async function markersFor(ids) {
  return OBR.scene.items.getItems((item) => item.metadata?.[MARKER] && ids.includes(item.attachedTo));
}

/**
 * Bring linked tokens in line with the tracker: names and visibility follow reveals, a
 * removed row loses its token (or its link, for a token the DM placed), and a downed enemy
 * gets a small badge attached to it.
 */
export async function syncTokens(table) {
  if (!(await OBR.scene.isReady())) return;
  const room = table.room_id;
  const rows = new Map(table.encounter.rows.map((row) => [row.id, row]));
  const linked = await OBR.scene.items.getItems((item) => Boolean(linkOf(item, room)));
  if (!linked.length) return;

  const gone = linked.filter((item) => !rows.has(linkOf(item, room).row));
  if (gone.length) await unlinkOrDelete(gone, room);

  await syncArt(linked, rows, room);

  const changes = [];
  for (const item of linked) {
    const link = linkOf(item, room);
    const row = rows.get(link.row);
    if (!row) continue;
    const revealed = row.kind !== "enemy" || Boolean(row.revealed);
    const name = publicName(row);
    const rename = link.created && item.name !== name;
    if (rename || link.revealed !== revealed) changes.push({ id: item.id, name, revealed, rename, reveal: link.revealed !== revealed });
  }
  if (changes.length) {
    const byId = new Map(changes.map((change) => [change.id, change]));
    await OBR.scene.items.updateItems(changes.map((change) => change.id), (drafts) => {
      for (const draft of drafts) {
        const change = byId.get(draft.id);
        if (change.rename || (change.reveal && draft.metadata[LINK].created)) draft.name = change.name;
        // Reveal and hide follow the tracker for every linked token, placed or adopted.
        if (change.reveal) draft.visible = change.revealed;
        draft.metadata[LINK] = { ...draft.metadata[LINK], revealed: change.revealed };
      }
    });
  }

  // Read the tokens again: the updates above may have changed their visibility.
  const kept = await OBR.scene.items.getItems(linked.filter((item) => rows.has(linkOf(item, room).row)).map((item) => item.id));
  const settings = markerSettings(table);
  await syncRings(kept, rows, room, table.encounter, settings);
  await syncVeils(kept, rows, room);
  await syncConditions(kept, rows, room);
  await syncHpBars(kept, rows, room, settings);
  await syncNames(await OBR.scene.items.getItems(kept.map((item) => item.id)), rows, room);
  await orderMarkers(kept);
}

/** R104: put markers in their stacking order, including ones drawn by older versions. */
async function orderMarkers(tokens) {
  const markers = await markersFor(tokens.map((t) => t.id));
  const wrong = markers.filter((m) => markerZ(m.metadata[MARKER]) !== null && m.zIndex !== markerZ(m.metadata[MARKER]));
  if (!wrong.length) return;
  await OBR.scene.items.updateItems(wrong.map((m) => m.id), (drafts) => {
    for (const draft of drafts) draft.zIndex = markerZ(draft.metadata[MARKER]);
  });
}

/** Name label size in scene units, so it reads the same on any grid. */
function labelMetrics(dpi) {
  // R104: big enough to read on a projector.
  const fontSize = dpi * 0.21;
  const padding = dpi * 0.04;
  return { fontSize, padding, height: fontSize * 1.5 + padding * 2 };
}

/**
 * R104: a long name wraps onto more lines rather than spreading over the next token. Returns
 * the label width to set (null for one line) and how many lines it takes, roughly.
 */
function labelWrap(text, size, dpi) {
  const m = labelMetrics(dpi);
  const width = Math.max(size, dpi) * 1.6;
  const perLine = Math.max(6, Math.floor((width - m.padding * 2) / (m.fontSize * 0.56)));
  if (String(text).length <= perLine) return { width: null, lines: 1 };
  let lines = 1;
  let used = 0;
  for (const word of String(text).split(/\s+/)) {
    const need = (used ? 1 : 0) + word.length;
    if (used && used + need > perLine) { lines += 1; used = word.length; } else used += need;
  }
  return { width, lines };
}

/** The name a linked token shows: the tracker's for tokens we placed, the token's own otherwise. */
function nameFor(token, row, room) {
  const link = linkOf(token, room);
  return link.created ? publicName(row) : (link.label || token.name || publicName(row));
}

function buildName(token, text, dpi) {
  const { centre, size } = tokenFrame(token, dpi);
  const m = labelMetrics(dpi);
  const wrap = labelWrap(text, size, dpi);
  let label = buildLabel();
  if (wrap.width) label = label.width(wrap.width);
  return label
    .plainText(text)
    .fontSize(m.fontSize)
    .padding(m.padding)
    .fontWeight(700)
    .backgroundColor("#1b1f27")
    .backgroundOpacity(0.85)
    // The pointer points up at the token, so the label hangs down across its bottom edge.
    .pointerDirection("UP")
    .pointerWidth(0)
    .pointerHeight(0)
    .position({ x: centre.x, y: centre.y + size / 2 - m.height / 2 })
    .attachedTo(token.id)
    .layer("TEXT")
    .locked(true)
    .disableHit(true)
    .name(text)
    .visible(token.visible)
    .metadata({ [MARKER]: NAME, [MARKER + "/text"]: text })
    .build();
}

/**
 * R104: every linked token's name is our label on the Text layer, above the rings, veil, HP bar
 * and badges, which Owlbear would otherwise draw over its own label. A name typed into Owlbear
 * later is taken into the label: the tracker's name for tokens we placed, the typed one for
 * tokens the DM or a player placed.
 */
async function syncNames(tokens, rows, room) {
  const typed = tokens.filter((token) => token.text?.plainText);
  if (typed.length) {
    const labels = new Map(typed.map((token) => [token.id, token.text.plainText]));
    await OBR.scene.items.updateItems(typed.map((token) => token.id), (drafts) => {
      for (const draft of drafts) {
        if (!draft.metadata[LINK].created) draft.metadata[LINK] = { ...draft.metadata[LINK], label: labels.get(draft.id) };
        Object.assign(draft.text, textFor(""));
      }
    });
    for (const token of typed) if (!linkOf(token, room).created) token.metadata[LINK] = { ...token.metadata[LINK], label: labels.get(token.id) };
  }
  const markers = (await markersFor(tokens.map((t) => t.id))).filter((m) => m.metadata[MARKER] === NAME);
  const dpi = await OBR.scene.grid.getDpi();
  const add = [];
  const remove = [];
  for (const token of tokens) {
    const text = nameFor(token, rows.get(linkOf(token, room).row), room);
    const mine = markers.filter((m) => m.attachedTo === token.id);
    const keep = mine.length === 1 && mine[0].metadata[MARKER + "/text"] === text && mine[0].visible === token.visible;
    if (keep) continue;
    remove.push(...mine.map((m) => m.id));
    if (text) add.push(buildName(token, text, dpi));
  }
  if (remove.length) await OBR.scene.items.deleteItems(remove);
  if (add.length) await OBR.scene.items.addItems(add);
}

// Condition markers are our own colour-coded badges on the token's rim (R98, R104). Owlbear's
// own Attachments used to be offered too, but they cover the whole token and stack on top of
// each other, so they were dropped.
const CONDITION = "condition:";

export function conditionKey(name) {
  return String(name || "").trim().toLowerCase().replace(/\s*\(.*\)\s*$/, "").replace(/\s+\d+$/, "");
}

/** R98: conditions with a bundled badge (owlbear/condition-<key>.png, from
 * tools/build-token-markers.cjs). Any other condition gets condition-other.png. */
export const CONDITION_BADGES = ["blinded", "charmed", "concentration", "deafened", "exhaustion", "frightened", "grappled", "incapacitated", "invisible", "paralyzed", "petrified", "poisoned", "prone", "restrained", "stunned", "unconscious"];
// R104: sized to read on a projector across the room.
const BADGE_SIZE = 0.5; // of one cell
// Badges sit on the token's rim, 60 degrees apart so the bigger badges don't overlap: top right,
// top, top left, then the lower sides. The bottom stays clear for the name.
const BADGE_ANGLES = [-30, -90, -150, 30, 150];

function badgeKey(key) {
  return CONDITION_BADGES.includes(key) ? key : "other";
}

/** The token's centre and its size in scene units, from its image, grid offset and scale. */
function tokenFrame(token, dpi) {
  const dpiScale = dpi / (token.grid?.dpi || dpi);
  const width = (token.image?.width || dpi) * dpiScale;
  const height = (token.image?.height || dpi) * dpiScale;
  const offsetX = token.grid?.offset && token.image?.width ? (token.grid.offset.x / token.image.width) * width : width / 2;
  const offsetY = token.grid?.offset && token.image?.height ? (token.grid.offset.y / token.image.height) * height : height / 2;
  const size = Math.min(width, height) * Math.abs(token.scale?.x || 1);
  return { centre: { x: token.position.x - offsetX + width / 2, y: token.position.y - offsetY + height / 2 }, size };
}

function buildBadge(token, key, slot, dpi) {
  const { centre, size } = tokenFrame(token, dpi);
  const angle = (BADGE_ANGLES[slot % BADGE_ANGLES.length] * Math.PI) / 180;
  const reach = (size / 2) * (slot < BADGE_ANGLES.length ? 1 : 0.4);
  const pixels = 128;
  return buildImage(
    { url: `${BASE}condition-${badgeKey(key)}.png`, mime: "image/png", width: pixels, height: pixels },
    { dpi: pixels / BADGE_SIZE, offset: { x: pixels / 2, y: pixels / 2 } },
  )
    .position({ x: centre.x + Math.cos(angle) * reach, y: centre.y + Math.sin(angle) * reach })
    .scale({ x: Math.max(1, size / dpi), y: Math.max(1, size / dpi) })
    .attachedTo(token.id)
    .layer("ATTACHMENT")
    .locked(true)
    .disableHit(true)
    .name(key)
    .zIndex(Z.badge)
    .visible(token.visible)
    .metadata({ [MARKER]: CONDITION + key, [MARKER + "/badge"]: slot })
    .build();
}

/** Conditions a row's token shows: every one on an enemy, and the rules conditions a player's
 * sheet shares (R104), so buffs such as Bless don't pile up as badges. */
function tokenConditions(row) {
  const keys = (row.conditions || []).map(conditionKey).filter(Boolean);
  const shown = row.kind === "enemy" ? keys : row.kind === "player" ? keys.filter((key) => key !== "concentration" && CONDITION_BADGES.includes(key)) : [];
  return [...new Set(shown)];
}

/**
 * Tokens carry a small colour-coded badge on the rim for each condition (R98, R104), so a
 * condition shows the moment it is added.
 */
async function syncConditions(tokens, rows, room) {
  const markers = (await markersFor(tokens.map((t) => t.id))).filter((m) => String(m.metadata[MARKER]).startsWith(CONDITION));
  const dpi = await OBR.scene.grid.getDpi();
  const add = [];
  const remove = [];
  const show = [];
  for (const token of tokens) {
    const row = rows.get(linkOf(token, room).row);
    // Badges take rim slots in the order the conditions were added.
    const keys = tokenConditions(row);
    const wanted = new Map(keys.map((key, slot) => [key, slot]));
    const mine = markers.filter((m) => m.attachedTo === token.id);
    for (const marker of mine) {
      const key = marker.metadata[MARKER].slice(CONDITION.length);
      const slot = marker.metadata[MARKER + "/badge"];
      const current = wanted.has(key) && slot === wanted.get(key)
        && mine.find((m) => m.metadata[MARKER] === marker.metadata[MARKER]) === marker;
      if (!current) {
        remove.push(marker.id);
        continue;
      }
      if (marker.visible !== token.visible) show.push({ id: marker.id, visible: token.visible });
      wanted.delete(key);
    }
    for (const [key, slot] of wanted) add.push(buildBadge(token, key, slot, dpi));
  }
  if (remove.length) await OBR.scene.items.deleteItems(remove);
  if (show.length) {
    const byId = new Map(show.map((s) => [s.id, s.visible]));
    await OBR.scene.items.updateItems(show.map((s) => s.id), (drafts) => {
      for (const draft of drafts) draft.visible = byId.get(draft.id);
    });
  }
  if (add.length) await OBR.scene.items.addItems(add);
}

function applyArt(draft, row, chosen) {
  const cells = row.kind === "enemy" ? cellsFor(row.template?.size) : 1;
  const base = chosen.scale || { x: 1, y: 1 };
  draft.image = { ...chosen.image };
  draft.grid = { ...chosen.grid };
  draft.scale = { x: base.x * cells, y: base.y * cells };
  draft.metadata[LINK] = { ...draft.metadata[LINK], art: artTag(chosen.image.url) };
}

/**
 * Tokens this extension placed follow art changes: a new pick in the popover, a player's new
 * portrait, or a new class or type default. A token whose image was replaced in Owlbear itself
 * (its image no longer matches the art we last set) is left as the DM made it.
 */
async function syncArt(linked, rows, room) {
  const art = loadArt();
  const stale = [];
  for (const item of linked) {
    const link = linkOf(item, room);
    const row = rows.get(link.row);
    if (!row || !link.created || !item.image?.url) continue;
    const ours = !link.art || link.art === artTag(item.image.url);
    const chosen = artFor(row, art);
    if (ours && artTag(chosen.image.url) !== artTag(item.image.url)) stale.push({ id: item.id, row, chosen });
  }
  if (!stale.length) return;
  const byId = new Map(stale.map((s) => [s.id, s]));
  await OBR.scene.items.updateItems(stale.map((s) => s.id), (drafts) => {
    for (const draft of drafts) applyArt(draft, byId.get(draft.id).row, byId.get(draft.id).chosen);
  });
}

/** Put the art the DM just picked on that row's token now, even on a token the DM placed. */
export async function applyPickedArt(table, rowId) {
  const room = table.room_id;
  const row = table.encounter.rows.find((r) => r.id === rowId);
  const id = row && (await linkedRows(room))[row.id];
  if (!id) return false;
  const chosen = artFor(row);
  await OBR.scene.items.updateItems([id], (drafts) => {
    for (const draft of drafts) if (draft.type === "IMAGE") applyArt(draft, row, chosen);
  });
  return true;
}

/** The circle a token fills on the map: its centre and unscaled diameter in scene units, and
 * the token's own scale. Rings and the kill flash (R113) are drawn on it. */
export function tokenCircle(token, dpi) {
  const dpiScale = dpi / (token.grid?.dpi || dpi);
  const width = (token.image?.width || dpi) * dpiScale;
  const height = (token.image?.height || dpi) * dpiScale;
  const offsetX = token.grid?.offset && token.image?.width ? (token.grid.offset.x / token.image.width) * width : width / 2;
  const offsetY = token.grid?.offset && token.image?.height ? (token.grid.offset.y / token.image.height) * height : height / 2;
  return {
    diameter: Math.min(width, height),
    centre: { x: token.position.x - offsetX + width / 2, y: token.position.y - offsetY + height / 2 },
    scale: Math.abs(token.scale?.x || 1),
  };
}

// One ring per state, concentric and 10% smaller each, centred on the token's grid footprint.
function buildRing(token, ring, index, dpi) {
  const { diameter, centre, scale: size } = tokenCircle(token, dpi);
  const scale = size * (1 - index * 0.1);
  return buildShape()
    .width(diameter)
    .height(diameter)
    .scale({ x: scale, y: scale })
    .position(centre)
    .fillOpacity(0)
    .strokeColor(ring.colour)
    .strokeOpacity(1)
    .strokeWidth(Math.max(5, dpi * 0.06)) // R104: thick enough for a projector
    .shapeType("CIRCLE")
    .attachedTo(token.id)
    .locked(true)
    .name(ring.name)
    .metadata({ [MARKER]: ring.kind })
    .layer("ATTACHMENT")
    .zIndex(Z.ring) // under the HP bar and condition badges (R104)
    .disableHit(true)
    .visible(token.visible)
    .build();
}

/** Rings follow the tracker: the current turn while the encounter runs, and down rows. */
async function syncRings(tokens, rows, room, encounter, settings = loadMarkerSettings()) {
  const ids = tokens.map((item) => item.id);
  const markers = await markersFor(ids);
  // Older versions drew a text label or a skull badge. Those go.
  const known = new Set(RINGS.map((ring) => ring.kind));
  const stale = markers.filter((marker) => !known.has(marker.metadata[MARKER])
    && ![CONDITION, HP_BAR, VEIL, NAME].some((prefix) => String(marker.metadata[MARKER]).startsWith(prefix)));
  const dpi = await OBR.scene.grid.getDpi();
  const add = [];
  const remove = stale.map((marker) => marker.id);
  const restyle = [];
  for (const token of tokens) {
    const row = rows.get(linkOf(token, room).row);
    const wanted = RINGS.filter((ring) => (ring.kind === TURN ? encounter.running && encounter.current === row.id
      : ring.kind === BLOODIED ? settings.bloodied && row.kind === "enemy" && Boolean(row.bloodied) && !row.down
      : Boolean(row.down)));
    const mine = markers.filter((marker) => marker.attachedTo === token.id && known.has(marker.metadata[MARKER]));
    for (const marker of mine) if (!wanted.some((ring) => ring.kind === marker.metadata[MARKER])) remove.push(marker.id);
    wanted.forEach((ring, index) => {
      const have = mine.filter((marker) => marker.metadata[MARKER] === ring.kind);
      if (!have.length) {
        add.push(buildRing(token, ring, index, dpi));
        return;
      }
      const scale = Math.abs(token.scale?.x || 1) * (1 - index * 0.1);
      for (const [n, marker] of have.entries()) {
        if (n > 0) remove.push(marker.id);
        else if (marker.visible !== token.visible || Math.abs((marker.scale?.x || 0) - scale) > 1e-6) restyle.push({ id: marker.id, visible: token.visible, scale });
      }
    });
  }
  if (remove.length) await OBR.scene.items.deleteItems(remove);
  if (restyle.length) {
    const byId = new Map(restyle.map((r) => [r.id, r]));
    // A ring shows only when its token does, and keeps its place in the stack.
    await OBR.scene.items.updateItems(restyle.map((r) => r.id), (drafts) => {
      for (const draft of drafts) {
        const change = byId.get(draft.id);
        draft.visible = change.visible;
        draft.scale = { x: change.scale, y: change.scale };
      }
    });
  }
  if (add.length) await OBR.scene.items.addItems(add);
}

// R98: a down token is veiled so it reads at a glance even under a red ring: a skull for a
// defeated enemy or companion. R104: a player at 0 HP is dying (a red veil with a faltering
// heart) or stable (a calm blue veil with a whole heart), and a dead player gets the skull.
const VEIL_NAMES = { down: "Down", dying: "Dying", stable: "Stable" };
export function veilKind(row) {
  if (!row.down) return null;
  if (row.kind !== "player" || row.dead) return "down";
  return row.stable ? "stable" : "dying";
}

function buildVeil(token, kind, dpi) {
  const { centre, size } = tokenFrame(token, dpi);
  const pixels = 256;
  return buildImage(
    { url: `${BASE}token-${kind}.png`, mime: "image/png", width: pixels, height: pixels },
    { dpi: pixels, offset: { x: pixels / 2, y: pixels / 2 } },
  )
    .position(centre)
    .scale({ x: size / dpi, y: size / dpi })
    .attachedTo(token.id)
    .layer("ATTACHMENT")
    .locked(true)
    .disableHit(true)
    .name(VEIL_NAMES[kind])
    .zIndex(Z.veil) // under the rings and condition badges, over the token's own layer
    .visible(token.visible)
    .metadata({ [MARKER]: VEIL + kind })
    .build();
}

async function syncVeils(tokens, rows, room) {
  const markers = (await markersFor(tokens.map((t) => t.id))).filter((m) => String(m.metadata[MARKER]).startsWith(VEIL));
  const dpi = await OBR.scene.grid.getDpi();
  const add = [];
  const remove = [];
  const show = [];
  for (const token of tokens) {
    const row = rows.get(linkOf(token, room).row);
    const kind = veilKind(row);
    const mine = markers.filter((m) => m.attachedTo === token.id);
    for (const [n, marker] of mine.entries()) {
      if (!kind || n > 0 || marker.metadata[MARKER] !== VEIL + kind) remove.push(marker.id);
      else if (marker.visible !== token.visible) show.push(marker.id);
    }
    if (kind && !mine.some((m, n) => n === 0 && m.metadata[MARKER] === VEIL + kind)) add.push(buildVeil(token, kind, dpi));
  }
  if (remove.length) await OBR.scene.items.deleteItems(remove);
  if (show.length) {
    const visible = new Map(tokens.map((t) => [t.id, t.visible]));
    await OBR.scene.items.updateItems(show, (drafts) => {
      for (const draft of drafts) draft.visible = visible.get(draft.attachedTo);
    });
  }
  if (add.length) await OBR.scene.items.addItems(add);
}

// R91: an HP bar under a player's token: a dark track and a coloured fill, no numbers.
function hpColour(fraction) {
  return fraction > 0.5 ? "#4cc26a" : fraction > 0.25 ? "#f0b429" : "#ff4d4d";
}
function buildHpBar(token, fraction, part, dpi, name = "") {
  const dpiScale = dpi / (token.grid?.dpi || dpi);
  const width = (token.image?.width || dpi) * dpiScale;
  const height = (token.image?.height || dpi) * dpiScale;
  const offsetX = token.grid?.offset && token.image?.width ? (token.grid.offset.x / token.image.width) * width : width / 2;
  const offsetY = token.grid?.offset && token.image?.height ? (token.grid.offset.y / token.image.height) * height : height / 2;
  const size = Math.min(width, height) * Math.abs(token.scale?.x || 1);
  const centre = { x: token.position.x - offsetX + width / 2, y: token.position.y - offsetY + height / 2 };
  const barWidth = size * 0.8;
  const barHeight = Math.max(8, size * 0.12);
  const fill = part === "fill";
  // R104: below the name label, which hangs across the token's bottom edge, so neither hides the other.
  const m = labelMetrics(dpi);
  const lines = labelWrap(name, size, dpi).lines;
  const below = m.height / 2 + (lines - 1) * m.fontSize * 1.5 + barHeight * 0.3;
  return buildShape()
    .width(fill ? Math.max(1, barWidth * fraction) : barWidth)
    .height(barHeight)
    .position({ x: centre.x - barWidth / 2, y: centre.y + size / 2 + below })
    .fillColor(fill ? hpColour(fraction) : "#1b1f27")
    .fillOpacity(fill ? 1 : 0.85)
    .strokeColor("#000000")
    .strokeOpacity(fill ? 0 : 0.6)
    .strokeWidth(fill ? 0 : 2)
    .shapeType("RECTANGLE")
    .attachedTo(token.id)
    .locked(true)
    .name(fill ? "HP" : "HP track")
    .metadata({ [MARKER]: HP_BAR + ":" + part, [MARKER + "/fraction"]: fraction })
    .layer("ATTACHMENT")
    .zIndex(fill ? Z.fill : Z.track)
    .disableHit(true)
    .visible(token.visible)
    .build();
}

async function syncHpBars(tokens, rows, room, settings) {
  const markers = (await markersFor(tokens.map((t) => t.id))).filter((m) => String(m.metadata[MARKER]).startsWith(HP_BAR));
  const dpi = await OBR.scene.grid.getDpi();
  const add = [];
  const remove = [];
  for (const token of tokens) {
    const row = rows.get(linkOf(token, room).row);
    const fraction = settings.hpBars && row.kind === "player" && typeof row.hp_fraction === "number"
      ? Math.max(0, Math.min(1, row.hp_fraction)) : null;
    const mine = markers.filter((m) => m.attachedTo === token.id);
    const current = mine.length === 2 && mine.every((m) => m.metadata[MARKER + "/fraction"] === fraction && m.visible === token.visible);
    if (current) continue;
    remove.push(...mine.map((m) => m.id));
    const name = nameFor(token, row, room);
    if (fraction !== null) add.push(buildHpBar(token, fraction, "track", dpi, name), buildHpBar(token, fraction, "fill", dpi, name));
  }
  if (remove.length) await OBR.scene.items.deleteItems(remove);
  if (add.length) await OBR.scene.items.addItems(add);
}

// Every enemy row goes on the map as soon as the tracker has it, hidden until the DM reveals
// it (R93), so the DM never has to press Add all to map for enemies.
//
// A companion (such as an Eldritch Cannon) goes beside its owner's token as soon as that token
// is on the map, whether or not the fight has started.
//
// Each row is placed once per encounter, so a token the DM removes from the map stays off it.
const PLACED_KEY = "aurora-obr-placed:";
function placedCompanions(key) {
  try { return new Set(JSON.parse(localStorage.getItem(PLACED_KEY + key) || "[]")); } catch { return new Set(); }
}
function rememberPlaced(key, ids) {
  try {
    // Only the current encounter matters; older entries go.
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PLACED_KEY) && k !== PLACED_KEY + key) localStorage.removeItem(k);
    }
    localStorage.setItem(PLACED_KEY + key, JSON.stringify([...ids]));
  } catch {}
}

export async function placeNewRows(table) {
  const encounter = table.encounter;
  const key = `${table.room_id}/${encounter.id}`;
  if (!(await OBR.scene.isReady())) return;
  const onMap = await linkedRows(table.room_id);
  const placed = placedCompanions(key);
  const ready = encounter.rows.filter((row) => {
    if (placed.has(row.id)) return false;
    if (onMap[row.id]) return row.kind === "enemy" || row.kind === "companion"; // Already there: remember it, so a later removal sticks.
    if (row.kind === "enemy") return true;
    if (row.kind !== "companion") return false;
    const owner = encounter.rows.find((r) => r.kind === "player" && r.member_id === row.member_id);
    return Boolean(owner && onMap[owner.id]);
  });
  if (!ready.length) return;
  const enemies = ready.filter((row) => row.kind === "enemy" && !onMap[row.id]).map((row) => row.id);
  const companions = ready.filter((row) => row.kind === "companion" && !onMap[row.id]).map((row) => row.id);
  let elsewhere = 0;
  if (enemies.length) {
    const scene = await sceneTag();
    elsewhere = ready.filter((row) => enemies.includes(row.id) && row.spot && row.spot.scene !== scene).length;
    await addTokens(table, enemies, { scene });
  }
  if (companions.length) await addTokens(table, companions);
  for (const row of ready) placed.add(row.id);
  rememberPlaced(key, placed);
  return elsewhere;
}
