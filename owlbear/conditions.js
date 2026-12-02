// R104: what each token badge means, for players and the DM inside Owlbear, so nobody has to
// switch to the sheet to look a condition up. Short summaries written for this app from the
// SRD (CC BY 4.0), the same as src/combat/party.js conditionRules. Badge colours match
// tools/build-token-markers.cjs.
import OBR from "./obr-sdk-3.1.0.js";

const MARKER = "com.aurora-tracker/marker";
const BASE = new URL(".", import.meta.url).href;

export const GROUPS = [
  { label: "Can't act", colour: "#e05d8c", keys: ["incapacitated", "paralyzed", "petrified", "stunned", "unconscious"] },
  { label: "Can't move freely", colour: "#c9a27a", keys: ["grappled", "prone", "restrained"] },
  { label: "Senses", colour: "#64b5f6", keys: ["blinded", "deafened", "invisible"] },
  { label: "Mind", colour: "#b388ff", keys: ["charmed", "frightened"] },
  { label: "Body", colour: "#81c784", keys: ["exhaustion", "poisoned"] },
  { label: "Concentrating", colour: "#4dd0e1", keys: ["concentration"] },
];

export const RULES = {
  blinded: "Can't see; fails checks that need sight. Attacks against it have advantage; its attacks have disadvantage.",
  charmed: "Can't attack the charmer or target it with harmful abilities or magic. The charmer has advantage on social checks with it.",
  deafened: "Can't hear; fails checks that need hearing.",
  exhaustion: "2014: levels 1–6 (disadvantage on checks, speed halved, disadvantage on attacks and saves, HP max halved, speed 0, death). 2024: each level is −2 to d20 tests and −5 ft speed; level 6 is death. A long rest removes one level.",
  frightened: "Disadvantage on checks and attacks while the source of its fear is in sight. Can't willingly move closer to it.",
  grappled: "Speed 0. Ends if the grappler is incapacitated or it is moved out of reach. 2024: also disadvantage on attacks against anyone but the grappler.",
  incapacitated: "Can't take actions or reactions. 2024: also no bonus actions, concentration breaks, can't speak, and disadvantage on initiative.",
  invisible: "Can't be seen without magic or a special sense. Attacks against it have disadvantage; its attacks have advantage.",
  paralyzed: "Incapacitated; can't move or speak. Fails Strength and Dexterity saves. Attacks against it have advantage, and hits from within 5 ft are critical hits.",
  petrified: "Turned to stone: incapacitated, can't move or speak, unaware. Attacks against it have advantage. Fails Strength and Dexterity saves. Resistance to all damage; immune to poison and disease.",
  poisoned: "Disadvantage on attack rolls and ability checks.",
  prone: "Can only crawl unless it spends half its speed to stand. Its attacks have disadvantage. Attacks against it have advantage within 5 ft and disadvantage from farther away.",
  restrained: "Speed 0. Its attacks have disadvantage; attacks against it have advantage. Disadvantage on Dexterity saves.",
  stunned: "Incapacitated; can't move. Fails Strength and Dexterity saves. Attacks against it have advantage. 2014: can speak only falteringly.",
  unconscious: "Incapacitated, can't move or speak, unaware; drops what it holds and falls prone. Fails Strength and Dexterity saves. Attacks against it have advantage, and hits from within 5 ft are critical hits.",
  concentration: "Taking damage calls for a Constitution save, DC 10 or half the damage (whichever is higher; 2024 caps it at 30). Incapacitation or casting another concentration spell ends it.",
};

const VEILS = {
  "veil:dying": ["Dying", "At 0 HP and making death saving throws. Any healing brings them back."],
  "veil:stable": ["Stable", "At 0 HP but no longer making death saves. Regains 1 HP after 1d4 hours."],
  "veil:down": ["Down", "Defeated."],
};

const title = (key) => key.replace(/\b[a-z]/g, (c) => c.toUpperCase());

function entry(icon, name, rule, colour) {
  const li = document.createElement("li");
  li.className = "rule";
  if (icon) {
    const img = document.createElement("img");
    img.src = icon;
    img.alt = "";
    li.append(img);
  } else {
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.style.background = colour || "var(--muted)";
    li.append(dot);
  }
  const text = document.createElement("div");
  const strong = document.createElement("strong");
  strong.textContent = name;
  const p = document.createElement("span");
  p.textContent = rule ? " " + rule : "";
  text.append(strong, p);
  li.append(text);
  return li;
}

/** The badge key: every condition badge and what it does, grouped by colour. */
export function renderKey(list) {
  list.replaceChildren();
  for (const group of GROUPS) {
    for (const key of group.keys) list.append(entry(`${BASE}condition-${key}.png`, `${title(key)} · ${group.label}`, RULES[key]));
  }
}

/** What the markers on one token mean: its condition badges and any down veil. */
export async function describeToken(itemId) {
  const [token] = await OBR.scene.items.getItems([itemId]);
  if (!token) return null;
  const markers = await OBR.scene.items.getItems((item) => item.attachedTo === itemId && typeof item.metadata?.[MARKER] === "string");
  const name = markers.find((m) => m.metadata[MARKER] === "name")?.text?.plainText || token.text?.plainText || token.name || "Token";
  const found = [];
  for (const marker of markers) {
    const kind = marker.metadata[MARKER];
    if (VEILS[kind]) found.push({ name: VEILS[kind][0], rule: VEILS[kind][1], icon: null, colour: "#ff4d4d" });
    if (kind.startsWith("condition:")) {
      const key = kind.slice("condition:".length);
      const known = Object.hasOwn(RULES, key);
      found.push({ name: title(key), rule: known ? RULES[key] : "A condition the DM added; ask them what it does.", icon: `${BASE}condition-${known ? key : "other"}.png`, slot: marker.metadata[MARKER + "/badge"] ?? 0 });
    }
  }
  found.sort((a, b) => (a.slot ?? -1) - (b.slot ?? -1));
  return { name, found };
}

/** Fill a list with what a token's markers mean. */
export function renderToken(list, described) {
  list.replaceChildren();
  if (!described || !described.found.length) {
    const li = document.createElement("li");
    li.className = "hint";
    li.textContent = described ? "No conditions." : "Select a token on the map.";
    list.append(li);
    return;
  }
  for (const item of described.found) list.append(entry(item.icon, item.name, item.rule, item.colour));
}
