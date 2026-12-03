#!/usr/bin/env node
// R108: builds the searchable rules database from the free System Reference Documents only.
//
//   node tools/build-rules-db.cjs           # rewrite content/rules/srd-rules.json and the notices
//   node tools/build-rules-db.cjs --check   # fail if either file is stale or an input hash changed
//
// Inputs are the pinned Borealis SRD packs vendored under content/rules/upstream (hashes in
// content/rules/inputs.json) and our own curated layer content/rules/curated.json. No book text
// and no 5etools data go in here. Every entry carries its source id, so packs built from other
// sources later (Grant's own books, imported locally and never committed) use the same shape.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = path.resolve(__dirname, "..");
const RULES = path.join(ROOT, "content", "rules");
const UP = path.join(RULES, "upstream");
const OUT = path.join(RULES, "srd-rules.json");
const NOTICES = path.join(RULES, "SRD-RULES-NOTICES.txt");
const inputs = JSON.parse(fs.readFileSync(path.join(RULES, "inputs.json"), "utf8"));
const check = process.argv.includes("--check");

// ---------------------------------------------------------------- inputs
function sha(file) { return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"); }
function listFiles(dir) {
  return fs.readdirSync(dir, {withFileTypes: true}).flatMap(d =>
    d.isDirectory() ? listFiles(path.join(dir, d.name)) : [path.join(dir, d.name)]);
}
const hashes = Object.fromEntries(listFiles(UP).sort().map(f => [path.relative(UP, f).split(path.sep).join("/"), sha(f)]));
if (check || !process.argv.includes("--rehash")) {
  const want = inputs.files || {};
  const problems = [...new Set([...Object.keys(want), ...Object.keys(hashes)])].filter(k => want[k] !== hashes[k]);
  if (problems.length) {
    console.error("Vendored inputs differ from content/rules/inputs.json:\n  " + problems.join("\n  ")
      + "\nIf the change is intended, run node tools/build-rules-db.cjs --rehash and review the diff.");
    process.exit(1);
  }
} else {
  inputs.files = hashes;
  fs.writeFileSync(path.join(RULES, "inputs.json"), JSON.stringify(inputs, null, 2) + "\n");
}
const curated = JSON.parse(fs.readFileSync(path.join(RULES, "curated.json"), "utf8"));

// ---------------------------------------------------------------- helpers
const ALLOWED = new Set(["p", "b", "strong", "i", "em", "ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td", "pre", "br", "h4"]);
// Keep a small, attribute-free tag set so the browser can render the text safely and alike.
function cleanHtml(html) {
  return String(html || "")
    .replace(/<(\/?)h[1-6]\b[^>]*>/gi, "<$1h4>")
    .replace(/<(\/?)([a-z0-9]+)\b[^>]*?(\/?)>/gi, (_, close, tag) => ALLOWED.has(tag.toLowerCase()) ? `<${close}${tag.toLowerCase()}>` : "")
    .replace(/\r/g, "").replace(/\n+/g, "").replace(/<p>\s*<\/p>/g, "").trim();
}
const plain = html => String(html || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const slug = s => String(s).toLowerCase().normalize("NFKD").replace(/[’']/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
// Names compare without a trailing price or tag: "Acid (25 GP)" is the same entry as "Acid", and
// "Grappled [Condition]" as "Grappled".
const key = s => slug(String(s).replace(/\s*[([][^)\]]*[)\]]\s*$/, ""));
const ordinal = n => n + (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");
const titleCase = s => String(s || "").replace(/\b[a-z]/g, c => c.toUpperCase());
function setters(e) { return Object.fromEntries((e.setters || []).map(s => [s.name, s.value])); }
function setterAttrs(e, name) { return (e.setters || []).find(s => s.name === name)?.attributes || {}; }
function readPack(dir) {
  return listFiles(path.join(UP, dir)).filter(f => f.endsWith(".json")).sort().flatMap(file => {
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    return (json.elements || []).map(e => ({...e, file: path.relative(path.join(UP, dir), file).split(path.sep).join("/")}));
  });
}

// Template shape, size and colour for spells come from our own mechanics overlay (R71-R74).
const overlay = JSON.parse(fs.readFileSync(path.join(ROOT, "content", "mechanics", "overlay.json"), "utf8"));
const overlaySpells = new Map(Object.values(overlay.spells || {}).map(s => [`${s.edition}:${key(s.name)}`, s]));

const SOURCES = [
  {id: "srd-5.1", name: "SRD 5.1", edition: "2014", license: "CC-BY-4.0",
    url: "https://dnd.wizards.com/resources/systems-reference-document",
    attribution: "This work includes material taken from the System Reference Document 5.1 (“SRD 5.1”) by Wizards of the Coast LLC and available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License available at https://creativecommons.org/licenses/by/4.0/legalcode."},
  {id: "srd-5.2.1", name: "SRD 5.2.1", edition: "2024", license: "CC-BY-4.0",
    url: "https://www.dndbeyond.com/srd",
    attribution: "This work includes material from the System Reference Document 5.2.1 (“SRD 5.2.1”) by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode."}
];

// ---------------------------------------------------------------- mechanics read from spell text
const ABILITIES = ["strength", "dexterity", "constitution", "intelligence", "wisdom", "charisma"];
const DAMAGE = ["acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic", "piercing", "poison", "psychic", "radiant", "slashing", "thunder"];
// A save spell that deals damage: the first saving throw and the first damage roll in the text,
// what a success does, and extra dice per slot level. Curated entries correct the few the text
// misleads (`mech` in curated.json replaces this).
function saveMechanics(text, level) {
  const save = new RegExp(`\\b(${ABILITIES.join("|")}) saving throw`, "i").exec(text);
  const damage = new RegExp(`\\b(\\d+d\\d+)(?:\\s*\\+\\s*(\\d+))?(?:\\s*\\+\\s*[\\w ]+?)?\\s+(${DAMAGE.join("|")}) damage`, "i").exec(text);
  if (!save || !damage) return null;
  const mech = {save: save[1].toLowerCase(), dice: damage[1] + (damage[2] ? "+" + damage[2] : ""), type: damage[3].toLowerCase(),
    on_success: /half as much damage|half damage on a success|success:\s*half/i.test(text) ? "half" : "none"};
  // R112: "2d8 bludgeoning damage and 4d6 cold damage" (Ice Storm) is two parts with their own types.
  const tail = text.slice(damage.index + damage[0].length);
  const second = new RegExp(`^\\s+(?:and|plus)\\s+(\\d+d\\d+)\\s+(${DAMAGE.join("|")}) damage`, "i").exec(tail);
  if (second && second[2].toLowerCase() !== mech.type) mech.extra = {dice: second[1], type: second[2].toLowerCase()};
  if (/\b(ranged|melee) spell attack\b|make a spell attack|\bspell attack roll\b/i.test(text)) mech.attack = true;
  const up = /increases by (\d+)d(\d+) for each (?:spell )?slot level above/i.exec(text);
  const sides = Number(damage[1].split("d")[1]);
  if (level > 0) mech.per_slot = up && Number(up[2]) === sides ? Number(up[1]) : 0;
  return mech;
}
// What the player spends to use it, from the casting time or the feature text.
const sentence = s => s && s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
function activationFromTime(time) {
  const t = String(time || "").toLowerCase();
  if (/^1? ?bonus action/.test(t)) return "Bonus action";
  if (/^1? ?reaction/.test(t)) return "Reaction";
  if (/^1? ?action/.test(t)) return "Action";
  return sentence(t.split(",")[0]);
}
function activationFromText(text) {
  const m = /\b(?:as|use|take|using|expend)\s+(?:a|an|your)\s+(bonus action|reaction|magic action|action)\b/i.exec(text)
    || /\b(bonus action|reaction)\b/i.exec(text);
  return m ? sentence(m[1]) : undefined;
}

// ---------------------------------------------------------------- typed elements
const entries = [];
const ids = new Set();
function push(source, kind, name, fields) {
  let id = `${source}:${kind}:${slug(name)}`;
  for (let n = 2; ids.has(id); n++) id = `${source}:${kind}:${slug(name)}-${n}`;
  ids.add(id);
  if (fields.facts) fields.facts = fields.facts.filter(([, v]) => v != null && v !== "" && v !== false).map(([l, v]) => [l, String(v)]);
  const entry = {id, src: source, kind, name, ...fields};
  for (const k of Object.keys(entry)) if (entry[k] === undefined || (Array.isArray(entry[k]) && !entry[k].length)) delete entry[k];
  entries.push(entry);
  return entry;
}

function spell(source, e) {
  const s = setters(e), level = Number(s.level || e.data?.level || 0), school = s.school || e.data?.school;
  const classes = e.data?.classes || (e.supports || []).filter(c => /^[A-Z][a-z]+$/.test(c));
  const comps = [s.hasVerbalComponent === "true" && "V", s.hasSomaticComponent === "true" && "S",
    s.hasMaterialComponent === "true" && ("M" + (s.materialComponent ? ` (${s.materialComponent})` : ""))].filter(Boolean).join(", ");
  const ritual = s.isRitual === "true", conc = s.isConcentration === "true";
  const sub = (level ? (source === "srd-5.1" ? `${ordinal(level)}-level ${school.toLowerCase()}` : `Level ${level} ${school}`) : `${school} cantrip`)
    + (ritual ? " (ritual)" : "");
  const html = cleanHtml(e.description);
  const mech = saveMechanics(plain(html), level);
  const look = overlaySpells.get(`${source === "srd-5.1" ? "2014" : "2024"}:${key(e.name)}`);
  const area = look?.area ? {...look.area} : undefined;
  const colour = look?.colour || (look?.damage_types?.[0] && overlay.damage_colours?.[look.damage_types[0]]) || undefined;
  return push(source, "spell", e.name, {sub, html, area, colour,
    tags: [...classes.map(c => c.toLowerCase()), school.toLowerCase(), ...(conc ? ["concentration"] : []), ...(ritual ? ["ritual"] : [])],
    facts: [["Casting time", s.time], ["Range", s.range], ["Components", comps], ["Duration", s.duration], ["Classes", classes.join(", ")]],
    spell: {level, school, concentration: conc, ritual, classes},
    use: activationFromTime(s.time), mech: mech || undefined});
}

function weaponFacts(e) {
  const s = setters(e), d = e.data || {};
  const dmg = d.damage ? `${d.damage.dice} ${d.damage.type}` : s.damage ? `${s.damage} ${setterAttrs(e, "damage").type || ""}`.trim() : "";
  const props = d.properties || (e.supports || []).filter(x => /WEAPON_PROPERTY_/.test(x)).map(x => titleCase(x.replace(/.*WEAPON_PROPERTY_/, "").replace(/_/g, " ").toLowerCase()));
  return [["Category", d.weapon_category || weaponCategory(e).replace(/ weapon$/, "")], ["Damage", dmg], ["Versatile", d.versatile_damage || s.versatile],
    ["Properties", props.join(", ")], ["Range", d.range || s.range], ["Mastery", titleCase(d.mastery || s.mastery)],
    ["Cost", cost(e)], ["Weight", s.weight]];
}
function weaponCategory(e) {
  const c = (e.supports || []).find(x => /WEAPON_CATEGORY_/.test(x));
  return c ? titleCase(c.replace(/.*WEAPON_CATEGORY_/, "").replace(/_/g, " ").toLowerCase()) + " weapon" : "Weapon";
}
function cost(e) {
  const s = setters(e);
  if (e.data?.cost_text) return e.data.cost_text;
  if (!s.cost) return undefined;
  return `${s.cost} ${setterAttrs(e, "cost").currency || "gp"}`;
}

function typed(source, edition, elements) {
  const classOf = new Map(), levelOf = new Map(), subclassOf = new Map();
  for (const e of elements) {
    if (e.type === "Class" || e.type === "Archetype") {
      for (const r of e.rules || []) if (r.kind === "grant" && r.id && r.level) {
        if (!levelOf.has(r.id)) levelOf.set(r.id, r.level);
        if (e.type === "Class") classOf.set(r.id, e.name); else subclassOf.set(r.id, e.name);
      }
    }
  }
  const fileClass = file => titleCase((/classes\/([a-z]+)/.exec(file) || [])[1] || "");
  for (const e of elements) {
    const html = cleanHtml(e.description), s = setters(e), d = e.data || {};
    switch (e.type) {
      case "Spell": spell(source, e); break;
      case "Condition":
        push(source, "condition", e.name, {sub: "Condition", html, tags: ["condition"]}); break;
      case "Weapon":
        push(source, "item", e.name, {sub: d.weapon_category ? `${d.weapon_category} weapon` : weaponCategory(e), html, tags: ["weapon"], facts: weaponFacts(e)}); break;
      case "Armor": {
        const ac = s.armorClass || (d.base_ac != null ? String(d.base_ac) : undefined);
        push(source, "item", e.name, {sub: d.armor_category ? `${titleCase(d.armor_category)} armor` : "Armor", html, tags: ["armor"],
          facts: [["Armor Class", ac], ["Strength", d.strength_requirement || s.strength ? `Str ${d.strength_requirement || s.strength}` : undefined],
            ["Stealth", (d.stealth_disadvantage ?? /^(true|disadvantage)$/i.test(s.stealth || "")) ? "Disadvantage" : undefined], ["Cost", cost(e)], ["Weight", s.weight]]});
        break;
      }
      case "Item":
        push(source, "item", e.name, {sub: s.category || "Adventuring gear", html, tags: ["gear"], facts: [["Cost", cost(e)], ["Weight", s.weight]]}); break;
      case "Magic Item": {
        const rarity = d.rarity_text || s.rarity;
        const attune = d.requires_attunement ?? (s.attunement ? true : false);
        const sub = d.raw_type_line || [titleCase(s.type || s.category), rarity && rarity.toLowerCase(), attune && (s.attunement && s.attunement !== "true" ? `(requires attunement ${s.attunement})` : "(requires attunement)")].filter(Boolean).join(", ").replace(/, \(/, " (");
        push(source, "magic-item", e.name, {sub, html, tags: ["magic item", (rarity || "").toLowerCase()].filter(Boolean), use: activationFromText(plain(html))});
        break;
      }
      case "Class":
        push(source, "class", e.name, {sub: "Class", html, tags: ["class"], facts: [["Hit die", d.hit_die || s.hd], ["Saving throws", (d.saving_throws || []).map(titleCase).join(", ")]]}); break;
      case "Archetype":
        push(source, "class", e.name, {sub: `${d.class_name || fileClass(e.file)} subclass`, html, tags: ["subclass", (d.class_name || fileClass(e.file)).toLowerCase()]}); break;
      case "Class Feature": case "Archetype Feature": {
        const cls = d.class || classOf.get(e.id) || fileClass(e.file);
        const sc = d.subclass || subclassOf.get(e.id);
        const level = d.level || levelOf.get(e.id);
        const sub = [sc ? `${cls} (${sc})` : cls, "feature", level ? `· level ${level}` : ""].filter(Boolean).join(" ");
        push(source, "feature", e.name, {sub, html, tags: [String(cls).toLowerCase(), ...(sc ? [sc.toLowerCase()] : [])], use: activationFromText(plain(html))});
        break;
      }
      case "Option": {
        const cls = d.class_name || fileClass(e.file);
        const group = d.group || (/Invocation|Agonizing|Armor of Shadows/.test(e.name) ? "" : "");
        const prereq = d.min_warlock_level ? `Warlock level ${d.min_warlock_level}+` : undefined;
        push(source, "feature", e.name, {sub: `${cls} option${group ? ` · ${group}` : ""}`, html, tags: [cls.toLowerCase(), "option"],
          facts: [["Prerequisite", prereq]], use: activationFromText(plain(html))});
        break;
      }
      case "Race": case "Species":
        push(source, "origin", e.name, {sub: e.type === "Race" ? "Race" : "Species", html, tags: ["species", "race"],
          facts: [["Size", d.size], ["Speed", d.speed != null ? `${d.speed} feet` : undefined], ["Creature type", d.creature_type]]}); break;
      case "Sub Race":
        push(source, "origin", e.name, {sub: "Subrace", html, tags: ["species", "race"]}); break;
      case "Racial Trait": case "Species Trait Option":
        push(source, "origin", e.name, {sub: e.type === "Racial Trait" ? "Species trait" : "Species option", html, tags: ["species", "trait"], use: activationFromText(plain(html))}); break;
      case "Background": case "Background Feature":
        push(source, "origin", e.name, {sub: e.type, html, tags: ["background"]}); break;
      case "Feat":
        push(source, "origin", e.name, {sub: d.category ? `${d.category} feat` : "Feat", html, tags: ["feat"], facts: [["Prerequisite", d.prerequisite]], use: activationFromText(plain(html))}); break;
      case "Language":
        push(source, "origin", e.name, {sub: `${s.standard ? "Standard" : "Rare"} language`, html: html || undefined, tags: ["language"]}); break;
      case "Weapon Property": case "Mastery Property":
        push(source, "rule", e.name, {sub: e.type === "Weapon Property" ? "Weapon property" : "Weapon mastery property", html, tags: ["weapon"]}); break;
      default: break; // Sources, packages, profile tables and glossary duplicates are left out.
    }
  }
}

// ---------------------------------------------------------------- rules chapters (one section per heading)
function rulesText(source, dir) {
  const docs = JSON.parse(fs.readFileSync(path.join(UP, dir, "docs.json"), "utf8"));
  const taken = new Set(entries.filter(e => e.src === source && e.kind !== "rule").map(e => key(e.name)));
  const typedRules = new Set(entries.filter(e => e.src === source && e.kind === "rule").map(e => key(e.name)));
  for (const section of docs.sections) {
    const html = cleanHtml(section.html);
    if (!plain(html)) continue;
    // The 2024 glossary tags entries: "Dash [Action]" becomes Dash, filed under Rules Glossary (Action).
    const [, bare, tag] = /^(.*?)\s*\[([^\]]+)\]$/.exec(section.path[section.path.length - 1]) || [, section.path[section.path.length - 1]];
    const name = bare;
    // A typed element of the same name (conditions, gear rows, weapon properties) has the facts.
    if (taken.has(key(name)) || typedRules.has(key(name))) continue;
    if (/^Appendix PH-A: Conditions$/.test(section.path[0])) continue;
    push(source, "rule", name, {sub: (section.path.slice(0, -1).join(" › ") || "Rules") + (tag ? ` (${tag})` : ""), html, page: section.page,
      tags: [section.path[0].toLowerCase(), ...(tag ? [tag.toLowerCase()] : [])]});
  }
}

typed("srd-5.1", "2014", readPack("srd-5.1"));
rulesText("srd-5.1", "srd-5.1-rules-text");
typed("srd-5.2.1", "2024", readPack("srd-5.2.1"));
rulesText("srd-5.2.1", "srd-5.2.1-rules-text");

// ---------------------------------------------------------------- curated layer checks
// Curated records are kept separate and merged in the browser, so the same record also applies
// to entries from packs added later. Here we only check that every record names something.
const byKey = new Map();
for (const e of entries) for (const k of [`${e.kind}:${key(e.name)}`, `${e.src}/${e.kind}:${key(e.name)}`]) byKey.set(k, (byKey.get(k) || 0) + 1);
const unknown = Object.keys(curated.entries || {}).filter(k => !byKey.has(k));
if (unknown.length) { console.error("curated.json names entries that do not exist:\n  " + unknown.join("\n  ")); process.exit(1); }

const db = {
  format: "roundtable-rules/1",
  id: "srd-rules",
  name: "SRD rules",
  generated_by: "tools/build-rules-db.cjs",
  upstream: {project: "Borealis", url: "https://github.com/TeamBorealis/borealis", revision: inputs.borealis_revision},
  sources: SOURCES,
  curated: curated.entries || {},
  entries
};
// `<\/` keeps the JSON safe inside the sheet's <script type="application/json"> block.
const json = JSON.stringify(db).replace(/<\//g, "<\\/") + "\n";

const notices = `Roundtable: 5e Tracker — rules database (SRD 5.1 and SRD 5.2.1)

The rules search bundles text from the two free System Reference Documents only. No other book text is included.

${SOURCES[0].attribution}

${SOURCES[1].attribution}

Structured data adapted from Borealis (code MIT OR Apache-2.0), revision ${inputs.borealis_revision}:
https://github.com/TeamBorealis/borealis/tree/${inputs.borealis_revision}/content

Modifications: Borealis extracted the SRD text from the official PDFs, structured it into content elements (spells, conditions, equipment, magic items, classes and features, species, backgrounds, feats) and split the remaining rules chapters into one section per heading; in places it condensed text for character-sheet summaries. Roundtable reduced the HTML to a small tag set, joined each entry with its source, added short headings (level, school, item type), derived class and level for features, read save, damage and activation hints from the text for automation, and dropped sections that duplicate a typed entry. Hand-written notes in the curated layer (content/rules/curated.json) are Roundtable's own.

The CC BY 4.0 Section 5 disclaimer of warranties and limitation of liability applies. Roundtable is an unofficial fan tool, not affiliated with or endorsed by Wizards of the Coast.

Official English Creative Commons PDFs
SRD 5.1:   https://media.dndbeyond.com/compendium-images/srd/5.1/SRD_CC_v5.1.pdf
           SHA-256 ${inputs.official_pdfs["5.1"]}
SRD 5.2.1: https://media.dndbeyond.com/compendium-images/srd/5.2/SRD_CC_v5.2.1.pdf
           SHA-256 ${inputs.official_pdfs["5.2.1"]}
`;

const counts = {};
for (const e of entries) counts[`${e.src} ${e.kind}`] = (counts[`${e.src} ${e.kind}`] || 0) + 1;
if (check) {
  const stale = [[OUT, json], [NOTICES, notices]].filter(([f, text]) => !fs.existsSync(f) || fs.readFileSync(f, "utf8") !== text);
  if (stale.length) { console.error("Stale: " + stale.map(([f]) => path.relative(ROOT, f)).join(", ") + ". Run node tools/build-rules-db.cjs"); process.exit(1); }
  console.log("Rules database is current (" + entries.length + " entries).");
} else {
  fs.writeFileSync(OUT, json);
  fs.writeFileSync(NOTICES, notices);
  console.log(`Wrote ${path.relative(ROOT, OUT)}: ${entries.length} entries, ${(json.length / 1024).toFixed(0)} KB`);
  console.table(counts);
}
