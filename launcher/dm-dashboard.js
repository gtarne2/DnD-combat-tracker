// R110: round player portraits for the party list and turn order. The same helper lives in the
// character sheet's portrait.js; the DM page doesn't load that file, so it is repeated here.
window.partyAvatar = (() => {
  // Ring colours, matching the Owlbear extension's class icons.
  const CLASS_COLOURS = {
    artificer: "#d59139", barbarian: "#e7623e", bard: "#ab6dac", "blood hunter": "#b8292f",
    cleric: "#91a1b2", druid: "#7a9a3b", fighter: "#a0674e", monk: "#51a5c5",
    paladin: "#c9ad57", ranger: "#4f9a6c", rogue: "#8d8f8a", sorcerer: "#c33b3b",
    warlock: "#8b52b0", wizard: "#4a76d0",
  };
  function classColour(text) {
    const words = String(text || "").toLowerCase();
    let best = null;
    for (const [name, colour] of Object.entries(CLASS_COLOURS)) {
      const at = words.indexOf(name);
      if (at >= 0 && (!best || at < best.at)) best = {at, colour};
    }
    return best?.colour || "#4f8cff";
  }
  /** A round avatar. `look` is {class, portrait} as the room shares it. */
  function make(look, name) {
    const node = document.createElement("span");
    node.className = "party-avatar";
    node.setAttribute("aria-hidden", "true");
    node.style.setProperty("--ring", classColour(look?.class));
    if (look?.portrait) {
      const image = document.createElement("img");
      image.alt = "";
      image.src = look.portrait;
      node.append(image);
    } else {
      node.textContent = String(name || "?").trim().charAt(0).toUpperCase() || "?";
    }
    return node;
  }
  return {make, classColour};
})();

// DM settings: assists and layout choices, kept in this browser. Other scripts read them with
// dmSettings.get(name) and listen for "dm-settings-change".
const dmSettings = (() => {
  const KEY = "aurora-dm-settings-v1";
  const DEFAULTS = {focusedScreen: true, autoSaves: true, assistDefault: false, assistTicks: false, quickHit: false, openMore: false, autoSeat: true, autoRoll: false, rollHp: false, tokenBloodied: false, tokenHpBars: false, tokenKills: true, tokenVictory: true, tokenDying: true};
  const values = {...DEFAULTS};
  try { Object.assign(values, JSON.parse(localStorage.getItem(KEY)) || {}); } catch {}
  const dialog = document.getElementById("dm-settings");
  const inputs = [...dialog.querySelectorAll("[data-dm-setting]")];
  const more = () => document.querySelectorAll("details.dm-more");
  for (const input of inputs) {
    input.checked = Boolean(values[input.dataset.dmSetting]);
    input.addEventListener("change", () => {
      values[input.dataset.dmSetting] = input.checked;
      try { localStorage.setItem(KEY, JSON.stringify(values)); } catch {}
      if (input.dataset.dmSetting === "openMore") for (const details of more()) details.open = input.checked;
      document.dispatchEvent(new Event("dm-settings-change"));
    });
  }
  if (values.openMore) for (const details of more()) details.open = true;
  // R107: colour palette, shared with character sheets through one browser key. The page's
  // first script already applied it; this wires the picker and follows changes from other tabs.
  const PALETTE_KEY = "roundtable-palette-v1";
  const palettes = [...document.querySelectorAll("[data-palette-choice]")];
  const applyPalette = (name) => {
    const known = palettes.some((input) => input.value === name) ? name : "midnight";
    if (known === "midnight") delete document.documentElement.dataset.palette;
    else document.documentElement.dataset.palette = known;
    for (const input of palettes) input.checked = input.value === known;
  };
  try { applyPalette(localStorage.getItem(PALETTE_KEY)); } catch { applyPalette("midnight"); }
  for (const input of palettes) {
    input.addEventListener("change", () => {
      if (!input.checked) return;
      applyPalette(input.value);
      try { localStorage.setItem(PALETTE_KEY, input.value); } catch {}
    });
  }
  window.addEventListener("storage", (event) => { if (event.key === PALETTE_KEY) applyPalette(event.newValue); });
  document.getElementById("dm-settings-open").onclick = () => dialog.showModal();
  return {get: name => Boolean(values[name] ?? DEFAULTS[name])};
})();

