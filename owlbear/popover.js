// Popover UI. The background page owns the connection; this page only shows its state and
// opens the bridge window, which needs a click from the DM.
import OBR, { buildImageUpload } from "./obr-sdk-3.1.0.js";
import { DEFAULT_PORT, bridgeUrl, savePort, savedPort } from "./bridge-client.js";
import { loadMarkerSettings, markerSettings, saveMarkerSettings, artKey, artSearch, artTag, chooseArt as rememberArt, loadArt, portraitFile, portraitWaiting, saveArt } from "./tokens.js";
import { loadMatches, saveMatch } from "./players.js";
import { describeToken, renderKey, renderToken } from "./conditions.js";
import { KIND, rowLabel } from "./labels.js";
import { loadPlace, loadShare, savePlace, saveShare } from "./turn-order.js";

const $ = (id) => document.getElementById(id);
const channel = new BroadcastChannel("aurora-obr");
let state = null;
let pairing = null;
let players = [];
const waiting = new Set();
let note = null;

/** Show an action error until the next action; the tracker's own error wins. */
function showError(text) {
  note = text || null;
  const shown = state?.error || note;
  $("error").hidden = !shown;
  $("error").textContent = shown || "";
}

/** Ask the background page to do something with tokens; it answers with a result message. */
function ask(type, fields) {
  const id = crypto.randomUUID();
  waiting.add(id);
  note = null;
  channel.postMessage({ type, id, ...fields });
  render();
}

function button(label, onClick, title) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "small";
  b.textContent = label;
  if (title) b.title = title;
  b.disabled = waiting.size > 0;
  b.addEventListener("click", onClick);
  return b;
}

// Owlbear's asset picker opens on the creature type or class, which matches its built-in
// Characters art (Dragon, Beast, Artificer and so on).
async function chooseArt(row) {
  try {
    const picked = await OBR.assets.downloadImages(false, artSearch(row), "CHARACTER");
    if (picked && picked[0]) {
      rememberArt(row, picked[0]);
      ask("art", { row: row.id });
    }
  } catch (error) {
    showError(error.message || String(error));
  }
}

/**
 * R104: Owlbear won't take an image straight from the tracker, so the player's portrait goes
 * into the DM's Owlbear storage through Owlbear's own upload, and the picker then opens on it.
 * One pick puts it on the token and is remembered for that player.
 */
async function usePortrait(row) {
  const upload = portraitFile(row);
  if (!upload) {
    showError("That portrait isn't an image Owlbear can take.");
    return;
  }
  try {
    const image = buildImageUpload(upload.file).name(upload.name).dpi(160).offset({ x: 80, y: 80 }).build();
    await OBR.assets.uploadImages([image], "CHARACTER");
    const picked = await OBR.assets.downloadImages(false, upload.name, "CHARACTER");
    if (picked && picked[0]) {
      rememberArt(row, picked[0], artTag(row.look.portrait));
      ask("art", { row: row.id });
    }
  } catch (error) {
    showError(error.message || String(error));
  }
}

function forgetArt(row) {
  saveArt(artKey(row), null);
  ask("art", { row: row.id });
}

function setSummary(text, tone) {
  $("summary").textContent = text;
  $("summary").dataset.tone = tone || "";
}

