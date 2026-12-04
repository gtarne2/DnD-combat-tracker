// Background page: owns the DM's connection to the tracker for as long as the room is open,
// and keeps linked tokens in step with the encounter. The popover and the link picker talk to
// it over a BroadcastChannel, because they close often.
import OBR from "./obr-sdk-3.1.0.js";
import { BridgeClient } from "./bridge-client.js";
import { LINK, addTokens, linkOf, adoptPlayerTokens, applyPickedArt, linkToken, linkedRows, placeNewRows, removeTokens, sceneTag, syncTokens, tokenSpots, unlinkToken } from "./tokens.js";
import { autoMatch } from "./players.js";
import { insideReports, listenForDraws, syncTemplates } from "./template-sync.js";
import { TURN_BAR, TURN_BAR_POPOVER, barBox, loadPlace, loadShare, turnBar } from "./turn-order.js";
import { KILL, KillWatch, MOMENTS, moment, momentSettings } from "./moments.js";
import { flashTokens, startHeartbeats } from "./moment-effects.js";

// Send inside reports when they change, and now and then in case the helper restarted.
const RESEND_MS = 10000;
let lastInside = { key: "", at: 0 };
let lastSpots = { key: "", at: 0 };
let insideTimer = null;

const POLL_MS = 2000;
const BASE = new URL(".", import.meta.url).href;
const channel = new BroadcastChannel("aurora-obr");
const state = { role: null, connected: false, paired: false, table: null, onMap: {}, error: null, mapError: null, mapNotes: [], checkedAt: null, startedAt: Date.now() };
let client = null;
let badge = null;
let syncing = false;

function publish() {
  state.connected = Boolean(client && client.connected);
  state.paired = Boolean(client && client.paired);
  channel.postMessage({ type: "state", state });
  if (state.role !== "GM") return;
  // A small badge on the toolbar icon says the link needs attention.
  const next = state.connected && state.paired && !state.error ? "" : "!";
  if (next !== badge) {
    badge = next;
    OBR.action.setBadgeText(next || undefined).catch(() => {});
    if (next) OBR.action.setBadgeBackgroundColor("#c0392b").catch(() => {});
  }
}

async function syncMap() {
  if (!state.table || syncing) return;
  syncing = true;
  try {
    const elsewhere = await placeNewRows(state.table);
    await syncTokens(state.table);
    state.onMap = await linkedRows(state.table.room_id);
    const matches = autoMatch(state.table.room_id, await OBR.party.getPlayers(), state.table.encounter.rows);
    if (await adoptPlayerTokens(state.table, matches)) state.onMap = await linkedRows(state.table.room_id);
    state.mapNotes = await syncTemplates(state.table);
    if (elsewhere) spotNote = { until: Date.now() + 120000, text: `${elsewhere === 1 ? "One token was" : `${elsewhere} tokens were`} saved on another map, so ${elsewhere === 1 ? "it went" : "they went"} in the middle of your view.` };
    if (spotNote.until > Date.now()) state.mapNotes = [...state.mapNotes, spotNote.text];
    await reportInside();
    await reportSpots();
    state.mapError = null;
  } catch (error) {
    state.mapError = error.message || String(error);
  } finally {
    syncing = false;
  }
}

async function reportInside() {
  if (!state.table || !client || !client.paired) return;
  const { reports, note } = await insideReports(state.table);
  if (note) state.mapNotes = [...state.mapNotes, note];
  const key = JSON.stringify(reports);
  if (key === lastInside.key && Date.now() - lastInside.at < RESEND_MS) return;
  await client.request("inside", { reports });
  lastInside = { key, at: Date.now() };
}

// R109: where enemy tokens stand, so the DM can save them with a prepared fight. The scene
// gets our tag the first time, so spots are only reused on the same map.
let spotNote = { until: 0, text: "" };
async function reportSpots() {
  if (!state.table || !client || !client.paired) return;
  const spots = await tokenSpots(state.table, await sceneTag(true));
  const key = JSON.stringify(spots);
  if (key === lastSpots.key && Date.now() - lastSpots.at < RESEND_MS) return;
  await client.request("spots", { spots });
  lastSpots = { key, at: Date.now() };
}

