<p align="center">
  <img src="docs/media/mark.svg" width="84" height="84" alt="Personal RPG Panel">
</p>

<h1 align="center">Personal RPG Panel</h1>

<p align="center">
  <strong>A character sheet for your Obsidian vault</strong>
</p>

<p align="center">
  <em>Explore what you’ve learned, see what you carry, revisit milestones, and follow your cash flow.</em>
</p>

<p align="center">
  <img src="docs/media/badges.svg" width="508" alt="Obsidian 1.7.2+ · Vault storage · Wealth MCP · 0BSD license">
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> ·
  <a href="#install">Install</a> ·
  <a href="#technology">Technology</a> ·
  <a href="#equipment">Equipment</a> ·
  <a href="#mainline">Mainline</a> ·
  <a href="#wealth">Wealth</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="docs/guide.md">User guide</a>
</p>

![Personal RPG Panel overview with a technology sphere, orbiting gear, journal timeline, and cash flow calendar](docs/media/overview.png)

## Technology

With **Auto incremental analysis** enabled, the plugin checks selected folders after you pause editing. In this example, a new note called `Mamba.md` adds **State space models** to the Deep Learning branch. Open it to explore Mamba, S4, and selective scan.

![A scan of Mamba.md adds a State space models branch to the sphere. Opening it reveals Mamba, S4, and selective scan](docs/media/technology.gif)

Search by name or alias to jump across branches. In **Edit mode**, you can switch to a 2D graph, inspect the source passages behind a concept, or correct a relationship.

## Equipment

Drag a backpack from **Storage** into a gap in the orbit. The other items keep moving and make room for it. Drag it back when you unpack.

![A backpack moves from Storage into the orbit around the character and back again](docs/media/equipment.gif)

Keep hardware, software, and subscriptions in one inventory. Add items by hand, or review suggestions extracted from a note. You can also track prices and renewal dates and generate an illustration for a device.

## Mainline

The first community recording arrives on a birdsong map. A local scan finds the journal entry, and the timeline extends to the new milestone once you confirm it. Select a node to read the original passage, or give it a gentle pull and watch the route spring back.

![A new diary entry is reviewed and confirmed. The timeline grows from the launch of Dawn Atlas to its first community recording](docs/media/mainline.gif)

Choose which events to keep in **Mainline → Edit mode → Review inbox**. Confirmed events live in `Mainline.md`, where you can read them even with the plugin disabled.

## Wealth

“I earned ¥20,000 today.” With [Wealth MCP](mcp/wealth/README.md) connected, your personal assistant can record the income in today’s ledger. When you return to **Wealth**, the balance updates automatically from ¥980,000 to ¥1,000,000.

![An assistant logs ¥20,000 in income. Wealth updates to ¥1,000,000, then shows the daily totals and calendar years](docs/media/wealth.gif)

Switch years and hover over a day to compare income and expenses. Green marks a surplus and red marks a deficit. The dashboard also shows category spending, savings rate, cash runway, and progress toward financial independence and early retirement (FIRE). Wealth reads daily JSON files and currently supports **CNY**.

*Recorded in the plugin’s browser preview. The Personal Agent window and animated branch growth illustrate the workflow. Technology uses selected real topics and a simulated model response. Equipment uses real gear. The journal and ledger are fictional. An isolated Wealth MCP server recorded the demo transaction.*

## Install

Use **Obsidian desktop 1.7.2 or later**. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/nkyeah/personal-rpg-panel/releases/latest).

To build those files yourself, use Git and Node.js 24 with npm.

```sh
git clone https://github.com/nkyeah/personal-rpg-panel.git
cd personal-rpg-panel
npm ci
npm run build
```

1. Create `<vault>/.obsidian/plugins/personal-rpg-panel/`.
2. Copy all three downloaded or locally built files into that folder.
3. Reload Obsidian and enable **Personal RPG Panel** in **Settings → Community plugins**.
4. Run **Open Personal RPG Panel** from the command palette.

**Try it without an API key.** Open **Equipment → Edit mode → + Add equipment**, save an item, then drag it from **Storage** onto the character. To try the other views, follow the [setup guide](docs/guide.md).

The panel follows your Obsidian theme and remembers where you left off. Click or drag across the top bar to switch views. **Ctrl+R** refreshes the open panel.

To scan diaries and update the technology map together, click the circular arrows in **Mainline** or **Technology**, or press **Ctrl+Shift+U** in the panel. For a daily run, enable **General → Update mainline and technology at midnight**. If the computer is asleep or Obsidian is closed at local midnight, the plugin catches up once on wake or launch. Diary suggestions stay in the review inbox. Technology updates use your configured model providers and may incur charges.

## Privacy

The default data folder is `RPG Panel/data` inside your vault. Manual inventory entries, local diary scans, and the Wealth dashboard work without a model.

- **Technology** uses a configured language model to build the map. Check the analysis folders and their subfolders before running a build. Automatic analysis is off by default.
- **Equipment** sends the selected note for extraction or an item prompt for image generation when you request it.
- **Mainline** scans locally by default. Optional AI actions send the selected diary material to your configured provider.

The plugin is free. Optional AI features may require a provider account and incur charges. The editable defaults are DeepSeek for text analysis, OpenAI for optional concept matching via embeddings, and DMXAPI for illustrations. Review all enabled endpoints before sending private notes, as requests can fall back to another configured provider.

API keys are stored in plain text in the plugin’s `data.json`. Keep that file and your personal data folder out of public repositories. See [provider settings and data handling](docs/guide.md#providers-and-privacy).

## Development

Run `npm test` for the regression suite, `npm run lint` for linting, and `npm run dev` to rebuild on changes. The plugin entry point is [src/main.ts](src/main.ts). The [optional Wealth MCP server](mcp/wealth/README.md) reads and writes the same ledger from Codex.

## License

[Zero-Clause BSD](LICENSE). The [bundled fonts](assets/fonts/) have separate licenses. The build includes the [ISC license](https://github.com/d3/d3-force/blob/v3.0.0/LICENSE) for D3’s force, dispatch, quadtree, and timer modules.
