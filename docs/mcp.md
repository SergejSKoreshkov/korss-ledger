# Connect ChatGPT

1. Unlock Korss Ledger and go to **Settings → AI assistant access (MCP)**. Select the tools to share, choose **Enable ChatGPT connection**, and leave Settings open.
2. In a ChatGPT workspace with custom MCP plugin creation enabled, open **Plugins → + → Add custom MCP server**. Enter `https://korss-ledger.vercel.app/mcp`, select OAuth and automatic client metadata (CIMD) if prompted, and create the plugin. The stable ChatGPT public client uses PKCE; no client secret or desktop process is needed.
3. Select the plugin in ChatGPT and ask, for example, “Summarize my Ledger review queue for 2026.” When prompted, use the same browser where Ledger is unlocked. If Ledger shows a continuation page, select **Continue**, then **Authorize ChatGPT**. Only the requested tools enabled in Settings can be authorized.
4. While MCP is enabled, the overlay blocks workspace interactions in the paired tab. Use **Tool access** to change permissions or **Disconnect ChatGPT** to close the overlay and revoke the session. Sessions expire after one hour or when the workspace locks after 15 minutes without user input. Background MCP calls do not extend the idle timer. After restarting the session or changing permissions, reconnect in ChatGPT. Writes open an approval panel inside the Ledger overlay. Select Approve or Decline while the tool call is pending.

The remote endpoint publishes the same public tool schemas before and after authentication so an existing connection can discover new tools. Each schema declares its OAuth scope. Personal results and writes require a bearer token with the corresponding scope and current Ledger permission. Browser-side operations recheck vault permissions. The hosted endpoint receives the selected tool input and result in memory to communicate with ChatGPT. The short-lived database queue contains encrypted messages. The vault and browser session keys stay with Ledger. No refresh token is issued.

The production origin is configured by default. For another deployment set `MCP_PUBLIC_ORIGIN` to its canonical HTTPS origin, without a trailing slash. Local tests may use a loopback HTTP origin. Deploy Prisma migrations as part of the normal Vercel build.

## Connect a local desktop assistant

Korss Ledger provides a Node 24 stdio MCP server for desktop clients that can launch a local process. One process pairs with one unlocked Ledger tab on the same computer. Only keep one paired tab open at a time. Use a separate random pairing key for each assistant. Permissions apply to the paired vault; the current release supports one active assistant on the device.

1. Clone this repository locally. The bridge uses only Node built-ins and the included channel module.
2. Generate a pairing key locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Keep it in your MCP client's private configuration. The Ledger account private key is a different credential and belongs only in Ledger.
3. Register this server in the desktop client's MCP configuration. Substitute the absolute path and pairing key. Restart the client after editing. For local development set KORSS_ORIGIN to the exact Ledger origin including port.

```json
{
  "mcpServers": {
    "korss-ledger": {
      "command": "node",
      "args": ["/absolute/path/to/korss-ledger/scripts/mcp.mjs"],
      "env": {"KORSS_MCP_KEY": "<64 lowercase hex characters>"}
    }
  }
}
```

4. Unlock Korss Ledger and open **Settings → AI assistant access (MCP)**. Select individual permissions, enter the pairing key and connect. Allow the browser to contact the local network if prompted. Keep Settings open. Refresh the assistant's tool list after changing permissions. Calls made while disconnected time out after 45 seconds.
5. Try “Summarize my review queue for 2026.” For categorization, enable merchant review and rule creation, then ask the assistant to suggest merchant aliases for uncategorized spending. Ledger requests confirmation before saving each new rule. Delete a saved rule in Settings to reverse its effect on derived categories.

## Protocol and trust decisions