// R110: a click outside any pop-up does what its Close or Cancel button does (Escape already
// closes them). Only a press that starts and ends outside counts, so dragging to select text
// in a form never closes it.
;(() => {
  const outside = (dialog, event) => {
    if (event.target !== dialog) return false;
    const box = dialog.getBoundingClientRect();
    return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
  };
  function dismiss(dialog) {
    const named = [...dialog.querySelectorAll("button")].filter(button => button.closest("dialog") === dialog);
    const control = named.find(button => button.matches("[data-close], [id$='-cancel'], [id$='-close']"))
      || named.find(button => button.closest("form[method=dialog]") && /^(close|cancel)$/i.test(button.textContent.trim()))
      || named.find(button => /^(close|cancel)$/i.test(button.textContent.trim()));
    if (control && !control.disabled) { control.click(); return; }
    if (dialog.dispatchEvent(new Event("cancel", {cancelable: true}))) dialog.close();
  }
  let pressed = null;
  document.addEventListener("pointerdown", event => {
    const dialog = event.target instanceof HTMLDialogElement && event.target.open ? event.target : null;
    pressed = dialog && outside(dialog, event) ? dialog : null;
  }, true);
  document.addEventListener("click", event => {
    const dialog = pressed;
    pressed = null;
    if (dialog && dialog.open && outside(dialog, event)) dismiss(dialog);
  }, true);
})();

// R110: the keyboard shortcut list, from the ? button or the ? key.
;(() => {
  const dialog = document.getElementById("dm-shortcuts");
  if (!dialog) return;
  document.getElementById("dm-shortcuts-open").onclick = () => dialog.showModal();
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.key !== "?" || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    dialog.showModal();
  });
})();

