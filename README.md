# Ledger
Private, single-user portfolio and expense tracker built with Next.js, Prisma and PostgreSQL. Balances use current holdings and the latest available EUR valuations. Selecting a year changes activity, spending and tax reports. Selecting an account card filters the overview. The monthly line shows cumulative everyday income less spending. The operations chart shows daily inflows and outflows. The color theme is saved on the device.

## Start locally
Install Node.js 24 and Docker with Compose. From the extracted ledger directory run:

```sh
node scripts/setup-env.mjs
docker compose up --build -d
```

Open http://localhost:3000 and use APP_PASSWORD from the generated .env. The PostgreSQL volume persists across restarts. Store a backup of this volume and .env privately. Original uploads and tax details are stored in the database. Docker publishes only the local loopback port. Live quotes need outbound internet access.

For native development, set DATABASE_URL to a running PostgreSQL database and set APP_PASSWORD and SESSION_SECRET in .env. Run npm ci, npm run db:generate, npm run db:migrate, and npm run dev.

## Start with your statements
1. Open Statements. Import the original brokerage account and P&L CSVs together, then the Crypto.com crypto, cash and card files. Keep the same account label for overlapping exports from one owner/account. Check the new and duplicate row counts, then confirm. Previously imported histories are reconciled on first use after migration.
2. Open Assets. Map each coin to a CoinGecko ID or a USD-listed share to its Alpha Vantage symbol. Manually price other assets and verify negative holdings against statements. Use Add entry for holdings or expenses outside the imports.
3. Choose a year and open Latvian taxes. Fetch historical exchange rates, inspect disposal rows and open the review queue. Check original cost, income receipt date, transfers, rewards and corporate actions. Record evidence with each correction. The income worksheet is separate from the disposal worksheet.
4. Save taxpayer details in Settings before downloading a DK XML draft. Open it in EDS, check the selected period, original versus amendment, and compare its recalculation with the transaction worksheet. The app does not submit returns.

See [UX decisions and workflows](docs/ux.md) for daily entries, account management and portfolio analysis.

Read [statement coverage](docs/formats.md) and [tax and market data](docs/research.md) before relying on figures.

## Verification
`npm test` runs the calculation and import tests. `npm run test:integration` creates a disposable real PostgreSQL database, deploys the migration and tests overlapping imports, repeated confirmations and deletion. The test needs port 5434 and a non-root OS user. `npm run verify:statements -- /path/to/original/exports` checks a local folder of supported exports and reports aggregate row counts. Original documents, personal identifiers, passwords and database contents are excluded from this source distribution.

Portfolio analysis provides concentration, allocation, quote coverage and instrument history. See [design decisions and interpretation](docs/ghostfolio.md).

Use the Balance category shortcuts for everyday entries and Portfolio for dated prices and evolution. See [daily tracking and price history](docs/price-history.md).
