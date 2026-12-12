"""上传的呼入明细转为统一证据；缺失指标保持未知，不臆测未转接。"""
from pathlib import Path
import argparse,csv,hashlib,json,re
from openpyxl import load_workbook
from extract import write_json

def convert(file,out,start,end,bot,tenant):
    file=Path(file);out=Path(out)
    if file.suffix.lower()=='.csv':
        with file.open(encoding='utf-8-sig',newline='')as f:rows=list(csv.DictReader(f))
    else:
        w=load_workbook(file,read_only=True,data_only=True);values=list(w.active.values);w.close();rows=[dict(zip(values[0],r))for r in values[1:]]
    def get(r,*names):return next((r[n]for n in names if r.get(n)is not None),'')
    calls=[];seen=set()
    for r in rows:
        rid=str(get(r,'通话记录id','通话记录ID','inbound_instance_id','call_id'))
        if not rid or rid in seen:raise ValueError('上传记录缺少唯一通话ID或存在重复ID，请按一通一行提供')
        seen.add(rid);text=str(get(r,'通话记录','通话内容','transcript'))
        matches=list(re.finditer(r'(?:^|\n|(?<=[。！？]))\s*(AI|用户|ME|人工客服|CS)\s*[:：]',text));turns=[]
        for i,m in enumerate(matches):
            body=text[m.end():matches[i+1].start()if i+1<len(matches)else len(text)].strip()
            if body:turns.append({'role':{'ME':'用户','CS':'人工客服'}.get(m[1],m[1]),'text':body,'log_id':str(i),'offset_ms':None})
        if text.strip()and not turns:raise ValueError('上传对话需标明AI/用户角色，例：AI：您好\n用户：门票多少钱')
        def number(*names):
            raw=get(r,*names)
            if raw=='':return None
            try:return float(raw)
            except (TypeError,ValueError):raise ValueError('数值字段无效：'+names[0])
        status=get(r,'通话状态','finish_status');status=0 if status=='已接听'else status
        transfer=get(r,'转人工状态','transfer_status');transfer={'未转接':0,'成功':1,'失败':2}.get(transfer,transfer)
        stamp=str(get(r,'通话开始时间','start_time'));day=stamp[:10]
        if re.fullmatch(r'\d{4}-\d{2}-\d{2}',day)and not start<=day<=end:raise ValueError('上传记录含报告范围外日期：'+rid)
        calls.append({'id':rid,'order_reliable':True,'metadata':{'inbound_instance_id':rid,'company_id':tenant,'robot_def_id':bot,'duration':number('通话时长(秒)','通话时长','duration'),'ai_duration':number('AI通话时长','ai_duration'),'cs_duration':number('人工通话时长','cs_duration'),'finish_status':status,'transfer_status':transfer if transfer!=''else None,'sqf':get(r,'满意度','sqf'),'start_time':stamp,'end_time':str(get(r,'通话结束时间','end_time'))},'turns':turns})
    if not calls:raise ValueError('上传文件没有通话')
    write_json(out/'calls.json',calls);write_json(out/'manifest.json',{'schema':1,'completed':True,'direction':'inbound','source':'upload','start':start,'end':end,'bot_id':bot,'tenant_id':tenant,'instance_count':len(calls),'log_count':sum(len(c['turns'])for c in calls),'calls_sha256':hashlib.sha256((out/'calls.json').read_bytes()).hexdigest(),'source_sha256':hashlib.sha256(file.read_bytes()).hexdigest(),'limitations':['上传文件不证明数仓全量覆盖，未提供的转人工、时长及满意度指标保持未知。']})
if __name__=='__main__':
    p=argparse.ArgumentParser()
    for x in ['file','out','start','end','bot','tenant']:p.add_argument('--'+x,required=True)
    a=p.parse_args();convert(a.file,a.out,a.start,a.end,a.bot,a.tenant)
