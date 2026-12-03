# Daily tracking and portfolio history

Balance opens to the current month with expense category shortcuts and a separate Income button. An expense needs an amount. The category supplies the description unless you add one. Ledger defaults to today in Europe/Riga and the selected account or most recent manually used account. Cash is the fallback. Account, date and description can be changed under Edit details.

Enter an asset's EUR price and valuation date from Portfolio. Ledger keeps dated prices in the encrypted workspace and calculates its charts in the browser. The encrypted workspace uses manual asset valuations. Tax FX downloads a common public rate table and matches transaction dates and currencies locally.

The chart replays positions from statement history and values them using dated observations available on each day. The default group covers brokerage and crypto wallet accounts. The Portfolio account selector also allows an individual account. The purple line sums recorded cash deposits less withdrawals. Missing transfer values and negative positions are marked as incomplete. Deposits booked on both sides of an internal provider transfer can overstate contributions if the importer cannot identify the relationship. Keep both statements and review those movements. Per-asset growth compares first and last observed EUR prices in the selected window and shows their dates. It measures price movement before distributions, corporate action adjustments and trading effects. It is not a time-weighted portfolio return.

Daily entry and investment analysis share the ledger with the yearly Latvian tax workspace. Market prices are kept out of the DK calculation. The export remains a draft for review in EDS. Historical tax FX and acquisition cost evidence are handled independently.

References: [CoinGecko market chart](https://docs.coingecko.com/reference/coins-id-market-chart), [Alpha Vantage daily series](https://www.alphavantage.co/documentation/#daily), [Frankfurter FX](https://frankfurter.dev/v1/).

Evolution replays each investment account independently and adds the accounts to obtain the portfolio value. The chart uses the latest observation available on or before each day. Earlier observations can carry forward as estimates until a newer observation arrives. A provider-reported account total replaces that account's reconstructed value on the recorded date. Import dated closing prices for finer-grained history and period growth. Foreign closes use verified exchange rates on their corresponding dates.
