// T-P1e, T-A1a (landing), T-X1f (landing) and the first page view (ADR-0001 D3,
// D6, D7; evidence catalogue; rulings R-s 4, R-y, R-aa; review notes V1 to V3).
//
// The real posthog-js runs under the designed configuration. Only the network
// is replaced, and every request the page makes is recorded with its DECODED
// body: `fetch`, `XMLHttpRequest`, `sendBeacon`, and elements with a `src` or
// `href` added to the document. Nothing is observed through an SDK callback:
// every assertion is made on what reached the transport, so the page view that
// is captured inside `init` is covered like every other event.
//
// The page: its URL, its referrer and its title hold markers. The profile is
// fresh, or holds planted SDK storage. The flow: the first page view (E1), a CTA
// click (E3), a click on a plain link, a wait, a second CTA click just before
// the page is closed, and the unload.
//
// It runs under the full transport matrix of ADR line 199: a transport that
// succeeds, an error status and then success, an error status for ever (up to
// the SDK's own retry bound), a rejected request, and an unload while requests
// wait for a retry. Under each of them:
//   - every request is POST to the configured host and the path `/e/`;
//   - every URL query key is an entry of the contract block `request_envelope`,
//     inside its type and bound;
//   - every key of every event is checked against the list it belongs to: what
//     the SDK adds AFTER the guard (the numeric `offset`) against
//     `request_envelope`, every other key against the surface, event and SDK
//     allow-lists of the contract (./testing/envelope; review note V2);
//   - no marker is in any request URL or body, and no body holds a person bag;
//   - the run writes nothing to browser storage.
// One block shows that the check can fail: a page that preloads an SDK config
// with another capture path does not pass it.
//
// The block "V1" is defect V1 of the ADR review (TD-052): the URL parameter `_`
// is the device clock in milliseconds, written by the SDK as it is, so its rule
// is every valid Date time value, not thirteen digits. The rule is read from the
// vendored contract and tested at its boundaries, on invalid values, and on
// first, retry and unload sends of the real SDK under early and late clocks.
// Retry and unload sends are compared by their decoded payload, never by wire
// bytes or whole URLs (review note V3).
//
// Limits, stated: jsdom is not a browser. Headers a browser adds by itself and
// endpoints only a real browser exercises are not seen here.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PostHog } from "posthog-js";
import contract from "./taxonomy.contract.json";
import { INSTALLED_SDK_VERSION, envelopeProblems, requestProblems, requestText } from "./testing/envelope";
import {
  endPage,
  installControlledStorage,
  installTransport,
  newPage,
  propsOf,
  settle,
  strayActivity,
  TEST_APP_VERSION,
  TEST_HOST,
  TEST_KEY,
  trackCompression,
  watchAddedElements,
  type Answer,
  type ControlledStorage,
  type SentRequest,
  type Transport,
} from "./testing/sdkHarness";

const sentry = { captureMessage: vi.fn(), captureException: vi.fn() };

const NOW = new Date("2026-12-13T12:00:00.000Z");
const SITE_ORIGIN = "https://azmfit.co";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PERSISTENCE_KEY = `ph_${TEST_KEY}_posthog`;
const MARKER_URL = "https://example.invalid/clients/qa-name?email=qa@example.invalid&token=qa-secret#qa-frag";
const PAGE_URL = "/en/?utm_source=Qa-Source&utm_medium=qa%20medium&utm_content=qa-content&gclid=qa-click&email=qa@example.invalid&token=qa-secret#qa-frag";
const REFERRER = "https://referrer.example.net/clients/qa-name?marker=qa-canary#qa-frag";
/** Any of these in a request URL or body is a leak. `qa` covers every marker value used below. */
const MARKERS = ["qa", "canary", "example.invalid", "secret", "gclid"];
const PAGE_HTML = `
  <a id="start" data-cta="hero_start" data-cta-destination="coach_app" href="https://app.azmfit.co"><span id="label">qa-label</span></a>
  <a id="pricing" data-cta="hero_pricing" data-cta-destination="pricing_anchor" href="#pricing">qa-pricing</a>
  <a id="plain" href="https://example.invalid/qa-plain">qa-plain</a>`;
/** Values of the four standard properties that differ from those of the running build, and one extra key. */
const PLANTED_ON_THE_EVENT = { platform: "qa-platform", app_version: "aaaaaaa", is_internal: true, app_language: "ar", qa_registered: MARKER_URL };
const STANDARD_OF_THIS_BUILD = { platform: "landing", app_version: TEST_APP_VERSION, is_internal: false, app_language: "en" };
/** `$` keys whose presence depends on the user agent of the test environment. Their values are checked against the contract. */
const USER_AGENT_KEYS = ["$browser", "$browser_version", "$os", "$os_version", "$device_type"];

type Profile = "fresh" | "planted";
interface Mode {
  name: string;
  /** What the transport answers. */
  answer: (request: SentRequest) => Answer;
  /** Faked time the page stays open after the first click, in ms. */
  stayMs: number;
  stepMs: number;
  /** The highest `retry_count` the SDK may send under this transport. */
  maxRetry: number;
  /** True when at least one retry must be seen. */
  expectsRetry: boolean;
}
const MODES: Mode[] = [
  { name: "a transport that succeeds", answer: () => ({ status: 200 }), stayMs: 40 * 60_000, stepMs: 60_000, maxRetry: 0, expectsRetry: false },
  {
    name: "an error status on the first attempt, then success",
    answer: (request) => ("retry_count" in request.query ? { status: 200 } : { status: 503 }),
    stayMs: 40 * 60_000,
    stepMs: 60_000,
    maxRetry: 1,
    expectsRetry: true,
  },
  { name: "an error status for ever: the SDK retries up to its own bound", answer: () => ({ status: 502 }), stayMs: 9 * 3_600_000, stepMs: 120_000, maxRetry: 10, expectsRetry: true },
  { name: "a request that is rejected (no HTTP response)", answer: () => "reject", stayMs: 2 * 3_600_000, stepMs: 60_000, maxRetry: 3, expectsRetry: true },
  { name: "an unload while requests wait for a retry", answer: () => ({ status: 503 }), stayMs: 20_000, stepMs: 1_000, maxRetry: 10, expectsRetry: true },
];

