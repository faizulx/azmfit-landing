// @ts-check
import { defineConfig } from "astro/config";

// AzmFit landing site config.
//
// `site` — the canonical origin. Set to the GitHub Pages URL by default;
// flip to the custom domain (e.g. https://azmfit.com) once DNS is wired.
// Astro uses this to build absolute URLs in <head> tags + sitemaps.
//
// `base` — only set when serving from a subpath like
// `username.github.io/azmfit-landing/`. With a custom domain or a
// `<username>.github.io` apex repo, leave it empty.
//
// `i18n` — built-in i18n routing. `prefixDefaultLocale: true` means
// the English landing lives at `/en/` (not `/`); the root `index.astro`
// does a meta-refresh + Accept-Language detection to route the user.
// Arabic gets `/ar/` and the BaseLayout component sets `dir="rtl"` on
// `<html>` for the `ar` locale.

export default defineConfig({
  site: "https://azmfit.co",
  i18n: {
    defaultLocale: "en",
    locales: ["en", "ar"],
    routing: {
      prefixDefaultLocale: true,
    },
  },
  vite: {
    define: {
      // Short commit SHA written on every analytics event as `app_version`
      // (GitHub Actions sets GITHUB_SHA; a build without it reports "dev").
      // It names the commit the build was made from, not a deployment.
      __APP_VERSION__: JSON.stringify(
        process.env.GITHUB_SHA ? process.env.GITHUB_SHA.slice(0, 7) : "dev",
      ),
    },
  },
  build: {
    // Cleaner URLs — produces /en/index.html instead of /en.html.
    format: "directory",
  },
});
