/**
 * Edge request handling for Cloudflare Workers (and `astro dev`):
 * - Adds `X-Robots-Tag: noindex, nofollow` on `*.workers.dev` preview/staging URLs.
 * - Serves `/home.md` for `/` and `/404.md` (with status 404) when `Accept`
 *   includes `text/markdown`, keeping `/` marked with `Vary: Accept`.
 * - Caches the three public SSR pages (`/`, `/kernel`, `/revenue-development`)
 *   at the edge via `caches.default` for 1 hour (keyed without query strings
 *   and versioned by deployment id), while leaving `/edit`, `/api/editor/*`,
 *   and every other route completely uncached.
 */

export const CACHEABLE_SSR_PATHS = new Set([
  "/",
  "/kernel",
  "/revenue-development",
]);

export const EDGE_CACHE_TTL_SECONDS = 3600;
export const BROWSER_CACHE_TTL_SECONDS = 60;
export const MARKDOWN_CONTENT_TYPE = "text/markdown; charset=utf-8";

const EDGE_CACHE_CONTROL = `public, max-age=${BROWSER_CACHE_TTL_SECONDS}, s-maxage=${EDGE_CACHE_TTL_SECONDS}, stale-while-revalidate=${BROWSER_CACHE_TTL_SECONDS}`;
const INTERNAL_CACHE_CONTROL = `public, max-age=${EDGE_CACHE_TTL_SECONDS}, s-maxage=${EDGE_CACHE_TTL_SECONDS}`;
const MARKDOWN_CACHE_CONTROL = `public, max-age=300, s-maxage=${EDGE_CACHE_TTL_SECONDS}`;

export interface EdgeCache {
  match(request: Request | string): Promise<Response | undefined>;
  put(request: Request | string, response: Response): Promise<void>;
}

export type EdgeMiddlewareDeps = {
  request: Request;
  next: () => Promise<Response>;
  fetchAsset: (pathname: string) => Promise<Response | null>;
  cache?: EdgeCache | null;
  waitUntil?: (promise: Promise<unknown>) => void;
  versionId?: string;
};

/** Strip trailing slashes except for root `/`. */
export function normalizePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed || "/";
}

/** True when the client negotiates a Markdown representation. */
export function acceptsMarkdown(request: Request): boolean {
  const accept = request.headers.get("accept");
  return accept ? accept.toLowerCase().includes("text/markdown") : false;
}

function buildCacheKey(url: URL, normalizedPath: string, versionId?: string): Request {
  const cacheUrl = new URL(normalizedPath, url.origin);
  if (versionId) {
    cacheUrl.searchParams.set("__v", versionId);
  }
  return new Request(cacheUrl.toString(), { method: "GET" });
}