const renderDmParty = (() => {
  const rows = document.getElementById("dm-party-list");
  const hint = document.getElementById("dm-join-hint");
  const empty = document.getElementById("dm-empty");
  const ac = document.getElementById("dm-show-ac");
  const dialog = document.getElementById("dm-inspector");
  const content = document.getElementById("dm-inspector-content");
  const setting = "aurora-dm-show-ac";
  try { ac.checked = localStorage.getItem(setting) !== "false"; } catch {}

  let lastState;
  let signature;
  let inspector;
  let inspectorSignature;

  function node(tag, value, className) {
    const element = document.createElement(tag);
    if (value != null) element.textContent = value;
    if (className) element.className = className;
    return element;
  }
  // R97: our own icons (icons/*.svg) are CSS-mask spans; "icon" keeps the sprite icons' sizing and colours.
  const ownIcon = name => {
    const mark = document.createElement("span");
    mark.className = "icon ri";
    mark.dataset.icon = name;
    mark.setAttribute("aria-hidden", "true");
    return mark;
  };
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#gi-" + name);
    svg.append(use);
    return svg;
  }
  // Fill fraction and colour band for an HP bar. Unknown values render an empty track.
  function hpMeter(current, max) {
    const meter = node("span", null, "dm-hp-meter");
    const fill = node("span", null, "dm-hp-fill");
    const ratio = max > 0 && current != null ? Math.max(0, Math.min(1, current / max)) : 0;
    fill.style.width = (ratio * 100).toFixed(1) + "%";
    meter.dataset.band = current == null || !max ? "unknown" : current === 0 ? "down" : ratio <= .25 ? "low" : ratio <= .5 ? "hurt" : "healthy";
    meter.append(fill);
    return meter;
  }
  const shown = value => value ?? "—";
  const hp = vitals => !vitals ? "—" : shown(vitals.current_hp) + " / " + shown(vitals.max_hp);
  const presence = member => member.online ? "Online" : member.inspection ? "Offline · stale" : "Offline";
  function clearInspector() {
    inspector = null;
    inspectorSignature = null;
    content.replaceChildren();
    document.getElementById("dm-inspector-title").textContent = "Character inspector";
    document.getElementById("dm-inspector-presence").textContent = "";
  }
  dialog.addEventListener("close", () => { if (!dialog.open) clearInspector(); });

  function renderInspector(member) {
    if (!member?.inspection) {
      clearInspector();
      if (dialog.open) dialog.close();
      return;
    }
    const next = JSON.stringify([member.member_id, member.name, member.online, member.inspection]);
    if (next === inspectorSignature) return;
    inspectorSignature = next;
    document.getElementById("dm-inspector-title").textContent = member.name;
    document.getElementById("dm-inspector-presence").textContent = presence(member);
    content.replaceChildren();

    const {vitals, details} = member.inspection;
    content.append(...dmCharacterSections(vitals, details));
  }

  function render(state) {
    lastState = state;
    const members = (state?.members || []).filter(member => member.member_id !== state.self_id);
    if (inspector) renderInspector(members.find(member => member.member_id === inspector));
    const next = JSON.stringify([state?.ended, Boolean(state), ac.checked, members, dmInspiring(state)]);
    if (next === signature) return;
    signature = next;
    const focused = document.activeElement.dataset.inspectMember;
    rows.hidden = !members.length;
    empty.hidden = Boolean(members.length);
    hint.hidden = Boolean(members.length || !state || state.ended);
    empty.textContent = !state ? "Waiting for the party helper." : state.ended ? "Room closed." : "Waiting for players to join.";
    const rowFor = member => lastState?.combat?.rows?.find(row => row.damage_recipient === member.member_id);
    function showInTurnPanel(member) {
      const row = rowFor(member);
      const order = document.getElementById("dm-order");
      if (!row || !order || ![...order.options].some(option => option.value === row.id)) return false;
      order.value = row.id;
      order.dispatchEvent(new Event("change"));
      document.getElementById("dm-enemy-detail")?.scrollIntoView({block: "nearest", behavior: "smooth"});
      return true;
    }
    rows.replaceChildren(...members.map(member => {
      const card = node("article", null, "dm-member");
      card.dataset.member = member.member_id;
      card.dataset.presence = member.online ? "online" : "offline";
      const head = node("header", null, "dm-member-head");
      const name = node("h3", member.name, "dm-member-name");
      const who = node("span", null, "dm-member-who");
      who.append(partyAvatar.make(member.look, member.name), name);
      // Clicking the name shows the player in the middle panel when they're in the turn order.
      name.classList.add("dm-member-link");
      name.title = "Show " + member.name + " in the turn panel";
      name.onclick = () => {
        if (showInTurnPanel(member) || !member.inspection) return;
        inspector = member.member_id;
        renderInspector(member);
        dialog.showModal();
      };
      if (members.some(other => other.member_id !== member.member_id && other.name === member.name)) {
        name.append(node("small", member.member_id.slice(0, 8)));
      }
      const status = node("span", null, "dm-presence");
      status.append(node("span", null, "dm-dot"), node("span", presence(member)));
      head.append(who, status);
      card.append(head);
      const vitals = member.inspection?.vitals;
      const foot = node("span", null, "dm-member-foot");
      if (vitals) {
        const hpRow = node("div", null, "dm-hp-row");
        const hpValue = node("span", null, "dm-hp-text");
        hpValue.append(ownIcon("hp"), node("span", hp(vitals), "dm-hp-value"));
        if (vitals.temporary_hp) hpValue.append(node("span", "+" + vitals.temporary_hp + " temp", "dm-temp"));
        hpRow.append(hpValue, hpMeter(vitals.current_hp, vitals.max_hp));
        const stats = node("div", null, "dm-member-stats");
        if (ac.checked) {
          const shield = node("span", null, "dm-stat dm-ac");
          shield.title = "Armor Class";
          shield.append(icon("checked-shield"), node("span", "AC", "dm-stat-label"), node("strong", shown(vitals.effective_ac)));
          stats.append(shield);
        }
        if (vitals.initiative != null) {
          const init = node("span", null, "dm-stat");
          init.title = "Initiative bonus";
          init.append(icon("dice-twenty-faces-twenty"), node("span", "Init", "dm-stat-label"), node("strong", String(vitals.initiative)));
          stats.append(init);
        }
        const tags = node("div", null, "dm-tags");
        const dying = dmDeathSaves(vitals);
        if (dying) tags.append(node("span", dying, "dm-tag dm-dying"));
        for (const condition of vitals.conditions) tags.append(withConditionRule(node("span", condition, "dm-tag dm-condition"), condition));
        if (vitals.concentration) {
          const focus = node("span", null, "dm-tag dm-concentration");
          focus.append(icon("magic-swirl"), node("span", vitals.concentration));
          tags.append(focus);
        }
        if (vitals.inspiration) tags.append(node("span", "★ Inspiration", "dm-tag dm-inspired"));
        card.append(hpRow, stats);
        stats.append(foot);
        if (tags.childElementCount) card.append(tags);
      }
      if (!vitals?.inspiration && !state.ended) foot.append(dmInspireButton(state, member.member_id));
      if (member.inspection) {
        const button = node("button");
        button.type = "button";
        button.dataset.inspectMember = member.member_id;
        button.setAttribute("aria-label", "Inspect " + name.textContent);
        button.append(icon("magnifying-glass"), node("span", "Inspect"));
        // A player in the turn order opens in the middle panel, like any other row; one who
        // isn't seated yet opens in the pop-up.
        button.onclick = () => {
          if (showInTurnPanel(member)) return;
          inspector = member.member_id;
          renderInspector(member);
          dialog.showModal();
        };
        foot.append(button);
      } else {
        const tag = node("span", "Name only", "dm-tag dm-private");
        tag.title = "Sharing only their name. Players choose what to share in Session → Party.";
        foot.append(tag);
      }
      if (!vitals) card.append(foot);
      return card;
    }));
    if (focused) (rows.querySelector(`[data-inspect-member="${CSS.escape(focused)}"]`) || ac).focus({preventScroll:true});
  }
  ac.onchange = () => {
    try { localStorage.setItem(setting, String(ac.checked)); } catch {}
    render(lastState);
  };
  return render;
})();

