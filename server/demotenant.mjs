// 租户输入兼容名称、ID及“名称（ID）”；编号存在时只按编号确定目标。
function failure(message, code, retryable = false) {
  return Object.assign(new Error(message), { code, retryable });
}

export function parseDemoTenant(value) {
  const input = String(value ?? '').trim();
  if (!input) throw failure('请填写目标租户名称或ID，例如：公安saas测试账号（67966）', 'TENANT_INPUT_INVALID');
  if (/^\d+$/.test(input)) return { id: input, name: '' };
  const combined = input.match(/^(.+?)\s*[（(]\s*(\d+)\s*[）)]$/);
  return combined ? { id: combined[2], name: combined[1].trim() } : { id: '', name: input };
}

export async function resolveDemoTenant(value, getPage, { maxPages = 100 } = {}) {
  const target = parseDemoTenant(value);
  async function page(searchKey, pageNum) {
    const { status, body } = await getPage({ searchKey, pageNum, pageSize: 100 });
    if ([301,302,303,307,308,401,403].includes(status) || [401,403].includes(Number(body?.code))) {
      throw failure('星球登录已失效或当前账号无客户查询权限，请重新登录并核对客户可见范围', 'WB_LOGIN_NEEDED');
    }
    const list = Array.isArray(body?.data) ? body.data : body?.data?.list;
    if (status !== 200 || body?.success === false || (body?.code !== undefined && ![0,200].includes(Number(body.code))) || !Array.isArray(list)) {
      throw failure('星球客户查询接口返回异常，请稍后重试；这不代表租户不存在', 'TENANT_QUERY_FAILED', true);
    }
    return { list, total: Number(body?.data?.total) };
  }
  const result = hit => ({ cid: String(hit.companyId), cname: hit.companyName });
  // 名称仅用于缩小检索范围，重名或名称变更时仍须精确匹配ID。
  if (target.id && target.name) {
    const { list } = await page(target.name, 1);
    const hit = list.find(x => String(x.companyId) === target.id);
    if (hit) return result(hit);
  }
  const matches = new Map();
  for (let pn = 1, count = 0; pn <= maxPages; pn++) {
    const { list, total } = await page(target.id ? '' : target.name, pn);
    if (target.id) {
      const hit = list.find(x => String(x.companyId) === target.id);
      if (hit) return result(hit);
    } else for (const hit of list) matches.set(String(hit.companyId), hit);
    count += list.length;
    const hasTotal = Number.isFinite(total) && total >= count;
    if (!list.length || (hasTotal ? count >= total : list.length < 100)) break;
    if (pn === maxPages) throw failure('客户列表较大，尚未完成核对，请用准确的“租户名称（ID）”重试或联系接收人检查', 'TENANT_QUERY_LIMIT');
  }
  if (target.id) throw failure(`当前星球账号可见客户中未找到租户ID「${target.id}」，请核对ID及账号可见范围`, 'TENANT_NOT_FOUND');
  const all = [...matches.values()], exact = all.filter(x => x.companyName === target.name);
  if (exact.length === 1) return result(exact[0]);
  if (exact.length > 1 || all.length > 1) throw failure(`租户名「${target.name}」匹配到多个客户，请填写租户ID或“名称（ID）”以避免选错客户`, 'TENANT_AMBIGUOUS');
  if (all.length === 1) return result(all[0]);
  throw failure(`当前星球账号可见客户中未找到租户「${target.name}」，请核对名称或填写租户ID（例如67966）`, 'TENANT_NOT_FOUND');
}
