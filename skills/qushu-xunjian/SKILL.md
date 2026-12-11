---
name: qushu-xunjian
description: 巡检口径呼入／外呼通话记录取数技能：按租户+起止日期（兼容月份）从腾讯云 DLC 导出百应外呼明细（通话记录id、话术名称、通话状态、通话时长、通话标签、通话记录、通话开始/结束时间），生成行数可对账的 Excel，为 saas-xunjian-tongyong 等巡检报告技能供数。当用户要"取 X 租户某月的外呼记录""导出通话记录给巡检用""取数巡检"时使用本技能。凭据走本机系统凭据库（macOS 钥匙串 / Windows 凭据管理器），不落入对话与文件。
---

# qushu-xunjian：巡检口径呼入／外呼取数

为巡检报告（saas-xunjian-tongyong 等）从 DLC 按明确方向导出通话明细 Excel。复用
[data-sanhuo] 的凭据与查询客户端（vendored 副本在 `scripts/`，凭据仍由本机
系统凭据库读取，不出现在命令行、日志与输出文件）。

## 什么时候用

- 用户要"取几个租户指定日期范围或某月的外呼记录（通话记录id/状态/时长/话术/标签/记录/起止时间）"。
- 巡检报告前的供数步骤；产出文件可直接喂给 saas-xunjian-tongyong 的 `--calls`。

## 首次执行顺序（勿跳步）

1. **凭据门槛**：`python3 scripts/keychain_credentials.py check`。
   - 输出"凭证已录入且可读取"→ 继续。
   - 输出"凭证未录入"→ 停止，请用户按 data-sanhuo 的录入命令在**本机终端**录入
     （服务名 `com.byai.tencent-business-data-query`），值不要进聊天。
   - 输出"已录入但当前会话无法读取"→ 这是沙箱读取受限，不是未录入；按 data-sanhuo
     流程就同一条只读检查申请提权重跑，**不要让用户重录**。
2. **取数**：`python3 scripts/fetch_outbound.py --direction outbound --tenants 97714,94746 --start-date 2026-11-29 --end-date 2026-12-02 --out-dir ./output`。含首尾两天，支持任意跨度及跨年；旧整月调用仍可用`--period 202610`，不能与起止日期混传。
3. **对账**：脚本逐日"预期/实取"必须相等，不等即中止（宁可失败，不出残缺文件）。

## 口径与字段

- 表：`byai_bigdata.dwd_call_call_instance_sh_di`（外呼，一通一行）。
- 字段映射（PRESET_FIELDS）：

| 导出列 | DLC 列 | 说明 |
|---|---|---|
| 通话记录id | `call_instance_id` | 去重键 |
| 话术名称 | `robot_name` | |
| 通话状态 | `finish_status` | 码表见脚本 STATUS_LABELS（0已接听…12天盾拦截/22线路盲区） |
| 通话时长(秒) | `duration` | |
| 通话标签 | `call_tags` | **不是** `track_result`！同为「标签」两个列，`track_result` 是意向等级（`R级(已注销)`），`call_tags` 才是巡检用的语义标签（`不了解诈骗手段`）。已 SQL 实测同一条通话比对确认 |
| 通话记录 | `content` | 每轮 `"NNNN:AI:…"` / `"NNNN:ME:…"` 的 JSON 数组字符串；未接通可为 NULL |
| 通话开始/结束时间 | `start_time` / `end_time` | `yyyy-MM-dd HH:mm:ss` 字符串 |

- 分区列 `dt`，`yyyyMMdd`；查询必须带 `dt` 范围过滤走分区裁剪。
- **must**：指定范围用`dt >= 起始yyyyMMdd AND dt <= 结束yyyyMMdd`，不向整月扩展。整月调用用 `dt >= 'YYYYMM01' AND dt <= 'YYYYMMLL'`（LL=当月天数），
  不要用带连字符的日期。

## 执行机制（为什么这样分片）

- DLC 单任务返回上限 5000 行（config `default_max_rows` 为 1000，脚本按 4500 提交）。
  外呼单日可达 8~16 万行，**必须按 dt 逐日分片**。
- 单日按预期行数选择足够的取模桶，桶返回超额/截断时继续细分；极端偏斜无法完整取回时明确失败。
- 行数对账：先 `GROUP BY company_id, dt` 拿每日期望行数，再逐日核对，防止静默截断。
- 按 `call_instance_id` 去重（保留首条），重复数写进日志。

## 产出

`<out-dir>/租户<id>_<yyyyMMdd-yyyyMMdd>_外呼记录.xlsx`（旧月份调用保留yyyymm文件名）及`manifest.json`，sheet「通话记录」，首行表头与
上述字段一致。执行摘要（计划日期数、预期/实取、去重统计）直接打印到 stdout，
作为交付时引用的对账记录。Excel在逐日行数通过后原子写入；清单含范围、租户、逐日期望量、去重数、文件SHA256。截断或行数不符时不发布完整性清单，零数据明确记录且不生成虚假报告。

## 边界与注意

- 只读查询；必须显式传入 `--direction inbound|outbound`，方向未明确时先确认，不因零数据自动切换。`--bot-id` 可限定Bot；留空取整个租户。呼入使用 `dwd_call_inbound_instance_sh_di` 统计实例，再关联 `dwd_call_byrobotprod_inbound_instance_log_di`，日志按ID排序后合并为一通；仅所选实例ID可扩展到次日或实际结束日期分区，保留跨零点对话。呼入只有核实的状态0映射为已接听，其他状态保留原码，不套外呼码表；无外呼语义标签时留空。
- `RecordCount`/`StorageSize` 元数据不可靠，判断有无数据用 `SELECT count(*)`（本脚本
  用 GROUP BY 分布，天然满足）。
- 周期边界：用户说"10 月"即 `20261001`–`20261031`；如果用户明确说"写到某日"（如
  呈贡案例"周期写到 11/11"），按用户口径截断 `end_dt`，不自行延伸。
- 大租户整月可能 30 万+ 行，Excel 单文件没问题；不要聚合后再导，巡检需要明细。

清单 schema=2，记录 direction、bot_id、实际表集合、逐日对账与文件SHA256。禁止复用其他方向、Bot或旧版无方向清单。日志轮次另做COUNT核对。
