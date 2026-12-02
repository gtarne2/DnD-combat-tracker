// R108: the rules database search, shared by the player sheet and the DM dashboard.
// Data comes in packs of the shape tools/build-rules-db.cjs writes ("roundtable-rules/1"): the
// bundled SRD pack, and later packs built from other sources. Each entry names its source, and
// the curated layer (Roundtable's own notes) is merged by kind and name, so a curated record
// applies to every source that has an entry of that name.
const rulesSearch = (() => {
  const KIND_LABELS = {spell: "Spell", condition: "Condition", rule: "Rule", item: "Equipment", "magic-item": "Magic item",
    class: "Class", feature: "Class feature", origin: "Origin", monster: "Monster"};
  // Filter chips: "gear" covers mundane and magic items, "class" classes and their features.
  const FILTERS = [["all", "All"], ["spell", "Spells"], ["condition", "Conditions"], ["rule", "Rules"], ["gear", "Items"],
    ["class", "Classes"], ["origin", "Origins"], ["monster", "Monsters"]];
  const FILTER_KINDS = {gear: ["item", "magic-item"], class: ["class", "feature"]};
  const PREFS_KEY = "roundtable-rules-v1";
  const ALLOWED = new Set(["P", "B", "STRONG", "I", "EM", "UL", "OL", "LI", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "PRE", "BR", "H4"]);
  const sources = new Map();
  const curated = {};
  let entries = [];
  let loader = null, loading = null;

  const norm = s => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[’']/g, "").replace(/[^a-z0-9+]+/g, " ").trim();
  const slug = s => norm(s).replace(/ /g, "-");
  const nameKey = s => slug(String(s).replace(/\s*[([][^)\]]*[)\]]\s*$/, ""));
  const plain = html => String(html || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();

  function prefs() {
    try { return {kind: "all", edition: "both", ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}")}; }
    catch { return {kind: "all", edition: "both"}; }
  }
  function savePrefs(next) {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({...prefs(), ...next})); } catch {}
  }

  function applyCurated(entry) {
    const base = entry.base || entry;
    const records = [curated[`${base.kind}:${nameKey(base.name)}`], curated[`${base.src}/${base.kind}:${nameKey(base.name)}`]].filter(Boolean);
    if (!records.length) return entry;
    const merged = {...base, base};
    for (const record of records) {
      for (const field of ["summary", "show", "use", "colour"]) if (record[field] !== undefined) merged[field] = record[field];
      if ("mech" in record) merged.mech = record.mech || undefined;
      if (record.aliases) merged.aliases = [...(merged.aliases || []), ...record.aliases];
    }
    return merged;
  }
  function index(entry) {
    entry._name = norm(entry.name);
    entry._alias = (entry.aliases || []).map(norm);
    entry._meta = norm([entry.sub, KIND_LABELS[entry.kind], ...(entry.tags || []), ...(entry.facts || []).map(f => f[1])].join(" "));
    entry._text = null;
    entry.edition = entry.edition || sources.get(entry.src)?.edition || "";
    return entry;
  }
  const text = entry => entry._text ?? (entry._text = norm((entry.summary || "") + " " + plain(entry.html)));

  // Adds a pack, or entries a page makes up itself (the DM's monster library), and re-applies
  // the curated layer so records from a later pack reach earlier entries too.
  function addPack(pack) {
    if (!pack || pack.format !== "roundtable-rules/1") throw new Error("Not a rules pack.");
    for (const source of pack.sources || []) sources.set(source.id, source);
    Object.assign(curated, pack.curated || {});
    entries = entries.filter(e => e.pack !== pack.id).concat((pack.entries || []).map(e => ({...e, pack: pack.id})));
    entries = entries.map(e => index(applyCurated(e)));
  }
  function setEntries(packId, list) {
    entries = entries.filter(e => e.pack !== packId).concat(list.map(e => index(applyCurated({...e, pack: packId}))));
  }
  function setLoader(fn) { loader = fn; loading = null; }
  function ready() {
    if (!loading) loading = Promise.resolve().then(() => loader ? loader() : null).then(pack => {
      if (pack) addPack(pack);
      return api;
    }).catch(error => { loading = null; throw error; });
    return loading;
  }
  const loaded = () => entries.length > 0;

  function inFilter(entry, kind) {
    if (!kind || kind === "all") return true;
    return (FILTER_KINDS[kind] || [kind]).includes(entry.kind);
  }
  // Scores: exact name, alias, name prefix, every word starting a name word, words in the name,
  // words in the heading/tags/facts, words in the text. Ties go to the preferred edition, then
  // shorter names, so "Fire" lists Fire Bolt before Fire Shield.
  function search(query, {kind = "all", edition = "both", limit = 60} = {}) {
    const q = norm(query);
    const terms = q.split(" ").filter(Boolean);
    const out = [];
    for (const entry of entries) {
      if (!inFilter(entry, kind)) continue;
      if (edition !== "both" && entry.edition && entry.edition !== edition) continue;
      let score;
      if (!terms.length) score = 1;
      else if (entry._name === q) score = 100;
      else if (entry._alias.includes(q)) score = 95;
      else if (entry._name.startsWith(q)) score = 80;
      else {
        const words = entry._name.split(" ");
        if (terms.every(t => words.some(w => w.startsWith(t)))) score = 60;
        else if (terms.every(t => entry._name.includes(t) || entry._alias.some(a => a.includes(t)))) score = 50;
        else if (terms.every(t => entry._name.includes(t) || entry._meta.includes(t))) score = 30;
        else if (terms.every(t => entry._name.includes(t) || entry._meta.includes(t) || text(entry).includes(t))) score = 10;
        else continue;
      }
      if (entry.kind === "condition") score += 2;
      out.push({entry, score});
    }
    const preferred = prefs().preferred;
    out.sort((a, b) => b.score - a.score
      || (a.entry.edition === preferred ? 0 : 1) - (b.entry.edition === preferred ? 0 : 1)
      || a.entry.name.length - b.entry.name.length || a.entry.name.localeCompare(b.entry.name)
      || String(b.entry.edition).localeCompare(String(a.entry.edition)));
    return out.slice(0, limit).map(r => r.entry);
  }
  const get = id => entries.find(e => e.id === id);
  const find = (kind, name, edition) => {
    const k = nameKey(name);
    const all = entries.filter(e => e.kind === kind && nameKey(e.name) === k);
    return all.find(e => e.edition === edition) || all[0];
  };
  // Damaging save spells for the DM's "Damage several" form: base dice, dice per slot level
  // above the spell's own, damage type, save and what a success does.
  function saveSpells(edition) {
    const table = new Map();
    for (const entry of entries) {
      if (entry.kind !== "spell" || !entry.mech || entry.mech.attack || !entry.mech.dice || !entry.spell) continue;
      const k = entry.name.toLowerCase();
      if (table.has(k) && entry.edition !== edition) continue;
      table.set(k, {name: entry.name, level: entry.spell.level, ...entry.mech});
    }
    return table;
  }

  // ------------------------------------------------------------------ rendering
  function node(tag, textContent, className) {
    const element = document.createElement(tag);
    if (textContent != null) element.textContent = textContent;
    if (className) element.className = className;
    return element;
  }
  // Rebuilds bundled HTML from a small tag set with no attributes, so a pack can't add scripts,
  // links or styles.
  function safeHtml(html) {
    const parsed = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
    const copy = (from, to) => {
      for (const child of from.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) to.append(child.textContent);
        else if (child.nodeType === Node.ELEMENT_NODE) {
          if (ALLOWED.has(child.tagName)) copy(child, to.appendChild(document.createElement(child.tagName.toLowerCase())));
          else copy(child, to);
        }
      }
      return to;
    };
    return copy(parsed.body, document.createDocumentFragment());
  }
  const sourceLabel = entry => sources.get(entry.src)?.name || entry.srcName || entry.src;
  function chips(entry) {
    const row = node("p", null, "rules-chips");
    const chip = (label, className, title) => {
      const c = node("span", label, "rules-chip" + (className ? " " + className : ""));
      if (title) c.title = title;
      row.append(c);
      return c;
    };
    chip(KIND_LABELS[entry.kind] || entry.kind, "rules-chip-kind");
    if (entry.use) chip(entry.use, "rules-chip-use", "What it takes to use");
    if (entry.spell?.concentration) chip("Concentration");
    if (entry.spell?.ritual) chip("Ritual");
    if (entry.area) {
      const a = entry.area;
      const area = chip(`${a.size}-ft ${a.shape}${a.width ? ` (${a.width} ft wide)` : ""}`, "rules-chip-area", "Template on the map");
      if (entry.colour) area.style.setProperty("--swatch", entry.colour);
    } else if (entry.colour) chip("Colour", "rules-chip-area").style.setProperty("--swatch", entry.colour);
    if (entry.mech?.save && entry.mech.dice && !entry.mech.attack) {
      chip(`${entry.mech.save.slice(0, 3).toUpperCase()} save · ${entry.mech.dice} ${entry.mech.type}${entry.mech.on_success === "half" ? " · half on success" : ""}`, "rules-chip-save");
    }
    chip(sourceLabel(entry) + (entry.edition ? ` (${entry.edition})` : ""), "rules-chip-source");
    return row;
  }
  function renderDetail(target, entry) {
    target.replaceChildren();
    if (!entry) return;
    target.classList.add("rules-detail");
    const head = node("header", null, "rules-detail-head");
    head.append(node("h3", entry.name), node("p", entry.sub || KIND_LABELS[entry.kind], "rules-sub"), chips(entry));
    target.append(head);
    if (entry.summary) target.append(node("p", entry.summary, "rules-summary"));
    if (entry.facts?.length) {
      const facts = node("dl", null, "rules-facts");
      for (const [label, value] of entry.facts) {
        const row = node("div");
        row.append(node("dt", label), node("dd", value));
        facts.append(row);
      }
      target.append(facts);
    }
    if (entry.render) entry.render(target);
    else if (entry.html) {
      const body = node("div", null, "rules-text");
      body.append(safeHtml(entry.html));
      if (entry.show === "summary" && entry.summary) {
        const fold = node("details", null, "rules-fold");
        fold.append(node("summary", "Full text"), body);
        target.append(fold);
      } else target.append(body);
    }
    const source = sources.get(entry.src);
    const credit = node("p", null, "rules-credit");
    credit.textContent = entry.credit || (source
      ? `${source.name}${entry.page ? `, page ${entry.page}` : ""} · ${source.license === "CC-BY-4.0" ? "CC BY 4.0, by Wizards of the Coast LLC" : source.license || ""}`
      : sourceLabel(entry));
    if (source?.attribution) credit.title = source.attribution;
    target.append(credit);
  }
  function resultButton(entry, onOpen) {
    const button = node("button", null, "rules-result");
    button.type = "button";
    button.dataset.ruleId = entry.id;
    const name = node("span", entry.name, "rules-result-name");
    const sub = node("small", [entry.sub || KIND_LABELS[entry.kind], entry.edition].filter(Boolean).join(" · "));
    button.append(name, sub);
    if (entry.colour) { button.style.setProperty("--swatch", entry.colour); button.classList.add("has-swatch"); }
    button.addEventListener("click", () => onOpen(entry));
    return button;
  }
  // Kind chips and the edition choice, remembered in this browser.
  function filterBar({kinds = FILTERS.map(f => f[0]), extra = [], onChange}) {
    const bar = node("div", null, "rules-filters");
    const group = node("div", null, "rules-kinds");
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", "Show");
    const state = prefs();
    const listed = FILTERS.filter(([k]) => kinds.includes(k));
    const options = [...listed.slice(0, 1), ...extra, ...listed.slice(1)];
    if (!options.some(([k]) => k === state.kind)) state.kind = "all";
    for (const [value, label] of options) {
      const b = node("button", label, "rules-kind");
      b.type = "button";
      b.dataset.kind = value;
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(value === state.kind));
      b.onclick = () => {
        for (const other of group.children) other.setAttribute("aria-checked", String(other === b));
        savePrefs({kind: value});
        onChange();
      };
      group.append(b);
    }
    const edition = node("select", null, "rules-edition");
    edition.setAttribute("aria-label", "Rules edition");
    edition.append(new Option("2014 + 2024", "both"), new Option("2024 rules", "2024"), new Option("2014 rules", "2014"));
    edition.value = state.edition;
    edition.onchange = () => { savePrefs({edition: edition.value, preferred: edition.value === "both" ? prefs().preferred : edition.value}); onChange(); };
    bar.append(group, edition);
    return {element: bar, value: () => ({kind: group.querySelector("[aria-checked=true]")?.dataset.kind || "all", edition: edition.value})};
  }

  const api = {setLoader, ready, loaded, addPack, setEntries, search, get, find, saveSpells, renderDetail, resultButton,
    filterBar, safeHtml, KIND_LABELS, sources: () => [...sources.values()], count: () => entries.length, nameKey};
  return api;
})();
