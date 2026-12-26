# Personal RPG Panel user guide

**English** · [简体中文](guide.zh-CN.md)

[Overview and installation](../README.md) · [Technology](#technology) · [Equipment](#equipment) · [Mainline](#mainline) · [Wealth](#wealth) · [Providers and privacy](#providers-and-privacy)

## First run

Open **Settings → Personal RPG Panel → General**. The default **Data folder** is `RPG Panel/data`. Use vault-relative paths throughout the settings. Entering a new folder path moves the current data to that path. Selecting a folder that already exists switches to its dataset. Press **Enter** or leave the field to apply the change.

| Folder | Contents |
| --- | --- |
| `technologies/` | Extracted concepts, evidence, links, overrides, processing checkpoints and graph layout |
| `equipment/` | Inventory in `equipment.json` and illustrations in `equipment-images/` |
| `mainline/` | Confirmed events in `Mainline.md` and review state in `diary-review-v1.json` |
| `wealth/` | Daily JSON records and an optional balance note |

The four views use your own data. The examples in the GIFs are for demonstration. Keep the data folder separate from the folders you select for analysis. The upper-right mode switch applies across all four views. Returning to a view restores its saved selection and filters. Use **Ctrl+R** to refresh the open panel.

### Update Mainline and Technology together

Click the circular arrows next to **Edit mode** on either page, press **Ctrl+Shift+U** in the panel, or run **Update mainline and technology** from the command palette. This scans the saved diary folders locally and sends suggestions to **Review inbox** for confirmation. The technology map runs an incremental build with your configured providers. Review the analysis folders first, as notes in those folders can be sent to a paid API.

**General → Update mainline and technology at midnight** is off by default. Enabling it schedules the next local midnight independently of the two file watchers. If you miss several days, the plugin catches up once when Obsidian reopens or the computer wakes. A busy panel checks again in a minute. You can retry an incomplete run manually without changing the schedule.

## Technology

1. Set up a [language model](#providers-and-privacy) under **General**.
2. Under **Technology map → Analysis folders**, replace the example paths with one small folder of notes, such as `Learning/Vision`. Check its subfolders and file extensions before starting.
3. Open **Technology → Edit mode → Incremental build**. Start with a few files to check the results and your provider’s usage.
4. Switch back to **View mode**. Open a topic to see its children. Click the parent name to go up one level. Search includes aliases.

The default **Main topics** view groups concepts into branches. **All evidence** includes less prominent entries. An organizing topic can have no direct mentions of its own. A concept shared across branches keeps one identity. Scores reflect evidence in the selected files and do not measure expertise.

Drag the sphere to rotate it. Hold **Ctrl** and scroll to zoom. In **Edit mode**, switch between **Sphere** and **2D** or use **Edit overrides** to merge aliases and force or block relationships. Overrides persist across rebuilds. Hierarchy links cannot form cycles.

### Builds and recovery

The scanner reads supported text and code files recursively. For Excalidraw Markdown it keeps the readable introduction and text elements, skipping compressed drawing data. Long files are split into chunks. The pipeline extracts mentions, checks for omissions, resolves aliases, organizes concepts into topics, and validates relationships.

**Incremental build** reuses completed work. If a request fails, check the endpoint and rate limits, then run it again. Successful extraction and coverage checks are saved separately. **Full rebuild** bypasses caches and can repeat paid requests.

**Auto incremental analysis** is disabled by default. If enabled, file changes, renames, and deletions in the selected paths schedule a build after a quiet period. A run can also pick up unfinished work. Use an incremental build to catch up after editing files while Obsidian was closed.

| File under `technologies/` | Purpose |
| --- | --- |
| `files.json`, `extraction-cache/`, `coverage-cache/` | File fingerprints and resumable extraction |
| `mentions.jsonl`, `concepts.json`, `edges.json` | Source evidence, concept identities, and validated links |
| `aliases.json`, `candidates.json`, `embeddings/` | Name matching and optional cached vectors |
| `organization-state.json` | Topic planning, placement, and review checkpoints |
| `user-overrides.json`, `layout.json` | Manual rules and 2D layout |

## Equipment

Choose **Edit mode → + Add equipment**. Enter a name, choose the item type, fill in any billing or renewal details, and select **Save equipment**. Return to **View mode** and drag the item between **Storage** and the character. Drop it between two orbiting items to choose its position. **Undo** restores the previous arrangement.

**Extract from note** sends one selected Markdown note to the language model. Review the suggested items before saving them. The limit is 32,000 characters per note. Editing that note later does not automatically import new items.

For device art, configure the image provider under **General** and choose a default background under **Equipment**. With a transparent background, the plugin checks the returned PNG for transparency and may remove a light background connected to its edges. Very pale items can lose detail. When the plugin cleans an image, it also keeps the original.

## Mainline

To try the local scanner, create `Journal/2026-03-21.md` with a sentence like this one.

```text
I released the first version of my birdsong map app.
```

1. In **Settings → Personal RPG Panel → Mainline**, add `Journal` to **Diary folders**, then select **Save diary folders** and **Scan diaries**.
2. Open **Mainline → Edit mode**. The **Review inbox** appears below the timeline.
3. Check the quotation and date. Edit the title, category, or importance and choose **Confirm event**. You can also ignore a suggestion or merge evidence into an existing event.

**Watch diary changes** is on by default. It refreshes local suggestions for the selected folders. The scanner favors first-person accounts of completed events and can miss less explicit passages. You decide which events appear on the route. Use **Date to confirm** in the inbox to fill in missing dates.

Select a node to see its source passage. Drag the canvas to pan or choose **Latest** to return to the newest event. **Open Mainline.md** in settings opens the underlying note. Preserve the event markers and sources when editing it by hand. A rescan leaves confirmed events intact. The optional **Legacy quest view** stores goal-based stories separately.

## Wealth

The dashboard reads daily JSON records recursively from the default `wealth/` directory or the records folder selected in settings. Use one file per date. For example, save the following as `RPG Panel/data/wealth/2026/03/2026-03-21.json`.

```json
{
  "schema_version": "1.2",
  "date": "2026-03-21",
  "finance": [
    { "type": "income", "amount": 800, "category": "Freelance" },
    { "type": "expense", "amount": 32.50, "category": "Food" }
  ]
}
```

The filename must match the date. Use nonnegative CNY amounts with at most two decimal places. The transaction type determines the sign. **Detail** lists invalid records and duplicate dates. Changes to the ledger refresh the visible dashboard.

### Set a balance

In **Settings → Personal RPG Panel → Wealth**, enter a **Baseline date** and **Opening balance**, then select **Save wealth settings**. The amount is the balance before that day’s transactions. With the example above, a starting balance of CNY 1,000 on March 21 gives a closing balance of CNY 1,767.50.

Alternatively, put `account-balance.md` in the records folder, or select a specific Markdown balance note. A balance note takes precedence and represents an already settled amount. The dashboard counts transactions after its date so the same day’s entries are counted once.

```markdown
## Current balance

- Balance: **1767.50 CNY**
- Updated: 2026-03-21
```

### Read the charts

- **Total assets** opens in months. Choose a different interval to start with 30 periods. Select a chart to zoom with the wheel and drag to pan. Click outside or press **Esc** to resume page scrolling.
- **Cash flow** shows a full calendar year. Drag the year selector or click a year. Hover to read daily totals and select a recorded day to open its entries.
- **Income & expenses** and **Spending by category** have independent time controls. Missing days contribute zero income and expenses, and the last known balance carries forward. Check record coverage in **Detail** before interpreting trends.
- **FIRE progress** uses average daily spending from the first valid record through today, including missing days. This version multiplies that average by **356** to estimate annual spending, then divides by the withdrawal rate, initially **3.5%**. **Detail** lets you adjust assumptions for investable assets, cash reserves, and essential spending.

Wealth remembers chart intervals and browsing choices. At the start of a new local day, date-based views advance to the latest date once.

The optional [Wealth MCP server](../mcp/wealth/README.md) lets Codex read and update the same files. Its results become part of the client conversation. The dashboard works independently of the server.

## Providers and privacy

Open **Settings → Personal RPG Panel → General** to configure only the services you plan to use.

| Service | Setup | Data sent |
| --- | --- | --- |
| Language model | Under **Add LLM endpoint**, select **Add**. Enter the full OpenAI-compatible chat completions URL, model, and API key if required. Lower priority numbers run first. | Technology file content and context, a selected equipment note, or selected diary material when you request AI assistance |
| Embeddings | Optionally set an embeddings endpoint, model, and key. Without a key the plugin uses lexical matching. | Text used to find candidate concept matches |
| Image generation | Enter an OpenAI Images-compatible URL, model, and key. Use a root URL, a `/v1` base, or the full `/images/generations` endpoint. The provider must return a base64-encoded PNG. | The equipment illustration prompt |

Only configure providers you trust. Check every enabled endpoint because requests can fall back to another provider. Model calls can incur charges. Reduce **Maximum concurrent model requests** if a provider returns rate-limit errors. Each manual image generation makes one request without automatic retries.

A journal inside a Technology analysis folder can be included in a build even if you use only local Mainline scanning. Review folder boundaries before enabling background builds.

Plugin settings, saved view state, and API keys are stored in `.obsidian/plugins/personal-rpg-panel/data.json`. Keys are plain text. Review your sync and backup rules. Keep the settings file, graph evidence, diary review cache, and ledger private. When reporting a bug, reproduce it with a short fictional note or ledger entry.