// Shared character details, as sections. Used by the inspector and by the turn order card when
// the DM selects a player. Long lists (attacks, spells, features, inventory) fold away when
// `folded` is set, so the turn card stays short.
// R89: a dying player's death saves, as a short phrase for DM cards and lists.
// R117: player ids with an Inspiration award on its way, and the button that sends one.
function dmInspiring(room) {
  return (room?.offers || []).filter(offer => offer.effect.kind === "inspiration" && offer.sender === room.self_id
    && ["pending", "claimed"].includes(offer.status)).map(offer => offer.recipient);
}
function dmInspireButton(room, member) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "dm-inspire";
  const sending = dmInspiring(room).includes(member);
  button.textContent = sending ? "★ Sending…" : "★ Inspire";
  button.disabled = sending;
  button.title = "Give Heroic Inspiration";
  button.onclick = () => document.dispatchEvent(new CustomEvent("dm-award-inspiration", {detail: {member}}));
  return button;
}

function dmDeathSaves(vitals) {
  const saves = vitals?.death_saves;
  if (!saves) return null;
  if (saves.dead) return "Dead";
  if (saves.stable) return "Stable at 0 HP";
  return "Dying · " + saves.successes + " success" + (saves.successes === 1 ? "" : "es") + ", "
    + saves.failures + " failure" + (saves.failures === 1 ? "" : "s");
}

function dmCharacterSections(vitals, details, {folded = false, withVitals = true} = {}) {
  const node = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value != null) element.textContent = value;
    if (className) element.className = className;
    return element;
  };
  const shown = value => value ?? "—";
  const sections = [];
  function facts(title, values) {
    if (!values || !Object.keys(values).length) return;
    const list = node("dl");
    for (const [label, value] of Object.entries(values)) {
      const item = node("div");
      item.append(node("dt", label), node("dd", shown(value)));
      list.append(item);
    }
    const section = node("section");
    section.append(node("h3", title), list);
    sections.push(section);
  }
  if (withVitals && vitals) facts("Vitals", {
    HP: vitals ? shown(vitals.current_hp) + " / " + shown(vitals.max_hp) : "—", "Temp HP": vitals.temporary_hp, AC: vitals.effective_ac,
    Initiative: vitals.initiative, Conditions: (vitals.conditions || []).join(", ") || "None",
    Concentration: vitals.concentration ?? "None",
    ...(dmDeathSaves(vitals) ? {"Death saves": dmDeathSaves(vitals)} : {}),
  });
  if (!details) return sections;
  facts("Ability scores", details.ability_scores);
  facts("Saving throws", details.saves);
  facts("Skills", details.skills);
  facts("Resources remaining", details.resources);
  for (const [key, title] of [["attacks", "Attacks"], ["spells", "Spells"], ["features", "Features"], ["inventory", "Inventory"]]) {
    if (!details[key]?.length) continue;
    const section = node(folded ? "details" : "section");
    if (folded) {
      section.className = "dm-fold";
      section.append(node("summary", title + " (" + details[key].length + ")"));
    } else section.append(node("h3", title));
    for (const {name, rules} of details[key]) {
      const rule = node("article");
      rule.append(node("h4", name));
      if (rules) rule.append(node("p", rules));
      section.append(rule);
    }
    sections.push(section);
  }
  return sections;
}