// A template or token moved: update the suggestion once a drag pauses.
function insideSoon() {
  clearTimeout(insideTimer);
  insideTimer = setTimeout(() => {
    reportInside().catch(() => {});
    reportSpots().catch(() => {});
  }, 150);
}

// Selection sync (R95): a token selected here selects its row on the dashboard, and a row
// picked on the dashboard selects its token here. Each side follows only the other's changes.
const picked = { seq: null, sent: undefined };
async function followDashboard() {
  const selected = state.table?.selected;
  if (!selected || selected.seq === picked.seq) return;
  const first = picked.seq === null;
  picked.seq = selected.seq;
  if (first || selected.by !== "dashboard" || !selected.row) return;
  const item = state.onMap[selected.row];
  if (!item) return;
  picked.sent = selected.row;
  await OBR.player.select([item]);
}
async function followMap(selection) {
  if (!state.table || !client || !client.paired) return;
  const ids = selection || [];
  let row = null;
  if (ids.length === 1) {
    const [item] = await OBR.scene.items.getItems(ids);
    row = (item && linkOf(item, state.table.room_id)?.row) || null;
  }
  // Clearing the selection, or picking an unlinked token, leaves the dashboard alone.
  if (!row || row === picked.sent) return;
  picked.sent = row;
  await client.request("select", { row });
}

// R106: the turn bar. The DM's page shares whose turn it is in room metadata; every screen's
// page, the DM's included, shows it as a borderless popover over the map.
let sharedBar;
async function shareTurnBar() {
  if (state.role !== "GM") return;
  const linked = client && client.connected && client.paired;
  const bar = linked && loadShare() ? turnBar(state.table) : null;
  const key = JSON.stringify(bar);
  if (key === sharedBar) return;
  await OBR.room.setMetadata({ [TURN_BAR]: bar });
  sharedBar = key;
}

const barPage = { key: null, openedAt: 0, aliveAt: 0, busy: Promise.resolve() };
function placeTurnBar() {
  barPage.busy = barPage.busy.then(async () => {
    const metadata = await OBR.room.getMetadata();
    const settings = loadPlace();
    // R113: a moment keeps the bar's page open until its banner is done, even once the fight
    // has ended or when the DM doesn't share the turn bar.
    const banner = Date.now() < bannerUntil;
    if ((!metadata?.[TURN_BAR]?.now && !banner) || settings.place === "off") {
      if (barPage.key) await OBR.popover.close(TURN_BAR_POPOVER);
      barPage.key = null;
      return;
    }
    const [width, height] = await Promise.all([OBR.viewport.getWidth(), OBR.viewport.getHeight()]);
    const box = barBox(width, height, settings);
    const key = `${settings.size}:${JSON.stringify(box)}`;
    // Owlbear can close a popover on its own (Escape, a scene change), so a bar page that has
    // gone quiet is opened again.
    const quiet = barPage.key && Date.now() - barPage.openedAt > 6000 && Date.now() - barPage.aliveAt > 6000;
    if (key === barPage.key && !quiet) return;
    await OBR.popover.open({
      id: TURN_BAR_POPOVER,
      url: `${BASE}turn-bar.html?size=${encodeURIComponent(settings.size)}`,
      ...box,
      anchorReference: "POSITION",
      hidePaper: true,
      disableClickAway: true,
    });
    barPage.key = key;
    barPage.openedAt = Date.now();
  }).catch(() => {});
  return barPage.busy;
}

