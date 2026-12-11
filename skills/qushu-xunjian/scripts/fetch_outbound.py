"""巡检呼入/外呼取数：按租户及起止日期逐日分片、核对行数，支持跨月/跨年。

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
from datetime import date, timedelta
from pathlib import Path

SKILL_SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SKILL_SCRIPTS))
from openpyxl import Workbook  # noqa: E402
import tencent_query as tq  # noqa: E402

CONFIG_PATH = SKILL_SCRIPTS.parent / 'references' / 'config.json'
TABLE = 'byai_bigdata.dwd_call_call_instance_sh_di'
INBOUND_TABLE = 'byai_bigdata.dwd_call_inbound_instance_sh_di'
INBOUND_LOG = 'byai_bigdata.dwd_call_byrobotprod_inbound_instance_log_di'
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
INBOUND_STATUS_LABELS = {0: '已接听'}  # 其余呼入状态保留原码，不套用外呼码表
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


def fetch_slice(client, config, tenant: int, day: str, expected: int = 0, direction="outbound", bot=None) -> list[dict]:
    """大日期分片按预期行数自动增加桶数，偏斜或截断的桶继续细分。"""
    table = INBOUND_TABLE if direction == 'inbound' else TABLE
    id_field = 'inbound_instance_id' if direction == 'inbound' else 'call_instance_id'
    fields = 'inbound_instance_id, robot_name, finish_status, duration, start_time, end_time' if direction == 'inbound' else COLUMNS
    base_where = f"company_id = {tenant} AND dt = '{day}'" + (f' AND robot_def_id = {bot}' if bot else '')

    def partition(modulus=1, remainder=0, depth=0):
        bucket = '' if modulus == 1 else f' AND pmod({id_field}, {modulus}) = {remainder}'
        sql = f'SELECT {fields} FROM {table} WHERE {base_where}{bucket} ORDER BY {id_field}'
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


def attach_inbound_logs(client, config, tenant, day, calls):
    """先按实例对账，再按日志ID取回全量轮次，不把一轮当成一通。"""
    for offset in range(0, len(calls), 100):
        group = calls[offset:offset + 100]
        by_id = {str(row['inbound_instance_id']): row for row in group}
        ids = ','.join(str(int(rid)) for rid in by_id)
        log_end = max([parse_date(day)+timedelta(days=1)] + [parse_date(str(row['end_time'])[:10]) for row in group if row.get('end_time')])
        where = f"company_id = {tenant} AND dt >= '{day}' AND dt <= '{log_end.strftime('%Y%m%d')}' AND inbound_instance_id IN ({ids})"
        count_rows = run_sql(client, config, f'SELECT count(*) AS cnt FROM {INBOUND_LOG} WHERE {where}')
        if count_rows.get('truncated') or len(count_rows['rows']) != 1:
            raise RuntimeError('呼入日志计数无效')
        expected = int(count_rows['rows'][0]['cnt'])
        found, seen = [], set()
        def partition(modulus=1, remainder=0, depth=0):
            bucket = '' if modulus == 1 else f' AND pmod(inbound_instance_log_id, {modulus}) = {remainder}'
            result = run_sql(client, config, f'SELECT inbound_instance_log_id, inbound_instance_id, speaker_type, content FROM {INBOUND_LOG} WHERE {where}{bucket} ORDER BY inbound_instance_id, inbound_instance_log_id')
            if result.get('truncated') or len(result['rows']) >= MAX_ROWS_PER_SLICE:
                if depth >= 12: raise RuntimeError('呼入日志分片仍超限，停止以免丢失轮次')
                return [row for i in range(SUB_BUCKETS) for row in partition(modulus * SUB_BUCKETS, remainder + i * modulus, depth + 1)]
            return result['rows']
        print(f'   呼入日志 {day} {len(group)}通 预期{expected}轮', flush=True)
        found = partition()
        if len(found) != expected: raise RuntimeError(f'呼入日志行数不符：预期{expected} 实取{len(found)}')
        for row in sorted(found, key=lambda r: int(r['inbound_instance_log_id'])):
            log_id = str(row['inbound_instance_log_id']); rid = str(row['inbound_instance_id'])
            if log_id in seen or rid not in by_id: raise RuntimeError('呼入日志重复或关联了范围外通话')
            seen.add(log_id)
            text = str(row.get('content') or '').strip()
            if text and text != '条件判断-条件判断节点':
                role = 'AI' if row.get('speaker_type') == 'AI' else '用户'
                by_id[rid].setdefault('_turns', []).append(f'{role}：{text}')
        for row in group:
            row['call_instance_id'] = str(row['inbound_instance_id'])
            row['content'] = '\n'.join(row.pop('_turns', []))
            # 呼入没有外呼语义标签；不可使用意向/track_result冒充标签。
            row['call_tags'] = None
    return calls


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


def save_workbook(path: Path, rows: list[dict], direction="outbound") -> None:
    wb = Workbook()
    ws = wb.active
    ws.title = '通话记录'
    ws.append([label for _, label in PRESET_FIELDS])
    for row in rows:
        status = row.get('finish_status')
        try:
            status = (STATUS_LABELS if direction == 'outbound' else INBOUND_STATUS_LABELS).get(int(status), '状态码' + str(status))
        except (ValueError, TypeError):
            status = str(status or '')
        if len(str(row.get('content') or '')) > 32767: raise RuntimeError('单通转写超过Excel单元格容量，停止导出以免截断对话')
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
    parser.add_argument('--direction', required=True, choices=['inbound','outbound'], help='呼入或外呼，必须显式提供')
    parser.add_argument('--bot-id', help='可选，限定目标bot；留空则取整个租户')
    parser.add_argument('--period', help='兼容整月输入：yyyyMM')
    parser.add_argument('--start-date', help='开始日期，含当日')
    parser.add_argument('--end-date', help='结束日期，含当日')
    parser.add_argument('--out-dir', default='.')
    args = parser.parse_args(argv)
    try:
        if args.bot_id and (not args.bot_id.isdigit() or int(args.bot_id) <= 0): raise ValueError('--bot-id须为正整数')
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
    direction_label = '呼入' if args.direction == 'inbound' else '外呼'
    table = INBOUND_TABLE if args.direction == 'inbound' else TABLE
    bot_where = f' AND robot_def_id = {int(args.bot_id)}' if args.bot_id else ''
    print(f'通话方向：{direction_label}；数据源：{table}；Bot：{args.bot_id or "整个租户"}', flush=True)
    print(f'取数周期：{start_dt}至{end_dt}（含首尾两天）', flush=True)
    dist_sql = f"""SELECT company_id, dt, count(*) AS cnt
