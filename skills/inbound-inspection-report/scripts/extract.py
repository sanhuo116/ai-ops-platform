"""只读呼入证据提取，复用 qushu-xunjian 客户端；COUNT 对账、原始偏移排序。"""
from pathlib import Path
import argparse, collections, hashlib, json, sys
from datetime import timedelta
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'qushu-xunjian/scripts'))
import fetch_outbound as f
INST=f.INBOUND_TABLE; LOG=f.INBOUND_LOG

def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp=path.with_suffix('.tmp'); tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2)); tmp.chmod(0o600); tmp.replace(path)

def chronological(rows):
    def key(r):
        value=r.get('start_time')
        return (value is None, int(value or 0), int(r['inbound_instance_log_id']))
    # Zero AI offsets are often post-call backfills, not real speech times. Preserve log order and flag it.
    if any(r.get('speaker_type')=='AI' and int(r.get('start_time') or 0)<=0 for r in rows):
        return sorted(rows,key=lambda r:int(r['inbound_instance_log_id']))
    return sorted(rows, key=key)

def assemble(instances, logs):
    byid={str(r['inbound_instance_id']):r for r in instances}
    if len(byid)!=len(instances): raise ValueError('实例ID重复，停止生成')
    grouped=collections.defaultdict(list); seen=set()
    for row in logs:
        rid=str(row['inbound_instance_id']);lid=str(row['inbound_instance_log_id'])
        if rid not in byid or lid in seen: raise ValueError('日志范围外或日志ID重复')
        seen.add(lid);grouped[rid].append(row)
    result=[]
    for rid,meta in byid.items():
        turns=[]
        for r in chronological(grouped[rid]):
            text=str(r.get('content') or '').strip()
            if not text or text=='条件判断-条件判断节点':continue
            role=r.get('speaker_type')
            if role not in ['AI','用户','人工客服']:role='未知角色'
            turns.append({'log_id':str(r['inbound_instance_log_id']),'role':role,'text':text,'offset_ms':r.get('start_time'),'knowledge_id':str(r.get('knowledge_base_id') or ''),'ai_unknown':r.get('ai_unknown')})
        result.append({'id':rid,'metadata':meta,'turns':turns,'order_reliable':not any(t['role']=='AI' and (t['offset_ms'] is None or int(t['offset_ms'])<=0) for t in turns)})
    return result

def extract(tenant,bot,start,end,out,instances_file=None):
    if not str(tenant).isdigit() or int(tenant)<=0 or not str(bot).isdigit() or int(bot)<=0:raise ValueError('租户ID与Bot ID须为正整数')
    start_dt,end_dt=f.resolve_range(start_date=start,end_date=end)
    out=Path(out);out.mkdir(parents=True,exist_ok=True);out.chmod(0o700)
    client,cfg=f.build_client()
    def query(name,sql):
        target=out/(name+'.json'); sqlpath=out/(name+'.sql')
        # Exact SQL + successful result can resume this private extraction.
        if target.exists() and sqlpath.exists() and sqlpath.read_text()==sql:
            r=json.loads(target.read_text())
            if r.get('status')=='SUCCEEDED' and not r.get('truncated'):return r['rows']
        sqlpath.write_text(sql);sqlpath.chmod(0o600);print('DLC '+name,flush=True)
        r=f.run_sql(client,cfg,sql)
        if r.get('truncated'):raise ValueError('DLC 返回截断结果')
        write_json(target,r);print(f'{name}: {len(r["rows"])} rows',flush=True);return r['rows']
    where=f"company_id = {int(tenant)} AND robot_def_id = {int(bot)} AND dt >= '{start_dt}' AND dt <= '{end_dt}'"
    counts=query('instance-counts',f'SELECT dt, count(*) AS cnt FROM {INST} WHERE {where} GROUP BY dt ORDER BY dt')
    if instances_file:
        instances=json.loads(Path(instances_file).read_text())['rows']
    else:
        fields='inbound_instance_id, robot_def_id, company_id, robot_name, dt, finish_status, duration, ai_duration, cs_duration, transfer_status, sqf, queue_duration, trans_wait_duration, start_time, end_time, hang_up, chat_round'
        instances=query('instances',f'SELECT {fields} FROM {INST} WHERE {where} ORDER BY inbound_instance_id')
    days=dict(collections.Counter(str(r['dt']) for r in instances));expected={str(r['dt']):int(r['cnt']) for r in counts}
    if days!={d:n for d,n in expected.items() if n}:raise ValueError('实例逐日COUNT与明细不一致')
    if any(str(r['company_id'])!=str(tenant) or str(r['robot_def_id'])!=str(bot) for r in instances):raise ValueError('租户/Bot不匹配')
    if not instances:raise ValueError('所选周期无呼入通话')
    end_log=max([f.parse_date(end_dt)+timedelta(days=1)]+[f.parse_date(str(r['end_time'])[:10]) for r in instances if r.get('end_time')]).strftime('%Y%m%d')
    # Only selected instances, including their logs after midnight. No phone/recording fields.
    ids=','.join(str(int(r['inbound_instance_id'])) for r in instances)
    log_where=f"company_id = {int(tenant)} AND dt >= '{start_dt}' AND dt <= '{end_log}' AND inbound_instance_id IN ({ids})"
    log_counts=query('log-count',f'SELECT count(*) AS cnt FROM {LOG} WHERE {log_where}')
    if len(log_counts)!=1:raise ValueError('日志COUNT无效')
    fields='inbound_instance_log_id, inbound_instance_id, speaker_type, content, start_time, end_time, gmt_create, knowledge_base_id, ai_unknown'
    logs=query('logs',f'SELECT {fields} FROM {LOG} WHERE {log_where} ORDER BY inbound_instance_id, start_time, inbound_instance_log_id')
    if len(logs)!=int(log_counts[0]['cnt']):raise ValueError('日志COUNT与明细不一致，停止以免遗漏')
    calls=assemble(instances,logs);write_json(out/'calls.json',calls)
    digest=hashlib.sha256((out/'calls.json').read_bytes()).hexdigest()
    manifest={'schema':1,'completed':True,'direction':'inbound','tenant_id':str(tenant),'bot_id':str(bot),'start':start,'end':end,'tables':[INST,LOG],'instance_count':len(instances),'days':days,'log_count':len(logs),'calls_sha256':digest,'order':'valid offsets: start_time(ms), log_id; zero AI offsets: preserve log_id, cross-role order unknown','missing_offset_logs':sum(r.get('start_time') is None for r in logs)}
    write_json(out/'manifest.json',manifest);print(json.dumps(manifest,ensure_ascii=False),flush=True)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for name in ['tenant','bot','start','end','out']:p.add_argument('--'+name,required=True)
    p.add_argument('--instances-file');a=p.parse_args();extract(a.tenant,a.bot,a.start,a.end,a.out,a.instances_file)
