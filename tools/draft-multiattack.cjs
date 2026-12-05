// Drafts reviewed Multiattack strike lists (R120, R121) for an SRD monster pack from each printed
// Multiattack. A strike is one action name, or a list whose first name is listed and whose others
// the DM may pick instead ("Scimitar or Pistol in any combination", "can replace one attack with
// a use of Spellcasting"). `limits` caps how many strikes in all may swap in one of its actions. Dice counts,
// conditions, form-only parts and swaps that cost two strikes are skipped with their reason.
// Usage: node tools/draft-multiattack.cjs <srd51|srd521> [--write]
const fs = require("node:fs");
const path = require("node:path");

const [folder] = process.argv.slice(2);
const packs = {srd51:"srd-5.1-monsters.json", srd521:"srd-5.2.1-monsters.json"};
if (!packs[folder]) throw new Error("Usage: node tools/draft-multiattack.cjs <srd51|srd521> [--write]");
const root = path.join(__dirname, "..");
const pack = JSON.parse(fs.readFileSync(path.join(root, "content", "monster-packs", packs[folder]), "utf8"));
const outputPath = path.join(root, "content", folder, "multiattack.json");
const numbers = {one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, once:1, twice:2};
const word = "(one|two|three|four|five|six|seven|eight|nine|ten)";

// Read by hand against the printed text: the wording is fixed but too varied for the patterns.
const reviewed = {
  ID_SRD51_MONSTER_BEHIR: {strikes:["Bite", "Constrict"]},
  ID_SRD51_MONSTER_PURPLE_WORM: {strikes:["Bite", "Tail Stinger"]},
  ID_SRD51_MONSTER_ROPER: {strikes:["Tendril", "Tendril", "Tendril", "Tendril", "Reel", "Bite"]},
  ID_SRD51_MONSTER_TYRANNOSAURUS_REX: {strikes:["Bite", "Tail"]},
  ID_SRD51_MONSTER_SHAMBLING_MOUND: {strikes:["Slam", "Slam"]},
  ID_SRD51_MONSTER_KRAKEN: {strikes:[["Tentacle", "Fling"], ["Tentacle", "Fling"], ["Tentacle", "Fling"]]},
  ID_SRD51_MONSTER_DRAGON_TURTLE: {strikes:["Bite", ["Claw", "Tail"], ["Claw", "Tail"]], limits:{max:1, actions:["Tail"]}},
  ID_SRD51_MONSTER_TARRASQUE: {strikes:[["Bite", "Swallow"], "Claw", "Claw", "Horns", "Tail"]},
  ID_SRD51_MONSTER_LIZARDFOLK: {strikes:[["Bite", "Heavy Club", "Javelin", "Spiked Shield"], ["Heavy Club", "Bite", "Javelin", "Spiked Shield"]]},
  ID_SRD521_MONSTER_ROPER: {strikes:["Tentacle", "Tentacle", "Reel", "Bite", "Bite"]},
  ID_SRD521_MONSTER_RUST_MONSTER: {strikes:["Bite", "Antennae", "Antennae"]},
  ID_SRD51_MONSTER_MUMMY: {strikes:["Dreadful Glare", "Rotting Fist"]},
  ID_SRD51_MONSTER_MUMMY_LORD: {strikes:["Dreadful Glare", "Rotting Fist"]},
  ID_SRD521_MONSTER_KRAKEN: {strikes:["Tentacle", "Tentacle", ["Fling", "Lightning Strike", "Swallow"]]},
  ID_SRD521_MONSTER_MUMMY_LORD: {strikes:[["Rotting Fist", "Channel Negative Energy"], "Dreadful Glare"]},
  ID_SRD521_MONSTER_TARRASQUE: {strikes:["Bite", ["Claw", "Tail"], ["Claw", "Tail"], ["Claw", "Tail"]]},
};
const attackRoll = (action) => /^(Melee|Ranged|Melee or Ranged) (Weapon |Spell )?Attack( Roll)?\b/i.test(action.text);
const melee = (action) => /^Melee (Weapon |Spell )?Attack( Roll)?\b/i.test(action.text) || /^Melee or Ranged/i.test(action.text);

