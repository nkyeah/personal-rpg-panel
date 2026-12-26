<p align="center">
  <img src="docs/media/mark.svg" width="84" height="84" alt="Personal RPG Panel">
</p>

<h1 align="center">Personal RPG Panel</h1>

<p align="center">
  <strong>把 Obsidian 仓库变成你的 RPG 角色面板</strong>
</p>

<p align="center">
  <em>探索学过的技术，整理随身装备，回顾重要时刻，看看钱花在了哪里。</em>
</p>

<p align="center">
  <img src="docs/media/badges.svg" width="508" alt="Obsidian 1.7.2 及以上 · 数据存于仓库 · 支持 Wealth MCP · 0BSD 许可">
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> ·
  <a href="#安装">安装</a> ·
  <a href="#技术栈">技术栈</a> ·
  <a href="#装备">装备</a> ·
  <a href="#主线">主线</a> ·
  <a href="#财富">财富</a> ·
  <a href="#隐私">隐私</a> ·
  <a href="docs/guide.zh-CN.md">使用指南</a>
</p>

![四个板块一览，包含技术图谱、角色装备、主线时间线和收支日历](docs/media/overview.zh-CN.png)

## 技术栈

开启 **Auto incremental analysis** 后，插件会等你暂停编辑，再分析所选目录里的变化。演示中，新增的 `Mamba.md` 让深度学习图谱长出一个**状态空间模型**分支。点击新分支，就能看到 Mamba、S4 和选择性扫描。

![扫描新笔记后，技术球长出状态空间模型分支。点击分支查看三个概念，再转动球体](docs/media/technology.zh-CN.gif)

用名称或别名搜索，可以直接跳到其他分支。切换到编辑模式 **Edit mode**，还可以查看概念对应的笔记原文、修正关系，或切换到二维视图。

## 装备

在 **Equipment** 里，从仓库 **Storage** 拖出背包，放到两件装备之间。轨道上的其他物品会一边转动，一边给背包腾出位置。回家卸下背包时，直接把它拖回仓库就行。

![把背包从仓库拖到角色身边的轨道上，再拖回仓库](docs/media/equipment.gif)

硬件、软件和订阅都能记在同一份清单里。可以手动添加，也可以从一篇笔记里提取，核对后再保存。你还可以记录价格和续费日期，给设备生成专属插画。

## 主线

新日记写下了鸟鸣地图收到的第一份用户投稿。插件在本地扫描到这段经历，等你确认后，时间线上就多了一个里程碑。点击节点能读到当时的日记原文，拖动再松手，整条曲线会跟着回弹。

![扫描新日记，确认候选事件后，时间线从项目发布延伸到第一份用户投稿](docs/media/mainline.zh-CN.gif)

打开 **Mainline → Edit mode → Review inbox**，选择要保留的经历。确认后的事件保存在 `Mainline.md` 中，停用插件后依然可以阅读。

## 财富

“今天赚了 2 万，帮我记一下。” 接入 [Wealth MCP](mcp/wealth/README.md) 后，个人助手可以把收入写入当天的账单。回到 **Wealth**，余额从 98 万元自动更新到 100 万元。

![助手记入 2 万元收入，余额从 98 万元更新到 100 万元。在热力图上悬停核对当日收支，再切换年份](docs/media/wealth.zh-CN.gif)

切换年份，悬停查看单日收支。绿色表示当天有结余，红色表示支出超过收入。你还可以查看分类支出、储蓄率、现有现金能维持几个月，以及财务独立、提前退休（FIRE）的目标进度。面板读取仓库内按天保存的 JSON 账单，目前支持人民币（CNY）。

*演示在插件的浏览器预览中录制。Personal Agent 窗口和节点生长动画为演示效果。技术栈使用筛选后的真实主题和预设的模型结果，装备选自实际使用的物品。日记和账单均为虚构，记账通过隔离环境中的 Wealth MCP 完成。

## 安装

需要 **Obsidian 桌面端 1.7.2 或更高版本**。从[最新发行版](https://github.com/nkyeah/personal-rpg-panel/releases/latest)下载 `main.js`、`manifest.json` 和 `styles.css`。

如果想自行构建这三个文件，需要 Git、Node.js 24 和 npm。

```sh
git clone https://github.com/nkyeah/personal-rpg-panel.git
cd personal-rpg-panel
npm ci
npm run build
```

1. 在 Obsidian 仓库内新建 `.obsidian/plugins/personal-rpg-panel/` 目录。
2. 将下载或自行构建的三个文件复制到该目录。
3. 重新加载 Obsidian，在 **设置 → 第三方插件** 中启用 **Personal RPG Panel**。
4. 打开命令面板，运行 **Open Personal RPG Panel**。

**不用 API 密钥也能先体验。** 打开 **Equipment → Edit mode → + Add equipment**，保存一件物品，再从 **Storage** 拖到角色身边。其他板块的配置步骤和示例见[中文使用指南](docs/guide.zh-CN.md)。

面板会跟随 Obsidian 的深浅色主题，并记住上次浏览的位置。点击或拖动顶部导航栏即可切换板块，按 **Ctrl+R** 刷新当前面板。

点击 **Mainline** 或 **Technology** 右上角的循环箭头，或在面板内按 **Ctrl+Shift+U**，即可同时扫描日记并增量更新技术栈。在 **General → Update mainline and technology at midnight** 开启定时更新后，插件会在本地时间每天零点运行。错过零点时，唤醒电脑或重新打开 Obsidian 会补跑一次。日记候选进入待审核列表，技术栈会使用已配置的模型服务，可能产生费用。

## 隐私

默认数据目录是仓库内的 `RPG Panel/data`。手动管理装备、本地扫描日记和查看财富面板都不需要调用模型。

- **技术栈** 通过你配置的语言模型构建图谱。开始前请检查分析目录及其所有子目录。自动分析默认关闭。
- **装备** 在你发起提取时发送所选笔记的内容，生成插画时发送物品的绘图提示词。
- **主线** 默认在本地扫描。使用可选的 AI 功能时，才会将选中的日记材料发送给你配置的服务商。

插件免费。可选的 AI 功能可能需要注册服务商账号并支付调用费用。默认使用 DeepSeek 分析文本、OpenAI 生成用于概念匹配的向量、DMXAPI 绘制装备插画。你可以更换这些服务。请求失败时可能会切换到其他已配置的服务，发送私人笔记前请检查所有启用的端点。

API 密钥以明文保存在插件的 `data.json` 中。请避免将该文件和个人数据目录提交到公开仓库。详见[模型服务与隐私](docs/guide.zh-CN.md#模型服务与隐私)。

## 开发

运行 `npm test` 执行回归测试，`npm run lint` 检查代码，`npm run dev` 监听改动并自动构建。插件入口是 [src/main.ts](src/main.ts)。还可以通过[可选的 Wealth MCP 服务](mcp/wealth/README.md)在 Codex 中读写同一份账本。

## 许可

项目采用 [Zero-Clause BSD](LICENSE) 许可。内置字体遵循[各自的许可协议](assets/fonts/)。构建产物保留了 D3 的 force、dispatch、quadtree 和 timer 模块的 [ISC 许可声明](https://github.com/d3/d3-force/blob/v3.0.0/LICENSE)。
