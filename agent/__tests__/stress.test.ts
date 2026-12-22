import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { sanitizeSecrets } from "../src/sanitize-secrets.js";
import {
  detectNetworkDiscrepancies,
  probeAgent,
  runStress,
} from "../src/stress.js";

test("sanitizes testnet and dummy Stellar secret keys", () => {
  const testnetKey = `S${"A".repeat(55)}`;
  const dummyKey = `S${"Z".repeat(55)}`;
  const sanitized = sanitizeSecrets(`testnet=${testnetKey} dummy=${dummyKey}`);

  assert.equal(sanitized, "testnet=S***... dummy=S***...");
  assert.ok(!sanitized.includes(testnetKey));
  assert.ok(!sanitized.includes(dummyKey));
});

test("does not redact strings that are not 56-character Stellar secrets", () => {
  const shortKey = `S${"A".repeat(54)}`;
  const extendedKey = `S${"A".repeat(56)}`;

  assert.equal(
    sanitizeSecrets(`${shortKey} ${extendedKey}`),
    `${shortKey} ${extendedKey}`,
  );
});

test("detectNetworkDiscrepancies reports provider and wallet mismatches", () => {
  assert.deepEqual(
    detectNetworkDiscrepancies(
      "testnet",
      { status: 200, network: "testnet" },
      { status: 200, network: "testnet" },
    ),
    [],
  );

  const warnings = detectNetworkDiscrepancies(
    "testnet",
    { status: 200, network: "testnet" },
    { status: 200, network: "mainnet" },
  );
  assert.equal(warnings.length, 2);
  assert.match(warnings[0]!, /Provider B.*mainnet.*testnet/);
  assert.match(warnings[1]!, /Provider A.*testnet.*Provider B.*mainnet/);
});

test("runStress logs network discrepancy before paid execution with mocked testnet/mainnet health replies", async () => {
  const events: string[] = [];
  const walletSecret = Keypair.random().secret();

  const result = await runStress({
    walletNetwork: "testnet",
    agentSecret: walletSecret,
    commitmentSecret: "test-commitment-secret",
    providerAUrl: "http://provider-a.local",
    providerBUrl: "http://provider-b.local",
    concurrentAgents: 1,
    paymentsPerSession: 1,
    writeOutputs: false,
    exitOnFailure: false,
    log: () => {},
    logError: (...values: unknown[]) => {
      events.push(`warn:${values.map(String).join(" ")}`);
    },
    getHealth: async (baseUrl: string) => {
      if (baseUrl === "http://provider-a.local") {
        return { status: 200, network: "testnet" };
      }
      return { status: 200, network: "mainnet" };
    },
    probe: async () => [
      { phase: "manifest-get", ms: 1, ok: true },
      { phase: "stream-unpaid", ms: 1, ok: true },
      { phase: "price-unpaid", ms: 1, ok: true },
    ],
    createClient: ({ network }) => {
      assert.equal(network, "testnet");
      return {
        pay: async (_url, opts) => {
          events.push(`pay:${opts?.forceMode}`);
          return {
            data: {},
            status: 200,
            mode: opts?.forceMode ?? "x402",
            txHash: "mock-tx-hash",
          };
        },
        openSession: async () => {
          events.push("openSession");
          return {
            channelId: "mock-channel",
            async *stream() {
              yield { ok: true };
            },
            close: async () => ({
              closeTxHash: "mock-close-hash",
              totalSettled: "1",
              vouchersIssued: 1,
            }),
          } as unknown as Awaited<
            ReturnType<
              import("@kikis-app/kikis-app").KikisAppClient["openSession"]
            >
          >;
        },
      };
    },
  });

  assert.equal(result.discrepancies.length, 2);
  const firstWarnIdx = events.findIndex(
    (e) =>
      e.startsWith("warn:") && e.includes("mainnet") && e.includes("testnet"),
  );
  const firstPayIdx = events.findIndex(
    (e) => e.startsWith("pay:") || e === "openSession",
  );
  assert.ok(firstWarnIdx !== -1, "expected network mismatch warning");
  assert.ok(firstPayIdx !== -1, "expected mocked paid execution");
  assert.ok(
    firstWarnIdx < firstPayIdx,
    "warning must be logged before paid execution",
  );
});

