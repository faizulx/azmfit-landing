// T-P2c (ADR-0001 D4, evidence catalogue; finding P2 of the first review): what
// reaches Sentry from the analytics module of the landing site is a constant
// message and tags from closed lists. Nothing of a caught error is forwarded.
//
// An error that carries markers in its message, name, stack, cause and own
// properties is thrown on every caller path of this site: by each SDK method the
// seam calls, inside the event guard, and by the step that tags the links.
// Everything passed to the Sentry double is then searched for the markers. The
// functions under test are the real ones (seam, guard, report); only the SDK and
// Sentry are doubles.
//
// The second half is type-level (checked by `npm run typecheck`): the report
// function accepts no exception and no string.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type SdkMethod = "init" | "capture";
const h = vi.hoisted(() => ({
  sentry: [] as { fn: string; args: unknown[] }[],
  sentryFails: undefined as (() => never) | undefined,
  sdk: { fail: {} as Record<string, (() => unknown) | undefined>, calls: [] as string[], options: undefined as unknown },
}));

vi.mock("posthog-js", () => {
  const method = (name: string, ok: (...args: unknown[]) => unknown) => (...args: unknown[]) => {
    h.sdk.calls.push(name);
    if (name === "init") h.sdk.options = args[1];
    const fail = h.sdk.fail[name];
    return fail ? fail() : ok(...args);
  };
  return {
    default: {
      init: method("init", () => undefined),
      capture: method("capture", (event) => ({ event })),
    },
  };
});

import contract from "./taxonomy.contract.json";
import type { AnalyticsCode, AnalyticsDetail, AnalyticsOp, reportAnalyticsError } from "./report";

const REPORTING = contract.error_reporting;
const MARKERS = ["qa-marker", "example.invalid", "qa-name", "qa@", "clients/"];
const MARKER_URL = "https://example.invalid/clients/qa-name?email=qa@example.invalid";

/** An error with a marker in every place a careless report would read. */
function markerError(name = "qa-marker-name"): Error {
  const error = new Error(`qa-marker-message ${MARKER_URL}`, { cause: new Error(`qa-marker-cause ${MARKER_URL}`) });
  error.name = name;
  error.stack = `qa-marker-stack\n    at ${MARKER_URL}:1:1`;
  Object.assign(error, {
    code: "qa-marker-code",
    details: `qa-marker-details ${MARKER_URL}`,
    hint: "qa-marker-hint",
    detail: "qa-marker-own",
    status: "qa-marker-status",
    toJSON: () => ({ leaked: "qa-marker-json" }),
  });
  error.toString = () => `qa-marker-tostring ${MARKER_URL}`;
  return error;
}
const throwing = (error: unknown) => (): never => {
  throw error;
};

/** A Sentry double that records a call to ANY of its functions, so a call to another one than `captureMessage` is seen. */
function sentryDouble(): NonNullable<Window["Sentry"]> {
  const record =
    (fn: string) =>
    (...args: unknown[]) => {
      if (h.sentryFails) h.sentryFails();
      h.sentry.push({ fn, args });
    };
  return Object.assign(Object.create(null) as NonNullable<Window["Sentry"]>, {
    captureMessage: record("captureMessage"),
    captureException: record("captureException"),
    captureEvent: record("captureEvent"),
    addBreadcrumb: record("addBreadcrumb"),
    setTag: record("setTag"),
    setTags: record("setTags"),
    setExtra: record("setExtra"),
    setContext: record("setContext"),
    withScope: record("withScope"),
  });
}

