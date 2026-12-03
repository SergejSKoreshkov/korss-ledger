# Connect a desktop assistant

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

- The assistant launches the server over newline-delimited stdio JSON-RPC (protocol version 2025-11-25). Standard output carries only protocol messages. The browser channel is an implementation detail; port 43871 is not a public MCP endpoint. Cloud-only clients that require a remote HTTP endpoint need a different deployment design.
- Connecting is explicit. Permissions are kept in the encrypted vault, default to empty for existing and new users, filter tool discovery, and are checked again against the loaded vault for every invocation. Stale tool discovery grants no authority.
- The browser contacts a fixed loopback address. The listener binds IPv4 loopback only and checks both Host and the exact browser Origin. Each request and response carrying work is authenticated and encrypted with AES-GCM under the pairing key and bound to its direction and request challenge. The bridge does not receive a vault key, session cookie or encrypted vault snapshot.
- Treat merchant strings as untrusted statement data. The write tool accepts only a bounded literal alias and an existing category. Approval happens in Ledger and writes use the regular encrypted vault revision checks. No tool performs arbitrary queries, modifies tax records, submits filings, or makes payments.
- A trusted desktop assistant receives plaintext tool results and can pass them to its model provider. Grant only the fields needed for a task. Disconnect or leave Settings to end polling; clear individual permissions to deny subsequent calls. To replace the pairing key, disconnect and restart the desktop server with a fresh key.

Protocol references: [stdio transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports), [tool discovery and invocation](https://modelcontextprotocol.io/specification/2025-11-25/server/tools), [security and scope minimization](https://modelcontextprotocol.io/docs/2025-11-25/tutorials/security/security_best_practices).