// R113: projector moments. The DM's page notices revealed enemies that just dropped (and the
// last enemy falling) and shares one moment in room metadata; every screen's page flashes the
// tokens on its own map and hands the line to its turn bar. The DM's heartbeat choice goes in
// room metadata too, since every screen draws its own heartbeats.
const killWatch = new KillWatch();
let sharedPulse;
async function shareKills() {
  const kills = killWatch.update(state.table);
  const settings = momentSettings(state.table);
  if (settings.pulse !== sharedPulse) {
    await OBR.room.setMetadata({ [MOMENTS]: { v: 1, pulse: settings.pulse } });
    sharedPulse = settings.pulse;
  }
  const victory = killWatch.victory && settings.victory;
  if (!victory && !(kills.length && settings.kills)) return;
  const shared = moment(kills, state.onMap, state.table.room_id, victory);
  // With kill moments off, a victory still names the last enemy but no token flashes.
  if (!settings.kills) for (const kill of shared.kills) kill.item = null;
  await OBR.room.setMetadata({ [KILL]: shared });
}

// The moment already in the room when this page opened is old news.
let seenKill = null;
let bannerUntil = 0;
let lastMoment = null;
function showKill(metadata) {
  const shared = metadata?.[KILL];
  if (!shared || shared.v !== 1 || !shared.id || shared.id === seenKill) return;
  seenKill = shared.id;
  bannerUntil = Date.now() + 5500;
  // A page that opens for the moment asks for it once it is listening.
  lastMoment = shared;
  placeTurnBar().then(() => channel.postMessage({ type: "kill", moment: shared }));
  flashTokens((shared.kills || []).map((k) => k.item)).catch(() => {});
}

async function refresh() {
  if (client && client.connected && client.paired) {
    try {
      state.table = await client.table();
      state.error = null;
      await syncMap();
      await shareKills().catch(() => {});
      await followDashboard();
    } catch (error) {
      state.error = error.message;
      if (!client.paired) state.table = null;
    }
    state.checkedAt = new Date().toISOString();
  }
  await shareTurnBar().catch(() => {});
  publish();
}

async function answer(msg, work) {
  try {
    const result = await work();
    channel.postMessage({ type: "result", id: msg.id, ok: true, result });
  } catch (error) {
    channel.postMessage({ type: "result", id: msg.id, ok: false, error: error.message || String(error) });
  }
  await syncMap();
  publish();
}

function needTable() {
  if (!state.table) throw new Error("Link the tracker first.");
  return state.table;
}

channel.onmessage = async (event) => {
  const msg = event.data || {};
  if (msg.type === "get") publish();
  if (msg.type === "turn-bar-alive") barPage.aliveAt = Date.now();
  if (msg.type === "turn-bar-ready" && lastMoment && Date.now() < bannerUntil - 1500) channel.postMessage({ type: "kill", moment: lastMoment });
  if (msg.type === "turn-bar-settings") {
    await shareTurnBar().catch(() => {});
    await placeTurnBar();
  }
  if (!client) return;
  if (msg.type === "pair") {
    try {
      await client.pair(String(msg.code || ""));
      state.error = null;
      channel.postMessage({ type: "pair-result", id: msg.id, ok: true });
      await refresh();
    } catch (error) {
      channel.postMessage({ type: "pair-result", id: msg.id, ok: false, error: error.message });
    }
  }
  if (msg.type === "forget") {
    client.forget();
    state.table = null;
    state.error = null;
    await shareTurnBar().catch(() => {});
    publish();
  }
  if (msg.type === "hp") {
    await answer(msg, () => client.request("hp", { row: msg.row, amount: msg.amount, healing: Boolean(msg.healing) }));
    await refresh();
  }
  if (msg.type === "add") await answer(msg, () => addTokens(needTable(), msg.rows || []));
  if (msg.type === "remove") await answer(msg, () => removeTokens(needTable().room_id, msg.rows || []));
  // The popover saved new art for a row: put it on that row's token now.
  if (msg.type === "art") await answer(msg, () => applyPickedArt(needTable(), msg.row));
  if (msg.type === "link") {
    await answer(msg, async () => {
      const table = needTable();
      const row = table.encounter.rows.find((r) => r.id === msg.row);
      if (!row) throw new Error("That row is no longer in the encounter.");
      if ((await linkedRows(table.room_id))[row.id]) throw new Error(`${row.name || "That row"} already has a token.`);
      await linkToken(msg.item, table.room_id, row);
      await OBR.popover.close("com.aurora-tracker/link-picker");
    });
  }
};

