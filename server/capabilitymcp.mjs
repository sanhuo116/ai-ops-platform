// Server-only Streamable HTTP MCP client. Credentials never enter browser responses.
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from './skillpaths.mjs';

export function capabilityConfig() {
  let config = {};
  try { config = JSON.parse(fs.readFileSync(path.join(REPO, 'data/runtime/capability-platform.json'), 'utf8')); } catch {}
  return { url: process.env.AIOPS_CAPABILITY_MCP_URL || config.url,
    token: process.env.AIOPS_CAPABILITY_MCP_TOKEN || config.token };
}

export function decodeMcp(raw) {
  try { return JSON.parse(raw); } catch {}
  const messages = raw.split(/\r?\n\r?\n/).map(event => event.split(/\r?\n/)
    .filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n')).filter(Boolean);
  for (const message of messages.reverse()) {
    try { const value = JSON.parse(message); if (value.result || value.error) return value; } catch {}
  }
  throw Error('能力平台 MCP 返回无法解析');
}

export async function personaInstructions({ config = capabilityConfig(), fetchImpl = fetch } = {}) {
  if (!config.url || !config.token) throw Error('人设生成 MCP 未配置，请由管理员配置能力平台连接');
  let session = '', id = 0;
  async function rpc(method, params, notification = false) {
    const response = await fetchImpl(config.url, { method: 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2024-11-05',
        ...(session ? { 'Mcp-Session-Id': session } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', ...(!notification ? { id: ++id } : {}), method, params }),
      signal: AbortSignal.timeout(30000) });
    session = response.headers.get('mcp-session-id') || session;
    if (!response.ok) throw Error(`能力平台 MCP 请求失败（HTTP ${response.status}）`);
    const raw = await response.text();
    if (!raw || notification) return null;
    if (raw.length > 1024 * 1024) throw Error('能力平台 MCP 响应过大');
    const result = decodeMcp(raw);
    if (result.error || result.result?.isError) throw Error('能力平台 MCP 工具执行失败');
    return result.result;
  }
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'aiops-platform', version: '1.1' } });
  await rpc('notifications/initialized', {}, true);
  const tools = []; let cursor;
  do {
    const page = await rpc('tools/list', cursor ? { cursor } : {});
    tools.push(...(page.tools || [])); cursor = page.nextCursor;
    if (tools.length > 500) throw Error('能力平台工具目录超出范围');
  } while (cursor);
  const tool = tools.find(t => t.title === '生产前评测人设生成prompt');
  if (!tool) throw Error('能力平台中未找到生产前评测人设生成能力');
  // This tool returns instructions, not personas. Customer transcripts are not sent to this service.
  const result = await rpc('tools/call', { name: tool.name, arguments: { input: '获取生产前评测人设生成规范，供本地模型根据真实Agent配置构建人设；本次不传客户数据。' } });
  const instructions = (result.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  if (!instructions.trim()) throw Error('人设生成 MCP 未返回生成规范');
  return { instructions, tool: tool.name, title: tool.title, provider: 'capability-platform' };
}
