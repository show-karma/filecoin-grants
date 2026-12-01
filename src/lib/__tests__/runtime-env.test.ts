import { afterEach, describe, expect, it } from "vitest";
import { readRuntimeEnv, runWithRuntimeEnv } from "../runtime-env";

describe("runtime-env", () => {
  const key = "TEST_RUNTIME_ENV_VAR";
  const original = process.env[key];

  afterEach(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });

  it("prefers runWithRuntimeEnv bindings over process.env and trims whitespace", () => {
    process.env[key] = "from-process";
    const result = runWithRuntimeEnv({ [key]: "  from-worker  " }, () =>
      readRuntimeEnv(key),
    );
    expect(result).toBe("from-worker");
    expect(readRuntimeEnv(key)).toBe("from-process");
  });

  it("ignores empty strings and non-string bindings in runtime env", () => {
    process.env[key] = "from-process";
    expect(
      runWithRuntimeEnv(
        {
          [key]: "   ",
          ASSETS: { fetch: () => {} },
        },
        () => ({
          emptyFallsBack: readRuntimeEnv(key),
          nonStringIgnored: readRuntimeEnv("ASSETS"),
        }),
      ),
    ).toEqual({
      emptyFallsBack: "from-process",
      nonStringIgnored: undefined,
    });
  });

  it("isolates concurrent async contexts", async () => {
    const [a, b] = await Promise.all([
      runWithRuntimeEnv({ [key]: "req-a" }, async () => {
        await new Promise((r) => setTimeout(r, 10));
        return readRuntimeEnv(key);
      }),
      runWithRuntimeEnv({ [key]: "req-b" }, async () => {
        await new Promise((r) => setTimeout(r, 2));
        return readRuntimeEnv(key);
      }),
    ]);

    expect(a).toBe("req-a");
    expect(b).toBe("req-b");
  });

  it("falls back to process.env outside runWithRuntimeEnv", () => {
    process.env[key] = "  process-only  ";
    expect(readRuntimeEnv(key)).toBe("process-only");
    delete process.env[key];
    expect(readRuntimeEnv(key)).toBeUndefined();
  });
});
