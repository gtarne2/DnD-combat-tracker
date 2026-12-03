// R113 kill moments: who felled an enemy, what the DM shares, and the flash's frames.
//
//   node tests/owlbear-moments.cjs
//
// moments.js makes no Owlbear calls, so it is loaded as it is.
"use strict";
const path = require("node:path");
const { pathToFileURL } = require("node:url");

function assert(condition, message) {
  if (!condition) throw new Error("Assertion failed: " + message);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const ROOM = "11111111-1111-4111-8111-111111111111";
const feed = (id, running, rows) => ({ room_id: ROOM, encounter: { id, running, round: 1, current: "a", rows } });
const goblin = (id, extra = {}) => ({ id, kind: "enemy", name: "Goblin " + id, revealed: true, down: false, ...extra });

(async () => {
  const mod = await import(pathToFileURL(path.resolve(__dirname, "..", "owlbear", "moments.js")).href);

  // Credit lines.
  assert(mod.killLine({ by: "Mira", what: "Fireball" }) === "Felled by Mira's Fireball", "caster and spell");
  assert(mod.killLine({ by: "Bors", what: "Longsword" }) === "Felled by Bors' Longsword", "a name ending in s");
  assert(mod.killLine({ by: "Mira", what: null }) === "Felled by Mira", "caster only");
  assert(mod.killLine({ by: null, what: "Fireball" }) === "Felled!", "a spell without a caster stays generic");
  assert(mod.killLine(undefined) === "Felled!", "nothing known");

  // The watch: the first feed of a fight is the baseline, even with enemies already down.
  const watch = new mod.KillWatch();
  assert(same(watch.update(feed("f1", true, [goblin("1", { down: true }), goblin("2"), goblin("3", { revealed: false })])), []), "baseline only");
  // Goblin 2 drops: one kill. The hidden one dropping is never shown.
  let kills = watch.update(feed("f1", true, [goblin("1", { down: true }), goblin("2", { down: true, felled: { by: "Mira", what: "Fireball" } }), goblin("3", { revealed: false, down: true })]));
  assert(same(kills, [{ row: "2", name: "Goblin 2", line: "Felled by Mira's Fireball" }]), "Goblin 2 felled: " + JSON.stringify(kills));
  assert(same(watch.update(feed("f1", true, [goblin("2", { down: true })])), []), "a kill is reported once");
  // Healed and dropped again counts again; a stopped fight does not.
  watch.update(feed("f1", true, [goblin("2")]));
  assert(watch.update(feed("f1", true, [goblin("2", { down: true })])).length === 1, "dropped again");
  watch.update(feed("f1", false, [goblin("2")]));
  assert(same(watch.update(feed("f1", false, [goblin("2", { down: true })])), []), "no moments outside a running fight");
  // A new fight starts a new baseline; an enemy added already down is no kill.
  assert(same(watch.update(feed("f2", true, [goblin("9", { down: true })])), []), "new fight baseline");
  assert(same(watch.update(feed("f2", true, [goblin("9", { down: true }), goblin("10", { down: true })])), []), "added already down");
  assert(same(watch.update(null), []), "no feed");

  // The shared moment: names, lines and token items only.
  const shared = mod.moment([{ row: "2", name: "Goblin 2", line: "Felled!" }, { row: "4", name: "Goblin 4", line: "Felled!" }], { 2: "item-2" }, ROOM);
  assert(shared.v === 1 && shared.id && shared.room === ROOM, "versioned and unique");
  assert(same(shared.kills, [{ name: "Goblin 2", line: "Felled!", item: "item-2" }, { name: "Goblin 4", line: "Felled!", item: null }]), "items when on the map");
  assert(!JSON.stringify(shared).includes('"row"'), "no row ids are shared");

  // The banner joins several drops with one credit, and falls back when credits differ.
  assert(same(mod.banner({ kills: [{ name: "Goblin 1", line: "Felled by Mira's Fireball" }] }), { names: "Goblin 1", line: "Felled by Mira's Fireball", ms: mod.BANNER_MS }), "one");
  assert(same(mod.banner({ kills: ["1", "2", "3"].map((n) => ({ name: "Goblin " + n, line: "Felled by Mira's Fireball" })) }),
    { names: "Goblin 1, Goblin 2 and Goblin 3", line: "Felled by Mira's Fireball", ms: mod.BANNER_MS }), "one Fireball, three goblins");
  assert(mod.banner({ kills: [{ name: "A", line: "Felled by Mira" }, { name: "B", line: "Felled by Thorn" }] }).line === "Felled!", "mixed credits");
  assert(mod.banner({ kills: [] }) === null && mod.banner(null) === null, "nothing to show");

  // Victory: the last enemy standing falls in a running fight, hidden ones included.
  const win = new mod.KillWatch();
  win.update(feed("v", true, [goblin("1", { down: true }), goblin("2"), goblin("3", { revealed: false })]));
  win.update(feed("v", true, [goblin("1", { down: true }), goblin("2", { down: true }), goblin("3", { revealed: false })]));
  assert(win.victory === false, "a hidden enemy still stands");
  kills = win.update(feed("v", true, [goblin("1", { down: true }), goblin("2", { down: true }), goblin("3", { revealed: false, down: true })]));
  assert(win.victory === true && kills.length === 0, "the hidden last enemy falls: victory without a named kill");
  assert(win.update(feed("v", true, [goblin("1", { down: true })])).length === 0 && win.victory === false, "victory is reported once");
  const fresh = new mod.KillWatch();
  fresh.update(feed("w", true, [goblin("1", { down: true })]));
  assert(fresh.victory === false, "linking to a finished fight is no victory");
  fresh.update(feed("w", true, []));
  assert(fresh.victory === false, "no enemies, no victory");
  let won = mod.banner({ victory: true, kills: [{ name: "Goblin 3", line: "Felled by Mira's Fireball" }] });
  assert(same(won, { victory: true, names: "Victory!", line: "Goblin 3 felled by Mira's Fireball", ms: mod.VICTORY_MS }), "victory credit: " + JSON.stringify(won));
  assert(mod.banner({ victory: true, kills: [{ name: "Wolf", line: "Felled!" }] }).line === "Wolf felled", "victory without a credit");
  assert(mod.banner({ victory: true, kills: [] }).line === "Every enemy is down", "victory over a hidden enemy");
  assert(mod.moment([], {}, ROOM, true).victory === true && mod.moment([], {}, ROOM).victory === undefined, "victory flag");

  // Each moment is on unless the dashboard turns it off.
  assert(same(mod.momentSettings({}), { kills: true, victory: true, pulse: true }), "all on by default");
  assert(same(mod.momentSettings({ markers: { kill_moments: false, victory: false, dying_pulse: false } }), { kills: false, victory: false, pulse: false }), "all off");

  // The heartbeat: two beats then a rest, never fully gone so the token stays marked.
  const rest = mod.heartbeatFrame(1000), lub = mod.heartbeatFrame(130), dub = mod.heartbeatFrame(430);
  assert(lub.scale > dub.scale && dub.scale > rest.scale && rest.scale === 1, "lub, dub, rest");
  assert(rest.opacity > 0 && lub.opacity <= 0.9, "never gone, never glaring");
  assert(same(mod.heartbeatFrame(130 + mod.BEAT_MS), lub), "repeats");

  // The flash starts bright, grows the ring and ends invisible within its run.
  const start = mod.flashFrame(0), end = mod.flashFrame(1);
  assert(start.disc > 0.5 && start.ringOpacity === 1 && start.ringScale === 1, "starts bright: " + JSON.stringify(start));
  assert(end.disc === 0 && end.ringOpacity === 0, "ends invisible: " + JSON.stringify(end));
  assert(mod.FLASH_MS <= 2000 && mod.BANNER_MS <= 3500, "short enough not to hold up play");
  console.log("owlbear kill moment checks passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
