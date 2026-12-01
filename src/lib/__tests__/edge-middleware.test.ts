import { describe, expect, it, vi } from "vitest";
import {
  MARKDOWN_CONTENT_TYPE,
  acceptsMarkdown,
  handleEdgeRequest,
  normalizePath,
  type EdgeCache,
} from "../edge-middleware";

function createMemoryCache(): EdgeCache & { store: Map<string, Response> } {
  const store = new Map<string, Response>();
  return {
    store,
    async match(req: Request | string) {
      const key = typeof req === "string" ? req : req.url;
      const cached = store.get(key);
      return cached ? cached.clone() : undefined;
    },
    async put(req: Request | string, res: Response) {
      const key = typeof req === "string" ? req : req.url;
      store.set(key, res.clone());
    },
  };
}

function makeAssetFetcher(assets: Record<string, string>) {
  return vi.fn(async (pathname: string) => {
    const body = assets[pathname];
    if (body === undefined) return null;
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": MARKDOWN_CONTENT_TYPE },
    });
  });
}

describe("normalizePath", () => {
  it("strips trailing slashes except for root", () => {
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("///")).toBe("/");
    expect(normalizePath("/kernel/")).toBe("/kernel");
    expect(normalizePath("/revenue-development///")).toBe(
      "/revenue-development",
    );
  });
});

describe("acceptsMarkdown", () => {
  it("detects text/markdown case-insensitively", () => {
    expect(
      acceptsMarkdown(
        new Request("https://www.filpgf.io/", {
          headers: { Accept: "text/markdown" },
        }),
      ),
    ).toBe(true);
    expect(
      acceptsMarkdown(
        new Request("https://www.filpgf.io/", {
          headers: { Accept: "Text/Markdown, text/html;q=0.9" },
        }),
      ),
    ).toBe(true);
    expect(
      acceptsMarkdown(
        new Request("https://www.filpgf.io/", {
          headers: { Accept: "text/html,application/xhtml+xml" },
        }),
      ),
    ).toBe(false);
    expect(acceptsMarkdown(new Request("https://www.filpgf.io/"))).toBe(false);
  });
});

