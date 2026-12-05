// R117: things the table forgets between fights, on the Character page. Heroic Inspiration
// (the DM can award it), Exhaustion 0 to 6 with what each level does, and Hit Dice by size.
// They live in the encounter progress, so Undo, backups and party sharing cover them.
const characterTrackers = (() => {
  const box = document.getElementById("character-trackers");
  const status = document.getElementById("encounter-status");
  const pool = String(box?.dataset.hitDice || "").split(",").flatMap((entry) => {
    const [die, count] = entry.split(":").map(Number);
    return Number.isInteger(die) && die > 0 && Number.isInteger(count) && count > 0 ? [{die, count}] : [];
  });
  const con = Number(box?.dataset.con) || 0;
  const rules = (state) => state.focus?.rules === "2024" ? "2024" : "2014";
  const inspirationName = (state) => rules(state) === "2024" ? "Heroic Inspiration" : "Inspiration";

  // What each Exhaustion level does. 2014 effects add up level by level; 2024 scales with the level.
  const EXHAUSTION_2014 = ["", "Disadvantage on ability checks", "Speed halved", "Disadvantage on attack rolls and saving throws",
    "Hit point maximum halved", "Speed reduced to 0", "Death"];
  function exhaustionEffect(level, state) {
    if (!level) return "No exhaustion.";
    if (level >= 6) return "Level 6: the character dies.";
    if (rules(state) === "2024") {
      return `−${2 * level} to every d20 test (attacks, checks and saves). Speed −${5 * level} ft. A long rest removes 1 level.`;
    }
    return EXHAUSTION_2014.slice(1, level + 1).join(". ") + ". A long rest with food and drink removes 1 level.";
  }

  const progress = (state) => state.progress ||= previewEncounter.emptyProgress();
  const exhaustion = (state) => Math.max(0, Math.min(6, Number(state.progress?.exhaustion) || 0));
  const inspired = (state) => state.progress?.inspiration === true;
  const spent = (state, die) => Math.max(0, Math.min(pool.find((entry) => entry.die === die)?.count || 0,
    Number(state.progress?.hitDiceSpent?.[die]) || 0));
  const left = (state, die) => (pool.find((entry) => entry.die === die)?.count || 0) - spent(state, die);

  function setInspiration(state, on, why = "") {
    if (inspired(state) === on) return false;
    const target = progress(state);
    if (on) target.inspiration = true;
    else delete target.inspiration;
    previewEncounter.log(state, "action", (on ? "Gained " : "Used ") + inspirationName(state) + (why ? " · " + why : ""));
    return on ? "gaining " + inspirationName(state) : "using " + inspirationName(state);
  }
  function setExhaustion(state, level) {
    const next = Math.max(0, Math.min(6, level));
    const before = exhaustion(state);
    if (next === before) return false;
    const target = progress(state);
    if (next) target.exhaustion = next;
    else delete target.exhaustion;
    previewEncounter.log(state, "effect", next ? `Exhaustion ${next}` : "Exhaustion cleared");
    return "changing exhaustion";
  }
  function setSpent(state, die, count) {
    const total = pool.find((entry) => entry.die === die)?.count || 0;
    const next = Math.max(0, Math.min(total, count));
    if (next === spent(state, die)) return false;
    const target = progress(state);
    const map = {...target.hitDiceSpent};
    if (next) map[die] = next;
    else delete map[die];
    if (Object.keys(map).length) target.hitDiceSpent = map;
    else delete target.hitDiceSpent;
    return true;
  }

  function make(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function stepper(label, value, onLower, onRaise, {min = 0, max}) {
    const group = make("div", null, "tracker-stepper");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    const lower = make("button", "−");
    lower.type = "button";
    lower.setAttribute("aria-label", "Lower " + label);
    lower.disabled = value <= min;
    lower.onclick = onLower;
    const raise = make("button", "+");
    raise.type = "button";
    raise.setAttribute("aria-label", "Raise " + label);
    raise.disabled = value >= max;
    raise.onclick = onRaise;
    group.append(lower, make("strong", String(value)), raise);
    return group;
  }
  const act = (update) => previewEncounter.transact(update);

  let signature;
  function render() {
    const state = previewEncounter.current();
    const level = exhaustion(state);
    const on = inspired(state);
    const next = JSON.stringify([on, level, rules(state), pool.map(({die}) => spent(state, die))]);
    renderHeader(state, on, level);
    document.body.classList.toggle("is-concentrating", Boolean(state.focus?.active));
    if (!box || next === signature) return;
    signature = next;
    const focused = document.activeElement && box.contains(document.activeElement)
      ? document.activeElement.getAttribute("aria-label") || document.activeElement.textContent : null;

    const inspiration = make("article", null, "tracker-card tracker-inspiration");
    inspiration.dataset.on = String(on);
    inspiration.append(make("h3", inspirationName(state)));
    const toggle = make("button", null, "tracker-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-pressed", String(on));
    toggle.append(make("span", "★", "tracker-star"), make("span", on ? "You have it" : "None"));
    toggle.title = on ? "Click when you spend it" : "Click when the DM gives you one";
    toggle.onclick = () => act((draft) => setInspiration(draft, !inspired(draft)));
    inspiration.append(toggle, make("p", on
      ? (rules(state) === "2024" ? "Spend it to reroll any one die." : "Spend it for advantage on one roll.")
      : "The DM can award it from their screen.", "tracker-note"));

    const tired = make("article", null, "tracker-card tracker-exhaustion");
    tired.dataset.level = String(level);
    tired.append(make("h3", "Exhaustion"),
      stepper("exhaustion", level, () => act((draft) => setExhaustion(draft, exhaustion(draft) - 1)),
        () => act((draft) => setExhaustion(draft, exhaustion(draft) + 1)), {max: 6}),
      make("p", exhaustionEffect(level, state), "tracker-note"));

    const cards = [inspiration, tired];
    if (pool.length) {
      const dice = make("article", null, "tracker-card tracker-hit-dice");
      dice.append(make("h3", "Hit Dice"));
      const list = make("div", null, "tracker-dice");
      for (const {die, count} of pool) {
        const row = make("div", null, "tracker-die");
        row.append(make("span", "d" + die, "tracker-die-size"),
          stepper("d" + die + " Hit Dice left", left(state, die),
            () => act((draft) => setSpent(draft, die, spent(draft, die) + 1) && "spending a Hit Die"),
            () => act((draft) => setSpent(draft, die, spent(draft, die) - 1) && "regaining a Hit Die"), {max: count}),
          make("small", "of " + count));
        list.append(row);
      }
      dice.append(list, make("p", "Spend them in a short rest to heal d" + pool.map(({die}) => die).join(" or d")
        + (con ? ` ${con > 0 ? "+" : "−"} ${Math.abs(con)} each` : "") + ".", "tracker-note"));
      cards.push(dice);
    }
    box.replaceChildren(...cards);
    if (focused) [...box.querySelectorAll("button")].find((button) =>
      (button.getAttribute("aria-label") || button.textContent) === focused)?.focus({preventScroll: true});
  }

  // A star and the exhaustion level next to the name, so they show on every page.
  const header = document.querySelector(".identity > div");
  const chips = make("span", null, "tracker-chips");
  header?.querySelector("h1")?.after(chips);
  function renderHeader(state, on, level) {
    const next = [on ? `<span class="tracker-chip is-inspired" title="${inspirationName(state)}">★ ${inspirationName(state)}</span>` : "",
      level ? `<span class="tracker-chip is-exhausted" title="${exhaustionEffect(level, state)}">Exhaustion ${level}</span>` : ""].join("");
    if (chips.innerHTML !== next) chips.innerHTML = next;
    chips.hidden = !next;
  }

  // The short rest dialog spends Hit Dice: choose how many of each size, roll or type the total.
  const restForm = document.getElementById("rest-form");
  const restBox = document.getElementById("rest-hit-dice");
  function openRest(kind) {
    if (!restBox) return;
    const state = previewEncounter.current();
    restBox.replaceChildren();
    restBox.hidden = !pool.length;
    if (!pool.length) return;
    if (kind === "long") {
      const regain = rules(state) === "2024" ? "all" : "half";
      const missing = pool.reduce((sum, {die}) => sum + spent(state, die), 0);
      restBox.append(make("p", missing ? `Hit Dice: you regain ${regain} of your spent Hit Dice (${missing} spent).` : "Hit Dice: all available."));
      if (exhaustion(state)) restBox.append(make("p", `Exhaustion ${exhaustion(state)} → ${exhaustion(state) - 1}.`));
      return;
    }
    restBox.append(make("p", "Spend Hit Dice", "tracker-rest-title"));
    const row = make("div", null, "tracker-rest-dice");
    for (const {die} of pool) {
      const label = make("label", "d" + die + " ");
      const input = make("input");
      Object.assign(input, {type: "number", min: 0, max: left(state, die), value: 0, name: "hitDie" + die});
      input.dataset.hitDie = String(die);
      label.append(input, make("small", ` of ${left(state, die)} left`));
      row.append(label);
    }
    const roll = make("button", "Roll them");
    roll.type = "button";
    const result = make("span", "", "tracker-rest-result");
    roll.onclick = () => {
      const rolls = [];
      for (const input of restBox.querySelectorAll("[data-hit-die]")) {
        const count = Math.max(0, Math.min(Number(input.max), input.valueAsNumber || 0));
        for (let index = 0; index < count; index += 1) {
          rolls.push(1 + crypto.getRandomValues(new Uint32Array(1))[0] % Number(input.dataset.hitDie));
        }
      }
      if (!rolls.length) { result.textContent = "Choose how many to spend first."; return; }
      // Each die heals at least 0, even with a negative Constitution modifier.
      const total = rolls.reduce((sum, value) => sum + Math.max(0, value + con), 0);
      restForm.elements.healing.value = String(total);
      const bonus = con ? ` ${con > 0 ? "+" : "−"} ${Math.abs(con * rolls.length)} CON` : "";
      result.textContent = `Rolled ${rolls.join(", ")}${bonus} = ${total} HP. Change it if you rolled at the table.`;
    };
    row.append(roll);
    restBox.append(row, result);
  }
  // Called inside the rest's transaction, so one Undo takes the whole rest back.
  function applyRest(state, kind) {
    const notes = [];
    if (kind === "short") {
      for (const input of restBox?.querySelectorAll("[data-hit-die]") || []) {
        const die = Number(input.dataset.hitDie);
        const count = Math.max(0, Math.min(left(state, die), input.valueAsNumber || 0));
        if (count && setSpent(state, die, spent(state, die) + count)) {
          previewEncounter.log(state, "resource", `Spent ${count} d${die} Hit ${count === 1 ? "Die" : "Dice"}`);
          notes.push(`Spent ${count}d${die}.`);
        }
      }
      return notes;
    }
    const total = pool.reduce((sum, {count}) => sum + count, 0);
    let regain = rules(state) === "2024" ? total : Math.max(1, Math.floor(total / 2));
    let regained = 0;
    // Largest dice first, as most players would choose.
    for (const {die} of pool) {
      const back = Math.min(regain, spent(state, die));
      if (back && setSpent(state, die, spent(state, die) - back)) { regain -= back; regained += back; }
    }
    if (regained) {
      previewEncounter.log(state, "resource", `Regained ${regained} Hit ${regained === 1 ? "Die" : "Dice"}`);
      notes.push(`Regained ${regained} Hit ${regained === 1 ? "Die" : "Dice"}.`);
    }
    if (exhaustion(state) && exhaustion(state) < 6) {
      setExhaustion(state, exhaustion(state) - 1);
      notes.push(`Exhaustion is now ${exhaustion(state)}.`);
    }
    return notes;
  }

  document.addEventListener("preview-encounter-change", render);
  render();
  return {inspired, exhaustion, setInspiration, openRest, applyRest, inspirationName};
})();