/** Everything that was passed to any function of the Sentry double, as text. */
function sentText(): string {
  const seen = new WeakSet<object>();
  // Errors do not serialise their message or stack through JSON, so read those fields explicitly.
  const reveal = (_key: string, value: unknown): unknown => {
    if (value instanceof Error) {
      return { ...value, name: value.name, message: value.message, stack: value.stack, cause: value.cause, text: String(value) };
    }
    if (typeof value === "object" && value !== null) {
      if (seen.has(value)) return "[seen]";
      seen.add(value);
    }
    return typeof value === "function" ? "[function]" : value;
  };
  return JSON.stringify(h.sentry, reveal);
}
/** The (op, code, detail) of each report, in order. */
function reports(): [string, string, string | undefined][] {
  return h.sentry.map(({ args }) => {
    const tags = (args[1] as { tags: Record<string, string> }).tags;
    return [tags.analytics_op, tags.analytics_code, tags.analytics_detail];
  });
}
/** Every call to Sentry is the constant message with tags from the closed lists, and no marker. */
function assertClosed(): void {
  for (const { fn, args } of h.sentry) {
    expect(fn).toBe("captureMessage");
    expect(args).toHaveLength(2);
    expect(args[0]).toBe(REPORTING.message);
    const options = args[1] as { tags: Record<string, string>; fingerprint: string[] };
    expect(Object.keys(options).sort()).toEqual(["fingerprint", "tags"]);
    const { area, analytics_op: op, analytics_code: code, analytics_detail: detail, ...rest } = options.tags;
    expect(rest).toEqual({});
    expect(REPORTING.tags.area).toContain(area);
    expect(REPORTING.ops).toContain(op);
    expect(REPORTING.codes).toContain(code);
    if (detail !== undefined) expect(detail).toMatch(/^(err_[a-z]+|[a-z_$]+(\.[a-z_$]+)?)$/);
    expect(options.fingerprint).toEqual([REPORTING.message, op, code, ...(detail === undefined ? [] : [detail])]);
  }
  const text = sentText();
  for (const marker of MARKERS) expect(text, marker).not.toContain(marker);
}

/** A fresh page load: new module instances of the seam and the report. */
async function pageLoad() {
  vi.resetModules();
  const seam = await import("./client");
  const report = await import("./report");
  return { seam, report };
}
type Seam = Awaited<ReturnType<typeof pageLoad>>["seam"];
const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

