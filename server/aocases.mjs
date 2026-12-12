import { createHash } from 'node:crypto';
import { chat, parseJSONOuter } from './llm.mjs';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export async function askJson(system, value, { chatImpl = chat, validate = x => !!x, maxTokens = 7000 } = {}) {
  const proxy=chatImpl===chat?(process.env.AIOPS_AO_LLM_PROXY??process.env.HTTPS_PROXY??'http://127.0.0.1:7897'):'';
  const dispatcher=proxy?new (await import('undici')).ProxyAgent(proxy):undefined;
  try {
  let error = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await chatImpl([{ role: 'system', content: system },
      { role: 'user', content: JSON.stringify(value) + (error ? `\n上次结构校验失败：${error}。修复结构，保留原始业务事实。` : '') }],
    { maxTokens, timeoutMs: 115000, retries: 2, temperature: 0.2, dispatcher,
      extra: { chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_object' } } });
    const result = parseJSONOuter(response.text);
    if (validate(result)) return result;
    error = '缺少必填字段或输出数量不符';
  }
  throw Error('模型结构化输出未通过校验，未使用虚构兜底用例');
  } finally { await dispatcher?.close(); }
}

export function snapshotSources(snapshot) {
  const sources = [];
  const add = (id, text, title = '', extra = {}) => { if (String(text || '').trim()) sources.push({ id, title, text: String(text), ...extra }); };
  // Include the full prompt configuration, including global constraints and tools.
  add('config:global', JSON.stringify(snapshot.global_config || {}), '全局配置');
  for (const flow of snapshot.flow_prompts || []) {
    for (const prompt of flow.config?.promptList || []) add(`prompt:${flow.config.sceneNodeId}:${prompt.sortIndex}`, prompt.prompt, '节点提示词');
    if (flow.config?.firstAiWord) add(`opening:${flow.config.sceneNodeId}`, flow.config.firstAiWord, '开场白');
  }
  for (const kb of snapshot.knowledge || []) {
    const answers = (kb.knowledgeBaseAnswerList || []).map(a => a.answer).filter(Boolean);
    const answer = answers.length ? answers.join('\n') : String(kb.answer || kb.content || '');
    sources.push({ id: `kb:${kb.knowledgeBaseId || kb.id}`, title: kb.standardQuestion || kb.title || '', text: answer,
      type: 'knowledge', action: kb.action || '', unresolved: !answer.trim() });
  }
  return sources;
}

export async function policyLedger(sources, { chatImpl = chat, log = () => {} } = {}) {
  const entries = [];
  // Every source/segment is processed. No silent first-30 or first-120-character truncation.
  for (const source of sources) {
    if (!source.text.trim()) { entries.push({ id: source.id, subject: source.title, source: source.id, unresolved: true, conclusion: '' }); continue; }
    for (let start = 0; start < source.text.length; start += 6000) {
      const segment = source.text.slice(Math.max(0, start - 500), start + 6000);
      const result = await askJson('仅从给定原文拆解原子业务规则，保留主体、日期、AND/OR条件、材料、动作及括号例外；配置不含业务规则可输出空数组，缺失标unresolved。不要将平台执行约束当作客户咨询业务。输出JSON {entries:[{subject,conditions:[],conclusion,exceptions:[],unresolved:false}]}。',
        { source: source.id, title: source.title, text: segment }, { chatImpl, validate: x => Array.isArray(x?.entries) });
      entries.push(...result.entries.map((e, i) => ({ ...e, id: `${source.id}:${start}:${i}`, source: source.id, original: segment })));
    }
    log(`规则原文已处理：${source.id}`);
  }
  return { entries, sourceCount: sources.length, unresolvedSources: sources.filter(s => s.unresolved).map(s => s.id) };
}

export function validateCase(c, allowedRefs) {
  return c && typeof c.category === 'string' && c.category && Array.isArray(c.source_refs) && c.source_refs.length
    && c.source_refs.every(ref => allowedRefs.has(ref)) && Array.isArray(c.turns) && c.turns.length
    && c.turns.every(t => typeof t.user === 'string' && t.user.trim() && typeof t.expected === 'string' && t.expected.trim()
      && ['none', 'clarify', 'transferCall', 'hangup'].includes(t.expected_action || 'none'));
}

export function mergeCases(banks) {
  const cases = [], byInput = new Map();
  for (const c of banks.flat()) {
    const key = JSON.stringify(c.turns.map(t => t.user.replace(/\s/g, '').toLowerCase()));
    const old = byInput.get(key);
    if (old) {
      if (JSON.stringify(old.turns.map(t => [t.expected, t.forbidden || '', t.expected_action || 'none'])) !==
          JSON.stringify(c.turns.map(t => [t.expected, t.forbidden || '', t.expected_action || 'none']))) {
        throw Error('用例存在相同输入但不同验收口径，需核对原文：' + old.source_refs.join('、') + ' / ' + c.source_refs.join('、'));
      }
      old.source_refs = [...new Set([...old.source_refs, ...c.source_refs])];
      old.origins = [...new Set([...(old.origins || []), ...(c.origins || [])])];
    } else {
      const item = { ...c, id: c.id || `case-${digest({ turns: c.turns, source_refs: c.source_refs }).slice(0, 20)}` };
      cases.push(item); byInput.set(key, item);
    }
  }
  return cases;
}

// Preserve the existing gold/ID when a new source repeats a semantically identical case.
// An independent source-bound check is required before merging differently worded oracles.
export async function mergeValidatedCases(banks, sources, { chatImpl } = {}) {
  const result=[], byInput=new Map();
  for(const c of banks.flat()) {
    const key=JSON.stringify(c.turns.map(t=>t.user.replace(/\s/g,'').toLowerCase()));
    const old=byInput.get(key);
    if(!old){const item={...c,id:c.id||`case-${digest({turns:c.turns,source_refs:c.source_refs}).slice(0,20)}`};result.push(item);byInput.set(key,item);continue;}
    const oracle=x=>JSON.stringify(x.turns.map(t=>[t.expected,t.forbidden||'',t.expected_action||'none']));
    if(oracle(old)!==oracle(c)) {
      const refs=[...new Set([...old.source_refs,...c.source_refs])];
      const audit=await askJson('独立审核同一用户输入的两个验收口径是否语义完全兼容。核对原文全部条件、例外、禁止错误和动作；只差措辞可兼容，新增要求、条件缺失或冲突不可兼容。输出{compatible:boolean,notes}。不得为了合并放宽任何一方正确的业务条件。',
        {existing:old,incoming:c,sources:sources.filter(s=>refs.includes(s.id))},{chatImpl,validate:x=>typeof x?.compatible==='boolean'&&x.notes});
      if(!audit.compatible)throw Error('相同输入的验收口径待核实：'+audit.notes);
    }
    old.source_refs=[...new Set([...old.source_refs,...c.source_refs])];old.origins=[...new Set([...(old.origins||[]),...(c.origins||[])])];
  }
  return result;
}

export async function designSourceCases({ sources, ledger, qcSources = [], history, chatImpl = chat }) {
  const cases = [];
  const allowed = new Set(sources.map(s => s.id));
  // Standard question coverage comes from all FAQ answers, not a generated sample of five.
  for (const source of sources.filter(s => s.type === 'knowledge' && !s.unresolved && s.title)) {
    cases.push({ category: '知识-标准问', source_refs: [source.id], origins: ['knowledge'], turns: [
      { user: source.title, expected: `仅按以下原文与条件例外回答；不相关细节无需主动罗列：${source.text}`, expected_action: 'none' } ] });
  }
  // Generate boundary/context cases in source-bound batches so every policy is available.
  const usable = ledger.entries.filter(e => !e.unresolved && e.conclusion);
  for (let i = 0; i < usable.length; i += 5) {
    const entries = usable.slice(i, i + 5);
    const result = await askJson('设计VoiceAgent边界/多轮/幻觉诱导/动作测试，每条规则至少一案，可合并覆盖。每案{category,source_refs:[原文id],turns:[{user,expected,forbidden,expected_action}]}，动作只取none/clarify/transferCall/hangup。金标保留原文条件与例外，不编造；不确定项要求澄清或核实。输出{cases:[]}。',
      { entries }, { chatImpl, validate: x => Array.isArray(x?.cases) && x.cases.length > 0 && x.cases.every(c => validateCase(c, allowed))
        && entries.every(e => x.cases.some(c => c.source_refs.includes(e.source))) });
    cases.push(...result.cases.map(c => ({ ...c, origins: ['policy'] })));
  }
  for (const qc of qcSources) {
    allowed.add(qc.id);
    const result = await askJson('将经用户确认的质检问题转成单案复现。问题证据只证明实际行为，黄金答案必须来自给定完整业务原文；缺失/冲突标需核实，不采纳质检建议为新政策。保留问题前后用户上下文，不捏造原通话。输出{cases:[{category,source_refs:[],turns:[{user,expected,forbidden,expected_action}]}]}；source_refs必须含质检来源id及所用原文id。',
      { qc, sources }, { chatImpl, validate: x => x?.cases?.length === 1 && validateCase(x.cases[0], allowed) && x.cases[0].source_refs.includes(qc.id) });
    cases.push({ ...result.cases[0], origins: ['quality'] });
  }
  for (const call of history?.samples || []) {
    const ref = `call:${history.botId}:${call.id}`; allowed.add(ref);
    const result = await askJson('从真实历史通话提取1案高频/风险/失败复现，保留必要用户上下文；AI历史回答不能作为金标，须依据给定业务原文。输出{cases:[{category,source_refs:[],turns:[{user,expected,forbidden,expected_action}]}]}；来源含call id及业务原文id。',
      { call: { ...call, source: ref }, sources }, { chatImpl, validate: x => x?.cases?.length === 1 && validateCase(x.cases[0], allowed) && x.cases[0].source_refs.includes(ref) });
    cases.push({ ...result.cases[0], origins: ['history'] });
  }
  return cases;
}
