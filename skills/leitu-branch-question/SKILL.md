---
name: leitu-branch-question
description: "垒土（公安 saas 测试账号 33023920/companyId=67966）全局分支库与正则问题库的一站式平台操作技能：新建正则分支/正则问题、写入关键词正则、提交并完成审核闭环、导入场景 659、触发场景发布并点击发布审核。会话失效时自动通过 planet 运营后台「切马甲」（tabTokenCode）恢复登录。当用户要『新建垒土分支』『新建垒土问题』『给垒土场景加正则』『导入场景 659』『审核分支/问题』『发布场景 659』，或提到垒土、临平/东湖/南苑/星桥/运河/乔司/崇贤/塘栖等街道分支、切马甲登录 33023920 时使用本技能。"
---

# 垒土分支/问题平台操作（leitu-branch-question）

把「建条目 → 写正则 → 审核 → 导入场景 → 发布审核」的全链路固化为可重复执行的平台 API 调用，并内置切马甲登录。

## 适用平台与环境

- 租户：**公安 saas 测试账号** `https://33023920.cos.byai.com`（companyId=**67966**）
- 场景：659「政务垒土测试」
- 依赖：本机 Chrome 开着 `127.0.0.1:9222` CDP 调试端口；planet 运营后台 `sh.planet.byai.com` 主账号已登录（切马甲的前提）
- 所有 API 走页面内 `fetch('/bygw/api/...', {credentials:'include'})`（借页面会话），用 `scripts/cdp-eval.mjs` 或 `scripts/lib.mjs` 在标签页里执行

## ⚠ 两个库是独立体系（核心坑）

| | 全局正则分支库 | 全局正则问题库 |
|---|---|---|
| 端点前缀 | `/api/crm/botlab/regex/side/*` | `/api/crm/botlab/regex/question/*` |
| 条目 id 字段 | `botSideId` | `botQuestionId`（列表返回里也叫 `id`）|
| add 返回 | data=新 id | data=新 id |
| 审核载荷 | `{botQuestionId:<审核单id>, botSideId:<分支id>, status:2}` | `{botQuestionId:<问题id>, status:2}` |
| 审核单查询 | `GET regex/side/getSideAudit?botSideId=` | `GET regex/question/getQuestionAudit?botQuestionId=` |

- NLP 问题库 `/api/crm/botlab/question/*` 是第三套体系（关键词=相似问，非正则）——**别把正则写进去**；误建条目用 `question/apply {type:2}` → `question/audit {botQuestionId, status:2}` 删除
- 正则问题审核传审核单 id 会报 `Source must not be null`；分支审核传问题 id 也不行——两个载荷别混
- `side/list`、`question/list` 列表接口**不返回 keywordList**，验证正则必须走 `getSideBySideId` / `getQuestionByQuestionId` 详情接口
- 正则字符串里的反斜杠无需转义（JSON 里写一次即可），平台存原样

## 审核闭环方法论（实测）

`apply type:1` 只把 status 0→1，**不生成审核单**；`type:3`（上线）/`type:2`（删除）才生成单据。审核接口只对「有审核单」的条目生效。分支/问题新条目默认 status=0，走 `apply type:3` → `audit status:2` 后变 2（已通过）。场景审核 `auditScene` 依赖发布任务完成，任务未完成时 code 200 但**静默无效**。

## 快速使用

```bash
# 一键端到端（推荐）：自动切马甲 + 建问题 + 审核 + 导入 + 发布审核
node scripts/all.mjs 67966 --scene 659 \
  --question "测试用的一会删" \
  --regex "(?<!没)(测试|测).{0,10}删了?(?!.{0,15}(吗|怎么))"

# 批量建分支（JSON：[{"name":"临平街道","regex":"..."}]）
node scripts/all.mjs 67966 --scene 659 --branch-json ./streets.json

# 分步执行（各脚本都会自动确保目标租户会话：复用活标签页或切马甲，并校验会话所属租户）
node scripts/question.mjs 67966 "测试用的一会删" "<正则>" 659
node scripts/branch.mjs   67966 ./streets.json 659
node scripts/publish.mjs  67966 659
```

