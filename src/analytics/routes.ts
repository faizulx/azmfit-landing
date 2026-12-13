// The route table of the landing site (ADR-0001 D3, "Routes").
//
// A page path leaves the browser only as a member of this table. A path that
// matches no route becomes the placeholder, never the raw path. Nothing is
// "scrubbed": the output is always one of the strings below.
//
// `routeTable.test.ts` keeps this list equal to the page tree (`src/pages/**`),
// so a new page fails a test until it is listed here. The site is built with
// `build.format: "directory"` (astro.config.mjs), so every page is served with a
// trailing slash.
import { ROUTE_PLACEHOLDER } from "./catalogue";

/** Every page of the site, as it is served. */
export const ROUTE_TABLE = [
  "/",
  "/ar/",
  "/ar/contact/",
  "/ar/privacy/",
  "/ar/terms/",
  "/en/",
  "/en/contact/",
  "/en/privacy/",
  "/en/terms/",
] as const;

export type RouteTemplate = (typeof ROUTE_TABLE)[number] | typeof ROUTE_PLACEHOLDER;

const segmentsOf = (path: string): string[] => path.split("/").filter((s) => s !== "");
const TABLE = ROUTE_TABLE.map((template) => ({ template, segments: segmentsOf(template) }));

/**
 * The route of a pathname: the member of the table with the same segments, or
 * the placeholder. Query string and hash are ignored. The site has no dynamic
 * segment, so every segment must match exactly.
 */
export function routeOf(pathname: unknown): RouteTemplate {
  if (typeof pathname !== "string") return ROUTE_PLACEHOLDER;
  const path = pathname.split("#")[0].split("?")[0];
  if (!path.startsWith("/")) return ROUTE_PLACEHOLDER;
  const segments = segmentsOf(path);
  for (const route of TABLE) {
    if (route.segments.length === segments.length && route.segments.every((s, i) => s === segments[i])) return route.template;
  }
  return ROUTE_PLACEHOLDER;
}

/** True for a string that is a route of this site or the placeholder. */
export function isRouteTemplate(value: unknown): value is RouteTemplate {
  return typeof value === "string" && (value === ROUTE_PLACEHOLDER || (ROUTE_TABLE as readonly string[]).includes(value));
}
