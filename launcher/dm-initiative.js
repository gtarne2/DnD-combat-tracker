function setupDmInitiative(request, refresh) {
  const el = id => document.getElementById(id);
  const panel = el("dm-initiative");
  const order = el("dm-order");
  const dialog = el("dm-enemy");
  const form = el("dm-enemy-form");
  const status = el("dm-initiative-status");
  const send = initiativeWriter(request);
  let room, editing, busy = false, signature, damageSignature, currentEnemy, wasRunning = null;
  const selected = () => room?.combat?.rows.find(row => row.id === order.value);
  // R111: a lair's turn on 20. Its creature's row, whether that creature is down (the turn is
  // skipped), and what the DM picked for a round.
  const lairOwner = row => row?.lair?.owner ? room?.combat?.rows.find(r => r.id === row.lair.owner) : null;
  const lairSkipped = row => lairOwner(row)?.enemy?.hp === 0;
  const lairPick = (row, round) => [...(row?.lair?.used || [])].reverse().find(u => u.round === round)?.action;
  const lairOf = row => row?.enemy ? room?.combat?.rows.find(r => r.lair?.owner === row.id) : null;
  // Enemies go by the alias players know them by. The monster type follows in small text when
  // the alias doesn't already say it.
  const shownName = row => row.enemy?.alias || row.name;
  const typeName = row => {
    const enemy = row.enemy;
    if (!enemy) return "";
    const type = enemy.template?.monster?.name || String(enemy.name || "").replace(/\s+\d{1,3}$/, "");
    return type && !shownName(row).toLowerCase().startsWith(type.toLowerCase()) ? type : "";
  };
  const make = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const icon = name => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#gi-" + name);
    svg.append(use);
    return svg;
  };
  // R97: our own icons (icons/*.svg) are CSS-mask spans; "icon" keeps the sprite icons' sizing and colours.
  const ownIcon = name => {
    const mark = document.createElement("span");
    mark.className = "icon ri";
    mark.dataset.icon = name;
    mark.setAttribute("aria-hidden", "true");
    return mark;
  };
  // R97: our own stroke icons (icons/*.svg, drawn by CSS masks) for the 5e conditions.
  const CONDITION_ICONS = new Set(["blinded","charmed","deafened","exhaustion","frightened","grappled","incapacitated","invisible","paralyzed","petrified","poisoned","prone","restrained","stunned","unconscious","concentrating"]);
  const conditionIcon = name => {
    let key = String(name || "").trim().toLowerCase().split(/[\s(·]/)[0];
    if (key === "concentrating") key = "concentration";
    else if (key === "death-save") key = "death-save";
    else if (!CONDITION_ICONS.has(key)) return null;
    const mark = make("span", null, "ri");
    mark.dataset.icon = key;
    mark.setAttribute("aria-hidden", "true");
    return mark;
  };
  function meter(current, max) {
    const track = make("span", null, "dm-hp-meter");
    const fill = make("span", null, "dm-hp-fill");
    const ratio = max > 0 && current != null ? Math.max(0, Math.min(1, current / max)) : 0;
    fill.style.width = (ratio * 100).toFixed(1) + "%";
    track.dataset.band = current == null || !max ? "unknown" : current === 0 ? "down" : ratio <= .25 ? "low" : ratio <= .5 ? "hurt" : "healthy";
    track.append(fill);
    return track;
  }
  // Pointer shortcut for the turn order. The labelled select stays the keyboard and assistive control.
  const turns = el("dm-turns");
  turns.addEventListener("click", event => {
    // R105: a tick is not a pick.
    if (event.target.closest(".dm-turn-tick")) return;
    const item = event.target.closest("[data-row]");
    if (!item || order.value === item.dataset.row) return;
    order.value = item.dataset.row;
    order.dispatchEvent(new Event("change"));
  });
  let turnsKey;
  function renderTurns() {
    const board = room?.combat;
    const rows = board?.rows || [];
    const key = JSON.stringify([rows, board?.running, board?.current, board?.next, order.value,
      room?.members?.map(m => [m.member_id, m.name, m.online, m.inspection?.vitals?.current_hp, m.inspection?.vitals?.max_hp, m.inspection?.vitals?.initiative_bonus, m.inspection?.vitals?.death_saves, m.portrait_tag, m.look?.class]), busy, [...ticked]]);
    if (key === turnsKey) return;
    turnsKey = key;
    renderWaiting(rows);
    // R102: say whose turn Next Turn moves to, defeated enemies skipped.
    const upcoming = board?.running && rows.find(row => row.id === board.next);
    const nextButton = document.querySelector('#dm-initiative [data-edit="next"]');
    if (nextButton) nextButton.title = upcoming ? "Next Turn: " + shownName(upcoming) + " (N)" : "Next Turn (N)";
    el("dm-turns-empty").hidden = rows.length > 0 || waitingCount > 0;
    turns.replaceChildren(...rows.map(row => {
      const item = make("li", null, "dm-turn");
      item.dataset.row = row.id;
      const enemy = row.enemy;
      item.dataset.kind = enemy ? "enemy" : row.lair ? "lair" : row.damage_recipient ? "player" : "companion";
      if (board.running && row.id === board.current) item.dataset.current = "true";
      // R102: an enemy at 0 HP keeps its row but Next Turn skips it.
      const defeated = enemy ? enemy.hp === 0 : Boolean(row.lair && lairSkipped(row));
      if (defeated) item.dataset.defeated = "true";
      if (board.running && row.id === board.next && board.next !== board.current) item.dataset.next = "true";
      if (row.id === order.value) item.dataset.selected = "true";
      const score = make("span", row.score == null ? "—" : String(row.score), "dm-turn-score");
      const body = make("span", null, "dm-turn-body");
      const title = make("span", null, "dm-turn-name");
      // R110: players show their portrait (or initial) before the name.
      if (!enemy && row.damage_recipient) {
        const member = room.members?.find(m => m.member_id === row.damage_recipient);
        if (member) title.append(partyAvatar.make(member.look, member.name));
      }
      title.append(make("span", shownName(row)));
      if (typeName(row)) title.append(make("small", typeName(row), "dm-turn-type"));
      if (enemy) title.append(icon(enemy.revealed ? "eyeball" : "invisible"));
      body.append(title);
      const sub = [];
      if (board.running && row.id === board.current) sub.push("Current turn");
      else if (board.running && row.id === board.next && board.next !== board.current) sub.push("Up next");
      if (defeated) sub.push(row.lair ? "Its creature is down · turn skipped" : "Defeated · turn skipped");
      if (row.lair) {
        const pick = board.running && lairPick(row, board.round);
        sub.push(pick ? "This round: " + pick : "Lair action on 20, after ties");
      }
      if (enemy) sub.push(enemy.revealed ? "Revealed" : "Hidden from players");
      if (enemy?.template?.pack.edition) sub.push(enemy.template.pack.edition);
      if (row.shared?.length) sub.push("with " + row.shared.join(", "));
      if (enemy?.conditions) sub.push(enemy.conditions);
      for (const timer of enemy?.timers || []) sub.push(timer.remaining ? timer.name + " (" + timer.remaining + ")" : timer.name + " ended");
      body.append(make("span", sub.join(" · "), "dm-turn-sub"));
      let hp = enemy ? {current:enemy.hp, max:enemy.max_hp} : null;
      if (!enemy && row.damage_recipient) {
        const vitals = room.members?.find(m => m.member_id === row.damage_recipient)?.inspection?.vitals;
        if (vitals) hp = {current:vitals.current_hp, max:vitals.max_hp};
        const dying = dmDeathSaves(vitals);
        if (dying) body.append(make("span", dying, "dm-turn-dying"));
      }
      item.append(score, body);
      if (hp) {
        const side = make("span", null, "dm-turn-hp");
        side.append(make("span", (hp.current ?? "—") + " / " + (hp.max ?? "—")), meter(hp.current, hp.max));
        item.append(side);
      }
      if (tickable(row)) item.append(tickBox(row));
      if (ticked.has(row.id)) item.dataset.ticked = "true";
      return item;
    }));
    renderTicked();
  }
  // R105: tick several creatures, then give them one damage roll ("Damage several"). The
  // ticks are a pointer shortcut; the form lists the same creatures for the keyboard.
  const ticked = new Set();
  const tickable = row => Boolean(row.enemy || row.damage_recipient);
  function tickBox(row) {
    const label = make("label", null, "dm-turn-tick");
    label.title = "Tick to damage several at once";
    const box = Object.assign(document.createElement("input"), {type:"checkbox", checked:ticked.has(row.id), tabIndex:-1});
    box.onchange = () => {
      if (box.checked) ticked.add(row.id); else ticked.delete(row.id);
      turnsKey = null;
      renderTurns();
    };
    label.append(box);
    return label;
  }
  function renderTicked() {
    const rows = room?.combat?.rows || [];
    for (const id of [...ticked]) if (!rows.some(row => row.id === id && tickable(row))) ticked.delete(id);
    el("dm-ticked").hidden = !ticked.size;
    el("dm-ticked-count").textContent = ticked.size + " ticked";
    el("dm-ticked-damage").textContent = "Damage " + (ticked.size === 1 ? "it" : "all " + ticked.size) + "…";
  }
  el("dm-ticked-clear").onclick = () => { ticked.clear(); turnsKey = null; renderTurns(); };
  const groupDialog = el("dm-group"), groupForm = el("dm-group-form");
  groupForm.elements.type.append(new Option("Any type", ""), ...monsterAssist.DAMAGE_TYPES.map(t => new Option(t.charAt(0).toUpperCase() + t.slice(1), t)));
  // R112: a second damage type, such as Ice Storm's cold beside its bludgeoning.
  groupForm.elements.extraType.append(new Option("None", ""), ...monsterAssist.DAMAGE_TYPES.map(t => new Option(t.charAt(0).toUpperCase() + t.slice(1), t)));
  const groupStatus = groupForm.querySelector("[role=status]");
  function groupSaveFields() {
    for (const field of groupForm.querySelectorAll(".dm-group-save")) field.hidden = !groupForm.elements.ability.value;
    groupForm.elements.dc.required = Boolean(groupForm.elements.ability.value);
  }
  groupForm.elements.ability.onchange = groupSaveFields;
  // Only weapon damage types have "from nonmagical attacks" defenses.
  const groupMagicField = () => {
    const physical = [groupForm.elements.type.value, groupForm.elements.extraType.value].some(t => ["bludgeoning","piercing","slashing"].includes(t));
    groupForm.querySelector(".dm-group-magic").hidden = !physical;
    if (!physical) groupForm.elements.nonmagical.checked = false;
  };
  groupForm.elements.type.onchange = groupForm.elements.extraType.onchange = groupMagicField;
  function groupTargets() {
    const rows = room.combat.rows.filter(tickable);
    el("dm-group-list").replaceChildren(...rows.map(row => {
      const label = make("label");
      const box = Object.assign(document.createElement("input"), {type:"checkbox", name:"target", value:row.id, checked:ticked.has(row.id)});
      const hp = row.enemy ? row.enemy.hp : null;
      label.append(box, make("span", shownName(row)));
      if (row.enemy && hp === 0) label.append(make("small", "down"));
      else if (!row.enemy) label.append(make("small", "player"));
      return label;
    }));
  }
  el("dm-group-enemies").onclick = () => {
    for (const box of groupForm.querySelectorAll("[name=target]")) {
      const row = room.combat.rows.find(r => r.id === box.value);
      box.checked = Boolean(row?.enemy && row.enemy.hp !== 0);
    }
  };
  el("dm-group-players").onclick = () => {
    for (const box of groupForm.querySelectorAll("[name=target]")) {
      const row = room.combat.rows.find(r => r.id === box.value);
      box.checked = Boolean(row && !row.enemy);
    }
  };
  el("dm-group-none").onclick = () => { for (const box of groupForm.querySelectorAll("[name=target]")) box.checked = false; };
  // The creature's own save effects (breath weapons, save spells) fill the details in, so the
  // DM only ticks who's in it. "Type it in" opens the details for anything else.
  let groupPresets = [];
  const SAVE_NAMES = {strength:"Strength", dexterity:"Dexterity", constitution:"Constitution", intelligence:"Intelligence", wisdom:"Wisdom", charisma:"Charisma"};
  function groupSummary() {
    const f = groupForm.elements;
    const amount = f.amount.value.trim();
    const extra = f.extraAmount.value.trim() && f.extraType.value ? " + " + f.extraAmount.value.trim() + " " + f.extraType.value : "";
    el("dm-group-summary").textContent = !f.use.value || !amount ? "" : [amount + (f.type.value ? " " + f.type.value : "") + extra + " damage",
      f.ability.value ? SAVE_NAMES[f.ability.value] + " save DC " + (f.dc.value || "?") + ", " + (f.success.value === "half" ? "half on a success" : "nothing on a success") : "no save"].join(" · ");
  }
  function groupUses() {
    const f = groupForm.elements;
    const row = room.combat.rows.find(r => r.id === f.by.value);
    groupPresets = monsterAssist.savePresets(row?.enemy?.template);
    f.use.replaceChildren(...groupPresets.map((preset, i) => new Option(preset.label + " (" + preset.dice + " " + preset.type
      + (preset.extra ? " + " + preset.extra.dice + " " + preset.extra.type : "") + ")", String(i))), new Option("Type it in…", ""));
    f.use.value = groupPresets.length ? "0" : "";
    groupUse();
  }
  function groupUse() {
    const f = groupForm.elements;
    const preset = groupPresets[Number(f.use.value)];
    if (f.use.value !== "" && preset) {
      f.label.value = preset.label;
      f.amount.value = preset.dice;
      f.type.value = preset.type;
      f.extraAmount.value = preset.extra?.dice || "";
      f.extraType.value = preset.extra?.type || "";
      f.ability.value = preset.save.ability;
      f.dc.value = preset.save.dc;
      f.success.value = preset.save.on_success;
      f.nonmagical.checked = false;
    } else {
      for (const name of ["label", "amount", "dc", "extraAmount"]) f[name].value = "";
      f.type.value = f.ability.value = f.extraType.value = "";
    }
    el("dm-group-details").open = f.use.value === "";
    groupSaveFields();
    groupMagicField();
    groupSummary();
  }
  groupForm.elements.by.onchange = groupUses;
  groupForm.elements.use.onchange = groupUse;
  groupForm.addEventListener("input", event => { if (event.target.closest(".dm-group-fields")) groupSummary(); });
  function openGroup() {
    if (!room?.combat || groupDialog.open) return;
    groupTargets();
    const board = room.combat;
    const by = groupForm.elements.by;
    by.replaceChildren(new Option("Nobody in particular", ""), ...board.rows.map(row => new Option(shownName(row) + (board.running && row.id === board.current ? " (this turn)" : ""), row.id)));
    // Usually the creature whose turn it is; before the fight, the selected enemy.
    const picked = selected();
    by.value = board.running && board.current ? board.current : picked?.enemy ? picked.id : "";
    groupStatus.textContent = "";
    groupUses();
    groupDialog.showModal();
    groupForm.elements.use.focus();
  }
  el("dm-group-open").onclick = openGroup;
  el("dm-ticked-damage").onclick = openGroup;
  groupForm.onsubmit = async event => {
    event.preventDefault();
    const f = groupForm.elements;
    const targets = [...groupForm.querySelectorAll("[name=target]:checked")].map(box => box.value);
    if (!targets.length) { groupStatus.textContent = "Tick at least one creature."; return; }
    // A number, or dice rolled here.
    const rolls = [];
    const read = text => {
      if (/^\d+$/.test(text)) return Number(text);
      const terms = monsterAssist.damageTerms([{dice: text}]);
      if (!terms) return null;
      const value = monsterAssist.rollDamage(terms, false).normal;
      rolls.push(text.replace(/\s+/g, "") + " rolled " + value);
      return value;
    };
    const amount = read(f.amount.value.trim());
    if (amount === null) { groupStatus.textContent = "Type a number, or dice such as 8d6."; return; }
    const extraTyped = f.extraAmount.value.trim();
    if (extraTyped && (!f.extraType.value || !f.type.value)) { groupStatus.textContent = "Pick both damage types for two-part damage, or clear the second damage."; return; }
    const extraAmount = extraTyped ? read(extraTyped) : null;
    if (extraTyped && extraAmount === null) { groupStatus.textContent = "Type the second damage as a number, or dice such as 4d6."; return; }
    if (amount > 100000 || extraAmount > 100000) { groupStatus.textContent = "That's more damage than the tracker allows."; return; }
    const rolled = rolls.join(", ");
    const label = f.label.value.trim() || "Damage";
    const request = {id: crypto.randomUUID(), label, amount, targets};
    if (f.type.value) request.damage_type = f.type.value;
    if (extraTyped) request.extra = {amount: extraAmount, damage_type: f.extraType.value};
    if (f.ability.value) {
      const dc = f.dc.valueAsNumber;
      if (!Number.isInteger(dc) || dc < 1 || dc > 40) { groupStatus.textContent = "Give the save a DC from 1 to 40."; return; }
      request.save = {ability: f.ability.value, dc, on_success: f.success.value};
    }
    if (f.by.value) request.by = f.by.value;
    if (f.nonmagical.checked) request.nonmagical = true;
    await refresh();
    if (await change({kind: "queue_damage", request})) {
      groupDialog.close();
      ticked.clear();
      turnsKey = null;
      renderTurns();
      // UX rework A: with no save there is nothing to wait for, so it applies at once:
      // resistances and immunities are worked out as Apply would, players get it on their
      // sheets, and companions are left to the table. Applied damage still shows in the log.
      const area = !request.save && room.combat.areas?.find(a => a.id === request.id && !a.results);
      if (area) {
        const results = area.targets.map(id => room.combat.rows.find(r => r.id === id)).filter(Boolean).map(row => {
          const outcome = !row.enemy && !row.damage_recipient ? "table" : "failed";
          return {row: row.id, amount: Math.max(0, Math.min(100000, areaAmount(area, row, outcome))), save: outcome};
        });
        if (await change({kind: "apply_area", id: area.id, results})) {
          status.textContent = (rolled ? rolled + ". " : "") + label + ": "
            + results.filter(r => r.save !== "table").map(r => shownName(room.combat.rows.find(x => x.id === r.row) || {name: "?"}) + " " + r.amount).join(", ") + ".";
          return;
        }
      }
      const players = targets.some(id => room.combat.rows.find(r => r.id === id && !r.enemy));
      status.textContent = (rolled ? rolled + ". " : "") + label + " is under Area spells to resolve."
        + (request.save && players ? " Players roll their saves on their sheets." : "")
        + (targets.some(id => room.combat.rows.find(r => r.id === id && r.enemy)) ? " Check the enemies, then Apply." : "");
      queueMicrotask(() => el("dm-areas").scrollIntoView({block: "nearest", behavior: "smooth"}));
    } else groupStatus.textContent = status.textContent;
  };
  // Connected players without a row yet. The DM can seat them with the score they rolled at the table.
  let waitingCount = 0;
  const waitingList = el("dm-waiting-list");
  function renderWaiting(rows) {
    const seated = new Set(rows.map(row => row.damage_recipient).filter(Boolean));
    const members = (room?.members || []).filter(m => m.member_id !== room.self_id && !seated.has(m.member_id));
    waitingCount = members.length;
    el("dm-waiting").hidden = !members.length;
    // Players added automatically who still roll their own initiative (playtest 5).
    const rollOwn = dmSettings.get("autoSeat") && !dmSettings.get("autoRoll");
    el("dm-waiting-title").textContent = rollOwn ? "Waiting for initiative" : "Not in the order yet";
    el("dm-waiting-hint").textContent = rollOwn
      ? "Their sheet asks them to roll and send it. You can also enter the number they rolled at the table."
      : "Players can roll from their sheet, or enter the number they rolled at the table.";
    const typed = new Map([...waitingList.querySelectorAll("input[data-seat]")].map(input => [input.dataset.seat, input.value]));
    const focused = document.activeElement?.closest?.("#dm-waiting-list [data-seat]")?.dataset.seat;
    waitingList.replaceChildren(...members.map(member => {
      const item = make("li", null, "dm-waiting-row");
      item.dataset.presence = member.online ? "online" : "offline";
      const who = make("span", null, "dm-waiting-name");
      who.append(make("span", null, "dm-dot"), make("span", member.name));
      const vitals = member.inspection?.vitals;
      const sub = [member.online ? "Online" : "Offline"];
      if (vitals?.initiative_bonus != null) sub.push("Init " + (vitals.initiative_bonus >= 0 ? "+" : "") + vitals.initiative_bonus);
      who.append(make("small", sub.join(" · ")));
      const form = make("form", null, "dm-seat");
      const input = make("input");
      Object.assign(input, {type:"number", required:true, step:1, min:-20, max:99, value:typed.get(member.member_id) ?? ""});
      input.dataset.seat = member.member_id;
      input.setAttribute("aria-label", "Initiative for " + member.name);
      input.placeholder = "Init";
      const add = make("button");
      add.type = "submit";
      add.dataset.seat = member.member_id;
      add.append(icon("dice-twenty-faces-twenty"), make("span", "Add to order"));
      add.setAttribute("aria-label", "Add " + member.name + " to the turn order");
      add.disabled = busy;
      form.append(input, add);
      form.onsubmit = event => {
        event.preventDefault();
        change({kind:"seat", member:member.member_id, score:input.valueAsNumber});
      };
      item.append(who, form);
      return item;
    }));
    if (focused) waitingList.querySelector(`input[data-seat="${CSS.escape(focused)}"]`)?.focus({preventScroll:true});
    autoSeat(members);
  }
  // Players are in almost every fight, so connected players join each encounter on their own
  // with a d20 plus their shared initiative bonus. One at a time, once per player and
  // encounter; a player the DM removes stays out of that encounter.
  const DISMISSED = "aurora-dm-dismissed-players-v1";
  const tried = new Set();
  function dismissed() {
    try { return JSON.parse(localStorage.getItem(DISMISSED) || "{}"); } catch { return {}; }
  }
  function dismiss(member) {
    const all = dismissed(), id = room.combat.id;
    all[id] = [...new Set([...(all[id] || []), member])];
    // Keep the last few encounters only.
    const keys = Object.keys(all);
    for (const old of keys.slice(0, Math.max(0, keys.length - 20))) delete all[old];
    try { localStorage.setItem(DISMISSED, JSON.stringify(all)); } catch {}
  }
  // The shared modifier (R95). Older sheets shared only their last roll, which is no bonus.
  const rollFor = member => {
    const bonus = member.inspection?.vitals?.initiative_bonus;
    return monsterAssist.die(20) + (Number.isInteger(bonus) ? bonus : 0);
  };
  // Players in this fight who haven't sent initiative yet: connected, not removed, not seated.
  function unrolled() {
    if (!room?.combat || !dmSettings.get("autoSeat")) return [];
    const seated = new Set(room.combat.rows.map(row => row.damage_recipient).filter(Boolean));
    const out = new Set(dismissed()[room.combat.id] || []);
    return (room.members || []).filter(m => m.member_id !== room.self_id && m.online && !seated.has(m.member_id) && !out.has(m.member_id));
  }
  function autoSeat(members) {
    if (busy || !room?.combat || !dmSettings.get("autoSeat") || !dmSettings.get("autoRoll")) return;
    const out = new Set(dismissed()[room.combat.id] || []);
    const next = members.find(m => m.online && !out.has(m.member_id) && !tried.has(room.combat.id + "/" + m.member_id));
    if (!next) return;
    tried.add(room.combat.id + "/" + next.member_id);
    const score = rollFor(next);
    queueMicrotask(async () => {
      if (await change({kind:"seat", member:next.member_id, score}))
        status.textContent = "Added " + next.name + " to the encounter at " + score + ". They can replace it with their own roll.";
    });
  }
  // Start waits for players who roll their own initiative, unless the DM goes ahead.
  const startCheck = el("dm-start-check");
  el("dm-start-wait").onclick = () => { startCheck.hidden = true; };
  el("dm-start-anyway").onclick = async () => {
    startCheck.hidden = true;
    for (const member of unrolled()) {
      const score = rollFor(member);
      if (!await change({kind:"seat", member:member.member_id, score})) return;
    }
    if (await change({kind:"start"})) status.textContent = "";
  };
  // End sits right under Next Turn, and a Start after End begins a new fight, so a stray click
  // used to lose the fight. With enemies still standing, End asks once; with every enemy down
  // (or none) it ends straight away.
  const endCheck = el("dm-end-check");
  const standing = () => (room?.combat?.rows || []).filter(r => r.enemy && r.enemy.hp !== 0);
  el("dm-end-keep").onclick = () => { endCheck.hidden = true; };
  el("dm-end-confirm").onclick = () => { endCheck.hidden = true; change({kind:"end"}); };
  let cardKey;
  function renderEnemyCard(row) {
    const card = el("dm-enemy-detail");
    const enemy = row?.enemy;
    const member = row && !enemy && row.damage_recipient && room.members?.find(m => m.member_id === row.damage_recipient);
    cardKey = JSON.stringify([row, member?.inspection, room?.combat?.running, room?.combat?.current, dmInspiring(room)]);
    el("dm-focus-empty").hidden = Boolean(row);
    card.hidden = !row;
    // Keep folded detail sections the DM opened across refreshes.
    const open = new Set([...card.querySelectorAll("details[open] > summary")].map(s => s.textContent.replace(/ \(\d+\)$/, "")));
    card.replaceChildren();
    queueMicrotask(() => {
      for (const fold of card.querySelectorAll("details > summary")) if (open.has(fold.textContent.replace(/ \(\d+\)$/, ""))) fold.parentElement.open = true;
    });
    if (!row) return;
    if (row.lair) return renderLairCard(card, row);
    const head = make("div", null, "dm-enemy-head");
    const title = make("h3", shownName(row));
    if (typeName(row)) title.append(make("small", typeName(row), "dm-turn-type"));
    head.append(title);
    const board = room.combat;
    if (board.running && row.id === board.current) head.append(make("span", "Current turn", "dm-badge dm-badge-current"));
    if (enemy) {
      const badge = make("span", null, "dm-badge " + (enemy.revealed ? "dm-badge-shown" : "dm-badge-hidden"));
      badge.append(icon(enemy.revealed ? "eyeball" : "invisible"), make("span", enemy.revealed ? "Revealed to players" : "Hidden from players"));
      head.append(badge);
    }
    card.append(head);
    if (!enemy) {
      const vitals = row.damage_recipient && room.members?.find(m => m.member_id === row.damage_recipient)?.inspection?.vitals;
      if (vitals) {
        const stats = make("div", null, "dm-enemy-stats");
        const hp = make("div", null, "dm-enemy-hp");
        const label = make("span", null, "dm-hp-text");
        label.append(ownIcon("hp"), make("span", "HP " + (vitals.current_hp ?? "—") + " / " + (vitals.max_hp ?? "—")));
        if (vitals.temporary_hp) label.append(make("span", "+" + vitals.temporary_hp + " temp", "dm-temp"));
        hp.append(label, meter(vitals.current_hp, vitals.max_hp));
        stats.append(hp);
        if (vitals.effective_ac != null) {
          const armor = make("span", null, "dm-stat dm-ac");
          armor.append(icon("checked-shield"), make("span", "AC", "dm-stat-label"), make("strong", String(vitals.effective_ac)));
          stats.append(armor);
        }
        card.append(stats);
        const tags = make("div", null, "dm-tags");
        const dying = dmDeathSaves(vitals);
        const iconTag = (mark, text, className) => {
          const tag = make("span", null, className);
          tag.append(...[mark, text].filter(Boolean));
          return tag;
        };
        if (dying) tags.append(iconTag(conditionIcon("death-save"), dying, "dm-tag dm-dying"));
        for (const condition of vitals.conditions || []) tags.append(withConditionRule(iconTag(conditionIcon(condition), condition, "dm-tag dm-condition"), condition));
        if (vitals.concentration) tags.append(withConditionRule(iconTag(conditionIcon("concentrating"), "Concentrating · " + vitals.concentration, "dm-tag dm-concentration"), "concentrating"));
        if (vitals.inspiration) tags.append(iconTag(null, "★ Inspiration", "dm-tag dm-inspired"));
        if (tags.childElementCount) card.append(tags);
      }
      if (row.damage_recipient) card.append(playerHp(row));
      if (row.damage_recipient && !vitals?.inspiration) card.append(dmInspireButton(room, row.damage_recipient));
      const details = member?.inspection?.details;
      if (details) {
        const sheet = make("div", null, "dm-sheet-details");
        sheet.append(...dmCharacterSections(null, details, {folded:true, withVitals:false}));
        card.append(sheet);
      }
      return;
    }
    const stats = make("div", null, "dm-enemy-stats");
    const hp = make("div", null, "dm-enemy-hp");
    const label = make("span", null, "dm-hp-text");
    label.append(ownIcon("hp"), make("span", "HP " + (enemy.hp ?? "—") + " / " + (enemy.max_hp ?? "—")));
    hp.append(label, meter(enemy.hp, enemy.max_hp));
    const armor = make("span", null, "dm-stat dm-ac");
    armor.append(icon("checked-shield"), make("span", "AC", "dm-stat-label"), make("strong", String(enemy.ac ?? "—")));
    const init = make("span", null, "dm-stat");
    init.append(icon("dice-twenty-faces-twenty"), make("span", "Init", "dm-stat-label"), make("strong", String(row.score)));
    stats.append(hp, armor, init);
    card.append(stats, quickHp(row));
    if (conditionList(enemy).length) {
      const tags = make("div", null, "dm-tags");
      for (const condition of conditionList(enemy)) {
        const tag = withConditionRule(make("span", null, "dm-tag dm-condition"), condition);
        const remove = make("button", "×", "dm-timer-remove");
        remove.type = "button";
        remove.disabled = busy;
        remove.setAttribute("aria-label", "Clear " + condition);
        remove.onclick = () => setConditions(row, conditionList(enemy).filter(c => c !== condition));
        tag.append(...[conditionIcon(condition), make("span", condition), remove].filter(Boolean));
        tags.append(tag);
      }
      card.append(tags);
    }
    if (enemy.timers?.length) card.append(timerTags(row));
    card.append(timerForm(row));
    if (board.running) card.append(table.callForm(row));
    if (enemy.notes) card.append(make("p", enemy.notes, "dm-enemy-notes"));
    // R111: a monster with lair actions that has no lair turn yet (added before R111, or
    // with "In its lair" unticked) gets it in one click.
    if (enemy.template?.monster.stats.lair_actions?.length && !lairOf(row)) {
      const add = make("button", "Add lair turn (initiative 20)", "dm-lair-add");
      add.type = "button";
      add.disabled = busy;
      add.onclick = () => change({kind:"add_lair", owner:row.id});
      card.append(add);
    }
  }
  // R111: the lair's turn. One click records what the lair does this round; the pick shows on
  // the players' turn lists and the projector's turn bar, and goes in the fight log.
  let lairNote = "";
  function renderLairCard(card, row) {
    const board = room.combat, lair = row.lair;
    const head = make("div", null, "dm-enemy-head");
    head.append(make("h3", lair.name));
    if (board.running && row.id === board.current) head.append(make("span", "Current turn", "dm-badge dm-badge-current"));
    head.append(make("span", "Initiative 20 · after ties", "dm-badge"));
    card.append(head);
    if (lairSkipped(row)) card.append(make("p", (lairOwner(row).enemy.name || "Its creature") + " is down, so Next Turn skips the lair.", "dm-enemy-notes"));
    if (lair.preamble) card.append(make("p", lair.preamble, "dm-enemy-notes dm-lair-preamble"));
    const now = lairPick(row, board.round), last = lairPick(row, board.round - 1);
    const pick = action => change({kind:"lair_action", id:row.id, action});
    const list = make("div", null, "dm-lair-options");
    for (const action of lair.actions || []) {
      const option = make("button", null, "dm-lair-option");
      option.type = "button";
      option.disabled = busy;
      if (action.name === now) option.dataset.picked = "true";
      if (action.name === last) option.dataset.last = "true";
      const title = make("strong", action.name);
      if (action.name === now) title.append(make("small", "This round", "dm-lair-tag"));
      else if (action.name === last) title.append(make("small", "Used last round", "dm-lair-tag"));
      option.append(title, make("span", action.text, "dm-lair-text"));
      option.onclick = () => pick(action.name === now ? "" : action.name);
      option.title = action.name === now ? "Click again to clear this round's pick" : "Use this lair action this round";
      list.append(option);
    }
    if (list.childElementCount) card.append(list);
    else card.append(make("p", "No lair actions on this stat block. Note what the lair does below.", "dm-enemy-notes"));
    // Anything else: a short note, such as a lair action from the book or "Nothing this round".
    const other = make("form", null, "dm-lair-other");
    const text = Object.assign(document.createElement("input"), {type:"text", maxLength:120, value:lairNote,
      placeholder: list.childElementCount ? "Something else…" : "What the lair does"});
    text.setAttribute("aria-label", "Other lair action");
    text.oninput = () => { lairNote = text.value; };
    const use = make("button", "Use", "dm-primary");
    use.disabled = busy;
    other.append(text, use);
    other.onsubmit = async event => {
      event.preventDefault();
      if (!text.value.trim()) return text.focus();
      if (await pick(text.value.trim())) lairNote = "";
    };
    card.append(other);
    const custom = now && !(lair.actions || []).some(a => a.name === now);
    if (custom) {
      const line = make("p", null, "dm-lair-now");
      const clear = make("button", "Clear", "dm-timer-remove");
      clear.type = "button";
      clear.disabled = busy;
      clear.onclick = () => pick("");
      line.append(make("span", "This round: " + now), clear);
      card.append(line);
    }
    if (last && !(lair.actions || []).some(a => a.name === last)) card.append(make("p", "Last round: " + last, "dm-enemy-notes"));
  }
  // Quick damage and healing for the selected enemy, without opening Edit enemy. The typed
  // amount survives the dashboard's refresh. A damage type applies the enemy's imported
  // immunities, resistances and vulnerabilities; "Magical" decides clauses such as "from
  // nonmagical attacks".
  let quickAmount = "", quickFocus = false, quickType = "", quickMagical = false;
  // R112: a second amount with its own type, such as a flame tongue's fire beside its slashing.
  let quickTwo = false, quickExtra = "", quickExtraType = "";
  function quickHp(row) {
    const enemy = row.enemy;
    const defenses = enemy.template?.monster.stats.defenses;
    const box = make("form", null, "dm-quick-hp");
    const amount = Object.assign(document.createElement("input"), {type:"number", min:1, max:100000, value:quickAmount, placeholder:"Amount"});
    amount.setAttribute("aria-label", "HP change for " + shownName(row));
    amount.setAttribute("aria-keyshortcuts", "D");
    amount.title = "Press D to jump here";
    amount.oninput = () => { quickAmount = amount.value; };
    amount.onfocus = () => { quickFocus = true; };
    amount.onblur = () => { quickFocus = false; };
    const type = document.createElement("select");
    type.setAttribute("aria-label", "Damage type");
    type.append(new Option("Any type", ""), ...monsterAssist.DAMAGE_TYPES.map(t => new Option(t.charAt(0).toUpperCase() + t.slice(1), t)));
    type.value = quickType;
    const magicalBox = Object.assign(document.createElement("input"), {type:"checkbox", checked:quickMagical});
    const magical = make("label", null, "dm-quick-magical");
    magical.append(magicalBox, " Magical or silvered");
    magical.title = "For clauses such as \"from nonmagical attacks\". Spells count as magical.";
    const hint = make("span", "", "dm-quick-defense");
    const typeOptions = select => select.append(...monsterAssist.DAMAGE_TYPES.map(t => new Option(t.charAt(0).toUpperCase() + t.slice(1), t)));
    const extra = Object.assign(document.createElement("input"), {type:"number", min:0, max:100000, value:quickExtra, placeholder:"Second", hidden:!quickTwo});
    extra.setAttribute("aria-label", "Second damage amount for " + shownName(row));
    const extraType = Object.assign(document.createElement("select"), {hidden:!quickTwo});
    extraType.setAttribute("aria-label", "Second damage type");
    typeOptions(extraType);
    extraType.value = quickExtraType || "fire";
    const more = Object.assign(make("button", quickTwo ? "−" : "+", "dm-quick-more"), {type:"button",
      title: quickTwo ? "Back to one damage type" : "Add a second damage type, such as fire on top of slashing"});
    more.setAttribute("aria-label", more.title);
    more.onclick = () => {
      quickTwo = !quickTwo;
      quickExtraType = extraType.value;
      if (!quickTwo) quickExtra = extra.value = "";
      extra.hidden = extraType.hidden = !quickTwo;
      more.textContent = quickTwo ? "−" : "+";
      more.title = quickTwo ? "Back to one damage type" : "Add a second damage type, such as fire on top of slashing";
      more.setAttribute("aria-label", more.title);
      show();
      if (quickTwo) extra.focus();
    };
    const check = (kind = type.value) => monsterAssist.defense(defenses, kind, {magical: magicalBox.checked});
    // Each part meets its own defense, then they add up.
    const parts = () => {
      const list = [{value: amount.valueAsNumber, result: check()}];
      if (quickTwo && Number.isInteger(extra.valueAsNumber) && extra.valueAsNumber > 0) list.push({value: extra.valueAsNumber, result: check(extraType.value)});
      return list;
    };
    const show = () => {
      const list = parts();
      magical.hidden = !list.some(part => part.result.qualified) && !(quickTwo && check(extraType.value).qualified);
      const notes = list.map(part => part.result.note).filter(Boolean);
      const known = list.every(part => Number.isInteger(part.value) && part.value > 0);
      const raw = list.reduce((sum, part) => sum + part.value, 0), taken = list.reduce((sum, part) => sum + part.result.apply(part.value), 0);
      hint.textContent = notes.length ? notes.join(", ") + (known ? ": " + raw + " → " + taken : "") : quickTwo && known && list.length > 1 ? "Total " + raw : "";
    };
    type.onchange = () => { quickType = type.value; show(); };
    extra.oninput = () => { quickExtra = extra.value; show(); };
    extraType.onchange = () => { quickExtraType = extraType.value; show(); };
    magicalBox.onchange = () => { quickMagical = magicalBox.checked; show(); };
    amount.addEventListener("input", show);
    show();
    const apply = async sign => {
      const value = amount.valueAsNumber;
      if (!Number.isInteger(value) || value < 1 || enemy.hp == null) {
        status.textContent = enemy.hp == null ? "Set this enemy's HP in Edit enemy first." : "Type a whole number first.";
        return;
      }
      const list = sign < 0 ? parts() : [{value, result: {note: "", apply: n => n}}];
      const result = {note: list.map(part => part.result.note).filter(Boolean).join(", ")};
      const raw = list.reduce((sum, part) => sum + part.value, 0);
      const taken = list.reduce((sum, part) => sum + part.result.apply(part.value), 0);
      const hp = sign < 0 ? Math.max(0, enemy.hp - taken) : Math.min(enemy.max_hp ?? Number.MAX_SAFE_INTEGER, enemy.hp + value);
      const next = {revealed:enemy.revealed, hp, max_hp:enemy.max_hp, ac:enemy.ac};
      for (const name of ["name","alias","conditions","notes"]) next[name] = enemy[name] ?? "";
      // The fight log credits damage to whoever's turn it is, unless that is this enemy.
      const board = room.combat;
      const source = sign < 0 && board.running && board.current && board.current !== row.id ? board.current : undefined;
      if (await change({kind:"enemy", id:row.id, score:row.score, enemy:next, ...(source ? {source} : {})})) {
        quickAmount = quickExtra = "";
        const why = result.note && taken !== raw ? " (" + raw + ", " + result.note + ")" : list.length > 1 ? " (" + list.map(part => part.value).join(" + ") + ")" : "";
        status.textContent = (sign < 0 ? "Damaged " + shownName(row) + " by " + taken + why : "Healed " + shownName(row) + " by " + value) + ". HP " + hp + (enemy.max_hp == null ? "" : " / " + enemy.max_hp) + ".";
      }
    };
    const damage = Object.assign(make("button", "Damage"), {type:"submit", disabled:busy});
    const heal = Object.assign(make("button", "Heal"), {type:"button", disabled:busy});
    heal.onclick = () => apply(1);
    box.onsubmit = event => { event.preventDefault(); apply(-1); };
    box.append(amount, type, more, extra, extraType, magical, damage, heal, hint);
    if (quickFocus) queueMicrotask(() => amount.focus({preventScroll:true}));
    return box;
  }
  // UX rework A: damage or healing for a player straight from their card. It reaches their
  // sheet like damage from the Owlbear token menu (R95), credited to whoever's turn it is.
  let playerAmount = "", playerFocus = false, playerNote = {row:null, text:""};
  function playerHp(row) {
    const box = make("form", null, "dm-quick-hp dm-player-hp");
    const amount = Object.assign(document.createElement("input"), {type:"number", min:1, max:100000, value:playerAmount, placeholder:"Amount"});
    amount.setAttribute("aria-label", "HP change for " + shownName(row));
    amount.setAttribute("aria-keyshortcuts", "D");
    amount.title = "Press D to jump here";
    amount.oninput = () => { playerAmount = amount.value; };
    amount.onfocus = () => { playerFocus = true; };
    amount.onblur = () => { playerFocus = false; };
    const note = make("span", playerNote.row === row.id ? playerNote.text : "", "dm-quick-defense");
    const apply = async healing => {
      const value = amount.valueAsNumber;
      if (!Number.isInteger(value) || value < 1) { note.textContent = "Type a whole number first."; return; }
      if (busy || !room?.combat) return;
      busy = true; controls();
      try {
        await request("row_hp", {room_id:room.room_id, row:row.id, healing, amount:value});
        playerAmount = "";
        playerNote = {row:row.id, text:(healing ? "Healed " + shownName(row) + " by " : "Sent " + shownName(row) + " ") + value + (healing ? "." : " damage.") + " It's on their sheet."};
      } catch (error) {
        playerNote = {row:row.id, text:error.message};
      } finally { await refresh(); busy = false; controls(); }
    };
    const damage = Object.assign(make("button", "Damage"), {type:"submit", disabled:busy});
    const heal = Object.assign(make("button", "Heal"), {type:"button", disabled:busy});
    heal.onclick = () => apply(true);
    box.onsubmit = event => { event.preventDefault(); apply(false); };
    box.append(amount, damage, heal, note);
    if (playerFocus) queueMicrotask(() => amount.focus({preventScroll:true}));
    return box;
  }
  // Timed conditions (R77): each counts the start or end of a chosen creature's turn, like the
  // player sheet's turn effects. Ended ones stay until the DM clears them.
  const CONDITIONS = ["Blinded","Charmed","Deafened","Frightened","Grappled","Incapacitated","Invisible","Paralyzed","Petrified","Poisoned","Prone","Restrained","Stunned","Unconscious","Concentrating"];
  let timerDraft = {name:"", remaining:"1", ends:"end", anchor:""};
  function timerLabel(timer, rows) {
    if (!timer.remaining) return timer.name + " · ended";
    const whose = timer.anchor ? (rows.find(r => r.id === timer.anchor) ? shownName(rows.find(r => r.id === timer.anchor)) + "'s" : "its") : "its";
    return timer.name + " · " + timer.remaining + " × " + (timer.ends === "start" ? "start of " : "end of ") + whose + " turn";
  }
  function timerTags(row) {
    const rows = room.combat.rows;
    const tags = make("div", null, "dm-tags dm-timers");
    for (const timer of row.enemy.timers || []) {
      const tag = withConditionRule(make("span", null, "dm-tag dm-condition dm-timer" + (timer.remaining ? "" : " dm-timer-ended")), timer.name);
      const mark = conditionIcon(timer.name);
      if (mark) tag.append(mark);
      tag.append(make("span", timerLabel(timer, rows)));
      const remove = make("button", "×", "dm-timer-remove");
      remove.type = "button";
      remove.disabled = busy;
      remove.setAttribute("aria-label", "Clear " + timer.name);
      remove.onclick = () => change({kind:"remove_timer", id:row.id, timer:timer.id});
      tag.append(remove);
      tags.append(tag);
    }
    return tags;
  }
  // Untimed conditions live in the enemy's comma-separated conditions text. One click adds or
  // clears one without opening Edit enemy.
  const conditionList = enemy => String(enemy.conditions || "").split(/\s*,\s*/).filter(Boolean);
  async function setConditions(row, list) {
    const enemy = row.enemy;
    const next = {revealed:enemy.revealed, hp:enemy.hp, max_hp:enemy.max_hp, ac:enemy.ac};
    for (const name of ["name","alias","notes"]) next[name] = enemy[name] ?? "";
    next.conditions = list.join(", ");
    return change({kind:"enemy", id:row.id, score:row.score, enemy:next});
  }
  const QUICK_CONDITIONS = ["Prone","Grappled","Restrained","Frightened","Poisoned","Blinded","Charmed","Incapacitated","Stunned","Paralyzed","Invisible","Unconscious"];
  // How long a one-click condition lasts (playtest 5): pick it here, then click the condition.
  let lasting = "";
  function timerForm(row) {
    const rows = room.combat.rows;
    const fold = make("details", null, "dm-timer-add");
    fold.append(make("summary", "Add a condition"));
    const current = room.combat.running ? rows.find(r => r.id === room.combat.current) : null;
    const onOwnTurn = current?.id === row.id;
    // Each choice gives the count and whose turn counts it down, worked out from whose turn it is.
    const durations = [["", "Until you clear it", null],
      ["own", "Until the end of its next turn", {remaining:onOwnTurn ? 2 : 1, ends:"end"}]];
    if (current && current.id !== row.id) durations.push(["current", "Until the end of " + shownName(current) + "'s next turn", {remaining:2, ends:"end", anchor:current.id}]);
    durations.push(["minute", "1 minute (10 rounds)", {remaining:onOwnTurn ? 11 : 10, ends:"end"}]);
    if (!durations.some(([key]) => key === lasting)) lasting = "";
    const lastsLabel = make("label", null, "dm-lasts");
    lastsLabel.append(make("span", "Lasts"));
    const lasts = document.createElement("select");
    lasts.append(...durations.map(([key, label]) => new Option(label, key)));
    lasts.value = lasting;
    lasts.onchange = () => { lasting = lasts.value; paint(); };
    lastsLabel.append(lasts);
    const quick = make("div", null, "dm-condition-picks");
    const have = new Set(conditionList(row.enemy).map(c => c.toLowerCase()));
    const picks = [];
    function paint() {
      const timed = durations.find(([key]) => key === lasting)?.[2];
      for (const {pick, name, on} of picks) {
        const clearing = on && !timed;
        pick.setAttribute("aria-pressed", String(on));
        pick.title = clearing ? "Clear " + name : timed ? "Add " + name + ", " + lasts.selectedOptions[0].text.toLowerCase() : "Add " + name + " until you clear it" + "\n" + conditionRule(name);
      }
    }
    for (const name of QUICK_CONDITIONS) {
      const pick = make("button", null, "dm-condition-pick");
      pick.append(conditionIcon(name), name);
      pick.type = "button";
      pick.disabled = busy;
      const on = have.has(name.toLowerCase());
      picks.push({pick, name, on});
      pick.onclick = async () => {
        const timed = durations.find(([key]) => key === lasting)?.[2];
        if (timed) {
          const timer = {id:crypto.randomUUID(), name, ...timed};
          if (await change({kind:"add_timer", id:row.id, timer}))
            status.textContent = "Added " + name + " to " + shownName(row) + ", " + lasts.selectedOptions[0].text.toLowerCase() + ".";
          return;
        }
        const list = conditionList(row.enemy);
        const next = on ? list.filter(c => c.toLowerCase() !== name.toLowerCase()) : [...list, name];
        if (await setConditions(row, next)) status.textContent = (on ? "Cleared " : "Added ") + name + (on ? " from " : " to ") + shownName(row) + ".";
      };
      quick.append(pick);
    }
    paint();
    fold.append(lastsLabel, quick);
    // Anything else: another condition, or a count the list doesn't cover.
    const custom = make("details", null, "dm-timer-custom");
    custom.append(make("summary", "Other condition or count"));
    const form = make("form", null, "dm-timer-form");
    const name = Object.assign(document.createElement("input"), {required:true, maxLength:60, value:timerDraft.name, placeholder:"Condition"});
    name.setAttribute("aria-label", "Timed condition");
    name.setAttribute("list", "dm-condition-names");
    const list = document.createElement("datalist");
    list.id = "dm-condition-names";
    list.append(...CONDITIONS.map(c => new Option(c)));
    const count = Object.assign(document.createElement("input"), {type:"number", required:true, min:1, max:1000, value:timerDraft.remaining});
    count.setAttribute("aria-label", "Turns");
    const ends = document.createElement("select");
    ends.setAttribute("aria-label", "Counts at");
    ends.append(new Option("× end of turn", "end"), new Option("× start of turn", "start"));
    ends.value = timerDraft.ends;
    const anchor = document.createElement("select");
    anchor.setAttribute("aria-label", "Whose turn");
    anchor.append(new Option("its own", ""), ...rows.filter(r => r.id !== row.id).map(r => new Option(shownName(r) + "'s", r.id)));
    anchor.value = rows.some(r => r.id === timerDraft.anchor && r.id !== row.id) ? timerDraft.anchor : "";
    const keep = () => Object.assign(timerDraft, {name:name.value, remaining:count.value, ends:ends.value, anchor:anchor.value});
    for (const input of [name, count, ends, anchor]) input.addEventListener("input", keep);
    const add = make("button", "Add");
    add.disabled = busy;
    form.onsubmit = async event => {
      event.preventDefault();
      keep();
      const timer = {id:crypto.randomUUID(), name:name.value.trim(), remaining:count.valueAsNumber, ends:ends.value};
      if (anchor.value) timer.anchor = anchor.value;
      if (await change({kind:"add_timer", id:row.id, timer})) {
        timerDraft = {name:"", remaining:"1", ends:timerDraft.ends, anchor:""};
        status.textContent = "Added " + timer.name + " to " + shownName(row) + ".";
      }
    };
    form.append(name, list, count, ends, anchor, add);
    custom.append(form, make("small", "Counts down each time the chosen turn starts or ends, and with each round of advanced time. \"Until the end of its next turn\", added on its own turn, is 2.", "dm-muted"));
    fold.append(custom);
    return fold;
  }
  // Enemies of one kind: the same monster template, or the same name without its number.
  const kindOf = row => row?.enemy?.template?.monster?.name || String(row?.enemy?.name || "").replace(/\s+\d{1,3}$/, "");
  const groupOf = row => !row?.enemy ? [] : (room?.combat?.rows || []).filter(r => r.enemy
    && kindOf(r) === kindOf(row) && Boolean(r.enemy.revealed) === Boolean(row.enemy.revealed));
  const renderActions = setupMonsterActions(el, change, id => { order.value = id; controls(); });

  function controls() {
    const board = room?.combat;
    if (!board) return;
    const row = selected(), enemy = row?.enemy;
    const index = board.rows.indexOf(row);
    const allowed = {start:!board.running && board.rows.length, next:board.running, end:board.running,
      move_up:index > 0 && row.score === board.rows[index-1].score, correct:board.running && row,
      edit:enemy, duplicate:enemy, reveal:enemy, reveal_group:enemy, remove:enemy || Boolean(row?.lair || row?.damage_recipient), group:enemy,
      add_lair:true,
      load:!board.running && board.saves.length, new:!board.running};
    for (const b of panel.querySelectorAll("[data-edit]")) b.disabled = busy || !allowed[b.dataset.edit];
    // UX rework C: with "Screen that follows the fight" on, the panel shows one phase's tools
    // (set-up, fight, after) and hides, rather than greys, a tool that can't act right now.
    for (const b of panel.querySelectorAll("[data-edit]")) b.classList.toggle("dm-cannot", !allowed[b.dataset.edit]);
    const ended = !board.running && board.rows.some(r => r.enemy || r.lair) && typeof fightRecap === "function" && Boolean(fightRecap(board.log));
    panel.dataset.phase = board.running ? "fight" : ended ? "after" : "setup";
    panel.toggleAttribute("data-focused", Boolean(dmSettings.get("focusedScreen")));
    const startButton = panel.querySelector(".dm-turn-controls [data-edit=start]"), bigStart = dmSettings.get("focusedScreen") && !board.running;
    startButton.classList.toggle("dm-primary", Boolean(bigStart));
    startButton.classList.toggle("dm-secondary", !bigStart);
    el("dm-after").hidden = !ended;
    if (ended) {
      const down = board.rows.filter(r => r.enemy && r.enemy.hp === 0).length, left = board.rows.filter(r => r.enemy && r.enemy.hp !== 0).length;
      el("dm-after-line").textContent = (down ? down + (down === 1 ? " enemy down" : " enemies down") : "") + (down && left ? ", " : "") + (left ? left + " still standing" : "") + ". Clear the field when you're ready for the next one.";
    }
    for (const b of panel.querySelectorAll("[data-after-rest]")) b.hidden = el("dm-rest").hidden;
    // R113: once the last enemy falls, one click ends the fight, which opens the recap (R101).
    const enemies = board.rows.filter(r => r.enemy);
    el("dm-victory").hidden = !(board.running && enemies.length && enemies.every(r => r.enemy.hp === 0));
    // The turn buttons are set first, so a fault drawing the monster actions can't leave
    // Start or Next Turn stuck disabled (playtest 5).
    try { renderActions(room, row, busy); }
    catch (error) { console.error(error); status.textContent = "Couldn't show the monster actions: " + error.message; }
    el("dm-export-encounter").disabled = busy || !board.rows.length;
    el("dm-group-open").disabled = busy || !board.rows.some(tickable);
    el("dm-group-open").classList.toggle("dm-cannot", !board.rows.some(tickable) || !board.running);
    el("dm-import-encounter").disabled = busy || board.running;
    const statBlock = el("dm-instance-stat-block");
    statBlock.hidden = !enemy?.template;
    renderMonsterStatBlock(statBlock.querySelector("div"), enemy?.template);
    // R95: one click for every enemy of the same kind still in the selected one's state.
    const group = groupOf(row);
    const groupButton = panel.querySelector("[data-edit=reveal_group]");
    groupButton.hidden = group.length < 2;
    groupButton.querySelector(".dm-label").textContent = group.length < 2 ? "Reveal all"
      : (enemy.revealed ? "Hide every " : "Reveal every ") + kindOf(row) + " (" + group.length + ")";
    const reveal = panel.querySelector("[data-edit=reveal]");
    reveal.querySelector(".dm-label").textContent = enemy?.revealed ? "Hide" : "Reveal";
    panel.querySelector("[data-edit=remove] .dm-label").textContent = row?.lair ? "Remove lair turn" : row && !enemy ? "Remove from encounter" : "Remove enemy";
    panel.querySelector("[data-edit=add_lair] .dm-label").textContent = enemy && !lairOf(row) ? "Add lair turn for " + shownName(row) : "Add blank lair turn";
    reveal.querySelector("use").setAttribute("href", enemy?.revealed ? "#gi-invisible" : "#gi-eyeball");
    el("dm-advance").querySelector("button").disabled = busy || !board.running;
    if (board.running || !unrolled().length) startCheck.hidden = true;
    if (!board.running) endCheck.hidden = true;
    // A greyed Start beside a running fight read as "can't start" (playtest 5): show it only
    // when there's something to start, and say the fight is on otherwise.
    panel.querySelector("[data-edit=start]").hidden = board.running;
    el("dm-save").querySelector("button").disabled = busy;
    renderEnemyCard(row);
    renderTurns();
  }

  async function change(edit, base = room) {
    if (busy || !base?.combat) return false;
    busy = true; controls();
    try {
      await send(base, edit);
      status.textContent = edit.kind === "correct" ? "Turn corrected. Each owner can adjust committed effects and turn actions on their sheet." : "";
      return true;
    } catch (error) {
      status.textContent = error.message;
      form.querySelector("[role=status]").textContent = error.message;
      return false;
    } finally { await refresh(); busy = false; controls(); }
  }

  // Refresh first so an add from a dialog that sat open uses the latest revision.
  setupMonsterLibrary(request, async edit => { await refresh(); return change(edit); });
  if (typeof setupDmRules === "function") setupDmRules(request);
  const table = setupDmTable({change, shownName, status});
  // Remember whether the DM keeps the selected enemy's stat block open.
  const statBlockDetails = el("dm-instance-stat-block");
  try { statBlockDetails.open = localStorage.getItem("aurora-dm-stat-block-open") === "true"; } catch {}
  statBlockDetails.addEventListener("toggle", () => {
    try { localStorage.setItem("aurora-dm-stat-block-open", String(statBlockDetails.open)); } catch {}
  });
  // Selection sync with Owlbear (R95): picking a row selects its token on the map.
  order.onchange = () => {
    controls();
    if (room?.owlbear_selected) request("owlbear_select", {row: order.value || null}).catch(() => {});
  };
  let mapSeq = null;
  function followMap() {
    const picked = room?.owlbear_selected;
    if (!picked || picked.seq === mapSeq) return;
    const first = mapSeq === null;
    mapSeq = picked.seq;
    if (first || picked.by !== "map" || !room.combat?.rows.some(r => r.id === picked.row) || order.value === picked.row) return;
    order.value = picked.row;
    controls();
  }
  panel.addEventListener("click", async event => {
    const kind = event.target.closest("[data-edit]")?.dataset.edit;
    if (!kind || busy) return;
    // New enemies come from the library or the Custom enemy form (R99); this edits one.
    if (kind === "edit") {
      await refresh();
      if (!room?.combat || dialog.open) return;
      const row = selected();
      if (!row?.enemy) return;
      editing = {room, id:row.id};
      const enemy = row.enemy;
      form.reset();
      for (const name of ["name","alias","hp","max_hp","ac","conditions","notes"])
        form.elements[name].value = enemy[name] ?? "";
      form.elements.revealed.checked = Boolean(enemy.revealed);
      form.elements.score.value = row.score;
      form.querySelector("[role=status]").textContent = "";
      dialog.showModal();
      return;
    }
    const row = selected();
    if (kind === "load" || kind === "new") closeFiles();
    if (kind === "load") change({kind,name:el("dm-saves").value});
    else if (kind === "reveal") change({kind,id:row.id,revealed:!row.enemy.revealed});
    else if (kind === "reveal_group") {
      const revealed = !row.enemy.revealed, ids = groupOf(row).map(r => r.id);
      for (const id of ids) if (!await change({kind:"reveal", id, revealed})) break;
      status.textContent = (revealed ? "Revealed every " : "Hid every ") + kindOf(row) + " (" + ids.length + ").";
    }
    else if (kind === "remove" && row.damage_recipient) {
      dismiss(row.damage_recipient);
      change({kind,id:row.id});
    }
    else if (["remove","duplicate","move_up","group","correct"].includes(kind)) change({kind,id:row.id});
    else if (kind === "add_lair") change(row?.enemy && !lairOf(row) ? {kind, owner:row.id} : {kind});
    else if (kind === "end" && event.target.closest("#dm-victory-end") === null && standing().length) {
      const n = standing().length;
      el("dm-end-check-text").textContent = (n === 1 ? "1 enemy is" : n + " enemies are") + " still standing. End the fight anyway?";
      endCheck.hidden = false;
      el("dm-end-keep").focus();
    }
    else if (kind === "start" && unrolled().length) {
      const names = unrolled().map(m => m.name);
      el("dm-start-check-text").textContent = (names.length === 1 ? names[0] + " hasn't" : names.slice(0, -1).join(", ") + " and " + names.at(-1) + " haven't")
        + " sent initiative yet.";
      startCheck.hidden = false;
    }
    else change({kind});
  });
  el("dm-roll").onclick = () => { form.elements.score.value = Math.floor(Math.random()*20)+1; };
  el("dm-cancel").onclick = () => dialog.close();
  form.onsubmit = async event => {
    event.preventDefault();
    const f = form.elements, enemy = {revealed:f.revealed.checked};
    for (const name of ["name","alias","conditions","notes"]) enemy[name] = f[name].value.trim();
    for (const name of ["hp","max_hp","ac"]) enemy[name] = f[name].value === "" ? null : f[name].valueAsNumber;
    if (await change({kind:"enemy",id:editing.id,score:f.score.valueAsNumber,enemy},editing.room)) dialog.close();
    else if (room?.combat?.id === editing.room.combat.id) {
      const row = snapshot => snapshot.combat.rows.find(r => r.id === editing.id);
      if (JSON.stringify(row(room)) === JSON.stringify(row(editing.room))) editing.room = room;
      else form.querySelector("[role=status]").textContent = "This enemy changed. Close and reopen its details to review the latest values.";
    }
  };
  // Files in the header: game time, rosters and encounter files. Each action closes it, so the
  // DM sees the result and the status line.
  const files = el("dm-files");
  function closeFiles() { if (files.open) files.close(); }
  el("dm-files-open").onclick = () => files.showModal();
  el("dm-advance").onsubmit = event => {
    event.preventDefault();
    closeFiles();
    const f = event.target.elements;
    change({kind:"advance",amount:f.amount.valueAsNumber,rounds:f.unit.value === "rounds"});
  };
  el("dm-save").onsubmit = event => {
    event.preventDefault();
    closeFiles();
    change({kind:"save",name:event.target.elements.name.value.trim()});
  };
  // P10 portable encounters. The host owns the file; seats are re-paired explicitly on import.
  const importDialog = el("dm-encounter-import"), importForm = el("dm-encounter-import-form");
  let pendingEncounter;
  el("dm-export-encounter").onclick = async () => {
    closeFiles();
    try {
      const file = await request("export_encounter");
      const blob = new Blob([JSON.stringify(file, null, 1) + "\n"], {type:"application/json"});
      const url = URL.createObjectURL(blob), a = document.createElement("a");
      a.href = url;
      a.download = "encounter-" + new Date().toISOString().slice(0, 10) + ".json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = "Exported the encounter without player identities, recorded strikes or pending exchanges.";
    } catch (error) { status.textContent = error.message; }
  };
  el("dm-import-encounter").onchange = async event => {
    const file = event.target.files[0];
    event.target.value = "";
    closeFiles();
    if (!file) return;
    try {
      // The local helper accepts request bodies up to 1 MiB.
      if (file.size > 1000 * 1000) throw new Error("Encounter files are limited to 1 MB.");
      const encounter = JSON.parse(await file.text());
      if (encounter?.format !== "aurora-encounter" || !Array.isArray(encounter.rows))
        throw new Error("This file is not an exported encounter.");
      await refresh();
      if (!room?.combat || room.combat.running) throw new Error("End the current encounter before importing.");
      pendingEncounter = {encounter, room};
      const rows = encounter.rows, seats = rows.filter(r => r.actor?.kind === "player");
      const enemies = rows.filter(r => r.actor?.kind === "enemy").length;
      const current = rows.find(r => r.id === encounter.current);
      const currentName = current && (current.actor.enemy?.name ?? current.actor.name);
      el("dm-encounter-import-summary").textContent = [
        enemies + (enemies === 1 ? " enemy" : " enemies"), seats.length + (seats.length === 1 ? " player seat" : " player seats"),
        "round " + encounter.round, currentName ? "turn pointer on " + currentName : "no turn pointer",
        encounter.running ? "exported while running (resume with Start)" : "exported while stopped"
      ].join(" · ") + ".";
      const players = (room.members || []).filter(m => m.member_id !== room.self_id);
      const box = el("dm-encounter-seats");
      box.replaceChildren(...seats.map(seat => {
        const label = document.createElement("label");
        const companions = seat.actor.companions.map(c => c.name);
        label.textContent = seat.actor.name + (companions.length ? " (with " + companions.join(", ") + ")" : "") + " ";
        const select = document.createElement("select");
        select.dataset.seat = seat.id;
        select.append(new Option("Leave out", ""), ...players.map(m => new Option(
          m.name + (players.some(o => o !== m && o.name === m.name) ? " · " + m.member_id.slice(0, 8) : ""), m.member_id)));
        // Guess: prefill only an unambiguous same-name player. The DM still confirms every seat.
        const same = players.filter(m => m.name === seat.actor.name);
        if (same.length === 1) select.value = same[0].member_id;
        label.append(select);
        return label;
      }));
      importForm.querySelector("[role=status]").textContent = "";
      importDialog.showModal();
    } catch (error) { status.textContent = error.message; }
  };
  el("dm-encounter-import-cancel").onclick = () => importDialog.close();
  importForm.onsubmit = async event => {
    event.preventDefault();
    const seats = {}, chosen = new Set();
    for (const select of el("dm-encounter-seats").querySelectorAll("select")) {
      if (!select.value) continue;
      if (chosen.has(select.value)) {
        importForm.querySelector("[role=status]").textContent = "Pair each player with at most one seat.";
        return;
      }
      chosen.add(select.value);
      seats[select.dataset.seat] = select.value;
    }
    if (await change({kind:"import", encounter:pendingEncounter.encounter, seats}, room)) {
      importDialog.close();
      status.textContent = "Imported the encounter. Review the order, then Start encounter.";
    } else importForm.querySelector("[role=status]").textContent = status.textContent;
  };

  // Area spells (O5). The caster sent rolled damage for confirmed targets. Assist rolls each
  // target's save, halves or zeroes damage on a success, and applies resistances, immunities and
  // vulnerabilities to the spell's damage type. The DM checks the table and presses Apply.
  const areaChoices = new Map();
  // Hidden enemies the DM added to a player's area: area ID to a set of row IDs. The caster's
  // sheet never lists hidden enemies, so only the DM can say one was caught in it.
  const areaExtra = new Map();
  let areasKey;
  const AREA_ROLLS = "aurora-dm-area-rolls";
  let areaRolls = {};
  try { areaRolls = JSON.parse(localStorage.getItem(AREA_ROLLS) || "{}"); } catch {}
  const title = text => text.charAt(0).toUpperCase() + text.slice(1);
  function saveBonus(row, ability) {
    const want = [ability, ability.slice(0, 3)];
    const find = map => {
      const key = Object.keys(map || {}).find(k => want.some(w => k.toLowerCase().startsWith(w)));
      return key === undefined ? null : map[key];
    };
    if (row.enemy) {
      const stats = row.enemy.template?.monster.stats;
      if (!stats) return null;
      const save = stats.saves?.[title(ability)];
      if (Number.isInteger(save)) return save;
      const score = stats.abilities?.[title(ability)];
      return Number.isInteger(score) ? Math.floor((score - 10) / 2) : null;
    }
    const member = room.members?.find(m => m.member_id === row.damage_recipient);
    const details = member?.inspection?.details;
    const save = find(details?.saves);
    if (Number.isInteger(save)) return save;
    const score = find(details?.ability_scores);
    return Number.isInteger(score) ? Math.floor((score - 10) / 2) : null;
  }
  // Spells are magical, so "from nonmagical attacks" clauses do not apply to them.
  // R105: the DM can mark their own group damage as not magical.
  // R112: two damage types are two parts. A save halves each part, then each part meets the
  // creature's own resistance, immunity or vulnerability, and the parts add up.
  function areaParts(area) {
    return [{amount: area.amount, type: area.damage_type}, ...(area.extra ? [{amount: area.extra.amount, type: area.extra.damage_type}] : [])];
  }
  function defense(row, area, type = area.damage_type) {
    return monsterAssist.defense(row.enemy?.template?.monster.stats.defenses, type, {magical: !area.nonmagical});
  }
  function defenseNote(row, area) {
    return areaParts(area).map(part => defense(row, area, part.type).note).filter(Boolean).join(", ");
  }
  function areaAmount(area, row, outcome) {
    if (outcome === "table") return 0;
    return areaParts(area).reduce((total, part) => {
      let amount = part.amount;
      if (outcome === "succeeded") amount = area.save?.on_success === "half" ? Math.floor(amount / 2) : 0;
      return total + defense(row, area, part.type).apply(amount);
    }, 0);
  }
  const rollNow = new Set();
  document.addEventListener("dm-settings-change", () => { areasKey = null; if (room?.combat) renderAreas(); });
  function renderAreas() {
    const board = room.combat;
    const pending = (board.areas || []).filter(area => !area.results);
    for (const id of areaExtra.keys()) if (!pending.some(area => area.id === id)) areaExtra.delete(id);
    // Who the map shows inside each pending area's template, for the hidden-enemy list.
    const insideOf = area => new Set((board.templates || []).find(t => t.id === area.template)?.inside || []);
    // Zone spells that start or enter a turn inside a lasting template are in dm-table.js.
    const key = JSON.stringify([pending, board.rows.map(r => [r.id, r.name, Boolean(r.enemy?.revealed)]), pending.map(area => [...insideOf(area)]),
      [...areaExtra].map(([id, rows]) => [id, [...rows]]), room.members?.map(m => [m.member_id, m.inspection?.details?.saves]), busy]);
    if (key === areasKey) return;
    areasKey = key;
    el("dm-areas").hidden = !pending.length;
    let rolled = false;
    el("dm-area-list").replaceChildren(...pending.map(area => {
      const box = make("article", null, "dm-area");
      const byRow = area.dm && board.rows.find(row => row.id === area.by);
      const caster = area.dm ? (byRow ? shownName(byRow) : "the DM") : board.rows.find(row => row.damage_recipient === area.member_id)?.name || "A player";
      const save = area.save ? " · " + title(area.save.ability) + " save DC " + area.save.dc + (area.save.on_success === "half" ? ", half on success" : ", none on success") : " · no save";
      const damageText = areaParts(area).map(part => part.amount + (part.type ? " " + part.type : "")).join(" + ") + (area.extra ? " (" + (area.amount + area.extra.amount) + ")" : "");
      box.append(make("p", area.spell + " from " + caster + " · " + damageText + " damage" + save, "dm-area-head"));
      const table = make("table");
      const head = make("tr");
      for (const label of ["Target", "Save", "Outcome", "Damage"]) head.append(make("th", label));
      table.append(head);
      const inputs = [];
      // Four wolves read as Wolf 1 to Wolf 4, in initiative order.
      const extra = areaExtra.get(area.id) || new Set();
      const named = board.rows.filter(r => area.targets.includes(r.id) || extra.has(r.id) || area.settled?.some(done => done.row === r.id));
      const seen = new Map();
      const label = new Map(named.map(row => {
        const twins = named.filter(other => other.name === row.name).length;
        const n = (seen.get(row.name) || 0) + 1;
        seen.set(row.name, n);
        return [row.id, twins > 1 ? row.name + " " + n : row.name];
      }));
      for (const row of named) {
        const target = row.id;
        const id = area.id + "/" + target;
        const companion = !row.enemy && !row.damage_recipient;
        // R105: players roll their own saves on their sheets and their damage lands there.
        // Rows already settled (by the player, or an earlier Apply) just show what happened.
        const done = area.settled?.find(result => result.row === target);
        if (done) {
          const tr = make("tr", null, "dm-area-done");
          tr.append(make("td", label.get(target)), make("td", row.damage_recipient ? "Rolled on their sheet" : "—"),
            make("td", {failed: area.save ? "Failed" : "Hit", succeeded: "Saved", table: "At the table"}[done.save] || "Done"),
            make("td", done.save === "table" ? "—" : "took " + done.amount));
          table.append(tr);
          continue;
        }
        const theirs = Boolean(area.save && row.damage_recipient);
        const bonus = area.save && !theirs ? saveBonus(row, area.save.ability) : null;
        if (area.save && bonus !== null && !areaRolls[id] && (dmSettings.get("autoSaves") || rollNow.has(area.id))) {
          areaRolls[id] = {d20: monsterAssist.die(20)};
          rolled = true;
        }
        const roll = areaRolls[id];
        const total = roll && bonus !== null ? roll.d20 + bonus : null;
        const suggested = companion ? "table" : theirs ? "wait" : !area.save ? "failed" : total === null ? "" : total >= area.save.dc ? "succeeded" : "failed";
        const choice = areaChoices.get(id) || {outcome: suggested, amount: null};
        areaChoices.set(id, choice);
        const tr = make("tr");
        tr.append(make("td", label.get(target) + (row.enemy && !row.enemy.revealed ? " (hidden)" : "")));
        tr.append(make("td", !area.save ? "—" : theirs ? "Rolling on their sheet" : total === null ? (companion ? "At the table" : bonus !== null ? "Not rolled (" + (bonus >= 0 ? "+" : "−") + Math.abs(bonus) + ")" : "Unknown bonus") : "d20 " + roll.d20 + (bonus >= 0 ? " + " : " − ") + Math.abs(bonus) + " = " + total));
        const outcome = document.createElement("select");
        outcome.setAttribute("aria-label", "Outcome for " + label.get(target));
        if (!choice.outcome) outcome.append(new Option("Choose…", ""));
        if (theirs) outcome.append(new Option("Waiting for them", "wait"));
        for (const [value, label] of [["failed", area.save ? "Failed" : "Hit"], ["succeeded", "Succeeded"], ["table", "At the table"]])
          if (value !== "succeeded" || area.save) outcome.append(new Option(label, value));
        outcome.value = choice.outcome;
        const amount = Object.assign(document.createElement("input"), {type: "number", min: 0, max: 100000});
        amount.setAttribute("aria-label", "Damage to " + label.get(target));
        const fill = () => { amount.disabled = choice.outcome === "wait"; amount.value = choice.outcome && choice.outcome !== "wait" ? String(choice.amount ?? areaAmount(area, row, choice.outcome)) : ""; };
        fill();
        outcome.onchange = () => { choice.outcome = outcome.value; choice.amount = null; fill(); apply.disabled = !ready(); };
        amount.onchange = () => { choice.amount = amount.valueAsNumber; };
        const cell = make("td");
        cell.append(outcome);
        const note = defenseNote(row, area) || (companion ? "companion" : "");
        if (note) cell.append(make("span", " " + note, "dm-area-note"));
        tr.append(cell);
        const damage = make("td");
        damage.append(amount);
        tr.append(damage);
        table.append(tr);
        inputs.push({row: target, choice, amount, theirs, name: label.get(target)});
      }
      box.append(table);
      // Hidden enemies the caster could not pick. Ones the map shows inside come first; none is
      // added until the DM ticks it.
      const inside = insideOf(area);
      const hidden = board.rows.filter(r => r.enemy && !r.enemy.revealed && !area.targets.includes(r.id) && !area.settled?.some(done => done.row === r.id))
        .sort((a, b) => Number(inside.has(b.id)) - Number(inside.has(a.id)));
      if (hidden.length) {
        const pick = make("details", null, "dm-area-hidden");
        if (extra.size || hidden.some(r => inside.has(r.id))) pick.open = true;
        pick.append(make("summary", "Hidden creatures in it?" + (inside.size && hidden.some(r => inside.has(r.id)) ? " (" + hidden.filter(r => inside.has(r.id)).length + " inside on the map)" : "")));
        const list = make("div", null, "dm-area-hidden-list");
        for (const row of hidden) {
          const tick = Object.assign(document.createElement("input"), {type: "checkbox", checked: extra.has(row.id), disabled: busy});
          tick.onchange = () => {
            const set = areaExtra.get(area.id) || new Set();
            if (tick.checked) set.add(row.id); else { set.delete(row.id); areaChoices.delete(area.id + "/" + row.id); }
            areaExtra.set(area.id, set);
            areasKey = null;
            renderAreas();
          };
          const option = make("label");
          option.append(tick, " " + row.name + (inside.has(row.id) ? " · inside on the map" : ""));
          list.append(option);
        }
        pick.append(list, make("p", "The caster's sheet doesn't show hidden creatures. Tick one to include it; the player won't see it in the outcome.", "dm-area-note"));
        box.append(pick);
      }
      const ready = () => inputs.every(input => input.choice.outcome) && inputs.some(input => input.choice.outcome !== "wait");
      const waiting = inputs.filter(input => input.choice.outcome === "wait");
      if (waiting.length) box.append(make("p", "Waiting for " + waiting.map(input => input.name).join(", ") + " to answer on their sheet. Apply settles everyone else now; pick an outcome to answer for a player.", "dm-area-waiting"));
      const actions = make("div", null, "dm-area-actions");
      const apply = make("button", "Apply", "dm-primary");
      apply.type = "button";
      apply.disabled = busy || !ready();
      apply.onclick = async () => {
        const results = inputs.filter(({choice}) => choice.outcome !== "wait").map(({row, choice, amount}) => ({row, amount: Math.max(0, Math.min(100000, Math.floor(amount.valueAsNumber) || 0)), save: choice.outcome}));
        if (await change({kind: "apply_area", id: area.id, results})) {
          areaExtra.delete(area.id);
          for (const {row, choice} of inputs) if (choice.outcome !== "wait") { areaChoices.delete(area.id + "/" + row); delete areaRolls[area.id + "/" + row]; }
          try { localStorage.setItem(AREA_ROLLS, JSON.stringify(areaRolls)); } catch {}
        }
      };
      const dismiss = make("button", "Dismiss");
      dismiss.type = "button";
      dismiss.disabled = busy;
      dismiss.onclick = () => change({kind: "dismiss_area", id: area.id});
      // With automatic saves off, Assist rolls only when asked.
      if (area.save && !dmSettings.get("autoSaves") && inputs.some(({row, theirs}) => !theirs && !areaRolls[area.id + "/" + row])) {
        const roll = make("button", "Roll saves");
        roll.type = "button";
        roll.disabled = busy;
        roll.onclick = () => { rollNow.add(area.id); areasKey = null; renderAreas(); };
        actions.append(roll);
      }
      // One click for the whole group: everyone failed (full damage) or everyone saved
      // (half or none). Companions stay at the table.
      if (area.save) for (const [label, outcome] of [["All failed", "failed"], ["All saved", "succeeded"]]) {
        const all = make("button", label);
        all.type = "button";
        all.disabled = busy;
        all.title = (outcome === "failed" ? "Full damage to every target" : (area.save.on_success === "half" ? "Half damage to every target" : "No damage to any target")) + ". Players still answering keep their own roll.";
        all.onclick = () => {
          for (const input of inputs) if (!["table", "wait"].includes(input.choice.outcome)) Object.assign(input.choice, {outcome, amount: null});
          areasKey = null;
          renderAreas();
        };
        actions.append(all);
      }
      actions.append(apply, dismiss);
      box.append(actions);
      return box;
    }));
    if (rolled) try { localStorage.setItem(AREA_ROLLS, JSON.stringify(areaRolls)); } catch {}
  }

  // Concentration reminders: when a concentrating enemy or player loses HP, note the
  // Constitution save DC (half the damage, at least 10). The DM or player still rolls.
  const lastHp = new Map();
  const checks = [];
  const concentrationList = el("dm-concentration");
  function watchConcentration() {
    const seen = new Set();
    for (const row of room.combat.rows) {
      let hp, focus = "", name = shownName(row);
      if (row.enemy) {
        hp = row.enemy.hp;
        if (/concentrat/i.test(row.enemy.conditions || "") || (row.enemy.timers || []).some(t => t.remaining && /concentrat/i.test(t.name))) focus = "concentrating";
      } else if (row.damage_recipient) {
        const vitals = room.members?.find(m => m.member_id === row.damage_recipient)?.inspection?.vitals;
        hp = vitals ? (vitals.current_hp ?? 0) + (vitals.temporary_hp || 0) : undefined;
        if (vitals?.concentration) focus = "concentrating on " + vitals.concentration;
      }
      if (hp == null) continue;
      seen.add(row.id);
      const before = lastHp.get(row.id);
      lastHp.set(row.id, hp);
      if (before == null || hp >= before || !focus) continue;
      const damage = before - hp;
      checks.push({id: crypto.randomUUID(), row: row.id, enemy: Boolean(row.enemy),
        text: name + " took " + damage + " damage while " + focus + ".", dc: Math.max(10, Math.floor(damage / 2))});
    }
    for (const id of [...lastHp.keys()]) if (!seen.has(id)) lastHp.delete(id);
    while (checks.length > 6) checks.shift();
    renderChecks();
  }
  function renderChecks() {
    concentrationList.hidden = !checks.length;
    concentrationList.replaceChildren(...checks.map(check => {
      const item = make("li", null, "dm-concentration-check");
      const text = make("span");
      text.append(make("strong", "Concentration check · CON save DC " + check.dc), make("small", check.text + (check.enemy ? " Roll for it." : " Their sheet asks them to roll.")));
      const dismiss = make("button", "Done");
      dismiss.type = "button";
      dismiss.setAttribute("aria-label", "Dismiss: " + check.text);
      dismiss.onclick = () => { checks.splice(checks.indexOf(check), 1); renderChecks(); };
      item.append(text, dismiss);
      return item;
    }));
  }

  // R90: party rests. One button sends a rest offer to every player with the same action ID;
  // each sheet takes the rest with its own choices and answers. The line below shows who's done.
  const restBox = el("dm-rest"), restStatus = el("dm-rest-status");
  let restBusy = false;
  // Offers come back in no particular order, so remember which call is the latest.
  let lastRest = null;
  try { lastRest = localStorage.getItem("aurora-dm-last-rest"); } catch {}
  function renderRest() {
    const players = (room?.members || []).filter(m => m.member_id !== room.self_id);
    restBox.hidden = !room || room.ended || !players.length;
    for (const button of restBox.querySelectorAll("[data-party-rest]")) button.disabled = restBusy;
    const rests = (room?.offers || []).filter(offer => offer.effect.kind === "rest" && offer.sender === room.self_id);
    const latest = rests.find(offer => offer.action_id === lastRest);
    if (!latest || restBusy) return;
    const batch = rests.filter(offer => offer.action_id === latest.action_id);
    const name = id => room.members?.find(m => m.member_id === id)?.name || "A player who left";
    const group = statuses => batch.filter(offer => statuses.includes(offer.status)).map(offer => name(offer.recipient));
    const done = group(["accepted"]), waiting = group(["pending", "claimed"]), skipped = group(["declined"]);
    restStatus.textContent = (latest.effect.amount === "long" ? "Long rest" : "Short rest") + ": "
      + [done.length ? done.join(", ") + " done" : "", waiting.length ? "waiting on " + waiting.join(", ") : "",
        skipped.length ? skipped.join(", ") + " skipped" : ""].filter(Boolean).join(" · ") + ".";
  }
  panel.addEventListener("click", event => {
    const rest = event.target.closest("[data-after-rest]")?.dataset.afterRest;
    if (rest) restBox.querySelector("[data-party-rest=" + rest + "]")?.click();
  });
  document.addEventListener("dm-settings-change", () => controls());
  // R117: Heroic Inspiration for one player, from their card here or in the party list.
  // Their sheet marks it without asking; their card shows a star once it has.
  let inspiring = false;
  document.addEventListener("dm-award-inspiration", async event => {
    const member = room?.members?.find(m => m.member_id === event.detail?.member);
    if (!member || inspiring || room.ended) return;
    inspiring = true;
    try {
      await request("offer", {room_id: room.room_id, command_id: crypto.randomUUID(), command: {kind: "send", action_id: crypto.randomUUID(),
        recipient: member.member_id, source: "Inspiration", effect: {kind: "inspiration"}}});
      status.textContent = "Gave " + member.name + " Inspiration.";
    } catch (error) { status.textContent = "Couldn't give Inspiration: " + error.message; }
    finally { inspiring = false; await refresh(); }
  });
  restBox.addEventListener("click", async event => {
    const kind = event.target.closest("[data-party-rest]")?.dataset.partyRest;
    if (!kind || restBusy || !room) return;
    const players = (room.members || []).filter(m => m.member_id !== room.self_id && m.active !== false);
    const action_id = crypto.randomUUID();
    lastRest = action_id;
    try { localStorage.setItem("aurora-dm-last-rest", action_id); } catch {}
    restBusy = true;
    renderRest();
    const failed = [];
    for (const member of players) {
      try {
        await request("offer", {room_id: room.room_id, command_id: crypto.randomUUID(), command: {kind: "send", action_id,
          recipient: member.member_id, source: kind === "long" ? "Long rest" : "Short rest", effect: {kind: "rest", amount: kind}}});
      } catch (error) { failed.push(member.name); console.warn("rest offer", error.message); }
    }
    restBusy = false;
    restStatus.textContent = (kind === "long" ? "Long rest" : "Short rest") + " called for the party."
      + (failed.length ? " Couldn't reach " + failed.join(", ") + "." : "");
    await refresh();
  });

  // Prepared fights (R95): each saved fight with what it holds and how hard it is for the
  // party, loaded or deleted in one click. Monster library "Add to" builds them.
  function renderPrepared(board) {
    const details = board.save_details || [];
    const list = el("dm-prepared");
    list.replaceChildren(...details.map(saved => {
      const item = make("li");
      const counts = new Map();
      for (const e of saved.enemies) {
        const kind = e.template?.monster?.name || e.name;
        counts.set(kind, (counts.get(kind) || 0) + 1);
      }
      const what = [...counts].map(([kind, n]) => kind + (n > 1 ? " × " + n : "")).join(", ") || "No enemies";
      const head = make("div", null, "dm-prepared-head");
      head.append(make("strong", saved.name), make("small", what + (saved.players ? " · saved with " + saved.players + (saved.players === 1 ? " player" : " players") : "")
        + (saved.spots ? " · " + saved.spots + (saved.spots === 1 ? " token spot" : " token spots") + " on the map" : ""), "dm-muted"));
      const rating = table.difficultyOf(saved.enemies);
      if (rating) {
        const line = make("small", rating.rating + " · " + rating.line, "dm-prepared-rating");
        line.dataset.rating = rating.rating.toLowerCase().replace(/\s+/g, "-");
        line.title = rating.detail;
        head.append(line);
      }
      const load = make("button", "Load");
      load.type = "button";
      // R109: a prepared fight can join a running one as reinforcements; a roster can't.
      load.disabled = board.running && saved.players > 0;
      if (board.running && !saved.players) load.textContent = "Add to fight";
      load.title = board.running ? (saved.players ? "End the current encounter first" : "Adds these enemies to the running fight")
        : saved.players ? "Replaces the order with this saved roster" : "Replaces the enemies and keeps the players in the order";
      load.onclick = async () => {
        if (await change({kind:"load", name:saved.name})) {
          closeFiles();
          status.textContent = (board.running ? "Added " : "Loaded ") + saved.name + "." + (saved.spots ? " Owlbear puts the tokens where they were saved." : "");
        }
      };
      const add = make("button", "Add monsters");
      add.type = "button";
      add.onclick = () => openPrepare(saved.name);
      const forget = make("button", "Delete");
      forget.type = "button";
      forget.onclick = async () => {
        if (forget.dataset.confirm !== "true") { forget.dataset.confirm = "true"; forget.textContent = "Delete " + saved.name + "?"; return; }
        if (await change({kind:"forget", name:saved.name})) status.textContent = "Deleted " + saved.name + ".";
      };
      const actions = make("div", null, "dm-prepared-actions");
      actions.append(load, add, forget);
      item.append(head, actions);
      return item;
    }));
    if (!details.length) list.append(make("li", "No saved fights yet.", "dm-muted"));
    // The library's "Add to" lists fights with no players: the prepared ones.
    const target = el("monster-target");
    const chosen = target.value;
    const names = details.filter(d => !d.players).map(d => d.name);
    target.replaceChildren(new Option("This encounter", ""), ...names.map(n => new Option(n, n)), new Option("New prepared fight…", "__new"));
    target.value = [...target.options].some(o => o.value === chosen) ? chosen : "";
    el("monster-add").dispatchEvent(new Event("prepare-target"));
  }
  function openPrepare(name) {
    closeFiles();
    const target = el("monster-target");
    if (name && ![...target.options].some(o => o.value === name)) target.add(new Option(name, name), target.options.length - 1);
    target.value = name || "__new";
    el("monster-add").dispatchEvent(new Event("prepare-target"));
    el("dm-open-library").click();
    if (!name) queueMicrotask(() => el("monster-add").elements.prepName.focus());
  }
  el("dm-prepare-new").onclick = () => openPrepare(null);
  // R109: save the enemies in this encounter as a prepared fight, as they are now (HP,
  // conditions, hidden or shown) and with their Owlbear token spots. Players aren't saved.
  const prepSave = el("dm-prepare-save");
  prepSave.onsubmit = async event => {
    event.preventDefault();
    const board = room?.combat, input = prepSave.elements.name, button = prepSave.querySelector("button");
    const name = input.value.trim();
    const enemies = (board?.rows || []).filter(row => row.enemy);
    if (!enemies.length) { status.textContent = "Add enemies to this encounter first, then save them as a fight."; return; }
    if (board.saves.includes(name) && button.dataset.confirm !== name) {
      button.dataset.confirm = name;
      button.querySelector("span").textContent = "Replace " + name + "?";
      return;
    }
    delete button.dataset.confirm;
    button.querySelector("span").textContent = "Save this fight's enemies";
    const ids = new Set(enemies.map(row => row.id));
    const spots = Object.fromEntries(Object.entries(board.spots || {}).filter(([id]) => ids.has(id)));
    const placed = Object.keys(spots).length;
    if (await change({kind:"save", name, enemies_only:true, spots})) {
      input.value = "";
      closeFiles();
      status.textContent = "Saved " + name + ": " + enemies.length + (enemies.length === 1 ? " enemy" : " enemies")
        + (placed ? ", " + placed + " with Owlbear token spots." : ". No Owlbear tokens were linked, so loading it places them in the middle of the map view.");
    }
  };
  prepSave.elements.name.oninput = () => {
    const button = prepSave.querySelector("button");
    delete button.dataset.confirm;
    button.querySelector("span").textContent = "Save this fight's enemies";
  };

  // Keyboard shortcuts (R95): N runs Next Turn and D puts the cursor in the selected enemy's
  // damage box. They stay out of the way while typing, in a dialog, or with a modifier held.
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || panel.hidden) return;
    const target = event.target;
    if (target.closest?.("input, textarea, select, [contenteditable], dialog") || document.querySelector("dialog[open]")) return;
    const key = event.key.toLowerCase();
    if (key === "n") {
      const next = panel.querySelector("[data-edit=next]");
      if (next.disabled) return;
      event.preventDefault();
      next.click();
    } else if (key === "d") {
      const box = document.querySelector(".dm-quick-hp input[type=number]");
      if (!box || box.disabled) return;
      event.preventDefault();
      box.focus();
      box.select();
    }
  });

  return async state => {
    room = state;
    renderRest();
    panel.hidden = !room?.combat || room.ended;
    if (!panel.hidden) watchConcentration();
    if (panel.hidden) {
      signature = null;
      damageSignature = null;
      currentEnemy = null;
      if (dialog.open) dialog.close();
      renderActions(room, null, busy);
      return;
    }
    const board = room.combat;
    const next = JSON.stringify([room.room_id,board.id,board.revision]);
    const damageNext = JSON.stringify([
      room.members?.map(m => [m.member_id, m.name, m.online, m.inspection?.vitals?.effective_ac]),
      room.offers?.filter(offer => offer.effect.kind === "damage")
    ]);
    renderAreas();
    table.render(room);
    if (signature === next) {
      followMap();
      renderTurns();
      const row = selected();
      const member = row && !row.enemy && row.damage_recipient && room.members?.find(m => m.member_id === row.damage_recipient);
      if (cardKey !== JSON.stringify([row, member?.inspection, board.running, board.current, dmInspiring(room)])) renderEnemyCard(row);
      if (damageSignature !== damageNext) renderActions(room, selected(), busy);
      damageSignature = damageNext;
      return;
    }
    signature = next;
    damageSignature = damageNext;
    const prior = order.value, save = el("dm-saves").value;
    order.replaceChildren(...board.rows.map(row => new Option(
      (board.running && row.id === board.current ? "Current · " : "") + row.score + " · " + shownName(row) + (typeName(row) ? " (" + typeName(row) + ")" : "")
        + (row.enemy?.template?.pack.edition ? " · " + row.enemy.template.pack.edition : "")
        + (row.shared?.length ? " with " + row.shared.join(", ") : ""),row.id)));
    const activeEnemy = board.running && board.rows.find(row => row.id === board.current && (row.enemy || row.lair));
    // When the fight starts, show whoever goes first, not what was picked during set-up.
    const started = dmSettings.get("focusedScreen") && board.running && wasRunning === false && board.current;
    order.value = started ? board.current : activeEnemy && activeEnemy.id !== currentEnemy ? activeEnemy.id
      : board.rows.some(row => row.id === prior) ? prior : board.current || board.rows[0]?.id || "";
    currentEnemy = activeEnemy?.id;
    wasRunning = board.running;
    el("dm-saves").replaceChildren(...board.saves.map(name => new Option(name,name)));
    if (board.saves.includes(save)) el("dm-saves").value = save;
    renderPrepared(board);
    el("dm-round").textContent = board.running ? "Round " + board.round : "Encounter inactive";
    controls();
    followMap();
  };
}