function renderRows(table) {
  const list = $("rows");
  list.replaceChildren();
  const encounter = table?.encounter;
  // R111: lair turns have no token, so the token list leaves them out.
  const rows = (encounter?.rows || []).filter((row) => row.kind !== "lair");
  const onMap = state.onMap || {};
  const art = loadArt();
  $("encounter-title").textContent = encounter?.running ? `Encounter · round ${encounter.round}` : "Encounter (not started)";
  $("rows-empty").hidden = rows.length > 0;
  const missing = rows.filter((row) => !onMap[row.id]).map((row) => row.id);
  $("add-all").disabled = !missing.length || waiting.size > 0;
  $("add-all").onclick = () => ask("add", { rows: missing });
  for (const row of rows) {
    const item = document.createElement("li");
    item.dataset.current = String(row.id === encounter.current);
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = rowLabel(row) + (row.down ? " · down" : "");
    name.title = KIND[row.kind] || row.kind;
    const actions = document.createElement("span");
    actions.className = "actions";
    const hasArt = Boolean(art[artKey(row)]);
    const artTitle = row.kind === "enemy" && row.template ? `Art for every ${row.template.name}. Other monsters keep their own.` : "Token art.";
    if (portraitWaiting(row, art)) {
      const fresh = art[artKey(row)]?.portrait;
      actions.append(button(fresh ? "New portrait…" : "Portrait…", () => usePortrait(row),
        "Upload this player's portrait to your Owlbear storage, then pick it for their token."));
    }
    actions.append(button(hasArt ? "Art ✓" : "Art…", () => chooseArt(row), artTitle));
    if (hasArt) actions.append(button("×", () => forgetArt(row), "Go back to the default art"));
    if (onMap[row.id]) {
      const mark = document.createElement("span");
      mark.className = "on-map";
      mark.textContent = "on map";
      actions.append(mark, button("Remove", () => ask("remove", { rows: [row.id] }), "Remove its token, or unlink a token you placed"));
    } else {
      actions.append(button("Add", () => ask("add", { rows: [row.id] })));
    }
    item.append(name, actions);
    list.append(item);
  }
}

function renderPlayers(table) {
  const list = $("players");
  list.replaceChildren();
  const members = table.encounter.rows.filter((row) => row.kind === "player");
  const matches = loadMatches(table.room_id);
  if (!players.length) {
    const item = document.createElement("li");
    item.textContent = "No players have joined this Owlbear room.";
    list.append(item);
    return;
  }
  for (const player of players) {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = player.name;
    const select = document.createElement("select");
    select.setAttribute("aria-label", `Tracker character for ${player.name}`);
    select.append(new Option("Not matched", ""));
    for (const member of members) select.append(new Option(member.name || "Unnamed", member.member_id));
    select.value = matches[player.id] || "";
    select.addEventListener("change", () => saveMatch(table.room_id, player.id, select.value));
    item.append(name, select);
    list.append(item);
  }
}

function render() {
  if (!state || !state.role) return;
  const gm = state.role === "GM";
  $("turn-bar-settings").hidden = false;
  $("turn-bar-share-row").hidden = !gm;
  $("gm-view").hidden = !gm;
  $("player-view").hidden = gm;
  if (!gm) {
    setSummary("Player view");
    showSelected();
    return;
  }
  $("step-bridge").dataset.done = String(state.connected);
  $("step-pair").hidden = !state.connected || state.paired;
  $("linked").hidden = !(state.connected && state.paired && state.table);
  if (state.table) {
    renderRows(state.table);
    renderPlayers(state.table);
    renderMarkerSettings(state.table);
  }
  const mapText = state.mapError ? `Map: ${state.mapError}` : (state.mapNotes || []).join(" ");
  $("map-error").hidden = !mapText;
  $("map-error").textContent = mapText;
  // After an Owlbear reload the open bridge window finds the extension again within a few seconds.
  if (!state.connected && Date.now() - (state.startedAt || 0) < 8000) setSummary("Reconnecting to the bridge window…");
  else if (!state.connected) setSummary("Not connected. Open the bridge window.", "bad");
  else if (!state.paired) setSummary("Bridge open. Enter the pairing code.");
  else if (state.error) setSummary("Linked, but the last update failed.", "bad");
  else setSummary("Linked to the tracker.", "ok");
  showError(note);
}

channel.onmessage = (event) => {
  const msg = event.data || {};
  if (msg.type === "state") {
    state = msg.state;
    render();
  }
  if (msg.type === "result" && waiting.delete(msg.id)) {
    render();
    if (!msg.ok) showError(msg.error);
  }
  if (msg.type === "pair-result" && msg.id === pairing) {
    pairing = null;
    $("pair-form").querySelector("button").disabled = false;
    if (msg.ok) $("code").value = "";
    else {
      showError(msg.error);
    }
  }
};

