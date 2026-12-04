// Runtime settings. Empty here: `pnpm dev` uses VITE_CLERK_PUBLISHABLE_KEY from .env.
// The web container overwrites this file at start from CLERK_PUBLISHABLE_KEY
// (docker/web-config.sh), so one image serves staging and production.
/* global window */
window.__TURUS_CONFIG__ = {};