describe("handleEdgeRequest", () => {
  const defaultAssets = {
    "/home.md": "# FilPGF Home\n",
    "/404.md": "# Page Not Found\n",
  };

  it("answers Markdown requests for / before SSR and cache without poisoning HTML", async () => {
    const cache = createMemoryCache();
    const fetchAsset = makeAssetFetcher(defaultAssets);
    const next = vi.fn(
      async () =>
        new Response("<html>home</html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    );

    const mdRes = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/", {
        headers: { Accept: "text/markdown, text/html;q=0.9" },
      }),
      next,
      fetchAsset,
      cache,
      versionId: "v1",
    });

    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("Content-Type")).toBe(MARKDOWN_CONTENT_TYPE);
    expect(mdRes.headers.get("Vary")).toBe("Accept");
    expect(await mdRes.text()).toBe("# FilPGF Home\n");
    expect(next).not.toHaveBeenCalled();
    expect(cache.store.size).toBe(0);

    const htmlMiss = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/", {
        headers: { Accept: "text/html" },
      }),
      next,
      fetchAsset,
      cache,
      versionId: "v1",
    });

    expect(htmlMiss.status).toBe(200);
    expect(htmlMiss.headers.get("X-Edge-Cache")).toBe("MISS");
    expect(htmlMiss.headers.get("Vary")).toBe("Accept");
    expect(await htmlMiss.text()).toBe("<html>home</html>");
    expect(next).toHaveBeenCalledTimes(1);

    const stored = cache.store.get("https://www.filpgf.io/?__v=v1");
    expect(stored).toBeDefined();
    expect(stored!.headers.get("Vary")).toBeNull();
    expect(stored!.headers.get("Cache-Control")).toBe(
      "public, max-age=3600, s-maxage=3600",
    );

    const htmlHit = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/", {
        headers: { Accept: "text/html" },
      }),
      next,
      fetchAsset,
      cache,
      versionId: "v1",
    });

    expect(htmlHit.status).toBe(200);
    expect(htmlHit.headers.get("X-Edge-Cache")).toBe("HIT");
    expect(htmlHit.headers.get("Vary")).toBe("Accept");
    expect(await htmlHit.text()).toBe("<html>home</html>");
    expect(next).toHaveBeenCalledTimes(1);

    // Interleaved Markdown request still receives /home.md even with warm HTML cache.
    const mdAfterHit = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/", {
        headers: { Accept: "text/markdown" },
      }),
      next,
      fetchAsset,
      cache,
      versionId: "v1",
    });

    expect(mdAfterHit.status).toBe(200);
    expect(mdAfterHit.headers.get("Content-Type")).toBe(MARKDOWN_CONTENT_TYPE);
    expect(await mdAfterHit.text()).toBe("# FilPGF Home\n");
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("caches /kernel and /revenue-development across trailing slashes and query params, busted by versionId", async () => {
    const cache = createMemoryCache();
    const fetchAsset = makeAssetFetcher(defaultAssets);
    let renderCount = 0;
    const next = vi.fn(async () => {
      renderCount += 1;
      return new Response(`<html>render-${renderCount}</html>`, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    });

    const first = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/kernel?utm_source=x"),
      next,
      fetchAsset,
      cache,
      versionId: "deploy-1",
    });
    expect(first.headers.get("X-Edge-Cache")).toBe("MISS");
    expect(await first.text()).toBe("<html>render-1</html>");

    const second = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/kernel/"),
      next,
      fetchAsset,
      cache,
      versionId: "deploy-1",
    });
    expect(second.headers.get("X-Edge-Cache")).toBe("HIT");
    expect(await second.text()).toBe("<html>render-1</html>");
    expect(next).toHaveBeenCalledTimes(1);

    // New deployment version busts the edge cache immediately.
    const nextVersion = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/kernel"),
      next,
      fetchAsset,
      cache,
      versionId: "deploy-2",
    });
    expect(nextVersion.headers.get("X-Edge-Cache")).toBe("MISS");
    expect(await nextVersion.text()).toBe("<html>render-2</html>");
    expect(next).toHaveBeenCalledTimes(2);

    const revFirst = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/revenue-development"),
      next,
      fetchAsset,
      cache,
      versionId: "deploy-2",
    });
    expect(revFirst.headers.get("X-Edge-Cache")).toBe("MISS");

    const revSecond = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/revenue-development/"),
      next,
      fetchAsset,
      cache,
      versionId: "deploy-2",
    });
    expect(revSecond.headers.get("X-Edge-Cache")).toBe("HIT");
    expect(next).toHaveBeenCalledTimes(3);
  });

  it("skips edge caching for non-200 responses and responses with Set-Cookie", async () => {
    const cache = createMemoryCache();
    const fetchAsset = makeAssetFetcher(defaultAssets);

    const errRes = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/kernel"),
      next: async () =>
        new Response("error", {
          status: 500,
          headers: { "Content-Type": "text/html" },
        }),
      fetchAsset,
      cache,
      versionId: "v1",
    });
    expect(errRes.status).toBe(500);
    expect(cache.store.size).toBe(0);

    const cookieRes = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/kernel"),
      next: async () =>
        new Response("<html>ok</html>", {
          status: 200,
          headers: {
            "Content-Type": "text/html",
            "Set-Cookie": "sid=abc; HttpOnly",
          },
        }),
      fetchAsset,
      cache,
      versionId: "v1",
    });
    expect(cookieRes.status).toBe(200);
    expect(cache.store.size).toBe(0);
  });

  it("never caches /edit or /api/editor/* and preserves no-store headers", async () => {
    const cache = createMemoryCache();
    const fetchAsset = makeAssetFetcher(defaultAssets);
    const next = vi.fn(
      async () =>
        new Response("editor", {
          status: 200,
          headers: {
            "Content-Type": "text/html",
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex, nofollow",
          },
        }),
    );

    const editRes = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/edit"),
      next,
      fetchAsset,
      cache,
      versionId: "v1",
    });
    expect(editRes.headers.get("Cache-Control")).toBe("no-store");
    expect(editRes.headers.get("X-Edge-Cache")).toBeNull();
    expect(cache.store.size).toBe(0);

    const apiRes = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/api/editor/session"),
      next: async () =>
        new Response('{"state":"none"}', {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          },
        }),
      fetchAsset,
      cache,
      versionId: "v1",
    });
    expect(apiRes.headers.get("Cache-Control")).toBe("no-store");
    expect(apiRes.headers.get("X-Edge-Cache")).toBeNull();

    const loginRes = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/api/editor/login", {
        method: "POST",
      }),
      next: async () =>
        new Response('{"ok":true}', {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          },
        }),
      fetchAsset,
      cache,
      versionId: "v1",
    });
    expect(loginRes.status).toBe(200);
    expect(cache.store.size).toBe(0);
  });

  it("serves /404.md with status 404 and Vary: Accept when Markdown is requested for public missing pages", async () => {
    const fetchAsset = makeAssetFetcher(defaultAssets);

    const md404 = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/missing-page", {
        headers: { Accept: "text/markdown" },
      }),
      next: async () =>
        new Response("<html>404</html>", {
          status: 404,
          headers: { "Content-Type": "text/html" },
        }),
      fetchAsset,
    });
    expect(md404.status).toBe(404);
    expect(md404.headers.get("Content-Type")).toBe(MARKDOWN_CONTENT_TYPE);
    expect(md404.headers.get("Vary")).toBe("Accept");
    expect(await md404.text()).toBe("# Page Not Found\n");

    const html404 = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/missing-page", {
        headers: { Accept: "text/html" },
      }),
      next: async () =>
        new Response("<html>404</html>", {
          status: 404,
          headers: { "Content-Type": "text/html" },
        }),
      fetchAsset,
    });
    expect(html404.status).toBe(404);
    expect(html404.headers.get("Content-Type")).toBe("text/html");
    expect(html404.headers.get("Vary")).toBe("Accept");
    expect(await html404.text()).toBe("<html>404</html>");
  });

  it("keeps editor API 404 JSON responses unchanged even when Accept includes text/markdown", async () => {
    const fetchAsset = makeAssetFetcher(defaultAssets);

    const res = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/api/editor/shot?id=abc", {
        headers: { Accept: "text/markdown" },
      }),
      next: async () =>
        new Response('{"error":"No screenshot."}', {
          status: 404,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          },
        }),
      fetchAsset,
    });

    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toBe("application/json");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.text()).toBe('{"error":"No screenshot."}');
    expect(fetchAsset).not.toHaveBeenCalled();
  });

  it("sets X-Robots-Tag: noindex, nofollow on *.workers.dev only", async () => {
    const fetchAsset = makeAssetFetcher(defaultAssets);
    const next = async () =>
      new Response("<html>ok</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });

    const workersDevRes = await handleEdgeRequest({
      request: new Request("https://filpgf-site.example.workers.dev/kernel"),
      next,
      fetchAsset,
    });
    expect(workersDevRes.headers.get("X-Robots-Tag")).toBe(
      "noindex, nofollow",
    );

    const customDomainRes = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/kernel"),
      next,
      fetchAsset,
    });
    expect(customDomainRes.headers.get("X-Robots-Tag")).toBeNull();
  });

  it("returns 200 headers with null body for HEAD / accepting Markdown", async () => {
    const fetchAsset = makeAssetFetcher(defaultAssets);
    const res = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/", {
        method: "HEAD",
        headers: { Accept: "text/markdown" },
      }),
      next: async () => new Response("should not run"),
      fetchAsset,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe(MARKDOWN_CONTENT_TYPE);
    expect(res.headers.get("Vary")).toBe("Accept");
    expect(await res.text()).toBe("");
  });

  it("uses waitUntil for background cache population when provided", async () => {
    const cache = createMemoryCache();
    const fetchAsset = makeAssetFetcher(defaultAssets);
    const waitUntilPromises: Promise<unknown>[] = [];
    const waitUntil = vi.fn((p: Promise<unknown>) => {
      waitUntilPromises.push(p);
    });

    const res = await handleEdgeRequest({
      request: new Request("https://www.filpgf.io/kernel"),
      next: async () =>
        new Response("<html>kernel</html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
      fetchAsset,
      cache,
      waitUntil,
      versionId: "v2",
    });

    expect(res.status).toBe(200);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await Promise.all(waitUntilPromises);
    expect(cache.store.has("https://www.filpgf.io/kernel?__v=v2")).toBe(true);
  });
});
