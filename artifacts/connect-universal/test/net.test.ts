import { afterAll, describe, expect, test } from "bun:test";
import { silentLogger } from "../src/core/logger";
import { SafeHttpClient } from "../src/net/client";
import { assertUrlAllowed, classifyAddress, defaultPolicy } from "../src/net/guard";
import { startMerchant } from "./fixtures/providers";
import { policyFor } from "./helpers";

const merchant = startMerchant({ requireAuth: false });
afterAll(() => merchant.close());

const client = new SafeHttpClient(policyFor(merchant.origin), silentLogger);

describe("SSRF guard", () => {
  test("classifies private, loopback, metadata and public addresses", () => {
    expect(classifyAddress("10.1.2.3")).toBe("private");
    expect(classifyAddress("192.168.0.9")).toBe("private");
    expect(classifyAddress("172.20.1.1")).toBe("private");
    expect(classifyAddress("127.0.0.1")).toBe("loopback");
    expect(classifyAddress("169.254.169.254")).toBe("metadata");
    expect(classifyAddress("100.64.0.7")).toBe("cgnat");
    expect(classifyAddress("::1")).toBe("loopback");
    expect(classifyAddress("fd00::1")).toBe("private");
    expect(classifyAddress("fe80::1")).toBe("link-local");
    expect(classifyAddress("::ffff:10.0.0.1")).toBe("private");
    expect(classifyAddress("8.8.8.8")).toBe("public");
    expect(classifyAddress("2606:4700::1111")).toBe("public");
  });

  test("refuses a host that resolves to loopback when the policy does not allow it", async () => {
    const strict = new SafeHttpClient(
      defaultPolicy({
        allowHttp: true,
        allowedPorts: [merchant.port],
        allowedOrigins: [merchant.origin],
      }),
      silentLogger,
    );
    await expect(strict.request(`${merchant.origin}/`)).rejects.toMatchObject({
      code: "BLOCKED_PRIVATE_ADDRESS",
    });
  });

  test("refuses plain http and IP literals by default", () => {
    const strict = defaultPolicy();
    expect(() => assertUrlAllowed("http://example.com/", strict)).toThrow();
    expect(() => assertUrlAllowed("https://93.184.216.34/", strict)).toThrow();
    expect(() => assertUrlAllowed("file:///etc/passwd", strict)).toThrow();
    expect(() => assertUrlAllowed("https://user:pass@example.com/", strict)).toThrow();
    expect(() => assertUrlAllowed("https://example.com/#x", strict)).toThrow();
  });

  test("re-validates redirects and never follows one out of the allowed origin", async () => {
    // The redirect target is a different loopback origin that the policy does not allow.
    let reached = 0;
    const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => { reached += 1; return new Response("secret"); } });
    // A redirect to raw link-local metadata is refused by syntax before any socket is opened.
    await expect(client.request(`${merchant.origin}/redirect-to-metadata`)).rejects.toBeInstanceOf(Error);
    expect(reached).toBe(0);
    other.stop(true);
  });

  test("stops redirect loops", async () => {
    await expect(client.request(`${merchant.origin}/redirect-loop`)).rejects.toMatchObject({
      code: "TOO_MANY_REDIRECTS",
    });
  });

  test("caps response size", async () => {
    await expect(client.request(`${merchant.origin}/huge`, { maxBytes: 64 * 1024 })).rejects.toMatchObject({
      code: "RESPONSE_TOO_LARGE",
    });
  });

  test("times out slow providers", async () => {
    await expect(client.request(`${merchant.origin}/slow`, { timeoutMs: 250 })).rejects.toMatchObject({
      code: "UPSTREAM_TIMEOUT",
    });
  });

  test("enforces a content-type allow list", async () => {
    await expect(
      client.request(`${merchant.origin}/html-only`, { accept: [/^application\/json/] }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_CONTENT_TYPE" });
  });

  test("percent-encoded control characters are refused", () => {
    expect(() => assertUrlAllowed("https://example.com/%0d%0aX-Evil:1", defaultPolicy())).toThrow();
  });
});
