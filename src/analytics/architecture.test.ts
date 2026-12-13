// Architecture rules of the analytics module (ADR-0001), enforced by reading the
// source tree. The repo has no lint gate (TD-003, TD-037), so these rules live in
// the test suite, which every PR must pass:
//   1. `posthog-js` is used by `src/analytics/client.ts` alone (types may be
//      imported inside `src/analytics/`).
//   2. Code outside `src/analytics/` imports the barrel `src/analytics` and
//      nothing else from the folder.
//   3. An event name is spelled once, in `src/analytics/catalogue.ts`.
//   4. No inlined key, host or e-mail address in the module.
//   5. No suppressed check in the module (standards S4).
// ADR-0001 rev 5 adds (evidence catalogue, T-ARCH), in the blocks at the end:
//   6. The SDK members the seam uses are exactly the lists of the contract block
//      `sdk_config`; nothing is registered with the SDK; `init` gets the host,
//      the two closed option blocks and the guard.
//   7. No shipped file names the preloaded SDK config or loads the hosted snippet.
//   8. Only `report.ts` references Sentry; the module reads no `.message`, turns
//      no caught value into a string and does not log to the console.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import contract from "./taxonomy.contract.json";
import { cataloguedEventNames } from "./catalogue";

const ROOT = process.cwd();
const SOURCE_DIR = "src";
const ANALYTICS_DIR = "src/analytics";
const SDK_FILE = "src/analytics/client.ts";
const CATALOGUE_FILE = "src/analytics/catalogue.ts";
const REPORT_FILE = "src/analytics/report.ts";
const CONTRACT_FILE = "src/analytics/taxonomy.contract.json";
const SELF = "src/analytics/architecture.test.ts";

function walk(dir: string, pattern: RegExp, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, pattern, out);
    else if (pattern.test(entry)) out.push(relative(ROOT, full).split(sep).join("/"));
  }
  return out;
}

/** A test file, or a helper only tests load. Neither is part of the site. */
const isTest = (file: string) => /\.test\.ts$/.test(file) || file.startsWith(`${ANALYTICS_DIR}/testing/`);
const allFiles = walk(join(ROOT, SOURCE_DIR), /\.(ts|astro|mjs|js)$/);
const sourceFiles = allFiles.filter((f) => !isTest(f));
const analyticsSource = sourceFiles.filter((f) => f.startsWith(`${ANALYTICS_DIR}/`));
const analyticsAll = allFiles.filter((f) => f.startsWith(`${ANALYTICS_DIR}/`));
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

