# Statement coverage

| Input | Data used | Reconciliation |
| --- | --- | --- |
| Revolut brokerage account CSV | Fields include date, ticker, type, quantity, unit price, total, currency and broker FX | Cash movements and security quantities come from this file. Acquisitions, sales, dividends, fees, migrations and corporate actions are distinguished. |
| Revolut P&L CSV | Sale lots and other income/fees | Acquired date, sold date, symbol, ISIN, lot cost, gross proceeds and currency supplement account sales. Gross dividend and withholding supplement the income record. Multiple same-day sales need allocation review. |
| Crypto.com crypto wallet CSV | Wallet activity | UTC timestamp, description, currency and amount, destination currency and amount, native and USD equivalents, kind and optional hash. Keeps token units as decimals. Every unmapped kind is available for review. |
| Crypto.com cash wallet CSV | Cash activity | Same headers as the crypto file. Cash funding, withdrawals, card funding and Rips buybacks use actual cash currency. Mirrored cash-side trading records do not create a second disposal. |
| Crypto.com card CSV | Card activity | Same headers again. Amount sign and transaction description distinguish purchases, refunds and top-ups. When the destination amount corroborates the native settlement currency and amount, the card balance uses that settlement. Crypto top-ups keep the card funding currency. The purchase currency remains on the transaction. Keep the original file prefix. |
| EDS annual-return XML | Annual return and supported annexes | Summarizes the declaration period and supported annexes as evidence. Personal data and signatures stay in the original stored document. |
| EDS account register XML | Account register export | Shows registered institutions and account records. Review investment-account status independently. |
| Bank ISO 20022 CAMT.053 XML | Posted debits and credits | Account identity comes from the statement. A batch is split only when its item amounts are in the booked currency and reconcile to the total. |
| Original Latvian Swedbank CSV | Booked debit and credit transactions, statement balances | Reuses a tracked bank account by account number. Opening, turnover and closing records are checked separately. The latest statement balance and any later transactions contribute to the portfolio. |
| Bank CSV | Posted debits and credits | Headers are Date, Description, Amount and Currency. Optional Account and Reference support matching. Optional Kind accepts expense, income, transfer or refund. |
| Historical closing-price CSV | Dated instrument prices | Supply Instrument, Date, Close and Currency. For a single-instrument OHLC export, use a name like `stock-TEST-USD.csv`. The unadjusted Close is used. Importing prices adds price evidence without creating trades or changing tax calculations. |
| PNG/JPEG screenshots | Evidence only | A staking balance and cumulative earnings on screen can include quantities already present in CSVs. No amounts imported from screenshots. |

Source rows retain account scope, file association, row reference and original fields. Repeated identical records in one statement have distinct occurrence numbers. Reimports of equivalent rows share fingerprints within account and format. Changed values across broker exports can require manual reconciliation. Unsupported PDFs and Revolut daily bank account exports require a new adapter.

Original acquisition evidence for external deposits and basket rebalances affects the taxable gain. Collectible classification and matching purchase costs require separate review.

## Duplicate handling
The review screen shows new and duplicate source-row counts against existing imports and earlier files selected in the same upload. On confirmation, a PostgreSQL transaction serializes imports and recalculates the actual counts. A byte-identical file uses the original import record for that account scope and format. Individual rows are compared independently of file names and report order. Equivalent plain decimal values match. Crypto.com supplementary USD conversions do not distinguish two records when their native amount and currency are present. All other fields, including transaction hashes when supplied, participate in the comparison. Two otherwise identical rows in one report retain distinct occurrence numbers. Removing an earlier report preserves an overlapping row and its reference if a remaining report still contains it.

Use the same account label for exports from one platform account. If the broker revises a substantive field such as the native amount, date or transaction description, check the records before using the totals. Without a unique provider transaction ID, exports cannot always distinguish two economically identical events captured separately.

Bank spending uses editable description rules. Individual category overrides take priority. A bank statement and a VID account register link automatically when the same account number identifies a single tracked account. Confirm the VID XML in Statements to make its records available under Accounts.

Swedbank and other bank formats can share a tracked account. Cross-format duplicates are skipped when the account number, transaction reference, date, signed amount and currency agree. Spending rules can assign several matching names to one category across providers.
