import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { getAoTask, updateAoTask } from './aostore.mjs';
import { qualitySources, rootTask } from './aocasepool.mjs';
import { askJson, snapshotSources, policyLedger, designSourceCases, mergeValidatedCases, digest } from './aocases.mjs';
import { generatePersonaCases, buildPersonaXlsx } from './aopersona.mjs';
import { fetchCallEvidence } from './callevidence.mjs';
import { aoPython, jsonOutput } from './aoprocess.mjs';
import { pythonBin, REPO } from './skillpaths.mjs';
import { generateAoReport, addAoReport } from './aoreports.mjs';

const DATA = path.join(REPO, 'data'), AO = path.join(DATA, 'ao-tasks');
const load = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const save = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 }); };
const must = (value, message) => { if (!value) throw Error(message); };

async function uploadedSources(task) {
  if (task.params?.gdMaterials?.length) return task.params.gdMaterials;
  const files = (task.params?.files || []).map((f, index) => {
    must(/^[\w.-]+$/.test(f.stored), '上传材料标识无效');
    const src = path.join(DATA, 'ao-uploads', task.id, f.stored);
    const pending = path.join(DATA, 'ao-uploads/pending', f.stored);
    const file = fs.existsSync(src) ? src : pending;
    must(fs.existsSync(file), `材料${f.name}不存在，请重新上传`);
    return { index, name: f.name, path: file };
  });
  if (!files.length) return [];
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin(), ['-B', path.join(REPO, 'server/gdmaterials.py')], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = ''; child.stdout.on('data', b => out += b); child.stderr.on('data', b => err += b);
    child.once('error', reject); child.once('close', code => {
      try { if (code) throw Error(err.slice(-200)); const result = JSON.parse(out);
        must(result.every(x => !x.error), result.filter(x => x.error).map(x => `${x.name}：${x.error}`).join('；'));
        resolve(result); } catch (e) { reject(e); }
    }); child.stdin.end(JSON.stringify(files));
  });
}

export async function freezeCases(bank, sources, dir, { python = aoPython, chatImpl } = {}) {
  const bankFile = path.join(dir, 'casebank.json'), frozenFile = path.join(dir, 'frozen-bank.json');
  save(bankFile, bank);
  const lint = jsonOutput(await python(['scripts/regression.py', 'lint', '--bank', bankFile]));
  must(lint.valid, '测试集结构或冲突校验未通过');
  const old = load(frozenFile);
  if (old) { must(old.lint?.casebank_sha256 === lint.casebank_sha256, '冻结后测试集发生变化，停止续跑'); return frozenFile; }
  const audits = [];
  for (let i = 0; i < bank.length; i += 4) {
    const batch = bank.slice(i, i + 4);
    const audit = await askJson('你是独立用例审核员。逐案核对完整原文的主体、时点、条件、例外，检查来源可追溯、金标不编造、最小充分、不预设AI错误。质检建议/历史AI回答不是政策权威。输出{reviews:[{caseId,approved:boolean,notes}]}。不要因为另一条无关政策而拒绝正确用例。',
      { cases: batch, sources: sources.filter(s=>batch.some(c=>c.source_refs.includes(s.id))) }, { chatImpl, validate: x => x?.reviews?.length === batch.length
        && batch.every(c => x.reviews.some(r => r.caseId === c.id && typeof r.approved === 'boolean' && r.notes)) });
    audits.push(...audit.reviews);
  }
  save(path.join(dir, 'case-audits.json'), audits);
  must(audits.every(a => a.approved), '测试集语义审核未通过：' + audits.filter(a => !a.approved).map(a => `${a.caseId}：${a.notes}`).join('；').slice(0, 500));
  save(path.join(dir, 'audit.json'), { casebank_sha256: lint.casebank_sha256, approved: true,
    reviewer: 'independent-model-audit', notes: JSON.stringify(audits) });
  await python(['scripts/regression.py', 'freeze', '--bank', bankFile, '--audit', path.join(dir, 'audit.json'), '--out', frozenFile]);
  return frozenFile;
}

