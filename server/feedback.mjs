import { randomUUID } from 'node:crypto';
export const FEEDBACK_FEATURES = [
  ['gd-submit','工单提交','工单中心'],['gd-orders','工单库／交付物','工单中心'],['gd-analytics','工单分析','工单中心'],
  ['kw-single','关键词生成 · 单句','AI生产'],['kw-batch','关键词生成 · 批量','AI生产'],['similar','相似问泛化','AI生产'],['demo','Agent-demo生成','AI生产'],['lt-branch','垒土分支创建','AI生产'],['lt-question','垒土知识库创建','AI生产'],
  ['agent-optimize','Agent自动优化','AI测试'],['agent-regression','质检回归测试','AI测试'],
  ['reports','巡检报告中心','AI巡检'],['saas-optimize','SaaS规则版话术优化','AI巡检'],['private-optimize','私有化规则版话术优化','AI巡检'],
  ['agent-review','Agent质检','AI质检'],['login','登录／星球授权','平台'],['environment','运行环境检查','平台'],['other','整体体验／其他','平台'],
].map(([key,label,group])=>({key,label,group}));
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
export function createFeedbackService(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS aiops_feedback (
    id TEXT PRIMARY KEY, feature TEXT NOT NULL, detail TEXT NOT NULL,
    submitter_id TEXT NOT NULL, submitter_name TEXT NOT NULL, request_key TEXT NOT NULL, created_at TEXT NOT NULL,
    UNIQUE(submitter_id,request_key)
  ); CREATE INDEX IF NOT EXISTS idx_feedback_submitter ON aiops_feedback(submitter_id,created_at);`);
  const account=user=>{if(!user?.id)fail('登录身份不完整，请重新登录后反馈',403);return String(user.id);};
  const view=row=>({id:row.id,feature:row.feature,featureLabel:FEEDBACK_FEATURES.find(f=>f.key===row.feature)?.label||row.feature,detail:row.detail,submitterName:row.submitter_name,createdAt:row.created_at});
  function submit(user,body={}) {
    const submitter=account(user),feature=typeof body.feature==='string'?body.feature.trim():'',detail=typeof body.detail==='string'?body.detail.trim():'';
    if(!FEEDBACK_FEATURES.some(f=>f.key===feature))fail('请选择需要反馈的功能，例如：巡检报告中心');
    if(!detail)fail('请说明需要优化的地方，例如：生成报告时希望能看到取数进度和预计完成时间');
    if(detail.length>5000)fail('优化建议最多5000字，请保留关键问题和期望的改进');
    const requestKey=body.requestId===undefined?randomUUID():String(body.requestId);
    if(!/^[\w-]{8,80}$/.test(requestKey))fail('提交标识无效，请刷新页面后重试');
    const old=db.prepare('SELECT * FROM aiops_feedback WHERE submitter_id=? AND request_key=?').get(submitter,requestKey);
    if(old){if(old.feature!==feature||old.detail!==detail)fail('本次提交已保存，请刷新页面后提交新的建议',409);return view(old);}
    const id='fb'+randomUUID().replaceAll('-','');
    db.prepare('INSERT INTO aiops_feedback(id,feature,detail,submitter_id,submitter_name,request_key,created_at) VALUES(?,?,?,?,?,?,?)').run(id,feature,detail,submitter,String(user.name||'未记录'),requestKey,new Date().toISOString());
    return view(db.prepare('SELECT * FROM aiops_feedback WHERE id=?').get(id));
  }
  function list(user,query={}) {
    const submitter=account(user),n=Number(query.page),page=Number.isSafeInteger(n)&&n>0?Math.min(n,1000000):1,limit=20;
    const total=db.prepare('SELECT count(*) n FROM aiops_feedback WHERE submitter_id=?').get(submitter).n;
    const rows=db.prepare('SELECT * FROM aiops_feedback WHERE submitter_id=? ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?').all(submitter,limit,(page-1)*limit).map(view);
    return{rows,total,page,limit};
  }
  return {submit,list};
}
export function registerFeedbackRoutes(route,service,{ok}) {
  const wrap=fn=>(...args)=>{try{return ok(fn(...args));}catch(e){return{__json:true,code:e.status||400,data:{error:e.message}};}};
  route('GET',/^\/api\/feedback\/features$/,()=>ok({features:FEEDBACK_FEATURES}));
  route('GET',/^\/api\/feedback$/,wrap((_m,_b,q,req)=>service.list(req.user,Object.fromEntries(q))));
  route('POST',/^\/api\/feedback$/,wrap((_m,b,_q,req)=>({feedback:service.submit(req.user,b)})));
}