let disposers: (() => void)[] = [];
const start = (seam: Seam): void => {
  disposers.push(seam.initLandingAnalytics(window));
};
const clickCta = (): boolean => (document.getElementById("a") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
/** The guard the seam handed to the SDK double. */
const guardOf = (): ((event: unknown) => unknown) => (h.sdk.options as { before_send: (event: unknown) => unknown }).before_send;

beforeEach(() => {
  h.sentry.length = 0;
  h.sentryFails = undefined;
  h.sdk.fail = {};
  h.sdk.calls.length = 0;
  h.sdk.options = undefined;
  window.Sentry = sentryDouble();
  window.history.replaceState({}, "", "/en/");
  document.documentElement.lang = "en";
  document.body.innerHTML = '<a id="a" data-cta="hero_start" data-cta-destination="coach_app" href="#x">x</a>';
});
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("T-P2c: an SDK method that throws (every method the seam calls)", () => {
  const callers: [SdkMethod, AnalyticsOp, (seam: Seam) => unknown][] = [
    ["init", "init", (seam) => start(seam)],
    ["capture", "capture", (seam) => seam.capturePageview(window)],
    ["capture", "capture", () => clickCta()],
  ];

  it("the list covers every SDK method of the contract", () => {
    const landing = contract.sdk_properties.sdk_config.landing;
    const covered = new Set(callers.map(([method]) => method));
    expect([...covered].sort()).toEqual([...landing.sdk_methods_called_by_the_seam, ...landing.sdk_read_only_methods_called_by_the_seam].sort());
  });

  for (const [method, op, call] of callers) {
    it(`${method} (${op}): the caller sees no exception; one report, \`sdk_threw\`, no marker`, async () => {
      const { seam } = await pageLoad();
      if (method !== "init") start(seam);
      h.sdk.fail[method] = throwing(markerError());
      expect(() => call(seam)).not.toThrow();
      expect(h.sdk.calls).toContain(method);
      expect(reports()).toEqual([[op, "sdk_threw", undefined]]);
      assertClosed();
    });
  }

  it("the detail names the error class only when it is on the closed list", async () => {
    const { seam } = await pageLoad();
    start(seam);
    h.sdk.fail.capture = throwing(Object.assign(new TypeError(`qa-marker-message ${MARKER_URL}`), { detail: "qa-marker-own" }));
    expect(seam.capturePageview(window)).toBe("failed");
    h.sdk.fail.capture = throwing(markerError("QuotaExceededError"));
    expect(seam.capturePageview(window)).toBe("failed");
    expect(reports()).toEqual([
      ["capture", "sdk_threw", "err_typeerror"],
      ["capture", "sdk_threw", "err_quotaexceedederror"],
    ]);
    assertClosed();
  });

  it("values that are not errors, and errors that fight back, are handled the same way", async () => {
    const hostile: unknown[] = [
      `qa-marker-string ${MARKER_URL}`,
      { toString: () => "qa-marker-tostring", message: "qa-marker-message", name: "qa-marker-name" },
      Object.defineProperty(new Error("qa-marker-message"), "name", { get: throwing(new Error("qa-marker-getter")) }),
      new Proxy({}, { get: throwing(new Error("qa-marker-proxy")), has: throwing(new Error("qa-marker-proxy")) }),
      null,
      undefined,
      42,
      ["qa-marker-array"],
    ];
    for (const value of hostile) {
      h.sentry.length = 0;
      const { seam } = await pageLoad();
      start(seam);
      h.sdk.fail.capture = throwing(value);
      expect(() => seam.capturePageview(window)).not.toThrow();
      expect(reports()).toEqual([["capture", "sdk_threw", undefined]]);
      assertClosed();
    }
  });

  it("a call that returns a rejecting promise: handled, reported as `sdk_rejected`, no marker", async () => {
    // The browser SDK's methods are synchronous, so the seam passes no promise on. The shared
    // helper still handles one (the same helper contract in the three repos), and that is asserted here.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const { report } = await pageLoad();
      expect(report.callSdk("capture", () => Promise.reject(markerError())).ok).toBe(true);
      await flush();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(reports()).toEqual([["capture", "sdk_rejected", undefined]]);
      expect(unhandled).toEqual([]);
      assertClosed();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("T-P2c: a failure inside the module's own steps", () => {
  it("an event on which the guard throws: dropped, `guard_failed`, nothing of the error", async () => {
    const { seam } = await pageLoad();
    start(seam);
    const hostile = { event: "$pageview", uuid: "0f8fad5b-d9cb-469f-a165-70867728950e", timestamp: new Date() };
    Object.defineProperty(hostile, "properties", { get: throwing(markerError()) });
    expect(guardOf()(hostile)).toBeNull();
    expect(reports()).toEqual([["before_send", "guard_failed", undefined]]);
    assertClosed();
  });

  it("an event with marker values in every field the guard reports on: the report names the field, never the value", async () => {
    const { seam } = await pageLoad();
    start(seam);
    const guard = guardOf();
    const base = { uuid: "0f8fad5b-d9cb-469f-a165-70867728950e", timestamp: new Date() };
    const ok = { token: "phc_test_key", distinct_id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d" };
    expect(guard({ ...base, event: `qa-marker-event ${MARKER_URL}`, properties: ok })).toBeNull();
    expect(guard({ ...base, event: "$pageview", properties: { ...ok, distinct_id: "qa@example.invalid" } })).toBeNull();
    expect(guard({ ...base, event: "$pageview", properties: { ...ok, token: "qa-marker-token" } })).toBeNull();
    expect(guard({ ...base, uuid: "qa-marker-uuid", event: "$pageview", properties: ok })).toBeNull();
    expect(guard({ ...base, timestamp: MARKER_URL, event: "$pageview", properties: ok })).toBeNull();
    expect(guard({ ...base, event: "$pageview", properties: { ...ok, route: "/clients/qa-name", lang: "en", referrer_domain: "direct" } })).toBeNull();
    expect(guard({ ...base, event: "cta_clicked", properties: { ...ok, cta_id: "qa-marker-cta", destination: "coach_app", lang: "en" } })).toBeNull();
    expect(guard({ ...base, event: "$$client_ingestion_warning", properties: { ...ok, $$client_ingestion_warning_message: `qa-marker-warning ${MARKER_URL}` } })).toBeNull();
    expect(reports()).toEqual([
      ["before_send", "unknown_event", undefined],
      ["before_send", "invalid_value", "distinct_id"],
      ["before_send", "invalid_value", "token"],
      ["before_send", "invalid_value", "uuid"],
      ["before_send", "invalid_value", "timestamp"],
      ["before_send", "invalid_value", "$pageview.route"],
      ["before_send", "invalid_value", "cta_clicked.cta_id"],
      ["before_send", "sdk_rate_limited", undefined],
    ]);
    assertClosed();
  });

  it("tagging the links throws a marker error: `unknown`, no detail, analytics still starts", async () => {
    const { seam } = await pageLoad();
    vi.spyOn(document, "querySelectorAll").mockImplementation(throwing(markerError("TypeError")));
    expect(() => start(seam)).not.toThrow();
    expect(reports()).toEqual([["init", "unknown", undefined]]);
    expect(h.sdk.calls).toEqual(["init", "capture"]);
    assertClosed();
  });

  it("reading the page for the standard properties throws: analytics does not start, `unknown`, no marker", async () => {
    const { seam } = await pageLoad();
    const hostile = new Proxy(window, {
      get(target, key) {
        if (key === "location") throw markerError();
        const value: unknown = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    let dispose: () => void = () => undefined;
    expect(() => {
      dispose = seam.initLandingAnalytics(hostile);
    }).not.toThrow();
    disposers.push(dispose);
    expect(h.sdk.calls).toEqual([]);
    // Both steps that read the page failed: tagging the links, then deriving the standard properties.
    expect(reports()).toEqual([
      ["init", "unknown", undefined],
      ["standard_props", "unknown", undefined],
    ]);
    assertClosed();
  });

  it("a key without a host, and a capture the SDK does not accept: a code each, nothing else", async () => {
    vi.stubEnv("PUBLIC_POSTHOG_HOST", "");
    let page = await pageLoad();
    start(page.seam);
    expect(reports()).toEqual([["config", "config_host_missing", undefined]]);
    vi.unstubAllEnvs();
    h.sentry.length = 0;
    page = await pageLoad();
    start(page.seam);
    h.sdk.fail.capture = () => undefined;
    expect(page.seam.capturePageview(window)).toBe("not_accepted");
    clickCta();
    expect(reports()).toEqual([["capture", "capture_not_accepted", undefined]]);
    assertClosed();
  });
});

describe("T-P2c: the report function itself", () => {
  // Types are erased at runtime. These calls pass what the types forbid, the way untyped code could.
  type Loose = (op: unknown, code: unknown, detail?: unknown) => void;

  it("an op or a code that is not on the list is not sent at all", async () => {
    const { report } = await pageLoad();
    const loose = report.reportAnalyticsError as Loose;
    loose("qa-marker-op", "sdk_threw");
    loose("capture", "qa-marker-code");
    loose(markerError(), markerError());
    loose("capture", `sdk_threw ${MARKER_URL}`);
    expect(h.sentry).toEqual([]);
  });

  it("a detail that is not one of this site's forms is left out; the report is still sent", async () => {
    const { report } = await pageLoad();
    const loose = report.reportAnalyticsError as Loose;
    // `db_42501` has the contract's fourth form (a database error code). This site has no database
    // and no producer of that form, so it is left out here too.
    const details: unknown[] = [`qa-marker-detail ${MARKER_URL}`, markerError(), { toString: () => "qa-marker" }, "db_qa-marker", "err_qa-marker", "cta_clicked.qa-marker", "qa-name", 42, "db_42501", "signup_started", "$pageview.landing_cta"];
    const ops = REPORTING.ops;
    details.forEach((detail, i) => loose(ops[i], "unknown", detail));
    expect(reports()).toEqual(details.map((_, i) => [ops[i], "unknown", undefined]));
    assertClosed();
  });

  it("the detail forms of this site pass", async () => {
    const { report } = await pageLoad();
    const loose = report.reportAnalyticsError as Loose;
    const forms = ["cta_clicked", "$pageview", "$pageview.route", "$pageview.utm_source", "cta_clicked.cta_id", "distinct_id", "timestamp", "$session_id", "err_typeerror", "err_datacloneerror"];
    for (const detail of forms) loose("capture", "unknown", detail);
    expect(reports().map(([, , detail]) => detail)).toEqual(forms);
    assertClosed();
  });

  it("the detail builders return nothing for a value that is not on their list", async () => {
    const { report } = await pageLoad();
    expect(report.eventDetail("qa-marker-event")).toBeUndefined();
    expect(report.eventDetail(markerError())).toBeUndefined();
    expect(report.eventDetail("signup_started")).toBeUndefined();
    expect(report.propertyDetail("cta_clicked", "qa-marker-prop")).toBeUndefined();
    expect(report.propertyDetail("qa-marker-event", "lang")).toBeUndefined();
    expect(report.propertyDetail("cta_clicked", markerError())).toBeUndefined();
    expect(report.sdkKeyDetail("qa-marker-key")).toBeUndefined();
    expect(report.sdkKeyDetail("$set")).toBeUndefined();
    expect(report.errorNameDetail(markerError())).toBeUndefined();
    expect(report.errorNameDetail("TypeError")).toBeUndefined();
    expect(report.errorNameDetail(Object.defineProperty({}, "name", { get: throwing(markerError()) }))).toBeUndefined();
    expect(report.eventDetail("cta_clicked")).toBe("cta_clicked");
    expect(report.propertyDetail("$pageview", "route")).toBe("$pageview.route");
    expect(report.sdkKeyDetail("distinct_id")).toBe("distinct_id");
    expect(report.errorNameDetail(new RangeError("qa-marker-message"))).toBe("err_rangeerror");
  });

  it("the same failure is reported once per page load, and again on the next page load", async () => {
    let { report } = await pageLoad();
    for (let i = 0; i < 5; i += 1) report.reportAnalyticsError("capture", "sdk_threw");
    expect(reports()).toEqual([["capture", "sdk_threw", undefined]]);
    ({ report } = await pageLoad());
    report.reportAnalyticsError("capture", "sdk_threw");
    expect(reports()).toHaveLength(2);
  });

  it(`at most ${REPORTING.max_reports_per_run} reports per page load; the cap itself is reported once`, async () => {
    const { report } = await pageLoad();
    expect(report.MAX_REPORTS_PER_RUN).toBe(REPORTING.max_reports_per_run);
    const loose = report.reportAnalyticsError as Loose;
    let sent = 0;
    for (const op of REPORTING.ops) for (const code of REPORTING.codes.slice(0, 3)) {
      loose(op, code);
      sent += 1;
    }
    expect(sent).toBeGreaterThan(REPORTING.max_reports_per_run + 5);
    const all = reports();
    expect(all).toHaveLength(REPORTING.max_reports_per_run + 1);
    expect(all.filter(([, code]) => code === "report_cap_reached")).toHaveLength(1);
    expect(all[all.length - 1][1]).toBe("report_cap_reached");
    assertClosed();
  });

  it("a Sentry that throws, and a page without Sentry, do not reach the caller", async () => {
    const { report } = await pageLoad();
    h.sentryFails = throwing(markerError());
    expect(() => report.reportAnalyticsError("capture", "sdk_threw")).not.toThrow();
    expect(report.callSdk("capture", throwing(markerError()))).toEqual({ ok: false });
    expect(report.runSafely("init", throwing(markerError()))).toEqual({ ok: false });
    h.sentryFails = undefined;
    window.Sentry = undefined;
    expect(() => report.reportAnalyticsError("init", "unknown")).not.toThrow();
    expect(h.sentry).toEqual([]);
  });

  it("the lists equal the contract's", async () => {
    const { report } = await pageLoad();
    expect([...report.ANALYTICS_OPS]).toEqual(REPORTING.ops);
    expect([...report.ANALYTICS_CODES]).toEqual(REPORTING.codes);
    expect([...report.ERROR_NAMES]).toEqual(REPORTING.error_names);
    expect(report.REPORT_MESSAGE).toBe(REPORTING.message);
    expect([report.REPORT_AREA]).toEqual(REPORTING.tags.area);
    expect(REPORTING.detail_forms).toHaveLength(5);
  });
});

// ---- type level ------------------------------------------------------------------------
type ReportArgs = Parameters<typeof reportAnalyticsError>;
type Compiles<Actual, Expected> = [Actual] extends [Expected] ? "compiles" : "does not compile";

const OP_IS_THE_CLOSED_LIST: Compiles<ReportArgs[0], AnalyticsOp> = "compiles";
const CODE_IS_THE_CLOSED_LIST: Compiles<ReportArgs[1], AnalyticsCode> = "compiles";
const DETAIL_IS_BRANDED: Compiles<ReportArgs[2], AnalyticsDetail | undefined> = "compiles";
const STRING_AS_OP: Compiles<string, ReportArgs[0]> = "does not compile";
const STRING_AS_CODE: Compiles<string, ReportArgs[1]> = "does not compile";
const STRING_AS_DETAIL: Compiles<string, ReportArgs[2]> = "does not compile";
const ERROR_AS_OP: Compiles<Error, ReportArgs[0]> = "does not compile";
const ERROR_AS_CODE: Compiles<Error, ReportArgs[1]> = "does not compile";
const ERROR_AS_DETAIL: Compiles<Error, ReportArgs[2]> = "does not compile";
const UNKNOWN_AS_DETAIL: Compiles<unknown, ReportArgs[2]> = "does not compile";
const A_FOURTH_ARGUMENT: Compiles<4, ReportArgs["length"]> = "does not compile";

describe("T-P2c: the parameter types accept no exception and no string (enforced by typecheck)", () => {
  it("the compile-time facts hold", () => {
    expect({
      OP_IS_THE_CLOSED_LIST,
      CODE_IS_THE_CLOSED_LIST,
      DETAIL_IS_BRANDED,
      STRING_AS_OP,
      STRING_AS_CODE,
      STRING_AS_DETAIL,
      ERROR_AS_OP,
      ERROR_AS_CODE,
      ERROR_AS_DETAIL,
      UNKNOWN_AS_DETAIL,
      A_FOURTH_ARGUMENT,
    }).toEqual({
      OP_IS_THE_CLOSED_LIST: "compiles",
      CODE_IS_THE_CLOSED_LIST: "compiles",
      DETAIL_IS_BRANDED: "compiles",
      STRING_AS_OP: "does not compile",
      STRING_AS_CODE: "does not compile",
      STRING_AS_DETAIL: "does not compile",
      ERROR_AS_OP: "does not compile",
      ERROR_AS_CODE: "does not compile",
      ERROR_AS_DETAIL: "does not compile",
      UNKNOWN_AS_DETAIL: "does not compile",
      A_FOURTH_ARGUMENT: "does not compile",
    });
  });
});
