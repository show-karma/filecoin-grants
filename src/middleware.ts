import { defineMiddleware } from "astro:middleware";
import { handleEdgeRequest, type EdgeCache } from "./lib/edge-middleware";
import { runWithRuntimeEnv } from "./lib/runtime-env";

export const onRequest = defineMiddleware(async (context, next) => {
  // Static prerendered routes must not touch request headers during build.
  if (context.isPrerendered) {
    return next();
  }

  const runtime = context.locals.runtime;
  const assets = runtime?.env?.ASSETS;
  const versionId = runtime?.env?.CF_VERSION_METADATA?.id;
  const waitUntil = runtime?.ctx
    ? (promise: Promise<unknown>) => runtime.ctx.waitUntil(promise)
    : undefined;
  const cache =
    (globalThis as { caches?: { default?: EdgeCache } }).caches?.default ?? null;

  const fetchAsset = async (pathname: string): Promise<Response | null> => {
    const assetUrl = new URL(pathname, context.request.url);
    if (assets) {
      const res = await assets.fetch(
        new Request(assetUrl, { method: "GET" }),
      );
      return res.ok ? res : null;
    }
    const res = await fetch(assetUrl, {
      method: "GET",
      headers: { Accept: "text/plain" },
    });
    return res.ok ? res : null;
  };

  return runWithRuntimeEnv(runtime?.env, () =>
    handleEdgeRequest({
      request: context.request,
      next,
      fetchAsset,
      cache,
      waitUntil,
      versionId,
    }),
  );
});
