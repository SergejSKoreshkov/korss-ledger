# Tax and valuation rules
Research date: 2 December 2026. Scope: a Latvian tax resident investing privately. Amounts are estimates pending complete records. This version does not calculate penalties, interest, prior payments or a complete personal annual tax balance.

## EDS
The current VID electronic format for the period capital gains declaration is DokDKv6 (specification DOKDKV6_XML_C). The downloadable XML draft uses UTF-8, period year, optional quarter, taxpayer details, receipt date, transaction type, gross proceeds and acquisition cost in EUR to two decimal places. Shares use A. The electronic crypto code is V even though current taxpayer guidance shows K in the interactive form. The two tables remain separate. EDS computes tax and section totals. Existing signed annual-return XML and the account register are distinct document types.

The DK file covers simple fully paid resident disposals. The annual income worksheet and sale workings are CSVs for checking and manual entry. A complete annual income declaration, annual GD correction XML, foreign-tax-credit claims, partial payments and automatic submission are outside this version. No live EDS acceptance test was performed. Check the imported rows before signing, particularly because VID’s PDF example and its schema have visually similar capital-I/lowercase-l element names.

Sources: [VID DK format, tables, example and schema](https://www.vid.gov.lv/lv/media/33158/download?attachment=), [Cabinet Regulation 662, declaration instructions](https://likumi.lv/ta/id/302688).

## Ordinary investment income
The standard capital-gain estimate uses 20% through 2024 and 25.5% from 2025. Capital gains compare sale proceeds with attributable cost. A reinvestment or withdrawal from an ordinary brokerage account does not change a realized stock sale. Pure crypto-to-crypto exchanges defer realization with historical cost carried forward. Money, goods or services received can trigger realization. A wallet transfer requires original acquisition evidence. Missing acquisition records, fees, rebates, rewards and corporate actions need review. The gain is assigned to the receipt year in Europe/Riga. Cash movement history and tax treatment can differ.

Crypto losses are ring-fenced from ordinary stock gains. Negative stock results may reduce positive crypto results within the same year. Annual aggregate liability can differ from quarterly amounts already paid. Generally if quarterly capital income exceeds €1,000, declaration is due on the 15th and payment on the 23rd of the following month. Otherwise the ordinary annual deadlines are 15 and 23 January of the next year. Check the EDS calendar for working-day adjustments.

Registered investment accounts require evidence, an effective date and a verified opening contribution balance. The app's cash-contribution model compares withdrawals with remaining contributions. Review transfers of securities, exempt/previously taxed income and other statutory adjustments separately. Foreign dividends and staking rewards need classification; a current quote or gross credit alone cannot establish exemption or withholding credit. Complete annual income is needed for progressive rates and the 3% high-income surcharge. The special optional 10% declaration for eligible crypto held on 31 December 2026 has its own six-month valuation rules and April–May 2027 filing window. The ordinary engine does not model this election.

Sources: [VID crypto guidance](https://www.vid.gov.lv/lv/fiziskas-personas-darbibas-ar-kriptoaktiviem), [income tax law](https://likumi.lv/ta/id/56880), [VID 2026 transition guidance](https://www.vid.gov.lv/lv/media/36009/download).

## Market data
| Source | Implementation | Limits and coverage |
| --- | --- | --- |
| CoinGecko | Batch EUR quotes by mapped coin ID, record quote timestamp, server-side optional Demo key | Registered Demo advertises 10,000 calls/month and 100/minute. Keyless limits vary. Tickers can collide, so the owner confirms the ID. |
| Alpha Vantage | Optional server key and GLOBAL_QUOTE for confirmed USD listings. Uses an FX rate to display EUR. Caches quotes and limits each refresh to five due stock symbols. | Standard free quota is 25 requests/day. US realtime and 15-minute delayed entitlements are premium. Missing or quota-limited quotes stay unavailable or retain their earlier date. The app does not enforce a global daily quota. |
| Frankfurter v1 | Retrieves previously published daily EUR reference rates, stores source and publication date. Can enter verified rates manually. | The v1 endpoint is deprecated. Check unusual currencies, business-day gaps and actual receipt date against ECB before filing. |
| Manual | Dated EUR valuations for unsupported holdings | Suitable for unavailable listings, collectibles and cash outside supported coverage. The user supplies the source price. |

Current market value serves the portfolio. Tax calculations use transaction proceeds, cost evidence and historical FX. API calls use asset IDs or currency/date only. Live authenticated provider calls and complete asset coverage were not verified in the build environment.

Sources: [CoinGecko pricing](https://www.coingecko.com/en/api/pricing), [CoinGecko price endpoint](https://docs.coingecko.com/reference/simple-price), [Alpha Vantage limits](https://www.alphavantage.co/support/), [quote endpoint](https://www.alphavantage.co/documentation/#latestprice), [Frankfurter v1](https://frankfurter.dev/v1/), [ECB reference rates](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html), [Ghostfolio project](https://github.com/ghostfolio/ghostfolio).