let transport: Transport;
let storage: ControlledStorage;
let elements: ReturnType<typeof watchAddedElements>;
let disposers: (() => void)[] = [];
const swallowNavigation = (event: Event): void => event.preventDefault();

async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await settle(8);
  await transport.settled();
}
async function advanceInSteps(totalMs: number, stepMs: number): Promise<void> {
  for (let elapsed = 0; elapsed < totalMs; elapsed += stepMs) await advance(Math.min(stepMs, totalMs - elapsed));
}
const context = () => ({ projectKey: TEST_KEY, pageOrigin: window.location.origin, host: TEST_HOST });
const retryCount = (request: SentRequest): number => Number(request.query.retry_count ?? 0);
const uuidsOf = (request: SentRequest): string[] => request.events.map((e) => String(e.uuid));
/** The decoded events of every request, each once (a retry and an unload send repeat an event). */
function distinctEvents(requests: readonly SentRequest[]): Record<string, unknown>[] {
  const seen = new Map<string, Record<string, unknown>>();
  for (const event of requests.flatMap((r) => r.events)) if (!seen.has(String(event.uuid))) seen.set(String(event.uuid), event);
  return [...seen.values()];
}

/** A page load of the landing site: the real entry point, on the real SDK. The first page view is captured inside. */
async function openPage(url: string = PAGE_URL): Promise<PostHog> {
  window.history.replaceState({}, "", url);
  document.documentElement.lang = "en";
  document.body.innerHTML = PAGE_HTML;
  const posthog = await newPage();
  const { initLandingAnalytics } = await import("./client");
  disposers.push(initLandingAnalytics(window));
  return posthog;
}
function closePage(): void {
  endPage();
  for (const dispose of disposers.splice(0)) dispose();
}
const click = (id: string): void => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`no element #${id}`);
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
};

/** Everything in browser storage and the cookie jar, as text. */
function storageDump(): string {
  return JSON.stringify({
    local: Object.fromEntries(storage.keys("local").map((k) => [k, storage.peek("local", k)])),
    session: Object.fromEntries(storage.keys("session").map((k) => [k, storage.peek("session", k)])),
    cookie: document.cookie,
  });
}
const EMPTY_STORAGE = JSON.stringify({ local: {}, session: {}, cookie: "" });

/** SDK storage as an earlier build, another configuration or the SDK's remote features could have left it. */
function plantSdkStorage(): void {
  const planted = {
    distinct_id: "qa-stale-id",
    $device_id: "qa-stale-device",
    $user_state: "identified",
    // registered by an earlier build
    ...PLANTED_ON_THE_EVENT,
    // person values that were never validated, and the first URL of the profile
    $stored_person_properties: { email: "qa@example.invalid", notes: MARKER_URL },
    $initial_person_info: { r: REFERRER, u: `${SITE_ORIGIN}${PAGE_URL}` },
    // what remote features leave behind when they were on
    $enabled_feature_flags: { "qa-flag": true },
    $feature_flag_payloads: { "qa-flag": MARKER_URL },
    $session_recording_enabled_server_side: true,
    $session_recording_remote_config: { enabled: true, endpoint: "/s/" },
    $heatmaps_enabled_server_side: true,
    $surveys: [{ id: "qa-survey", name: "qa-survey", type: "popover", questions: [{ type: "open", question: "qa-question" }] }],
    $site_apps_enabled: true,
  };
  window.localStorage.setItem(PERSISTENCE_KEY, JSON.stringify(planted));
  window.sessionStorage.setItem(`ph_${TEST_KEY}_window_id`, "qa-stale-window");
  window.sessionStorage.setItem(`ph_${TEST_KEY}_primary_window_exists`, "true");
  document.cookie = `${PERSISTENCE_KEY}=${encodeURIComponent(JSON.stringify({ distinct_id: "qa-stale-id", platform: "qa-platform" }))}; path=/`;
}

function assertInsideTheContract(requests: readonly SentRequest[], mode: Mode): void {
  transport.assertAllDecoded();
  expect(requests.length).toBeGreaterThanOrEqual(3);
  // One endpoint: every request is POST <host>/e/ with listed URL keys; every event is inside the allow-list.
  expect(requestProblems(requests, context())).toEqual([]);
  expect([...new Set(requests.map((r) => `${r.method} ${r.origin}${r.path}`))]).toEqual([`POST ${TEST_HOST}/e/`]);
  // No element with a src or href was added to the document.
  elements.stop();
  expect(elements.added).toEqual([]);
  // No marker in any URL or body.
  for (const request of requests) {
    const text = requestText(request).toLowerCase();
    for (const marker of MARKERS) expect(text, `${request.via} request holds ${marker}`).not.toContain(marker);
  }
  // Retries stay inside the SDK's bound for this kind of failure.
  const highest = Math.max(...requests.map(retryCount));
  expect(highest).toBeLessThanOrEqual(mode.maxRetry);
  if (mode.expectsRetry) expect(highest).toBeGreaterThanOrEqual(1);
  else expect(highest).toBe(0);
}

