// Damage or heal (R95): opened from a linked token's context menu. Enemies change HP in the
// tracker, credited to whoever's turn it is; players get the damage or healing on their sheet.
import OBR from "./obr-sdk-3.1.0.js";
import { rowLabel } from "./labels.js";

const $ = (id) => document.getElementById(id);
const channel = new BroadcastChannel("aurora-obr");
const row = new URLSearchParams(location.search).get("row");
let pending = null;

function render(state) {
  const found = state.table?.encounter.rows.find((r) => r.id === row);
  if (!found) {
    $("summary").textContent = state.table ? "That row is no longer in the encounter." : "Link the tracker from the Aurora toolbar button first.";
    for (const b of document.querySelectorAll("button")) b.disabled = true;
    return;
  }
  $("who").textContent = rowLabel(found);
  $("summary").textContent = found.kind === "player"
    ? "Sends it to the player's sheet. Type the amount after resistances."
    : "Type the amount after resistances.";
}

function send(healing) {
  const amount = $("amount").valueAsNumber;
  if (!Number.isInteger(amount) || amount < 1) {
    $("amount").focus();
    return;
  }
  pending = crypto.randomUUID();
  for (const b of document.querySelectorAll("button")) b.disabled = true;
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
    if (msg.ok) {
      OBR.popover.close("com.aurora-tracker/hp");
      return;
    }
    for (const b of document.querySelectorAll("button")) b.disabled = false;
    $("error").hidden = false;
    $("error").textContent = msg.error;
  }
};

OBR.onReady(async () => {
  try { document.documentElement.dataset.theme = (await OBR.theme.getTheme()).mode; } catch {}
  channel.postMessage({ type: "get" });
});
