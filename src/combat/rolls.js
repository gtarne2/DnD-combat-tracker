const rollReference = (() => {
  const dialog = document.getElementById("roll-dialog");
  const search = document.getElementById("roll-search");
  const empty = document.getElementById("roll-empty");
  const sections = [...dialog.querySelectorAll("[data-roll-section]")].map((node) => ({
    node, heading: node.querySelector("h3"), entries: [...node.querySelectorAll("[data-roll-entry]")].map((entry) => ({
      entry, words: `${(entry.querySelector("summary") || entry).textContent} ${entry.querySelector("abbr")?.title || ""}`.toLowerCase(),
    })),
  }));
  const tabs = [...dialog.querySelectorAll("[data-roll-tab]")];
  const saves = [...dialog.querySelectorAll("[data-roll-save]")].map((entry) => {
    const total = entry.querySelector("summary > strong");
    const override = entry.querySelector("[data-save-override]");
    return { key: entry.dataset.rollSave, total, override, imported: total.textContent };
  });
  let selected = "skills";

  function render() {
    const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const searching = terms.length > 0;
    let matches = false;
    for (const {node, heading, entries} of sections) {
      const category = heading.textContent.toLowerCase();
      let found = false;
      for (const {entry, words} of entries) {
        entry.hidden = !terms.every((term) => `${words} ${category}`.includes(term));
        found ||= !entry.hidden;
      }
      node.hidden = searching ? !found : node.dataset.rollSection !== selected;
      heading.hidden = !searching;
      for (const hint of node.querySelectorAll("[data-roll-unfiltered]")) hint.hidden = searching;
      matches ||= found;
    }
    empty.hidden = !searching || matches;
    for (const tab of tabs) tab.setAttribute("aria-pressed", String(!searching && tab.dataset.rollTab === selected));
    dialog.querySelector(".roll-results").scrollTop = 0;
  }

  search.addEventListener("input", render);
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    dialog.close();
  });
  function renderOverrides() {
    for (const {key, total, override, imported} of saves) {
      const value = layoutPreferences.statOverride(key);
      total.textContent = value || imported;
      override.hidden = !value;
      override.querySelector("dd").textContent = value || "";
      override.previousElementSibling.querySelector("dt").textContent = value ? "Imported total" : "Total";
    }
    for (const value of document.querySelectorAll("[data-glance-save]")) {
      value.dataset.imported ??= value.textContent;
      value.textContent = layoutPreferences.statOverride(value.dataset.glanceSave) || value.dataset.imported;
    }
  }
  document.addEventListener("preview-stat-overrides", renderOverrides);
  renderOverrides();
  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      selected = tab.dataset.rollTab;
      search.value = "";
      render();
    });
  }
  function open(group, name) {
    selected = group;
    search.value = "";
    render();
    if (!dialog.open) dialog.showModal();
    const section = sections.find(({node}) => node.dataset.rollSection === group);
    const entry = section?.entries.find(({entry}) => entry.dataset.rollName === name)?.entry;
    if (entry instanceof HTMLDetailsElement) {
      entry.open = true;
      entry.querySelector("summary").focus();
    }
    entry?.scrollIntoView({block: "nearest"});
  }
  // R117: on the Character page a roll shows its breakdown in a small popover beside it,
  // so a glance at a skill doesn't cover the page. "All roll bonuses" opens the full list.
  const popover = document.createElement("div");
  popover.className = "roll-popover";
  popover.setAttribute("role", "dialog");
  popover.hidden = true;
  document.body.append(popover);
  let anchor = null;
  function closePopover(restore = false) {
    if (popover.hidden) return;
    popover.hidden = true;
    if (restore) anchor?.focus({preventScroll: true});
    anchor = null;
  }
  function showPopover(control, group, name) {
    const section = sections.find(({node}) => node.dataset.rollSection === group);
    const entry = section?.entries.find(({entry}) => entry.dataset.rollName === name)?.entry;
    if (!(entry instanceof HTMLDetailsElement)) return false;
    if (anchor === control && !popover.hidden) { closePopover(); return true; }
    const summary = entry.querySelector("summary");
    const title = document.createElement("p");
    title.className = "roll-popover-title";
    const label = document.createElement("span");
    label.textContent = (summary.querySelector("span")?.firstChild?.textContent || name).trim()
      + (group === "saves" ? " saving throw" : group === "checks" ? " check" : "");
    const total = document.createElement("strong");
    total.textContent = summary.querySelector("strong")?.textContent || "";
    title.append(label, total);
    const more = document.createElement("button");
    more.type = "button";
    more.className = "quiet-button";
    more.textContent = "All roll bonuses";
    more.onclick = () => { closePopover(); open(group, name); };
    const body = [...entry.children].filter((child) => child !== summary && !child.hidden).map((child) => child.cloneNode(true));
    for (const node of body) for (const id of node.querySelectorAll("[id]")) id.removeAttribute("id");
    popover.replaceChildren(title, ...body, more);
    popover.setAttribute("aria-label", label.textContent);
    popover.hidden = false;
    anchor = control;
    const box = control.getBoundingClientRect();
    const width = popover.offsetWidth, height = popover.offsetHeight;
    const below = box.bottom + 6 + height <= innerHeight;
    popover.style.left = Math.max(8, Math.min(innerWidth - width - 8, box.left)) + "px";
    popover.style.top = Math.max(8, below ? box.bottom + 6 : box.top - height - 6) + "px";
    return true;
  }
  document.addEventListener("click", (event) => {
    if (popover.contains(event.target)) return;
    const control = event.target.closest("[data-open-roll]");
    const key = control?.dataset.openRoll;
    if (key && control.closest("#character-dialog") && showPopover(control, ...key.split("|"))) return;
    closePopover();
    if (key) open(...key.split("|"));
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !popover.hidden) { event.preventDefault(); closePopover(true); }
  });
  document.addEventListener("scroll", (event) => { if (!popover.contains(event.target)) closePopover(); }, true);
  addEventListener("resize", () => closePopover());
  return {open};
})();
