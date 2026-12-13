// Runs before every test file. `astro build` stamps the bundle with the short
// commit SHA of the build (`__APP_VERSION__`, astro.config.mjs). The tests get a
// stamp here, as a global, so that one test can run without it and assert the
// `dev` fallback.
import { TEST_APP_VERSION } from "./buildStamp";

Object.assign(globalThis, { __APP_VERSION__: TEST_APP_VERSION });