// Owlbear Rodeo link (stage O1): show the pairing code and whether an extension is connected.
;(() => {
  const panel = document.getElementById("dm-owlbear");
  const url = document.body.dataset.partyUrl;
  if (!panel || !url) return;
  const code = document.getElementById("dm-owlbear-code");
  const state = document.getElementById("dm-owlbear-state");
  const port = document.getElementById("dm-owlbear-port");
  const unpair = document.getElementById("dm-owlbear-disconnect");
  const help = panel.querySelector(".dm-owlbear-help");
  const helpMarkup = help.innerHTML;
  async function call(action, body) {
    const response = await fetch(url + "/" + action, {method:"POST", cache:"no-store", referrerPolicy:"no-referrer",
      ...(body ? {headers:{"content-type":"application/json"}, body:JSON.stringify(body)} : {})});
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }
  // R98: HP on tokens lives in Settings; the helper passes it to the extension. Sent again
  // whenever the helper's copy differs, such as after a helper restart.
  // R113: the projector moments ride along with the markers.
  const markers = () => ({bloodied: dmSettings.get("tokenBloodied"), hp_bars: dmSettings.get("tokenHpBars"),
    kill_moments: dmSettings.get("tokenKills"), victory: dmSettings.get("tokenVictory"), dying_pulse: dmSettings.get("tokenDying")});
  async function syncMarkers(link) {
    const want = markers();
    if (link.markers && Object.keys(want).every(key => link.markers[key] === want[key])) return;
    try { await call("owlbear_markers", want); } catch {}
  }
  document.addEventListener("dm-settings-change", () => { if (!stopped) call("owlbear_markers", markers()).catch(() => {}); });
  function show(link) {
    panel.hidden = false;
    code.textContent = link.code;
    const linked = link.sessions > 0 && link.last_seen != null && link.last_seen < 15;
    state.dataset.linked = String(linked);
    state.textContent = linked ? "Linked" : link.sessions > 0 ? "Paired, bridge window closed" : "Not linked";
    // A pairing is remembered on this PC (R93), so a code is only needed the first time.
    if (link.sessions > 0) help.textContent = "Owlbear stays paired on this PC. If it isn't linked, open the Roundtable extension in Owlbear and click Open bridge window. The code is only for pairing another browser.";
    else if (help.innerHTML !== helpMarkup) help.innerHTML = helpMarkup;
    unpair.hidden = link.sessions === 0;
    port.hidden = link.port === 47831;
    port.textContent = "Port 47831 was busy, so the bridge uses port " + link.port + ". Enter it under Different port in the extension.";
  }
  let stopped = false;
  async function refresh() {
    if (stopped) return;
    try {
      const link = await call("owlbear");
      show(link);
      await syncMarkers(link);
    }
    catch (error) {
      // Player rooms and older helpers have no Owlbear link: keep the panel hidden.
      if (/DM rooms|unavailable/i.test(error.message)) { stopped = true; panel.hidden = true; }
    }
  }
  document.getElementById("dm-owlbear-new").addEventListener("click", async () => show(await call("owlbear_code")));
  unpair.addEventListener("click", async () => show(await call("owlbear_disconnect")));
  refresh();
  setInterval(refresh, 3000);
})();
