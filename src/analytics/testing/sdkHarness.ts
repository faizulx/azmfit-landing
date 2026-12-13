// Test harness for the tests that run the REAL posthog-js in jsdom (ADR-0001
// evidence catalogue, level "real SDK").
//
// What it replaces: the network, and optionally browser storage. `fetch`,
// `XMLHttpRequest` and `navigator.sendBeacon` are replaced before the SDK is
// loaded, so nothing leaves the process, and every request the SDK makes is
// recorded with its URL keys and its DECODED body. The SDK itself, its queue,
// its retry logic, its rate limiter and its persistence are the installed
// package.
//
// What a "page load" is here, and what it is not.
//
// `newPage()` ends the page that was loaded before (it dispatches the unload
// event the SDK listens to, so the SDK flushes as it would in a browser),
// resets the module registry and loads posthog-js again. The analytics module
// imported afterwards is a new module graph around a NEW SDK instance. Browser
// storage is kept: a returning profile is a page load that finds the storage of
// an earlier one.
//
// That only works because posthog-js is inlined in vitest.config.ts
// (`server.deps.inline`). Without it the module reset does not reach the
// package, every page load after the first reuses the first SDK instance with
// the first page's guard and transport, and tests pass or fail for reasons that
// have nothing to do with the code under test. `newPage()` therefore throws when
// it is handed an SDK instance it has seen before.
//
// Limits of the model, which a test must not rely on:
// - All page loads share ONE jsdom window. The SDK instance of an earlier page
//   is not destroyed, as a browser would destroy it; it still listens to window
//   events. The harness retires it: a capture on a retired instance is recorded
//   in `capturesAfterUnload` and dropped, and a request that an earlier page's
//   instance still makes through `fetch` or XHR goes to `fromEarlierPages`, not
//   to `requests`. A beacon cannot be attributed to an instance and is always
//   recorded in `requests`.
// - Window-level state the SDK leaves behind (listeners, a patched `history`)
//   accumulates across page loads of one test file.
//
// Two rules for a test file that uses `newPage()`, each learned from a run that
// produced results that meant nothing:
// - Do NOT replace a module of the analytics graph with `vi.mock(path, factory)`.
//   The factory runs once and its result survives the module reset, so every
//   later page load gets the FIRST page's module, bound to an SDK instance that
//   is already retired. To change one function for one page, use `vi.spyOn` on
//   the module object that page imported.
// - Assert `strayActivity(transport)` to be empty at the end of every test. It
//   lists what an ended page still did. A stale module shows up there.
import { gunzipSync } from "node:zlib";
import type { PostHog } from "posthog-js";
import { vi } from "vitest";

/** The ingest host and the project key the tests are configured with (vitest.config.ts, `test.env`). */
export const TEST_HOST: string = import.meta.env.PUBLIC_POSTHOG_HOST ?? "";
export const TEST_KEY: string = import.meta.env.PUBLIC_POSTHOG_KEY ?? "";
export { TEST_APP_VERSION } from "./buildStamp";

export interface SentRequest {
  via: "fetch" | "xhr" | "beacon";
  method: string;
  url: string;
  origin: string;
  path: string;
  /** The URL query, key by key, values as sent. */
  query: Record<string, string>;
  /** The decoded body: one event object per entry (a batch has several). Empty when there is no body. */
  events: Record<string, unknown>[];
  /** False when the body could not be decoded. `events` is then empty, so a search in it finds nothing:
   *  a test must call `assertAllDecoded()` before it concludes that something was NOT sent. */
  decoded: boolean;
}

/** What the transport answers: an HTTP status, or a network failure. */
export type Answer = { status: number } | "reject";
export type Responder = (request: SentRequest, index: number) => Answer;

export interface Transport {
  /** The requests of the current page load and of the page loads of this transport before it, in order. */
  requests: SentRequest[];
  /** Requests made through `fetch` or XHR by the SDK instance of a page that had already ended. */
  fromEarlierPages: SentRequest[];
  /** Event names captured on an SDK instance after its page had ended. Dropped, never sent. */
  capturesAfterUnload: string[];
  /** Change what later requests are answered with. */
  respond: (responder: Responder) => void;
  /** Resolves when every body seen so far is decoded (a beacon body is read asynchronously). */
  settled: () => Promise<void>;
  /** The events of every request so far, in order. */
  events: () => Record<string, unknown>[];
  /** The requests that carry an event with this name. */
  requestsOf: (event: string) => SentRequest[];
  /** Throws when a recorded request has a body that was not decoded. Call before asserting an absence. */
  assertAllDecoded: () => void;
}

function parseEvents(text: string): Record<string, unknown>[] {
  const parsed: unknown = JSON.parse(text);
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null);
}

