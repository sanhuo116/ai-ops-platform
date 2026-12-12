import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { personaInstructions } from '../server/capabilitymcp.mjs';
import { snapshotSources, mergeCases, policyLedger } from '../server/aocases.mjs';
import { generatePersonaCases } from '../server/aopersona.mjs';

const root = path.resolve(new URL('..', import.meta.url).pathname);
test('MCP完成初始化、会话传递、发现与调用；返回规范而非假装已生成人设', async () => {
  const requests = [];
  const result = await personaInstructions({ config: { url: 'http://mcp.invalid/mcp', token: 'fixture-secret' }, fetchImpl: async (_url, req) => {
    const body = JSON.parse(req.body); requests.push({ body, headers: req.headers });
    const result = body.method === 'initialize' ? { protocolVersion: '2024-11-05' } : body.method === 'tools/list'
      ? { tools: [{ name: 'persona-tool', title: '生产前评测人设生成prompt' }] } : { content: [{ type: 'text', text: '人设生成规范' }] };
    return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result })}\n\n`, { status: 200, headers: { 'mcp-session-id': 'fixture-session' } });
  } });
  assert.equal(result.instructions, '人设生成规范');
  assert.deepEqual(requests.map(r => r.body.method), ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  assert.equal(requests[3].headers['Mcp-Session-Id'], 'fixture-session');
  assert.equal(requests[3].body.params.name, 'persona-tool');
  assert.ok(!JSON.stringify(result).includes('fixture-secret'));
});

test('完整读取第167条FAQ的嵌套答案，分段台账不丢末尾例外', async () => {
  const knowledge = Array.from({ length: 167 }, (_, i) => ({ knowledgeBaseId: i + 1, standardQuestion: '问题' + i,
    knowledgeBaseAnswerList: [{ answer: '原文'.repeat(i === 166 ? 4000 : 2) + '；末尾完整例外' }] }));
  const sources = snapshotSources({ knowledge, flow_prompts: [{ config: { sceneNodeId: 1, promptList: [{ sortIndex: 1, prompt: '节点全文' }] } }] });
  assert.equal(sources.filter(s => s.type === 'knowledge').length, 167);
  assert.ok(sources.at(-1).text.endsWith('末尾完整例外'));
  const segments = [];
  await policyLedger([sources.at(-1)], { chatImpl: async messages => { segments.push(JSON.parse(messages[1].content)); return { text: '{"entries":[]}' }; } });
  assert.ok(segments.length > 1);
  assert.ok(segments.at(-1).text.includes('末尾完整例外'));
});

test('未外呼人设经MCP规范再生成语料，保留人设来源；生成失败不跨场景兜底', async () => {
  let mcpCalls = 0;
  const generated = await generatePersonaCases({ count: 4, direction: 'inbound', sources: [{ id: 'kb:1', text: '免费开放', title: '开放情况' }], ledger: { entries: [] },
    instructionsImpl: async () => { mcpCalls++; return { provider: 'fixture-mcp', tool: 'persona', instructions: '真实用户人设规范' }; },
    chatImpl: async messages => {
      const input = JSON.parse(messages[1].content);
      return { text: JSON.stringify(input.count ? { personas: Array.from({ length: input.count }, (_, i) => ({ name: `测试${i}`, gender: '男', phone: '', persona: '居民' + i,
        module: '咨询', boundary: '咨询开放情况', simulatorPrompt: `你扮演测试${i}，男，仅在条件满足时释放信息，不虚构Agent言行`, errorFeatures: ['特征名称：答非所问。识别提示词摘要：没有回应用户问题'], source_refs: ['kb:1'] })) }
        : { cases: [{ category: '人设-居民', source_refs: [input.persona.id, 'kb:1'], turns: [{ user: input.persona.persona + '询问是否开放', expected: '免费开放', expected_action: 'none' }] }] }) };
    } });
  assert.equal(mcpCalls, 1); assert.equal(generated.personas.length, 4); assert.equal(generated.cases.length, 4);
  assert.ok(generated.cases.every(c => c.origins.includes('persona') && c.source_refs.includes(c.personaId)));
  await assert.rejects(() => generatePersonaCases({ sources: [], ledger: {}, instructionsImpl: async () => { throw Error('MCP不可用'); } }), /MCP不可用/);
});

test('完整集合去重保留来源，冲突不删失败案或放宽金标', () => {
  const a = { category: '知识', origins: ['knowledge'], source_refs: ['kb:1'], turns: [{ user: '多少钱', expected: '60元' }] };
  const merged = mergeCases([[a], [{ ...a, origins: ['quality'], source_refs: ['qc:1'] }]]);
  assert.equal(merged.length, 1); assert.deepEqual(merged[0].origins, ['knowledge', 'quality']); assert.equal(merged[0].source_refs.length, 2);
  assert.throws(() => mergeCases([[a], [{ ...a, turns: [{ user: '多少钱', expected: '免费' }] }]]), /不同验收口径/);
});

test('质检明确同意、真实来源/上下文、Bot隔离、幂等去重和版本追加；不写生产库', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-continuous-'));
  try {
    fs.cpSync(path.join(root, 'server'), path.join(dir, 'server'), { recursive: true });
    fs.cpSync(path.join(root, 'src'), path.join(dir, 'src'), { recursive: true });
    fs.symlinkSync(path.join(root, 'skills'), path.join(dir, 'skills'), 'dir');
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';import fs from 'node:fs';
      import {db} from './server/store.mjs';import {createAoTask,getAoTask} from './server/aostore.mjs';
      import {createZjTask,updateZjTask} from './server/zjstore.mjs';
      import {admitQualityIssues,caseCollection,qualitySources} from './server/aocasepool.mjs';
      createAoTask('root',{botId:'6090720',mode:'called',params:{table:'inbound'}});
      fs.mkdirSync('data/ao-tasks/root',{recursive:true});fs.writeFileSync('data/ao-tasks/root/clone.json',JSON.stringify({sourceBotId:6090720,targetBotId:9999}));
      createZjTask('z1','6090720',{});updateZjTask('z1',{status:'done'});
      fs.mkdirSync('data/zj-tasks/z1',{recursive:true});
      fs.writeFileSync('data/zj-tasks/z1/inspect.json',JSON.stringify({reports:[{call_id:'c1',deductions:[{rule_id:'R1',turn_idx:2,detail:'答非所问'},{rule_id:'R2',turn_idx:4,detail:'重复询问'}]}]}));
      fs.writeFileSync('data/zj-tasks/z1/calls.jsonl',JSON.stringify({id:'c1',turns:[{role:'ME',text:'什么时间开放'},{role:'AI',text:'不知道'}]}));
      const body={aoTaskId:'root',sourceTaskId:'zj:z1',issueKeys:['R1|c1|2']};
      assert.throws(()=>admitQualityIssues(body,{id:'actor'}),/同意/);
      assert.equal(db.prepare('SELECT count(*) n FROM ao_case_sources').get().n,0);
      assert.throws(()=>admitQualityIssues({...body,consent:true,issueKeys:['forged']},{id:'actor'}),/不属于/);
      const a=admitQualityIssues({...body,consent:true},{id:'actor'});assert.equal(a.version,1);assert.equal(a.created,1);
      const dup=admitQualityIssues({...body,consent:true},{id:'actor'});assert.equal(dup.id,a.id);assert.equal(dup.created,0);
      const b=admitQualityIssues({...body,consent:true,issueKeys:['R2|c1|4']},{id:'actor'});assert.equal(b.version,2);
      assert.equal(getAoTask(b.id).params.bankParentTaskId,a.id);
      assert.equal(qualitySources(getAoTask(a.id)).length,1);assert.equal(qualitySources(getAoTask(b.id)).length,2);
      assert.equal(caseCollection(getAoTask(b.id)).runs.length,2);
      assert.equal(qualitySources(getAoTask(b.id))[0].consent.actor,'actor');
      createZjTask('other','123',{});updateZjTask('other',{status:'done'});
      assert.throws(()=>admitQualityIssues({...body,consent:true,sourceTaskId:'zj:other'},{id:'actor'}),/不一致/);
      assert.equal(db.prepare('SELECT count(*) n FROM ao_case_sources').get().n,2);
      db.close();console.log('consent/version/isolation verified');
    `], { cwd: dir, encoding: 'utf8', timeout: 20000 });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
