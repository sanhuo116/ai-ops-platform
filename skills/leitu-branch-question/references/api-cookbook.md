# API Cookbook（实测载荷与响应样例）

> 全部在 `33023920.cos.byai.com`（companyId=67966）页面会话内实测，2026-12-01/02。
> 调用方式：页面内 `fetch`，`credentials:'include'`；业务前缀 `/bygw/api/crm/botlab`。

## 全局正则分支库（regex/side）

### add（新建分支）
```
POST /api/crm/botlab/regex/side/add
{"name":"临平街道","keywordList":["(?<![不没非你].{0,5})(?:临平街道|临平街|临平)(?![吗么呢])(?!.{0,4}哪)"],"isAudit":false}
→ {"code":200,"data":18120}   # data=新分支 id（botSideId）
```
新分支回读 `getSideBySideId` → `status:0`（待审），keywordList 原样保存正则。

### apply（提交审核申请）
```
POST /regex/side/apply
{"botSideIds":[18120],"type":3,"remark":"垒土街道分支上线申请"}
→ {"code":200,"data":true}
```
| type | 行为（实测） |
|---|---|
| 1 | status 0→1，**不生成审核单**（审核接口对其无效）|
| 2 | 删除申请，生成审核单 |
| 3 | 上线申请，生成审核单（推荐）|

### getSideAudit（查审核单）
```
GET /regex/side/getSideAudit?botSideId=18120
→ {"code":200,"data":{"id":256720,"botSideId":18120,"name":"临平街道","keywordList":[{"keyword":"...","changeFlag":1}],...}}
```
`changeFlag:1` = 待审变更。

### audit（审核通过）
```
POST /regex/side/audit
{"botQuestionId":256720,"botSideId":18120,"status":2,"remark":"审核通过"}
→ {"code":200,"data":true}
```
⚠ `botQuestionId` 传**审核单 id**（getSideAudit 的 data.id），`botSideId` 传分支 id。传反了报 `Source must not be null`（code 20000006）。`status:2`=通过。
批量接口 `side/audit/batch` 对侧库 id 无实际效果，用单条。

### importToScene（导入场景）
```
POST /regex/side/importToScene
{"botSceneId":659,"botQuestionIds":[18120,18220,...],"isCover":false}
→ {"code":200,"data":true}
```
字段名沿用 `botQuestionIds`（历史命名），值是分支 id。

### 校验
```
GET /regex/side/getSideBySideId?botSideId=18120 → status:2, keywordList 原样
GET /regex/side/sceneReference?botSideId=18120&pageNum=1&pageSize=5 → data:[{name:"政务垒土测试"}]
```

## 全局正则问题库（regex/question）

### add（新建问题，正则一并写入）
```
POST /regex/question/add
{"standardQuestion":"测试用的一会删","keywordList":["(?<!没)(测试|测)..."]}
→ {"code":200,"data":63720}   # data=新问题 id
```
不需要 `labelId`/`isAudit` 字段（传了报 5000333）。

### edit（改正则）
```
POST /regex/question/edit
{"botQuestionId":63720,"standardQuestion":"测试用的一会删","keywordList":["<新正则>"]}
→ {"code":200,"data":true}
```
编辑后需重新 apply+audit 才生效到已发布版本。

### apply → audit（审核闭环，⚠ 载荷与分支不同）
```
POST /regex/question/apply   {"botQuestionIds":[63720],"type":3,"remark":"..."}
GET  /regex/question/getQuestionAudit?botQuestionId=63720  → data.id=258820
POST /regex/question/audit   {"botQuestionId":63720,"status":2,"remark":"审核通过"}
→ {"code":200,"data":true}
```
⚠ `botQuestionId` 传**问题 id 本身**；传审核单 id 258820 报 `Source must not be null`。
（分支审核传审核单 id，问题审核传问题 id —— 两个体系相反，别混。）

### 校验
```
GET /regex/question/getQuestionByQuestionId?botQuestionId=63720
→ data:{id, standardQuestion, status:2, keywordNum, botSceneNames:["政务垒土测试"], keywordList:[{keyword:...}]}
```

## 场景（scene）

### 状态快照
```
GET /scene/get?botSceneId=659
→ data:{status, version, deployTime, deployStatus, botRelationNum, gmtModified, companyId}
GET /scene/deployResult?botSceneId=659
→ data:{status, rank, estimatedTime, deployTime}
```
`deployResult.status`: 0=无任务 1=发布中 2=完成 3=失败。**rank=null + estimatedTime=null + status=1 = 任务未入队（平台故障特征）**。

### 发布 → 审核
```
POST /scene/deploy      {"botSceneId":659}   → code 200；405/4000995=锁占用
POST /scene/auditScene  {"botSceneId":659,"status":2}   → UI 底部「审核通过」按钮等价
```
顺序：deploy → 轮询 deployResult（st=1 且 dr≠1 即任务结束）→ auditScene → 轮询 scene/get 到 st=2。
任务未完成（dr=1）时调用 auditScene 是空转：code 200「执行成功」但状态不变。

### 落账验证
```
GET /log/list?botSceneId=659&pageNum=1&pageSize=10
→ data.data:[{gmtCreate, logType, detail, operator}]
关键 logType:「正则分支审核通过」「正则问题审核通过」「从全局正则分支库导入」「场景发布上线」「审核场景」
```

## 会话与租户

### 健康检查
```
GET /scene/list?pageNum=1&pageSize=1
会话有效 → {"code":200,"data":{"total":14,...}}
会话失效 → {"code":400,"resultMsg":"用户未登录","requestId":null}
```
`requestId:null` = 网关层拒绝，未到业务层。

### 切马甲（planet 域调用）
```
GET  /bygw/api/planets/boss/free/login/tabTokenCode/get?companyId=67966&locale=zh&tabLoginType=2
→ data:{tabTokenCode:"tab_token_code_9195...", expiresIn:300, companyLoginUrl:"33023920.cos.byai.com"}

POST /bygw/apiUser/common/dataSecurity/add
{"targetCompanyId":67966,"operateType":1,"deviceUid":"...","deviceModel":navigator.userAgent}
→ {"code":200,"data":true}

浏览器导航: https://33023920.cos.byai.com/loading?tabTokenCode=<token>&lang=zh
→ 自动建会话（跳到业务首页或 getUserInfo 500 页均可，业务 API 已可用）
```
租户查询：`GET /bygw/api/boss/getCustomerList?searchKey=&pageNum=1&pageSize=50` → data.list:[{companyId, companyName}]。

### 误建清理（NLP 问题库示例）
```
POST /question/apply  {"botQuestionIds":[27020],"type":2,"remark":"清理"}  → 生成删除审核单
POST /question/audit  {"botQuestionId":27020,"status":2,"remark":"审核通过"}
→ getQuestionByQuestionId 回读 data 全 null = 已删
```