// R104: everyone at the table can right-click a linked token to read what its badges mean,
// without switching to their sheet.
function createRulesMenu() {
  OBR.contextMenu.create({
    id: "com.aurora-tracker/conditions",
    icons: [{
      icon: `${BASE}icon-rules.svg`,
      label: "Conditions",
      filter: { max: 1, every: [{ key: ["metadata", LINK], value: undefined, operator: "!=" }] },
    }],
    embed: { url: `${BASE}conditions.html?embed=1`, height: 160 },
    onClick(context, elementId) {
      OBR.popover.open({ id: "com.aurora-tracker/conditions", url: `${BASE}conditions.html`, width: 320, height: 300, anchorElementId: elementId });
    },
  });
}

function createMenus() {
  OBR.contextMenu.create({
    id: "com.aurora-tracker/link",
    icons: [{
      icon: `${BASE}icon-link.svg`,
      label: "Link to tracker row",
      filter: { roles: ["GM"], max: 1, every: [{ key: "layer", value: "CHARACTER" }, { key: ["metadata", LINK], value: undefined }] },
    }],
    onClick(context, elementId) {
      const item = context.items[0];
      OBR.popover.open({
        id: "com.aurora-tracker/link-picker",
        url: `${BASE}link.html?item=${encodeURIComponent(item.id)}`,
        width: 300,
        height: 360,
        anchorElementId: elementId,
      });
    },
  });
  // R98: Owlbear keeps extension entries in the token bar's ⋯ menu (right-clicking a token
  // opens it directly), so Damage or heal is an amount box right in that menu: type, then
  // Damage or Heal, with no pop-up in between.
  OBR.contextMenu.create({
    id: "com.aurora-tracker/hp",
    icons: [{
      icon: `${BASE}icon-hp.svg`,
      label: "Damage or heal",
      filter: { roles: ["GM"], max: 1, every: [
        { key: ["metadata", LINK], value: undefined, operator: "!=" },
        { key: ["metadata", LINK, "kind"], value: "companion", operator: "!=" },
      ] },
    }],
    embed: { url: `${BASE}hp.html?embed=1`, height: 76 },
    onClick(context, elementId) {
      const link = context.items[0].metadata[LINK];
      OBR.popover.open({
        id: "com.aurora-tracker/hp",
        url: `${BASE}hp.html?row=${encodeURIComponent(link.row)}`,
        width: 280,
        height: 170,
        anchorElementId: elementId,
      });
    },
  });
  OBR.contextMenu.create({
    id: "com.aurora-tracker/unlink",
    icons: [{
      icon: `${BASE}icon-link.svg`,
      label: "Unlink from tracker",
      filter: { roles: ["GM"], max: 1, every: [{ key: ["metadata", LINK], value: undefined, operator: "!=" }] },
    }],
    async onClick(context) {
      const link = context.items[0].metadata[LINK];
      await unlinkToken(context.items[0].id, link.room);
      await syncMap();
      publish();
    },
  });
}

OBR.onReady(async () => {
  state.role = await OBR.player.getRole();
  createRulesMenu();
  startHeartbeats().catch(() => {});
  if (state.role === "GM") {
    client = new BridgeClient({ onChange: () => refresh() });
    createMenus();
    setInterval(refresh, POLL_MS);
    OBR.scene.items.onChange(insideSoon);
  } else {
    // Players' extensions draw the templates they cast, so they own them.
    listenForDraws();
  }
  publish();
  seenKill = (await OBR.room.getMetadata().catch(() => ({})))?.[KILL]?.id || null;
  OBR.room.onMetadataChange((metadata) => {
    showKill(metadata);
    placeTurnBar();
  });
  setInterval(placeTurnBar, 3000);
  placeTurnBar();
  let selection = "";
  OBR.player.onChange((player) => {
    if (player.role !== state.role) location.reload();
    const next = JSON.stringify(player.selection || []);
    if (state.role === "GM" && next !== selection) {
      selection = next;
      followMap(player.selection).catch(() => {});
    }
  });
});
