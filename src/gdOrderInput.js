// 工单提交与后端共用；ID保持字符串，避免长编号的精度损失。
export const GD_CALL_DIRECTIONS = [{value:'inbound',label:'呼入（用户打进来）'},{value:'outbound',label:'呼出（机器人主动拨打）'}]
export const requiresGdDirection = type => ['话术巡检','话术优化'].includes(type)
export const requiresGdBot = (type, direction) => type !== '话术制作' && (type !== '话术巡检' || direction === 'inbound')
export function validateGdSelectors(order) {
  for (const [key,label,example] of [['tenant_id','租户ID','67966'],['bot_id','Bot ID','6090720']]) {
    if (key === 'bot_id' && !requiresGdBot(order.type, order.call_direction) && !String(order[key] || '').trim()) continue
    if (!/^[1-9]\d*$/.test(String(order[key] || '').trim())) throw new Error(`请填写${label}（正整数编号），例如 ${example}；不能填写名称`)
  }
  if (requiresGdDirection(order.type) && !GD_CALL_DIRECTIONS.some(d=>d.value===order.call_direction)) throw new Error('请选择通话方向：呼入（用户打进来）或呼出（机器人主动拨打），以便查询对应数据')
}
