"""隔离取数测试：无凭据、无真实DLC查询。"""
import contextlib
import hashlib
import importlib.util
import io
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from openpyxl import load_workbook

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('fetch_outbound', ROOT/'skills/qushu-xunjian/scripts/fetch_outbound.py')
f = importlib.util.module_from_spec(spec)
spec.loader.exec_module(f)


class ReportFetchRangeTests(unittest.TestCase):
    def test_dates_and_legacy_month(self):
        self.assertEqual(f.resolve_range(start_date='2026-12-06', end_date='2026-12-09'), ('20261206','20261209'))
        self.assertEqual(f.resolve_range(start_date='2026-11-29', end_date='2026-12-02'), ('20261129','20261202'))
        self.assertEqual(f.resolve_range(start_date='20261231', end_date='20270101'), ('20261231','20270101'))
        self.assertEqual(f.resolve_range(start_date='2024-02-29', end_date='2024-02-29'), ('20240229','20240229'))
        self.assertEqual(f.period_range('202402'), ('20240201','20240229'))
        for args in [dict(start_date='2026-02-30',end_date='2026-03-01'),dict(start_date='2026-12-09',end_date='2026-12-06'),dict(period='202613'),dict(period='202612',start_date='2026-12-01',end_date='2026-12-02')]:
            with self.assertRaises(ValueError): f.resolve_range(**args)

    def test_invalid_cli_never_reads_credentials(self):
        with patch.object(f,'build_client') as build, contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit): f.main(['--direction','outbound','--tenants','279220','--start-date','2026-02-30','--end-date','2026-03-01'])
            build.assert_not_called()

    def test_cross_month_sql_excel_and_manifest_match_exact_dates(self):
        sqls=[]
        def query(client,config,sql,max_rows=4500):
            sqls.append(sql)
            if 'GROUP BY' in sql:
                self.assertIn("dt >= '20261129' AND dt <= '20261202'",sql)
                return {'rows':[{'company_id':279220,'dt':'20261129','cnt':1},{'company_id':279220,'dt':'20261202','cnt':1}]}
            day=re.search("dt = '(\\d+)'",sql).group(1)
            return {'rows':[{'call_instance_id':day,'content':'["1:AI:您好"]','start_time':day,'finish_status':0}]}
        with tempfile.TemporaryDirectory() as tmp, patch.object(f,'build_client',return_value=(None,{})), patch.object(f,'run_sql',side_effect=query), contextlib.redirect_stdout(io.StringIO()):
            f.main(['--direction','outbound','--tenants','279220','--start-date','2026-11-29','--end-date','2026-12-02','--out-dir',tmp])
            m=json.loads((Path(tmp)/'manifest.json').read_text());r=m['outputs'][0]
            self.assertEqual((m['start'],m['end']),('20261129','20261202'));self.assertEqual(r['rows'],2)
            self.assertEqual(r['sha256'],hashlib.sha256((Path(tmp)/r['file']).read_bytes()).hexdigest())
            wb=load_workbook(Path(tmp)/r['file']);self.assertEqual(wb.active.max_row,3);wb.close()
            self.assertEqual(len(sqls),3)

    def test_count_mismatch_and_truncated_distribution_never_publish(self):
        for dist in [dict(truncated=True,rows=[]),dict(rows=[{'company_id':1,'dt':'20261206','cnt':2}])]:
            with tempfile.TemporaryDirectory() as tmp, patch.object(f,'build_client',return_value=(None,{})), patch.object(f,'run_sql',return_value=dist), patch.object(f,'fetch_slice',return_value=[]), contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaises(RuntimeError): f.main(['--direction','outbound','--tenants','1','--start-date','2026-12-06','--end-date','2026-12-09','--out-dir',tmp])
                self.assertFalse((Path(tmp)/'manifest.json').exists());self.assertFalse(list(Path(tmp).glob('*.xlsx')))

    def test_distribution_outside_dates_never_publish(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(f,'build_client',return_value=(None,{})), patch.object(f,'run_sql',return_value={'rows':[{'company_id':1,'dt':'20261201','cnt':1}]}), contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(RuntimeError,'范围外'): f.main(['--direction','outbound','--tenants','1','--start-date','2026-12-06','--end-date','2026-12-09','--out-dir',tmp])
            self.assertFalse((Path(tmp)/'manifest.json').exists())

    def test_adaptive_buckets_cover_all_ids_when_large_day_is_skewed(self):
        queries=[]
        def query(client,config,sql):
            queries.append(sql);m=re.search(r'pmod\(call_instance_id, (\d+)\) = (\d+)',sql)
            if not m:return {'truncated':True,'rows':[]}
            modulus,remainder=map(int,m.groups())
            if modulus==4 and remainder==0:return {'truncated':True,'rows':[]}
            ids=range(12)
            return {'rows':[{'call_instance_id':i} for i in ids if i%modulus==remainder]}
        with patch.object(f,'run_sql',side_effect=query):
            rows=f.fetch_slice(None,{},1,'20261206',expected=12)
        self.assertEqual(sorted(r['call_instance_id'] for r in rows),list(range(12)))
        self.assertTrue(any('pmod(call_instance_id, 16)' in q for q in queries))
        queries.clear()
        with patch.object(f,'run_sql',side_effect=query): f.fetch_slice(None,{},1,'20261206',expected=60000)
        self.assertIn('pmod(call_instance_id, 16)',queries[0])

    def test_zero_data_manifest_is_explicit_without_fake_workbook(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(f,'build_client',return_value=(None,{})), patch.object(f,'run_sql',return_value={'rows':[]}), contextlib.redirect_stdout(io.StringIO()):
            f.main(['--direction','outbound','--tenants','1','--start-date','2026-12-06','--end-date','2026-12-09','--out-dir',tmp])
            m=json.loads((Path(tmp)/'manifest.json').read_text());self.assertEqual(m['outputs'][0]['rows'],0);self.assertIsNone(m['outputs'][0]['file']);self.assertFalse(list(Path(tmp).glob('*.xlsx')))

class InboundFetchTests(unittest.TestCase):
    def test_inbound_uses_instances_and_sorted_logs_bot_scope_and_separate_manifest(self):
        sqls=[]
        def query(client,config,sql,max_rows=4500):
            sqls.append(sql)
            self.assertNotIn('dwd_call_call_instance_sh_di',sql)
            if 'GROUP BY' in sql:
                self.assertIn('robot_def_id = 42',sql)
                return {'rows':[{'company_id':1,'dt':'20261208','cnt':1}]}
            if f.INBOUND_LOG in sql:
                self.assertIn('inbound_instance_id IN (123)',sql)
                self.assertIn("dt >= '20261208' AND dt <= '20261209'",sql)
                if 'count(*)' in sql:return {'rows':[{'cnt':2}]}
                return {'rows':[{'inbound_instance_id':123,'inbound_instance_log_id':20,'speaker_type':'ME','content':'怎么办理'}, {'inbound_instance_id':123,'inbound_instance_log_id':10,'speaker_type':'AI','content':'您好'}]}
            self.assertIn('robot_def_id = 42',sql)
            return {'rows':[{'inbound_instance_id':123,'robot_name':'测试呼入','finish_status':0,'duration':20,'start_time':'2026-12-08 09:00:00'}]}
        with tempfile.TemporaryDirectory() as tmp, patch.object(f,'build_client',return_value=(None,{})), patch.object(f,'run_sql',side_effect=query), contextlib.redirect_stdout(io.StringIO()):
            f.main(['--direction','inbound','--bot-id','42','--tenants','1','--start-date','2026-12-08','--end-date','2026-12-08','--out-dir',tmp])
            m=json.loads((Path(tmp)/'manifest.json').read_text());r=m['outputs'][0]
            self.assertEqual(m['direction'],'inbound');self.assertEqual(m['bot_id'],'42');self.assertEqual(m['tables'],[f.INBOUND_TABLE,f.INBOUND_LOG]);self.assertEqual(r['rows'],1)
            wb=load_workbook(Path(tmp)/r['file']);rows=list(wb.active.values);wb.close()
            self.assertEqual(len(rows),2);self.assertEqual(rows[1][0],'123');self.assertEqual(rows[1][5],'AI：您好\n用户：怎么办理');self.assertIsNone(rows[1][4])

    def test_inbound_log_mismatch_blocks_publishing(self):
        with patch.object(f,'run_sql',side_effect=[{'rows':[{'cnt':2}]},{'rows':[]}]), self.assertRaisesRegex(RuntimeError,'日志行数不符'):
            f.attach_inbound_logs(None,{},1,'20261208',[{'inbound_instance_id':123}])

    def test_missing_direction_fails_before_credentials_and_long_transcript_not_truncated(self):
        with patch.object(f,'build_client') as build, contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit):f.main(['--tenants','1','--period','202612'])
            build.assert_not_called()
        with tempfile.TemporaryDirectory() as tmp, self.assertRaisesRegex(RuntimeError,'截断'):
            f.save_workbook(Path(tmp)/'long.xlsx',[{'content':'文'*32768}],direction='inbound')

if __name__=='__main__': unittest.main()
