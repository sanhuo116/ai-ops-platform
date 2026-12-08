"""qushu-xunjian：按租户+月份导出外呼通话记录（巡检口径）。

复用 data-sanhuo 的凭据读取与 DLC 查询客户端（vendored 副本，凭据仍走本机
系统凭据库 macOS 钥匙串 / Windows 凭据管理器，不落入命令行与文件）。

按「租户 + 日期」分片查询外呼表 dwd_call_call_instance_sh_di，单片返回行数
控制在 DLC 执行器 5000 行上限以内；单片超额时按 call_instance_id 取模自动细分。

用法：
    python3 scripts/fetch_outbound.py --tenants 97714,94746,90829,92366 \
        --period 202610 [--out-dir ./output]

产出：每个租户一个 Excel，列与本次 202610 执行完全一致——
通话记录id、话术名称、通话状态、通话时长(秒)、通话标签、通话记录、
通话开始时间、通话结束时间。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

SKILL_SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SKILL_SCRIPTS))

from openpyxl import Workbook  # noqa: E402

import tencent_query as tq  # noqa: E402

CONFIG_PATH = SKILL_SCRIPTS.parent / "references" / "config.json"

TABLE = "byai_bigdata.dwd_call_call_instance_sh_di"
# 单片行数上限：DLC 执行器单任务 5000 行，留出余量
MAX_ROWS_PER_SLICE = 4500
# 日期分片仍然超额时，按通话记录 id 取模细分的桶数
SUB_BUCKETS = 4

# 巡检口径字段：DLC 列名 → 导出列名（顺序即 Excel 列顺序，与 202610 执行一致）
PRESET_FIELDS = [
    ("call_instance_id", "通话记录id"),
    ("robot_name", "话术名称"),
    ("finish_status", "通话状态"),
    ("duration", "通话时长(秒)"),
    ("call_tags", "通话标签"),
    ("content", "通话记录"),
    ("start_time", "通话开始时间"),
    ("end_time", "通话结束时间"),
]

# DLC finish_status → 中文通话状态
STATUS_LABELS = {
    0: "已接听",
    1: "拒接",
    2: "无法接通",
    3: "主叫号码不可用",
    4: "空号",
    5: "关机",
    6: "占线",
    7: "停机",
    8: "未接",
    9: "主叫欠费",
    10: "呼损",
    11: "黑名单",
    12: "天盾拦截",
    22: "线路盲区",
}

COLUMNS = ", ".join(name for name, _ in PRESET_FIELDS)


def build_client():
    """按 data-sanhuo 门槛流程构建客户端：钥匙串凭据 + 实时授权表/列白名单。"""
    config = tq._load_json_file(str(CONFIG_PATH))
    ns = argparse.Namespace(credentials_keychain=True)
    secret_id, secret_key = tq.load_credentials(ns)
    uin = tq.load_uin(ns)
    grants = tq.fetch_authorized_table_grants(config, secret_id, secret_key, uin)
    authorized_tables = tq._normalize_table_names([e["name"] for e in grants.values()])
    return tq.TencentQueryClient(
        config,
        secret_id,
        secret_key,
        authorized_tables=authorized_tables,
        column_authorizations=grants,
    ), config


def run_sql(client, config, sql: str, max_rows: int = MAX_ROWS_PER_SLICE):
    body = tq._request_body(config, "submit", sql, None, max_rows, None)
    result = tq.submit_and_wait(client, config, body, wait=True, max_wait_seconds=600)
    if result.get("status") != "SUCCEEDED":
        raise RuntimeError(f"查询未成功：{result.get('status')} {result.get('warning', '')}")
    return result


def period_range(period: str) -> tuple[str, str]:
    """'202610' → ('20261001', '20261031')。"""
    if len(period) != 6 or not period.isdigit():
        raise SystemExit(f"--period 需要是 yyyyMM 格式，收到：{period}")
    year, month = int(period[:4]), int(period[4:])
    import calendar
    last = calendar.monthrange(year, month)[1]
    return f"{period}01", f"{period}{last:02d}"


def fetch_slice(client, config, tenant: int, day: str) -> list[dict]:
    """单日分片；超额时按 call_instance_id 取模细分为 SUB_BUCKETS 个桶。"""
    base_where = f"company_id = {tenant} AND dt = '{day}'"
    sql = (f"SELECT {COLUMNS} FROM {TABLE} WHERE {base_where} "
           f"ORDER BY call_instance_id")
    result = run_sql(client, config, sql)
    rows = result["rows"]
    if result.get("truncated") or len(rows) >= MAX_ROWS_PER_SLICE:
        merged: list[dict] = []
        for bucket in range(SUB_BUCKETS):
            sub_sql = (f"SELECT {COLUMNS} FROM {TABLE} WHERE {base_where} "
                       f"AND pmod(call_instance_id, {SUB_BUCKETS}) = {bucket} "
                       f"ORDER BY call_instance_id")
            sub = run_sql(client, config, sub_sql)
            if sub.get("truncated"):
                raise RuntimeError(f"分片仍被截断：租户{tenant} {day} bucket{bucket}")
            merged.extend(sub["rows"])
        return merged
    return rows


def dedupe(rows: list[dict]) -> tuple[list[dict], int]:
    """按通话记录id去重（保留首条），返回 (去重后, 重复数)。"""
    seen: set[str] = set()
    unique: list[dict] = []
    dup = 0
    for row in rows:
        rid = str(row.get("call_instance_id"))
        if rid in seen:
            dup += 1
            continue
        seen.add(rid)
        unique.append(row)
    return unique, dup


def save_workbook(path: Path, rows: list[dict]) -> None:
    wb = Workbook()
    ws = wb.active
    ws.title = "通话记录"
    ws.append([label for _, label in PRESET_FIELDS])
    for row in rows:
        status_code = row.get("finish_status")
        try:
            status_text = STATUS_LABELS.get(int(status_code), str(status_code or ""))
        except (TypeError, ValueError):
            status_text = str(status_code or "")
        values = []
        for name, label in PRESET_FIELDS:
            if name == "finish_status":
                values.append(status_text)
            else:
                values.append(row.get(name))
        ws.append(values)
    wb.save(path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tenants", required=True,
                        help="逗号分隔的租户号，如 97714,94746,90829,92366")
    parser.add_argument("--period", required=True, help="月份，yyyyMM，如 202610")
    parser.add_argument("--out-dir", default=".",
                        help="输出目录（默认当前目录）")
    args = parser.parse_args()

    tenants = [int(t.strip()) for t in args.tenants.split(",") if t.strip()]
    if not tenants:
        raise SystemExit("--tenants 至少一个租户号")
    start_dt, end_dt = period_range(args.period)

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    client, config = build_client()

    # 第一步：日期分布，确定每个租户的取数计划与预期行数
    dist_sql = f"""SELECT company_id, dt, count(*) AS cnt
