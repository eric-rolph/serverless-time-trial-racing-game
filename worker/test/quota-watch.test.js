import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { assess, run } from "../../tools/quota-watch.mjs";

const env = { CLOUDFLARE_ACCOUNT_ID: "a".repeat(32), CLOUDFLARE_ANALYTICS_TOKEN: "private-token" };
const fixture = fileURLToPath(new URL("./fixtures/quota-surge.json", import.meta.url));
const kv = (actionType, requests) => ({ dimensions: { actionType }, sum: { requests } });
const sample = (requests = 1000, errors = 0, rows = [kv("read", 50), kv("write", 10)]) => ({
  data: { viewer: { accounts: [{ workersInvocationsAdaptive: [{ sum: { requests, errors } }], kvOperationsAdaptiveGroups: rows }] } },
  errors: null,
});

describe("account quota warnings", () => {
  it.each([
    [sample(0), "OK"],
    [sample(69_999), "OK"],
    [sample(70_000), "WARNING"],
    [sample(90_000), "CRITICAL"],
    [sample(1000, 10), "WARNING"],
    [sample(1000, 50), "CRITICAL"],
    [sample(100, 0, [kv("write", 700), kv("read", 1)]), "WARNING"],
    [sample(100, 0, [kv("read", 90_000), kv("write", 1)]), "CRITICAL"],
    [sample(100, 0, [kv("read", 1), kv("write", 1), kv("list", 980)]), "CRITICAL"],
  ])("reports the most severe threshold for case %#", (body, status) => {
    expect(assess(body).status).toBe(status);
  });

  it.each([
    null, {}, { ...sample(), errors: [{ message: env.CLOUDFLARE_ANALYTICS_TOKEN }] },
    { data: { viewer: { accounts: [] } } }, sample(100, 101), sample(null), sample(1, null),
    sample(100, 0, [kv("read", 0)]), sample(100, 0, [kv("read", 0), kv("write", -1)]),
    sample(100, 0, [kv("read", 1), kv("write", "700")]), sample(100, 0, [kv("read", 1), kv("write", 2), kv("read", 3)]),
  ])("rejects missing or invalid metrics for case %#", body => {
    const result = assess(body);
    expect(result.status).toBe("UNKNOWN");
    expect(JSON.stringify(result)).not.toContain(env.CLOUDFLARE_ANALYTICS_TOKEN);
  });

  it("requires explicit live mode, never queries on fixture runs, and returns the alert level", async () => {
    const request = vi.fn(), print = vi.fn(), options = { env, request, print };
    expect(await run([], options)).toBe(3);
    expect(await run(["--live", "--fixture", fixture], options)).toBe(3);
    expect(await run(["--live"], { ...options, env: {} })).toBe(3);
    expect(await run(["--fixture", fixture, "--json"], options)).toBe(2);
    expect(JSON.parse(print.mock.lastCall[0])).toMatchObject({ source: "fixture", status: "CRITICAL" });
    expect(request).not.toHaveBeenCalled();
  });

  it("queries one UTC day across the whole account with no script or namespace filter", async () => {
    const end = "2026-10-01T21:45:02.123Z", now = () => new Date(end);
    const request = vi.fn(async () => Response.json(sample(72_000)));
    const print = vi.fn();
    expect(await run(["--live"], { env, request, now, print })).toBe(1);
    expect(request).toHaveBeenCalledOnce();
    const [url, options] = request.mock.calls[0], { query, variables } = JSON.parse(options.body);
    expect(url).toBe("https://api.cloudflare.com/client/v4/graphql");
    expect(options.redirect).toBe("error");
    expect(options.headers.Authorization).toBe("Bearer " + env.CLOUDFLARE_ANALYTICS_TOKEN);
    expect(query).not.toMatch(/scriptName|namespaceId/);
    expect(variables).toEqual({ account: env.CLOUDFLARE_ACCOUNT_ID, start: "2026-10-01T00:00:00.000Z", end, day: "2026-10-01" });
    expect(JSON.stringify(print.mock.calls)).not.toContain(env.CLOUDFLARE_ANALYTICS_TOKEN);
  });

  it("reports an unknown result across midnight and redacts provider and network failures", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json(sample()))
      .mockResolvedValueOnce(new Response(env.CLOUDFLARE_ANALYTICS_TOKEN, { status: 403 }))
      .mockRejectedValueOnce(new Error(env.CLOUDFLARE_ANALYTICS_TOKEN));
    const print = vi.fn(), now = vi.fn(() => new Date("2026-12-26T00:00:02Z")).mockReturnValueOnce(new Date("2026-12-25T23:59:58Z"));
    for (let i = 0; i < 3; i++) expect(await run(["--live"], { env, request, print, now })).toBe(3);
    expect(JSON.stringify(print.mock.calls)).not.toContain(env.CLOUDFLARE_ANALYTICS_TOKEN);
  });
});
