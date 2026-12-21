import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createServer } from 'node:http';

const closeSpy = vi.fn();
const listenSpy = vi.fn();

vi.mock('node:http', () => ({
  createServer: vi.fn(() => ({
    listen: listenSpy,
    close: closeSpy,
  })),
}));

const payRequestMock = vi.fn();

vi.mock('@x402/fetch', () => ({
  wrapFetchWithPayment: vi.fn(() => payRequestMock),
}));

vi.mock('@x402/evm/exact/client', () => ({
  ExactEvmScheme: vi.fn(),
}));

vi.mock('viem/accounts', () => ({
  privateKeyToAccount: vi.fn(() => ({ address: '0x0000000000000000000000000000000000000001' })),
}));

vi.mock('viem', () => ({
  createWalletClient: vi.fn(() => ({})),
  http: vi.fn(),
}));

vi.mock('viem/chains', () => ({
  baseSepolia: { id: 84532 },
}));

vi.mock('@x402/core/client', () => ({
  x402Client: vi.fn(() => ({ register: vi.fn() })),
}));

vi.mock('@x402/evm', () => ({
  toClientEvmSigner: vi.fn(() => ({})),
}));

vi.mock('dotenv/config', () => ({}));

const runMockInference = vi.fn();

vi.mock('./index.js', async () => {
  const actual = await vi.importActual<typeof import('./index.js')>('./index.js');
  return {
    ...actual,
    runMockInference,
  };
});

describe('mock inference listener lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PRIVATE_KEY = '0x' + '1'.repeat(64);
    process.env.RESOURCE_SERVER_URL = 'http://localhost:4021';
  });

  afterEach(() => {
    delete process.env.PRIVATE_KEY;
    delete process.env.RESOURCE_SERVER_URL;
  });

  it('closes the server after a failed inference request', async () => {
    payRequestMock.mockRejectedValueOnce(new Error('payment rejected'));

    const { startMockInferenceServer } = await import('./index.js');

    await expect(startMockInferenceServer()).rejects.toThrow('payment rejected');

    expect(createServer).toHaveBeenCalled();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
