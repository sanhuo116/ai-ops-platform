#!/usr/bin/env python3
"""Restore one completed inspection hidden by a notify-stage failure.

Dry-run by default. --apply backs up SQLite and writes an audit before updating.
Never reruns inspection, reads cloud calls, or sends a notification.
"""
import argparse
from collections import Counter
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sqlite3
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]


def validate_summary(reports, summary):
    total = len(reports)
    failed = sum(r['verdict'] == '不合格' for r in reports)
    rules = Counter(f['rule_id'] for r in reports for f in r['redline_hits'] + r['deductions'])
    expected = {'total': total, 'pass': total - failed, 'fail': failed,
                'redline_calls': len({r['call_id'] for r in reports if r['redline_hits']}),
                'by_rule': dict(rules)}
    if any(summary.get(k) != v for k, v in expected.items()):
        raise ValueError('质检明细与汇总不一致，拒绝恢复')
    if abs(summary['avg_score'] - round(sum(r['score'] for r in reports) / total, 1)) > 0.01:
        raise ValueError('均分与明细不一致，拒绝恢复')
    if abs(summary['fail_rate'] - round(failed / total, 4)) > 0.00001:
        raise ValueError('不合格率与明细不一致，拒绝恢复')


def recover(task_id, apply=False):
    if not re.fullmatch(r'[\w-]+', task_id):
        raise ValueError('任务 ID 格式无效')
    db = sqlite3.connect(f'file:{ROOT / "data/platform.db"}?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    try:
        row = db.execute('SELECT * FROM zj_tasks WHERE id=?', (task_id,)).fetchone()
        if row is None or row['status'] != 'failed' or row['stage'] != 'notify':
            raise ValueError('仅允许恢复通知阶段失败的任务')
        task = dict(row)
        directory = ROOT / 'data/zj-tasks' / task_id
        inspect = json.loads((directory / 'inspect.json').read_text())
        calls = [json.loads(s) for s in (directory / 'calls.jsonl').read_text().splitlines() if s.strip()]
        reports = inspect['reports']
        ids = [str(r['call_id']) for r in reports]
        if not reports or len(ids) != len(set(ids)) or sorted(ids) != sorted(str(c['id']) for c in calls) or len(calls) != task['call_count']:
            raise ValueError('通话覆盖不完整或存在重复 ID，拒绝恢复')
        validate_summary(reports, inspect['summary'])
        days, day_reports = {}, []
        from docx import Document
        for day, value in inspect['days'].items():
            if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', day):
                raise ValueError('报告日期无效')
            daily = value['reports']
            if not daily or any(r['meta'].get('day') != day for r in daily):
                raise ValueError('按天明细分组不一致')
            validate_summary(daily, value['summary'])
            day_reports.extend(daily)
            file = directory / f'AI质检报告_{day}_{task_id}.docx'
            with ZipFile(file) as archive:
                if archive.testzip() is not None:
                    raise ValueError('Word 报告压缩包损坏')
            document = Document(file)
            table = document.tables[0]
            for index, key in [(0, 'total'), (1, 'pass'), (2, 'fail'), (3, 'redline_calls')]:
                if not table.cell(index, 1).text.startswith(f"{value['summary'][key]} 通"):
                    raise ValueError('Word 报告与质检汇总不一致')
            days[day] = {'file': file.name, 'summary': value['summary']}
        if sorted(day_reports, key=lambda r: str(r['call_id'])) != sorted(reports, key=lambda r: str(r['call_id'])):
            raise ValueError('按天报告未完整覆盖质检结果')
        issues = json.loads((directory / 'issues.json').read_text())
        expected_issues = {}
        for report in reports:
            for finding in report['redline_hits'] + report['deductions']:
                expected_issues.setdefault(finding['rule_id'], set()).add(report['call_id'])
        if {i['rule_id']: i['calls'] for i in issues['issues']} != {k: len(v) for k, v in expected_issues.items()}:
            raise ValueError('问题清单与明细不一致')
        at = datetime.now(timezone.utc).isoformat()
        result = {'summary': inspect['summary'], 'days': days, 'issues': issues,
                  'notify': {'ok': False, 'sent': 0, 'fails': [], 'skipped': False,
                             'deliveryUnknown': True, 'reason': 'historical-notify-failure',
                             'error': '历史通知阶段异常，推送状态未确认；' + str(task['error'] or '')[:300]},
                  'recovery': {'at': at, 'fromStage': 'notify', 'previousError': task['error']}}
        audit = {'taskId': task_id, 'apply': apply, 'at': at, 'before': {
            k: task[k] for k in ['status', 'stage', 'progress', 'error', 'result', 'updated_at']}, 'result': result}
        if apply:
            backup_dir = ROOT / 'data/backups' / (datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S') + '-recover-' + task_id)
            backup_dir.mkdir(parents=True)
            with sqlite3.connect(backup_dir / 'platform.db') as backup:
                db.backup(backup)
            (backup_dir / 'recovery.json').write_text(json.dumps(audit, ensure_ascii=False, indent=2))
            with sqlite3.connect(ROOT / 'data/platform.db') as writer:
                change = writer.execute("UPDATE zj_tasks SET status='done',stage='done',progress=100,error='',result=?,stage_detail=?,updated_at=? WHERE id=? AND status='failed' AND stage='notify' AND updated_at=?",
                                        (json.dumps(result, ensure_ascii=False), f"完成：{len(reports)} 通（已核验并恢复结果，历史推送未确认）", at, task_id, task['updated_at']))
                if change.rowcount != 1:
                    raise ValueError('任务状态已变化，停止恢复')
            audit['backup'] = str(backup_dir.relative_to(ROOT))
        return {'taskId': task_id, 'applied': apply, 'total': len(reports), 'days': len(days),
                'summary': result['summary'], 'backup': audit.get('backup')}
    finally:
        db.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--task', required=True)
    parser.add_argument('--apply', action='store_true')
    arguments = parser.parse_args()
    print(json.dumps(recover(arguments.task, arguments.apply), ensure_ascii=False))
