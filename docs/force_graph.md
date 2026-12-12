# 二维技术图谱

在 **Technology → Edit mode** 下切换到 **2D**。拖动、缩放或固定节点只会调整布局。实线表示上下级关系，虚线表示同级关联。点击主题可以进入下一层。

## 相关文件

| 相对项目根目录的路径 | 用途 |
| --- | --- |
| `src/forceLayout.ts` | D3 模拟、拖动、固定/释放、暂停和清理 |
| `src/main.ts` | 插件生命周期、命令注册、服务和坐标存储 |
| `src/panelView.ts` | 图谱视图、DOM 坐标同步、控制按钮和板块导航 |
| `src/graphNavigation.ts` | 导航索引、直接子级、多父级路径和待归类集合 |
| `src/graphLayout.ts` | 布局迁移、有效性校验及写入快照 |
| `scripts/test-graph-navigation.mjs` | 层级/关联语义、路径、旧环防护和布局迁移测试 |
| `scripts/fixtures/navigation-graph.json` | 可公开的四层、多父级、同级三角关联测试数据 |
| `styles.css` | 固定状态和拖动呈现 |
| `scripts/test-force-layout.mjs` | 无浏览器布局回归测试 |
| `scripts/serve-graph-preview.mjs` | 编译实际视图并提供仅本机预览 |
| `scripts/browser-obsidian-adapter.mjs` | 测试专用 Obsidian 宿主适配，不进入生产包 |
| `scripts/test-graph-browser.py` | Playwright 真实浏览器交互测试 |

布局保存在 `<Data folder>/technologies/layout.json`。默认数据根目录为 `RPG Panel/data`。以下为虚构的布局示例。

```json
{
  "version": 3,
  "updatedAt": "2026-10-13T00:00:00.000Z",
  "positions": { "cv": { "x": 900, "y": 540 } },
  "pinnedIds": ["cv"],
  "scopes": {
    "node:cv": {
      "positions": { "detection": { "x": 780, "y": 460 } },
      "pinnedIds": ["detection"]
    }
  }
}
```

兼容旧版 v1/v2 文件；旧位置和固定状态保留在顶层。缺失的 `pinnedIds` 视为空。每个父节点下的布局独立，同一个子节点从不同父级进入时不会互相覆盖。只接受有限数值坐标，不裁剪到旧画布边界。只在稳定、拖动结束、固定切换和视图销毁等时机写盘，不逐帧写盘；写入串行执行。关闭视图或重新渲染时停止旧模拟并移除回调。

## 本地验证

```sh
npm ci
node scripts/test-force-layout.mjs
node scripts/test-graph-navigation.mjs
node scripts/serve-graph-preview.mjs scripts/fixtures/navigation-graph.json
```

预览使用项目自带的示例图谱，不需要读取个人仓库。