function decodeText(body: string): Record<string, unknown>[] {
  if (body.startsWith("data=")) {
    const b64 = decodeURIComponent(body.slice("data=".length));
    return parseEvents(Buffer.from(b64, "base64").toString("utf8"));
  }
  return parseEvents(body);
}

function decodeBytes(bytes: Uint8Array): Record<string, unknown>[] {
  const gzip = bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  const text = gzip ? gunzipSync(bytes).toString("utf8") : Buffer.from(bytes).toString("utf8");
  return decodeText(text);
}

function readBlob(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

// ---- page loads ----------------------------------------------------------------------

/** Counts page loads. A network stub remembers the page it was made for. */
let pageNumber = 0;
/** Re-creates the fetch and XHR stubs of the current transport for the current page. */
let restubNetwork: (() => void) | null = null;
let afterUnloadSink: string[] | null = null;
/** The SDK instance of the page that is loaded now, or null when no page is live. */
let liveSdk: PostHog | null = null;
const seenSdks = new WeakSet<object>();

/**
 * End the page that is loaded now: dispatch the unload event (the SDK flushes
 * its queues with `sendBeacon`) and retire the SDK instance. Does nothing when
 * no page is live. Call it in `afterEach`, so the instance of one test does
 * nothing during the next.
 */
export function endPage(): void {
  const sdk = liveSdk;
  if (!sdk) return;
  liveSdk = null;
  window.dispatchEvent(new Event("pagehide"));
  // The SDK registers `unload` instead when the window has no `onpagehide`.
  if (!Reflect.has(window, "onpagehide")) window.dispatchEvent(new Event("unload"));
  const sink = afterUnloadSink;
  sdk.capture = ((event: unknown) => {
    sink?.push(String(event));
    return undefined;
  }) as PostHog["capture"];
}

/**
 * A new page load. Ends the current page, resets the module registry and
 * returns the SDK instance of the new page. Import the analytics module AFTER
 * this call. Browser storage is kept.
 */
export async function newPage(): Promise<PostHog> {
  endPage();
  vi.resetModules();
  pageNumber += 1;
  restubNetwork?.();
  // A new page load has an unpatched History object. An SDK instance may wrap
  // `pushState` and `replaceState` on this (shared) window, and does not patch a
  // method that is already wrapped; removing the wrappers keeps a later page
  // load independent of the page loads before it.
  for (const method of ["pushState", "replaceState"]) Reflect.deleteProperty(window.history, method);
  const sdk = (await import("posthog-js")).default;
  if (seenSdks.has(sdk)) {
    throw new Error(
      "sdkHarness: the module reset returned the SDK instance of an earlier page load. " +
        'posthog-js must be inlined (vitest.config.ts: server.deps.inline: ["posthog-js"]); ' +
        "without it every page load after the first reuses the first instance and the test results mean nothing.",
    );
  }
  seenSdks.add(sdk);
  liveSdk = sdk;
  return sdk;
}

// ---- the network -----------------------------------------------------------------------

/** Replace the three transports. Call before the first `newPage()` of a test. */
export function installTransport(initial: Responder = () => ({ status: 200 })): Transport {
  let responder = initial;
  const requests: SentRequest[] = [];
  const fromEarlierPages: SentRequest[] = [];
  const capturesAfterUnload: string[] = [];
  const pending: Promise<void>[] = [];
  afterUnloadSink = capturesAfterUnload;

  function record(via: SentRequest["via"], method: string, rawUrl: string, body: unknown, page: number): Answer {
    const url = new URL(rawUrl, window.location.origin);
    const request: SentRequest = {
      via,
      method: method.toUpperCase(),
      url: rawUrl,
      origin: url.origin,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      events: [],
      decoded: true,
    };
    try {
      if (body === undefined || body === null) request.events = [];
      else if (typeof body === "string") request.events = decodeText(body);
      else if (body instanceof ArrayBuffer) request.events = decodeBytes(new Uint8Array(body));
      else if (ArrayBuffer.isView(body)) request.events = decodeBytes(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
      else if (typeof Blob !== "undefined" && body instanceof Blob) {
        request.decoded = false;
        pending.push(
          readBlob(body).then(
            (bytes) => {
              request.events = decodeBytes(bytes);
              request.decoded = true;
            },
            () => undefined,
          ),
        );
      } else request.decoded = false;
    } catch {
      request.decoded = false;
    }
    const sink = page === pageNumber ? requests : fromEarlierPages;
    sink.push(request);
    return responder(request, sink.length - 1);
  }

  function stubNetwork(): void {
    const page = pageNumber;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: { method?: string; body?: unknown }) => {
        const answer = record("fetch", init?.method ?? "GET", String(input), init?.body, page);
        if (answer === "reject") throw new TypeError("Failed to fetch");
        return new Response(answer.status === 204 ? null : "{}", { status: answer.status });
      }),
    );
    class RecordingXhr {
      private method = "GET";
      private url = "";
      readyState = 0;
      status = 0;
      responseText = "";
      withCredentials = false;
      onreadystatechange: (() => void) | null = null;
      onerror: (() => void) | null = null;
      open(method: string, url: string): void {
        this.method = method;
        this.url = url;
      }
      setRequestHeader(): void {}
      send(body?: unknown): void {
        const answer = record("xhr", this.method, this.url, body, page);
        this.readyState = 4;
        this.status = answer === "reject" ? 0 : answer.status;
        this.responseText = "{}";
        queueMicrotask(() => this.onreadystatechange?.());
      }
    }
    vi.stubGlobal("XMLHttpRequest", RecordingXhr);
  }
  stubNetwork();
  restubNetwork = stubNetwork;

  Object.defineProperty(window.navigator, "sendBeacon", {
    configurable: true,
    writable: true,
    value: (url: string, body?: unknown): boolean => record("beacon", "POST", String(url), body, pageNumber) !== "reject",
  });

  return {
    requests,
    fromEarlierPages,
    capturesAfterUnload,
    respond: (next) => {
      responder = next;
    },
    settled: async () => {
      await Promise.all(pending.splice(0));
    },
    events: () => requests.flatMap((r) => r.events),
    requestsOf: (event) => requests.filter((r) => r.events.some((e) => e.event === event)),
    assertAllDecoded: () => {
      const bad = [...requests, ...fromEarlierPages].filter((r) => !r.decoded);
      if (bad.length > 0) {
        throw new Error(
          `sdkHarness: ${bad.length} request(s) with a body that was not decoded (${bad.map((r) => `${r.via} ${r.path}`).join(", ")}). ` +
            "Await `settled()` first; an undecoded body cannot be searched, so an absence found in it proves nothing.",
        );
      }
    },
  };
}