test("runStress wallMs excludes delayed initial health probes and report clarifies scope", async () => {
  const logs: string[] = [];
  const processStart = performance.now();

  const result = await runStress({
    walletNetwork: "testnet",
    agentSecret: "",
    commitmentSecret: "",
    providerAUrl: "http://provider-a.local",
    providerBUrl: "http://provider-b.local",
    concurrentAgents: 1,
    paymentsPerSession: 1,
    writeOutputs: false,
    exitOnFailure: false,
    log: (...values: unknown[]) => {
      logs.push(values.map(String).join(" "));
    },
    logError: () => {},
    getHealth: async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return { status: 200, network: "testnet" };
    },
    probe: async () => [
      { phase: "manifest-get", ms: 1, ok: true },
      { phase: "stream-unpaid", ms: 1, ok: true },
      { phase: "price-unpaid", ms: 1, ok: true },
    ],
  });

  const elapsedMs = performance.now() - processStart;
  assert.ok(
    elapsedMs >= 100,
    `expected delayed health probes to take >= 100ms, got ${elapsedMs}`,
  );
  assert.ok(
    result.wallMs < elapsedMs - 80,
    `expected wallMs (${result.wallMs}) to exclude initial health probes (elapsed ${elapsedMs})`,
  );
  assert.match(result.report, /excludes initial health probes/i);
  assert.ok(
    logs.some((line) => /excluding initial health probes/i.test(line)),
    "console summary must clarify that initial health probes are excluded",
  );
});

test("runStress rejects paid samples whose returned mode differs from requested forceMode", async () => {
  const walletSecret = Keypair.random().secret();

  const result = await runStress({
    walletNetwork: "testnet",
    agentSecret: walletSecret,
    commitmentSecret: "",
    providerAUrl: "http://provider-a.local",
    providerBUrl: "http://provider-b.local",
    concurrentAgents: 1,
    paymentsPerSession: 1,
    writeOutputs: false,
    exitOnFailure: false,
    log: () => {},
    logError: () => {},
    getHealth: async () => ({ status: 200, network: "testnet" }),
    probe: async () => [
      { phase: "manifest-get", ms: 1, ok: true },
      { phase: "stream-unpaid", ms: 1, ok: true },
      { phase: "price-unpaid", ms: 1, ok: true },
    ],
    createClient: () => ({
      pay: async (_url, opts) => ({
        data: {},
        status: 200,
        // Return mpp-charge even when x402 was requested
        mode: "mpp-charge",
        txHash: `mock-tx-${opts?.forceMode ?? "unknown"}`,
      }),
      openSession: async () => {
        throw new Error("should not open session");
      },
    }),
  });

  const x402Sample = result.samples.find((s) => s.phase === "x402-paid");
  const mppSample = result.samples.find((s) => s.phase === "mpp-charge-paid");

  assert.ok(x402Sample, "expected x402-paid sample");
  assert.equal(x402Sample.ok, false);
  assert.match(x402Sample.error ?? "", /ModeMismatch/);

  assert.ok(mppSample, "expected mpp-charge-paid sample");
  assert.equal(mppSample.ok, true);
});

test("probeAgent distinguishes HTTP 503 responses from thrown transport errors", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/.well-known/kikis-app.json")) {
      return new Response("service unavailable", { status: 503 });
    }
    if (url.endsWith("/stream/orderbook")) {
      throw new TypeError("fetch failed");
    }
    return new Response("payment required", { status: 402 });
  });

  const samples = await probeAgent(
    "http://provider-a.local",
    "http://provider-b.local",
  );

  const manifest = samples.find((s) => s.phase === "manifest-get");
  const stream = samples.find((s) => s.phase === "stream-unpaid");
  const price = samples.find((s) => s.phase === "price-unpaid");

  assert.equal(manifest?.ok, false);
  assert.equal(manifest?.error, "HTTP 503");

  assert.equal(stream?.ok, false);
  assert.match(stream?.error ?? "", /^TransportError: TypeError/);
  assert.ok(!stream?.error?.includes("HTTP 0"));

  assert.equal(price?.ok, true);
  assert.equal(price?.error, undefined);
});
