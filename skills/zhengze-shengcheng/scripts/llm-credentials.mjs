// 只从项目约定的环境变量/钥匙串条目读取；状态接口不返回密钥。
import { spawnSync } from 'node:child_process';

function readKeychain(service, account) {
  const r = spawnSync('security', ['find-generic-password', '-s', service, '-a', account, '-w'], {
    encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 1024,
  });
  return { key: r.status === 0 ? r.stdout.trim() : null, unavailable: !!r.error || (r.status !== 0 && r.status !== 44) };
}

export function createKeyResolver({ env = process.env, read = readKeychain } = {}) {
  let cached = null;
  function resolve() {
    const key = String(env.BYAI_API_KEY || '').trim();
    if (key) return { key, source: 'environment' };
    if (cached) return cached;
    let unavailable = false;
    for (const [service, account, source] of [
      ['dsh-llm', 'BYAI_API_KEY', 'keychain'],
      ['BYAI_API_KEY', 'dsh-llm', 'keychain-legacy'],
    ]) {
      try {
        const result = read(service, account);
        if (result.key?.trim()) return (cached = { key: result.key.trim(), source });
        unavailable ||= result.unavailable;
      } catch { unavailable = true; }
    }
    return { key: null, source: null, unavailable };
  }
  return {
    getKey: () => resolve().key,
    status: () => {
      const r = resolve();
      return {
        ok: !!r.key, configured: !!r.key, source: r.source,
        kind: r.key ? 'configured' : r.unavailable ? 'credential_unreadable' : 'missing_credentials',
        msg: r.key ? 'LLM 凭据已配置（未调用模型验证）' : r.unavailable ? '无法读取 LLM 凭据，请检查服务账号的钥匙串访问' : '未配置 BYAI_API_KEY，请配置环境变量或钥匙串 service=dsh-llm、account=BYAI_API_KEY',
      };
    },
  };
}
const resolver = createKeyResolver();
export const getKey = resolver.getKey;
export function getLlmStatus() {
  return { ...resolver.status(), model: process.env.BYAI_MODEL || 'deepseek-v4.1-flash' };
}