FROM {table}
WHERE company_id IN ({','.join(str(t) for t in tenants)})
  AND dt >= '{start_dt}' AND dt <= '{end_dt}'{bot_where}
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
            rows = fetch_slice(client, config, tenant, day, cnt, args.direction, int(args.bot_id) if args.bot_id else None)
            print(f'   {day} 预期{cnt} 实取{len(rows)}', flush=True)
            if len(rows) != cnt:
                raise RuntimeError(f'行数不符：{tenant} {day} 预期{cnt} 实取{len(rows)}')
            if args.direction == 'inbound': rows = attach_inbound_logs(client, config, tenant, day, rows)
            collected.extend(rows)
        unique, dup = dedupe(collected)
        record = {'tenant': str(tenant), 'expected': expected, 'fetched': len(collected), 'rows': len(unique), 'duplicates': dup, 'days': dict(days), 'file': None}
        if unique:
            label = args.period or f'{start_dt}-{end_dt}'
            target = out_dir / f'租户{tenant}_{label}_{direction_label}记录.xlsx'
            save_workbook(target, unique, args.direction)
            record.update(file=target.name, sha256=hashlib.sha256(target.read_bytes()).hexdigest())
            print(f'[{tenant}] 已保存 {target.name}：取回{len(collected)} 去重后{len(unique)} 重复{dup}', flush=True)
        else:
            print(f'[{tenant}] 该周期无数据', flush=True)
        outputs.append(record)
        total_unique += len(unique)
    temp = manifest.with_suffix('.tmp.json')
    temp.write_text(json.dumps({'schema': 2, 'completed': True, 'table': table, 'direction': args.direction, 'bot_id': args.bot_id or None, 'tables': [table, INBOUND_LOG] if args.direction == 'inbound' else [table], 'start': start_dt, 'end': end_dt, 'outputs': outputs}, ensure_ascii=False), encoding='utf-8')
    os.replace(temp, manifest)
    print(f'完成：{len(tenants)} 个租户，共 {total_unique} 行', flush=True)


if __name__ == '__main__':
    main()
