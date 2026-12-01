import { KARMA } from "../data/site";
import { readRuntimeEnv } from "./runtime-env";

/**
 * Where every build-time and per-render read of the Karma API goes.
 *
 * One indexer serves all of it — `/v2/communities/*`, `/v2/kernel/*` and
 * `/v2/indicators/*` — so there is one origin and one override for it. This
 * used to be two resolvers with two variable names, which meant a deployment
 * could be pointed half at one host and half at another.
 *
 * Overridable so a deployment can be aimed at a staging or tunnelled indexer
 * without editing committed config — the same escape hatch the chat widget
 * has. Unset, which is the normal case including production, it is the real
 * API from src/data/site.ts.
 *
 * `readRuntimeEnv` checks Cloudflare Worker bindings (`runtime.env` via
 * AsyncLocalStorage) first, then Node `process.env`, then build-time
 * `import.meta.env` (`astro dev` / `astro build`).
 *
 * To override in production/staging, set `KARMA_API_ORIGIN` as a Worker
 * secret/var (via `wrangler secret put` or the Cloudflare dashboard).
 */
export function apiOrigin(): string {
  return (readRuntimeEnv("KARMA_API_ORIGIN") || KARMA.apiHost).replace(
    /\/+$/,
    "",
  );
}
