// R113: projector moments. When a revealed enemy drops to 0 HP during a running fight, every
// screen flashes its token and the turn bar says who felled it, for about three seconds. When
// the last enemy falls, the bar says Victory. A dying player's token beats with a slow red
// heartbeat until they are stable, healed or dead. This module works out what to show from
// the DM's table feed. It has no Owlbear calls, so tests can load it as it is.
//
// The DM's extension writes each moment to room metadata under KILL. Like the turn bar, it
// holds only what players can already see: the enemy's alias, the Owlbear item of its token
// (which every player's scene already has) and the name of the player, companion or revealed
// enemy who felled it. Hidden enemies never get a moment.
export const KILL = "com.aurora-tracker/kill";
/** How long the turn bar shows the line, and how long the token flash runs. */
export const BANNER_MS = 3000;
export const VICTORY_MS = 4500;
/** The DM's choices every screen follows (for now, only whether dying tokens beat). */
export const MOMENTS = "com.aurora-tracker/moments";
export const FLASH_MS = 1600;

/** "Mira's", "Bors'". */
export function possessive(name) {
  return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}

/** The credit line for what the feed knows: "Felled by Mira's Fireball", "Felled by Mira", or
 * "Felled!" when nobody is known. A spell without a caster stays generic. */
export function killLine(felled) {
  const by = String(felled?.by || "").trim();
  const what = String(felled?.what || "").trim();
  if (by && what) return `Felled by ${possessive(by)} ${what}`;
  if (by) return `Felled by ${by}`;
  return "Felled!";
}

/** "Goblin 1", "Goblin 1 and Goblin 2", "Goblin 1, Goblin 2 and Wolf". */
export function joinNames(names) {
  if (names.length <= 1) return names[0] || "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** What the turn bar shows for one moment: who dropped and the credit line. Several enemies
 * dropped by the same thing (one Fireball) share a line; mixed credits fall back to "Felled!". */
export function banner(moment) {
  const kills = moment?.kills || [];
  const lines = new Set(kills.map((k) => k.line));
  const line = lines.size === 1 ? kills[0].line : "Felled!";
  if (moment?.victory) {
    // The last enemy's credit, as a sentence under the big word.
    const names = joinNames(kills.map((k) => k.name));
    const credit = !names ? "Every enemy is down" : line === "Felled!" ? `${names} felled` : `${names} ${line.replace(/^Felled/, "felled")}`;
    return { victory: true, names: "Victory!", line: credit, ms: VICTORY_MS };
  }
  if (!kills.length) return null;
  return { names: joinNames(kills.map((k) => k.name)), line, ms: BANNER_MS };
}

/**
 * Follows the DM's table feed and reports enemies that just dropped. The first feed of each
 * fight only sets the baseline, so linking mid-fight or reopening Owlbear never replays old
 * kills. Returns the kills since the last call: `{ row, name, line }`.
 */
export class KillWatch {
  constructor() {
    this.fight = null;
    this.down = new Map();
  }

  update(table) {
    this.victory = false;
    const encounter = table?.encounter;
    if (!encounter) return [];
    const rows = encounter.rows || [];
    const fresh = encounter.id !== this.fight;
    const kills = [];
    const enemies = rows.filter((r) => r.kind === "enemy");
    const allDown = enemies.length > 0 && enemies.every((r) => r.down);
    // Victory: the last enemy standing just fell, in a running fight this page watched.
    this.victory = !fresh && Boolean(encounter.running) && allDown && enemies.some((r) => this.down.get(r.id) === false);
    if (!fresh && encounter.running) {
      for (const row of rows) {
        if (row.kind !== "enemy" || !row.down || !row.revealed) continue;
        if (this.down.get(row.id) !== false) continue;
        kills.push({ row: row.id, name: row.name || "Enemy", line: killLine(row.felled) });
      }
    }
    this.fight = encounter.id;
    this.down = new Map(rows.filter((r) => r.kind === "enemy").map((r) => [r.id, Boolean(r.down)]));
    return kills;
  }
}

/** The moment the DM shares, with each kill's token item when it is on the map. */
export function moment(kills, onMap, room, victory = false) {
  return {
    v: 1,
    id: (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`),
    room,
    ...(victory ? { victory: true } : {}),
    kills: kills.map((k) => ({ name: k.name, line: k.line, item: onMap?.[k.row] || null })),
  };
}

/** The DM's choices from the dashboard's Settings; each is on until the dashboard says
 * otherwise. */
export function momentSettings(table) {
  const sent = table?.markers || {};
  return { kills: sent.kill_moments !== false, victory: sent.victory !== false, pulse: sent.dying_pulse !== false };
}

/** The heartbeat on a dying player's token, `ms` into the beat: a quick double pulse
 * ("lub-dub") then a rest, about 45 beats a minute. Returns the ring's scale and opacity. */
export const BEAT_MS = 1400;
export function heartbeatFrame(ms) {
  const t = ((ms % BEAT_MS) + BEAT_MS) % BEAT_MS;
  const bump = (at, width, height) => {
    const x = (t - at) / width;
    return x < 0 || x > 1 ? 0 : height * Math.sin(Math.PI * x);
  };
  const beat = Math.max(bump(0, 260, 1), bump(300, 260, 0.7));
  return { scale: 1 + 0.12 * beat, opacity: 0.25 + 0.65 * beat };
}

/**
 * One frame of the token flash, `t` from 0 to 1: a bright disc that fades fast and a ring that
 * grows and fades, twice. Returns the disc's fill opacity and the ring's scale and opacity.
 */
export function flashFrame(t) {
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const pulse = (start) => clamp((t - start) / 0.55);
  const first = pulse(0);
  const second = pulse(0.4);
  const ring = t < 0.4 ? first : second;
  return {
    disc: 0.7 * (1 - clamp(t / 0.35)),
    ringScale: 1 + 0.9 * ring,
    ringOpacity: (1 - ring) * (t < 0.4 ? 1 : 0.8),
  };
}
