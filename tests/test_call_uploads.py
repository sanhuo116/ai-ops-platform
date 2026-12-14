"""Cross-module call upload regression: same workbook reaches each real parser."""
from pathlib import Path
from datetime import datetime
import csv
import importlib.util
import json
import sys
import tempfile
import unittest
import zipfile
import xml.etree.ElementTree as ET
from openpyxl import Workbook

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'skills/_shared'))
sys.path.insert(0, str(ROOT / 'skills/inbound-inspection-report/scripts'))
sys.path.insert(0, str(ROOT / 'skills/saas-xunjian-tongyong/scripts'))
sys.path.insert(0, str(ROOT / 'server'))
from call_records import calls_from_records, parse_turns, read_records, seconds
from upload import convert
from generate_report import dedupe_records
from sycalls import parse_calls

sys.path.insert(0, str(ROOT / 'tests/fixtures'))
from call_upload_inputs import shared_workbook


class PlatformCallUploads(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='aiops-call-upload-')
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.inline = self.dir / 'inline.xlsx'
        self.shared = self.dir / 'shared.xlsx'
        self.header = ['通话记录ID', 'Bot名称', '通话开始时间', '通话时长(秒)', '通话详情', '转人工状态']
        self.rows = [
            ['c1', '合成助手', datetime(2026, 11, 1, 10), 60, 'AI：您好\n用户：咨询\n人工客服：已接入', '成功'],
            ['c2', '合成助手', datetime(2026, 11, 2, 11), 30, '["0001:AI:您好","0002:ME:谢谢"]', None],
            ['empty', '合成助手', datetime(2026, 11, 2, 12), 0, None, None],
        ]
        book = Workbook()
        book.active.append(self.header)
        for row in self.rows:
            book.active.append(row)
        book.save(self.inline)
        shared_workbook(self.inline, self.shared, bad_dimension=True)

    def test_common_parser_inline_shared_aliases_dates_and_csv_multiline(self):
        expected = None
        for file in (self.inline, self.shared):
            calls = calls_from_records(read_records(file))
            compact = [(c['id'], c['day'], [(t['role'], t['text']) for t in c['turns']]) for c in calls]
            self.assertEqual([c['id'] for c in calls], ['c1', 'c2'])
            self.assertEqual(calls[0]['metadata']['duration'], 60)
            if expected is None:
                expected = compact
            self.assertEqual(compact, expected)
            self.assertEqual(calls[0]['day'], '2026-11-01')
        file = self.dir / 'calls.csv'
        with file.open('w', encoding='utf-8-sig', newline='') as stream:
            writer = csv.writer(stream)
            writer.writerow(self.header)
            writer.writerows(self.rows)
        calls = calls_from_records(read_records(file))
        self.assertEqual([(c['id'], c['day'], [(t['role'], t['text']) for t in c['turns']]) for c in calls], expected)

    def test_private_streaming_and_both_report_readers_share_upload_contract(self):
        for file in (self.inline, self.shared):
            with self.subTest(file=file.name):
                jsonl = self.dir / (file.stem + '.jsonl')
                result = parse_calls(file, jsonl)
                self.assertEqual(result, {'count': 2, 'rows': 3, 'empty': 1})
                private = [json.loads(line) for line in jsonl.read_text().splitlines()]
                common = calls_from_records(read_records(file))
                self.assertEqual([(c['id'],c['turns']) for c in private], [(c['id'],c['turns']) for c in common])
                # Reports keep blank-text instances in denominators; quality/optimization skips them.
                records, duplicates, presence = dedupe_records(file)
                self.assertEqual(len(records), 3)
                self.assertEqual(duplicates, 0)
                self.assertTrue(presence['通话记录'])
                self.assertIn('AI', records[0]['通话记录'])
                self.assertEqual(records[0]['话术名称'], '合成助手')
                out = self.dir / ('inbound-' + file.stem)
                convert(file, out, '2026-11-01', '2026-11-15', '123', '456')
                inbound = json.loads((out / 'calls.json').read_text())
                self.assertEqual(len(inbound), 3)
                self.assertEqual([t['role'] for t in inbound[0]['turns']], ['AI','用户','人工客服'])
                self.assertEqual(inbound[0]['metadata']['duration'], 60)
                self.assertEqual(inbound[0]['metadata']['transfer_status'], 1)
                self.assertIsNone(inbound[1]['metadata']['transfer_status'])
                self.assertEqual(inbound[1]['turns'][1]['text'], '谢谢')

    def test_inbound_per_turn_groups_and_sorts_without_losing_metadata(self):
        file = self.dir / 'turns.csv'
        with file.open('w', encoding='utf-8-sig', newline='') as stream:
            writer = csv.writer(stream)
            writer.writerows([
                ['inbound_instance_id','speaker_type','通话记录','inbound_instance_log_id','start_time','duration'],
                ['c1','AI','答复',20,'2026-11-01 10:00:00',90],
                ['c1','用户','咨询',10,'2026-11-01 10:00:00',90],
            ])
        calls = calls_from_records(read_records(file))
        self.assertEqual(len(calls), 1)
        self.assertEqual([t['text'] for t in calls[0]['turns']], ['咨询','答复'])
        records, _, _ = dedupe_records(file)
        self.assertEqual(len(records), 1)
        self.assertIn('咨询', records[0]['通话记录'])
        self.assertIn('答复', records[0]['通话记录'])
        out = self.dir / 'turns-inbound'
        convert(file, out, '2026-11-01', '2026-11-15', '123', '456')
        call = json.loads((out / 'calls.json').read_text())[0]
        self.assertTrue(call['order_reliable'])
        self.assertEqual(call['metadata']['duration'], 90)
        self.assertEqual([t['role'] for t in call['turns']], ['用户','AI'])

    def test_jsonl_roles_day_and_failure_are_consistent(self):
        file = self.dir / 'calls.jsonl'
        file.write_text(json.dumps({'id':'c1','day':'2026-11-01','turns':[{'role':'机器人','text':'您好'},{'role':'用户','text':'咨询'}]}))
        calls = calls_from_records(read_records(file))
        self.assertEqual(calls[0]['day'], '2026-11-01')
        self.assertEqual([t['role'] for t in calls[0]['turns']], ['AI','ME'])
        file.write_text('not-json')
        with self.assertRaisesRegex(ValueError, '第 1 行无效'):
            read_records(file)
        wrong = self.dir / 'wrong.csv'
        wrong.write_text('id,通话时长\n1,60')
        with self.assertRaisesRegex(ValueError, '未识别到通话文本列'):
            read_records(wrong)

    def test_strict_roles_multiline_and_duration_formats(self):
        self.assertEqual(parse_turns('AI：第一行\n继续说明\n用户：谢谢',strict=True)[0]['text'], '第一行\n继续说明')
        self.assertEqual([t['role'] for t in parse_turns('AI：您好。用户：谢谢。人工客服：再见。',strict=True,preserve_human=True)], ['AI','ME','CS'])
        with self.assertRaisesRegex(ValueError, '需标明'):
            parse_turns('没有角色的原文',strict=True)
        with self.assertRaisesRegex(ValueError, 'JSON 对话数组损坏'):
            parse_turns('[broken')
        self.assertEqual([seconds(x) for x in ['90','90秒','1分30秒','00:01:30']], [90]*4)
        self.assertIsNone(seconds(None))
        for value in ['\\N','N/A','NaN','--']:
            self.assertIsNone(seconds(value))

if __name__ == '__main__':
    unittest.main()
