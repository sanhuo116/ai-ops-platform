import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDemoTenant, resolveDemoTenant } from '../server/demotenant.mjs';

const customer = (companyId, companyName = '公安saas测试账号') => ({ companyId, companyName });
const response = (list, total = list.length) => ({ status: 200, body: { code: 200, data: { list, total } } });

test('名称、纯编号、中英文括号均可用，普通括号名称保持完整', () => {
  for (const input of ['公安saas测试账号（67966）', ' 公安saas测试账号 ( 67966 ) ']) {
    assert.deepEqual(parseDemoTenant(input), { name: '公安saas测试账号', id: '67966' });
  }
  assert.deepEqual(parseDemoTenant('67966'), { id: '67966', name: '' });
  assert.deepEqual(parseDemoTenant('公司（测试）'), { id: '', name: '公司（测试）' });
  assert.throws(() => parseDemoTenant(' '), { code: 'TENANT_INPUT_INVALID' });
});

test('工单复合名称先拆出ID，仅按编号确认客户；不把括号ID当作名称搜索', async () => {
  const queries = [];
  const actual = await resolveDemoTenant('公安saas测试账号（67966）', async q => {
    queries.push(q);
    return response([customer(12345), customer(67966)]);
  });
  assert.deepEqual(actual, { cid: '67966', cname: '公安saas测试账号' });
  assert.deepEqual(queries, [{ searchKey: '公安saas测试账号', pageNum: 1, pageSize: 100 }]);
});

test('名称已变更时按ID分页查找，找到即停；绝不回退到同名的其他租户', async () => {
  const queries = [];
  const read = async q => {
    queries.push(q);
    if (q.searchKey) return response([customer(12345)]);
    return q.pageNum === 1 ? response(Array.from({ length: 100 }, (_, i) => customer(i + 1, '其他客户')), 101)
      : response([customer(67966, '新名称')], 101);
  };
  assert.deepEqual(await resolveDemoTenant('旧名称（67966）', read), { cid: '67966', cname: '新名称' });
  assert.equal(queries.length, 3);
  await assert.rejects(resolveDemoTenant('公安saas测试账号（99999）', async () => response([customer(67966)])), { code: 'TENANT_NOT_FOUND', retryable: false });
});

test('纯名称匹配跨页核对重名，多个同名客户须补充编号', async () => {
  assert.deepEqual(await resolveDemoTenant('公安saas测试账号', async () => response([customer(67966)])), { cid: '67966', cname: '公安saas测试账号' });
  await assert.rejects(resolveDemoTenant('公安saas测试账号', async q => q.pageNum === 1
    ? response([customer(67966), ...Array.from({ length: 99 }, (_, i) => customer(i + 1, '其他客户'))], 101)
    : response([customer(77777)], 101)), { code: 'TENANT_AMBIGUOUS' });
});

test('登录、权限及接口异常不能误报客户不存在', async () => {
  for (const r of [{ status: 401, body: null }, { status: 200, body: { code: 403, data: { list: [] } } }]) {
    await assert.rejects(resolveDemoTenant('67966', async () => r), { code: 'WB_LOGIN_NEEDED' });
  }
  for (const r of [{ status: 503, body: null }, { status: 200, body: { code: -1, data: { list: [] } } }, { status: 200, body: null }]) {
    await assert.rejects(resolveDemoTenant('67966', async () => r), { code: 'TENANT_QUERY_FAILED', retryable: true });
  }
  await assert.rejects(resolveDemoTenant('67966', async () => response([])), { code: 'TENANT_NOT_FOUND' });
});

test('达到分页上限不声称已扫描全部或租户不存在', async () => {
  await assert.rejects(resolveDemoTenant('67966', async () => response(Array.from({ length: 100 }, (_, i) => customer(i + 1)), 200), { maxPages: 1 }), { code: 'TENANT_QUERY_LIMIT' });
});
