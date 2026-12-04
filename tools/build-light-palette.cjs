#!/usr/bin/env node
// R110: builds the Daylight (light) palette from the dark style sheets.
//
// The sheets hold a few hundred literal colours besides the palette tokens, so a light palette
// can't be only a token block. This tool reads every rule that sets a colour, maps each literal
// colour to its light counterpart, and writes the result as one generated section at the end of
// sheet.css and dm-dashboard.css, between the light-palette markers. Each generated rule is the
// original selector under :root[data-palette="light"], in the original order, so the cascade
// between rules stays the same as in the dark palettes.
//
// The colour map works in OKLCH and keeps every hue: gold stays gold (the current turn), red,
// green and amber keep their meanings. Lightness is turned around (dark panels become light,
// light text becomes dark), and bright accents are darkened just enough to read on a light page.
//
//   node tools/build-light-palette.cjs          rewrite the generated sections
//   node tools/build-light-palette.cjs --check  fail if a sheet changed without a rebuild
"use strict";
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const TARGETS = [
  {out: "src/combat/sheet.css", inputs: ["src/combat/sheet.css", "src/combat/character-sheet.css", "src/combat/rules-search.css"]},
  {out: "launcher/dm-dashboard.css", inputs: ["launcher/dm-dashboard.css", "src/combat/rules-search.css"]},
];
const START = "/* light-palette:start";
const END = "/* light-palette:end */";
const SCOPE = ':root[data-palette="light"]';
// Set by hand in the shared palette block, so the light page matches the other palettes' roles.
const HAND_TOKENS = new Set(["--base", "--well", "--panel", "--surface", "--raised", "--line-soft", "--line",
  "--line-strong", "--line-hover", "--text", "--muted", "--faint"]);
// Already light in every palette (the parchment stat block), so they stay as they are.
const KEEP_TOKEN = /^--parch/;
const COLOUR_PROPS = /^(color|background(-color|-image)?|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-color)?|outline(-color)?|box-shadow|text-shadow|fill|stroke|accent-color|caret-color|text-decoration(-color)?|column-rule(-color)?|filter|color-scheme|scrollbar-color)$/;
const NAMED = {white: "#ffffff", black: "#000000"};