function assertEventShapes(requests: readonly SentRequest[]): void {
  const events = distinctEvents(requests);
  // Exactly the three events of the flow: the first page view and the two CTA clicks. The plain link sent nothing.
  expect(events.map((e) => [e.event, propsOf(e).cta_id]).sort()).toEqual([
    ["$pageview", undefined],
    ["cta_clicked", "hero_pricing"],
    ["cta_clicked", "hero_start"],
  ]);
  for (const e of requests.flatMap((r) => r.events)) {
    const p = propsOf(e);
    // The values of the running build, on every event, also where another value was planted on the event.
    expect({ platform: p.platform, app_version: p.app_version, is_internal: p.is_internal, app_language: p.app_language }, String(e.event)).toEqual(STANDARD_OF_THIS_BUILD);
    expect(p).not.toHaveProperty("qa_registered");
    // No person bag, at the top level or in the properties.
    for (const bag of ["$set", "$set_once", "$unset"]) {
      expect(e).not.toHaveProperty(bag);
      expect(p).not.toHaveProperty(bag);
    }
    expect([p.$current_url, p.$pathname, p.$host]).toEqual([`${SITE_ORIGIN}/en/`, "/en/", "azmfit.co"]);
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"], now: NOW });
  storage = installControlledStorage();
  transport = installTransport();
  trackCompression();
  elements = watchAddedElements();
  sentry.captureMessage.mockReset();
  sentry.captureException.mockReset();
  window.Sentry = sentry;
  document.title = "qa-name - qa-title";
  Object.defineProperty(document, "referrer", { configurable: true, get: () => REFERRER });
  // A click on a link would make jsdom try to navigate. The listener of the module runs all the same.
  document.addEventListener("click", swallowNavigation);
});

afterEach(() => {
  const stray = strayActivity(transport);
  elements.stop();
  closePage();
  document.removeEventListener("click", swallowNavigation);
  Reflect.deleteProperty(document, "referrer");
  Reflect.deleteProperty(window, "_POSTHOG_REMOTE_CONFIG");
  Reflect.deleteProperty(window.navigator, "doNotTrack");
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState({}, "", "/en/");
  document.body.innerHTML = "";
  expect(stray).toEqual([]);
});

for (const profile of ["fresh", "planted"] as Profile[]) {
  describe(`T-P1e: every request of the page, on a ${profile} profile`, () => {
    for (const mode of MODES) {
      it(`${mode.name}`, async () => {
        if (profile === "planted") plantSdkStorage();
        const storedBefore = storageDump();
        transport.respond(mode.answer);
        const posthog = await openPage();
        // The first page view was captured inside init. Its batch leaves on the SDK's timer.
        await advance(4_000);
        // From here on every event the SDK builds starts with other values of the four standard properties,
        // as it would if something had registered them.
        posthog.register(PLANTED_ON_THE_EVENT);
        click("label");
        click("plain");
        await advanceInSteps(mode.stayMs, mode.stepMs);
        // One more click just before the page is closed: its event is still in the SDK's queue.
        click("pricing");
        const whileOpen = transport.requests.length;
        // The unload. The SDK sends what waits in its queues with sendBeacon.
        closePage();
        await settle(8);
        await transport.settled();

        const requests = transport.requests;
        assertInsideTheContract(requests, mode);
        assertEventShapes(requests);
        // The run wrote nothing to browser storage: a fresh profile is still empty (0 cookies, 0 storage entries),
        // and planted storage is exactly what it was. Nothing is removed from it either.
        expect(storageDump()).toBe(storedBefore);
        expect(storedBefore === EMPTY_STORAGE).toBe(profile === "fresh");
        // An ordinary visit reports nothing, under every transport: a failed send is the SDK's to retry.
        expect(sentry.captureException).not.toHaveBeenCalled();
        expect(sentry.captureMessage).not.toHaveBeenCalled();

        // The unload send exists under every transport and carries the click that was still queued.
        const beacons = requests.slice(whileOpen).filter((r) => r.via === "beacon");
        expect(beacons.length).toBeGreaterThanOrEqual(1);
        expect(beacons.flatMap((r) => envelopeProblems(r, TEST_HOST))).toEqual([]);
        expect(beacons.flatMap((r) => r.events).map((e) => propsOf(e).cta_id)).toContain("hero_pricing");

        if (mode.name.startsWith("an unload while")) {
          // Requests were waiting for a retry when the page was closed: they leave as beacons, inside the contract.
          expect(beacons.some((r) => "retry_count" in r.query)).toBe(true);
        }
        if (mode.name.startsWith("an error status for ever")) {
          // The SDK stopped at its own bound: every request was tried 11 times at most (1 + 10 retries), and it stopped.
          const before = transport.requests.length;
          await advanceInSteps(3_600_000, 300_000);
          expect(transport.requests.length).toBe(before);
          expect(Math.max(...requests.map(retryCount))).toBe(10);
        }
        if (mode.name.startsWith("a request that is rejected")) {
          expect(Math.max(...requests.map(retryCount))).toBe(3);
        }
      });
    }
  });
}