export async function handleEdgeRequest(
  deps: EdgeMiddlewareDeps,
): Promise<Response> {
  const { request, next, fetchAsset, cache, waitUntil, versionId } = deps;
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const isReadMethod = method === "GET" || method === "HEAD";
  const normalizedPath = normalizePath(url.pathname);
  const isEditorPath =
    normalizedPath === "/edit" || normalizedPath.startsWith("/api/editor/");
  const wantsMarkdown = isReadMethod && acceptsMarkdown(request);
  const isWorkersDev = url.hostname.toLowerCase().endsWith(".workers.dev");

  const finalize = (
    res: Response,
    overrides?: Record<string, string>,
    opts?: { status?: number },
  ): Response => {
    const headers = new Headers(res.headers);
    if (overrides) {
      for (const [key, value] of Object.entries(overrides)) {
        headers.set(key, value);
      }
    }
    if (isWorkersDev && !headers.has("X-Robots-Tag")) {
      headers.set("X-Robots-Tag", "noindex, nofollow");
    }
    const status = opts?.status ?? res.status;
    if (method === "HEAD") {
      void res.body?.cancel?.().catch(() => {});
      return new Response(null, {
        status,
        statusText: res.statusText,
        headers,
      });
    }
    return new Response(res.body, {
      status,
      statusText: res.statusText,
      headers,
    });
  };

  // 1. Serve Markdown homepage before SSR or HTML cache lookup.
  if (normalizedPath === "/" && wantsMarkdown) {
    const asset = await fetchAsset("/home.md");
    if (asset && asset.ok) {
      return finalize(
        asset,
        {
          "Content-Type": MARKDOWN_CONTENT_TYPE,
          Vary: "Accept",
          "Cache-Control": MARKDOWN_CACHE_CONTROL,
        },
        { status: 200 },
      );
    }
  }

  // 2. Check edge cache for allowlisted HTML SSR pages.
  const isCacheablePath = CACHEABLE_SSR_PATHS.has(normalizedPath);
  const shouldCache = method === "GET" && isCacheablePath && !wantsMarkdown;
  const cacheKey = buildCacheKey(url, normalizedPath, versionId);

  if (shouldCache && cache) {
    const hit = await cache.match(cacheKey).catch(() => undefined);
    if (hit) {
      const hitHeaders: Record<string, string> = {
        "Cache-Control": EDGE_CACHE_CONTROL,
        "X-Edge-Cache": "HIT",
      };
      if (normalizedPath === "/") {
        hitHeaders.Vary = "Accept";
      }
      return finalize(hit, hitHeaders);
    }
  }

  // 3. Render downstream Astro route / API endpoint.
  const response = await next();

  // 4. Negotiate Markdown vs HTML 404 for public missing pages (skip editor API/UI).
  if (response.status === 404 && !isEditorPath) {
    if (wantsMarkdown) {
      const asset = await fetchAsset("/404.md");
      if (asset && asset.ok) {
        void response.body?.cancel?.().catch(() => {});
        return finalize(
          asset,
          {
            "Content-Type": MARKDOWN_CONTENT_TYPE,
            Vary: "Accept",
            "Cache-Control": MARKDOWN_CACHE_CONTROL,
          },
          { status: 404 },
        );
      }
    }
    return finalize(response, { Vary: "Accept" });
  }

  // 5. Store successful HTML renders for allowlisted SSR pages in edge cache.
  if (isCacheablePath) {
    const contentType = (
      response.headers.get("content-type") ?? ""
    ).toLowerCase();
    const eligibleToStore =
      shouldCache &&
      Boolean(cache) &&
      response.status === 200 &&
      contentType.includes("text/html") &&
      !response.headers.has("set-cookie");

    if (eligibleToStore && cache) {
      const cloned = response.clone();
      const storeHeaders = new Headers(cloned.headers);
      storeHeaders.set("Cache-Control", INTERNAL_CACHE_CONTROL);
      // Remove Vary so caches.default never treats Vary: Accept inconsistently;
      // Markdown requests are intercepted before cache lookup, and Vary: Accept
      // is re-applied to client responses on `/`.
      storeHeaders.delete("Vary");
      storeHeaders.delete("X-Edge-Cache");
      storeHeaders.delete("X-Robots-Tag");
      const toStore = new Response(cloned.body, {
        status: cloned.status,
        statusText: cloned.statusText,
        headers: storeHeaders,
      });
      const putPromise = cache.put(cacheKey, toStore).catch((err) => {
        console.warn("[edge-cache] put failed:", err);
      });
      if (waitUntil) {
        waitUntil(putPromise);
      } else {
        await putPromise;
      }
    }

    const extraHeaders: Record<string, string> = {};
    if (normalizedPath === "/") {
      extraHeaders.Vary = "Accept";
    }
    if (response.status === 200 && isReadMethod) {
      extraHeaders["Cache-Control"] = EDGE_CACHE_CONTROL;
      extraHeaders["X-Edge-Cache"] =
        shouldCache && cache ? "MISS" : "BYPASS";
    }
    return finalize(response, extraHeaders);
  }

  // 6. All other routes (/edit, /api/editor/*, 404 HTML, etc.).
  return finalize(response);
}