// ---- colour maths (sRGB <-> OKLab) ----
const toLinear = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = c => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function rgbToOklch([r, g, b]) {
  [r, g, b] = [r, g, b].map(v => toLinear(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}
function oklchToRgb([L, C, h]) {
  const A = C * Math.cos(h), B = C * Math.sin(h);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(toGamma);
}
const inGamut = rgb => rgb.every(v => v >= -0.0005 && v <= 1.0005);
function fit([L, C, h]) {
  let rgb = oklchToRgb([L, C, h]);
  while (!inGamut(rgb) && C > 0.001) { C *= 0.95; rgb = oklchToRgb([L, C, h]); }
  return rgb.map(v => Math.round(Math.min(1, Math.max(0, v)) * 255));
}

// Lightness curve for near-neutral colours: dark panels become near-white, light text dark.
const CURVE = [[0, 1], [0.1, 0.995], [0.2, 0.968], [0.3, 0.905], [0.45, 0.75], [0.6, 0.55], [0.7, 0.44], [0.85, 0.3], [1, 0.17]];
function curve(L) {
  for (let i = 1; i < CURVE.length; i++) {
    const [x0, y0] = CURVE[i - 1], [x1, y1] = CURVE[i];
    if (L <= x1) return y0 + (y1 - y0) * ((L - x0) / (x1 - x0));
  }
  return CURVE.at(-1)[1];
}
function lighten(rgb, shadow) {
  const [L, C, h] = rgbToOklch(rgb);
  // A dark drop shadow stays a shadow, just softer.
  if (shadow && L < 0.3) return {rgb: [0, 0, 0], alpha: 0.4};
  let next = curve(L);
  // Accents (gold, red, green, amber, teal, blue, violet) keep their hue. Bright ones darken to
  // a mid tone that reads on a light page; dark tints become pale tints.
  const accent = C >= 0.06 && L >= 0.45;
  if (accent) next = Math.min(Math.max(next, 0.52), 0.62);
  // Panels keep a hint of their tint; a dark red panel becomes a pale pink one.
  const chroma = accent ? C * 1.1 : L < 0.45 ? Math.min(C * (C >= 0.045 ? 0.9 : 0.4), 0.05) : C;
  return {rgb: fit([next, chroma, h]), alpha: 1};
}

// ---- colour literals ----
const LITERAL = /#[0-9a-fA-F]{3,8}\b|rgba?\([^()]*\)|\b(?:white|black)\b/g;
function parse(text) {
  if (NAMED[text]) text = NAMED[text];
  if (text[0] === "#") {
    let hex = text.slice(1);
    if (hex.length <= 4) hex = [...hex].map(c => c + c).join("");
    const n = [0, 2, 4, 6].map(i => parseInt(hex.slice(i, i + 2) || "ff", 16));
    return {rgb: n.slice(0, 3), alpha: n[3] / 255};
  }
  const parts = text.slice(text.indexOf("(") + 1, -1).split(/[\s,/]+/).filter(Boolean);
  const value = (p, scale) => (p.endsWith("%") ? (parseFloat(p) / 100) * scale : parseFloat(p));
  return {rgb: parts.slice(0, 3).map(p => value(p, 255)), alpha: parts[3] == null ? 1 : value(parts[3], 1)};
}
function format({rgb, alpha}) {
  const hex = rgb.map(v => Math.round(v).toString(16).padStart(2, "0")).join("");
  return alpha >= 0.999 ? "#" + hex : "#" + hex + Math.round(alpha * 255).toString(16).padStart(2, "0");
}
function mapValue(prop, value) {
  if (prop === "color-scheme") return "light";
  const shadow = /shadow|filter/.test(prop);
  // Pictures (url(...), such as icon masks) keep their colours.
  return value.split(/(url\([^)]*\))/).map(part => part.startsWith("url(") ? part : part.replace(LITERAL, text => {
    const colour = parse(text);
    const out = lighten(colour.rgb, shadow);
    return format({rgb: out.rgb, alpha: shadow && out.alpha < 1 ? colour.alpha * out.alpha : colour.alpha});
  })).join("");
}
// Splits a value on spaces outside brackets.
function tokens(value) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i <= value.length; i++) {
    const c = value[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if ((/\s/.test(c || "") && !depth) || i === value.length) { if (i > start) out.push(value.slice(start, i)); start = i + 1; }
  }
  return out;
}
const isColourToken = t => /^(#|rgba?\(|hsla?\(|color-mix\(|transparent$|currentcolor$|white$|black$)/i.test(t)
  || (/^var\(--/.test(t) && !/width|size|round|radius|gap|pad|space/.test(t));
// A shorthand such as border or outline also sets widths and styles; copying it whole would undo
// a width set by a later, less specific rule. Only its colour part is copied, as the longhand.
function colourOnly(prop, value) {
  const longhand = {outline: "outline-color", "text-decoration": "text-decoration-color", "column-rule": "column-rule-color"}[prop]
    || (/^border(-(top|right|bottom|left|block|inline)(-(start|end))?)?$/.test(prop) ? prop + "-color" : null);
  if (longhand) {
    const colour = tokens(value).find(isColourToken);
    return [longhand, colour || "currentcolor"];
  }
  if (prop === "background") {
    const parts = tokens(value);
    if (parts.length === 1 && isColourToken(parts[0])) return ["background-color", parts[0]];
  }
  return [prop, value];
}

// ---- a small CSS reader: comments, at-rules with blocks, rules, declarations ----
function strip(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}
function blocks(css) {
  const out = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) break;
    const head = css.slice(i, open).trim();
    let depth = 1, j = open + 1;
    for (; j < css.length && depth; j++) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") depth--;
    }
    const body = css.slice(open + 1, j - 1);
    // A statement at-rule such as @import before the block belongs to nothing; drop it.
    out.push({head: head.replace(/^[^{}]*;/, "").trim(), body});
    i = j;
  }
  return out;
}
function declarations(body) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i <= body.length; i++) {
    const c = body[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if ((c === ";" && !depth) || i === body.length) {
      const text = body.slice(start, i).trim();
      start = i + 1;
      const colon = text.indexOf(":");
      if (colon > 0) out.push([text.slice(0, colon).trim(), text.slice(colon + 1).trim()]);
    }
  }
  return out;
}
function splitSelectors(text) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if ((c === "," && !depth) || i === text.length) { out.push(text.slice(start, i).trim()); start = i + 1; }
  }
  return out.filter(Boolean);
}
function scope(selector) {
  if (/^:root\[data-palette/.test(selector)) return null;
  if (/^(:root|html)(?![\w-])/.test(selector)) return selector.replace(/^(:root|html)/, SCOPE);
  return SCOPE + " " + selector;
}
function rules(css, indent = "") {
  const out = [];
  for (const {head, body} of blocks(css)) {
    if (head.startsWith("@media") || head.startsWith("@supports") || head.startsWith("@layer")) {
      const inner = rules(body, indent + "  ");
      if (inner.length) out.push(indent + head + " {\n" + inner.join("\n") + "\n" + indent + "}");
      continue;
    }
    if (head.startsWith("@")) continue; // keyframes, font faces
    const selectors = splitSelectors(head).map(scope).filter(Boolean);
    if (!selectors.length) continue;
    const isRoot = selectors.every(s => s === SCOPE);
    // Rules drawn on parchment keep their literal colours too.
    const parchment = !isRoot && body.includes("var(--parch") || /monster-stat-block|\.sb-/.test(head);
    const kept = [];
    for (const [prop, value] of declarations(body)) {
      const custom = prop.startsWith("--");
      if (isRoot && HAND_TOKENS.has(prop)) continue;
      if (KEEP_TOKEN.test(prop)) continue;
      const literal = LITERAL.test(value);
      LITERAL.lastIndex = 0;
      if (custom ? !(literal || value.includes("var(")) || value.includes("url(") : !COLOUR_PROPS.test(prop)) continue;
      const [name, part] = custom ? [prop, value] : colourOnly(prop, value.replace(/\s*!important$/, ""));
      const important = /!important$/.test(value) ? " !important" : "";
      kept.push(name + ": " + (!parchment && (literal || prop === "color-scheme") ? mapValue(prop, part) : part) + important);
    }
    if (kept.length) out.push(indent + selectors.join(", ") + " { " + kept.join("; ") + "; }");
  }
  return out;
}

function withoutGenerated(css) {
  const start = css.indexOf(START);
  if (start < 0) return css;
  const end = css.indexOf(END, start);
  return css.slice(0, start).trimEnd() + "\n" + css.slice(end + END.length).trimStart();
}
function withoutPalettes(css) {
  return css.replace(/\/\* palettes:start[\s\S]*?\/\* palettes:end \*\//, "");
}

// A Windows checkout may have CRLF line endings; compare and build with LF.
const read = file => fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");

function build({out, inputs}) {
  const lines = [];
  for (const file of inputs) {
    const css = withoutPalettes(withoutGenerated(read(file)));
    const generated = rules(strip(css));
    if (generated.length) lines.push("/* from " + path.basename(file) + " */", ...generated);
  }
  const section = START + " generated by tools/build-light-palette.cjs from the dark rules; do not edit by hand. */\n"
    + lines.join("\n") + "\n" + END + "\n";
  const current = read(out);
  return withoutGenerated(current).trimEnd() + "\n\n" + section;
}

if (require.main === module) {
  const check = process.argv.includes("--check");
  let stale = false;
  for (const target of TARGETS) {
    const next = build(target);
    const raw = fs.readFileSync(path.join(root, target.out), "utf8");
    if (next === raw.replace(/\r\n/g, "\n")) continue;
    if (check) { console.error(target.out + " is out of date: run node tools/build-light-palette.cjs"); stale = true; }
    else { fs.writeFileSync(path.join(root, target.out), raw.includes("\r\n") ? next.replace(/\n/g, "\r\n") : next); console.log("wrote " + target.out); }
  }
  if (stale) process.exit(1);
}

module.exports = {lighten, parse, format};
