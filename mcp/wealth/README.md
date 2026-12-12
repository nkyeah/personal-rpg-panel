# Wealth MCP for Codex

This local stdio server reads and updates the same daily JSON files as the Wealth panel. Obsidian does not have to be running. The server does not call a model, use API keys, or open a network port. Results returned to Codex become part of that conversation.

## Setup (PowerShell)

From the plugin repository, with Node.js 22 and npm installed:

```powershell
Set-Location mcp/wealth
npm.cmd ci
npm.cmd run build
npm.cmd test
$server = (Resolve-Path 'dist/index.js').Path
$node = (Get-Command node.exe).Source
codex mcp add wealth -- $node $server --vault 'C:\path\to\your\vault'
codex mcp get wealth --json
```

Use an absolute vault path. Each operation resolves the records folder from the plugin settings: `wealthRecordsFolder`, otherwise `<dataFolder>/wealth` (default `RPG Panel/data/wealth`). Existing daily files are reused. Keep the checkout on disk and rebuild after updating. `codex mcp remove wealth` disconnects the server without deleting records.

## Examples

- “记一下今天午饭 28.50 元，另外收到兼职收入 300 元。” Resolve today with `wealth_get_context`, then append both entries with `wealth_record_transactions`.
- “把刚才那笔午饭改成 25.50。” Use `wealth_get_records` to find the ID and revision, then `wealth_update_transaction`. If several entries match, ask which one to change.
- “这个月收支多少？平均每天花多少？” Use `wealth_get_summary` with an inclusive date range. Fields ending in `_minor` are integer fen (100 fen = 1 yuan). Missing dates count as zero in the calendar-day average. Check `issues` before treating totals as complete.

Retry a timed-out write with the same payload and **same `request_id`**. For a distinct purchase use a fresh ID, even when amount and description match. Exclude transfers between your own accounts; count refunds as income. Never infer a missing amount or silently overwrite a stale revision.

## Data and concurrency

The supported daily format is schema `1.2`. A new day is created at `<records folder>/YYYY/MM/YYYY-MM-DD.json`; an existing uniquely named day is updated in place, including older directory layouts. Duplicate dates and invalid files are reported, not silently merged or overwritten. The summary covers cash flow, not the separate account-balance note or FIRE projections.

Writes preserve nutrition data and unknown fields, adding `_wealth_mcp` metadata for retry receipts and transaction revisions. Preserve that metadata during external edits. MCP writers on the same machine coordinate via a lock. An interrupted cross-date move uses a recovery journal; retry the original write with its original request ID. A sync service is not a distributed lock: avoid editing the same day on multiple computers before sync finishes. Tests use disposable vaults.
