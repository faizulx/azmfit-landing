# azmfit-landing

Static landing site for **AzmFit** — bilingual (EN/AR, RTL-aware), brand-aligned with the iOS app's bone/ink/cobalt palette. Built with [Astro](https://astro.build) and deployed to GitHub Pages via Actions.

```
src/
├── layouts/BaseLayout.astro      # html shell + lang/dir + meta
├── pages/
│   ├── index.astro               # root — language-aware redirect
│   ├── en/index.astro            # /en/
│   └── ar/index.astro            # /ar/
├── components/
│   ├── Hero.astro
│   ├── Features.astro
│   └── Footer.astro
└── styles/global.css             # bone/ink/cobalt tokens + base
```

## Local development

```bash
npm install
npm run dev      # http://localhost:4321
npm run build    # → dist/
npm run preview  # serve the production build
```

## Error tracking (Sentry, errors only)

`src/components/Sentry.astro` (included from `BaseLayout` and `LegalLayout`) loads a **pinned** Sentry browser CDN bundle with an SRI hash and initialises it with errors only: no tracing, no Session Replay, `sendDefaultPii: false`. The Sentry Loader script is intentionally not used (it can enable Replay remotely). Environment is `production` on `azmfit.co`/`www.azmfit.co`, `development` everywhere else.

Verify locally: `npm run build && npx astro preview` and open `http://localhost:4321/en/?sentry_test=1` — this throws one test error that reaches Sentry project `azmfit-landing` (environment `development`). The hook is inert on azmfit.co. To upgrade the SDK, bump the version **and** the SRI hash together (see comments in the component).

## Analytics (PostHog, cookieless)

Design record: ADR-0001 "Analytics instrumentation", rev 5 (AzmFit workspace, `docs/adr/0001-analytics-instrumentation.md`). Event spec: the Q1 event taxonomy. Its machine-readable twin, the analytics contract (version 2), is vendored byte for byte as `src/analytics/taxonomy.contract.json`; never edit that copy on its own.

Everything is in `src/analytics/`; code outside it imports `src/analytics` (the barrel `index.ts`) only. `src/components/Analytics.astro` (included from `BaseLayout` and `LegalLayout`) calls `initLandingAnalytics()`.

| File | What it owns |
|---|---|
| `catalogue.ts` | The one typed event catalogue: E1 `$pageview` (once per page load) and E3 `cta_clicked` (any element with `data-cta` + `data-cta-destination`), plus the allow-list of what else may leave on an event. Types, name constants and the runtime allow-list are derived from it. |
| `client.ts` | The capture seam: the only file that imports `posthog-js` (bundled at an **exact pinned version**, no remote loader). It calls two SDK methods, `init` and `capture`. |
| `sdkConfig.ts` | The SDK options: every off switch of the contract, set explicitly. |
| `sanitize.ts` | The event guard (`before_send`), and the helpers of the page (campaign rule, coach-app link). |
| `routes.ts` | The route table. A test keeps it equal to `src/pages/**`. |
| `validators.ts` | One validator per kind of value. |
| `config.ts` | Configuration read from the build environment. Nothing is inlined. |
| `report.ts` | Analytics failures go to Sentry as closed-list codes, never to the page. |
| `testing/` | Test helpers only (real-SDK harness, request checker). Not part of the site. |

**What the event guard does.** The SDK calls it before it sends an event. It builds a new event from the allow-list and copies nothing it does not know:

- Events: only `$pageview` and `cta_clicked` leave. Any other event, including every event the SDK emits by itself, is dropped and reported.
- Top level: `event`, `properties`, `timestamp`, `uuid`. A person bag (`$set`, `$set_once`) is never copied, on any event.
- Properties our code declares: the ones the catalogue lists for that event, each only when its value passes its spec (a closed list or a strict pattern). An event with a failing required property is not sent.
- Campaign tags (`utm_source`, `utm_medium`, `utm_campaign`, page view only): read from the page's query string by this module and used exactly as received when they match `^[a-z0-9_-]{1,40}$`, otherwise left out. Never trimmed, never lower-cased. The copies the SDK derives from the URL are not used.
- The four standard properties (`platform`, `app_version`, `is_internal`, `app_language`): written by the guard on every event from values held in memory. Nothing is registered with the SDK.
- `$` keys: exactly the fifteen keys of the contract block `sdk_properties.landing.all_events`, each only when its value passes its validator. `$current_url` and `$pathname` are rebuilt from the route table (a path that is not a page of the site becomes `/other`); `$referrer` is reduced to an origin. Every other `$` key is dropped, whatever it holds.
- `token`, `distinct_id`, `uuid` and `timestamp` are validated; an event on which one fails is not sent.

What this does not cover: the guard sees events, not requests. After the guard the SDK adds a numeric `offset` to an event and `_`, `ver`, `compression` and (on a retry) `retry_count` to the request URL; the contract block `request_envelope` lists those, and the tests check every recorded request against it. The tests run in jsdom, not in a browser: headers a browser adds by itself are not seen.

**SDK configuration** (`sdkConfig.ts`, compared with the contract by a test): `persistence: 'memory'` (the SDK writes no cookie and no browser storage), `person_profiles: 'identified_only'` (the landing site never identifies anyone), `respect_dnt`, no SDK page view or page-leave event, and every other SDK feature off: feature flags and remote config, external script loading, session recording, surveys, product tours, conversations, performance capture, heatmaps, dead clicks, rage clicks, autocapture, web experiments, site apps. With these options the SDK has one endpoint left, `POST <PUBLIC_POSTHOG_HOST>/e/`; the real-SDK tests record every request of a page and fail on any other host, path or method. No page sets a preloaded SDK config (`_POSTHOG_REMOTE_CONFIG`) and none loads the hosted snippet.