正则怎么来：调用 `zhengze-shengcheng` 技能（`node ~/.agents/skills/zhengze-shengcheng/scripts/gen-engine.mjs "<问句>"`，API key 在钥匙串 `dsh-llm/BYAI_API_KEY`），产出的正则直接作为 `--regex` 传入。批量分支的正则逐句生成后汇总成 JSON。

## 会话管理（切马甲）

- 会话健康检查：`GET /bygw/api/crm/botlab/scene/list?pageNum=1&pageSize=1`，`code=200` 即可用；失败（"用户未登录"，requestId=null 网关层拒绝）→ 走切马甲
- **租户校验**：复用已有标签页会话前必须核对会话所属 companyId（scene/list 的 data.data[0].companyId），否则会把数据建到错误租户（实测踩坑：在 97702720 误建问题后需走删除审核单清理）
- 切马甲流程（`scripts/lib.mjs` 的 `switchTenant(companyId)` 已封装）：
  1. 在 planet 标签页 `GET /bygw/api/planets/boss/free/login/tabTokenCode/get?companyId=<id>&locale=zh&tabLoginType=2` → 得 `tabTokenCode` + `companyLoginUrl`（token 5 分钟有效）
  2. `POST /bygw/apiUser/common/dataSecurity/add` 报备（targetCompanyId/operateType:1/deviceUid/deviceModel）
  3. 新标签页打开 `https://<companyLoginUrl>/loading?tabTokenCode=<token>&lang=zh` → 自动建会话
  4. 复检健康检查接口确认
- **新标签页优先**：旧 COS 标签页可能 CDP eval 挂起（主线程忙），新开标签页稳定；`sh.planet.byai.com` 旧标签页同样可能挂起，planet 侧调用也建议开新页或用刚开的页
- 租户列表接口 `GET /bygw/api/boss/getCustomerList?searchKey=&pageNum=1&pageSize=50`（ planet 域）可按 companyId 找租户名/子域
- ⚠ 页面搜索框触发腾讯滑块验证码（自动化别碰 UI 搜索）；全走 API 无此问题
- 该租户 `getUserInfo` 长期 500（bootstrap 故障），页面显示「服务端遇到了一个问题」错误页——**不影响业务 API 与切马甲**，无需处理

## 平台接口速查（全部 POST 除注明 GET）

```
# 全局正则分支库 /api/crm/botlab/regex/side/
add                    {name, keywordList:[正则], isAudit:false}          → data=新id
edit                   {botSideId, name, keywordList}
apply                  {botSideIds:[id], type:3, remark}                  → 生成上线审核单
audit                  {botQuestionId:<审核单id>, botSideId:<分支id>, status:2, remark}
getSideAudit      GET  ?botSideId=                                        → {id,...} 审核单
getSideBySideId   GET  ?botSideId=                                        → 详情含 keywordList/status
sceneReference    GET  ?botSideId=&pageNum=&pageSize=                     → 关联场景
importToScene          {botSceneId, botQuestionIds:[分支id], isCover:false}
list              GET  ?pageNum=&pageSize=&searchKey=                     （无 keywordList）

# 全局正则问题库 /api/crm/botlab/regex/question/
add                    {standardQuestion, keywordList:[正则]}             → data=新id
edit                   {botQuestionId, standardQuestion, keywordList}
apply                  {botQuestionIds:[id], type:3, remark}
audit                  {botQuestionId:<问题id>, status:2, remark}
getQuestionAudit  GET  ?botQuestionId=                                    → 审核单
getQuestionByQuestionId GET ?botQuestionId=                               → 详情含 keywordList/status/botSceneNames
importToScene          {botSceneId, botQuestionIds:[id], isCover:false}
list              GET  ?pageNum=&pageSize=&searchKeyword=                 （无 keywordList）

# 场景 /api/crm/botlab/scene/
get               GET  ?botSceneId=                                       → status/version/deployTime
deployResult      GET  ?botSceneId=                                       → {status, rank, estimatedTime}
deploy                 {botSceneId}                                       → 异步发布任务
auditScene             {botSceneId, status:2}                             → 发布审核通过（UI 底部审核按钮等价）
check/deploy/diff GET  ?botSceneId=                                       → 发布差异
log/list          GET  ?botSceneId=&pageNum=&pageSize=                    → 操作流水（审核/发布落账验证）

# 状态机
分支/问题: 0=新建(待审) 1=审核中 2=已通过
场景:     0=待发布 1=待审核 2=已发布 3=发布失败 4=审核失败；deployResult: 0=无任务 1=发布中 2=完成 3=失败
```

