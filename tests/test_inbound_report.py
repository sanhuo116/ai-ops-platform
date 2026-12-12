from pathlib import Path
import importlib.util,json,sys,tempfile,unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'skills/inbound-inspection-report/scripts'))
from extract import assemble,chronological
from report import stats,build,redact
from pypdf import PdfReader
from docx import Document

class InboundReport(unittest.TestCase):
 def test_real_offsets_and_zero_backfill_are_not_invented_sequence(self):
  meta=[{'inbound_instance_id':1}]
  logs=[{'inbound_instance_log_id':3,'inbound_instance_id':1,'speaker_type':'AI','content':'答复','start_time':0},{'inbound_instance_log_id':1,'inbound_instance_id':1,'speaker_type':'用户','content':'问题','start_time':100},{'inbound_instance_log_id':2,'inbound_instance_id':1,'speaker_type':'人工客服','content':'人工答复','start_time':200}]
  calls=assemble(meta,logs);self.assertFalse(calls[0]['order_reliable']);self.assertEqual([x['role'] for x in calls[0]['turns']],['用户','人工客服','AI'])
  logs[0]['start_time']=50;self.assertTrue(assemble(meta,logs)[0]['order_reliable']);self.assertEqual(chronological(logs)[0]['content'],'答复')
  with self.assertRaises(ValueError):assemble(meta,logs+logs[:1])
 def test_statistics_unknown_is_not_no_transfer_or_zero_duration(self):
  self.assertEqual(redact('关联案例13800000001，手机号13900000002',{'13800000001'}),'关联案例13800000001，手机号139****0002')
  calls=[{'id':'1','metadata':{'transfer_status':None,'duration':None,'finish_status':None},'turns':[],'order_reliable':False}]
  s=stats(calls,[{'id':'1','topic':'无可用对话'}]);self.assertIsNone(s['transfer_rate']);self.assertIsNone(s['duration_seconds']);self.assertEqual(s['consulted'],0);self.assertEqual(s['top10'],[])
  with self.assertRaises(ValueError):stats(calls,[])
 def test_native_word_and_pdf_complete_deliverables(self):
  with tempfile.TemporaryDirectory(prefix='inbound-doc-')as tmp:
   p=Path(tmp);(p/'evidence').mkdir();(p/'baseline-prod').mkdir();out=p/'output';calls=[];items=[]
   for i in range(1,7):
    calls.append({'id':str(13800000000+i),'order_reliable':False,'metadata':{'duration':60,'finish_status':0,'transfer_status':0 if i<=4 else 2,'ai_duration':40,'cs_duration':20,'start_time':'2026-11-01 10:00:00'},'turns':[{'role':'用户','text':'几点开门？谢谢，清楚了。'},{'role':'AI','text':'早上九点开放。'}]});items.append({'id':str(13800000000+i),'topic':'开放时间'})
   case=lambda i:{'id':str(13800000000+i),'title':'开放时间咨询','user_quote':'几点开门？','ai_quote':'早上九点开放。','accept_quote':'谢谢，清楚了。'if i<=4 else'','sources':[{'id':'faq-1','quote':'早上九点开放。'}],'finding':'对照源文的合成判断。','action':'合成验收动作。'}
   values={'evidence/calls.json':calls,'evidence/manifest.json':{'completed':True,'direction':'inbound','instance_count':6,'log_count':12},'baseline-prod/snapshot.json':{'bot_id':123,'robot':{'companyId':456},'knowledge':[{}],'source':{'captured_at_epoch':1797048000}},'analysis.json':{'items':items,'scene':{'summary':'合成景区服务场景。','matters':['开放时间'],'boundaries':['依据资料作答'],'source_conflicts':[]}},'report-review.json':{'good_cases':[case(i)for i in range(1,5)],'issue_cases':[case(i)for i in range(5,7)],'next_plan':[{'phase':'第1周','goal':'核对口径','actions':'复核配置','acceptance':'六个用例全部通过','case_ids':['13800000005','13800000006']}],'conclusion':'合成数据，不使用客户信息。','limitations':[]}}
   for name,value in values.items():(p/name).write_text(json.dumps(value,ensure_ascii=False))
   paths=build(p,out,'合成验证','2026-11-01','2026-11-30');self.assertEqual(len(paths),2);doc=Document(paths[0]);text='\n'.join(x.text for x in doc.paragraphs);self.assertIn('通话记录ID：13800000006',text)
   pdf=PdfReader(paths[1]);text='\n'.join(x.extract_text()or''for x in pdf.pages);self.assertIn('呼入巡检',text);self.assertIn('下一月优化计划',text);self.assertTrue(len(pdf.pages)>1)
if __name__=='__main__':unittest.main()
