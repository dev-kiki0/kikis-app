import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const readme = readFileSync(resolve(process.cwd(), 'README.md'), 'utf8');
const script = readFileSync(resolve(process.cwd(), 'src/recover-sessions.ts'), 'utf8');

describe('manual recovery documentation (#359)', () => {
  it('documents the command and required settings', () => {
    expect(readme).toContain('recover-sessions');
    expect(readme).toContain('SUPABASE_URL');
    expect(readme).toContain('SUPABASE_SERVICE_KEY');
  });
  it('cross-checks every printed counter against the script', () => {
    for (const field of ['orphanedCount', 'recoveredCount', 'skippedCount', 'failedCount']) {
      expect(script, `summary field ${field} changed`).toContain(field);
    }
    expect(readme).toContain('Orphaned sessions found');
    expect(readme).toContain('Successfully recovered');
    expect(readme).toContain('Skipped (incomplete data)');
    expect(readme).toContain('Failed');
  });
});