## 端到端流程（手动编排时的步骤顺序）

1. **会话**：健康检查 → 失败则 `switchTenant(companyId)`
2. **正则生成**：zhengze-shengcheng 技能逐句生成（本地验证 15/15+10/10）
3. **建条目**：`side/add` / `question/add`（keywordList 直接放正则）
4. **审核**：`apply {type:3}` → `getSideAudit/getQuestionAudit` 取单 → `audit status:2` → 回读 status=2
5. **导入场景**：`importToScene {botSceneId:659, botQuestionIds:[...], isCover:false}` → `sceneReference` 确认
6. **发布**：`scene/deploy`（405=锁占用，等锁过期重试）→ 轮询 `deployResult` 到 dr≠1 → `auditScene {status:2}` → 轮询到 st=2
7. **落账验证**：`log/list` 应出现「正则分支/问题审核通过」「场景发布上线」「审核场景」记录

## 已知故障与陷阱（血泪）

- **发布锁**：`deploy` 报 405「场景发布中，请稍后再试」（4000995）= 上一发布任务占用锁；轮询等 st 离开 1/dr 离开 1 后重试，锁可能挂 20+ 分钟（异常时平台侧不自动释放）
- **发布任务未入队**（平台故障特征）：`deployResult` 恒 `{status:1, rank:null, estimatedTime:null}` + `check/deploy/diff` 持续 500 —— 此时审核调用全部空转，只能等平台恢复（2026-12-02 观察到自行恢复）
- **发布中内容变更**：发布待审核期间再导入内容会导致「待审版本≠当前内容」，审核静默无效；变更后需重新 `deploy` 刷新快照再审
- **审核空转**：发布任务未完成时 `auditScene` code 200 无效果——先确认 dr≠1
- **对照实验法**：怀疑平台故障时，拿一个无关场景（如 717）走完整发布流程定位问题层（API 通不通/任务入不入队/审核生不生效）
- **误删风险**：删除走 `apply type:2` → `audit` 审核单流程，无直接 delete 生效路径（好事）
- **COS 500 页陷阱**：`/500?msg=/apiUser/user/getUserInfo` 错误页会吃掉 pushState 导航；在错误页里直接调 API 仍可用，别依赖页面渲染

## references/

- `references/api-cookbook.md`：逐接口的实测载荷/响应样例与curl式调用片段
- `references/session-guide.md`：切马甲与多标签页会话管理的详细说明

## scripts/

- `scripts/lib.mjs`：CDP 工具 + 会话管理（`sessionAlive`/`ensureCosSession`/`switchTenant`）
- `scripts/branch.mjs`：批量建分支+审核+导入+回读
- `scripts/question.mjs`：建正则问题+审核+导入+回读
- `scripts/publish.mjs`：场景发布+发布审核+轮询
- `scripts/all.mjs`：一键端到端编排
- `scripts/cdp-eval.mjs`：通用 CDP 页面求值工具（借自 chrome-control）
