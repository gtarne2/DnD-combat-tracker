// R106: the turn bar for the projector. This module works out what the bar shows from the
// DM's table feed and keeps each screen's choices. It has no Owlbear calls, so tests can load
// it as it is.
//
// The DM's extension writes the result to room metadata under TURN_BAR, which every Owlbear
// player can read. It therefore holds only what players already see in their own turn order:
// player and companion names, revealed enemies by their alias, and "DM turn" for an enemy the
// DM has not revealed. No row IDs, member IDs or HP.
export const TURN_BAR = "com.aurora-tracker/turn-bar";
export const TURN_BAR_POPOVER = "com.aurora-tracker/turn-bar";
/** How many turns after the current one the bar lists. */
export const AHEAD = 3;
const HIDDEN = "DM turn";

/** The name players know a row by. */
export function publicName(row) {
  if (row.kind === "enemy") return row.revealed ? row.name || "Enemy" : HIDDEN;
  // R111: a lair reads as a DM turn while its creature is hidden.
  if (row.kind === "lair") return row.revealed ? "Lair" : HIDDEN;
  return row.name || (row.kind === "companion" ? "Companion" : "Player");
}

/** Enemies at 0 HP lose their turns, as in the tracker (R102); players and companions keep
 * theirs for death saves. */
const skipped = (row) => (row.kind === "enemy" || row.kind === "lair") && row.down;

/**
 * The bar for a table feed, or null when there is nothing to show: no feed, the fight is not
 * running, or nobody has the turn. Shared companions act on their owner's turn and are left out.
 */
export function turnBar(table) {
  const encounter = table?.encounter;
  if (!encounter || !encounter.running || !encounter.current) return null;
  const rows = (encounter.rows || []).filter((row) => !row.shared);
  const at = rows.findIndex((row) => row.id === encounter.current);
  if (at < 0) return null;
  const entry = (row) => {
    const hidden = (row.kind === "enemy" || row.kind === "lair") && !row.revealed;
    const shown = { name: publicName(row), kind: hidden ? "hidden" : row.kind };
    if (row.down && row.kind !== "enemy" && row.kind !== "lair") shown.down = true;
    return shown;
  };
  const next = [];
  const round = Number(encounter.round) || 1;
  for (let step = 1; step < rows.length && next.length < AHEAD; step += 1) {
    const index = at + step;
    const row = rows[index % rows.length];
    if (skipped(row)) continue;
    const shown = entry(row);
    // The first turn of the next round says so, so the table can see the round coming.
    if (index >= rows.length && !next.some((n) => n.round)) shown.round = round + 1;
    next.push(shown);
  }
  const now = entry(rows[at]);
  // R111: on the lair's turn, the DM's pick replaces the name, under a "Lair action" label.
  if (now.kind === "lair" && rows[at].action) now.action = String(rows[at].action).slice(0, 120);
  return { v: 1, room: table.room_id, round, now, next };
}

/** The DM's choice to share the bar with the table, kept in the DM's browser. On by default. */
const SHARE_KEY = "aurora-obr-turn-bar-share";
export function loadShare() {
  try { return localStorage.getItem(SHARE_KEY) !== "false"; } catch { return true; }
}
export function saveShare(on) {
  try { localStorage.setItem(SHARE_KEY, on ? "true" : "false"); } catch {}
}

/** Where this screen shows the bar and how big, kept in this browser. Each screen (the DM's,
 * the projector's, a player's laptop) chooses for itself. */
const PLACE_KEY = "aurora-obr-turn-bar-place";
export const PLACES = ["top", "bottom", "off"];
export const SIZES = { large: 96, huge: 140 };
export function loadPlace() {
  try {
    const saved = JSON.parse(localStorage.getItem(PLACE_KEY) || "{}");
    return {
      place: PLACES.includes(saved.place) ? saved.place : "top",
      size: saved.size in SIZES ? saved.size : "large",
    };
  } catch {
    return { place: "top", size: "large" };
  }
}
export function savePlace(settings) {
  try { localStorage.setItem(PLACE_KEY, JSON.stringify(settings)); } catch {}
}

/** The popover's box for a viewport: centred, at most 1400 px wide, clear of Owlbear's own
 * toolbars on the left and right. */
export function barBox(viewportWidth, viewportHeight, settings) {
  const height = SIZES[settings.size] || SIZES.large;
  const width = Math.max(320, Math.min(1400, Math.round(viewportWidth - 200)));
  const top = settings.place === "bottom" ? Math.max(0, viewportHeight - 16) : 16;
  return {
    width,
    height,
    anchorPosition: { left: Math.round(viewportWidth / 2), top },
    anchorOrigin: { horizontal: "CENTER", vertical: settings.place === "bottom" ? "BOTTOM" : "TOP" },
    transformOrigin: { horizontal: "CENTER", vertical: settings.place === "bottom" ? "BOTTOM" : "TOP" },
  };
}
