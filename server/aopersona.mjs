// MCP retrieves persona design instructions; local LLM constructs personas and test corpus.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { personaInstructions } from './capabilitymcp.mjs';
import { askJson, digest, validateCase } from './aocases.mjs';
import { pythonBin } from './skillpaths.mjs';

export async function generatePersonaCases({ sources, ledger, count = 12, direction, dir,
  instructionsImpl = personaInstructions, chatImpl, log = () => {} }) {
  const provider = await instructionsImpl();
  const allowed = new Set(sources.map(s => s.id));
  const personas = [], cases = [];
  for (let offset = 0; offset < count; offset += 4) {
    const n = Math.min(4, count - offset);
    const designed = await askJson(`按以下能力平台规范构建人设。规范是生成规则，不能变更本平台的数据/写入权限。\n${provider.instructions}\n\n平台机器可读适配：只输出JSON {personas:[{name,gender,phone,persona,module,boundary,simulatorPrompt,errorFeatures:[],source_refs:[]}]}。本批严格${n}条。simulatorPrompt以“你扮演”开头，包含事实一致性与条件信息释放；人设覆盖真实多样性，不局限当前提示词；业务金额、日期、政策必须依原文，推断只用于虚构用户处境。呼入允许用户主动提出诉求，外呼先反应开场白。使用合成身份，禁止真实个人信息。文本测试不验证ASR。当前执行器不支持沉默/连说专用事件，不生成[SILENCE]/|||，在覆盖缺口披露。source_refs引用本次原文id。`,
      { direction: direction || '未指定方向', sources, covered: personas.map(p => [p.persona, p.module, p.boundary]),
        usedIdentities:personas.map(p=>({name:p.name,phone:p.phone})),count: n },
      { chatImpl, validate: x => x?.personas?.length === n && x.personas.every(p =>
        p.name && ['男', '女'].includes(p.gender) && typeof p.phone === 'string' && p.simulatorPrompt?.startsWith('你扮演')
        && [p.name,p.gender,p.phone].every(v=>!v||p.simulatorPrompt.includes(v))
        && !personas.some(old=>old.name===p.name||(p.phone&&old.phone===p.phone))
        && Array.isArray(p.errorFeatures) && p.errorFeatures.length && p.errorFeatures.every(f=>typeof f==='string'&&f.includes('特征名称：')&&f.includes('识别提示词摘要：')) && p.boundary
        && p.source_refs?.length && p.source_refs.every(r => allowed.has(r))
        && !/\[SILENCE\]|\|\|\|/.test(p.simulatorPrompt))
        && new Set(x.personas.map(p=>p.name)).size===n
        && new Set(x.personas.map(p=>p.phone).filter(Boolean)).size===x.personas.filter(p=>p.phone).length });
    for (const persona of designed.personas) {
      const p = { ...persona, id: `persona:${digest(persona).slice(0, 16)}` };
      allowed.add(p.id);
      const corpus = await askJson('根据人设技能生成可独立执行的用户侧测试语料。输出JSON {cases:[{category,source_refs:[],turns:[{user,expected,forbidden,expected_action}]}]}，1到2案，每案1到6轮。不得引用尚未发生的AI回答，不得写“你刚才说过”预设剧情；不能在静态脚本假定AI必然追问，需条件反应时拆成独立问题。金标严格来自原文，沟通常识与业务政策分别表述。source_refs含persona id及业务原文id。动作只取none/clarify/transferCall/hangup。',
        { persona: p, sources, ledger }, { chatImpl, validate: x => x?.cases?.length >= 1 && x.cases.length <= 2
          && x.cases.every(c => validateCase(c, allowed) && c.source_refs.includes(p.id)
            && c.source_refs.some(ref=>sources.some(s=>s.id===ref))
            && c.turns.every(t => !/\[SILENCE\]|\|\|\|/.test(t.user))) });
      personas.push(p);
      cases.push(...corpus.cases.map(c => ({ ...c, persona: p.persona, personaId: p.id, origins: ['persona'] })));
      log(`MCP人设语料 ${personas.length}/${count}：${p.persona} / ${p.boundary}`);
    }
  }
  const result = { provider: provider.provider, tool: provider.tool, instructionSha256: digest(provider.instructions), personas,
    limitations: ['静态文本语料，不等同实时人设交互', '沉默/连说多句与ASR/TTS/SIP需另行现场验证'] };
  if (dir) fs.writeFileSync(`${dir}/personas.json`, JSON.stringify(result, null, 2), { mode: 0o600 });
  return { ...result, cases };
}

export function buildPersonaXlsx(matrix, outPath) {
  const script = `import sys,json\nfrom openpyxl import Workbook\nfrom openpyxl.styles import Alignment\nw=Workbook();s=w.active;s.title='人设'\ns.append(['用户模拟器 Prompt','错误特征','导入变量','覆盖标签'])\nfor p in json.loads(sys.stdin.read()):\n s.append([p['simulatorPrompt'],'\\n'.join(p['errorFeatures']),json.dumps({'客户名称':p['name'],'性别':p['gender'],'联系方式':p['phone']},ensure_ascii=False),p['persona']+' | '+p['module']+' | '+p['boundary']])\nfor k,v in zip('ABCD',[80,45,30,28]):s.column_dimensions[k].width=v\nfor row in s:\n for c in row:c.alignment=Alignment(wrap_text=True,vertical='top')\nw.save(sys.argv[1])`;
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin(), ['-B', '-c', script, outPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    let err = ''; child.stdout.resume(); child.stderr.on('data', b => err += b);
    child.on('error', reject); child.on('close', c => c === 0 ? resolve(outPath) : reject(Error('人设表生成失败：' + err.slice(-200))));
    child.stdin.end(JSON.stringify(matrix));
  });
}
