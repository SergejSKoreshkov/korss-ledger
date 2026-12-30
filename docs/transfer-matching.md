# How Korss Ledger connects accounts and transfers

An account link answers “Which tracked account owns this statement?” A payment link answers “Which two entries describe this movement?” Ledger keeps these questions separate. Knowing that a destination belongs to you does not mean that its statement has arrived.

## From statement to transaction

1. A confirmed statement keeps its original bytes and parser settings in the encrypted workspace. The browser rebuilds the working rows on import, removal and reload. Overlapping copies with a shared identity keep one transaction ID. An additional copy can supply missing counterparty or payment identifiers. Contradictions block automatic matching and add a warning.
2. A bank statement supplies an account identifier. The workspace reuses its mapping across imports. A VID register entry can establish ownership. Linking that identifier to a tracked account routes its statement history and balances to that account. The register alone supplies neither transactions nor a balance. Revolut Personal uses the import label and product because its CSV lacks an IBAN. Keep the same label for later imports of that product. Give separate personal accounts separate labels.
3. Each movement retains its account, signed amount, currency or asset, date and source. Matching runs across the whole history before filtering the selected year. It does not rewrite the bank booking date.
4. A confirmed pair has reciprocal transaction IDs. A known destination with no linked transaction is a route only. Ledger never inserts a compensating bank entry. Entering a manual transfer explicitly creates both legs. Unambiguous statement matches can replace those provisional legs.
5. The same events feed account holdings, transaction search, income, spending, investment funding, portfolio history and tax calculations. The transfer review screen groups similar unresolved movements. The transaction dialog shows the evidence for a link and opens the other entry when available.

## What qualifies for an automatic match

| Evidence | Decision |
|---|---|
| Reciprocal bank identifiers | Match different accounts, opposite signs and the same amount and currency within two Riga calendar days. Prefer a shared reference when several payments have the same size. |
| One known counterparty | Use the tracked account and a unique compatible receipt or debit in that window. Keep the account visible when there are competing entries. |
| Shared payment reference | Require a transfer marker on at least one side, or a common usable CAMT end-to-end ID. Both entries must already be transfers for reference-based foreign exchange matching. Ignore placeholder references. |
| Swedbank card charge to Revolut | Match a personal top-up. Use the date in the masked purchase memo for a posting delay of up to seven days. Without that date, use the normal two-day window. A separate investment movement can match a brokerage deposit. |
| Swedbank Krājrīks | Recognize the savings purpose in either direction. Pair complementary entries with the same purpose, amount, currency and import label. |
| Confirmed route or saved rule | Restrict the search to that account. Look up to three days away for matching cash movements. A valid masked purchase date takes precedence. Saving the account pattern does not manufacture any future receipts. |
| Repeated marked transfers | Pair in chronological order only within an isolated, balanced set between the same two accounts. An unrelated later entry cannot invalidate a complete set. |
| Crypto movement | Automatic matching requires the same asset and transaction identifier within seven days. Quantities must balance, allowing a documented Ledger Wallet network fee. An unrelated sale or currency swap stays separate. |

For a unique pair, each side must identify the other without competition. A date and amount alone can produce a suggestion. Ordinary payments do not become automatic transfers on that evidence. An explicit spending or income classification, a dismissed suggestion, conflicting bank details, a separately recorded fee or a Revolut currency exchange must not be used as automatic matching evidence.

## How to resolve missing information

- **Account known, entry missing.** Import the corresponding account history. Ledger rechecks the movement. An account-only decision may leave the review queue when that account has no imported history.
- **Several candidates.** Open their source entries and choose the correct transaction. A manual same-currency pair must balance.
- **Recurring route.** Confirm the other tracked account and remember the pattern. The source account, provider, currency, direction and normalized label constrain reuse. Removing a rule triggers recalculation. AI proposals use the local evidence type and count and require approval.
- **Incorrect link.** Open the bank transaction and save the correct spending, income or refund classification. That clears any explicit link on the entry and protects the classification on later imports.

## Accounting boundaries and remaining limits

For example, €50 from Swedbank to Revolut Current followed by €50 from Current to the brokerage produces four entries and two transfers. Everyday spending and income each change by €0. Investment funding increases by €50 once. A fee, when itemized, remains separate. Movement between two accounts already inside a selected portfolio does not add another contribution to that portfolio.

Ledger does not split a lump payment among multiple deposits, infer an undocumented fee or reconstruct missing statement history. A matched cash movement cannot establish investment-account tax status. The account policy and source documents remain necessary. Use the statement balances and review queue to check incomplete histories.

Regression coverage lives in [account connection tests](../tests/account-connections.test.ts), [transfer tests](../tests/transfers.test.ts) and [import workflows](../tests/import-workflow.test.ts). All examples use synthetic data.
