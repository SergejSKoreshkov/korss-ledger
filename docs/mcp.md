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

| Permission | Information disclosed or change permitted |
| --- | --- |
| Review summary | Reasons and counts for the requested year |
| Portfolio summary | Aggregate EUR value and counts of priced/unpriced holdings |
| Merchant review | Up to 25 distinct uncategorized descriptions per page plus category names; repeated requests can read the full list for a year |
| Add merchant rule | A validated alias for an existing category, with user confirmation showing its effect across the workspace. The assistant receives the affected count and rule ID. Explicit overrides take precedence. |

## Protocol and trust decisions

- The assistant launches the server over newline-delimited stdio JSON-RPC (protocol version 2025-11-25). Standard output carries only protocol messages. The browser channel is an implementation detail; port 43871 is not a public MCP endpoint. ChatGPT uses the hosted endpoint described above.
- Connecting is explicit. Permissions are kept in the encrypted vault, default to empty for existing and new users, filter tool discovery, and are checked again against the loaded vault for every invocation. Stale tool discovery grants no authority.
- The browser contacts a fixed loopback address. The listener binds IPv4 loopback only and checks both Host and the exact browser Origin. Each request and response carrying work is authenticated and encrypted with AES-GCM under the pairing key and bound to its direction and request challenge. The bridge does not receive a vault key, session cookie or encrypted vault snapshot.
- Treat merchant strings as untrusted statement data. The write tool accepts only a bounded literal alias and an existing category. Approval happens in Ledger and writes use the regular encrypted vault revision checks. No tool performs arbitrary queries, modifies tax records, submits filings, or makes payments.
- A trusted desktop assistant receives plaintext tool results and can pass them to its model provider. Grant only the fields needed for a task. Disconnect or leave Settings to end polling; clear individual permissions to deny subsequent calls. To replace the pairing key, disconnect and restart the desktop server with a fresh key.

Protocol references: [stdio transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports), [tool discovery and invocation](https://modelcontextprotocol.io/specification/2025-11-25/server/tools), [security and scope minimization](https://modelcontextprotocol.io/docs/2025-11-25/tutorials/security/security_best_practices).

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

For a tax review, list groups, page through items, and fetch evidence for specific events. Preview the intended treatment with an evidence note. Pass the same input and returned token to the corresponding apply tool and approve the prompt in the unlocked Ledger tab. A changed decision or changed records require a fresh preview. Every write displays a confirmation in Ledger. Tax changes affect the draft.

Statement tools accept small CSV or XML payloads up to 16,000 UTF-8 bytes. Use Statements in Ledger for larger files. List tools return 20 items per request where pagination applies. Continue with the returned offset. Evidence access returns selected statement fields, including private transaction descriptions when present. Credentials, full vault downloads, bulk deletion, bank payments and filing are outside the MCP interface.
