# qushu-xunjian 执行记录 · 202610 · 4 租户

> 本文件是技能首次真实执行的留痕样本，供后续执行者对照节奏与对账口径。
> 执行日期：2026-12-01（数据周期 2026-10-01 ~ 2026-10-31）

## 命令

```bash
python3 ~/.codex/skills/qushu-xunjian/scripts/fetch_outbound.py \
  --tenants 97714,94746,90829,92366 \
  --period 202610 \
  --out-dir /Users/zhuyanzhu/Documents/deepseek-harness/default-workspace/xunjian_10yue/qushu_202610
```

前置：`python3 scripts/keychain_credentials.py check` → "macOS 钥匙串凭证已录入且可读取"。

## 请求口径

- 表：`byai_bigdata.dwd_call_call_instance_sh_di`（外呼，一通一行，84 列取 8 列）
- 分区：`dt`（yyyyMMdd），月范围 `20261001`–`20261031`
- 字段：`call_instance_id, robot_name, finish_status, duration, call_tags, content, start_time, end_time`
- 分片：按 `company_id + dt` 逐日；单日 >4500 行时按 `pmod(call_instance_id, 4)` 分 4 桶
- 去重：`call_instance_id` 保留首条

## 与 11 月上旬基线取数的差异（本次复核确认）

| 项 | 11月上旬基线（fetch_calls_v1.py） | 本次（fetch_outbound.py） |
|---|---|---|
| 表头顺序 | 租户 90829/92366 与 94746/97714 **不一致**（话术名称/状态列顺序相反） | 统一为 skill 口径：id → 话术 → 状态 → 时长 → 标签 → 记录 → 起止 |
| 时长表头 | 部分文件为"通话时长" | 统一"通话时长(秒)" |
| 标签列来源 | 90829/92366 误用 `track_result`；97714/94746 用 `call_tags` | 统一 `call_tags`（SQL 实测确认） |
| 对账 | 逐日核对 | 同左，且超额自动细分 |
| 凭据 | data-sanhuo 钥匙串 | 同左（vendored 副本） |

## 结果（2026-12-01 实测回填）

| 租户 | 计划日期 | 预期=实取 | 去重后 | 重复 | 与 11月上旬基线对比 |
|---|---|---|---|---|---|
| 97714 | 31 | 16887 | 16887 | 0 | id 集合一致，6 字段逐行零差异 |
| 94746 | 31 | 10219 | 10219 | 0 | id 集合一致，6 字段逐行零差异 |
| 90829 | 31 | 5910 | 5910 | 0 | id/话术/状态/时长/起止零差异；**标签列口径不同**（见下） |
| 92366 | 5 | 15242 | 15242 | 0 | 同上（该租户仅 20261019–22 与 27 有数据） |

合计 48258 行，4 个文件全部通过 openpyxl 表头与行数校验。

## 重要发现：通话标签有两个候选列（已钉死口径）

实测同一通话（90829 / 681402602010）：

| DLC 列 | 值 | 含义 |
|---|---|---|
| `call_tags` | `''`（空） | 语义标签（如「不了解诈骗手段」），巡检报告口径 |
| `track_result` | `'R级(已注销)'` | 意向等级，非巡检所需 |

- 11月6日基线（90829/92366）误用了 `track_result`；11月9日基线（97714/94746）
  与本次统一为 `call_tags`。以 `call_tags` 为准，已写入 PRESET_FIELDS。
- 标签非空率参考：97714 46.4%，90829 23.9%（不同租户语义标签覆盖率差异大，
  报告里需如实说明覆盖率，不要默认全员有标签）。