**Error reporting** (`report.ts`): `reportAnalyticsError(op, code, detail?)`. All three arguments are members of closed lists; there is no parameter for an exception, a message or a string. Sentry receives the constant message `analytics_failure` with the tags `area`, `analytics_op`, `analytics_code` and (optional) `analytics_detail`, and nothing of a caught error. Reports are de-duplicated per page load and capped at 20.

**Visitors the SDK does not capture.** posthog-js refuses every capture of a browser with Do-Not-Track (`respect_dnt`) and of a browser it takes for a bot (a crawler's user agent, or `navigator.webdriver`). Such a visitor sends no event. Each of its page loads reports `capture_not_accepted` to Sentry once, as ADR-0001 D5 requires. On a public site that is one Sentry event per page load of every crawler that runs scripts; whether to keep that report is an open decision (TD-056 in the workspace register). A local check of the built site in an automated browser sends these reports to the real Sentry project unless requests to Sentry are blocked.

**Configuration** (see `.env.example`): `PUBLIC_POSTHOG_KEY` and `PUBLIC_POSTHOG_HOST` at build time. GitHub Actions reads them from **repository variables** (`.github/workflows/deploy.yml`). Without the key the site builds and runs with analytics off; a key without a host does not start either, and says so in Sentry.

**Real and internal traffic.** Only the host of `site:` in `astro.config.mjs` (`azmfit.co`) counts as real. Events from every other host carry `is_internal=true`: `www.azmfit.co`, a preview host, `localhost`, and every host when `site` is not set.

**Link into the coach app.** Links with `data-cta-destination="coach_app"` get `?utm_source=landing&utm_medium=site&utm_campaign=<cta_id>&landing_cta=<cta_id>` at page load. A valid incoming `utm_*` value is kept in place of the default; `landing_cta` always names the button. This works without analytics too. Outbound product URLs live in `src/config/site.ts`.

Add a CTA: put `data-cta="<id>"` and `data-cta-destination="<dest>"` on the element, add the id to the taxonomy contract first (workspace file, then vendor the copy), then to `CTA_IDS` in `src/analytics/catalogue.ts`. Add a page: add its path to `ROUTE_TABLE` in `src/analytics/routes.ts`. Tests fail if templates, pages, catalogue and contract drift apart.

Checks (also run by `.github/workflows/ci.yml` on every pull request): `npm ci && npm run typecheck && npm test && npm run build`. The repo has no lint script yet.

Rollback: revert the merge commit on `main`, or delete the repository variable `PUBLIC_POSTHOG_KEY` and re-run the deploy workflow (analytics off, no code change). Either way, check the result on the served site: the commit the deploy workflow built, and no request to the PostHog host when a page is loaded.

## Brand tokens

`src/styles/global.css` mirrors `lib/theme/themes.ts` from the AzmFit app — same hex values, same light/dark behavior. Edit them in lockstep when the app's palette changes.

| Token         | Light     | Dark      | Used for                  |
| ------------- | --------- | --------- | ------------------------- |
| `--bone`      | `#FBF9F4` | `#211F1C` | Background                |
| `--ink`       | `#262320` | `#F6F4F0` | Body text                 |
| `--muted`     | `#7C7670` | `#94908C` | Secondary text            |
| `--accent`    | `#2858B8` | `#739CE2` | Links + primary CTA       |
| `--hair`      | `#E0DAD0` | `#44403C` | Hairline borders          |

## Deploy

### One-time setup (GitHub repo)

1. Create a new **public** GitHub repo named `azmfit-landing` (must be public for free GitHub Pages).
2. Add the remote and push:

```bash
git init
git branch -M main
git remote add origin git@github.com:<your-username>/azmfit-landing.git
git add .
git commit -m "Initial scaffold"
git push -u origin main
```

3. In the repo on GitHub: **Settings → Pages**
   - Under "Build and deployment", set **Source: GitHub Actions**
4. The workflow in `.github/workflows/deploy.yml` runs on every push to `main` and publishes to `https://<your-username>.github.io/azmfit-landing/`.

### Custom domain (e.g. `azmfit.com`)

1. Add a `public/CNAME` file containing just the domain:

```
azmfit.com
```

2. At your DNS provider, create:
   - `A` records on `@` pointing to GitHub Pages IPs (`185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`)
   - `CNAME` record on `www` pointing to `<your-username>.github.io`
3. In **Settings → Pages**, enter the custom domain and enable "Enforce HTTPS" once the certificate provisions (usually 5-30 min).
4. Update `site:` in `astro.config.mjs` to the custom domain so canonical URLs + Open Graph tags use the right host.

## Adding brand assets

The app's brand assets live in `Azm/assets/brand/`. To use them here, copy the ones you need into `public/`:

```bash
cp ../Azm/assets/brand/azm-logo-light-transparent.png ./public/azm-logo.png
```

Then reference as `/azm-logo.png` from any component.

## TODO (post-scaffold)

- [ ] Replace placeholder hero copy with final marketing copy
- [ ] Add real App Store URL once the listing is live
- [ ] Add screenshots section (3-4 device mockups)
- [ ] Add `/privacy/` and `/terms/` pages
- [ ] Generate and place `og-image.png` (1200×630) for social previews
- [ ] Configure custom domain + flip `site:` in `astro.config.mjs`
