import { useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface TxLogFilter {
  limit?: number;
  address?: string;
  status?: string;
  mode?: 'x402' | 'mpp-charge' | 'mpp-session' | 'mpp-session-ws';
}

export interface TxLogEntry {
  id: string;
  address?: string;
  status?: string;
  created_at?: string;
  [key: string]: unknown;
}

export interface UseTxLogOptions {
  client: SupabaseClient;
  filter?: TxLogFilter;
  table?: string;
}

const DEFAULT_LIMIT = 100;

/**
 * Normalize a requested row limit into a safe, non-negative integer.
 *
 * Semantics:
 * - undefined / null / NaN -> DEFAULT_LIMIT
 * - zero or negative -> 0 (no rows)
 * - fractional -> floored to an integer
 */
export function normalizeTxLogLimit(limit?: number | null): number {
  if (limit === undefined || limit === null || Number.isNaN(limit)) {
    return DEFAULT_LIMIT;
  }
  if (!Number.isFinite(limit)) {
    return limit > 0 ? DEFAULT_LIMIT : 0;
  }
  const floored = Math.floor(limit);
  return floored <= 0 ? 0 : floored;
}

export function useTxLog({ client, filter, table = 'tx_log' }: UseTxLogOptions) {
  const [entries, setEntries] = useState<TxLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const limit = normalizeTxLogLimit(filter?.limit);
  const limitRef = useRef(limit);
  limitRef.current = limit;

  const filterKey = useMemo(
    () => JSON.stringify({ address: filter?.address, status: filter?.status, limit }),
    [filter?.address, filter?.status, limit],
  );

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);

      if (limit === 0) {
        if (!cancelled) {
          setEntries([]);
          setLoading(false);
        }
        return;
      }

      let query = client.from(table).select('*');
      if (filter?.address) query = query.eq('address', filter.address);
      if (filter?.status) query = query.eq('status', filter.status);

      const { data, error: queryError } = await query.limit(limit);

      if (cancelled) return;

      if (queryError) {
        setError(queryError as Error);
        setEntries([]);
      } else {
        setEntries((data as TxLogEntry[]) ?? []);
      }
      setLoading(false);
    }

    load();

    return () => {
      cancelled = true;
    };
  }, [client, table, filter?.address, filter?.status, limit, filterKey]);

  useEffect(() => {
    const channel = client
      .channel(`tx_log:${table}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table },
        (payload) => {
          const currentLimit = limitRef.current;
          if (currentLimit === 0) return;

          setEntries((prev) => {
            const next = [payload.new as TxLogEntry, ...prev];
            return next.slice(0, currentLimit);
          });
        },
      )
      .subscribe();

    return () => {
      client.removeChannel(channel);
    };
  }, [client, table]);

  return { entries, loading, error, limit };
}