// ---- browser storage -------------------------------------------------------------------

/** How a controllable store misbehaves. All off by default. */
export interface StorageFaults {
  /** Reaching the store throws (a browser that blocks storage). */
  denied: boolean;
  /** `getItem` throws for a key this returns true for. */
  failRead: (key: string) => boolean;
  /** `setItem` and `removeItem` throw for a key this returns true for (a full or read-only store). */
  failWrite: (key: string) => boolean;
}

export interface ControlledStorage {
  local: StorageFaults;
  session: StorageFaults;
  /** What is stored, read without going through the faults. */
  peek: (kind: "local" | "session", key: string) => string | null;
  keys: (kind: "local" | "session") => string[];
  /** Remove the faults (not the data). */
  heal: () => void;
}

const noFaults = (): StorageFaults => ({ denied: false, failRead: () => false, failWrite: () => false });

/**
 * Replace `window.localStorage` and `window.sessionStorage` by in-memory stores
 * with the full Storage interface, whose failures a test can switch on. The
 * same stores serve the SDK and the analytics module, as in a browser. A new
 * call gives empty stores (a clean profile).
 * (Some Node versions ship a `localStorage` global of their own that shadows
 * jsdom's; replacing both makes the tests independent of that.)
 */
export function installControlledStorage(): ControlledStorage {
  // A clean profile has no cookie either: one left by an earlier test would make
  // the next test start on a profile that is not the one it describes.
  for (const cookie of document.cookie.split(";")) {
    const name = cookie.split("=")[0].trim();
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  }
  const data = { local: new Map<string, string>(), session: new Map<string, string>() };
  const faults = { local: noFaults(), session: noFaults() };
  const quota = (): never => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  };
  const make = (kind: "local" | "session"): Storage => {
    const map = data[kind];
    const f = faults[kind];
    return {
      get length() {
        return map.size;
      },
      key: (index: number) => Array.from(map.keys())[index] ?? null,
      getItem: (key: string) => {
        if (f.failRead(key)) throw new DOMException("The operation is insecure.", "SecurityError");
        return map.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        if (f.failWrite(key)) quota();
        map.set(key, String(value));
      },
      removeItem: (key: string) => {
        if (f.failWrite(key)) quota();
        map.delete(key);
      },
      clear: () => map.clear(),
    };
  };
  const stores = { local: make("local"), session: make("session") };
  for (const kind of ["local", "session"] as const) {
    Object.defineProperty(window, kind === "local" ? "localStorage" : "sessionStorage", {
      configurable: true,
      get: () => {
        if (faults[kind].denied) throw new DOMException("The operation is insecure.", "SecurityError");
        return stores[kind];
      },
    });
  }
  return {
    local: faults.local,
    session: faults.session,
    peek: (kind, key) => data[kind].get(key) ?? null,
    keys: (kind) => Array.from(data[kind].keys()),
    heal: () => {
      Object.assign(faults.local, noFaults());
      Object.assign(faults.session, noFaults());
    },
  };
}