- The assistant launches the server over newline-delimited stdio JSON-RPC (protocol version 2025-11-25). Standard output carries only protocol messages. The browser channel is an implementation detail; port 43871 is not a public MCP endpoint. ChatGPT uses the hosted endpoint described above.
- Connecting is explicit. Permissions are kept in the encrypted vault, default to empty for existing and new users, filter local tool discovery, and are checked again against the unlocked vault for every invocation. Stale tool discovery grants no authority.
- The browser contacts a fixed loopback address. The listener binds IPv4 loopback only and checks both Host and the exact browser Origin. Each request and response carrying work is authenticated and encrypted with AES-GCM under the pairing key and bound to its direction and request challenge. The bridge does not receive a vault key, session cookie or encrypted vault snapshot.
- Treat statements, notes, labels and model answers as untrusted data. Only the tool schema and the selected records determine what can change. Every write displays an approval request. Declining, disconnecting, losing the permission or changing the vault revision while approval is pending cancels the write. The browser checks the request again before saving to the encrypted vault.
- A trusted desktop assistant receives plaintext tool results and can pass them to its model provider. Grant only the fields needed for a task. Disconnect or leave Settings to end polling; clear individual permissions to deny subsequent calls. To replace the pairing key, disconnect and restart the desktop server with a fresh key.

