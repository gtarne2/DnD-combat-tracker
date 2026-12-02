// R108: the DM's rules search. The SRD rules database comes from the local helper (the DM page
// doesn't embed it); monsters come from the DM's own Monster library, imports included, so one
// search box covers spells, conditions, rules, items, class features and every stat block.
function setupDmRules(request) {
  const el = id => document.getElementById(id);
  const dialog = el("dm-rules");
  if (!dialog) return;
  const query = el("dm-rules-query");
  const list = el("dm-rules-results");
  const detail = el("dm-rules-detail");
  rulesSearch.setLoader(() => request("rules/db"));
  const filters = rulesSearch.filterBar({onChange: () => { render(); query.focus(); }});
  el("dm-rules-filters").replaceWith(filters.element);
  let current = null, monsters = null, shown = [];

  const message = (text, className = "rules-empty") => {
    const p = document.createElement("p");
    p.className = className;
    p.textContent = text;
    return p;
  };
  // Monster packs load once per opening, so imports made since show up.
  async function loadMonsters() {
    try {
      const packs = await request("monsters/list");
      const sources = await Promise.all(packs.map(({info}) => request("monsters/get", info.id)));
      rulesSearch.setEntries("monster-library", sources.flatMap(source => source.pack.monsters.map(monster => {
        const s = monster.stats || {}, info = source.pack.info;
        return {id: "monster:" + info.id + "::" + monster.id, kind: "monster", name: monster.name, src: info.id,
          srcName: info.source || info.id, edition: info.edition || "",
          sub: [s.challenge != null && s.challenge !== "" ? "CR " + s.challenge : "Template", s.size, s.creature_type].filter(Boolean).join(" · "),
          tags: [s.creature_type, s.size].filter(Boolean),
          credit: [info.source || info.id, info.attribution].filter(Boolean).join(" · "),
          render: target => {
            const block = document.createElement("div");
            block.className = "monster-stat-block";
            renderMonsterStatBlock(block, {pack: info, monster});
            const library = el("dm-open-library");
            if (library && library.offsetParent !== null) {
              const add = document.createElement("button");
              add.type = "button";
              add.className = "dm-accent";
              add.textContent = "Add from Monster library";
              add.onclick = () => {
                dialog.close();
                el("monster-search").value = monster.name;
                library.click();
              };
              target.append(add);
            }
            target.append(block);
          }};
      })));
      monsters = true;
    } catch {
      monsters = false; // No library on this page (a player-side helper): rules only.
    }
  }

  function show(entry, focus = false) {
    current = entry;
    rulesSearch.renderDetail(detail, entry);
    detail.scrollTop = 0;
    for (const button of list.querySelectorAll(".rules-result")) {
      button.setAttribute("aria-current", String(button.dataset.ruleId === entry.id));
    }
    if (focus) list.querySelector(`[data-rule-id="${CSS.escape(entry.id)}"]`)?.focus();
  }
  function render() {
    if (!rulesSearch.loaded()) {
      list.replaceChildren(message("Loading the rules…", "rules-loading"));
      rulesSearch.ready().then(() => rulesSearch.loaded() && render())
        .catch(error => list.replaceChildren(message("The rules aren't available: " + error.message)));
      return;
    }
    const {kind, edition} = filters.value();
    const raw = query.value.trim();
    const limit = raw ? 80 : 300;
    shown = rulesSearch.search(raw, {kind, edition, limit});
    list.replaceChildren(...shown.map(entry => rulesSearch.resultButton(entry, picked => show(picked))));
    if (!shown.length) list.append(message(kind === "monster" && monsters === false ? "The Monster library isn't available here." : "No matches."));
    else if (shown.length === limit) list.append(message(`Showing the first ${limit}. Type more to narrow it down.`));
    // The best match opens straight away, so typing "grapp" shows Grappled with no click.
    if (shown.length && (raw || !current) && !(current && shown.slice(0, 1).includes(current))) show(shown[0]);
    else if (current) show(current);
  }
  async function open(text) {
    if (!dialog.open) dialog.showModal();
    if (text != null) query.value = text;
    query.focus();
    query.select();
    render();
    await loadMonsters();
    render();
  }

  query.addEventListener("input", render);
  dialog.addEventListener("keydown", event => {
    const buttons = [...list.querySelectorAll(".rules-result")];
    const index = buttons.indexOf(document.activeElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = buttons[index + (event.key === "ArrowDown" ? 1 : -1)] || (event.key === "ArrowDown" ? buttons[0] : query);
      next.focus();
      if (next !== query) next.click();
    } else if (event.key === "Enter" && event.target === query && shown[0]) {
      event.preventDefault();
      show(shown[0], true);
    }
  });
  el("dm-rules-open").onclick = () => open();
  el("dm-rules-close").onclick = () => dialog.close();
  // Ctrl+K or / opens the search from anywhere on the dashboard, except while typing.
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || document.querySelector("dialog[open]")) return;
    const typing = event.target.closest?.("input, textarea, select, [contenteditable]");
    const slash = event.key === "/" && !typing && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (slash || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k")) {
      event.preventDefault();
      open();
    }
  });
  // Preload, so "Damage several" can use the spell table before the dialog is ever opened.
  rulesSearch.ready().catch(() => {});
  return {open};
}
