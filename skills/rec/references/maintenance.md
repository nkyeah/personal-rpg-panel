# 历史维护与目录迁移

先用 Wealth MCP 的 `wealth_get_context` 确认实际记录目录；离线定位见[饮食文件写入](food.md#饮食文件写入)。随 skill 提供的脚本位于 `scripts/update_daily_totals.py`。

日常写入使用 `--file` 精确选择文件。按日期或批量维护时显式传入 `--root`，使用同一个记录目录。

```powershell
python "<skill目录>\scripts\update_daily_totals.py" --file "<记录目录>\2026\11\2026-11-15.json"
python "<skill目录>\scripts\update_daily_totals.py" --root "<记录目录>" --date 2026-11-15
python "<skill目录>\scripts\update_daily_totals.py" --root "<记录目录>" --all
```

用户要求批量补齐营养汇总或迁移旧 schema 时执行批量命令。脚本只选择日期命名的 JSON，逐个保留已有字段并更新营养汇总，支持旧版本升级为 `1.2`。

旧位置的脚本可沿父目录找到仓库的插件配置，解析 `wealthRecordsFolder` 或 `<dataFolder>/wealth`。Skill 内的独立副本通过 `--file` 或 `--root` 定位目标。

新目录沿用 `<YYYY>/<MM>/<YYYY-MM-DD>.json`。同一日期已有文件时沿用其位置，将重复日期文件作为需核对的维护项，避免 Wealth 排除重复日期。
