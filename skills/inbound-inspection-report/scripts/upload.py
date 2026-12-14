"""上传呼入明细转统一证据；共用格式契约，缺失指标保持未知。"""
from pathlib import Path
import argparse
import hashlib
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / '_shared'))
from call_records import parse_turns, pick, read_records, seconds
from extract import write_json


def convert(file, out, start, end, bot, tenant):
    file = Path(file)
    out = Path(out)
    calls = []
    seen = set()
    for row in read_records(file):
        rid = str(pick(row, 'id'))
        if not rid or rid in seen:
            raise ValueError('上传记录缺少唯一通话ID或存在重复ID，请核对通话记录id；逐轮文件须有角色列')
        seen.add(rid)
        parsed = parse_turns(pick(row, 'text'), strict=True, preserve_human=True)
        turns = [{'role': {'ME': '用户', 'CS': '人工客服'}.get(turn['role'], turn['role']),
                  'text': turn['text'], 'log_id': str(turn.get('log_id', i)),
                  'offset_ms': turn.get('offset_ms')} for i, turn in enumerate(parsed)]

        def number(*names):
            for name in names:
                raw = pick(row, name, None)
                if raw is not None and raw != '':
                    try:
                        return seconds(raw)
                    except (TypeError, ValueError) as error:
                        raise ValueError('数值字段无效：' + names[0] + '；例如60、60秒或00:01:00') from error
            return None

        status = pick(row, 'status')
        status = 0 if status == '已接听' else status
        transfer = pick(row, 'transfer')
        transfer = {'未转接': 0, '成功': 1, '失败': 2}.get(transfer, transfer)
        stamp = str(pick(row, 'start'))
        day = stamp[:10]
        if re.fullmatch(r'\d{4}-\d{2}-\d{2}', day) and not start <= day <= end:
            raise ValueError('上传记录含报告范围外日期：' + rid)
        calls.append({'id': rid, 'order_reliable': row.get('_order_reliable', True),
                      'metadata': {'inbound_instance_id': rid, 'company_id': tenant, 'robot_def_id': bot,
                                   'duration': number('duration'), 'ai_duration': number('AI通话时长', 'ai_duration'),
                                   'cs_duration': number('人工通话时长', 'cs_duration'), 'finish_status': status,
                                   'transfer_status': transfer if transfer != '' else None, 'sqf': pick(row, '满意度', pick(row, 'sqf')),
                                   'start_time': stamp, 'end_time': str(pick(row, 'end'))}, 'turns': turns})
    if not calls:
        raise ValueError('上传文件没有通话')
    write_json(out / 'calls.json', calls)
    write_json(out / 'manifest.json', {
        'schema': 1, 'completed': True, 'direction': 'inbound', 'source': 'upload', 'start': start, 'end': end,
        'bot_id': bot, 'tenant_id': tenant, 'instance_count': len(calls), 'log_count': sum(len(c['turns']) for c in calls),
        'calls_sha256': hashlib.sha256((out / 'calls.json').read_bytes()).hexdigest(),
        'source_sha256': hashlib.sha256(file.read_bytes()).hexdigest(),
        'limitations': ['上传文件不证明数仓全量覆盖，未提供的转人工、时长及满意度指标保持未知。']})


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    for arg in ['file', 'out', 'start', 'end', 'bot', 'tenant']:
        parser.add_argument('--' + arg, required=True)
    args = parser.parse_args()
    convert(args.file, args.out, args.start, args.end, args.bot, args.tenant)
