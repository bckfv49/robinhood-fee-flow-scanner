<img src="web/mark.svg" width="72" alt="">

# Fee Flow

**[Open the live scanner →](https://bckfv49.github.io/robinhood-fee-flow-scanner/)** · [Explore a recording](https://bckfv49.github.io/robinhood-fee-flow-scanner/snapshot.html) · [View a sample report](https://bckfv49.github.io/robinhood-fee-flow-scanner/report.html)

Find out which Uniswap pools earned the most fees relative to their active liquidity on Robinhood Chain. See whether one transaction drove a spike, compare up to three pools and follow the swaps to Blockscout. The scanner runs in your browser without an account, wallet or API key.

[![Fee Flow showing a five-minute window of recorded Robinhood Chain swaps](docs/scanner.png)](https://bckfv49.github.io/robinhood-fee-flow-scanner/)

## Try it in a minute

1. [Open WETH / DELTA in the recording](https://bckfv49.github.io/robinhood-fee-flow-scanner/snapshot.html#seconds=300&pool=0xd64fbda67e1015df43fa5e49f02ca844729e5f94). The pool leads the five-minute ranking at 130.58 bp.
2. Choose **Inspect top tx**. One transaction accounts for 90.1% of the estimated fee yield. The other swaps contribute 12.86 bp. Open the timestamp to check the transaction on Blockscout.
3. Close the pool and choose **Peak 5s** below the chart to find the pools that contributed the most fees during the busiest five seconds.
4. Choose **Report** to save the selected rows as a standalone HTML file or print them to PDF. **Share** copies a link that opens the same filters.

[Compare three pools](https://bckfv49.github.io/robinhood-fee-flow-scanner/snapshot.html#seconds=300&compare=0xd64fbda67e1015df43fa5e49f02ca844729e5f94&compare=0x714442e9a611f8561a7df108d6d925132937cfb8&compare=0x31a89afd92f9397465649ad03226c52292fc1ae5) · [Open the fee map](https://bckfv49.github.io/robinhood-fee-flow-scanner/#seconds=300&layout=map) · [See broad activity](https://bckfv49.github.io/robinhood-fee-flow-scanner/#seconds=300&minSwaps=0&minTransactions=8&maxConcentration=40)

## Live on GitHub Pages

The page opens with a chart and ranked pools. **Snapshot** shows when the data was captured in UTC. You can switch periods, search and export a report while the browser connects. Transaction details load in the background. **Live** appears after the scanner verifies network data. An open detail panel keeps its original values until you close it.

After one successful online visit, browsers that allow storage can reopen the scanner without waiting for GitHub Pages. The saved snapshot, chart, search and trade details work offline. Check the UTC time on **Snapshot** when you return. The scanner requests live blocks as soon as it has a connection. A first visit or a visit after clearing site data still needs GitHub Pages.

The browser checks for updates in the background. It verifies the page and its assets together before switching versions once the previous tabs close. The cache covers only the scanner and its static assets.

GitHub Actions schedules a refresh every five minutes. Jobs can start late. A scheduled run keeps the last published page if it cannot verify a new hour of swaps. Check the UTC time and block number for freshness. The [example recording](https://bckfv49.github.io/robinhood-fee-flow-scanner/snapshot.html) stays fixed.

**1m, 5m, 15m and 1h** share one cutoff block. A build with a verified hour embeds all four reports in the HTML, so the first visit can show full charts even if both RPCs and the separate archive are slow.

The browser downloads raw swaps and checks the latest blocks in parallel. For gaps of up to 5,600 blocks it requests the missing range in one scan. It verifies the parent hash and timestamps before joining the two ranges. When the published hour is too old for one scan, the browser starts with 2,800 recent blocks and fills longer windows on demand. A slow archive download can delay that step by at most 300 ms. Public rate limits can slow this step.

Keep the tab open to follow new blocks. The scanner starts 32 blocks behind the chain tip and checks for swaps about every 12 seconds. The UTC clock and block number identify the latest completed batch. While the window fills, the indicator beside **Live** shows the time covered. For example, **12s / 5m** means the figures cover 12 seconds of the requested five minutes.

The scanner reads blocks and calculates fees in a Web Worker so you can keep using the table during updates. If the browser blocks workers, the same scanner runs in the tab.

On startup, the scanner checks the chain ID and latest block on [Pinax](https://pinax.network/chain/robinhood). If that check fails or takes longer than 500 ms with an opening archive (250 ms without one), it also checks the [Robinhood public RPC](https://docs.robinhood.com/chain/connecting/). Only the first verified provider scans the initial blocks. Both endpoints can rate-limit requests. During an interruption, the scanner marks the last report and retries automatically.

Choose **Pause** to hold the displayed block while the tab keeps scanning, then **Resume** to catch up. Changing the time window also resumes updates.

The browser stores about two hours of public blocks and swaps in IndexedDB as the scan progresses. On a reload or in a second tab it checks the latest saved block against the network and reuses the contiguous history. A full saved hour can bridge up to ten minutes away, within the 5,600-block limit. If storage is unavailable or the gap is too large, the scanner starts with recent blocks. Background tabs pause network requests. Reloading the scanner also restores the current search and filters for that tab. A shared link takes precedence. The [recording](https://bckfv49.github.io/robinhood-fee-flow-scanner/snapshot.html) is separate and always labeled **Snapshot**.

## Run locally

Use Node.js 24 and npm for continuous indexing, persistent history or Telegram delivery. The browser version supports alert previews. No wallet or signing key is required.

```sh
git clone https://github.com/bckfv49/robinhood-fee-flow-scanner.git
cd robinhood-fee-flow-scanner
npm ci
npm start
```

Open [localhost:4663](http://127.0.0.1:4663). The indexer checks the chain ID and starts 32 blocks behind the head. It reads a short initial range and fills the rolling window as new blocks arrive. A coverage note stays visible until the window is complete.

| Command | What it does |
| --- | --- |
| `npm start` | Index live swaps and serve the dashboard |
| `npm run replay` | Serve a fixed mainnet recording with external services disabled |
| `npm run pages` | Render the first screen in Chrome or Chromium using the bundled recording, then write the site to `dist/pages/` |
| `node scripts/history.ts` | Prepare an optional compressed hour of linked swaps before building Pages |
| `node scripts/opening.ts`, `node scripts/history.ts --reuse`, then `npm run pages -- --fresh` | Capture confirmed swaps and build all four opening reports without replacing the example recording |
| `npm run standalone` | Build `dist/fee-flow.html` with the recording, chart, fonts and explorer links in one file |
| `npm run capture` | Record about 15 minutes of fresh activity and replace the bundled snapshot on completion |
| `npm run verify:chain` | Compare a recorded USDG swap from each protocol with its original transaction receipt |

The recording in [data/mainnet.json.gz](data/mainnet.json.gz) covers blocks [145029011](https://robinhoodchain.blockscout.com/block/145029011) through [145037428](https://robinhoodchain.blockscout.com/block/145037428) on 23 December 2026, 17:13:59–17:29:10 UTC. It contains 8,055 swaps across 594 pools. The initial view shows the last five minutes and applies the filters below.

## Screens and controls

| Screen | Pools included |
| --- | --- |
| Active pools | At least three swaps and $1,000 in modeled depth |
| Broad activity | Positive fee yield, at least eight transactions and $1,000 in depth, with no transaction above 40% of yield |
| New pools | Created in an indexed batch overlapping the selected window |
| All pools | Every pool with a usable swap, including pools without dollar quotes |

**Trace a spike** by clicking the chart or using the arrow keys and Enter. The line accumulates fees, volume or swaps. Bars show individual intervals. In the desktop table, **Activity** shows the distribution of fee yield over time, scaled to each pool’s own peak. Open a pool to see its full-window statistics and the swaps from your selected interval. Filter the list by input token or minimum dollar value, sort by size or yield and follow a transaction to Blockscout.

**Compare up to three pools** on one time axis. Start with the two highest rows in the current sort order, or choose **Compare** in a pool’s details. Search across all observed pools, including other fee tiers and protocol versions. The comparison table includes the change from the previous window when the scanner has enough history.

**Switch to the map** for the largest estimated LP fees in dollars. Tile size shows fees. Color shows the share of yield from the largest transaction. The map shows up to 24 pools on desktop and 12 on small screens. Open a tile to see the swaps.

**Save a screen** in Filters to keep the search, version, thresholds, order, chart metric and window. Press `/` to find a token, pair in either order, address or pool ID. Stars save pools to a separate watchlist. The browser stores named screens and stars locally.

**Share** copies a link to a screen, pool or comparison. The link can include the search text and selected pool IDs. It omits saved names and the rest of the watchlist. Live links use the latest window when opened. Links from the offline file point to the public recording.

**Report** captures all matching pools in the current order with the UTC range, final block hash, selected metric, quote coverage and transaction links. The HTML file contains no scripts and opens offline. A report created from Watchlist includes the matching saved pools. The [example report](https://bckfv49.github.io/robinhood-fee-flow-scanner/report.html) uses the recording.

**CSV** downloads every matching pool in the current sort order, across all pages. The separate CSV in pool details exports all matching swaps, including those below **More swaps**. Pool exports include UTC boundaries, the final block and hash, contract addresses, unrounded estimates and source mode.

## What fee yield means

For each swap, divide the estimated LP fee by the modeled active depth after that swap. Add those fractions over the selected interval and multiply by 10,000 to get basis points. A pool earning $2 against $10,000 of depth contributes 2 bp. The metric is a historical estimate. It does not predict returns on a position.

Depth models a band from `P / 1.01` to `P × 1.01` with constant active liquidity. The actual liquidity can change at every tick. Hook transfers, gas, token price movements and position-specific fee collection are outside the model. [Calculation details and sources](docs/method.md) cover the quote policy, protocol cuts and limitations.

## Telegram alerts

Copy `.env.example` to `.env`. Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` on the server. In **Alerts**, preview how many pools match your thresholds. The preview uses all indexed pools and works in the demo. Copy the settings into the same file and restart the scanner to apply them. Leave both credentials empty to run without sending messages.

By default, a pool must have been created in an indexed batch overlapping the last five minutes, reached 5 bp, recorded at least five swaps and held at least $1,000 of modeled depth. Set `ALERT_NEW_ONLY=false` to watch older pools. `ALERT_SECONDS` accepts 60, 300, 900 or 3600. `ALERT_MAX_TX_PERCENT` defaults to 100. Set it to 40 to exclude pools where one transaction contributed more than 40% of fee yield.

The first live scan establishes a baseline. Later crossings are recorded once, with a 30-minute cooldown per pool. Another alert requires the pool to drop below a threshold and re-enter. Failed sends retry while the pool qualifies for up to five minutes. Telegram credentials stay on the server.

## Persistent deployment

Set `FLOW_PASSWORD` in `.env` to a random hex string before starting Docker Compose. One way to generate it is `node -p "require('node:crypto').randomBytes(24).toString('hex')"`.

```sh
docker compose up --build -d
docker compose logs -f scanner
```

Compose binds the UI to localhost. TimescaleDB stores batches and swaps in a named volume. Redis retains alert cooldowns across restarts. Stop the stack with `docker compose down`. For an existing installation set `DATABASE_URL` and `REDIS_URL` instead and run `npm start`.

Use one writer per database. The live view retains just over two hours in memory so it can compare adjacent one-hour windows. The HTTP API is read-only and has no built-in authentication. Keep it private or place it behind an authenticated reverse proxy.

By default, the scanner keeps all stored history. To limit it, set `RETENTION_DAYS` to a positive whole number and restart the scanner. For example, `RETENTION_DAYS=30` configures a [TimescaleDB retention policy](https://docs.timescale.com/api/latest/data-retention/add_retention_policy/) to drop entire `flow_swaps` chunks older than 30 days. The scanner removes expired `flow_pages` metadata on the first save and then hourly while indexing. Changing the value updates the policy. Leaving it blank stops metadata cleanup and leaves existing database policies in place. To stop a previously configured policy, clear the setting, restart and run `SELECT remove_retention_policy('flow_swaps')` in that database.

The [public Robinhood endpoint](https://docs.robinhood.com/chain/connecting/) is rate limited. Set `RPC_URL` to a dedicated mainnet RPC for continuous use. Historical calls require access to the state at each batch end. Only raise `START_BLOCKS` beyond the default 420 if the provider serves that history.

## API and verification

| GET endpoint | Response |
| --- | --- |
| `/health` | Chain, current mode and latest indexed block. Returns 503 while syncing or unavailable |
| `/api/pools?seconds=300` | Ranked pools, sparse chart buckets, coverage, server rule and recent crossings |
| `/api/swaps?id=<pool>&seconds=300&end=<unix>&block=<height>&hash=<hash>` | Individual swap estimates, newest first. Pass `end`, `block` and `blockHash` from the report. HTTP 409 means the report has expired |

```sh
npm run check
npm test
npx playwright install --only-shell chromium
npm run pages
npm run test:pages
npm run test:ui
```

If Chrome is installed, set `CHROME_CHANNEL=chrome` for the Pages build and both browser suites to skip the Chromium download. Both push and scheduled builds try Chrome first and install the Playwright headless shell if needed.

The Pages test checks the first screen with scripts and external assets blocked. It then serves the production bundle at a repository subpath, opens a transaction while both providers stall, and checks the switch to live data. It covers automatic refresh, pause, verified history restoration, reconnection, worker fallback and the standalone examples. A separate local HTTP test reopens the scanner offline, checks a failed update and verifies a complete upgrade. The browser suite checks table updates, exported HTML, transaction filters, keyboard controls, responsive layouts and accessibility.

For the integration test use a disposable TimescaleDB database with a name ending in `_test` and a test Redis instance. Set `TEST_DATABASE_URL` and `TEST_REDIS_URL` and run `npm run test:storage`. The [workflow](.github/workflows/check.yml) creates both services for each run.

[MIT license](LICENSE) · Independent project · Built with [viem](https://viem.sh), [Geist](https://github.com/vercel/geist-font) and [Lucide](https://lucide.dev)
