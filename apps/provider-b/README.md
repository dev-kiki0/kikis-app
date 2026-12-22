# Provider B Worker

## Health endpoint

The `/health` response includes a `registry` field. This field reports **configuration presence only**: it is set to `connected` when both `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` environment values are present, and `not configured` otherwise.

```ts
registry: env.SUPABASE_URL && env.SUPABASE_SERVICE_KEY ? 'connected' : 'not configured',
```

No Supabase query is performed to produce this value, so `connected` does **not** confirm that the registry is reachable or that the credentials are valid. It only indicates that the required environment values have been supplied.

### Example output

With an offline registry stub (no network access) and both environment values set:

```json
{
  "registry": "connected"
}
```

If either `SUPABASE_URL` or `SUPABASE_SERVICE_KEY` is missing:

```json
{
  "registry": "not configured"
}
```
