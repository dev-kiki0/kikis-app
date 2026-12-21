import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CircuitBreaker } from '../retry';

describe('CircuitBreaker failure-window boundaries', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the failure window active at the exact boundary', () => {
    const windowMs = 1000;
    const breaker = new CircuitBreaker({ windowMs, failureThreshold: 2 });

    breaker.recordFailure();
    vi.advanceTimersByTime(windowMs);

    // now - firstFailureAt === windowMs: strict comparison keeps window active
    breaker.recordFailure();

    expect(breaker.getFailureCount()).toBe(2);
  });

  it('resets failure counting one millisecond beyond the boundary', () => {
    const windowMs = 1000;
    const breaker = new CircuitBreaker({ windowMs, failureThreshold: 2 });

    breaker.recordFailure();
    vi.advanceTimersByTime(windowMs + 1);

    // now - firstFailureAt === windowMs + 1: window expired, count resets
    breaker.recordFailure();

    expect(breaker.getFailureCount()).toBe(1);
  });
});
