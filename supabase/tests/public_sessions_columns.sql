-- Schema test for issue #416: assert public session reads expose only the reviewed columns.
-- Run against a disposable local PostgreSQL/Supabase database after migrations are applied.
-- Fails if the public_sessions view projection changes unexpectedly.

BEGIN;

-- Expected reviewed public columns of public_sessions, in order.
CREATE TEMP TABLE expected_public_sessions_columns (
  ordinal_position integer NOT NULL,
  column_name text NOT NULL
) ON COMMIT DROP;

INSERT INTO expected_public_sessions_columns (ordinal_position, column_name) VALUES
  (1, 'id'),
  (2, 'user_id'),
  (3, 'title'),
  (4, 'created_at'),
  (5, 'updated_at');

-- Inspect the view metadata as the anon role.
SET LOCAL ROLE anon;

CREATE TEMP TABLE actual_public_sessions_columns ON COMMIT DROP AS
SELECT ordinal_position, column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'public_sessions';

RESET ROLE;

DO $$
DECLARE
  missing text;
  unexpected text;
BEGIN
  SELECT string_agg(e.column_name, ', ' ORDER BY e.ordinal_position)
  INTO missing
  FROM expected_public_sessions_columns e
  LEFT JOIN actual_public_sessions_columns a
    ON a.column_name = e.column_name
  WHERE a.column_name IS NULL;

  SELECT string_agg(a.column_name, ', ' ORDER BY a.ordinal_position)
  INTO unexpected
  FROM actual_public_sessions_columns a
  LEFT JOIN expected_public_sessions_columns e
    ON e.column_name = a.column_name
  WHERE e.column_name IS NULL;

  IF missing IS NOT NULL OR unexpected IS NOT NULL THEN
    RAISE EXCEPTION
      'public_sessions projection changed: missing=[%], unexpected=[%]',
      coalesce(missing, ''), coalesce(unexpected, '');
  END IF;
END $$;

ROLLBACK;
