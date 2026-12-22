import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { sanitizeSecrets } from "../src/sanitize-secrets.js";
import {
  detectNetworkDiscrepancies,
  runStress,
  summarizePhaseLatencies,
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

test("summarizePhaseLatencies marks all-failed phases as unavailable", () => {
  const phases = summarizePhaseLatencies([
    { phase: "pay-x402", ms: 5, ok: false },
    { phase: "pay-x402", ms: 7, ok: false },
  ]);

  assert.deepEqual(phases, []);
});

test("summarizePhaseLatencies distinguishes all-failed from fast successful phases", () => {
  const phases = summarizePhaseLatencies([
    { phase: "pay-x402", ms: 5, ok: false },
    { phase: "manifest-get", ms: 1, ok: true },
  ]);

  assert.equal(phases.length, 1);
  assert.equal(phases[0]!.phase, "manifest-get");
  assert.equal(phases[0]!.min, 1);
  assert.equal(phases[0]!.samples, 1);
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

test("runStress reports unavailable latency for all-failed phases", async () => {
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
    logError: () => {},
    getHealth: async () => ({ status: 200, network: "testnet" }),
    probe: async () => [{ phase: "manifest-get", ms: 1, ok: true }],
    createClient: () => ({
      pay: async () => {
        throw new Error("payment failed");
      },
      openSession: async () => {
        throw new Error("session failed");
      },
    }),
  });

  const payPhase = result.phases.find((p) => p.phase === "pay-x402");
  assert.equal(payPhase, undefined);
  const manifestPhase = result.phases.find((p) => p.phase === "manifest-get");
  assert.equal(manifestPhase?.min, 1);
});
