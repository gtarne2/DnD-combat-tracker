// O2 and O3 Owlbear map sync: tokens, player matching and spell templates against a stand-in Owlbear SDK.
//
//   node tests/owlbear-tokens.cjs
//
// The extension modules are copied to a temporary folder with the SDK replaced by a small
// in-memory scene, so the checks need no browser and no Owlbear room.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");
const extension = path.join(root, "owlbear");

function assert(condition, message) {
  if (!condition) throw new Error("Assertion failed: " + message);
}

const SDK = `
let next = 1;
export const scene = new Map();
const copy = (v) => JSON.parse(JSON.stringify(v));
function builder(type, extra) {
  const item = { id: "item-" + next++, type, metadata: {}, visible: true, attachedTo: undefined, position: { x: 0, y: 0 }, ...extra };
  const api = new Proxy({}, {
    get(_, key) {
      if (key === "build") return () => item;
      return (value) => {
        if (key === "plainText") item.text = { plainText: value, richText: [] };
        else item[key] = value;
        return api;
      };
    },
  });
  return api;
}
export const buildImage = (image, grid) => builder("IMAGE", { image, grid });
export const buildLabel = () => builder("LABEL", {});
export const buildCurve = () => builder("CURVE", {});
export const buildShape = () => builder("SHAPE", {});
export const sent = [];
export const party = { players: [], me: "me" };
let listener = null;
export const deliver = (data, connectionId) => listener({ data, connectionId });
const pick = (filter) => [...scene.values()].filter((item) => Array.isArray(filter) ? filter.includes(item.id) : filter ? filter(item) : true);
export default {
  scene: {
    isReady: async () => true,
    getMetadata: async () => copy(party.sceneMetadata || {}),
    setMetadata: async (update) => { party.sceneMetadata = { ...(party.sceneMetadata || {}), ...copy(update) }; },
    grid: { getType: async () => party.gridType || "SQUARE", getScale: async () => ({ parsed: { multiplier: 5, unit: "ft" } }), getDpi: async () => 150, snapPosition: async (p) => ({ x: Math.round(p.x / 75) * 75, y: Math.round(p.y / 75) * 75 }) },
    items: {
      getItems: async (filter) => copy(pick(filter)),
      addItems: async (items) => { for (const item of items) scene.set(item.id, copy(item)); },
      deleteItems: async (ids) => { for (const id of ids) scene.delete(id); },
      updateItems: async (ids, fn) => {
        const drafts = pick(ids).map(copy);
        fn(drafts);
        for (const draft of drafts) scene.set(draft.id, draft);
      },
    },
  },
  party: { getPlayers: async () => party.players },
  player: { getId: async () => party.me },
  broadcast: { sendMessage: async (channel, data) => { sent.push({ channel, data }); }, onMessage: (channel, fn) => { listener = fn; return () => {}; } },
  viewport: { getWidth: async () => 1000, getHeight: async () => 800, inverseTransformPoint: async (p) => p },
};
`;

const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
};

