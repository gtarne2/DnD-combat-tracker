// Owlbear art the extension ships for enemies and token markers (R98), rendered with the
// pre-installed Playwright Chromium:
//
//   node tools/build-token-markers.cjs [contact-sheet.png]
//
// Writes into owlbear/:
// - token-monster.png: the default enemy token, in the style of the class tokens
//   (tools/build-class-tokens.cjs) with a steel ring, so the red Down and yellow turn rings read on it.
// - token-down.png: a dark veil and a skull laid over a defeated enemy or companion.
// - token-dying.png: a red veil with a faltering heart, for a player at 0 HP making death saves (R103).
// - token-stable.png: a blue veil with a whole heart, for a player at 0 HP who is stable (R103).
// - condition-<name>.png: a small badge per condition, drawn from icons/<name>.svg and coloured
//   by what the condition does (R103). condition-other.png covers any other name.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const out = path.join(root, "owlbear");
const INK = "#f3e9d2";
const DARK = "#1b1f27";

/** Conditions with a badge, by icons/<name>.svg. Must match CONDITION_BADGES in owlbear/tokens.js. */
const CONDITIONS = ["blinded", "charmed", "concentration", "deafened", "exhaustion", "frightened", "grappled", "incapacitated", "invisible", "paralyzed", "petrified", "poisoned", "prone", "restrained", "stunned", "unconscious"];

/**
 * R103: badge colours by what a condition does, so a glance says what kind of trouble it is.
 * None of them is the yellow, orange or red of the turn, Bloodied and Down rings.
 */
const GROUPS = {
  out: { colour: "#e05d8c", fill: "#3a1626", names: ["incapacitated", "paralyzed", "petrified", "stunned", "unconscious"] }, // can't act
  held: { colour: "#c9a27a", fill: "#33261a", names: ["grappled", "prone", "restrained"] }, // can't move freely
  senses: { colour: "#64b5f6", fill: "#13263a", names: ["blinded", "deafened", "invisible"] },
  mind: { colour: "#b388ff", fill: "#271a3d", names: ["charmed", "frightened"] },
  body: { colour: "#81c784", fill: "#17301b", names: ["exhaustion", "poisoned"] },
  focus: { colour: "#4dd0e1", fill: "#0f2f35", names: ["concentration"] },
  other: { colour: INK, fill: DARK, names: ["other"] },
};
function groupOf(name) {
  return Object.values(GROUPS).find((group) => group.names.includes(name)) || GROUPS.other;
}

const ENEMY_COLOUR = "#9aa4b2";
// A horned monster face: horns, head, slanted eyes and a fanged mouth.
const ENEMY = `
  <path d="M86 100 C68 84 60 62 66 40 C78 62 94 74 112 80 Z"/>
  <path d="M170 100 C188 84 196 62 190 40 C178 62 162 74 144 80 Z"/>
  <path d="M128 70 C164 70 186 96 186 132 C186 170 160 200 128 206 C96 200 70 170 70 132 C70 96 92 70 128 70 Z"/>
  <polygon points="90,118 122,132 117,145 96,137" fill="${DARK}"/>
  <polygon points="166,118 134,132 139,145 160,137" fill="${DARK}"/>
  <path d="M98 160 L158 160 L150 182 L106 182 Z" fill="${DARK}"/>
  <polygon points="108,160 117,160 112.5,173"/>
  <polygon points="139,160 148,160 143.5,173"/>`;

function enemySvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <defs>
    <radialGradient id="bg" cx="50%" cy="40%" r="60%"><stop offset="0" stop-color="#8f5bd6" stop-opacity=".5"/><stop offset=".55" stop-color="#232833"/><stop offset="1" stop-color="#12151c"/></radialGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="3" stdDeviation="3" flood-color="#000" flood-opacity=".6"/></filter>
  </defs>
  <circle cx="128" cy="128" r="120" fill="url(#bg)"/>
  <circle cx="128" cy="128" r="117" fill="none" stroke="${ENEMY_COLOUR}" stroke-width="10"/>
  <circle cx="128" cy="128" r="108" fill="none" stroke="#000" stroke-opacity=".45" stroke-width="2"/>
  <circle cx="128" cy="128" r="124" fill="none" stroke="#000" stroke-opacity=".5" stroke-width="3"/>
  <g fill="${INK}" filter="url(#shadow)" transform="translate(128 128) scale(.86) translate(-128 -128)">${ENEMY}</g>
