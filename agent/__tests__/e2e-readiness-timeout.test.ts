import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const workflow = readFileSync(resolve(process.cwd(), '../.github/workflows/e2e.yml'), 'utf8');

describe('bounded E2E readiness requests (#360)', () => {
  it('gives every readiness curl a connection and total timeout', () => {
    const curls = workflow.split('\n').filter((l) => l.includes('localhost:88') && l.includes('curl'));
    expect(curls.length).toBeGreaterThanOrEqual(2);
    for (const line of curls) {
      expect(line).toContain('--connect-timeout');
      expect(line).toContain('--max-time');
    }
  });
});
