# Ghostfolio ideas adapted for Ledger
Research reviewed 3 December 2026.

| Ghostfolio example | Decision for Ledger | How to use it |
| --- | --- | --- |
| Ghostfolio groups portfolio allocations by dimensions including account and asset class. | Use one account selection for the analysis and holdings table. Rank by instrument, account or class. | Open Portfolio and change the grouping above the allocation bars. |
| Ghostfolio X-ray uses static analysis to surface potential portfolio risks. | Show largest exposure, the top three combined and valuation coverage. Concentration is descriptive and uses no arbitrary alarm threshold. | Open an instrument from the ranking or a pricing issue from Valuation checks. |
| The upstream schema links activities to accounts and instruments and stores market observations separately. Ghostfolio also tracks dividend income. | Use the consolidated ledger to explain a holding across accounts and years. Include both legs of a swap and dividends without a security movement. | Select an instrument, choose a period and open an activity for its review and source records. |
| Ghostfolio supports historical performance over several periods and benchmark comparisons. | Ledger currently stores the latest quote per instrument. Historical return or benchmark charts require dated valuation coverage and external cash flows. | The allocation report uses current quotations. The Balance chart continues to describe monthly recorded cash flow. |

## Interpreting the report
Weights use positive priced position values in the selected accounts, including cash. Positions sharing an instrument key are summed. A missing price is excluded from the denominator and surfaced for review. Negative positions appear in valuation checks. Price coverage counts positions, so two accounts holding the same asset count as two positions for coverage. Dividend totals use statement gross amounts grouped by currency. Source evidence and the separate annual tax calculation are available for classification, foreign withholding and exemptions.

Original implementation for Ledger. References: [upstream project and architecture](https://github.com/ghostfolio/ghostfolio), [Prisma data model](https://github.com/ghostfolio/ghostfolio/blob/main/prisma/schema.prisma), [Ghostfolio feature catalogue](https://ghostfol.io/nl/functionaliteiten).
