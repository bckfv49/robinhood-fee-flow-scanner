# How Fee Flow ranks pools

A $200 fee can mean very different things in a thin market and a deep one. The scanner compares that fee with the capital needed to supply the observed liquidity over a common price band. It recalculates the denominator on every swap.

## Inputs

The [Robinhood Chain RPC](https://docs.robinhood.com/chain/connecting/) must return chain ID 4663. The scanner reads logs in consecutive batches and checks the parent hash at the boundary. The server reads timestamps from block headers. On GitHub Pages, the browser checks RPC log timestamps against the batch bounds, checks that logs from the same block agree and looks up missing timestamps by block hash and height. Both modes check the batch end again before publishing it. A changed hash triggers a fresh rolling window. Confirmations reduce exposure to reorgs but cannot guarantee L1 finality.

The Pages scanner saves batches of public data in IndexedDB and prunes old batches on each write. To restore a window it follows parent hashes and block numbers backward from the newest stored batch. It rejects a tip more than 180 seconds or 1,800 blocks behind and checks the stored tip’s hash and timestamp against the current provider. This checks continuity without downloading every log again. Clearing site data removes the cache, watchlist and saved screens.

| Contract | Address | Check |
| --- | --- | --- |
| [v3 factory](https://github.com/Uniswap/sdks/blob/main/sdks/sdk-core/src/addresses.ts) | `0x1f7d7550b1b028f7571e69a784071f0205fd2efa` | Compare the emitter to `getPool(token0, token1, fee)` |
| [v4 PoolManager](https://developers.uniswap.org/docs/protocols/v4/deployments) | `0x8366a39cc670b4001a1121b8f6a443a643e40951` | Accept v4 events only from this address |
| [v4 PositionManager](https://github.com/Uniswap/v4-periphery/blob/main/src/PositionManager.sol) | `0x58daec3116aae6d93017baaea7749052e8a04fa7` | For older pools, look up the first 25 bytes of the ID and check the full key hash |
| v4 StateView | `0xf3334192d15450cdd385c8b70e03f9a6bd9e673b` | Read protocol settings and the native/USDG reference price |

New v4 keys are also read from `Initialize`. A pool created outside the indexed range may be missing from PositionManager. Such logs are excluded, along with v3 forks and swaps with zero active liquidity. Excluded logs in the network panel cover overlapping batches. The unpriced count covers only the selected seconds before any screen filters. Row totals and chart intervals use exact timestamp boundaries.

## Calculation

Let `s = sqrtPriceX96 / 2^96` and `L` be the post-swap active liquidity. In raw token units, the virtual reserves are `R0 = L / s` and `R1 = L × s`. For the log-symmetric price range `[P / 1.01, P × 1.01]`, the [Uniswap amount deltas](https://github.com/Uniswap/v3-core/blob/main/contracts/libraries/SqrtPriceMath.sol) give the following approximation.

```text
band       = 2 × (1 − 1 / √1.01)
turnover   = raw input / R_input
LP rate    = (swap pips − protocol pips) / 1,000,000
depth      = band × value of one virtual reserve
LP fees    = turnover × value of one virtual reserve × LP rate
yield (bp) = Σ (10,000 × turnover × LP rate / band)
```

Unit conversion cancels in the ratio. The model uses floating-point arithmetic after decoding integer event fields. The table shows the last observed depth. Dividing the sum of fees by that last depth will generally give a different result.

- [v3](https://github.com/Uniswap/v3-core/blob/main/contracts/UniswapV3Pool.sol) reports positive pool input. The low or high nibble of `feeProtocol` is the divisor for that input side. Zero means no protocol cut.
- [v4](https://github.com/Uniswap/v4-core/blob/main/src/libraries/Pool.sol) reports negative caller input. The swap log contains the effective combined fee, including dynamic overrides. Subtract the appropriate 12-bit directional protocol rate.
- Protocol settings come from the end of each batch. Fee changes within a batch, integer rounding at tick crossings and custom hook deltas can make estimates differ from collected fees.

## Dollar estimates

The [USDG contract](https://docs.paxos.com/guides/stablecoin/usdg/mainnet) at `0x5fc5360d0400a0fd4f2af552add042d716f1d168` is valued at $1. Otherwise, native ETH and [WETH](https://robinhoodchain.blockscout.com/address/0x0bd7d308f8e1639fab988df18a8011f41eacad73) use the batch-end spot price of native ETH/USDG at 500 pips, tick spacing 10, with no hook. The reference ID is checked against that key in the test suite.

Input is valued at the post-swap pool price. Large trades, price manipulation and stablecoin deviations can distort dollar figures. For tokenized shares the values refer to raw on-chain balances. No stock multiplier is required for the reserve ratio. Unquoted pools retain a basis-point score and have null dollar fields. No token is recognized as a quote asset by symbol alone.

## Comparing activity

A single routed transaction can swap against the same pool several times. Within each pool, Fee Flow groups the swap contributions by transaction hash before choosing the largest. **Top tx** is that transaction’s share of total fee yield. With zero yield the share is undefined. Any maximum share below 100% requires a defined value, so a pool with no fees drops out of that screen. **Without top tx** subtracts its contribution while holding all the other observed events fixed. A different trading path could have changed the price and liquidity.

The change below a pool’s score is measured in basis points. For a window of length `s` ending at `t`, the current interval is `(t − s, t]` and the previous one is `(t − 2s, t − s]`. A pool with no prior swaps starts at zero when coverage is complete. If indexing starts during the previous interval or later, the prior value is null and the change is hidden. Coverage must begin before the first included second because several blocks can share a timestamp.

A pool with any unquoted swaps has null fee and volume totals for that window. The chart excludes that pool from dollar series and includes it in swap counts. The map ranks positive, priced LP fees after filtering. Its color encodes the largest transaction’s share of yield in four bands bounded by 25%, 50% and 75%.

## Reproducing a row

The report includes swaps in `(end − seconds, end]`, using Unix seconds. The server divides the requested duration into 60 buckets and clips the visible range to available history. During browser startup, the chart adapts to the available seconds. The last bucket ends at the report time. For index `i`, the inclusive bucket end is `end − (59 − i) × bucketSeconds`. Each sparse bucket contains its zero-based index, LP fees in USD, volume in USD, swap count and yield in basis points. For a pinned view, send the same pool ID, window, `end`, `block` and `hash` (the report’s `blockHash`) to `/api/swaps`. Pinning the block excludes later blocks in the same second. If the batch expires or its hash changes, refresh the report after HTTP 409. Add the per-event `bps` fields to reproduce the score. Use the transaction hash and log number to locate a swap in Blockscout.

The included recording has two direct USDG inputs checked by `npm run verify:chain`.

| Receipt | Log | USDG input | Estimated LP fee in USDG |
| --- | ---: | ---: | ---: |
| [v3](https://robinhoodchain.blockscout.com/tx/0x4d8138e02436648a2fd8dc73db4b95f9b9d816d05d3d8fb6d24d67eb6ca5d796) | 7 | 371.558539 | 0.139334452125 |
| [v4](https://robinhoodchain.blockscout.com/tx/0xe95c59bec4da9485b9ff06b99b49141954a9f76512f19dfc77b15d616643b1f4) | 6 | 172.225099 | 0.860436594604 |

The receipt check validates block identity, time, emitter, input amount and fee arithmetic. It uses the recorded protocol cut. It does not reconstruct each LP position or prove that a wallet collected a given amount.

For a custom historical range, run `npm run capture:archive -- END_BLOCK COUNT` with an archive RPC. The command replaces the local recording. Batch-end quotes can differ when a range is partitioned differently.
