// R106: the turn bar page. Every screen's extension opens it as a borderless popover over the
// map; it reads what the DM's extension shares in room metadata and redraws on each change.
import OBR from "./obr-sdk-3.1.0.js";
import { SIZES, TURN_BAR } from "./turn-order.js";
import { banner } from "./moments.js";

const $ = (id) => document.getElementById(id);
const size = new URLSearchParams(location.search).get("size");
document.documentElement.style.setProperty("--h", `${SIZES[size] || SIZES.large}px`);

function nameWithDown(element, entry) {
  element.textContent = entry.name;
  element.dataset.kind = entry.kind;
  if (entry.down) {
    const down = document.createElement("span");
    down.className = "tag";
    down.textContent = "down";
    element.append(down);
  }
}

function render(bar) {
  $("bar").hidden = !bar;
  if (!bar) return;
  $("round").textContent = String(bar.round);
  nameWithDown($("now"), bar.now);
  // R111: on the lair's turn, the label says "Lair action" and the big name is what it does.
  $("now-label").textContent = bar.now.action ? "Lair action" : "Now";
  if (bar.now.action) $("now").textContent = bar.now.action;
  const list = $("next");
  list.replaceChildren();
  for (const entry of bar.next || []) {
    const item = document.createElement("li");
    nameWithDown(item, entry);
    if (entry.round) item.dataset.round = String(entry.round);
    list.append(item);
  }
}

const shown = (metadata) => {
  const bar = metadata?.[TURN_BAR];
  return bar && bar.v === 1 && bar.now ? bar : null;
};

// Tell this screen's background page the bar is still open; it reopens a bar that went quiet.
const channel = new BroadcastChannel("aurora-obr");
const alive = () => channel.postMessage({ type: "turn-bar-alive" });

// R113: this screen's background page passes on each kill moment as it arrives.
let killTimer = null;
function showKill(moment) {
  const view = banner(moment);
  if (!view) return;
  const box = $("kill");
  box.classList.toggle("victory", Boolean(view.victory));
  $("kill-names").textContent = view.names;
  $("kill-line").textContent = view.line;
  // Restart the animation for a moment that follows close on another.
  box.hidden = true;
  void box.offsetWidth;
  box.hidden = false;
  clearTimeout(killTimer);
  box.style.setProperty("--ms", `${view.ms}ms`);
  killTimer = setTimeout(() => { box.hidden = true; }, view.ms);
}
let lastKill = null;
channel.addEventListener("message", (event) => {
  if (event.data?.type !== "kill" || event.data.moment?.id === lastKill) return;
  lastKill = event.data.moment?.id;
  showKill(event.data.moment);
});
channel.postMessage({ type: "turn-bar-ready" });
alive();
setInterval(alive, 2000);

OBR.onReady(async () => {
  render(shown(await OBR.room.getMetadata()));
  OBR.room.onMetadataChange((metadata) => render(shown(metadata)));
});