See the protocol documentation for [stdio transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports), [tool discovery and invocation](https://modelcontextprotocol.io/specification/2025-11-25/server/tools), [security and scope minimization](https://modelcontextprotocol.io/docs/2025-11-25/tutorials/security/security_best_practices).

## Tool permissions and workflows

Every tool has a separate opt-in in Ledger. New tools start disabled. **Enable all permissions** selects every currently published tool in a single save. In ChatGPT, refresh the plugin's discovered tools after a server update, enable the tool permissions you want in Ledger, and authorize the connection again.

| Workflow | Tools |
| --- | --- |
| Find missing data | `workspace_coverage`, `list_accounts`, `list_imports`, `list_holdings`, `portfolio_history` |
| Inspect transactions | `list_transactions`, `transaction_evidence`, `list_audit_actions` |
| Review draft taxes | `tax_draft_status`, `list_tax_items`, `review_summary`, `list_review_groups`, `list_review_items`, `preview_review_group`, `apply_review_group`, `preview_review_item`, `apply_review_item` |
| Organize spending | `spending_summary`, `merchant_review`, `preview_spending_category`, `apply_spending_category`, `add_merchant_rule`, `create_spending_category` |
| Maintain accounts and statements | `link_vid_account`, `record_daily_activity`, `preview_statement_import`, `apply_statement_import` |
| Read portfolio and dashboard history | `portfolio_summary`, `portfolio_account_breakdown`, `daily_cash_flow` |
| Manage manual and reported balances | `create_manual_account`, `set_manual_cash_balance`, `remove_manual_cash_balance`, `set_reported_account_balance`, `remove_reported_account_balance` |
| Read investment funding and organize income | `investment_funding`, `income_summary`, `create_income_category`, `set_income_category`, `list_category_rules`, `set_category_rule`, `remove_category_rule` |
| Inspect all review queues | `review_progress` |
| Manage portfolios | `set_account_display`, `record_opening_holding`, `record_investment_activity`, `link_holdings_snapshot`, `list_price_coverage`, `set_market_mapping`, `set_asset_price`, `set_fx_rate` |
| Correct individual records | `classify_bank_transaction`, `remove_manual_entry` |
| Review categories | `list_categories`, `list_category_reviews`, `list_category_candidates`, `suggest_categories`, `list_category_suggestions`, `review_category_suggestions`, `assign_transaction_categories` |
| Reconcile transfers | `list_transfer_groups`, `list_transfer_items`, `link_transfer`, `set_transfer_target`, `dismiss_transfer`, `clear_transfer_decision` |
| Reuse transfer routes | `suggest_transfer_groups`, `review_transfer_suggestions`, `list_transfer_rules`, `remember_transfer_group`, `remove_transfer_rule` |
| Assist with tax review | `list_tax_suggestions`, `suggest_tax_reviews`, `review_tax_suggestions` |
| Map statement formats | `list_statement_profiles`, `inspect_statement_columns`, `preview_statement_profile`, `save_statement_profile` |
| Group custom reports | `list_custom_views`, `create_custom_view`, `custom_view_summary`, `list_custom_view_items`, `suggest_view_groups`, `review_view_suggestions` |

### Work through a queue

An external assistant can make its own suggestions using permitted data. These tools work with cloud AI disabled and never need the user's OpenAI key. Users who run cloud AI in the app can review those same suggestions through MCP.

1. Call `review_progress` with the year. Follow each list's `nextOffset` until it is null. Complete the read before changing a queue, since saving changes moves rows between lists.
2. Stage selected proposals. Ledger asks the user to confirm this save. Staging leaves account balances, categories, rules and draft taxes unchanged.
3. Read the updated suggestions and choose the current IDs. Use `decision` of `approve` or `dismiss` with at most 50 distinct IDs per request. Ledger asks separately before saving the decision. Re-read the queue after changes. If a call times out, check the records before retrying.
4. To finish in the app, disconnect the assistant. Open Review for categories, transfers and taxes, or the relevant custom report for view suggestions.

**Categories.** Use candidate IDs and direction-specific names to suggest categories. Merchant candidates and staged groups cover all years. New names are created on approval. High-confidence matches can generate reusable rules. Low-confidence matches and conflicting merchant identities stay specific to the selected transactions. Use transaction IDs with `assign_transaction_categories` for direct, year-specific corrections. This also covers entries with no usable merchant label.

**Transfers.** Check both sides in `list_transfer_items`. For two existing entries, pass both IDs to `link_transfer`. For a known account with no matching entry, use `set_transfer_target`. An assigned route can remain open until the other statement arrives. Use pending group IDs to stage suggested routes, then read the staged IDs from `list_transfer_groups`. Approved rules can affect other years and future imports. To record a new EUR movement with two manual legs, use `record_daily_activity` with `kind` set to `INTERNAL` and provide both account IDs. Never create an additional movement for an existing pair.

**Taxes.** Read the permitted treatment or evidence checks for each case. An evidence check cannot become an approved tax decision. Use `list_review_groups`, `list_review_items` and `transaction_evidence` to investigate. For a documented manual decision, preview a group or single item with an evidence note. Send the unchanged input and token to its apply tool. A changed decision or changed records require another preview. Confirmation updates the draft in Ledger. Filing stays with the user.

**Portfolio.** Check holdings and existing transactions before adding anything. Record an opening position only for missing units. For completed EUR trades, use the actual UTC timestamp, gross amount, quantity, country and any fee. Dividends require the actual withholding amount, including zero. A recorded sale still needs a verified receipt date. Manual entries can overlap later statement imports, so reconcile the affected account after uploading. Removing a manual transfer removes both manual legs. Imported rows cannot be removed through this tool. No tool places orders or initiates bank payments.

**Statements.** Use small samples to inspect headers and field types, validate a declarative mapper, and approve saving the profile. Importing the sample requires a separate preview and approval. Send UTF-8 text for CSV, JSON or XML imports and base64 for XLS or XLSX. The mapping tools support CSV, JSON, XLS and XLSX. The contents limit is 16,000 characters and 16,000 decoded bytes. Use the app for larger files. The hosted endpoint receives files supplied through MCP, so prefer a synthetic sample with the same layout when configuring a mapper.

**Custom reports.** Create the view and its groups, then list unresolved items with the view ID and year. Stage group choices using the item and group IDs, re-read the list and review the new IDs. Approval changes report assignments only. A later change of merchant, category or direction invalidates a pending suggestion. New views start with automatic cloud analysis off.

The settings panel shows how many tools are enabled in the vault and how many have been authorized across active ChatGPT grants. A particular token can have fewer scopes. If a client only sees older tools, refresh its tool definitions, enable the new permissions in Korss Ledger and reconnect. Grant access only to the workflows you want to share. Transaction descriptions and evidence can contain personal details.