const ROOM = "11111111-1111-4111-8111-111111111111";
const wolf = { key: "srd-5.1-monsters/ID_SRD51_MONSTER_WOLF", name: "Wolf", size: "Medium" };
const ogre = { key: "srd-5.1-monsters/ID_SRD51_MONSTER_OGRE", name: "Ogre", size: "Large" };
const table = (rows) => ({ room_id: ROOM, encounter: { id: "e", revision: 1, running: true, round: 1, current: null, rows } });

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aurora-obr-tokens-"));
  try {
    for (const name of ["tokens.js", "players.js", "templates.js", "template-sync.js", "template-art.js", "inside.js"]) fs.copyFileSync(path.join(extension, name), path.join(dir, name));
    fs.writeFileSync(path.join(dir, "obr-sdk-3.1.0.js"), SDK);
    fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
    const sdk = await import(pathToFileURL(path.join(dir, "obr-sdk-3.1.0.js")).href);
    const t = await import(pathToFileURL(path.join(dir, "tokens.js")).href);
    const p = await import(pathToFileURL(path.join(dir, "players.js")).href);
    const scene = sdk.scene;
    const OBRdelete = (id) => sdk.default.scene.items.deleteItems([id]);
    const items = () => [...scene.values()];
    const tokenFor = (row) => items().find((i) => i.metadata[t.LINK]?.row === row);

    assert(t.cellsFor("Large") === 2 && t.cellsFor("gargantuan") === 4 && t.cellsFor(undefined) === 1, "sizes");

    let rows = [
      { id: "w1", kind: "enemy", revealed: false, name: "Wolf A", down: false, template: wolf },
      { id: "o1", kind: "enemy", revealed: true, name: "Ogre A", down: false, template: ogre },
      { id: "p1", kind: "player", member_id: "m1", name: "Lark" },
      { id: "c1", kind: "companion", member_id: "m1", local_id: 1, name: "Steel Defender" },
    ];
    t.saveArt(t.artKey(rows[1]), { image: { url: "https://example.test/ogre.png", mime: "image/png", width: 300, height: 300 }, grid: { dpi: 300, offset: { x: 150, y: 150 } } });
    assert((await t.addTokens(table(rows), ["w1", "o1", "p1", "c1"])) === 4, "four tokens added");
    assert((await t.addTokens(table(rows), ["w1"])) === 0, "a row with a token is not added twice");

    const hidden = tokenFor("w1");
    assert(hidden.visible === false && hidden.name === "Wolf A" && hidden.text.plainText === "", "unrevealed enemy goes in hidden, under the name players will see, with no Owlbear label");
    assert(hidden.image.url.endsWith("/token-monster.png"), "placeholder art for a template without art");
    const big = tokenFor("o1");
    assert(big.visible && big.name === "Ogre A" && big.scale.x === 2, "revealed large enemy named and two cells");
    assert(big.image.url === "https://example.test/ogre.png", "chosen art is used for the template");
    assert(tokenFor("p1").image.url.endsWith("/token-player.png") && tokenFor("c1").image.url.endsWith("/token-companion.png"), "player and companion placeholders");
    const metadata = JSON.stringify(items().map((i) => i.metadata));
    assert(!/Lark|Wolf|Steel|m1/.test(metadata), "metadata carries no names or member IDs: " + metadata);
    assert(Object.keys(await t.linkedRows(ROOM)).length === 4, "linked rows");

    // Reveal, then a downed enemy, then a hand-placed token linked to a new row.
    rows[0] = { ...rows[0], revealed: true, name: "Wolf A" };
    rows[1] = { ...rows[1], down: true };
    await t.syncTokens(table(rows));
    assert(tokenFor("w1").visible && tokenFor("w1").name === "Wolf A", "reveal shows and names the token");
    // R104: the name is our label on the Text layer, above every marker, and shows with the token.
    const nameOf = (id) => items().filter((i) => i.metadata[t.MARKER] === "name" && i.attachedTo === tokenFor(id).id);
    assert(nameOf("w1").length === 1 && nameOf("w1")[0].type === "LABEL" && nameOf("w1")[0].layer === "TEXT" && nameOf("w1")[0].text.plainText === "Wolf A"
      && nameOf("w1")[0].visible && nameOf("w1")[0].disableHit && nameOf("w1")[0].pointerDirection === "UP", "the name label sits on the Text layer");
    assert(nameOf("p1")[0].text.plainText === "Lark" && nameOf("c1")[0].text.plainText === "Steel Defender", "players and companions get name labels");
    const markersOf = () => items().filter((i) => i.metadata[t.MARKER] && i.metadata[t.MARKER] !== "name");
    const down = items().filter((i) => i.metadata[t.MARKER] === t.DOWN);
    assert(down.length === 1 && down[0].attachedTo === tokenFor("o1").id && down[0].layer === "ATTACHMENT", "down marker attached");
    assert(down[0].type === "SHAPE" && down[0].shapeType === "CIRCLE" && down[0].strokeColor === "#ff4d4d" && down[0].fillOpacity === 0 && down[0].disableHit, "down marker is a red ring");
    assert(down[0].width === 150 && down[0].scale.x === 2, "the ring fits the large token's footprint");
    // Markers from older versions (a text label, a skull badge) are replaced by the ring.
    scene.set("old-label", { id: "old-label", type: "LABEL", metadata: { [t.MARKER]: "down" }, attachedTo: tokenFor("o1").id, visible: true, position: { x: 0, y: 0 } });
    scene.set("old-badge", { id: "old-badge", type: "IMAGE", metadata: { [t.MARKER]: "down-badge" }, attachedTo: tokenFor("o1").id, visible: true, position: { x: 0, y: 0 } });
    await t.syncTokens(table(rows));
    assert(!scene.has("old-label") && !scene.has("old-badge"), "old markers removed");
    // R98: a defeated enemy is also veiled, with a skull, under its rings.
    const veil = items().find((i) => i.metadata[t.MARKER] === "veil:down");
    assert(veil && veil.type === "IMAGE" && veil.image.url.endsWith("/token-down.png") && veil.attachedTo === tokenFor("o1").id && veil.disableHit, "down enemy gets the skull veil");
    assert(veil.scale.x === 2 && veil.zIndex === 0, "the veil covers the large token, under the rings");
    await t.syncTokens(table(rows));
    assert(markersOf().length === 2 && items().filter((i) => i.metadata[t.MARKER] === "name").length === 4, "sync is idempotent");
    // Whose turn it is: a yellow ring outside any other ring, which then moves inward.
    const turnTable = { ...table(rows), encounter: { ...table(rows).encounter, current: "o1" } };
    await t.syncTokens(turnTable);
    const ringsOn = (id) => items().filter((i) => i.metadata[t.MARKER] && i.metadata[t.MARKER] !== "name" && i.attachedTo === tokenFor(id).id);
    const turn = ringsOn("o1").find((i) => i.metadata[t.MARKER] === t.TURN);
    assert(turn && turn.strokeColor === "#ffd433" && turn.scale.x === 2, "current turn gets the outer yellow ring");
    assert(turn.zIndex === 1 && ringsOn("o1").find((i) => i.metadata[t.MARKER] === "veil:down").zIndex === 0, "R104: rings stack above the veil and below badges");
    assert(Math.abs(ringsOn("o1").find((i) => i.metadata[t.MARKER] === t.DOWN).scale.x - 1.8) < 1e-9, "down ring moves inside the turn ring");
    await t.syncTokens({ ...turnTable, encounter: { ...turnTable.encounter, current: "p1" } });
    assert(!ringsOn("o1").some((i) => i.metadata[t.MARKER] === t.TURN) && ringsOn("p1").length === 1, "the turn ring follows the pointer");
    assert(ringsOn("o1").filter((i) => i.metadata[t.MARKER] === "veil:down").length === 1, "the veil stays put while rings move");
    assert(ringsOn("o1").find((i) => i.metadata[t.MARKER] === t.DOWN).scale.x === 2, "down ring returns outward");
    await t.syncTokens({ ...turnTable, encounter: { ...turnTable.encounter, current: "p1", running: false } });
    assert(!ringsOn("p1").length, "no turn ring when the encounter is not running");
    // R91: Bloodied ring and player HP bars, both off until the DM turns them on.
    rows[0] = { ...rows[0], bloodied: true };
    rows[2] = { ...rows[2], hp_fraction: 0.4 };
    await t.syncTokens(table(rows));
    assert(!ringsOn("w1").length && !ringsOn("p1").length, "no Bloodied ring or HP bar by default");
    t.saveMarkerSettings({ bloodied: true, hpBars: true });
    await t.syncTokens(table(rows));
    const bloodied = ringsOn("w1").filter((i) => i.metadata[t.MARKER] === t.BLOODIED);
    assert(bloodied.length === 1 && bloodied[0].strokeColor === "#ff9f1a", "a bloodied enemy gets an orange ring");
    const bars = ringsOn("p1");
    const fill = bars.find((i) => i.metadata[t.MARKER] === "hp-bar:fill");
    assert(bars.length === 2 && fill && fill.shapeType === "RECTANGLE" && fill.fillColor === "#f0b429" && Math.abs(fill.width - 48) < 1e-9, "a player sharing vitals gets an amber bar at 40%");
    const label = nameOf("p1")[0];
    const labelBottom = label.position.y + (150 * 0.21 * 1.5 + 150 * 0.04 * 2);
    assert(fill.position.y >= labelBottom && fill.zIndex > bars.find((i) => i !== fill).zIndex, "R104: the bar sits below the name label, fill over track");
    assert(!bars.some((i) => /\d/.test(i.name)), "the bar shows no numbers");
    await t.syncTokens(table(rows));
    assert(ringsOn("p1").length === 2, "the bar sync is idempotent");
    rows[2] = { ...rows[2], hp_fraction: 0.8 };
    await t.syncTokens(table(rows));
    assert(ringsOn("p1").find((i) => i.metadata[t.MARKER] === "hp-bar:fill").fillColor === "#4cc26a", "the bar follows the shared HP");
    t.saveMarkerSettings({ bloodied: false, hpBars: false });
    await t.syncTokens(table(rows));
    assert(!ringsOn("w1").length && !ringsOn("p1").length, "turning them off removes them");
    rows[0] = { ...rows[0], bloodied: false };
    delete rows[2].hp_fraction;

    scene.set("mine", { id: "mine", type: "IMAGE", name: "My goblin", text: { plainText: "Gobbo", richText: [] }, visible: true, metadata: { other: 1 }, position: { x: 0, y: 0 } });
    rows.push({ id: "g1", kind: "enemy", revealed: false, name: "Goblin", down: false, template: null });
    await t.linkToken("mine", ROOM, rows[4]);
    await t.syncTokens(table(rows));
    assert(scene.get("mine").name === "My goblin" && !scene.get("mine").visible, "a hand-placed token keeps its name and hides with its hidden row");
    const mineName = () => items().filter((i) => i.metadata[t.MARKER] === "name" && i.attachedTo === "mine");
    assert(scene.get("mine").text.plainText === "" && mineName().length === 1 && mineName()[0].text.plainText === "Gobbo" && !mineName()[0].visible,
      "R104: a hand-placed token's own label moves into our name label");
    rows[4] = { ...rows[4], revealed: true };
    await t.syncTokens(table(rows));
    assert(scene.get("mine").visible, "a linked hand-placed token shows on reveal");
    rows[4] = { ...rows[4], revealed: false };
    await t.syncTokens(table(rows));
    assert(!scene.get("mine").visible, "and hides again");

    // Hiding again hides the token and keeps its name.
    rows[0] = { ...rows[0], revealed: false };
    await t.syncTokens(table(rows));
    assert(!tokenFor("w1").visible && tokenFor("w1").name === "Wolf A", "re-hidden enemy hidden again");

    // A downed hidden enemy's marker hides and shows with its token.
    rows[0] = { ...rows[0], down: true };
    await t.syncTokens(table(rows));
    const marker = () => items().find((i) => i.metadata[t.MARKER] && i.metadata[t.MARKER] !== "name" && i.attachedTo === tokenFor("w1").id);
    assert(marker() && marker().visible === false, "marker on a hidden token is hidden");
    rows[0] = { ...rows[0], revealed: true };
    await t.syncTokens(table(rows));
    assert(marker().visible === true, "marker shows on reveal");
    rows[0] = { ...rows[0], down: false };

    // Removing rows: placed tokens and their markers go, the DM's own token is only unlinked.
    rows[1] = { ...rows[1], down: false };
    rows = rows.filter((r) => r.id !== "o1" && r.id !== "g1");
    rows[0] = { ...rows[0] };
    const ogreId = tokenFor("o1").id;
    await t.syncTokens(table(rows));
    assert(!tokenFor("o1") && !items().some((i) => i.attachedTo === ogreId || i.attachedTo === "mine"), "removed row loses its token and markers");
    assert(scene.has("mine") && !scene.get("mine").metadata[t.LINK] && scene.get("mine").metadata.other === 1, "hand-placed token unlinked, not deleted");
    assert(scene.get("mine").text.plainText === "Gobbo", "an unlinked token gets its own label back");

    await t.removeTokens(ROOM, ["p1"]);
    assert(!tokenFor("p1") && tokenFor("c1"), "remove takes only the named rows");
    const other = { ...tokenFor("c1"), id: "other-room", metadata: { [t.LINK]: { room: "elsewhere", row: "c1", created: true } } };
    scene.set(other.id, other);
    await t.syncTokens(table([]));
    assert(scene.has("other-room"), "tokens linked to another tracker room are left alone");

    // Player matching by unique name, kept per room.
    const party = [{ id: "obr-1", name: "lark " }, { id: "obr-2", name: "Wren" }];
    const members = [{ id: "p1", kind: "player", member_id: "m1", name: "Lark" }, { id: "p2", kind: "player", member_id: "m2", name: "Ash" }];
    let matches = p.autoMatch(ROOM, party, members);
    assert(matches["obr-1"] === "m1" && !matches["obr-2"], "auto match by name");
    p.saveMatch(ROOM, "obr-2", "m2");
    assert(p.loadMatches(ROOM)["obr-2"] === "m2" && Object.keys(p.loadMatches("other")).length === 0, "manual match per room");
    p.saveMatch(ROOM, "obr-2", "");
    assert(!p.loadMatches(ROOM)["obr-2"], "clearing a match");

    // A matched player's own token is linked to their row without a click.
    const lark = { id: "p9", kind: "player", member_id: "m1", name: "Lark" };
    scene.set("lark-token", { id: "lark-token", type: "IMAGE", layer: "CHARACTER", createdUserId: "obr-1", name: "Lark", visible: true, metadata: {}, position: { x: 0, y: 0 } });
    scene.set("dm-token", { id: "dm-token", type: "IMAGE", layer: "CHARACTER", createdUserId: "dm", name: "Orc", visible: true, metadata: {}, position: { x: 0, y: 0 } });
    assert((await t.adoptPlayerTokens(table([lark]), p.loadMatches(ROOM))) === 1, "player token adopted");
    assert(scene.get("lark-token").metadata[t.LINK]?.row === "p9" && !scene.get("dm-token").metadata[t.LINK], "only the matched player's token is linked");
    assert((await t.adoptPlayerTokens(table([lark]), p.loadMatches(ROOM))) === 0, "adoption happens once");

    // Spell templates (O3).
    const tp = await import(pathToFileURL(path.join(dir, "templates.js")).href);
    const ts = await import(pathToFileURL(path.join(dir, "template-sync.js")).href);
    scene.clear();
    memory.clear();
    const casterRow = { id: "p1", kind: "player", member_id: "m1", name: "Lark" };
    const target = { id: "w1", kind: "enemy", revealed: true, name: "Wolf A", down: false, template: wolf };
    await t.addTokens(table([casterRow, target]), ["p1", "w1"]);
    const caster = tokenFor("p1");
    const wolfToken = tokenFor("w1");
    assert(tp.tokenCells(caster) === 1, "a placeholder token is one cell");

    // Geometry: 150 px per 5 ft, so 30 px per foot.
    const at = { id: caster.id, position: { x: 0, y: 0 }, cells: 1 };
    const cone = tp.placement({ shape: "cone", size: 15 }, at, { x: 300, y: 0 }, 150, 30);
    assert(cone.position.x === 75 && cone.rotation === 0 && cone.points[1].x === 450 && cone.points[2].y === 225, "15 ft cone from the token edge, pointing at the aim");
    const north = tp.placement({ shape: "line", size: 100, width: 5 }, at, null, 150, 30);
    assert(north.rotation === -90 && north.points[2].x === 3000 && north.points[2].y === 75, "100 by 5 ft line pointing north");
    const ball = tp.placement({ shape: "sphere", size: 20 }, at, { x: 900, y: 300 }, 150, 30);
    assert(ball.position.x === 900 && Math.round(ball.points[0].x) === 600 && ball.points.length === 48, "20 ft sphere centred on the aim");
    const aura = tp.placement({ shape: "emanation", size: 15 }, at, null, 150, 30);
    assert(aura.attachedTo === caster.id && Math.round(aura.points[0].x) === 525, "emanation surrounds the caster's space and moves with it");
    assert(tp.pixelsPerFoot(150, { parsed: { multiplier: 10, unit: "ft" } }) === 15 && tp.pixelsPerFoot(150, null) === 30, "grid scale");
    assert(!tp.validSpec({ room: "r", id: "x", name: "n", colour: "red", position: { x: 0, y: 0 }, rotation: 0, points: [] }), "bad specs are refused");
    // R103: no yellow or orange outlines, and the caster's own pick wins unless it could pass for the turn ring.
    for (let i = 0; i < 200; i++) assert(!tp.turnLike(tp.colourFor("member-" + i)), "automatic outlines are never yellow or orange");
    assert(tp.turnLike("#ffd433") && tp.turnLike("#ff7043") && !tp.turnLike("#26c6da"), "the turn-ring check");
    assert(tp.outlineFor({ member_id: "m1", outline: "#26c6da" }) === "#26c6da", "the caster's outline pick is used");
    assert(tp.outlineFor({ member_id: "m1", outline: "#ffca28" }) === tp.colourFor("m1"), "a yellow pick falls back to the automatic colour");

    const fireball = { id: "t1", caster: "p1", member_id: "m1", spell: "Fireball", shape: "sphere", size: 20, lasts: "turn", aim: "w1", look: "fire" };
    const withTemplates = (templates) => ({ ...table([casterRow, target]), encounter: { ...table([casterRow, target]).encounter, templates } });
    const templateItems = () => items().filter((i) => i.metadata[tp.TEMPLATE]);
    const ta = await import(pathToFileURL(path.join(dir, "template-art.js")).href);
    const artItems = () => items().filter((i) => i.metadata[ta.ART]);

    // Looks: every textured look has an image for each outline.
    for (const look of Object.keys(ta.LOOKS)) {
      for (const mask of ["disc", "cone", "rect", "line"]) {
        assert(fs.existsSync(path.join(extension, "effects", `${look}-${mask}.png`)), `texture ${look}-${mask}.png exists`);
      }
    }
    assert(ta.maskFor("cylinder") === "disc" && ta.maskFor("cube") === "rect" && ta.maskFor("line") === "line" && ta.maskFor("cone") === "cone", "texture outline per shape");
    const coneSpec = { room: ROOM, id: "c", name: "Cone of Cold", colour: "#ff7043", fill: "#74c0fc", shape: "cone", look: "cold", dpi: 150, ...cone };
    assert(tp.validSpec(coneSpec) && !tp.validSpec({ ...coneSpec, look: "Fire!" }) && !tp.validSpec({ ...coneSpec, shape: "blob" }), "look and shape are checked");
    const [coneCurve, coneArt] = tp.buildTemplateItems(coneSpec);
    assert(coneCurve.metadata[tp.TEMPLATE] && !coneArt.metadata[tp.TEMPLATE] && coneArt.metadata[ta.ART].id === "c", "art carries art metadata only");
    assert(coneArt.type === "IMAGE" && coneArt.image.url.endsWith("effects/cold-cone.png") && coneArt.attachedTo === coneCurve.id && coneArt.disableHit === true, "textured look is an attached, click-through image");
    assert(coneArt.grid.offset.x === 0 && coneArt.grid.offset.y === 192 && coneArt.scale.x === 3 && coneArt.scale.y === 3, "cone texture sits on the apex and spans the cone");
    assert(coneArt.zIndex < coneCurve.zIndex && coneArt.rotation === coneCurve.rotation, "art sits under the outline and turns with it");
    const ballArt = tp.buildTemplateItems({ ...coneSpec, shape: "sphere", look: "radiant", ...ball })[1];
    assert(ballArt.grid.offset.x === 192 && ballArt.image.url.endsWith("radiant-disc.png") && ballArt.scale.x === 1200 / 150, "sphere texture is centred");
    const plain = tp.buildTemplateItems({ ...coneSpec, look: undefined });
    assert(plain.length === 4 && plain.slice(1).every((i) => i.type === "CURVE" && i.fillColor === "#74c0fc" && i.disableHit) && plain[2].points[1].x === 450 * 0.5, "no texture: a stepped fade in the fill colour");
    const lineArt = tp.buildTemplateItems({ ...coneSpec, shape: "line", look: "lightning", ...north })[1];
    assert(lineArt.image.url.endsWith("lightning-line.png") && lineArt.scale.x === 20 && lineArt.scale.y === 150 / (150 / 8) && lineArt.grid.offset.y === 64, "line texture spans the line");
    const lineFade = tp.buildTemplateItems({ ...coneSpec, look: "slashing", shape: "line", ...north });
    assert(lineFade[3].points[2].x === 3000 * 0.25 && lineFade[3].points[2].y === 75, "a line fades along its length only");

    // No matched player: the DM's extension draws it at once, on the aimed token.
    await ts.syncTemplates(withTemplates([fireball]), 1000);
    assert(templateItems().length === 1 && templateItems()[0].position.x === wolfToken.position.x, "DM draws an unmatched caster's template at the aim");
    assert(JSON.stringify(templateItems()[0].metadata) === JSON.stringify({ [tp.TEMPLATE]: { room: ROOM, id: "t1" } }), "template metadata holds only IDs");
    assert(artItems().length === 1 && artItems()[0].attachedTo === templateItems()[0].id && artItems()[0].image.url.endsWith("fire-disc.png"), "fire texture drawn with the template");
    await ts.syncTemplates(withTemplates([fireball]), 2000);
    assert(templateItems().length === 1, "drawn once");
    // Deleted by hand: not redrawn. Dropped by the room: removed.
    scene.delete(templateItems()[0].id);
    await ts.syncTemplates(withTemplates([fireball]), 3000);
    assert(templateItems().length === 0, "a template deleted by hand is not redrawn");
    assert(artItems().length === 0, "its art is cleared too");

    // A matched player's extension is asked to draw it, and draws it when the DM asked.
    p.saveMatch(ROOM, "obr-lark", "m1");
    sdk.party.players = [{ id: "obr-lark", connectionId: "c-lark", role: "PLAYER", name: "Lark" }, { id: "obr-dm", connectionId: "c-dm", role: "GM" }];
    const guardians = { id: "t2", caster: "p1", member_id: "m1", spell: "Spirit Guardians", shape: "emanation", size: 15, lasts: "concentration" };
    await ts.syncTemplates(withTemplates([fireball, guardians]), 10000);
    assert(templateItems().length === 0 && sdk.sent.length === 1 && sdk.sent[0].data.to === "obr-lark", "caster's extension asked to draw");
    sdk.party.me = "obr-lark";
    ts.listenForDraws();
    await sdk.deliver(sdk.sent[0].data, "c-lark");
    assert(templateItems().length === 0, "a draw request from a player is ignored");
    await sdk.deliver({ ...sdk.sent[0].data, to: "someone-else" }, "c-dm");
    assert(templateItems().length === 0, "a request for another player is ignored");
    await sdk.deliver(sdk.sent[0].data, "c-dm");
    assert(templateItems().length === 1 && templateItems()[0].attachedTo === caster.id, "caster draws the emanation, attached to their token");
    await ts.syncTemplates(withTemplates([fireball, guardians]), 11000);
    assert(templateItems().length === 1 && sdk.sent.length === 1, "not asked twice");

    // Unanswered requests fall back to the DM after the wait.
    const bolt = { id: "t3", caster: "p1", member_id: "m1", spell: "Lightning Bolt", shape: "line", size: 100, width: 5, lasts: "turn" };
    await ts.syncTemplates(withTemplates([guardians, bolt]), 20000);
    assert(templateItems().length === 1, "waiting for the caster");
    await ts.syncTemplates(withTemplates([guardians, bolt]), 20000 + ts.ANSWER_MS);
    assert(templateItems().length === 2, "DM draws after the caster does not answer");

    // A caster with no token on the map waits, with a note.
    scene.delete(caster.id);
    const late = { ...bolt, id: "t4" };
    const notes = await ts.syncTemplates(withTemplates([guardians, bolt, late]), 30000);
    assert(notes.length === 1 && /token/.test(notes[0]), "note for a caster without a token");
    await ts.syncTemplates(withTemplates([]), 31000);
    assert(templateItems().length === 0, "templates the room dropped are removed");
    assert(artItems().length === 0, "and their art");


    // Who is inside (O4): hand counts by the half-square rule on a 150 px, 5 ft grid.
    const ins = await import(pathToFileURL(path.join(dir, "inside.js")).href);
    const keys = (set) => [...set].sort();
    const circle20 = { position: { x: 0, y: 0 }, rotation: 0, points: tp.placement({ shape: "sphere", size: 20 }, at, { x: 0, y: 0 }, 150, 30).points };
    // A 20 ft radius on a grid intersection: 4, 4, 3 and 2 squares per quadrant row.
    assert(ins.countedSquares(ins.outline(circle20), 150).size === 52, "20 ft sphere on an intersection counts 52 squares");
    assert(ins.countedSquares(ins.outline(circle20), 150).has("3,0") && !ins.countedSquares(ins.outline(circle20), 150).has("3,2"), "sphere edge squares");
    // A 15 ft cone east from the edge of a creature in square 0,0: the first column is exactly
    // half covered, the second only in the middle, the third in three squares.
    const caster0 = { id: "c", position: { x: 75, y: 75 }, cells: 1 };
    const coneEast = { ...tp.placement({ shape: "cone", size: 15 }, caster0, { x: 600, y: 75 }, 150, 30) };
    assert(JSON.stringify(keys(ins.countedSquares(ins.outline(coneEast), 150))) === JSON.stringify(["1,0", "2,0", "3,-1", "3,0", "3,1"]), "15 ft cone hand count");
    // A 30 ft line east covers six squares in its row and none beside it.
    const lineEast = tp.placement({ shape: "line", size: 30, width: 5 }, caster0, { x: 900, y: 75 }, 150, 30);
    assert(JSON.stringify(keys(ins.countedSquares(ins.outline(lineEast), 150))) === JSON.stringify(["1,0", "2,0", "3,0", "4,0", "5,0", "6,0"]), "30 ft line hand count");
    // A 5 ft line along a diagonal counts the diagonal squares only (about 91% each; the
    // squares beside it are about 25% covered).
    const diagonal = { position: { x: 0, y: 0 }, rotation: 45, points: [{ x: 0, y: -75 }, { x: 4 * 150 * Math.SQRT2, y: -75 }, { x: 4 * 150 * Math.SQRT2, y: 75 }, { x: 0, y: 75 }] };
    assert(JSON.stringify(keys(ins.countedSquares(ins.outline(diagonal), 150))) === JSON.stringify(["0,0", "1,1", "2,2", "3,3"]), "diagonal line hand count");
    // Scale on the drawing is applied (a resized template).
    assert(ins.countedSquares(ins.outline({ ...circle20, scale: { x: 0.5, y: 0.5 } }), 150).size === 12, "a scaled template shrinks");
    // A 5 ft radius on the corner of four squares covers each by about 79%. A large creature
    // touching one of them is inside; a medium creature two squares away is not.
    const small = { position: { x: 750, y: 750 }, rotation: 0, points: tp.placement({ shape: "sphere", size: 5 }, at, { x: 0, y: 0 }, 150, 30).points };
    const creatures = [
      { row: "ogre", position: { x: 600, y: 600 }, cells: 2 },
      { row: "far", position: { x: 975, y: 975 }, cells: 1 },
      { row: "near", position: { x: 825, y: 825 }, cells: 1 },
      { row: "sprite", position: { x: 700, y: 700 }, cells: 0.5 },
    ];
    assert(JSON.stringify(ins.rowsInside(ins.outline(small), creatures, 150).sort()) === JSON.stringify(["near", "ogre", "sprite"]), "large and tiny creatures by their spaces");
    assert(JSON.stringify(ins.space({ x: 600, y: 600 }, 2, 150).sort()) === JSON.stringify(["3,3", "3,4", "4,3", "4,4"]), "a large creature's space");
    const ring = { position: { x: 75, y: 75 }, rotation: 0, points: tp.placement({ shape: "emanation", size: 5 }, caster0, null, 150, 30).points };
    const nearby = [{ row: "me", position: { x: 75, y: 75 }, cells: 1, caster: true }, { row: "ally", position: { x: 225, y: 75 }, cells: 1 }, { row: "out", position: { x: 375, y: 75 }, cells: 1 }];
    assert(JSON.stringify(ins.rowsInside(ins.outline(ring), nearby, 150, { skipCaster: true })) === JSON.stringify(["ally"]), "an emanation leaves out its caster");

    // Reports from the scene: drawn templates against linked tokens, square grids only.
    scene.clear();
    memory.clear();
    sdk.party.players = [];
    const tokensTable = table([casterRow, target]);
    await t.addTokens(tokensTable, ["p1", "w1"]);
    const aimed = { id: "t9", caster: "p1", member_id: "m1", spell: "Fireball", shape: "sphere", size: 20, lasts: "removed", aim: "w1" };
    const withAimed = { ...tokensTable, encounter: { ...tokensTable.encounter, templates: [aimed] } };
    await ts.syncTemplates(withAimed, 50000);
    const result = await ts.insideReports(withAimed);
    assert(result.reports.length === 1 && result.reports[0].template === "t9", "one report per drawn template");
    assert(JSON.stringify(result.reports[0].rows) === JSON.stringify(["p1", "w1"]), "a fireball on the adjacent wolf catches the caster too: " + JSON.stringify(result.reports[0].rows));
    sdk.party.gridType = "HEX_VERTICAL";
    const hex = await ts.insideReports(withAimed);
    assert(hex.reports.length === 0 && /square grids/.test(hex.note), "hex grids are not supported yet");
    sdk.party.gridType = "SQUARE";

    // Art: class icons, player portraits and live updates (playtest 4, R104).
    scene.clear();
    memory.clear();
    assert(t.classSlug("Artificer (Battle Smith) / Wizard") === "artificer" && t.classSlug("Blood Hunter") === "blood-hunter" && t.classSlug("") === null, "class from the Aurora class field");
    const PORTRAIT = "data:image/webp;base64,UklGRg==";
    const dragon = { key: "pack/DRAGON", name: "Young Red Dragon", size: "Large", type: "Dragon" };
    let art = [
      { id: "p1", kind: "player", member_id: "m1", name: "Eggwig", look: { class: "Artificer", portrait: null } },
      { id: "p2", kind: "player", member_id: "m2", name: "Ash", look: { class: "Wizard", portrait: PORTRAIT } },
      { id: "d1", kind: "enemy", revealed: true, name: "Red", down: false, template: dragon, conditions: [] },
    ];
    await t.addTokens(table(art), ["p1", "p2", "d1"]);
    assert(tokenFor("p1").image.url.endsWith("/token-class-artificer.png"), "a player without a portrait gets their class icon");
    // R104: Owlbear refuses inline images, so a portrait waits for the DM to upload it.
    assert(tokenFor("p2").image.url.endsWith("/token-class-wizard.png"), "a shared portrait is never put on the token inline");
    assert(t.portraitWaiting(art[1]) && !t.portraitWaiting(art[0]) && !t.portraitWaiting(art[2]), "the portrait is offered for upload");
    const upload = t.portraitFile(art[1]);
    assert(upload.name === "Ash portrait" && upload.file.type === "image/webp" && upload.file.name === "Ash portrait.webp" && upload.file.size === 4, "the portrait becomes a file for Owlbear's upload");
    const uploaded = { image: { url: "https://owlbear.test/ash.webp", mime: "image/webp", width: 160, height: 160 }, grid: { dpi: 160, offset: { x: 80, y: 80 } }, scale: { x: 1, y: 1 } };
    t.chooseArt(art[1], uploaded, t.artTag(PORTRAIT));
    await t.syncTokens(table(art));
    assert(tokenFor("p2").image.url === uploaded.image.url && !t.portraitWaiting(art[1]), "the uploaded portrait goes on the token and is no longer offered");
    assert(t.artSearch(art[2]) === "Dragon" && t.artSearch(art[0]) === "artificer", "Owlbear's picker opens on the creature type or class");

    // The DM picks Owlbear art for one dragon template.
    const red = { image: { url: "https://owlbear.test/dragon.png", mime: "image/png", width: 300, height: 300 }, grid: { dpi: 300, offset: { x: 150, y: 150 } }, scale: { x: 1, y: 1 } };
    t.chooseArt(art[2], red);
    await t.syncTokens(table(art));
    assert(tokenFor("d1").image.url === red.image.url && tokenFor("d1").scale.x === 2, "a new pick replaces the art on the map, at the creature's size");
    const blue = { id: "d2", kind: "enemy", revealed: true, name: "Blue", down: false, template: { ...dragon, key: "pack/BLUE", name: "Young Blue Dragon" }, conditions: [] };
    art.push(blue);
    await t.addTokens(table(art), ["d2"]);
    assert(tokenFor("d2").image.url.endsWith("/token-monster.png") && !t.loadArt()[t.artKey(blue)], "R104: another monster of the same type keeps its own art");

    // The player changes their portrait: offered again. Owlbear's own Replace image is left alone.
    art[1] = { ...art[1], look: { ...art[1].look, portrait: "data:image/webp;base64,AAAA" } };
    assert(t.portraitWaiting(art[1]), "a new portrait is offered again");
    const p2 = tokenFor("p2");
    scene.set(p2.id, { ...p2, image: { ...p2.image, url: "https://owlbear.test/replaced.png" } });
    art[1] = { ...art[1], look: { ...art[1].look, portrait: PORTRAIT } };
    await t.syncTokens(table(art));
    assert(tokenFor("p2").image.url === "https://owlbear.test/replaced.png", "art replaced in Owlbear is not overwritten");
    // A pick in the popover is applied even then, and to a token the DM placed.
    t.chooseArt(art[1], red);
    assert(await t.applyPickedArt(table(art), "p2"), "picked art applied");
    assert(tokenFor("p2").image.url === red.image.url, "the explicit pick wins");

    // A companion goes in a free cell beside its owner's token, not on top of another token.
    const ownerSpot = tokenFor("p1").position;
    scene.set("blocker", { id: "blocker", type: "IMAGE", layer: "CHARACTER", metadata: {}, position: { x: ownerSpot.x + 150, y: ownerSpot.y } });
    art.push({ id: "c1", kind: "companion", member_id: "m1", local_id: 1, name: "Eldritch Cannon", shared: true });
    await t.addTokens(table(art), ["c1"]);
    const cannon = tokenFor("c1").position;
    assert(cannon.x === ownerSpot.x - 150 && cannon.y === ownerSpot.y, "the cannon goes left of its owner when the right is taken: " + JSON.stringify([ownerSpot, cannon]));

    // Conditions show as our colour-coded badges on the rim (R98, R104) and follow the tracker.
    art[2] = { ...art[2], conditions: ["Prone", "Poisoned"] };
    // An older version's full-token Owlbear attachment for a condition is replaced by the badge.
    scene.set("old-art", { id: "old-art", type: "IMAGE", metadata: { [t.MARKER]: "condition:poisoned" }, attachedTo: tokenFor("d1").id, visible: true, position: { x: 0, y: 0 } });
    await t.syncTokens(table(art));
    const conditionsOn = (id) => items().filter((i) => String(i.metadata[t.MARKER] || "").startsWith("condition:") && i.attachedTo === tokenFor(id).id);
    assert(!scene.has("old-art") && conditionsOn("d1").length === 2, "picked Owlbear art from older versions goes");
    const prone = conditionsOn("d1").find((i) => i.metadata[t.MARKER] === "condition:prone");
    assert(prone && prone.image.url.endsWith("/condition-prone.png") && prone.metadata[t.MARKER + "/badge"] === 0 && prone.disableHit && prone.zIndex === 4, "prone gets the bundled badge in the first slot, on top");
    assert(prone.position.x > tokenFor("d1").position.x && prone.position.y < tokenFor("d1").position.y, "the first badge sits at the top right");
    await t.syncTokens(table(art));
    assert(conditionsOn("d1").length === 2, "condition sync is idempotent");
    art[2] = { ...art[2], conditions: ["Prone", "Poisoned", "Hexed by Ana"] };
    await t.syncTokens(table(art));
    const custom = conditionsOn("d1").find((i) => i.metadata[t.MARKER] === "condition:hexed by ana");
    assert(custom && custom.image.url.endsWith("/condition-other.png") && custom.metadata[t.MARKER + "/badge"] === 2, "a custom condition gets the generic badge in the next slot");
    // R104: a ring drawn by an older version over the badges is moved under them.
    await t.syncTokens({ ...table(art), encounter: { ...table(art).encounter, current: "d1" } });
    const turnRing = items().find((i) => i.metadata[t.MARKER] === t.TURN && i.attachedTo === tokenFor("d1").id);
    scene.set(turnRing.id, { ...turnRing, zIndex: Date.now() });
    await t.syncTokens({ ...table(art), encounter: { ...table(art).encounter, current: "d1" } });
    assert(scene.get(turnRing.id).zIndex === 1, "the turn ring goes back under the badges");
    // R104: players show the rules conditions their sheet shares, not buffs, and go down
    // dying, then stable, then dead.
    art[0] = { ...art[0], conditions: ["Invisible", "Blessed", "Concentration"], down: true, stable: false };
    await t.syncTokens(table(art));
    assert(conditionsOn("p1").map((i) => i.metadata[t.MARKER]).join() === "condition:invisible", "a player shows Invisible only");
    const veilOn = (id) => items().filter((i) => String(i.metadata[t.MARKER] || "").startsWith("veil:") && i.attachedTo === tokenFor(id).id);
    assert(veilOn("p1").length === 1 && veilOn("p1")[0].image.url.endsWith("/token-dying.png") && veilOn("p1")[0].name === "Dying", "a dying player gets the dying veil");
    art[0] = { ...art[0], stable: true };
    await t.syncTokens(table(art));
    assert(veilOn("p1").length === 1 && veilOn("p1")[0].image.url.endsWith("/token-stable.png"), "a stable player gets the stable veil");
    art[0] = { ...art[0], stable: false, dead: true };
    await t.syncTokens(table(art));
    assert(veilOn("p1")[0].image.url.endsWith("/token-down.png"), "a dead player gets the skull");
    art[0] = { ...art[0], down: false, dead: false, conditions: [] };
    await t.syncTokens(table(art));
    assert(!veilOn("p1").length && !conditionsOn("p1").length, "back up: no veil or badges");
    art[2] = { ...art[2], conditions: ["poisoned (2 rounds)"] };
    await t.syncTokens(table(art));
    assert(conditionsOn("d1").length === 1, "a timer label still matches the condition");
    art[2] = { ...art[2], conditions: [], revealed: true, down: true };
    await t.syncTokens(table(art));
    assert(conditionsOn("d1").length === 0 && items().some((i) => i.metadata[t.MARKER] === t.DOWN), "an ended condition loses its marker, rings stay");

    // R93: enemies go on the map, hidden unless revealed, as soon as the tracker has them,
    // running or not. Each is placed once per encounter, so one the DM deletes stays off.
    {
      const ROOM2 = "22222222-2222-4222-8222-222222222222";
      const setup = (rows, running) => ({ room_id: ROOM2, encounter: { id: "e2", revision: 1, running, round: 1, current: null, rows } });
      const linkedIn = async () => Object.keys(await t.linkedRows(ROOM2));
      let prep = [{ id: "g1", kind: "enemy", revealed: false, name: "Goblin 1", down: false, template: wolf },
        { id: "g2", kind: "enemy", revealed: true, name: "Goblin 2", down: false, template: wolf },
        { id: "q1", kind: "player", member_id: "m9", name: "Quill" }];
      await t.placeNewRows(setup(prep, false));
      const placed = await linkedIn();
      assert(placed.includes("g1") && placed.includes("g2") && !placed.includes("q1"), "enemies placed before the fight starts, players left to the DM: " + placed);
      const tok = (id) => items().find((i) => i.metadata[t.LINK]?.row === id && i.metadata[t.LINK]?.room === ROOM2);
      assert(tok("g1").visible === false && tok("g2").visible === true, "hidden enemy goes in hidden, revealed one visible");
      await OBRdelete(tok("g1").id);
      prep = [...prep, { id: "g3", kind: "enemy", revealed: false, name: "Goblin 3", down: false, template: wolf }];
      await t.placeNewRows(setup(prep, true));
      const later = await linkedIn();
      assert(!later.includes("g1"), "a token the DM deleted is not put back");
      assert(later.includes("g3") && tok("g3").visible === false, "an enemy added mid-fight goes in hidden");
    }
    // R109: a loaded prepared fight puts each token back where it stood, with the picture it
    // had, on the same map only. Spots for the helper come from linked enemy tokens.
    {
      const ROOM3 = "33333333-3333-4333-8333-333333333333";
      const setup = (rows) => ({ room_id: ROOM3, encounter: { id: "e3", revision: 1, running: false, round: 1, current: null, rows } });
      const tok = (id) => items().find((i) => i.metadata[t.LINK]?.row === id && i.metadata[t.LINK]?.room === ROOM3);
      assert((await t.sceneTag()) === null, "no tag until the DM's page makes one");
      const tag = await t.sceneTag(true);
      assert(/^[0-9a-f-]{36}$/.test(tag) && (await t.sceneTag()) === tag, "the scene keeps its tag");
      const art = { url: "https://images.example.test/hound.webp", mime: "image/webp", width: 400, height: 400, dpi: 400, offset_x: 200, offset_y: 200, scale_x: 2, scale_y: 2, rotation: 90 };
      const rows = [
        { id: "s1", kind: "enemy", revealed: false, name: "Hound", down: false, template: wolf, spot: { x: 1234, y: 567, scene: tag, art } },
        { id: "s2", kind: "enemy", revealed: true, name: "Wolf", down: false, template: wolf, spot: { x: 300, y: 300, scene: tag } },
        { id: "s3", kind: "enemy", revealed: true, name: "Stray", down: false, template: wolf, spot: { x: 9000, y: 9000, scene: "another-map" } },
      ];
      const elsewhere = await t.placeNewRows(setup(rows));
      assert(elsewhere === 1, "one token was saved on another map");
      const hound = tok("s1");
      assert(hound.position.x === 1234 && hound.position.y === 567 && hound.visible === false, "the hidden hound goes back on its spot, still hidden");
      assert(hound.image.url === art.url && hound.scale.x === 2 && hound.rotation === 90 && hound.grid.dpi === 400, "with the picture, size and turn it had");
      assert(hound.metadata[t.LINK].art === "kept", "kept art is left alone by art sync");
      assert(tok("s2").position.x === 300 && tok("s2").image.url.endsWith("/token-monster.png"), "a spot without art gets the usual art");
      assert(tok("s3").position.x !== 9000, "a spot from another map is not used");
      await t.syncTokens(setup(rows));
      assert(tok("s1").image.url === art.url, "art sync keeps the saved picture");
      // The DM drags the wolf: the report follows the token, with its picture.
      sdk.scene.set(tok("s2").id, { ...tok("s2"), position: { x: 450, y: 600 } });
      const spots = await t.tokenSpots(setup(rows), tag);
      const wolfSpot = spots.find((s) => s.row === "s2");
      assert(spots.length === 3 && wolfSpot.spot.x === 450 && wolfSpot.spot.y === 600 && wolfSpot.spot.scene === tag, "spots follow the tokens");
      assert(wolfSpot.spot.art === undefined, "art that is not an https URL is not kept");
      assert(spots.find((s) => s.row === "s1").spot.art.url === art.url, "uploaded art is kept");
      assert((await t.tokenSpots(setup(rows), null)).length === 0, "no scene tag, no spots");
    }
    console.log("owlbear-tokens: all checks passed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