function draft(monster, rule) {
  const actions = monster.stats.actions.filter(other => other !== rule && !/^Multiattack/.test(other.name));
  const plain = (name) => name.replace(/\s*\(.*\)$/, "");
  const named = (phrase) => {
    const clean = phrase.toLowerCase().trim()
      .replace(/^(a use of|one use of|uses?|a|an|its|their|with its|with|using)\s+/g, "")
      .replace(/^(a use of|its)\s+/, "")
      .replace(/\s+to cast .*$/, "").replace(/\s+if available$/, "").replace(/\s+(melee |ranged )?attacks?$/, "").trim();
    const found = actions.filter(action => {
      const base = plain(action.name).toLowerCase();
      return [base, base + "s", base + "es", base.replace(/s$/, ""), base.replace(/es$/, "")].includes(clean);
    });
    return found.length === 1 ? found[0].name : null;
  };
  if (reviewed[monster.id]) {
    for (const name of reviewed[monster.id].strikes.flat()) {
      if (!actions.some(action => action.name === name)) throw new Error(monster.name + ": no action named " + name);
    }
    return reviewed[monster.id];
  }
  let text = rule.text.replace(/\s+/g, " ").trim();
  // An optional lead-in ("The dragon can use its Frightful Presence. It then makes …") is not a strike.
  text = text.replace(/^.*?(?:can use its|uses) [^.]+\. It then /i, "It ");
  const sentences = text.split(/(?<=\.)\s+/);
  const main = sentences.shift().replace(/\.$/, "");
  // Swaps: "It can replace one attack with a use of (A) Paralyzing Breath or (B) Spellcasting to cast Ice Knife."
  let swaps = [], limit = null, onlyFor = null;
  for (const sentence of sentences) {
    let match = /^It can replace (one|any) (?:of (?:those|its|the) )?(?:attacks?|of those attacks) with (.+)\.$/i.exec(sentence)
      || /^It can replace the (\w+) attack with (.+)\.$/i.exec(sentence);
    let names;
    if (match) {
      if (!/^(one|any)$/i.test(match[1])) onlyFor = named(match[1]);
      limit = /^any$/i.test(match[1]) ? null : 1;
      names = match[2].replace(/\([A-Z]\)\s*/g, "").split(/\s+or\s+|,\s+/);
    } else if ((match = /^It can use (?:its )?(.+?) in place of (one|any) (\w+ )?(?:melee )?attack\.$/i.exec(sentence))) {
      limit = /^any$/i.test(match[2]) ? null : 1;
      if (match[3] && !/^melee $/i.test(match[3])) onlyFor = named(match[3]);
      names = [match[1]];
    } else return {skip:"unread sentence: " + sentence};
    for (const name of names) {
      const found = named(name);
      if (!found) return {skip:"unknown swap: " + name};
      swaps.push(found);
    }
  }
  if (/\b(if|while|when|unless|only|1d\d|as many)\b/i.test(main)) return {skip:"condition or dice count"};
  const body = (/^\S+(?: [^ ]+)*? (?:makes|uses) (.+)$/i.exec(main) || [])[1];
  if (!body) return {skip:"no 'makes'"};
  let slots = sequence(body, named, actions);
  if (!slots) {
    // "two scimitar attacks or uses its Hurl Flame twice": two sequences of the same length.
    const halves = body.split(/,? or (?:it )?(?:makes )?(?=\w)/i);
    if (halves.length === 2) {
      const [first, second] = halves.map(half => sequence(half, named, actions));
      if (first && second && first.length === second.length) slots = first.map((slot, i) => [...new Set([...slot, ...second[i]])]);
    }
  }
  if (typeof slots === "string") return {skip:slots};
  if (!slots) return {skip:"unread: " + body};
  if (slots.length > 32) return {skip:"too many strikes"};
  if (slots.length < 2 && !swaps.length && slots[0].length < 2) return {skip:"one strike"};
  for (const slot of slots) {
    if (onlyFor && !slot.includes(onlyFor)) continue;
    for (const swap of swaps) if (!slot.includes(swap)) slot.push(swap);
  }
  // A limited or form-only strike can't always be made, so it is never the only choice, and an
  // unlimited one is listed first where there is one.
  if (slots.some(slot => slot.length === 1 && /\(/.test(slot[0]))) return {skip:"limited or form-only part"};
  for (const slot of slots) {
    const open = slot.findIndex(name => !/\(/.test(name));
    if (open > 0) slot.unshift(...slot.splice(open, 1));
  }
  const result = {strikes:slots.map(slot => slot.length === 1 ? slot[0] : slot)};
  if (limit && swaps.length) result.limits = {max:limit, actions:swaps};
  return result;
}

// One sequence of strikes as a list of slots, each the allowed action names. Null if unread.
function sequence(body, named, actions) {
  body = body.trim();
  const count = (text) => numbers[text.toLowerCase()];
  let match;
  // "three attacks, using Shortsword or Light Crossbow in any combination"
  if ((match = new RegExp("^" + word + " attacks?, using (.+) in any combination$", "i").exec(body))) {
    const names = match[2].split(/,? or |, | and /).map(named);
    return names.every(Boolean) ? Array.from({length:count(match[1])}, () => [...names]) : null;
  }
  // "three attacks, either with its longsword or its longbow"
  if ((match = new RegExp("^" + word + " attacks?, either with (.+)$", "i").exec(body))) {
    const names = match[2].split(/,? or /).map(named);
    return names.every(Boolean) ? Array.from({length:count(match[1])}, () => [...names]) : null;
  }
  // "two Greatsword or Heavy Crossbow attacks"
  if ((match = new RegExp("^" + word + " (.+) or (.+?) attacks?$", "i").exec(body)) && !/ with /.test(body)) {
    const names = [named(match[2]), named(match[3])];
    if (names.every(Boolean)) return Array.from({length:count(match[1])}, () => [...names]);
  }
  // "two melee attacks", "three attacks", "two melee attacks or two ranged attacks"
  if ((match = new RegExp("^" + word + " (melee |ranged )?attacks(?: or \\1 (?:melee |ranged )?attacks)?$", "i").exec(body))) {
    const pick = /or/.test(body) || !match[2] ? actions.filter(attackRoll) : actions.filter(/melee/i.test(match[2]) ? melee : (a) => /^Ranged/i.test(a.text));
    if (!pick.length || pick.length > 8) return "no clear attack for: " + body;
    return Array.from({length:count(match[1])}, () => pick.map(action => action.name));
  }
  let total = null;
  const withIts = new RegExp("^" + word + " attacks with (?:its |their )?(.+)$", "i").exec(body);
  if (withIts) body = withIts[1] + " " + withIts[2];
  const listed = new RegExp("^" + word + " (?:melee |ranged |weapon )*attacks?: (.+)$", "i").exec(body);
  if (listed) { total = count(listed[1]); body = listed[2]; }
  const slots = [];
  for (const part of body.split(/, and |, | and /)) {
    let piece = new RegExp("^" + word + " (?:(?:with|using) )?(.+)$", "i").exec(part.trim());
    let times = 1, phrase = part.trim();
    if (piece) { times = count(piece[1]); phrase = piece[2]; }
    else if ((piece = /^uses? (?:its )?(.+?) (once|twice)$/i.exec(phrase))) { times = numbers[piece[2].toLowerCase()]; phrase = piece[1]; }
    else if (/attacks?$/i.test(phrase) && !/^uses? /i.test(phrase)) return null;
    // "one with its claws or harpoon"
    const names = phrase.split(/ or (?:its )?/).map(named);
    if (!names.every(Boolean)) return null;
    for (let i = 0; i < times; i += 1) slots.push([...names]);
  }
  if (total != null && total !== slots.length) return "count mismatch";
  return slots;
}

const drafted = {}, skipped = [];
let choices = 0;
for (const monster of pack.monsters) {
  const rules = monster.stats.actions.filter(rule => /^Multiattack/.test(rule.name));
  for (const rule of rules) {
    const result = draft(monster, rule);
    if (result.strikes) {
      const entry = drafted[monster.id] ||= {strikes:{}};
      entry.strikes[rule.name] = result.strikes;
      if (result.limits) (entry.limits ||= {})[rule.name] = result.limits;
      if (result.strikes.some(Array.isArray)) choices += 1;
    } else skipped.push([monster.name, result.skip, rule.text]);
  }
}
const show = (slot) => Array.isArray(slot) ? slot.join(" / ") : slot;
for (const [id, entry] of Object.entries(drafted)) {
  const monster = pack.monsters.find(m => m.id === id);
  console.log(monster.name + ": " + Object.entries(entry.strikes).map(([k, v]) => k + " → " + v.map(show).join(", ")
    + (entry.limits?.[k] ? " (at most " + entry.limits[k].max + " of " + entry.limits[k].actions.join(" or ") + ")" : "")).join("; "));
}
console.log("\nSkipped " + skipped.length + ":");
for (const [name, why, text] of skipped) console.log("- " + name + " (" + why + "): " + text);
console.log("\nDrafted " + Object.keys(drafted).length + " monsters, " + choices + " with choices.");
if (process.argv.includes("--write")) {
  // One line per monster: its name for review, the printed page, and each Multiattack's strikes.
  const lines = Object.entries(drafted).sort(([a], [b]) => a.localeCompare(b)).map(([id, entry]) => {
    const monster = pack.monsters.find(m => m.id === id);
    return "  " + JSON.stringify(id) + ": " + JSON.stringify({name:monster.name, page:monster.source_locator.page, ...entry});
  });
  fs.writeFileSync(outputPath, "{\n" + lines.join(",\n") + "\n}\n");
}
