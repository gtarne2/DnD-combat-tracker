// Drafts reviewed Multiattack strike lists (R120) for an SRD monster pack from each printed
// Multiattack. Only fixed sequences are drafted: a count and a named action for every part, the
// parts adding up to the stated total. Choices ("or"), swaps ("replace", "in place of"), dice
// counts and conditions are skipped, because a listed Multiattack opens fixed strike rows.
// Usage: node tools/draft-multiattack.cjs <srd51|srd521> [--write]
const fs = require("node:fs");
const path = require("node:path");

const [folder] = process.argv.slice(2);
const packs = {srd51:"srd-5.1-monsters.json", srd521:"srd-5.2.1-monsters.json"};
if (!packs[folder]) throw new Error("Usage: node tools/draft-multiattack.cjs <srd51|srd521> [--write]");
const root = path.join(__dirname, "..");
const pack = JSON.parse(fs.readFileSync(path.join(root, "content", "monster-packs", packs[folder]), "utf8"));
const outputPath = path.join(root, "content", folder, "multiattack.json");
const numbers = {one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10};
const word = "(one|two|three|four|five|six|seven|eight|nine|ten)";
// Read by hand against the printed text: the wording is fixed but too varied for the patterns.
const reviewed = {
  ID_SRD51_MONSTER_BEHIR: ["Bite", "Constrict"],
  ID_SRD51_MONSTER_PURPLE_WORM: ["Bite", "Tail Stinger"],
  ID_SRD51_MONSTER_ROPER: ["Tendril", "Tendril", "Tendril", "Tendril", "Reel", "Bite"],
  ID_SRD51_MONSTER_TYRANNOSAURUS_REX: ["Bite", "Tail"],
  ID_SRD51_MONSTER_SHAMBLING_MOUND: ["Slam", "Slam"],
  ID_SRD521_MONSTER_ROPER: ["Tentacle", "Tentacle", "Reel", "Bite", "Bite"],
  ID_SRD521_MONSTER_RUST_MONSTER: ["Bite", "Antennae", "Antennae"],
};
const melee = (action) => /^(Melee (Weapon )?Attack|Melee Attack Roll)/i.test(action.text);

function draft(monster, rule) {
  const actions = monster.stats.actions.filter(other => other !== rule && !/^Multiattack/.test(other.name));
  if (reviewed[monster.id]) {
    const missing = reviewed[monster.id].filter(name => !actions.some(action => action.name === name));
    if (missing.length) throw new Error(monster.name + ": no action named " + missing.join(", "));
    return {strikes:reviewed[monster.id]};
  }
  let text = rule.text.replace(/\s+/g, " ").trim();
  // An optional lead-in ("The dragon can use its Frightful Presence. It then makes …") is not a strike.
  text = text.replace(/^.*?can use its [^.]+\. It then /i, "It ");
  if (/\b(or|replace|replaces|in place of|instead|if|while|when|unless|only|1d\d|d\d)\b/i.test(text)) return {skip:"choice or condition"};
  const sentences = text.split(/(?<=\.)\s+/);
  if (sentences.length !== 1) return {skip:"more than one sentence"};
  const match = new RegExp("^\\S+(?: [^ ]+)*? (?:makes|uses) (.+)\\.$", "i").exec(text);
  if (!match) return {skip:"no 'makes'"};
  const named = (phrase) => {
    const clean = phrase.toLowerCase().replace(/^(its|their|his|her) /, "").replace(/ attacks?$/, "").replace(/^with (its |their )?/, "").trim();
    const found = actions.filter(action => {
      const base = action.name.toLowerCase().replace(/\s*\(.*\)$/, "");
      return [base, base + "s", base + "es", base.replace(/s$/, ""), base.replace(/es$/, "")].includes(clean);
    });
    return found.length === 1 ? found[0] : null;
  };
  let body = match[1];
  let total = null;
  // "two melee attacks" when the monster has exactly one melee attack; "two attacks with its chains".
  const generic = new RegExp("^" + word + " melee attacks$", "i").exec(body);
  if (generic) {
    const choices = actions.filter(melee);
    if (choices.length !== 1) return {skip:"several melee attacks"};
    return {strikes:Array(numbers[generic[1].toLowerCase()]).fill(choices[0].name)};
  }
  const withIts = new RegExp("^" + word + " attacks with (?:its |their )?(.+)$", "i").exec(body);
  if (withIts) body = withIts[1] + " " + withIts[2];
  // "three attacks: one with its bite and two with its claws"
  const listed = new RegExp("^" + word + " (?:melee |ranged |weapon )*attacks?: (.+)$", "i").exec(body);
  if (listed) { total = numbers[listed[1].toLowerCase()]; body = listed[2]; }
  const parts = body.split(/, and |, | and /);
  const strikes = [];
  for (const part of parts) {
    const piece = new RegExp("^" + word + " (?:(?:with|using) )?(.+)$", "i").exec(part.trim());
    let count = 1, phrase = part.trim();
    if (piece) { count = numbers[piece[1].toLowerCase()]; phrase = piece[2]; }
    else if (/attacks?$/i.test(phrase) && !/^uses? /i.test(phrase)) return {skip:"no count: " + part};
    phrase = phrase.replace(/^uses? (its )?/i, "");
    const action = named(phrase);
    if (!action) return {skip:"unknown part: " + part};
    for (let i = 0; i < count; i += 1) strikes.push(action.name);
  }
  if (total != null && total !== strikes.filter(name => !/^uses?/i.test(name)).length && total !== strikes.length) return {skip:"count mismatch"};
  if (strikes.length < 2 || strikes.length > 32) return {skip:"fewer than two strikes"};
  // A limited, recharging or form-only part can't always be made, and a listed row can't be dropped.
  if (strikes.some(name => /\(/.test(name))) return {skip:"limited or form-only part"};
  return {strikes};
}

const drafted = {}, skipped = [];
for (const monster of pack.monsters) {
  const rules = monster.stats.actions.filter(rule => /^Multiattack/.test(rule.name));
  for (const rule of rules) {
    const result = draft(monster, rule);
    if (result.strikes) (drafted[monster.id] ||= {})[rule.name] = result.strikes;
    else skipped.push([monster.name, result.skip, rule.text]);
  }
}
for (const [id, map] of Object.entries(drafted)) {
  const monster = pack.monsters.find(m => m.id === id);
  console.log(monster.name + ": " + Object.entries(map).map(([k, v]) => k + " → " + v.join(", ")).join("; "));
}
console.log("\nSkipped " + skipped.length + ":");
for (const [name, why, text] of skipped) console.log("- " + name + " (" + why + "): " + text);
console.log("\nDrafted " + Object.keys(drafted).length + " monsters.");
if (process.argv.includes("--write")) {
  // One line per monster: its name for review, the printed page, and each Multiattack's strikes.
  const lines = Object.entries(drafted).sort(([a], [b]) => a.localeCompare(b)).map(([id, strikes]) => {
    const monster = pack.monsters.find(m => m.id === id);
    return "  " + JSON.stringify(id) + ": " + JSON.stringify({name:monster.name, page:monster.source_locator.page, strikes});
  });
  fs.writeFileSync(outputPath, "{\n" + lines.join(",\n") + "\n}\n");
}
