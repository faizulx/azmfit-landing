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

Design record: ADR-0001 "Analytics instrumentation" (AzmFit workspace, `docs/adr/0001-analytics-instrumentation.md`). Event spec: the Q1 event taxonomy; its machine-readable twin is vendored as `src/analytics/taxonomy.contract.json`.

Everything is in `src/analytics/`; code outside it imports `src/analytics` (the barrel `index.ts`) only. `src/components/Analytics.astro` (included from `BaseLayout` and `LegalLayout`) calls `initLandingAnalytics()`.

| File | What it owns |
|---|---|
| `catalogue.ts` | The one typed event catalogue: E1 `$pageview` (once per page load) and E3 `cta_clicked` (any element with `data-cta` + `data-cta-destination`). Types, name constants and the runtime allow-list are derived from it. |
| `client.ts` | The only file that imports `posthog-js` (bundled at an **exact pinned version**, no remote loader). |
| `sanitize.ts` | The privacy guard run on every outgoing event. |
| `config.ts` | Configuration read from the build environment. Nothing is inlined. |
| `report.ts` | Analytics failures go to Sentry (tag `area=analytics`), never to the page. |

Privacy posture, all set in `client.ts`: `persistence: 'memory'` (no cookie, no localStorage), `person_profiles: 'identified_only'` (landing never identifies), no autocapture, no session replay, no surveys/heatmaps/dead clicks, `respect_dnt`, no remote script loading. The guard keeps a property only when the catalogue declares it for that event; query strings, click ids (`gclid`, `fbclid`, ...), the document title, the raw user agent and person property blobs are removed, and a referrer is reduced to a domain.

Configuration (see `.env.example`): `PUBLIC_POSTHOG_KEY` and `PUBLIC_POSTHOG_HOST` at build time. GitHub Actions reads them from **repository variables** (`.github/workflows/deploy.yml`). Without both, the site builds and runs with analytics off. Events from any host other than the one in `site:` (`astro.config.mjs`, with and without `www.`) carry `is_internal=true`.

Links into the coach app get `?utm_source=landing&utm_medium=site&utm_campaign=<cta_id>&landing_cta=<cta_id>` at page load (valid incoming `utm_*` values are kept). Outbound product URLs live in `src/config/site.ts`.

Add a CTA: put `data-cta="<id>"` and `data-cta-destination="<dest>"` on the element, add the id to the taxonomy contract first, then to `CTA_IDS` in `src/analytics/catalogue.ts`. Tests fail if templates, catalogue and contract drift apart.

Checks (also run by `.github/workflows/ci.yml` on every pull request): `npm ci && npm run typecheck && npm test && npm run build`.

Rollback: revert the merge commit on `main`, or delete the repository variable `PUBLIC_POSTHOG_KEY` and re-run the deploy workflow (analytics off, no code change).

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