describe("E1: the first page view, asserted on the request body", () => {
  it("the page view captured inside init leaves with exactly the allow-listed keys and the values the guard built", async () => {
    await openPage();
    await advance(4_000);
    transport.assertAllDecoded();
    // Nothing was clicked: the one request so far holds the one event of the page load.
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0].via).toBe("fetch");
    expect(requestProblems(transport.requests, context())).toEqual([]);
    const [pageview] = transport.requests[0].events;
    expect(transport.requests[0].events).toHaveLength(1);
    expect(Object.keys(pageview).sort()).toEqual(["event", "offset", "properties", "uuid"]);
    expect(pageview.event).toBe("$pageview");
    expect(pageview.uuid).toMatch(UUID);
    const props = propsOf(pageview);
    expect(Object.fromEntries(Object.entries(props).filter(([key]) => !USER_AGENT_KEYS.includes(key)))).toEqual({
      token: TEST_KEY,
      distinct_id: expect.stringMatching(UUID),
      ...STANDARD_OF_THIS_BUILD,
      // The catalogue's properties. The invalid campaign values of the URL are not sent, and nothing else of the URL.
      route: "/en/",
      lang: "en",
      referrer_domain: "referrer.example.net",
      // The `$` keys of the allow-list, rebuilt: the location from the route table, the referrer as an origin.
      $lib: "web",
      $lib_version: INSTALLED_SDK_VERSION,
      $process_person_profile: false,
      $is_identified: false,
      $session_id: expect.stringMatching(UUID),
      $current_url: `${SITE_ORIGIN}/en/`,
      $pathname: "/en/",
      $host: "azmfit.co",
      $referrer: "https://referrer.example.net",
      $referring_domain: "referrer.example.net",
    });
    for (const key of Object.keys(props).filter((k) => USER_AGENT_KEYS.includes(k))) expect(USER_AGENT_KEYS).toContain(key);
    const text = requestText(transport.requests[0]).toLowerCase();
    for (const marker of MARKERS) expect(text, marker).not.toContain(marker);
  });

  it("valid campaign tags of the page URL are on the page view, and only those three", async () => {
    await openPage("/en/?utm_source=partner&utm_medium=email&utm_campaign=dec_launch&utm_content=qa-content&utm_term=qa-term&gclid=qa-click");
    await advance(4_000);
    transport.assertAllDecoded();
    expect(requestProblems(transport.requests, context())).toEqual([]);
    const props = propsOf(transport.requests[0].events[0]);
    expect([props.utm_source, props.utm_medium, props.utm_campaign]).toEqual(["partner", "email", "dec_launch"]);
    expect(Object.keys(props).filter((k) => /utm_|clid|landing_cta/.test(k)).sort()).toEqual(["utm_campaign", "utm_medium", "utm_source"]);
  });

  it("a path that is not a page of the site leaves as the placeholder, never as the path", async () => {
    await openPage("/clients/qa-name?tab=qa-tab");
    await advance(4_000);
    transport.assertAllDecoded();
    expect(requestProblems(transport.requests, context())).toEqual([]);
    const props = propsOf(transport.requests[0].events[0]);
    expect([props.route, props.$pathname, props.$current_url]).toEqual(["/other", "/other", `${SITE_ORIGIN}/other`]);
    expect(requestText(transport.requests[0]).toLowerCase()).not.toContain("qa");
  });
});

describe("T-A1a (landing): the guard writes the standard properties on each event; nothing is registered", () => {
  for (const profile of ["fresh", "planted"] as Profile[]) {
    it(`${profile} profile: the SDK holds no registered standard property, and a value planted on the incoming event does not leave`, async () => {
      if (profile === "planted") plantSdkStorage();
      const storedBefore = storageDump();
      const posthog = await openPage();
      await advance(4_000);
      // Nothing is registered: the property store of the SDK instance holds none of the four (the store is in
      // memory on this surface), and nothing planted in browser storage was read into it.
      const store: Record<string, unknown> = posthog.persistence?.props ?? {};
      for (const key of ["platform", "app_version", "is_internal", "app_language", "qa_registered"]) expect(store, key).not.toHaveProperty(key);
      // The first page view carries the four all the same: the guard wrote them.
      const first = propsOf(transport.requests[0].events[0]);
      expect({ platform: first.platform, app_version: first.app_version, is_internal: first.is_internal, app_language: first.app_language }).toEqual(STANDARD_OF_THIS_BUILD);

      // A value of the same name on the incoming event (here: registered behind the module's back) is ignored.
      posthog.register(PLANTED_ON_THE_EVENT);
      expect(posthog.persistence?.props).toMatchObject(PLANTED_ON_THE_EVENT);
      click("label");
      await advance(4_000);
      transport.assertAllDecoded();
      const clicked = transport.requests.flatMap((r) => r.events).filter((e) => e.event === "cta_clicked");
      expect(clicked).toHaveLength(1);
      const p = propsOf(clicked[0]);
      expect({ platform: p.platform, app_version: p.app_version, is_internal: p.is_internal, app_language: p.app_language }).toEqual(STANDARD_OF_THIS_BUILD);
      expect(p).not.toHaveProperty("qa_registered");
      expect(requestProblems(transport.requests, context())).toEqual([]);
      // Browser storage is what it was: empty on the fresh profile; on the planted one the values an earlier
      // build left are still there, unchanged. The run adds nothing and removes nothing.
      expect(storageDump()).toBe(storedBefore);
      expect(storedBefore === EMPTY_STORAGE).toBe(profile === "fresh");
    });
  }

  it("a build with no commit SHA sends `dev`", async () => {
    vi.stubGlobal("__APP_VERSION__", undefined);
    await openPage();
    click("label");
    await advance(4_000);
    transport.assertAllDecoded();
    const events = transport.requests.flatMap((r) => r.events);
    expect(events.map((e) => e.event).sort()).toEqual(["$pageview", "cta_clicked"]);
    for (const e of events) expect(propsOf(e).app_version).toBe("dev");
    expect(requestProblems(transport.requests, context())).toEqual([]);
  });

  it("a build stamp that is not a short commit SHA sends `dev`, never the stamp", async () => {
    vi.stubGlobal("__APP_VERSION__", "qa-stamp");
    await openPage();
    await advance(4_000);
    transport.assertAllDecoded();
    expect(propsOf(transport.requests[0].events[0]).app_version).toBe("dev");
    expect(requestText(transport.requests[0]).toLowerCase()).not.toContain("qa");
  });
});

