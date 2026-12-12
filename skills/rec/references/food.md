# 饮食事件与营养汇总

一次饮食事件对应同一餐或同一次饮食场景。多种食物放进同一个 `items`，分别发生的餐次各有一条事件。

仅有餐费金额的片段用于生成财务条目。原文包含食物或饮品描述时生成饮食事件，结合已描述的食物估算缺失的分量与营养。

```json
{
  "place": "",
  "items": [
    {
      "name": "包子",
      "amount": 2,
      "unit": "个",
      "calories_kcal": 400,
      "macros_g": { "carbs": 60, "protein": 14, "fat": 12 }
    }
  ],
  "total_calories_kcal": 400,
  "total_macros_g": { "carbs": 60, "protein": 14, "fat": 12 },
  "raw_data": "吃了两个包子"
}
```

- `place` 为地点、商家或来源，未知时为空字符串。
- `items[].name` 拆到可分别估算营养的食物名称。
- 数量缺省为 1，单位按语义使用份、个、杯、碗、盒等。
- `calories_kcal` 和 `macros_g` 表示整个条目的合计值。例如数量为 2 时直接填写两份的合计，汇总脚本按条目求和。
- `macros_g` 包含碳水 `carbs`、蛋白质 `protein`、脂肪 `fat`，单位为克，营养值采用有限的非负数。
- 用户提供的营养值优先，缺失部分结合食物、分量和做法估算。描述模糊时采用合理分量并在回复说明估算，保留原话供更正。
- `raw_data` 逐字保留原话或日记片段，包含原有错别字。
- 按模板字段新增条目，日期由根级 `date` 表示。

每次 `food` 变化或旧文件升级时，用 `scripts/update_daily_totals.py --file <候选临时文件>` 统一计算事件总量与日总量。既有条目缺少 `items` 时，脚本继续使用其已存的事件总量。

## 饮食文件写入

- 只在目标 Obsidian 仓库内操作，仓库未确定时询问路径。优先用 `wealth_get_context` 返回的 `records_folder`；饮食离线时，从仓库内 `.obsidian/plugins/personal-rpg-panel/data.json` 取非空 `wealthRecordsFolder`，否则取 `<dataFolder>/wealth`（默认 `RPG Panel/data/wealth`）。不要输出完整配置。
- 沿用目录内唯一的同名日期文件；有多份或 JSON 无效则停下。没有时建 `YYYY/MM/YYYY-MM-DD.json`：schema 为 `1.2`，`date` 为目标日期，`food` 和 `finance` 为空数组，日热量和三项宏量初值为零。
- 从最新版本只改 `food` 及营养汇总，完整保留 `finance`、`_wealth_mcp` 与未知字段。日记去重按原句、地点、食物名称/数量/单位及出现次数，不比较估算热量。
- 在同目录 UTF-8 临时文件上运行汇总脚本并校验日期与结构；确认原文件未变再原子替换。若有并发写入或待恢复的跨日操作，暂缓写入，重新读取再合并，不能用旧副本覆盖账本。回复注明估算营养。
