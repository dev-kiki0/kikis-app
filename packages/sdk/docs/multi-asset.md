# Multi-Asset Selection

When a manifest contains more than one asset, `selectAsset` filters the
manifest's asset array down to the assets that match the requested mode and
endpoint, then returns the first match:

```ts
return eligible[0]!
```

Because the selector returns `eligible[0]`, **manifest asset array order
controls default selection**. When multiple assets match the same mode and
endpoint, the asset listed first in the manifest is selected. Treat array
order as the provider's preference: put the preferred default asset first.

## Tie case

Given two assets that are both eligible for the same mode and endpoint:

```ts
const assetA = { id: 'asset-a', mode: 'testnet', endpoint: 'https://a.example' };
const assetB = { id: 'asset-b', mode: 'testnet', endpoint: 'https://b.example' };
```

`selectAsset` returns the first eligible asset in array order:

| Manifest asset order | Selected asset |
| --- | --- |
| `[assetA, assetB]` | `assetA` |
| `[assetB, assetA]` | `assetB` |

To change the default selection, reorder the assets in the manifest rather
than relying on any other tie-breaker.
