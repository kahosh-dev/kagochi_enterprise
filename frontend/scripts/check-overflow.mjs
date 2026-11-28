#!/usr/bin/env node
/**
 * Static horizontal-overflow audit — zero dependencies.
 *
 * The real proof that a page does not scroll sideways is a browser at a given
 * width. That is not available in CI here, so this script checks the causes we
 * keep reintroducing instead:
 *
 *   1. `overflow-x: hidden | clip` — hiding the symptom is forbidden; the
 *      layout has to be fixed. Dead rules (classes no longer used by any
 *      component) are ignored so legacy leftovers don't mask the check.
 *   2. Fixed widths wider than a 320px phone — `width`/`min-width` in pixels
 *      above 360px, other than inside the table scroller.
 *   3. Inline `width`/`minWidth` numbers that cannot shrink.
 *   4. A `<table>` rendered outside a `.kf-table-wrap` scroll container.
 *
 * Usage: npm run check:overflow
 * Exit code 1 when a hard error is found, 0 otherwise (warnings are printed).
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");
const PHONE_MAX = 360;

const errors = [];
const warnings = [];
const notes = [];

function walk(dir, extensions) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walk(full, extensions));
    } else if (extensions.some((ext) => entry.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

const tsxFiles = walk(SRC, [".tsx", ".ts"]);
const cssFiles = walk(SRC, [".css"]);
const corpus = tsxFiles.map((file) => readFileSync(file, "utf8")).join("\n");

/** A class only counts as live if the exact token (not a suffix of another). */
function isClassUsed(className) {
  const pattern = new RegExp(`(?<![\\w-])${className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`);
  return pattern.test(corpus);
}

function selectorIsLive(selector) {
  const classes = [...selector.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((match) => match[1]);
  if (classes.length === 0) return true; // element / attribute selectors: keep them
  return classes.some(isClassUsed);
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

/* ── CSS rules ─────────────────────────────────────────────────────────── */

for (const file of cssFiles) {
  const text = readFileSync(file, "utf8");
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;

  while ((match = ruleRe.exec(text))) {
    const selector = match[1].trim();
    const body = match[2];
    const line = lineOf(text, match.index);
    const where = `${relative(ROOT, file)}:${line}`;
    const live = selectorIsLive(selector);

    if (!live) continue;

    for (const declaration of body.split(";")) {
      const [rawProperty, ...rawValue] = declaration.split(":");
      const property = rawProperty?.trim().toLowerCase();
      const value = rawValue.join(":").trim().toLowerCase();
      if (!property || !value) continue;

      if (property === "overflow-x" && /hidden|clip/.test(value)) {
        errors.push(`${where} — \`overflow-x: ${value}\` on \`${selector}\`; fix the cause instead of hiding it.`);
      }

      if (property === "overflow" && /\bclip\b/.test(value)) {
        errors.push(`${where} — \`overflow: ${value}\` on \`${selector}\`; fix the cause instead of hiding it.`);
      }

      // Tables are always inside a `.kf-table-wrap` (enforced below), so their
      // own min-width scrolls inside the panel instead of the page.
      const insideScroller = /table/i.test(selector);

      if ((property === "width" || property === "min-width") && !insideScroller) {
        const px = value.match(/^(\d+)px$/);
        if (px && Number(px[1]) > PHONE_MAX) {
          warnings.push(`${where} — \`${property}: ${value}\` on \`${selector}\` exceeds a ${PHONE_MAX}px phone.`);
        }
      }
    }

    if (/\b100vh\b/.test(body) && !/\b100dvh\b/.test(body)) {
      notes.push(`${where} — \`vh\` without a \`dvh\` companion in \`${selector}\`.`);
    }
  }
}

/* ── Component markup ──────────────────────────────────────────────────── */

for (const file of tsxFiles) {
  const text = readFileSync(file, "utf8");
  const where = relative(ROOT, file);

  for (const match of text.matchAll(/<table\b/g)) {
    const before = text.slice(Math.max(0, match.index - 700), match.index);
    if (!before.includes("kf-table-wrap")) {
      errors.push(`${where}:${lineOf(text, match.index)} — <table> is not inside a .kf-table-wrap scroller.`);
    }
  }

  for (const match of text.matchAll(/\b(?:minW|w)idth:\s*(\d{3,})\b/g)) {
    if (Number(match[1]) >= 400) {
      warnings.push(`${where}:${lineOf(text, match.index)} — inline width ${match[1]}px cannot shrink on a phone.`);
    }
  }
}

/* ── Report ────────────────────────────────────────────────────────────── */

function report(title, items) {
  if (items.length === 0) return;
  console.log(`\n${title} (${items.length})`);
  for (const item of items) console.log(`  • ${item}`);
}

console.log(`Overflow audit — ${tsxFiles.length} components, ${cssFiles.length} stylesheets`);
report("Errors", errors);
report("Warnings", warnings);
if (process.argv.includes("--verbose")) report("Notes", notes);

if (errors.length === 0) {
  console.log(`\n✓ ${warnings.length} warning(s), 0 errors.`);
  process.exit(0);
}

console.log(`\n✗ ${errors.length} error(s), ${warnings.length} warning(s).`);
process.exit(1);
