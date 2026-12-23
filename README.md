<img src="web/mark.svg" width="72" alt="">

# Fee Flow

Fee Flow ranks Uniswap v3 and v4 pools on Robinhood Chain by the estimated trading fees earned per unit of active liquidity. Pick a point on the chart, open a pool and follow the individual swaps to Blockscout.

![Fee Flow showing a five-minute window of recorded Robinhood Chain swaps](docs/scanner.png)

## Run locally

For a quick look, download the **fee-flow** artifact from a successful [Check run](https://github.com/bckfv49/robinhood-fee-flow-scanner/actions/workflows/check.yml), extract it and open `fee-flow.html` in a recent browser. This view runs offline on the recorded swaps.

For live data use Node.js 24 and npm. No wallet, signing key or database is required.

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
| `npm run standalone` | Build `dist/fee-flow.html` with the recording, chart, fonts and explorer links in one file |
| `npm run capture` | Record about 15 minutes of fresh activity and replace the bundled snapshot on completion |
| `npm run verify:chain` | Compare a recorded USDG swap from each protocol with its original transaction receipt |

The recording in [data/mainnet.json.gz](data/mainnet.json.gz) covers blocks [145029011](https://robinhoodchain.blockscout.com/block/145029011) through [145037428](https://robinhoodchain.blockscout.com/block/145037428) on 23 December 2026, 17:13:59–17:29:10 UTC. It contains 8,055 swaps across 594 pools. The initial view shows the last five minutes and applies the filters below.

## Reading the scanner

- **Compare pools.** The scanner starts at three swaps and $1,000 of modeled depth. Thin pools can produce extreme ratios after one trade. Clear the filters to see all observed pools, including those without a dollar quote.
- **Trace a spike.** The line shows cumulative fees, volume or swap count. Bars show individual intervals. Click the chart or use the arrow keys and Enter. Open a row to inspect the input asset, protocol rate, log index and transaction.
- **Track a pool.** Press `/` to search by token, contract address or pool ID. Stars are stored in the browser. The watchlist includes saved pools with activity in the selected window.
- **Export a selection.** CSV follows the filters and sort order across all pages. It includes UTC boundaries, the last indexed block, contract addresses, unrounded estimates and the source mode.

### What fee yield means

For each swap, divide the estimated LP fee by the modeled active depth after that swap. Add those fractions over the selected interval and multiply by 10,000 to get basis points. A pool earning $2 against $10,000 of depth contributes 2 bp. The metric is a historical estimate. It does not predict returns on a position.

Depth models a band from `P / 1.01` to `P × 1.01` with constant active liquidity. The actual liquidity can change at every tick. Hook transfers, gas, token price movements and position-specific fee collection are outside the model. [Calculation details and sources](docs/method.md) cover the quote policy, protocol cuts and limitations.

## Telegram alerts

Copy `.env.example` to `.env`. Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` on the server. In **Alerts**, edit the thresholds, copy them into the same file and restart the scanner. Leave both credentials empty to run without sending messages.

By default, a pool must have been created in an indexed batch overlapping the last five minutes, reached 5 bp, recorded at least five swaps and held at least $1,000 of modeled depth. Set `ALERT_NEW_ONLY=false` to watch older pools. `ALERT_SECONDS` accepts 60, 300, 900 or 3600.

The first live scan establishes a baseline. Later crossings are recorded once, with a 30-minute cooldown per pool. Another alert requires the pool to drop below a threshold and re-enter. Failed sends retry while the pool qualifies for up to five minutes. Telegram credentials stay on the server.

## Persistent deployment

Set `FLOW_PASSWORD` in `.env` to a random hex string before starting Docker Compose. One way to generate it is `node -p "require('node:crypto').randomBytes(24).toString('hex')"`.

```sh
docker compose up --build -d
docker compose logs -f scanner
```

Compose binds the UI to localhost. TimescaleDB stores batches and swaps in a named volume. Redis retains alert cooldowns across restarts. Stop the stack with `docker compose down`. For an existing installation set `DATABASE_URL` and `REDIS_URL` instead and run `npm start`.

Use one writer per database. The live view retains about an hour in memory. Persisted swap history grows until you apply a retention policy. The HTTP API is read-only and has no built-in authentication. Keep it private or place it behind an authenticated reverse proxy.

The [public Robinhood endpoint](https://docs.robinhood.com/chain/connecting/) is rate limited. Set `RPC_URL` to a dedicated mainnet RPC for continuous use. Historical calls require access to the state at each batch end. Only raise `START_BLOCKS` beyond the default 420 if the provider serves that history.

## API and verification

| GET endpoint | Response |
| --- | --- |
| `/health` | Chain, current mode and latest indexed block. Returns 503 while syncing or unavailable |
| `/api/pools?seconds=300` | Ranked pools, sparse chart buckets, coverage, server rule and recent crossings |
| `/api/swaps?id=<pool>&seconds=300&end=<unix>` | Individual swap estimates, newest first. Use the end time returned by the pool report |

```sh
npm run check
npm test
npx playwright install chromium
npm run test:ui
```

For the integration test use a disposable TimescaleDB database with a name ending in `_test` and a test Redis instance. Set `TEST_DATABASE_URL` and `TEST_REDIS_URL` and run `npm run test:storage`. The [workflow](.github/workflows/check.yml) creates both services for each run.

[MIT license](LICENSE) · Independent project · Built with [viem](https://viem.sh), [Geist](https://github.com/vercel/geist-font) and [Lucide](https://lucide.dev)
