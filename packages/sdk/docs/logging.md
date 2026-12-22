# Logging

The SDK logger accepts structured fields alongside a message. How those fields are delivered depends on the sink.

## Default console sink

The default console sink forwards **only the field values** as positional arguments to the console method. Field names are not included in the console output.

```ts
logger.info('request completed', { method: 'GET', status: 200 })
// console.info('request completed', 'GET', 200)
```

This matches the implementation in `packages/sdk/src/internal/logger.ts`:

```ts
const values = fields ? Object.values(fields) : []
```

## Injected sinks

When you inject a custom sink, it receives the **original field names** as structured fields rather than positional values.

```ts
const sink = (level, message, fields) => {
  // fields is { method: 'GET', status: 200 }
}

logger.info('request completed', { method: 'GET', status: 200 })
// sink('info', 'request completed', { method: 'GET', status: 200 })
```

## Comparison

Using two named fields, `{ method: 'GET', status: 200 }`:

| Sink | Payload |
| --- | --- |
| Default console sink | `console.info('request completed', 'GET', 200)` — values only, positional |
| Injected sink | `sink('info', 'request completed', { method: 'GET', status: 200 })` — original field names preserved |

If you need field names in your logs, inject a custom sink instead of relying on the default console sink.
