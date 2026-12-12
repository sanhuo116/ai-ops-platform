import React from 'react'
import { GD_CALL_DIRECTIONS, requiresGdDirection, requiresGdBot } from '../gdOrderInput.js'

const inputClass = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm mono focus:outline-none focus:ring-2 focus:ring-primary/30'
export function GdCallDirection({type,value,onChange}) {
  if (!requiresGdDirection(type)) return null
  return <fieldset className="space-y-1.5">
    <legend className="text-sm font-medium">通话方向 <span className="text-destructive">*</span><span className="text-xs font-normal text-muted-foreground">（用于选择取数数据源）</span></legend>
    <div className="flex flex-wrap gap-2">
      {GD_CALL_DIRECTIONS.map(d=><label key={d.value} className={`inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm cursor-pointer ${value===d.value?'border-primary bg-primary/10 text-primary font-medium':'border-border text-muted-foreground hover:bg-secondary/50'}`}>
        <input type="radio" name="call_direction" value={d.value} required checked={value===d.value} onChange={()=>onChange(d.value)}/>{d.label}
      </label>)}
    </div>
  </fieldset>
}
export function GdTenantBotFields({type,callDirection,tenantId,botId,onTenantChange,onBotChange}) {
  return <>
    <label className="block space-y-1.5 text-sm font-medium">租户ID <span className="text-destructive">*</span><span className="text-xs font-normal text-muted-foreground">（关联租户的唯一标识，请填写数字编号）</span>
      <input name="tenant_id" aria-label="租户ID" value={tenantId} inputMode="numeric" required onChange={e=>onTenantChange(e.target.value)} placeholder="例如 67966" className={inputClass}/>
    </label>
    {requiresGdBot(type,callDirection) && <label className="block space-y-1.5 text-sm font-medium">Bot ID <span className="text-destructive">*</span><span className="text-xs font-normal text-muted-foreground">（填写该租户下需要处理的机器人编号）</span>
      <input name="bot_id" aria-label="Bot ID" value={botId} inputMode="numeric" required onChange={e=>onBotChange(e.target.value)} placeholder="例如 6090720" className={inputClass}/>
    </label>}
  </>
}