export async function executeFullBank({ botId, bank, frozenFile, dir, round, sources, upd = () => {}, python = aoPython, chatImpl }) {
  const runDir = path.join(dir, `run-v${round}`), resume = fs.existsSync(path.join(runDir, 'run-info.json'));
  upd({ stage: 'run', stage_detail: `v${round} 全量真实跑测 ${bank.length} 案`, progress: 65 });
  // The CLI resumes only missing executions and verifies bank/resource/variables fingerprints.
  await python(['scripts/regression.py', 'run', String(botId), '--frozen', frozenFile, '--out', runDir, '--workers', '2', ...(resume ? ['--resume'] : [])]);
  const reviews = [];
  for (const c of bank) {
    const raw = load(path.join(runDir, digestCaseId(c.id) + '.json'));
    must(raw, '全量执行未完成：' + c.id);
    const reviewFile = path.join(dir, `review-v${round}-${digestCaseId(c.id)}.json`);
    let result = load(reviewFile);
    const inputHash = digest({ raw, c });
    if (!result || result.inputHash !== inputHash) {
      const review = await askJson('逐轮审核真实回复和工具事件，对照用例及完整政策原文。不可用关键词计分。未回复、动作回执缺失、传输/证据不足记BLOCKED，违反明确政策记FAIL；转人工口头承诺不能当工具成功。输出{verdict:PASS|FAIL|BLOCKED,rationale,terminalJustification?}；理由引用原话和来源。',
        { case: c, output: raw.output, sources: sources.filter(s => c.source_refs.includes(s.id)) },
        { chatImpl, validate: x => ['PASS', 'FAIL', 'BLOCKED'].includes(x?.verdict) && x.rationale });
      result = { ...review, caseId: c.id, category: c.category, persona: c.persona, turns: c.turns, inputHash };
      save(reviewFile, result);
    }
    await python(['scripts/regression.py', 'review', '--run', runDir, '--case-id', c.id, '--verdict', result.verdict,
      '--rationale', result.rationale, '--reviewer', 'aiops-evidence-review', ...(result.terminalJustification ? ['--terminal-justification', result.terminalJustification] : [])]);
    reviews.push(result);
    upd({ stage: 'review', stage_detail: `v${round} 逐案审核 ${reviews.length}/${bank.length}`, progress: 85 });
  }
  const verified = jsonOutput(await python(['scripts/regression.py', 'finalize', '--run', runDir]));
  const stat = { cases: verified.cases, pass: verified.pass, fail: verified.fail, blocked: verified.blocked };
  save(path.join(dir, `review-v${round}.json`), { stat, results: reviews, verified });
  return { stat, reviews, runDir, verified, round };
}

// A SHA256 of a case ID is the regression CLI's deterministic result filename.
import { createHash } from 'node:crypto';
const digestCaseId = id => createHash('sha256').update(String(id)).digest('hex').slice(0, 24);

