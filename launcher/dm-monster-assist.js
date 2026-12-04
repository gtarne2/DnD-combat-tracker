const monsterAssist = (() => {
  const die = sides => Math.floor(Math.random() * sides) + 1;
  function dice(text) {
    const match = /^\s*(\d+)\s*d\s*(\d+)\s*(?:([+-])\s*(\d+))?\s*$/i.exec(text || "");
    if (!match) return null;
    const [,count,sides,sign,modifier] = match;
    const term = {count:Number(count), sides:Number(sides), modifier:(sign === "-" ? -1 : 1) * Number(modifier || 0)};
    return term.count >= 1 && term.count <= 100 && term.sides >= 2 && term.sides <= 1000
      && Math.abs(term.modifier) <= 10000 ? term : null;
  }

  function damageTerms(components = []) {
    if (!components.length || components.length > 16) return null;
    const terms = components.map(component => dice(component.dice));
    return terms.every(Boolean) ? terms : null;
  }

  function rollDamage(terms, canCrit) {
    let normal = 0, critical = 0;
    for (const {count,sides,modifier} of terms) {
      let first = modifier, extra = 0;
      for (let i = 0; i < count; i++) first += die(sides);
      if (canCrit) for (let i = 0; i < count; i++) extra += die(sides);
      normal += Math.max(0, first);
      critical += Math.max(0, first + extra);
    }
    return {normal,critical};
  }

  function armor(state, target) {
    const row = state?.combat.rows.find(row => row.id === target);
    if (row?.enemy) {
      if (row.enemy.template?.monster.stats.defenses.conditional_ac?.length) return null;
      return Number.isInteger(row.enemy.ac) ? row.enemy.ac : null;
    }
    const member = state?.members?.find(member => member.member_id === (row?.damage_recipient || target));
    const value = member?.inspection?.vitals?.effective_ac;
    return member?.online && Number.isInteger(value) ? value : null;
  }

  function compare(natural, total, ac) {
    if (!Number.isInteger(ac)) return null;
    if (natural === 1) return "miss";
    if (natural === 20) return "hit";
    return Number.isInteger(total) ? (total >= ac ? "hit" : "miss") : null;
  }

  function branch(save, outcome) {
    if (!save) return outcome === "hit" ? "full" : null;
    if (outcome === "save_success") return save.on_success;
    if (outcome === "save_failure") return save.on_failure;
    return null;
  }

  function amount(raw, branch) {
    if (branch === "none") return 0;
    if (!Number.isInteger(raw)) return null;
    if (branch === "half") return Math.floor(raw / 2);
    return branch === "full" ? raw : null;
  }

  // Imported damage defenses, such as "cold; bludgeoning, piercing, and slashing from
  // nonmagical attacks". A clause with a qualifier (nonmagical, silvered, adamantine) applies only
  // when the damage is not magical, which the caller says. Immunity wins; resistance and
  // vulnerability are applied in that order, so together they cancel apart from rounding.
  const DAMAGE_TYPES = ["acid","bludgeoning","cold","fire","force","lightning","necrotic","piercing","poison","psychic","radiant","slashing","thunder"];
  const QUALIFIED = /magic|silver|adamantine|that aren|not made|isn't|aren't/i;
  function defenseClauses(text, type) {
    if (!text || !type) return [];
    const word = new RegExp("\\b" + type + "\\b", "i");
    return String(text).split(/;/).map(part => part.trim()).filter(part => word.test(part))
      .map(part => ({text: part, qualified: QUALIFIED.test(part)}));
  }
  function defense(defenses, type, {magical = false} = {}) {
    const none = {factor: 1, note: "", qualified: false, apply: amount => amount};
    if (!defenses || !type) return none;
    const read = key => defenseClauses(defenses[key], type);
    const lists = {immune: read("immunities"), resist: read("resistances"), vulnerable: read("vulnerabilities")};
    const qualified = Object.values(lists).some(list => list.some(c => c.qualified));
    const has = list => list.some(c => !c.qualified || !magical);
    const immune = has(lists.immune), resist = has(lists.resist), vulnerable = has(lists.vulnerable);
    if (immune) return {factor: 0, note: "immune to " + type, qualified, apply: () => 0};
    const notes = [];
    if (resist) notes.push("resists " + type);
    if (vulnerable) notes.push("vulnerable to " + type);
    const apply = amount => {
      let value = amount;
      if (resist) value = Math.floor(value / 2);
      if (vulnerable) value *= 2;
      return value;
    };
    return {factor: (resist ? .5 : 1) * (vulnerable ? 2 : 1), note: notes.join(", "), qualified, apply};
  }

  // R105: save effects a monster can hit several creatures with, read from its stat block, so
  // "Damage several" fills itself in. Actions with imported mechanics use them; otherwise the
  // 2014 ("DC 17 Dexterity saving throw … 56 (16d6) fire damage … half as much") and 2024
  // ("Dexterity Saving Throw: DC 17 … Failure: 56 (16d6) Fire damage. Success: Half damage.")
  // wordings are read from the text. Spells named in a Spellcasting block use the table below
  // with the block's spell save DC.
  const ABILITY = "(strength|dexterity|constitution|intelligence|wisdom|charisma)";
  // Damaging save spells monsters commonly cast: base dice, extra dice per slot level above the
  // spell's own, type, save and what a success does.
  const SAVE_SPELLS = {
    "burning hands": [1, "3d6", 1, "fire", "dexterity", "half"],
    "thunderwave": [1, "2d8", 1, "thunder", "constitution", "half"],
    "shatter": [2, "3d8", 1, "thunder", "constitution", "half"],
    "fireball": [3, "8d6", 1, "fire", "dexterity", "half"],
    "lightning bolt": [3, "8d6", 1, "lightning", "dexterity", "half"],
    "blight": [4, "8d8", 1, "necrotic", "constitution", "half"],
    "cone of cold": [5, "8d8", 1, "cold", "constitution", "half"],
    "cloudkill": [5, "5d8", 1, "poison", "constitution", "half"],
    "insect plague": [5, "4d10", 1, "piercing", "constitution", "half"],
    "circle of death": [6, "8d6", 2, "necrotic", "constitution", "half"],
    "chain lightning": [6, "10d8", 0, "lightning", "dexterity", "half"],
    "sunbeam": [6, "6d8", 0, "radiant", "constitution", "half"],
    "delayed blast fireball": [7, "12d6", 1, "fire", "dexterity", "half"],
    "sacred flame": [0, "1d8", 0, "radiant", "dexterity", "none"],
    // R112: two damage types. Upcasting adds dice to the first part.
    "ice storm": [4, "2d8", 1, "bludgeoning", "dexterity", "half", "4d6", "cold"],
    "flame strike": [5, "4d6", 1, "fire", "dexterity", "half", "4d6", "radiant"],
  };
  // R108: the rules database (SRD 5.1 and 5.2.1, matching the monster's edition) knows every
  // damaging save spell; the short table above is the fallback while it loads or if it can't.
  function saveSpellTable(edition) {
    const table = new Map();
    const db = typeof rulesSearch !== "undefined" && rulesSearch.loaded() ? rulesSearch.saveSpells(edition) : null;
    if (db) {
      for (const [key, spell] of db) {
        if (!spell.save || !spell.dice || !spell.type) continue;
        table.set(key, {name: spell.name, level: spell.level, dice: spell.dice, per: spell.per_slot || 0, type: spell.type,
          ability: spell.save, success: spell.on_success === "half" ? "half" : "none", extra: spell.extra});
      }
    }
    for (const [spell, [level, dice, per, type, ability, success, extraDice, extraType]] of Object.entries(SAVE_SPELLS)) {
      if (!table.has(spell)) table.set(spell, {name: spell.replace(/\b\w/g, c => c.toUpperCase()).replace(/ Of /g, " of "),
        level, dice, per, type, ability, success, extra: extraDice ? {dice: extraDice, type: extraType} : undefined});
    }
    return table;
  }
  function parseSave(text) {
    const t = String(text || "");
    // An attack with a save rider hits one creature; its damage is the hit's, not the save's.
    if (/attack roll|weapon attack|spell attack/i.test(t)) return null;
    const ability = new RegExp("DC\\s*(\\d+)\\s+" + ABILITY + "\\s+saving throw", "i").exec(t)
      || (m => m && [m[0], m[2], m[1]])(new RegExp(ABILITY + "\\s+saving throw:\\s*DC\\s*(\\d+)", "i").exec(t));
    if (!ability) return null;
    const damage = /\((\d+d\d+(?:\s*[+\u2212-]\s*\d+)?)\)\s+([a-z]+)\s+damage/i.exec(t);
    if (!damage || !DAMAGE_TYPES.includes(damage[2].toLowerCase())) return null;
    // R112: "… fire damage and 22 (4d10) lightning damage" is a second part with its own type.
    const second = /^\s*(?:and|plus)\s+(?:\d+\s*)?\((\d+d\d+(?:\s*[+\u2212-]\s*\d+)?)\)\s+([a-z]+)\s+damage/i.exec(t.slice(damage.index + damage[0].length));
    const extra = second && DAMAGE_TYPES.includes(second[2].toLowerCase()) && second[2].toLowerCase() !== damage[2].toLowerCase()
      ? {extra: {dice: second[1].replace(/\s+/g, "").replace("\u2212", "-"), type: second[2].toLowerCase()}} : {};
    return {dice: damage[1].replace(/\s+/g, "").replace("\u2212", "-"), type: damage[2].toLowerCase(), ...extra,
      save: {ability: ability[2].toLowerCase(), dc: Number(ability[1]),
        on_success: /half as much|success:\s*half/i.test(t) ? "half" : "none"}};
  }
  function savePresets(template) {
    const stats = template?.monster?.stats;
    if (!stats) return [];
    const out = [];
    const blocks = ["traits", "actions", "bonus_actions", "reactions", "legendary_actions"].flatMap(key => stats[key] || []);
    for (const block of blocks) {
      const name = String(block.name || "").replace(/\s*\((recharge|costs|\d+\/day)[^)]*\)/ig, "").trim();
      if (/spellcasting/i.test(block.name || "")) {
        const dc = /spell save DC\s*(\d+)/i.exec(block.text || "");
        if (!dc) continue;
        for (const [spell, {name, level, dice, per, type, ability, success, extra}] of saveSpellTable(template?.pack?.edition)) {
          const found = new RegExp("\\b" + spell.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b(?:\\s*\\((?:level|\\d+(?:st|nd|rd|th)[- ]level)\\s*(\\d*)[^)]*\\))?", "i").exec(block.text);
          if (!found) continue;
          const cast = Number(found[1]) || Number((/(\d+)(?:st|nd|rd|th)[- ]level/i.exec(found[0]) || [])[1]) || level;
          const [, count, sides, flat] = /^(\d+)d(\d+)(\+\d+)?$/.exec(dice) || [];
          if (!count) continue;
          const total = Number(count) + Math.max(0, cast - level) * per;
          out.push({label: name + (cast > level ? " (level " + cast + ")" : ""), dice: total + "d" + sides + (flat || ""), type,
            ...(extra?.dice && extra?.type ? {extra} : {}), save: {ability, dc: Number(dc[1]), on_success: success}});
        }
        continue;
      }
      const second = block.damage?.length === 2 && block.damage[1].dice && String(block.damage[1].damage_type).toLowerCase() !== String(block.damage[0].damage_type).toLowerCase()
        ? {extra: {dice: block.damage[1].dice.replace(/\s+/g, ""), type: String(block.damage[1].damage_type).toLowerCase()}} : null;
      const mechanics = block.resolution?.save && (block.damage?.length === 1 || second) && block.damage[0].dice ? {
        dice: block.damage[0].dice.replace(/\s+/g, ""), type: String(block.damage[0].damage_type).toLowerCase(), ...second,
        save: {ability: String(block.resolution.save.ability).toLowerCase(), dc: block.resolution.save.dc,
          on_success: block.resolution.save.on_success === "half" ? "half" : "none"}} : parseSave(block.text);
      if (mechanics) out.push({label: name, ...mechanics});
    }
    return out;
  }

  return {die, damageTerms, rollDamage, armor, compare, branch, amount, defense, DAMAGE_TYPES, parseSave, savePresets, saveSpellTable};
})();
