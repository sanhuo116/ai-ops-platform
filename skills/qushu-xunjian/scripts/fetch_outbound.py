"""巡检外呼取数：按租户及起止日期逐日分片、核对行数，支持跨月/跨年。

日期含首尾两天，使用 dt（yyyyMMdd）裁剪分区。旧 --period yyyyMM 仍支持。
凭据仅从本机凭据库读取，明细文件在逐日核对通过后原子写入。
"""
from __future__ import annotations

import argparse
import calendar
import hashlib
import json
import os
import sys
from datetime import date
from pathlib import Path

SKILL_SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SKILL_SCRIPTS))
from openpyxl import Workbook  # noqa: E402
import tencent_query as tq  # noqa: E402

CONFIG_PATH = SKILL_SCRIPTS.parent / 'references' / 'config.json'
TABLE = 'byai_bigdata.dwd_call_call_instance_sh_di'
MAX_ROWS_PER_SLICE = 4500
SUB_BUCKETS = 4
PRESET_FIELDS = [
    ('call_instance_id', '通话记录id'), ('robot_name', '话术名称'),
    ('finish_status', '通话状态'), ('duration', '通话时长(秒)'),
    ('call_tags', '通话标签'), ('content', '通话记录'),
    ('start_time', '通话开始时间'), ('end_time', '通话结束时间'),
]
STATUS_LABELS = {0:'已接听', 1:'拒接', 2:'无法接通', 3:'主叫号码不可用', 4:'空号',
                 5:'关机', 6:'占线', 7:'停机', 8:'未接', 9:'主叫欠费', 10:'呼损',
                 11:'黑名单', 12:'天盾拦截', 22:'线路盲区'}
COLUMNS = ', '.join(name for name, _ in PRESET_FIELDS)


def build_client():
    config = tq._load_json_file(str(CONFIG_PATH))
    ns = argparse.Namespace(credentials_keychain=True)
    secret_id, secret_key = tq.load_credentials(ns)
    uin = tq.load_uin(ns)
    grants = tq.fetch_authorized_table_grants(config, secret_id, secret_key, uin)
    return tq.TencentQueryClient(config, secret_id, secret_key,
        authorized_tables=tq.query_table_scope(config, grants), column_authorizations=grants), config


def run_sql(client, config, sql: str, max_rows: int = MAX_ROWS_PER_SLICE):
    body = tq._request_body(config, 'submit', sql, None, max_rows, None)
    result = tq.submit_and_wait(client, config, body, wait=True, max_wait_seconds=600)
    if result.get('status') != 'SUCCEEDED':
        raise RuntimeError(f"查询未成功：{result.get('status')} {result.get('warning', '')}")
    if not isinstance(result.get('rows'), list):
        raise RuntimeError('查询未返回有效行数据')
    return result


def parse_date(value: str) -> date:
    if len(value) == 8 and value.isdigit():
        value = f'{value[:4]}-{value[4:6]}-{value[6:]}'
    if len(value) != 10 or value[4] != '-' or value[7] != '-':
        raise ValueError('日期须为YYYY-MM-DD或yyyyMMdd')
    return date.fromisoformat(value)


def period_range(period: str) -> tuple[str, str]:
    if len(period) != 6 or not period.isdigit():
        raise ValueError('--period 需要是yyyyMM格式')
    year, month = int(period[:4]), int(period[4:])
    first = date(year, month, 1)
    return first.strftime('%Y%m%d'), date(year, month, calendar.monthrange(year, month)[1]).strftime('%Y%m%d')


def resolve_range(period=None, start_date=None, end_date=None) -> tuple[str, str]:
    if period and (start_date or end_date):
        raise ValueError('--period不能和起止日期同时使用')
    if period:
        return period_range(period)
    if not start_date or not end_date:
        raise ValueError('请同时提供--start-date和--end-date，或提供--period')
    start, end = parse_date(start_date), parse_date(end_date)
    if start > end:
        raise ValueError('开始日期不能晚于结束日期')
    return start.strftime('%Y%m%d'), end.strftime('%Y%m%d')


def fetch_slice(client, config, tenant: int, day: str, expected: int = 0) -> list[dict]:
    """大日期分片按预期行数自动增加桶数，偏斜或截断的桶继续细分。"""
    base_where = f"company_id = {tenant} AND dt = '{day}'"

    def partition(modulus=1, remainder=0, depth=0):
        bucket = '' if modulus == 1 else f' AND pmod(call_instance_id, {modulus}) = {remainder}'
        sql = f'SELECT {COLUMNS} FROM {TABLE} WHERE {base_where}{bucket} ORDER BY call_instance_id'
        result = run_sql(client, config, sql)
        rows = result['rows']
        if not result.get('truncated') and len(rows) < MAX_ROWS_PER_SLICE:
            return rows
        if depth >= 12:
            raise RuntimeError(f'分片仍超限：租户{tenant} {day} bucket {remainder}/{modulus}')
        merged = []
        for i in range(SUB_BUCKETS):
            merged.extend(partition(modulus * SUB_BUCKETS, remainder + i * modulus, depth + 1))
        return merged

    buckets = 1
    while expected >= buckets * MAX_ROWS_PER_SLICE:
        buckets *= SUB_BUCKETS
    rows = []
    for bucket in range(buckets):
        rows.extend(partition(buckets, bucket))
    return rows


