# 数据 JSON 结构（generate_text_project_report.py）

必填顶层字段（缺一即报错退出，不做静默推断）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `project_name` | string | 项目/客户名称，如 `某某区政务服务中心` |
| `period_label` | string | 周期展示文本，如 `2026年10月1日-10月31日` |
| `totals` | object | 至少含 `sessions`（巡检会话总数） |
| `summary_cards` | array | 4 张指标卡 `{label, value}`，value 为数字 |
| `daily_sessions` | object | 日会话量 `{ "10月1日": 195, ... }`，插入序即时间序 |
| `distribution_panels` | array | 1-2 个饼图面板 `{title, items: [[label, value], ...]}` |
| `narrative` | object | 文案：`consultation`(段落数组)、`distribution`、`issue_intro`、`issue_action`、`good_intro` |
| `detail_rows` | array | 表1 行 `{label, value, ratio, note}` |
| `issue_cases` | array | 待优化案例 `{no, scene, image, finding, action}`，image 可空 |
| `good_cases` | array | 优秀案例，结构同上 |
| `next_actions` | array | 后续优化动作条目（每条一句话） |

可选字段：`logo` 由 CLI `--logo` 控制（默认用 skill 自带 assets/logo.png）。

## 口径约定（与 SKILL.md 一致）

- 待优化数量按**会话**计数，不按问题标签重复计数；`totals.sessions` 是巡检总数。
- 准确率 = (巡检会话总数 - 待优化数) / 巡检会话总数，由调用方算好写入 narrative。
- 案例截图文件路径指向本机可读的 PNG/JPG；缺失时表格里写 `本期无截图`，
  不要虚构图片。
- 客户版正文不出现：统计口径、筛选标准、看板、看板字段、数据来源。
