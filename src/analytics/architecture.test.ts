// Architecture rules of the analytics module (ADR-0001), enforced by reading the
// source tree. The repo has no lint gate (TD-003), so these rules live in the
// test suite, which every PR must pass:
//   1. `posthog-js` is used by `src/analytics/client.ts` alone.
//   2. Code outside `src/analytics/` imports the barrel `src/analytics` and
//      nothing else from the folder.
//   3. An event name is spelled once, in `src/analytics/catalogue.ts`.
//   4. No inlined key, host or e-mail address in the module.
//   5. No suppressed check in the module (standards S4).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { EVENT_SCHEMA } from "./catalogue";

const ROOT = process.cwd();
const SOURCE_DIR = "src";
const ANALYTICS_DIR = "src/analytics";
const SDK_FILE = "src/analytics/client.ts";
const CATALOGUE_FILE = "src/analytics/catalogue.ts";
const SELF = "src/analytics/architecture.test.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|astro|mjs|js)$/.test(entry)) out.push(relative(ROOT, full).split(sep).join("/"));
  }
  return out;
}

const isTest = (file: string) => /\.test\.ts$/.test(file);
const allFiles = walk(join(ROOT, SOURCE_DIR));
const sourceFiles = allFiles.filter((f) => !isTest(f));
const analyticsSource = sourceFiles.filter((f) => f.startsWith(`${ANALYTICS_DIR}/`));
const analyticsAll = allFiles.filter((f) => f.startsWith(`${ANALYTICS_DIR}/`));
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

/** Source text without comments (block comments, then `//` to end of line). */
function code(file: string): string {
  return read(file)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/(^|[\s;{}(),])\/\/.*$/gm, "$1");
}

const importsOf = (file: string): string[] =>
  [...code(file).matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);

describe("analytics architecture (ADR-0001)", () => {
  it("scans a real tree", () => {
    expect(sourceFiles.length).toBeGreaterThan(15);
    expect(analyticsSource).toContain(SDK_FILE);
    expect(analyticsSource).toContain(CATALOGUE_FILE);
    expect(sourceFiles.some((f) => f.endsWith(".astro"))).toBe(true);
  });

  it("rule 1: posthog-js is imported by src/analytics/client.ts alone", () => {
    const offenders = sourceFiles.filter((file) => {
      if (file === SDK_FILE) return false;
      const text = code(file);
      return importsOf(file).includes("posthog-js") || /\bposthog\s*\.\s*(capture|identify|register|reset|init)\s*\(/.test(text);
    });
    expect(offenders).toEqual([]);
    expect(importsOf(SDK_FILE)).toContain("posthog-js");
  });

  it("rule 2: outside src/analytics, only the barrel is imported", () => {
    const offenders: string[] = [];
    let barrelImports = 0;
    for (const file of sourceFiles) {
      if (file.startsWith(`${ANALYTICS_DIR}/`)) continue;
      for (const spec of importsOf(file)) {
        if (/(^|\/)analytics$/.test(spec)) barrelImports += 1;
        if (/(^|\/)analytics\/.+$/.test(spec)) offenders.push(`${file} -> ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
    expect(barrelImports).toBeGreaterThanOrEqual(1);
  });

  it("rule 3: event names are spelled only in the catalogue", () => {
    const names = Object.keys(EVENT_SCHEMA);
    expect(names.length).toBeGreaterThanOrEqual(2);
    const quoted = new RegExp(`["'\`](${names.map((n) => n.replace("$", "\\$")).join("|")})["'\`]`);
    const offenders = sourceFiles.filter((f) => f !== CATALOGUE_FILE && quoted.test(code(f)));
    expect(offenders).toEqual([]);
  });

  it("rule 4: no inlined key, host or e-mail address in the module", () => {
    const offenders: string[] = [];
    for (const file of analyticsSource) {
      const text = code(file);
      if (/phc_[A-Za-z0-9]{8,}/.test(text)) offenders.push(`${file}: project key`);
      if (/https?:\/\/[a-z0-9]/i.test(text)) offenders.push(`${file}: url`);
      if (/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(text)) offenders.push(`${file}: e-mail`);
    }
    expect(offenders).toEqual([]);
    // The analytics key is not inlined anywhere else in the site either.
    expect(sourceFiles.filter((f) => /phc_[A-Za-z0-9]{8,}/.test(read(f)))).toEqual([]);
  });

  it("rule 5: no suppressed checks in the module, tests included (standards S4)", () => {
    const banned = /@ts-ignore|@ts-expect-error|@ts-nocheck|eslint-disable|\bas any\b|:\s*any\b|<any>|\.skip\(|\.only\(/;
    const offenders = analyticsAll.filter((f) => f !== SELF && banned.test(read(f)));
    expect(offenders).toEqual([]);
  });
});