async function repair({ task, clone, sources, result, dir, round, python, chatImpl }) {
  const proposalFile = path.join(dir, `change-v${round}.json`);
  let proposal = load(proposalFile);
  if (!proposal) {
    const snapshot = load(path.join(result.runDir, 'config-after/snapshot.json'));
    proposal = await askJson('根据已确认失败做一项最小开发态修改。只支持已有主流程Prompt变体完整文本，或已有普通文本FAQ答案。保持其他政策、工具与模型不变，不新增政策，不为通过而放宽金标。输出{kind:prompt|knowledge|blocked,nodeId?,variant?,knowledgeId?,text,source_refs:[],caseIds:[],rationale}；没有足够证据或需特殊动作/新建知识时输出kind:blocked及rationale。',
      { snapshot, sources, failures: result.reviews.filter(r => r.verdict === 'FAIL') },
      { chatImpl, validate: x => ['prompt', 'knowledge', 'blocked'].includes(x?.kind) && x.rationale
        && (x.kind === 'blocked' || (x.text && x.source_refs?.length && x.caseIds?.length
          && x.caseIds.every(id => result.reviews.some(r => r.caseId === id && r.verdict === 'FAIL'))
          && x.source_refs.every(ref => sources.some(s => s.id === ref)))) });
    save(proposalFile, proposal);
  }
  if (proposal.kind === 'blocked') return { blocked: proposal.rationale };
  const receipt = path.join(dir, `apply-v${round}.json`);
  if (fs.existsSync(receipt)) return load(receipt);
  const audit = await askJson('独立审核这一项修改：是否仅修复有证据的失败，保留全部原政策/例外，不添加新承诺，不改工具/模型/身份，目标为测试副本开发态。输出{approved:boolean,notes}。不能确定则拒绝。',
    { proposal, sources, baseline: load(path.join(result.runDir, 'config-after/snapshot.json')) },
    { chatImpl, validate: x => typeof x?.approved === 'boolean' && x.notes });
  save(path.join(dir, `change-audit-v${round}.json`), audit);
  must(audit.approved, '变更审核未通过：' + audit.notes);
  const textFile = path.join(dir, `proposed-v${round}.txt`), planFile = path.join(dir, `plan-v${round}.json`);
  fs.writeFileSync(textFile, proposal.text, { mode: 0o600 });
  if (proposal.kind === 'prompt') {
    must(Number.isInteger(proposal.nodeId) && Number.isInteger(proposal.variant), '变更缺少节点或变体定位');
    await python(['scripts/planet.py', 'prompt-plan', String(clone.targetBotId), '--node-id', String(proposal.nodeId), '--variant', String(proposal.variant), '--file', textFile, '--out', planFile]);
  } else {
    must(Number.isInteger(proposal.knowledgeId), '变更缺少知识ID');
    await python(['scripts/knowledge.py', 'plan', String(clone.targetBotId), '--knowledge-id', String(proposal.knowledgeId), '--answer-file', textFile,
      '--source', proposal.source_refs.join('、'), '--out', planFile]);
  }
  // Recheck the trusted receipt, then iteration.py enforces a fully reviewed, unchanged baseline.
  must(String(clone.sourceBotId) !== String(clone.targetBotId), '禁止直接优化原线上Bot');
  await python(['scripts/safe_clone.py', String(task.bot_id), '--out', path.join(AO, rootTask(task))]);
  await python(['scripts/iteration.py', '--kind', proposal.kind, '--plan', planFile, '--baseline-run', result.runDir, '--out', receipt]);
  const applied = load(receipt); must(applied?.readback_verified, '修改回读未核验，停止后续写入');
  return applied;
}