/** Source text without comments (block comments, HTML comments, then `//` to end of line). */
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
    expect(analyticsSource).toContain(REPORT_FILE);
    expect(sourceFiles.some((f) => f.endsWith(".astro"))).toBe(true);
    // The helpers of the tests are not part of the site, and nothing of the site imports them.
    expect(allFiles.filter((f) => f.startsWith(`${ANALYTICS_DIR}/testing/`)).length).toBeGreaterThanOrEqual(3);
    expect(sourceFiles.filter((f) => importsOf(f).some((spec) => /(^|\/)testing(\/|$)/.test(spec)))).toEqual([]);
  });

  it("rule 1: posthog-js is imported by src/analytics/client.ts alone (type imports allowed inside the module)", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles) {
      const text = code(file);
      for (const m of text.matchAll(/import\s+(type\s+)?[^;]*?from\s+["']posthog-js["']/g)) {
        if (file === SDK_FILE) continue;
        if (Boolean(m[1]) && file.startsWith(`${ANALYTICS_DIR}/`)) continue;
        offenders.push(file);
      }
      if (file !== SDK_FILE && /import\s*\(\s*["']posthog-js/.test(text)) offenders.push(`${file}: dynamic import`);
    }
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
    const names = cataloguedEventNames();
    expect(names.length).toBeGreaterThanOrEqual(2);
    const quoted = new RegExp(`["'\`](${names.map((n) => n.replace("$", "\\$")).join("|")})["'\`:]`);
    const offenders = sourceFiles.filter((f) => f !== CATALOGUE_FILE && quoted.test(code(f)));
    expect(offenders).toEqual([]);
    // The seam names its events through the constants, and hands the SDK the name it was given.
    const captures = [...code(SDK_FILE).matchAll(/\bcaptureEvent\(\s*([^,)]+),/g)].map((m) => m[1].trim());
    expect(captures.sort()).toEqual(["EVENTS.$pageview", "EVENTS.cta_clicked"]);
    expect([...code(SDK_FILE).matchAll(/\bposthog\.capture\(\s*([^)]+)\)/g)].map((m) => m[1].trim())).toEqual(["event, payload"]);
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

  it("rule 5: no suppressed checks in the module, tests and test helpers included (standards S4)", () => {
    const banned = /@ts-ignore|@ts-expect-error|@ts-nocheck|eslint-disable|\bas any\b|:\s*any\b|<any>|\.skip\(|\.only\(|\b(TODO|FIXME)\b(?!.*\bTD-[0-9]{3}\b)/;
    const offenders = analyticsAll.filter((f) => f !== SELF && banned.test(read(f)));
    expect(offenders).toEqual([]);
  });
});

// ---- T-ARCH, the assertions ADR-0001 rev 5 adds (D3, D6; evidence catalogue) ----------------
const SDK_CONFIG = contract.sdk_properties.sdk_config;
/** Every text file of the repo that can reach the browser or configure the build, outside the test files. */
const ROOT_FILES = readdirSync(ROOT).filter((f) => /\.(ts|mjs|js|cjs|json|html)$/.test(f) && !/^(package-lock|tsconfig)\./.test(f));
const SHIPPED = [
  ...sourceFiles,
  ...walk(join(ROOT, SOURCE_DIR), /\.(json|html|svg|txt|css)$/),
  ...ROOT_FILES,
  ...walk(join(ROOT, "public"), /\.(ts|mjs|js|cjs|html|json|txt|svg)$/),
].filter((f) => f !== CONTRACT_FILE);
const WORKFLOWS = readdirSync(join(ROOT, ".github", "workflows")).map((f) => `.github/workflows/${f}`);

describe("T-ARCH: the SDK surface the seam uses (ADR-0001 D3, D6)", () => {
  const seam = code(SDK_FILE);
  const membersUsed = [...new Set([...seam.matchAll(/\bposthog\s*\.\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))].sort();

  it("the SDK members the seam uses are exactly the contract's lists: no method of a feature that is off", () => {
    const listed = [...SDK_CONFIG.landing.sdk_methods_called_by_the_seam, ...SDK_CONFIG.landing.sdk_read_only_methods_called_by_the_seam].sort();
    expect(listed).toEqual(["capture", "init"]);
    expect(membersUsed).toEqual(listed);
    for (const member of listed) expect(seam, member).toMatch(new RegExp(`\\bposthog\\.${member}\\(`));
  });

  it("the SDK object is not passed on, aliased or reached by a computed name", () => {
    // Every use of the default import is `posthog.<member>`: no `const sdk = posthog`, no `posthog[...]`, no argument.
    const uses = [...seam.matchAll(/\bposthog\b(?!-js)(.)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThanOrEqual(3);
    expect(uses.filter((next) => next !== "." && next !== " ")).toEqual([]);
    expect(seam).toMatch(/^import posthog from "posthog-js";$/m);
    expect([...seam.matchAll(/\bposthog (?!from "posthog-js")/g)]).toEqual([]);
  });

  it("no source file calls an SDK method through any other object: capture calls live in the seam only", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles) {
      if (file === SDK_FILE) continue;
      if (/\bposthog\s*(\.|\[)/.test(code(file))) offenders.push(file);
      if (/["']posthog-js\//.test(code(file))) offenders.push(`${file}: deep import`);
    }
    expect(offenders).toEqual([]);
    expect(importsOf(SDK_FILE).filter((spec) => spec.startsWith("posthog-js/"))).toEqual([]);
  });

  it("no `register` call anywhere: no property is stored with the SDK for later events (D6)", () => {
    const offenders = sourceFiles.filter((f) => /\.\s*(register|register_once|register_for_session|unregister|setPersonProperties|setPersonPropertiesForFlags|group|identify|alias)\s*\(/.test(code(f)));
    expect(offenders).toEqual([]);
  });

  it("`init` is called once, with the host, the two option blocks and the guard, and nothing else", () => {
    const calls = [...seam.matchAll(/\bposthog\.init\(([^;]*)\);/g)].map((m) => m[1].replace(/\s+/g, " ").trim());
    expect(calls).toEqual(["key, { api_host: host, ...SDK_OFF_SWITCHES, ...SDK_LANDING_OPTIONS, before_send: beforeSend }"]);
    // The two blocks are closed lists, compared with the contract in client.test.ts (T-P1h) and contract.test.ts.
    // Neither holds an option that names a host, a path, a transport or a loader.
    const config = code("src/analytics/sdkConfig.ts");
    expect(config).not.toMatch(/\b(api_host|ui_host|flags_api_host|api_transport|fetch_options|request_headers|xhr_headers|loaded|bootstrap|__preview\w*|segment|opt_out\w*)\s*:/);
  });

  it("the guard handed to the SDK is the catalogue guard, and it is the only `before_send`", () => {
    expect([...seam.matchAll(/before_send\s*:/g)]).toHaveLength(1);
    expect(seam).toMatch(/const beforeSend = \(event: unknown\): OutgoingEvent \| null => buildOutgoingEvent\(event, guard\);/);
  });

  it("no shipped file names the preloaded SDK config, loads the SDK from the hosted snippet or names a PostHog asset host", () => {
    expect(SHIPPED.length).toBeGreaterThan(sourceFiles.length);
    const banned = /_POSTHOG_REMOTE_CONFIG|__SV\b|\/static\/array(\.full)?\.js|assets\.i\.posthog\.com|posthog\.com\/static|\bposthog\.__loaded\b/;
    expect(SHIPPED.filter((f) => banned.test(read(f)))).toEqual([]);
    expect(SDK_CONFIG.no_preloaded_config.rule).toContain("_POSTHOG_REMOTE_CONFIG");
    // The SDK reaches the page in one way: the bundled module, loaded by one component through the barrel.
    const loaders = sourceFiles.filter((f) => !f.startsWith(`${ANALYTICS_DIR}/`) && /posthog|analytics/i.test(code(f)) && /<script/.test(code(f)));
    expect(loaders).toEqual(["src/components/Analytics.astro"]);
    expect(code("src/components/Analytics.astro")).not.toMatch(/<script[^>]*\bsrc=|is:inline|define:vars/);
  });

  it("the build and deploy configuration names no second PostHog host and no endpoint override", () => {
    expect(WORKFLOWS.length).toBeGreaterThanOrEqual(2);
    const names = new Set<string>();
    for (const file of [...WORKFLOWS, ".env.example", "astro.config.mjs"]) {
      for (const m of read(file).matchAll(/\b(?:PUBLIC_|NEXT_PUBLIC_)?POSTHOG_[A-Z_]+\b/g)) names.add(m[0]);
    }
    expect([...names].sort()).toEqual(["PUBLIC_POSTHOG_HOST", "PUBLIC_POSTHOG_KEY"]);
  });
});

// ---- ADR-0001 D4 (finding P2): nothing of a caught value can be reported ----------------------
describe("T-ARCH: error reporting of the module goes through report.ts, with closed-list arguments", () => {
  it("only report.ts references Sentry", () => {
    const offenders = analyticsSource.filter((f) => f !== REPORT_FILE && /\bSentry\b/.test(code(f)));
    expect(offenders).toEqual([]);
  });

  it("report.ts calls one Sentry function, `captureMessage`, with the constant message", () => {
    const report = code(REPORT_FILE);
    const used = [...new Set([...report.matchAll(/\b(?:sentry|Sentry)\s*\??\.\s*(\w+)\s*\(/g)].map((m) => m[1]))];
    expect(used).toEqual(["captureMessage"]);
    expect(report).toMatch(/sentry\?\.captureMessage\(REPORT_MESSAGE, \{/);
    expect(report).not.toMatch(/captureException|captureEvent|addBreadcrumb|setExtra|setContext|withScope|\bextra\s*:|\bcontexts\s*:/);
  });

  it("no `.message`, `.stack` or `.cause` is read, no caught value is turned into a string, and nothing is logged to the console", () => {
    const offenders: string[] = [];
    for (const file of analyticsSource) {
      const text = code(file);
      if (/\.\s*(message|stack|cause)\b/.test(text)) offenders.push(`${file}: reads .message, .stack or .cause`);
      if (/(?<![.\w])String\s*\(/.test(text)) offenders.push(`${file}: String(`);
      if (/\$\{\s*(error|err|e|reason|cause)\s*\}/.test(text)) offenders.push(`${file}: a caught value in a template string`);
      if (/\bconsole\s*\./.test(text)) offenders.push(`${file}: console`);
    }
    expect(offenders).toEqual([]);
  });

  it("every catch in the module either binds nothing or passes the value to a closed-list detail builder only", () => {
    const offenders: string[] = [];
    let catches = 0;
    for (const file of analyticsSource) {
      const text = code(file);
      catches += [...text.matchAll(/\bcatch\b/g)].length;
      for (const m of text.matchAll(/catch\s*\(\s*(\w+)\s*\)\s*\{([^}]*)\}/g)) {
        const [, name, body] = m;
        const uses = [...body.matchAll(new RegExp(`(\\w+)\\(\\s*${name}\\s*\\)|\\b${name}\\b`, "g"))];
        for (const use of uses) {
          if (use[1] !== "errorNameDetail") offenders.push(`${file}: catch (${name}) uses it as \`${use[0]}\``);
        }
      }
    }
    expect(catches).toBeGreaterThanOrEqual(5);
    expect(offenders).toEqual([]);
  });

  it("every call of the report function passes an op and a code as literals from the closed lists", () => {
    const ops: readonly string[] = contract.error_reporting.ops;
    const codes: readonly string[] = contract.error_reporting.codes;
    const offenders: string[] = [];
    let calls = 0;
    for (const file of analyticsSource) {
      for (const m of code(file).matchAll(/\breportAnalyticsError\(\s*([^,)]+)\s*,\s*([^,)]+)/g)) {
        const [, op, reportCode] = m.map((part) => part.trim());
        // The definition itself, and the two helpers that pass their own typed parameters on.
        if (/^op\b/.test(op)) continue;
        calls += 1;
        const literal = (value: string) => /^"[a-z_]+"$/.test(value) && value.slice(1, -1);
        const opName = literal(op);
        const codeName = literal(reportCode);
        if (!opName || !ops.includes(opName)) offenders.push(`${file}: op ${op}`);
        // The guard's reporter passes the guard's own `code`, typed as a subset of the closed list.
        if (reportCode !== "code" && (!codeName || !codes.includes(codeName))) offenders.push(`${file}: code ${reportCode}`);
      }
    }
    expect(calls).toBeGreaterThanOrEqual(4);
    expect(offenders).toEqual([]);
  });
});
