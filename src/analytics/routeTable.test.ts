// T-P1b (ADR-0001 D3, "Routes"): the route table of the landing site equals the
// page tree. A page added under `src/pages/` fails this test until it is listed
// in ./routes, so a path can never leave the browser as anything but a member of
// the table or the placeholder.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import contract from "./taxonomy.contract.json";
import { ROUTE_PLACEHOLDER } from "./catalogue";
import { ROUTE_TABLE, isRouteTemplate, routeOf } from "./routes";

const PAGES_DIR = join(process.cwd(), "src", "pages");
const PAGE_FILE = /\.(astro|md|mdx|html)$/;

/** Every page file under `src/pages`, as the path it is served at (`build.format: "directory"`). */
function servedPaths(dir: string, prefix = "/"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...servedPaths(full, `${prefix}${entry}/`));
      continue;
    }
    if (!PAGE_FILE.test(entry)) throw new Error(`src/pages holds a file this test cannot map to a route: ${prefix}${entry}`);
    const name = entry.replace(PAGE_FILE, "");
    out.push(name === "index" ? prefix : `${prefix}${name}/`);
  }
  return out;
}

describe("T-P1b: the route table equals the page tree (src/pages/**)", () => {
  const pages = servedPaths(PAGES_DIR).sort();

  it("reads a real page tree", () => {
    expect(pages.length).toBeGreaterThanOrEqual(9);
    expect(pages).toContain("/");
    expect(pages).toContain("/en/");
  });

  it("every page is a route and every route is a page", () => {
    expect([...ROUTE_TABLE].sort()).toEqual(pages);
    expect(new Set(ROUTE_TABLE).size).toBe(ROUTE_TABLE.length);
  });

  it("the site has no dynamic segment (a `[param]` page would need a rule for its parameter)", () => {
    expect(pages.filter((p) => /[[\]]/.test(p))).toEqual([]);
  });

  it("the placeholder is the contract's, and is not itself a page", () => {
    expect(ROUTE_PLACEHOLDER).toBe(contract.route_placeholders.landing);
    expect(pages).not.toContain(ROUTE_PLACEHOLDER);
    expect(pages).not.toContain(`${ROUTE_PLACEHOLDER}/`);
  });
});

describe("T-P1b: a path becomes a member of the table or the placeholder, never the raw path", () => {
  it("every page maps to itself, with or without the trailing slash, a query string or a hash", () => {
    for (const page of ROUTE_TABLE) {
      expect(routeOf(page)).toBe(page);
      expect(routeOf(`${page}?email=qa@example.invalid&utm_source=x`)).toBe(page);
      expect(routeOf(`${page}#qa-frag`)).toBe(page);
      if (page !== "/") expect(routeOf(page.slice(0, -1))).toBe(page);
    }
  });

  it("anything else is the placeholder", () => {
    const others: unknown[] = [
      "/clients/qa-name",
      "/en/qa-name/",
      "/en/privacy/qa-name",
      "/EN/",
      "/en/Privacy/",
      "/fr/",
      "/other",
      "/en/../ar/",
      "/%65n/",
      "//example.invalid/en/",
      "en/",
      "",
      "https://azmfit.co/en/",
      null,
      undefined,
      42,
      ["/en/"],
      { toString: () => "/en/" },
    ];
    for (const path of others) expect(routeOf(path), JSON.stringify(path)).toBe(ROUTE_PLACEHOLDER);
  });

  it("`isRouteTemplate` accepts the table and the placeholder, exactly", () => {
    for (const route of [...ROUTE_TABLE, ROUTE_PLACEHOLDER]) expect(isRouteTemplate(route), route).toBe(true);
    for (const value of ["/en", "/en/?x=1", "/en/#x", "/clients/qa-name", "", "/other/", null, undefined, 7]) expect(isRouteTemplate(value), JSON.stringify(value)).toBe(false);
  });
});
