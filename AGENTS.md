# Ledger repository

The canonical GitHub repository is [SergejSKoreshkov/korss-ledger](https://github.com/SergejSKoreshkov/korss-ledger). Use its current default branch as the starting point for future Ledger work.

Keep financial statements, account exports, screenshots containing user data, local databases, and secrets out of Git. Use synthetic fixtures for tests and public documentation.

Run `npm test` and `npm run build` for application changes. When changing Prisma migrations or import persistence, also run `npm run test:integration`.