describe("T-L1 at the transport: only the canonical host is real traffic", () => {
  const jsdomOf = (): { reconfigure: (settings: { url: string }) => void } => {
    const instance = (globalThis as { jsdom?: { reconfigure: (settings: { url: string }) => void } }).jsdom;
    if (!instance) throw new Error("the jsdom instance of the test environment is not exposed");
    return instance;
  };
  afterEach(() => jsdomOf().reconfigure({ url: `${SITE_ORIGIN}/en/` }));

  const landing = contract.is_internal_vectors.landing_hosts;
  for (const { host, expected } of landing.cases) {
    it(`a page view served from ${host} leaves with is_internal=${String(expected)}`, async () => {
      vi.stubEnv("SITE", landing.site);
      jsdomOf().reconfigure({ url: `https://${host}/en/` });
      expect(window.location.hostname).toBe(host);
      await openPage("/en/");
      await advance(4_000);
      transport.assertAllDecoded();
      expect(transport.requests).toHaveLength(1);
      expect(requestProblems(transport.requests, context())).toEqual([]);
      const props = propsOf(transport.requests[0].events[0]);
      expect([props.is_internal, props.$host]).toEqual([expected, host]);
    });
  }
});

describe("T-X1f (landing): the link into the coach app, and E3", () => {
  const handoff = contract.campaign_handoff;
  const startHref = (): string => (document.getElementById("start") as HTMLAnchorElement).href;

  it("default visit: the link built for `hero_start` equals the contract's example", async () => {
    expect(handoff.example.cta_id).toBe("hero_start");
    await openPage(`/en/${handoff.example.incoming_search}`);
    expect(startHref()).toBe(handoff.example.href);
  });

  it("a visit with `?utm_source=partner`: the link keeps `partner` and equals the contract's vector; E3 carries the cta id", async () => {
    const vector = handoff.example_incoming_campaign;
    expect([vector.cta_id, vector.incoming_search]).toEqual(["hero_start", "?utm_source=partner"]);
    await openPage(`/en/${vector.incoming_search}`);
    expect(startHref()).toBe(vector.href);
    expect(Object.fromEntries(new URL(startHref()).searchParams)).toEqual(vector.expected_on_signup_started);
    click("label");
    await advance(4_000);
    transport.assertAllDecoded();
    expect(requestProblems(transport.requests, context())).toEqual([]);
    const events = transport.requests.flatMap((r) => r.events);
    const clicked = events.filter((e) => e.event === "cta_clicked").map(propsOf);
    expect(clicked.map((p) => [p.cta_id, p.destination, p.lang])).toEqual([["hero_start", "coach_app", "en"]]);
    // The click event carries no campaign tag; the page view carries the incoming one.
    expect(Object.keys(clicked[0]).filter((k) => /utm_|landing_cta/.test(k))).toEqual([]);
    expect(events.filter((e) => e.event === "$pageview").map((e) => propsOf(e).utm_source)).toEqual(["partner"]);
  });

  it("the link is built without analytics too: no key, no request, the same link", async () => {
    vi.stubEnv("PUBLIC_POSTHOG_KEY", "");
    await openPage(`/en/${handoff.example_incoming_campaign.incoming_search}`);
    click("label");
    await advance(10_000);
    expect(startHref()).toBe(handoff.example_incoming_campaign.href);
    expect(transport.requests).toEqual([]);
  });
});

