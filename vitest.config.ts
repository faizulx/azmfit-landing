import { defineConfig } from "vitest/config";

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify("test") },
  test: {
    environment: "jsdom",
    // jsdom serves the page from the production origin, so `is_internal`
    // logic is exercised with the real hostname rule.
    environmentOptions: { jsdom: { url: "https://azmfit.co/en/" } },
    include: ["src/**/*.test.ts"],
  },
});
