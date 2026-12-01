import { AsyncLocalStorage } from "node:async_hooks";

const runtimeEnvStorage = new AsyncLocalStorage<Record<string, unknown>>();

/** Runs a request handler with Cloudflare Worker runtime bindings visible to `readRuntimeEnv`. */
export function runWithRuntimeEnv<T>(
  env: Record<string, unknown> | undefined,
  fn: () => T,
): T {
  if (!env) return fn();
  return runtimeEnvStorage.run(env, fn);
}

/**
 * Reads a runtime/build environment variable across Cloudflare Workers (`runtime.env`
 * via AsyncLocalStorage), Node (`process.env`), and Vite/Astro (`import.meta.env`).
 */
export function readRuntimeEnv(name: string): string | undefined {
  const fromStore = runtimeEnvStorage.getStore()?.[name];
  if (typeof fromStore === "string" && fromStore.trim()) {
    return fromStore.trim();
  }

  const fromProcess =
    typeof process !== "undefined" ? process.env?.[name] : undefined;
  if (typeof fromProcess === "string" && fromProcess.trim()) {
    return fromProcess.trim();
  }

  const fromBuild = (import.meta.env as Record<string, unknown> | undefined)?.[
    name
  ];
  if (typeof fromBuild === "string" && fromBuild.trim()) {
    return fromBuild.trim();
  }

  return undefined;
}
