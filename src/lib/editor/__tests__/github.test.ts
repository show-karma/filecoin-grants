import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHub } from "../github";

describe("GitHub", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends User-Agent and required GitHub headers on branchHead", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ object: { sha: "abc123" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const gh = new GitHub({ token: "test-token", repo: "show-karma/filecoin-grants" });
    const sha = await gh.branchHead("main");

    expect(sha).toBe("abc123");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.github.com/repos/show-karma/filecoin-grants/git/ref/heads/main");
    expect(init.method).toBe("GET");
    expect(init.headers).toEqual({
      Authorization: "Bearer test-token",
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "filpgf-site-editor",
    });
  });

  it("returns null from branchHead when GitHub responds 404", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: "Not Found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const gh = new GitHub({ token: "test-token", repo: "show-karma/filecoin-grants" });
    await expect(gh.branchHead("missing")).resolves.toBeNull();
  });
});
