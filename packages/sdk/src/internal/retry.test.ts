import { describe, expect, it, vi } from 'vitest';
import { retry } from './retry';

describe('retry', () => {
  it('rejects maxAttempts of zero before calling the operation', async () => {
    const operation = vi.fn(async () => 'ok');

    await expect(retry(operation, { maxAttempts: 0 })).rejects.toThrow(
      /maxAttempts/i,
    );
    expect(operation).not.toHaveBeenCalled();
  });
});