$("port").value = String(savedPort());
$("port").addEventListener("change", () => {
  const port = Number($("port").value);
  if (Number.isInteger(port) && port > 0 && port < 65536) savePort(port);
  else $("port").value = String(DEFAULT_PORT);
});

$("open-bridge").addEventListener("click", () => {
  const popup = window.open(bridgeUrl(), "aurora-obr-bridge", "popup,width=440,height=220");
  if (!popup) {
    showError("Chrome blocked the window. Allow pop-ups for owlbear.rodeo and try again.");
  }
});

$("pair-form").addEventListener("submit", (event) => {
  event.preventDefault();
  pairing = crypto.randomUUID();
  $("pair-form").querySelector("button").disabled = true;
  channel.postMessage({ type: "pair", id: pairing, code: $("code").value });
  const mine = pairing;
  setTimeout(() => {
    if (pairing !== mine) return;
    pairing = null;
    $("pair-form").querySelector("button").disabled = false;
    showError("No answer from the tracker. Check that the bridge window is open.");
  }, 15000);
});

// R106: turn bar choices. Place and size are this screen's; sharing is the DM's.
{
  const settings = loadPlace();
  $("turn-bar-place").value = settings.place;
  $("turn-bar-size").value = settings.size;
  $("turn-bar-share").checked = loadShare();
  const changed = () => {
    savePlace({ place: $("turn-bar-place").value, size: $("turn-bar-size").value });
    saveShare($("turn-bar-share").checked);
    channel.postMessage({ type: "turn-bar-settings" });
  };
  for (const id of ["turn-bar-place", "turn-bar-size", "turn-bar-share"]) $(id).addEventListener("change", changed);
}

$("forget").addEventListener("click", () => channel.postMessage({ type: "forget" }));

// R104: the token a player has selected, and what its badges mean.
let selection = [];
async function showSelected() {
  const described = selection.length === 1 ? await describeToken(selection[0]).catch(() => null) : null;
  $("selected-name").textContent = described ? described.name : "Selected token";
  renderToken($("selected-rules"), described);
}
renderKey($("badge-key-player"));
renderKey($("badge-key-dm"));

OBR.onReady(async () => {
  try {
    selection = (await OBR.player.getSelection()) || [];
    OBR.player.onChange((player) => { selection = player.selection || []; if (state?.role !== "GM") showSelected(); });
    OBR.scene.items.onChange(() => { if (state?.role !== "GM") showSelected(); });
  } catch {}
  try {
    document.documentElement.dataset.theme = (await OBR.theme.getTheme()).mode;
    OBR.theme.onChange((theme) => { document.documentElement.dataset.theme = theme.mode; });
  } catch {}
  const party = async () => {
    try { players = await OBR.party.getPlayers(); } catch { players = []; }
    render();
  };
  OBR.party.onChange(party);
  await party();
  channel.postMessage({ type: "get" });
});

// R98: once the helper passes the DM dashboard's Settings, they decide and the toggles here
// only show them. An older helper leaves the choice to these toggles.
function renderMarkerSettings(table) {
  const settings = markerSettings(table);
  const bloodied = document.getElementById("marker-bloodied");
  const bars = document.getElementById("marker-hp-bars");
  bloodied.disabled = bars.disabled = settings.fromDashboard;
  document.getElementById("marker-hint").textContent = settings.fromDashboard
    ? "Set in the DM dashboard under Settings, Owlbear tokens. Neither shows numbers."
    : "Off by default, so HP stays secret. Neither shows numbers. Kept in this browser.";
  if (settings.fromDashboard) {
    bloodied.checked = settings.bloodied;
    bars.checked = settings.hpBars;
  }
}

// R91: HP on tokens. The background reads these on its next refresh.
{
  const settings = loadMarkerSettings();
  const bloodied = document.getElementById("marker-bloodied");
  const bars = document.getElementById("marker-hp-bars");
  bloodied.checked = settings.bloodied;
  bars.checked = settings.hpBars;
  const save = () => saveMarkerSettings({ bloodied: bloodied.checked, hpBars: bars.checked });
  bloodied.addEventListener("change", save);
  bars.addEventListener("change", save);
}
