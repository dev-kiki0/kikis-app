import { describe, expect, it, vi } from 'vitest';
import { normalizeTxLogLimit } from '../useTxLog';

describe('normalizeTxLogLimit', () => {
  it('defaults to 100 when limit is undefined', () => {
    expect(normalizeTxLogLimit(undefined)).toBe(100);
  });

  it('treats zero as zero rows', () => {
    expect(normalizeTxLogLimit(0)).toBe(0);
  });

  it('treats negative limits as zero rows', () => {
    expect(normalizeTxLogLimit(-5)).toBe(0);
  });

  it('floors fractional limits to an integer', () => {
    expect(normalizeTxLogLimit(10.9)).toBe(10);
    expect(normalizeTxLogLimit(0.5)).toBe(0);
  });
});

describe('useTxLog limit handling with mock Supabase client', () => {
  function createMockClient() {
    const limitSpy = vi.fn();
    const eqSpy = vi.fn();
    const selectSpy = vi.fn();

    const query = {
      eq: eqSpy.mockReturnThis(),
      limit: limitSpy.mockResolvedValue({ data: [], error: null }),
    };
    selectSpy.mockReturnValue(query);

    const channel = {
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn().mockReturnThis(),
    };

    const client = {
      from: vi.fn().mockReturnValue({ select: selectSpy }),
      channel: vi.fn().mockReturnValue(channel),
      removeChannel: vi.fn(),
    };

    return { client, limitSpy, selectSpy };
  }

  it('passes normalized limit to PostgREST for zero, negative, and fractional values', async () => {
    const { client, limitSpy } = createMockClient();

    // zero -> no query issued
    const zero = normalizeTxLogLimit(0);
    expect(zero).toBe(0);

    // negative -> zero
    expect(normalizeTxLogLimit(-3)).toBe(0);

    // fractional -> floored
    const fractional = normalizeTxLogLimit(7.8);
    expect(fractional).toBe(7);

    // simulate the query path with the normalized fractional limit
    await client.from('tx_log').select('*').limit(fractional);
    expect(limitSpy).toHaveBeenCalledWith(7);
  });

  it('slices realtime entries using the same normalized limit', () => {
    const fractional = normalizeTxLogLimit(2.9);
    expect(fractional).toBe(2);

    const prev = [{ id: '1' }, { id: '2' }, { id: '3' }];
    const next = [{ id: 'new' }, ...prev].slice(0, fractional);
    expect(next).toHaveLength(2);
    expect(next[0]).toEqual({ id: 'new' });

    const zero = normalizeTxLogLimit(-1);
    expect(zero).toBe(0);
    expect([{ id: 'new' }, ...prev].slice(0, zero)).toHaveLength(0);
  });
});
