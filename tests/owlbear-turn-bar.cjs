// R106 turn bar: what the DM's extension shares for the projector, and where the bar sits.
//
//   node tests/owlbear-turn-bar.cjs
//
// turn-order.js makes no Owlbear calls, so it is loaded as it is.
"use strict";
const path = require("node:path");
const { pathToFileURL } = require("node:url");

function assert(condition, message) {
  if (!condition) throw new Error("Assertion failed: " + message);
}

const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
};

const ROOM = "11111111-1111-4111-8111-111111111111";
const rows = [
  { id: "a", kind: "player", name: "Mira" },
  { id: "b", kind: "enemy", name: "Goblin 1", revealed: true, down: false },
  { id: "c", kind: "enemy", name: "Shadow", revealed: false, down: false },
  { id: "d", kind: "companion", name: "Hound", member_id: "m" },
  { id: "e", kind: "enemy", name: "Goblin 2", revealed: true, down: true },
  { id: "f", kind: "player", name: "Thorn", down: true },
  { id: "g", kind: "companion", name: "Cannon", shared: true },
];
const table = (current, extra = {}) => ({
  room_id: ROOM,
  encounter: { id: "e1", revision: 3, running: true, round: 2, current, rows, ...extra },
});

(async () => {
  const mod = await import(pathToFileURL(path.resolve(__dirname, "..", "owlbear", "turn-order.js")).href);

  // Nothing to share outside a running fight.
  assert(mod.turnBar(null) === null, "no feed, no bar");
  assert(mod.turnBar(table("a", { running: false })) === null, "stopped fight, no bar");
  assert(mod.turnBar(table(null)) === null, "nobody on turn, no bar");
  assert(mod.turnBar(table("zzz")) === null, "unknown current row, no bar");

  // Mira's turn: the next three, with the hidden enemy as "DM turn" and no row ids.
  let bar = mod.turnBar(table("a"));
  assert(bar.round === 2 && bar.now.name === "Mira" && bar.now.kind === "player", "now is Mira, round 2");
  assert(JSON.stringify(bar.next.map((n) => n.name)) === JSON.stringify(["Goblin 1", "DM turn", "Hound"]), "next three in order: " + JSON.stringify(bar.next));
  assert(bar.next[1].kind === "hidden", "an unrevealed enemy is marked hidden");
  const text = JSON.stringify(bar);
  assert(!text.includes("Shadow"), "an unrevealed enemy's name is never shared");
  assert(!/"id"|member_id|"m"/.test(text), "no row or member ids are shared");

  // Hound's turn: the down enemy is skipped, the down player keeps the turn, and the wrap says
  // which round is coming. The shared companion never appears.
  bar = mod.turnBar(table("d"));
  assert(JSON.stringify(bar.next.map((n) => n.name)) === JSON.stringify(["Thorn", "Mira", "Goblin 1"]), "skips the defeated enemy: " + JSON.stringify(bar.next));
  assert(bar.next[0].down === true && bar.next[0].round === undefined, "Thorn is down and still in the same round");
  assert(bar.next[1].round === 3 && bar.next[2].round === undefined, "only the first turn of round 3 is marked");
  assert(!JSON.stringify(bar).includes("Cannon"), "shared companions act on their owner's turn");

  // A revealed enemy on turn shows its alias; a two-row fight lists just the other one.
  bar = mod.turnBar(table("b"));
  assert(bar.now.name === "Goblin 1" && bar.now.kind === "enemy", "a revealed enemy shows its alias");
  bar = mod.turnBar({ room_id: ROOM, encounter: { running: true, round: 1, current: "b", rows: rows.slice(0, 2) } });
  assert(bar.next.length === 1 && bar.next[0].name === "Mira" && bar.next[0].round === 2, "two rows: the other one, starting round 2");

  // R111: a lair turn reads "Lair" (or "DM turn" while its creature is hidden), shows the DM's
  // pick on its own turn, and is skipped while its creature is down.
  const lairRows = [
    { id: "a", kind: "player", name: "Mira" },
    { id: "l", kind: "lair", name: "Lair", revealed: true, down: false, action: "Magma erupts from a point" },
    { id: "b", kind: "enemy", name: "Red Dragon", revealed: true, down: false },
  ];
  const lairTable = (current, list = lairRows) => ({ room_id: ROOM, encounter: { running: true, round: 1, current, rows: list } });
  bar = mod.turnBar(lairTable("a"));
  assert(bar.next[0].name === "Lair" && bar.next[0].kind === "lair" && !bar.next[0].action, "Lair is next, without its pick: " + JSON.stringify(bar.next));
  bar = mod.turnBar(lairTable("l"));
  assert(bar.now.name === "Lair" && bar.now.action === "Magma erupts from a point", "the lair's turn shows the pick: " + JSON.stringify(bar.now));
  bar = mod.turnBar(lairTable("a", lairRows.map((r) => (r.id === "l" ? { ...r, revealed: false } : r))));
  assert(bar.next[0].name === "DM turn" && bar.next[0].kind === "hidden", "a hidden creature's lair is a DM turn");
  bar = mod.turnBar(lairTable("a", lairRows.map((r) => (r.id === "l" ? { ...r, down: true } : r))));
  assert(bar.next[0].name === "Red Dragon", "a down creature's lair is skipped: " + JSON.stringify(bar.next));

  // Settings default to sharing, top, large; bad saved values fall back.
  assert(mod.loadShare() === true, "the DM shares by default");
  mod.saveShare(false);
  assert(mod.loadShare() === false, "sharing can be turned off");
  assert(JSON.stringify(mod.loadPlace()) === JSON.stringify({ place: "top", size: "large" }), "top and large by default");
  memory.set("aurora-obr-turn-bar-place", JSON.stringify({ place: "middle", size: "tiny" }));
  assert(JSON.stringify(mod.loadPlace()) === JSON.stringify({ place: "top", size: "large" }), "unknown values fall back");
  mod.savePlace({ place: "bottom", size: "huge" });
  assert(mod.loadPlace().place === "bottom" && mod.loadPlace().size === "huge", "choices are kept");

  // The box: centred, clear of the toolbars, capped on a wide screen, anchored top or bottom.
  let box = mod.barBox(1920, 1080, { place: "top", size: "large" });
  assert(box.width === 1400 && box.height === 96 && box.anchorPosition.left === 960 && box.anchorPosition.top === 16, "top box on 1080p: " + JSON.stringify(box));
  box = mod.barBox(1280, 720, { place: "bottom", size: "huge" });
  assert(box.width === 1080 && box.height === 140 && box.anchorPosition.top === 704 && box.anchorOrigin.vertical === "BOTTOM", "bottom box on 720p: " + JSON.stringify(box));
  assert(mod.barBox(300, 500, { place: "top", size: "large" }).width === 320, "never narrower than 320");

  console.log("owlbear-turn-bar: all checks passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