describe("a visitor the SDK does not capture (ADR D5: the outcome is reported, the reason is not decided)", () => {
  // The SDK refuses every capture of a visitor with Do-Not-Track (`respect_dnt`) and of a browser it takes for a
  // bot: a crawler's user agent, or `navigator.webdriver`. The seam sees `not_accepted` and reports it once per page
  // load, as ADR D5 requires. On a public site that is one report per page load of every such visitor (TD-056).
  const refused: [string, () => void][] = [
    ["Do-Not-Track", () => Object.defineProperty(window.navigator, "doNotTrack", { configurable: true, value: "1" })],
    ["an automated browser (`navigator.webdriver`)", () => Object.defineProperty(window.navigator, "webdriver", { configurable: true, value: true })],
    ["a crawler's user agent", () => Object.defineProperty(window.navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" })],
  ];
  afterEach(() => {
    for (const key of ["doNotTrack", "webdriver", "userAgent"]) Reflect.deleteProperty(window.navigator, key);
  });

  for (const [name, arrange] of refused) {
    it(`${name}: no request at all, and \`capture_not_accepted\` is reported once for the page load`, async () => {
      arrange();
      await openPage();
      click("label");
      click("pricing");
      await advance(10_000);
      closePage();
      await settle(8);
      await transport.settled();
      expect(transport.requests).toEqual([]);
      expect(storageDump()).toBe(EMPTY_STORAGE);
      expect(sentry.captureException).not.toHaveBeenCalled();
      expect(sentry.captureMessage.mock.calls.map((call) => (call[1] as { tags: Record<string, string> }).tags)).toEqual([{ area: "analytics", analytics_op: "capture", analytics_code: "capture_not_accepted" }]);
    });
  }
});

describe("T-P1e: the check can fail", () => {
  it("a page that preloads an SDK config with another capture path does not pass it", async () => {
    Object.assign(window, { _POSTHOG_REMOTE_CONFIG: { [TEST_KEY]: { config: { analytics: { endpoint: "/i/v0/e/" } }, siteApps: [] } } });
    await openPage();
    click("label");
    await advanceInSteps(10_000, 1_000);
    transport.assertAllDecoded();
    const problems = requestProblems(transport.requests, context());
    expect(transport.requests.length).toBeGreaterThanOrEqual(1);
    expect(problems.length).toBeGreaterThanOrEqual(1);
    expect(problems.every((p) => p.includes("path /i/v0/e/"))).toBe(true);
  });

  it("the checker reports a request to another host, another path, another method, an unlisted URL key and a value outside its bound", () => {
    const ok: SentRequest = {
      via: "fetch",
      method: "POST",
      url: `${TEST_HOST}/e/?_=1797163200000&ver=${INSTALLED_SDK_VERSION}&compression=gzip-js`,
      origin: TEST_HOST,
      path: "/e/",
      query: { _: "1797163200000", ver: INSTALLED_SDK_VERSION, compression: "gzip-js" },
      events: [{ event: "placeholder" }],
      decoded: true,
    };
    const problemsOf = (change: Partial<SentRequest>) => envelopeProblems({ ...ok, ...change }, TEST_HOST).join("; ");
    expect(problemsOf({})).toBe("");
    expect(problemsOf({ origin: "https://eu.example.invalid" })).toContain("host https://eu.example.invalid");
    expect(problemsOf({ path: "/flags/" })).toContain("path /flags/");
    expect(problemsOf({ method: "GET" })).toContain("method GET");
    expect(problemsOf({ query: { ...ok.query, ip: "1" } })).toContain("URL key ip is not an entry");
    expect(problemsOf({ query: { ...ok.query, _: "01797163200000" } })).toContain("URL key _ =");
    expect(problemsOf({ query: { ...ok.query, _: "8640000000000001" } })).toContain("URL key _ =");
    expect(problemsOf({ query: { ...ok.query, _: "946684800000" } })).toBe("");
    expect(problemsOf({ query: { ...ok.query, _: "-1" } })).toBe("");
    expect(problemsOf({ query: { ...ok.query, retry_count: "11" } })).toContain("URL key retry_count");
    expect(problemsOf({ query: { ...ok.query, retry_count: "0" } })).toContain("URL key retry_count");
    expect(problemsOf({ query: { ...ok.query, retry_count: "10" } })).toBe("");
    expect(problemsOf({ query: { ...ok.query, compression: "base64" } })).toContain("URL key compression");
    expect(problemsOf({ query: { ...ok.query, ver: "9.9.9" } })).toContain("URL key ver");
    expect(problemsOf({ query: { ver: INSTALLED_SDK_VERSION, compression: "gzip-js" } })).toContain("URL key _ is missing");
    expect(problemsOf({ url: `${ok.url}#qa` })).toContain("fragment");
    expect(problemsOf({ decoded: false })).toContain("could not be decoded");
    expect(problemsOf({ events: [] })).toContain("holds no event");
  });

  it("the checker reports an event with an unlisted key, a raw path, a marker value, a person bag and a value of another build", () => {
    const base = {
      event: "$pageview",
      uuid: "0f8fad5b-d9cb-469f-a165-70867728950e",
      timestamp: "2026-12-13T12:00:00.000Z",
      properties: { token: TEST_KEY, distinct_id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", ...STANDARD_OF_THIS_BUILD, route: "/en/", lang: "en", referrer_domain: "direct" },
    };
    const request = (event: Record<string, unknown>): SentRequest => ({
      via: "fetch",
      method: "POST",
      url: `${TEST_HOST}/e/?_=1&ver=${INSTALLED_SDK_VERSION}&compression=gzip-js`,
      origin: TEST_HOST,
      path: "/e/",
      query: { _: "1", ver: INSTALLED_SDK_VERSION, compression: "gzip-js" },
      events: [event],
      decoded: true,
    });
    const problemsOf = (properties: Record<string, unknown>, top: Record<string, unknown> = {}) =>
      requestProblems([request({ ...base, ...top, properties: { ...base.properties, ...properties } })], context()).join("; ");
    expect(problemsOf({})).toBe("");
    expect(problemsOf({ $unknown: "x" })).toContain("property key $unknown is not on the allow-list");
    expect(problemsOf({ title: "qa-name" })).toContain("property key title");
    expect(problemsOf({ $session_entry_url: `${SITE_ORIGIN}/en/` })).toContain("property key $session_entry_url");
    expect(problemsOf({ $pathname: "/clients/qa-name" })).toContain("$pathname");
    expect(problemsOf({ route: "/clients/qa-name" })).toContain("route");
    expect(problemsOf({ $current_url: `${window.location.origin}/en/?x=1` })).toContain("$current_url");
    expect(problemsOf({ $referrer: "https://referrer.example.net/path" })).toContain("$referrer");
    expect(problemsOf({ referrer_domain: "https://referrer.example.net" })).toContain("referrer_domain");
    expect(problemsOf({ platform: "web" })).toContain("standard property platform");
    expect(problemsOf({ app_version: "abc12345" })).toContain("standard property app_version");
    expect(problemsOf({ distinct_id: "qa-name" })).toContain("distinct_id");
    expect(problemsOf({ token: "phc_other" })).toContain("token");
    expect(problemsOf({ utm_source: "Landing" })).toContain("utm_source");
    expect(problemsOf({ landing_cta: "hero_start" })).toContain("property key landing_cta");
    expect(problemsOf({ $set: { email: "qa@example.invalid" } })).toContain("property key $set");
    expect(problemsOf({}, { $set: { email: "qa@example.invalid" } })).toContain("top-level key $set");
    expect(problemsOf({}, { $set_once: {} })).toContain("top-level key $set_once");
    expect(problemsOf({}, { library: "web" })).toContain("top-level key library");
    expect(problemsOf({}, { event: "$identify" })).toContain("not a landing event of the contract");
    expect(problemsOf({}, { event: "signup_started" })).toContain("not a landing event of the contract");
    const { timestamp: _unused, ...noTime } = base;
    void _unused;
    const problemsWithoutTime = (top: Record<string, unknown>) => requestProblems([request({ ...noTime, ...top })], context()).join("; ");
    expect(problemsWithoutTime({})).toContain("neither timestamp nor offset");
    expect(problemsWithoutTime({ offset: 12 })).toBe("");
    expect(problemsWithoutTime({ offset: -1 })).toContain("offset -1");
    const missing = { ...base.properties } as Record<string, unknown>;
    delete missing.is_internal;
    delete missing.route;
    const withMissing = requestProblems([request({ ...base, properties: missing })], context()).join("; ");
    expect(withMissing).toContain("missing is_internal");
    expect(withMissing).toContain("missing required route");
  });
});

// ---- V1 (TD-052): the `_` rule ------------------------------------------------------------

const UNDERSCORE = contract.sdk_properties.sdk_endpoints.request_envelope.url_query._;
/** The rule the reviewed contract held: thirteen digits. Used only to show that the values asserted below are
 *  values that rule rejected. */
const OLD_THIRTEEN_DIGIT_RULE = /^[0-9]{13}$/;

function underscoreProblems(value: string, extra: Record<string, string> = {}): string[] {
  const request: SentRequest = {
    via: "fetch",
    method: "POST",
    url: `${TEST_HOST}/e/?_=${encodeURIComponent(value)}&ver=${INSTALLED_SDK_VERSION}&compression=gzip-js`,
    origin: TEST_HOST,
    path: "/e/",
    query: { _: value, ver: INSTALLED_SDK_VERSION, compression: "gzip-js", ...extra },
    events: [{ event: "placeholder" }],
    decoded: true,
  };
  return envelopeProblems(request, TEST_HOST).filter((problem) => problem.startsWith("URL key _"));
}

describe("V1 (TD-052): the URL parameter `_` is any valid Date time value, as a closed decimal integer", () => {
  it("the bound in the vendored contract is the full range of the value's type: a JS Date time value", () => {
    expect(UNDERSCORE.type).toBe("integer");
    // The largest and smallest time values a Date can hold; one millisecond beyond either is not a date.
    expect(new Date(UNDERSCORE.max).getTime()).toBe(8_640_000_000_000_000);
    expect(new Date(UNDERSCORE.min).getTime()).toBe(-8_640_000_000_000_000);
    expect(Number.isNaN(new Date(UNDERSCORE.max + 1).getTime())).toBe(true);
    expect(Number.isNaN(new Date(UNDERSCORE.min - 1).getTime())).toBe(true);
    expect(Number.isSafeInteger(UNDERSCORE.max) && Number.isSafeInteger(UNDERSCORE.min)).toBe(true);
    // The lexical form is anchored and closed: no wildcard, no alternative that accepts arbitrary text.
    expect(UNDERSCORE.lexical.startsWith("^") && UNDERSCORE.lexical.endsWith("$")).toBe(true);
    expect(UNDERSCORE.lexical).not.toMatch(/\.\*|\.\+|\\S|\\w|\[\^/);
  });

  it("boundaries: both ends of the range, zero, a negative value, and 12, 13 and 14 digits are inside the rule", () => {
    const valid = [
      String(UNDERSCORE.max), // 8640000000000000
      String(UNDERSCORE.min), // -8640000000000000
      "0",
      "-1",
      "1",
      "946684800000", // 12 digits: 2000-01-01
      "999999999999", // 12 digits: the last millisecond before 2001-09-09T01:46:40Z
      "1000000000000", // 13 digits: the first value the old rule accepted
      "1797163200000", // 13 digits: 2026-12-13
      "9999999999999", // 13 digits: the last value the old rule accepted
      "10000000000000", // 14 digits: 2286-11-20
      "-946684800000",
    ];
    for (const value of valid) {
      expect(String(new Date(Number(value)).getTime()), value).toBe(value); // each is a Date time value, written as the SDK writes it
      expect(underscoreProblems(value), value).toEqual([]);
    }
    expect(valid.filter((value) => !OLD_THIRTEEN_DIGIT_RULE.test(value)).length).toBe(9);
  });

  it("invalid values are outside the rule: not decimal, a sign or leading zero the rule does not allow, empty, a fraction, outside the range", () => {
    const invalid = [
      "abc", "0x10", "1e3", "12a", "NaN", "Infinity", "١٢٣", // not decimal
      "+1", "--1", "-", "1-", // a sign the rule does not allow
      "-0", "00", "01", "-01", "0946684800000", // a leading zero, a negative zero
      "", " ", " 1", "1 ", "1\n", // empty, or padded
      "1.5", "1.0", "1,5", ".5", // a fraction
      "8640000000000001", "-8640000000000001", "9999999999999999", "10000000000000000", "-99999999999999999", // outside the range
    ];
    for (const value of invalid) expect(underscoreProblems(value), JSON.stringify(value)).toEqual([`URL key _ = ${JSON.stringify(value)}`]);
  });

  it("the same rule holds on a request that is a retry: `retry_count` beside it changes nothing", () => {
    expect(underscoreProblems("946684800000", { retry_count: "1" })).toEqual([]);
    expect(underscoreProblems("-1", { retry_count: "10" })).toEqual([]);
    expect(underscoreProblems("0946684800000", { retry_count: "1" })).toHaveLength(1);
    expect(underscoreProblems("8640000000000001", { retry_count: "3" })).toHaveLength(1);
  });

  const CLOCKS = [
    { name: "2000-01-01 (12 digits: before 2001-09-09, the case the reviewed rule rejected)", now: 946_684_800_000, shape: /^[0-9]{12}$/, oldRuleAccepts: false },
    { name: "1970-01-01T00:00:10Z (5 or 6 digits)", now: 10_000, shape: /^[0-9]{5,6}$/, oldRuleAccepts: false },
    { name: "2286-11-21 (14 digits)", now: 10_000_050_000_000, shape: /^[0-9]{14}$/, oldRuleAccepts: false },
    { name: "2026-12-13 (13 digits, an ordinary clock)", now: NOW.getTime(), shape: /^[0-9]{13}$/, oldRuleAccepts: true },
  ];
  for (const clock of CLOCKS) {
    it(`real SDK, device clock at ${clock.name}: the first send, the retry and the unload send are inside the contract`, async () => {
      vi.setSystemTime(clock.now);
      // Every first attempt fails with a retriable status; the retry succeeds.
      transport.respond((request) => ("retry_count" in request.query ? { status: 200 } : { status: 503 }));
      await openPage();
      await advanceInSteps(20_000, 1_000);
      const whileOpen = transport.requests.length;
      // From here on every request fails, so requests wait for a retry when the page is closed.
      transport.respond(() => ({ status: 503 }));
      click("label");
      // The batch leaves within 3 s and fails; its first retry is due at most 3.75 s later and the SDK looks at its
      // retry queue every 3 s. After 14 s that retry has run, whatever the SDK's random backoff was.
      await advanceInSteps(14_000, 1_000);
      // One more event, captured just before the page is closed: it is still in the batch queue, never sent.
      click("pricing");
      closePage();
      await settle(8);
      await transport.settled();

      transport.assertAllDecoded();
      const requests = transport.requests;
      const first = requests.filter((r) => !("retry_count" in r.query) && r.via !== "beacon");
      const retries = requests.filter((r) => "retry_count" in r.query && r.via !== "beacon");
      const unload = requests.slice(whileOpen).filter((r) => r.via === "beacon");
      // Each of the three kinds of send was made, so each assertion below is made on requests that exist.
      expect(first.length).toBeGreaterThanOrEqual(1);
      expect(retries.length).toBeGreaterThanOrEqual(1);
      expect(unload.length).toBeGreaterThanOrEqual(2);

      // The first page view: its first send failed and its retry succeeded. The retry repeats the DECODED payload
      // of the first send (V3: not the wire bytes, not the whole URL, whose `_` is rebuilt at each send).
      const firstSend = requests[0];
      expect(firstSend.events.map((e) => e.event)).toEqual(["$pageview"]);
      const itsRetry = retries.find((r) => uuidsOf(r).join() === uuidsOf(firstSend).join());
      expect(itsRetry, "the first page view was sent again after the 503").toBeDefined();
      expect((itsRetry as SentRequest).events).toEqual(firstSend.events);
      expect(retryCount(itsRetry as SentRequest)).toBe(1);

      // The unload sends are of two kinds, told apart by their DECODED payload (V3).
      // (a) A retry flushed at unload: it keeps the retry metadata of its previous send, and its decoded events
      //     are those of a request that failed while the page was open.
      const retryFlushed = unload.filter((r) => "retry_count" in r.query);
      expect(retryFlushed.length).toBeGreaterThanOrEqual(1);
      const failedWhileOpen = requests.slice(whileOpen).filter((r) => r.via !== "beacon");
      expect(failedWhileOpen.length).toBeGreaterThanOrEqual(2);
      for (const flushed of retryFlushed) {
        const original = failedWhileOpen.find((r) => !("retry_count" in r.query) && uuidsOf(r).join() === uuidsOf(flushed).join());
        expect(original, "a retry flushed at unload repeats a request that was sent before").toBeDefined();
        expect(flushed.events).toEqual((original as SentRequest).events);
        expect(flushed.events.map((e) => [e.event, propsOf(e).cta_id])).toEqual([["cta_clicked", "hero_start"]]);
        expect(retryCount(flushed)).toBeGreaterThanOrEqual(1);
      }
      // (b) The batch that was still queued: sent once, at unload, with no retry metadata; its event is in no
      //     earlier request.
      const queuedBatch = unload.filter((r) => !("retry_count" in r.query));
      expect(queuedBatch).toHaveLength(1);
      expect(queuedBatch[0].events.map((e) => [e.event, propsOf(e).cta_id])).toEqual([["cta_clicked", "hero_pricing"]]);
      const earlier = requests.filter((r) => r !== queuedBatch[0]).flatMap(uuidsOf);
      expect(earlier).not.toContain(uuidsOf(queuedBatch[0])[0]);

      // Every request, of every kind, is inside the contract ...
      expect(requestProblems(requests, context())).toEqual([]);
      for (const request of requests) {
        // ... its `_` has the shape of this clock, written by the SDK as it is ...
        expect(request.query._, `${request.via} ${request.url}`).toMatch(clock.shape);
        expect(Number(request.query._)).toBeGreaterThanOrEqual(clock.now);
        expect(Number(request.query._)).toBeLessThan(clock.now + 120_000);
        // ... and, for the early and late clocks, is a value the thirteen-digit rule rejected: under that rule
        // this test fails on every request.
        expect(OLD_THIRTEEN_DIGIT_RULE.test(request.query._)).toBe(clock.oldRuleAccepts);
      }
      for (const request of requests) {
        const text = requestText(request).toLowerCase();
        for (const marker of MARKERS) expect(text, `${request.via} request holds ${marker}`).not.toContain(marker);
      }
    });
  }
});
