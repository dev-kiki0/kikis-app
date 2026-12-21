-- Restrict anonymous session reads so signed channel-close vouchers are never
-- exposed through the browser Supabase anon key.

DROP POLICY IF EXISTS "public_read_sessions" ON sessions;

CREATE OR REPLACE VIEW public_sessions AS
  SELECT
    id,
    channel_id,
    payee,
    payer,
    cumulative_amount,
    status,
    network,
    opened_at,
    updated_at,
    settlement_tx_hash,
    open_tx_hash,
    voucher_count
  FROM sessions;

GRANT SELECT ON public_sessions TO anon, authenticated;

-- Realtime publishes whole changed rows. Do not publish `sessions` because rows
-- contain last_signature, a broadcastable channel-close authorization.
ALTER PUBLICATION supabase_realtime DROP TABLE IF EXISTS sessions;

-- Schema test: assert the public projection of public_sessions matches the
-- reviewed column list. Fails if the view's columns change unexpectedly.
DO $$
DECLARE
  expected_columns text[] := ARRAY[
    'id',
    'channel_id',
    'payee',
    'payer',
    'cumulative_amount',
    'status',
    'network',
    'opened_at',
    'updated_at',
    'settlement_tx_hash',
    'open_tx_hash',
    'voucher_count'
  ];
  actual_columns text[];
BEGIN
  SELECT array_agg(attname ORDER BY attnum)
    INTO actual_columns
    FROM pg_attribute
   WHERE attrelid = 'public.public_sessions'::regclass
     AND attnum > 0
     AND NOT attisdropped;

  IF actual_columns IS DISTINCT FROM expected_columns THEN
    RAISE EXCEPTION
      'public_sessions projection changed: expected %, got %',
      expected_columns, actual_columns;
  END IF;
END $$;
