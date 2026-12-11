// 通话方向必须显式确认；不可因空数据切换数据源。
export const CALL_TABLES = {
  outbound: ['DataLakeCatalog.byai_bigdata.dwd_call_call_instance_sh_di'],
  inbound: ['DataLakeCatalog.byai_bigdata.dwd_call_inbound_instance_sh_di', 'DataLakeCatalog.byai_bigdata.dwd_call_byrobotprod_inbound_instance_log_di'],
};
export function requireCallDirection(value) {
  if (!Object.hasOwn(CALL_TABLES, value)) throw new Error('请选择通话方向：呼入（用户打进来）或外呼／呼出（机器人主动拨打），系统将查询对应的数据表');
  return value;
}
export const callDirectionLabel = value => value === 'inbound' ? '呼入' : value === 'outbound' ? '外呼（呼出）' : '待确认通话方向';

export function storedCallDirection(task) {
  try { const params=typeof task.params==='string'?JSON.parse(task.params):task.params; return Object.hasOwn(CALL_TABLES,params?.table)?params.table:''; } catch { return ''; }
}
