# Document the manual session recovery command (#359)

## Summary
The package exposes `recover-sessions`, but the agent README only documented the
normal runner. The command, its required settings and the meaning of every
result counter are now documented and cross-checked against the script.

## Changes
- `agent/README.md`: new "Manual session recovery" section with the command,
  mandatory `SUPABASE_URL`/`SUPABASE_SERVICE_KEY`, optional `STELLAR_NETWORK`,
  and a table interpreting all four summary counters.
- `agent/__tests__/recover-sessions-docs.test.ts` (new): asserts the documented
  fields still match the script's printed summary.

## Acceptance criteria
- [x] Documented command and fields cross-checked against the script.

## Validation
Focused test included; not executed here (node_modules not installed).

closes #359
