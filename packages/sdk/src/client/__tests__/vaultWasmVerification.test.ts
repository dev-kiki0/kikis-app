import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { rpc } from "@stellar/stellar-sdk";
import { KikisAppSecurityError } from "../../errors.js";
import { verifyVaultContractWasm } from "../AgentVault.js";

const CONTRACT = "CAX5IDLC2XHGQSEA2YN3LPLZ7EXLMRXYX3HFJGKFXS6B7OQXBKWO44LT";
const EXPECTED_HASH = "11".repeat(32);

const serverPrototype = rpc.Server.prototype as unknown as {
  getContractData: typeof rpc.Server.prototype.getContractData;
};
const originalGetContractData = serverPrototype.getContractData;

function mockSorobanResponse(actualHash: string): void {
  serverPrototype.getContractData = (async () => ({
    val: {
      contractData: () => ({
        val: () => ({
          instance: () => ({
            executable: () => ({
              wasmHash: () => Buffer.from(actualHash, "hex"),
            }),
          }),
        }),
      }),
    },
  })) as typeof serverPrototype.getContractData;
}

afterEach(() => {
  serverPrototype.getContractData = originalGetContractData;
});

test("verifyVaultContractWasm accepts the expected hash from Soroban RPC", async () => {
  mockSorobanResponse(EXPECTED_HASH);

  await assert.doesNotReject(
    verifyVaultContractWasm(CONTRACT, EXPECTED_HASH, {
      rpcUrl: "http://localhost:8000",
    }),
  );
});

test("verifyVaultContractWasm rejects a tampered Wasm hash from Soroban RPC", async () => {
  mockSorobanResponse("22".repeat(32));

  await assert.rejects(
    verifyVaultContractWasm(CONTRACT, EXPECTED_HASH, {
      rpcUrl: "http://localhost:8000",
    }),
    (error: unknown) =>
      error instanceof KikisAppSecurityError &&
      /hash mismatch/.test(error.message),
  );
});

test("verifyVaultContractWasm rejects when no contract instance exists on Soroban RPC", async () => {
  serverPrototype.getContractData =
    (async () => ({})) as unknown as typeof serverPrototype.getContractData;

  await assert.rejects(
    verifyVaultContractWasm(CONTRACT, EXPECTED_HASH, {
      rpcUrl: "http://localhost:8000",
    }),
    (error: unknown) =>
      error instanceof KikisAppSecurityError &&
      /No contract instance found/.test(error.message),
  );
});

test("verifyVaultContractWasm accepts an uppercase 0X-prefixed Wasm hash pin", async () => {
  const mixedHash = "1a2b3c4d".repeat(8);
  mockSorobanResponse(mixedHash);

  await assert.doesNotReject(
    verifyVaultContractWasm(CONTRACT, `0X${mixedHash.toUpperCase()}`, {
      rpcUrl: "http://localhost:8000",
    }),
  );
});

test("verifyVaultContractWasm rejects with a typed error when RPC stays pending past the deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  serverPrototype.getContractData = (() =>
    new Promise(() => {})) as unknown as typeof serverPrototype.getContractData;

  const verification = verifyVaultContractWasm(CONTRACT, EXPECTED_HASH, {
    rpcUrl: "http://localhost:8000",
    rpcTimeoutMs: 500,
  });
  t.mock.timers.tick(500);

  await assert.rejects(
    verification,
    (error: unknown) =>
      error instanceof KikisAppSecurityError &&
      error.cause instanceof Error &&
      /timed out after 500ms/.test(error.cause.message),
  );
});

test("verifyVaultContractWasm clears its timeout timer when RPC succeeds before the deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const clearTimeoutSpy = t.mock.method(globalThis, "clearTimeout");
  mockSorobanResponse(EXPECTED_HASH);

  await assert.doesNotReject(
    verifyVaultContractWasm(CONTRACT, EXPECTED_HASH, {
      rpcUrl: "http://localhost:8000",
      rpcTimeoutMs: 500,
    }),
  );

  assert.equal(clearTimeoutSpy.mock.callCount(), 1);
  t.mock.timers.tick(500);
});