export async function runAoTask(taskId, task, { log = () => {}, python = aoPython, chatImpl,
  historyImpl = fetchCallEvidence, personaImpl = generatePersonaCases } = {}) {
  const dir = path.join(AO, taskId), rootDir = path.join(AO, rootTask(task));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const upd = fields => updateAoTask(taskId, fields);
  try {
    upd({ status: 'running', stage: 'export', stage_detail: '创建并核验独立测试副本；原Bot只读', progress: 3, error: '' });
    const clone = jsonOutput(await python(['scripts/safe_clone.py', String(task.bot_id), '--out', rootDir]));
    must(String(clone.sourceBotId) === String(task.bot_id) && clone.targetBotId !== clone.sourceBotId, '测试副本映射无效');
    upd({ result: { sourceBotId: clone.sourceBotId, targetBotId: clone.targetBotId, accepted: false } });
    const baselineDir = path.join(dir, 'baseline');
    if (!load(path.join(baselineDir, 'manifest.json'))) await python(['scripts/planet.py', 'export', String(clone.targetBotId), '--environment', 'dev', '--out', baselineDir]);
    const rootSources = path.join(rootDir, 'evidence/sources.json');
    let sources = task.params?.rolling ? load(rootSources) : null;
    if (!sources) {
      must(!task.params?.rolling, '原任务缺少完整来源，不能构建持续回归集合');
      sources = snapshotSources(load(path.join(baselineDir, 'snapshot.json')));
      for (const m of await uploadedSources(task)) { must(!m.error, `材料${m.name}解析不完整：${m.error}`); sources.push({ id: `material:${digest(m).slice(0, 20)}`, title: m.name, text: m.text, type: 'material' }); }
      // Requirement brief is execution intent, not a source of invented business policy.
      save(rootSources, sources);
    }
    const qc = qualitySources(task), sourceEvidence = [...sources, ...qc.map(q => ({ id: q.id, text: JSON.stringify(q), type: 'quality' }))];
    const savedPersonas=load(path.join(rootDir,'personas.json'));
    for(const p of savedPersonas?.personas||[])sourceEvidence.push({id:p.id,text:JSON.stringify(p),type:'persona'});
    upd({ stage: 'evidence', stage_detail: '整理历史/知识/人设/已确认质检问题', progress: 15 });
    let history = null;
    if (task.mode === 'called' && !task.params?.rolling) history = await historyImpl(task, path.join(dir, 'evidence'), { log });
    const ledgerFile = path.join(rootDir, 'evidence/policy-ledger.json');
    let ledger = load(ledgerFile);
    if (!ledger || ledger.sourceHash !== digest(sources)) {
      upd({ stage: 'ledger', stage_detail: '逐条读取完整提示词与知识答案，建立政策台账', progress: 25 });
      ledger = { ...await policyLedger(sources, { chatImpl, log }), sourceHash: digest(sources) }; save(ledgerFile, ledger);
    }
    let bank = load(path.join(dir, 'casebank.json'));
    if (!bank) {
      upd({ stage: 'casebank', stage_detail: '合并各来源测试用例', progress: 40 });
      if (task.params?.rolling) {
        const parent = getAoTask(task.params.bankParentTaskId);
        must(parent && rootTask(parent) === rootTask(task), '回归父任务不匹配');
        const parentBank = load(path.join(AO, parent.id, 'casebank.json'));
        must(parentBank?.length, '上一版完整用例集尚未生成，请先完成上一版后重试');
        const known = new Set(parentBank.flatMap(c => c.source_refs));
        const added = await designSourceCases({ sources, ledger: { entries: [] }, qcSources: qc.filter(q => !known.has(q.id)), chatImpl });
        bank = await mergeValidatedCases([parentBank, added.filter(c => c.origins?.includes('quality'))],sourceEvidence,{chatImpl});
      } else {
        const baseCases = await designSourceCases({ sources, ledger, qcSources: qc, history, chatImpl });
        let personaCases = [];
        // Draft mode always uses MCP personas; no special wording is required from the submitter.
        if (task.mode === 'draft' || task.params?.includePersonas === true) {
          upd({ stage_detail: '通过能力平台MCP构建人设并生成测试语料' });
          const count = Math.max(4, Math.min(40, Number(task.params?.personaCount) || 12));
          const generated = await personaImpl({ sources, ledger, count, direction: task.params?.table, dir, chatImpl, log });
          for(const p of generated.personas)if(!sourceEvidence.some(s=>s.id===p.id))sourceEvidence.push({id:p.id,text:JSON.stringify(p),type:'persona'});
          personaCases = generated.cases; await buildPersonaXlsx(generated.personas, path.join(dir, 'personas.xlsx'));
        }
        bank = await mergeValidatedCases([baseCases, personaCases],sourceEvidence,{chatImpl});
      }
    }
    must(bank?.length, '没有可用测试用例');
    must(bank.every(c=>c.source_refs?.every(ref=>sourceEvidence.some(s=>s.id===ref))), '用例包含无法解析的来源，停止冻结');
    // Every run freezes an immutable union. Invalid caches fail explicitly; never bypass the audit.
    const frozenFile = await freezeCases(bank, sourceEvidence, dir, { python, chatImpl });
    save(path.join(dir, 'collection.json'), { rootTaskId: rootTask(task), version: task.params?.collectionVersion || 0,
      cases: bank.length, sources: bank.map(c => ({ id: c.id, origins: c.origins, source_refs: c.source_refs })), quality: qc.map(q => q.id) });
    const rounds = [], maxRounds = task.params?.autoOptimize === true ? Math.max(1, Math.min(3, Number(task.params.maxRounds) || 1)) : 0;
    async function runRound(round) {
      if(fs.existsSync(path.join(dir,`apply-v${round+1}.json`))) {
        const reviewed=load(path.join(dir,`review-v${round}.json`));
        must(reviewed?.results?.length===bank.length,'已写入下一轮但缺少前一轮完整审核，停止自动恢复');
        const runDir=path.join(dir,`run-v${round}`);
        const verified=jsonOutput(await python(['scripts/regression.py','finalize','--run',runDir]));
        return {stat:reviewed.stat,reviews:reviewed.results,runDir,verified,round};
      }
      return executeFullBank({botId:clone.targetBotId,bank,frozenFile,dir,round,sources:sourceEvidence,upd,python,chatImpl});
    }
    let result = await runRound(0);
    rounds.push({ round: 0, stat: result.stat });
    let stopReason = '';
    for (let round = 1; round <= maxRounds && result.stat.fail; round++) {
      if (result.stat.blocked) { stopReason = '存在BLOCKED，请先解决证据或执行阻塞'; break; }
      upd({ stage: 'optimize', stage_detail: `第${round}轮最小修改，仅写测试副本开发态`, progress: 90 });
      const applied = await repair({ task, clone, sources, result, dir, round, python, chatImpl });
      if (applied.blocked) { stopReason = applied.blocked; break; }
      result = await runRound(round);
      rounds.push({ round, stat: result.stat, receipt: `apply-v${round}.json` });
    }
    const coverageGaps=[...ledger.unresolvedSources.map(id=>`原文未解析：${id}`),
      ...ledger.entries.filter(e=>e.unresolved).map(e=>`业务口径待核实：${e.source}`),
      ...(load(path.join(rootDir,'baseline/snapshot.json'))?.unsupported_flows||[]).map(x=>`尚不支持的流程：${JSON.stringify(x)}`)];
    const accepted = result.stat.fail === 0 && result.stat.blocked === 0 && result.stat.cases === bank.length && coverageGaps.length===0;
    const final = { sourceBotId: clone.sourceBotId, targetBotId: clone.targetBotId, collectionRoot: rootTask(task), collectionVersion: task.params?.collectionVersion || 0,
      stat: result.stat, review: result.reviews, rounds, accepted, coverageGaps, ledgerEntries: ledger.entries.length,
      runDir: result.runDir, casebank: bank.length, sourceCounts: Object.fromEntries(['knowledge', 'policy', 'history', 'persona', 'quality'].map(k => [k, bank.filter(c => c.origins?.includes(k)).length])),
      note: accepted ? '本冻结文本测试集通过；未正式发布，ASR/TTS/SIP及稳定性需另行验收' : `诊断/回归已完成，尚未验收通过。${stopReason || (coverageGaps.length?'有来源/覆盖缺口，请先核实':'仍有失败或阻塞，请查看逐案结论')}；未正式发布` };
    save(path.join(dir, 'review-latest.json'), { stat: result.stat, results: result.reviews, rounds });
    upd({ status: 'done', stage: 'done', progress: 100, stage_detail: accepted ? '本测试集通过（测试副本）' : '测试完成，存在未解决问题', result: final });
    const promptFiles=[];
    const finalSnapshot=load(path.join(result.runDir,'config-after/snapshot.json'));
    for(const flow of finalSnapshot?.flow_prompts||[])for(const variant of flow.config?.promptList||[]) {
      const name=`最终提示词_${flow.config.sceneNodeId}_${variant.sortIndex}.txt`;
      fs.writeFileSync(path.join(dir,name),variant.prompt||'',{mode:0o600});promptFiles.push(name);
    }
    const changeFiles=rounds.filter(r=>r.receipt).flatMap(r=>[r.receipt,`change-v${r.round}.json`]);
    for (const name of ['collection.json', 'casebank.json', 'review-latest.json', 'personas.xlsx',...promptFiles,...changeFiles]) if (fs.existsSync(path.join(dir, name))) {
      fs.mkdirSync(path.join(dir, 'reports'), { recursive: true }); fs.copyFileSync(path.join(dir, name), path.join(dir, 'reports', name));
      addAoReport(taskId, { storedName: name, origName: name, size: fs.statSync(path.join(dir, name)).size, source: 'auto', note: '完整来源/用例集/逐轮结果' });
    }
    try { generateAoReport(taskId, getAoTask(taskId)); } catch (e) {
      upd({status:'failed',stage_detail:'文本测试结果已保留，报告生成失败',error:'报告生成失败：'+e.message,result:{...final,reportError:e.message}});
      log('报告生成失败：' + e.message);
    }
  } catch (error) {
    upd({ status: 'failed', error: String(error.message || error).slice(0, 1600), stage_detail: '执行停止，原始证据已保留' });
    log('执行停止：' + error.message);
  }
}