</svg>`;
}

const SKULL = `
  <circle cx="128" cy="112" r="50"/>
  <rect x="102" y="138" width="52" height="40" rx="9"/>
  <circle cx="107" cy="114" r="15" fill="#000"/>
  <circle cx="149" cy="114" r="15" fill="#000"/>
  <polygon points="128,128 119,146 137,146" fill="#000"/>
  <rect x="113" y="158" width="6" height="20" fill="#000"/>
  <rect x="125" y="158" width="6" height="20" fill="#000"/>
  <rect x="137" y="158" width="6" height="20" fill="#000"/>`;

// A heart, drawn on a 256 canvas; the dying one is cracked and the stable one has a plus.
const HEART = "M128 196 C 70 158 52 128 52 102 C 52 78 70 62 92 62 C 108 62 120 71 128 84 C 136 71 148 62 164 62 C 186 62 204 78 204 102 C 204 128 186 158 128 196 Z";
function heartVeilSvg(kind) {
  const dying = kind === "dying";
  const tint = dying ? "#5a0f16" : "#0f2a44";
  const heart = dying ? "#ff6b6b" : "#7cc4ff";
  const mark = dying
    ? `<path d="M128 84 L116 112 L138 128 L120 158 L128 196" fill="none" stroke="${tint}" stroke-width="9" stroke-linejoin="round" stroke-linecap="round"/>`
    : `<path d="M128 104 V 152 M104 128 H 152" stroke="${tint}" stroke-width="14" stroke-linecap="round"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <defs><filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#000" flood-opacity=".8"/></filter></defs>
  <circle cx="128" cy="128" r="124" fill="${tint}" fill-opacity=".62"/>
  <g filter="url(#shadow)" transform="translate(128 128) scale(.62) translate(-128 -128)"><path d="${HEART}" fill="${heart}" fill-opacity="${dying ? ".85" : ".95"}"/>${mark}</g>
</svg>`;
}

function veilSvg(skull) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <defs><filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#000" flood-opacity=".8"/></filter></defs>
  <circle cx="128" cy="128" r="124" fill="#0b0d12" fill-opacity="${skull ? ".62" : ".55"}"/>
  ${skull ? `<g fill="${INK}" fill-opacity=".95" filter="url(#shadow)" transform="translate(128 128) scale(.78) translate(-128 -128)">${SKULL}</g>` : ""}
</svg>`;
}

function iconBody(name) {
  const text = fs.readFileSync(path.join(root, "icons", `${name}.svg`), "utf8");
  return text.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "").replace(/<title>[\s\S]*?<\/title>/, "");
}

function badgeSvg(body, name = "other") {
  const { colour, fill } = groupOf(name);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <circle cx="64" cy="64" r="58" fill="${fill}" stroke="#000" stroke-opacity=".6" stroke-width="8"/>
  <circle cx="64" cy="64" r="56" fill="${fill}" stroke="${colour}" stroke-width="7"/>
  <g transform="translate(64 64) scale(3) translate(-12 -12)" fill="none" stroke="${colour}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${body}</g>
</svg>`;
}

// Any other condition: an exclamation mark.
const OTHER = `<path d="M12 5v9"/><path d="M12 19h.01"/>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 });
  const shots = [
    ["token-monster.png", enemySvg()],
    ["token-down.png", veilSvg(true)],
    ["token-dying.png", heartVeilSvg("dying")],
    ["token-stable.png", heartVeilSvg("stable")],
    ...CONDITIONS.map((name) => [`condition-${name}.png`, badgeSvg(iconBody(name), name)]),
    ["condition-other.png", badgeSvg(OTHER)],
  ];
  for (const [file, markup] of shots) {
    await page.setContent(`<html><body style="margin:0;background:transparent">${markup}</body></html>`);
    await page.locator("svg").screenshot({ path: path.join(out, file), omitBackground: true });
  }
  // A contact sheet for review, outside the extension: tokens, the veils over the enemy token,
  // and the badges on a map-like background.
  if (process.argv[2]) {
    const over = (veil) => `<div style="position:relative;width:256px;height:256px">${enemySvg()}<div style="position:absolute;inset:0">${veil}</div></div>`;
    const ring = `<svg style="position:absolute;inset:0" width="256" height="256"><circle cx="128" cy="128" r="117" fill="none" stroke="#ff4d4d" stroke-width="10"/></svg>`;
    const cells = [
      ["Enemy", enemySvg()],
      ["Enemy, down", `<div style="position:relative">${over(veilSvg(true))}${ring}</div>`],
      ["Player, dying", `<div style="position:relative;width:256px;height:256px"><img src="data:image/png;base64,${fs.readFileSync(path.join(out, "token-class-fighter.png")).toString("base64")}"><div style="position:absolute;inset:0">${heartVeilSvg("dying")}</div>${ring}</div>`],
      ["Player, stable", `<div style="position:relative;width:256px;height:256px"><img src="data:image/png;base64,${fs.readFileSync(path.join(out, "token-class-fighter.png")).toString("base64")}"><div style="position:absolute;inset:0">${heartVeilSvg("stable")}</div>${ring}</div>`],
    ].map(([label, markup]) => `<figure style="margin:10px;text-align:center;color:#eee;font:15px sans-serif">${markup}<figcaption>${label}</figcaption></figure>`).join("");
    const badges = [...CONDITIONS, "other"].map((name) => `<figure style="margin:6px;text-align:center;color:#eee;font:12px sans-serif">${badgeSvg(name === "other" ? OTHER : iconBody(name), name).replace('width="128" height="128"', 'width="64" height="64"')}<figcaption>${name}</figcaption></figure>`).join("");
    await page.setViewportSize({ width: 1150, height: 560 });
    await page.setContent(`<html><body style="margin:0;background:#6b5a44"><div style="display:flex">${cells}</div><div style="display:flex;flex-wrap:wrap;padding:0 6px">${badges}</div></body></html>`, { waitUntil: "load" });
    await page.screenshot({ path: process.argv[2] });
  }
  await browser.close();
})();