FROM {TABLE}
WHERE company_id IN ({','.join(str(t) for t in tenants)})
  AND dt >= '{start_dt}' AND dt <= '{end_dt}'
GROUP BY company_id, dt
ORDER BY company_id, dt"""
    dist = run_sql(client, config, dist_sql, max_rows=1000)
    plan: dict[int, list[tuple[str, int]]] = {t: [] for t in tenants}
    for row in dist["rows"]:
        plan[int(row["company_id"])].append((str(row["dt"]), int(row["cnt"])))

    total_unique = 0
    for tenant in tenants:
        days = plan[tenant]
        expected = sum(cnt for _, cnt in days)
        print(f"[{tenant}] 计划 {len(days)} 个日期，预期 {expected} 行", flush=True)
        if not days:
            print(f"[{tenant}] 该周期无数据，跳过", flush=True)
            continue

        collected: list[dict] = []
        for day, cnt in days:
            rows = fetch_slice(client, config, tenant, day)
            print(f"   {day} 预期{cnt} 实取{len(rows)}", flush=True)
            if len(rows) != cnt:
                raise RuntimeError(f"行数不符：{tenant} {day} 预期{cnt} 实取{len(rows)}")
            collected.extend(rows)

        unique, dup = dedupe(collected)
        target = out_dir / f"租户{tenant}_{args.period}_外呼记录.xlsx"
        save_workbook(target, unique)
        total_unique += len(unique)
        print(f"[{tenant}] 已保存 {target.name}：取回{len(collected)} "
              f"去重后{len(unique)} 重复{dup}", flush=True)

    print(f"完成：{len(tenants)} 个租户，共 {total_unique} 行", flush=True)


if __name__ == "__main__":
    main()