def dedupe(rows: list[dict]) -> tuple[list[dict], int]:
    seen, unique, dup = set(), [], 0
    for row in rows:
        rid = row.get('call_instance_id')
        if rid is None or str(rid) == '':
            raise RuntimeError('通话记录缺少call_instance_id，无法对账去重')
        rid = str(rid)
        if rid in seen:
            dup += 1
        else:
            seen.add(rid)
            unique.append(row)
    return unique, dup


def save_workbook(path: Path, rows: list[dict]) -> None:
    wb = Workbook()
    ws = wb.active
    ws.title = '通话记录'
    ws.append([label for _, label in PRESET_FIELDS])
    for row in rows:
        status = row.get('finish_status')
        try:
            status = STATUS_LABELS.get(int(status), str(status if status is not None else ''))
        except (ValueError, TypeError):
            status = str(status or '')
        ws.append([status if name == 'finish_status' else row.get(name) for name, _ in PRESET_FIELDS])
    temp = path.with_suffix('.tmp.xlsx')
    try:
        wb.save(temp)
        os.replace(temp, path)
    finally:
        wb.close()
        temp.unlink(missing_ok=True)


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tenants', required=True, help='逗号分隔的租户号')
    parser.add_argument('--period', help='兼容整月输入：yyyyMM')
    parser.add_argument('--start-date', help='开始日期，含当日')
    parser.add_argument('--end-date', help='结束日期，含当日')
    parser.add_argument('--out-dir', default='.')
    args = parser.parse_args(argv)
    try:
        start_dt, end_dt = resolve_range(args.period, args.start_date, args.end_date)
        tokens = [t.strip() for t in args.tenants.split(',') if t.strip()]
        if not tokens or any(not t.isdigit() or int(t) <= 0 for t in tokens):
            raise ValueError('--tenants需要至少一个正整数租户号')
        tenants = list(dict.fromkeys(int(t) for t in tokens))
    except (ValueError, OverflowError) as exc:
        parser.error(str(exc))
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest = out_dir / 'manifest.json'
    manifest.unlink(missing_ok=True)
    client, config = build_client()
    print(f'取数周期：{start_dt}至{end_dt}（含首尾两天）', flush=True)
    dist_sql = f"""SELECT company_id, dt, count(*) AS cnt
FROM {TABLE}
WHERE company_id IN ({','.join(str(t) for t in tenants)})
  AND dt >= '{start_dt}' AND dt <= '{end_dt}'
GROUP BY company_id, dt
ORDER BY company_id, dt"""
    dist = run_sql(client, config, dist_sql, max_rows=4500)
    if dist.get('truncated'):
        raise RuntimeError('日期分布查询被截断，停止取数以免遗漏日期')
    plan = {t: {} for t in tenants}
    for row in dist['rows']:
        tenant, day, cnt = int(row['company_id']), str(row['dt']), int(row['cnt'])
        if tenant not in plan or len(day) != 8 or not day.isdigit() or not start_dt <= day <= end_dt or cnt < 0 or day in plan[tenant]:
            raise RuntimeError('日期分布包含范围外、重复或无效记录，停止取数')
        parse_date(day)
        plan[tenant][day] = cnt
    total_unique, outputs = 0, []
    for tenant in tenants:
        days = sorted(plan[tenant].items())
        expected = sum(cnt for _, cnt in days)
        print(f'[{tenant}] 计划 {len(days)} 个日期，预期 {expected} 行', flush=True)
        collected = []
        for day, cnt in days:
            rows = fetch_slice(client, config, tenant, day, cnt)
            print(f'   {day} 预期{cnt} 实取{len(rows)}', flush=True)
            if len(rows) != cnt:
                raise RuntimeError(f'行数不符：{tenant} {day} 预期{cnt} 实取{len(rows)}')
            collected.extend(rows)
        unique, dup = dedupe(collected)
        record = {'tenant': str(tenant), 'expected': expected, 'fetched': len(collected), 'rows': len(unique), 'duplicates': dup, 'days': dict(days), 'file': None}
        if unique:
            label = args.period or f'{start_dt}-{end_dt}'
            target = out_dir / f'租户{tenant}_{label}_外呼记录.xlsx'
            save_workbook(target, unique)
            record.update(file=target.name, sha256=hashlib.sha256(target.read_bytes()).hexdigest())
            print(f'[{tenant}] 已保存 {target.name}：取回{len(collected)} 去重后{len(unique)} 重复{dup}', flush=True)
        else:
            print(f'[{tenant}] 该周期无数据', flush=True)
        outputs.append(record)
        total_unique += len(unique)
    temp = manifest.with_suffix('.tmp.json')
    temp.write_text(json.dumps({'schema': 1, 'completed': True, 'table': TABLE, 'start': start_dt, 'end': end_dt, 'outputs': outputs}, ensure_ascii=False), encoding='utf-8')
    os.replace(temp, manifest)
    print(f'完成：{len(tenants)} 个租户，共 {total_unique} 行', flush=True)


if __name__ == '__main__':
    main()
