// Damage or heal (R95). Enemies change HP in the tracker, credited to whoever's turn it is;
// players get the damage or healing on their sheet.
//
// Two ways in: a popover opened for one row (?row=), and, since R98, a box embedded in the
// token's own menu (?embed=1), which acts on the selected linked token. Owlbear puts extension
// entries in the token bar's ⋯ menu, and right-clicking a token opens that menu directly.
import OBR from "./obr-sdk-3.1.0.js";
import { rowLabel } from "./labels.js";

const LINK = "com.aurora-tracker/link";
const $ = (id) => document.getElementById(id);
const channel = new BroadcastChannel("aurora-obr");
const params = new URLSearchParams(location.search);
const embedded = params.has("embed");
let row = params.get("row");
let pending = null;
let lastState = null;
let doneTimer = null;

if (embedded) document.documentElement.dataset.embed = "true";

function setButtons(disabled) {
  for (const b of document.querySelectorAll("button")) b.disabled = disabled;
}

function render(state) {
  lastState = state;
  const found = row && state.table?.encounter.rows.find((r) => r.id === row);
  if (!found) {
    $("summary").textContent = !state.table ? "Link the tracker from the Roundtable toolbar button first."
      : embedded ? "Select one linked token." : "That row is no longer in the encounter.";
    setButtons(true);
    return;
  }
  setButtons(false);
  $("who").textContent = rowLabel(found);
  if (embedded) {
    if (!doneTimer) $("summary").textContent = found.kind === "player" ? "Sent to their sheet" : "After resistances";
    return;
  }
  $("summary").textContent = found.kind === "player"
    ? "Sends it to the player's sheet. Type the amount after resistances."
    : "Type the amount after resistances.";
}

function send(healing) {
  const amount = $("amount").valueAsNumber;
  if (!row || !Number.isInteger(amount) || amount < 1) {
    $("amount").focus();
    return;
  }
  pending = crypto.randomUUID();
  setButtons(true);
  $("error").hidden = true;
  channel.postMessage({ type: "hp", id: pending, row, amount, healing });
}

$("hp-form").addEventListener("submit", (event) => { event.preventDefault(); send(false); });
$("heal").addEventListener("click", () => send(true));

channel.onmessage = (event) => {
  const msg = event.data || {};
  if (msg.type === "state" && !pending) render(msg.state);
  if (msg.type === "result" && msg.id === pending) {
    pending = null;
    if (msg.ok && !embedded) {
      OBR.popover.close("com.aurora-tracker/hp");
      return;
    }
    setButtons(false);
    if (msg.ok) {
      // The menu stays open, so say it worked and get ready for the next amount.
      $("amount").value = "";
      $("summary").textContent = "Done ✓";
      clearTimeout(doneTimer);
      doneTimer = setTimeout(() => { doneTimer = null; if (lastState) render(lastState); }, 2500);
      $("amount").focus();
      return;
    }
    $("error").hidden = false;
    $("error").textContent = msg.error;
  }
};

// The embedded box follows the selection: one linked token, or nothing to act on.
async function followSelection(selection) {
  const ids = selection || [];
  let next = null;
  if (ids.length === 1) {
    const [item] = await OBR.scene.items.getItems(ids);
    const link = item?.metadata?.[LINK];
    if (link && link.kind !== "companion") next = link.row;
  }
  if (next !== row) {
    row = next;
    $("amount").value = "";
    $("error").hidden = true;
  }
  if (lastState) render(lastState);
}

OBR.onReady(async () => {
  try { document.documentElement.dataset.theme = (await OBR.theme.getTheme()).mode; } catch {}
  if (embedded) {
    await followSelection(await OBR.player.getSelection());
    OBR.player.onChange((player) => { followSelection(player.selection).catch(() => {}); });
  }
  channel.postMessage({ type: "get" });
});
