# Korss Ledger
An encrypted personal portfolio and expense tracker built with Next.js, Prisma and PostgreSQL. Balances use current holdings and the latest available EUR valuations. Selecting a year changes activity, spending and tax reports. Selecting an account card filters the overview. The monthly line shows cumulative everyday income less spending. The operations chart shows daily inflows and outflows. The color theme is saved in the encrypted workspace.

## Start locally
Install Node.js 24 and Docker with Compose. From the extracted ledger directory run:

```sh
node scripts/setup-env.mjs
docker compose up --build -d
```

Open http://localhost:3000 and choose **Register**. Save the private key when Korss Ledger displays it. The same key signs you in and unlocks the workspace on another browser. A lost key permanently locks the data. Use HTTPS for remote access. The Docker configuration binds to the local loopback port.

For native development, set `DATABASE_URL` to a running PostgreSQL database. Run `npm ci`, `npm run db:generate`, `npm run db:migrate` and `npm run dev`.

## Deploy to Vercel

1. Import the Git repository into Vercel. Use the root containing `package.json` and the Next.js framework preset. The repository pins Node.js 24 and defines the deploy build in `vercel.json`.
2. Connect PostgreSQL. Set `DATABASE_URL` to a direct connection string for Prisma migrations and `DATABASE_URL_POOLED` to a pooled string for the running app. The Prisma Postgres Marketplace integration supplies both. With another provider, use the provider's SSL-enabled direct and pooled URLs. Set the variables for each Vercel environment you deploy. Use a separate database or database branch for previews.
3. Deploy. The build generates Prisma Client, builds Next.js, then applies the checked-in migrations to that environment's database. Place the Vercel Function region near the PostgreSQL database.
4. Open the Vercel HTTPS URL, register, save the private key and test signing in again after a reload.

Set `REGISTRATION_CODE` to require an invite code when someone creates a workspace on a public deployment. Sign-in, registration, AI, market and upload requests are rate-limited per IP address or account in PostgreSQL.

Vault transfers send encrypted parts of at most 3 MiB. A workspace revision becomes visible only after PostgreSQL commits all its parts. On the first save, the browser upgrades a legacy snapshot to an authenticated manifest. Subsequent saves reuse unchanged encrypted blocks.

## Encryption and backups

The browser generates an Ed25519 key. It uses that key to sign single-use challenges and derives a distinct AES-256-GCM key with HKDF-SHA-256. Statement files and filenames, transactions, reviews, prices, taxpayer details, reports and workspace settings are processed in the browser. The server stores public account and session metadata, plus encrypted workspace bytes and a revision. The browser keeps the unlocked key in memory for the open page and locks after 15 minutes without user input. An encrypted workspace can hold up to 64 MiB after compression.

Keep the private key and a database backup independently. The deployer controls the JavaScript served to the browser. Use a deployment you trust. Files you explicitly export are readable files.

### Existing installations

Current migrations remove the obsolete single-user plaintext tables. Existing encrypted workspaces keep their private keys and data. For an installation still running the old plaintext application, use the migration script from revision `0366daf` to copy its data into a vault before deploying this version.

## Start with your statements
1. Open Statements. Import the original brokerage account and P&L CSVs together, then the Crypto.com crypto, cash and card files. Keep the same account label for overlapping exports from one owner/account. Check the new and duplicate row counts, then confirm. The importer reconciles overlaps and preserves references when a statement is removed.
2. Open Portfolio to enter dated EUR prices and verify negative holdings against statements. Use Add entry for holdings or expenses outside the imports.
3. Choose a year and open Latvian taxes. Fetch historical exchange rates, inspect disposal rows and open the review queue. Check original cost, income receipt date, transfers, rewards and corporate actions. Record evidence with each correction. The income worksheet is separate from the disposal worksheet.
4. Save taxpayer details in Settings before downloading a DK XML draft. Open it in EDS, check the selected period, original versus amendment, and compare its recalculation with the transaction worksheet. The app does not submit returns.

### How records are reconciled

A workspace saves the original statement, selected parser configuration, confirmed decisions and audit history. The browser rebuilds the transaction index from the encrypted statements. Re-importing the same file is idempotent across labels. Bank entries with verified account identifiers and matching references deduplicate across supported bank formats. Repeated entries inside one statement keep separate identities.

The same account movements drive balances, spending, income and portfolio history. Explicit transfer targets and saved routes can identify a matching entry up to three days away. When there are multiple possible matches the app keeps the transfer in review. Imported movements take precedence over provisional manual transfer legs. Linking a holdings snapshot to its account keeps the dated prices available while transaction history supplies the quantities.

See [account and transfer matching](docs/transfer-matching.md) for pairing rules, evidence and unresolved cases. See [UX decisions and workflows](docs/ux.md) for daily entries, account management and portfolio analysis.

Read [statement coverage](docs/formats.md) and [tax and market data](docs/research.md) before relying on figures.

## Verification
`npm test` runs the calculation and import tests, and `npm run lint` runs ESLint with the Next.js rules. GitHub Actions runs typecheck, lint, tests, build and the integration test on every push to main and every pull request. `npm run test:integration` creates a disposable real PostgreSQL database, deploys the migrations and checks private-key sign-in, replay rejection, account isolation, encrypted persistence and overlapping imports. The test needs port 5434 and a non-root OS user. `npm run verify:statements -- /path/to/original/exports` checks a local folder of supported exports and reports aggregate row counts. Original documents, personal identifiers, passwords and database contents are excluded from this source distribution.

Portfolio analysis provides concentration, allocation, quote coverage and instrument history. See [design decisions and interpretation](docs/ghostfolio.md).

Use the Balance category shortcuts for everyday entries and Portfolio for dated prices and evolution. See [daily tracking and price history](docs/price-history.md).

[Connect a desktop AI assistant with granular MCP permissions](docs/mcp.md)

[Connect ChatGPT to the hosted MCP endpoint](docs/mcp.md#connect-chatgpt)

### Background market prices

Set a random `CRON_SECRET` in the Vercel Production environment before deploying. Vercel calls `GET /api/cron/market-prices` daily at 03:20 UTC using this bearer credential. A self-hosted deployment can schedule the same request. The job maintains a shared catalog of public instruments, including FX, and retries failed feeds.

Under **Settings → Market prices**, a user can add the instruments used by their workspace to that catalog for refresh and historical backfill while signed out. The job stores public feed identifiers, start years, and provider prices without account links. The browser combines shared observations with the encrypted ledger. Statement and manual prices retain priority on their recorded dates. Coverage depends on the provider's available history.