// ---- waiting ---------------------------------------------------------------------------

const realSetImmediate = globalThis.setImmediate;
/** Work that finishes off the event loop (worker threads): native compression. */
const offLoopWork = new Set<Promise<unknown>>();

/**
 * Wrap the native `CompressionStream`, which the SDK uses to gzip a request
 * body before it calls the transport, so `settle` can wait until every body has
 * been compressed. Without this a request could still be on its way when a test
 * asserts that none was made. The compression itself is the native one. Call
 * BEFORE the first `newPage()`; `vi.unstubAllGlobals` removes it.
 */
export function trackCompression(): void {
  const Real = globalThis.CompressionStream;
  if (typeof Real !== "function") return;
  class TrackedCompressionStream {
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<BufferSource>;
    constructor(format: CompressionFormat) {
      const inner = new Real(format);
      let finish: () => void = () => undefined;
      const done = new Promise<void>((resolve) => {
        finish = resolve;
      });
      offLoopWork.add(done);
      void done.then(() => offLoopWork.delete(done));
      const reader = inner.readable.getReader();
      this.writable = inner.writable;
      this.readable = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const chunk = await reader.read();
            if (chunk.done) {
              controller.close();
              finish();
            } else controller.enqueue(chunk.value);
          } catch (error) {
            controller.error(error);
            finish();
          }
        },
        cancel(reason) {
          finish();
          return reader.cancel(reason);
        },
      });
    }
  }
  vi.stubGlobal("CompressionStream", TrackedCompressionStream);
}

const turns = async (n: number): Promise<void> => {
  for (let i = 0; i < n; i += 1) await new Promise<void>((resolve) => realSetImmediate(resolve));
};

/**
 * Let real asynchronous work finish (tracked compression, promise
 * chains, the stubbed transport) without moving a faked clock. `setImmediate`
 * is not among the timers the tests fake.
 */
export async function settle(rounds = 6): Promise<void> {
  for (let guard = 0; guard < 50; guard += 1) {
    await turns(rounds);
    if (offLoopWork.size === 0) break;
    await Promise.allSettled(Array.from(offLoopWork));
  }
  await turns(rounds);
}

/** The properties bag of a decoded event. */
export function propsOf(event: Record<string, unknown>): Record<string, unknown> {
  const properties = event.properties;
  return typeof properties === "object" && properties !== null ? (properties as Record<string, unknown>) : {};
}

/** Events an earlier SDK instance emits by itself on window events (it stays alive in the shared window). */
const SDK_OWN_AFTER_UNLOAD = ["$pageview", "$pageleave"];

/**
 * Record every element with a `src` or `href` that is added to the document
 * from now on (a script, an iframe, an image, a link): the fourth way a request
 * can leave a page, beside `fetch`, XHR and `sendBeacon`. Returns the list,
 * filled as elements are added, as `<tag> <url>`.
 */
export function watchAddedElements(): { added: string[]; stop: () => void } {
  const added: string[] = [];
  const note = (node: Node): void => {
    if (!(node instanceof Element)) return;
    for (const element of [node, ...Array.from(node.querySelectorAll("[src],[href]"))]) {
      const url = element.getAttribute("src") ?? element.getAttribute("href");
      if (url !== null && ["SCRIPT", "IFRAME", "IMG", "LINK", "EMBED", "OBJECT"].includes(element.tagName)) added.push(`${element.tagName.toLowerCase()} ${url}`);
    }
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) record.addedNodes.forEach(note);
  });
  observer.observe(document, { childList: true, subtree: true });
  return {
    added,
    stop: () => {
      for (const record of observer.takeRecords()) record.addedNodes.forEach(note);
      observer.disconnect();
    },
  };
}

/**
 * What a page that had already ended still did: events captured on its retired
 * SDK instance (other than the page views the SDK emits by itself on a history
 * change), and events it still sent through `fetch` or XHR. Expected to be
 * empty. A non-empty list means code of an ended page is still running, or that
 * a module of an earlier page load is being reused.
 */
export function strayActivity(transport: Transport): string[] {
  return [
    ...transport.capturesAfterUnload.filter((event) => !SDK_OWN_AFTER_UNLOAD.includes(event)).map((event) => `captured after unload: ${event}`),
    ...transport.fromEarlierPages.flatMap((r) => r.events).map((e) => `sent by an earlier page: ${String(e.event)}`),
  ];
}
