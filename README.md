# 政企部AI运营中心（话术正则优化平台）

## 功能模块划分（四个一级导航）

| 一级模块 | 子模块 | 说明 |
|---|---|---|
| **AI生产** | 关键词生成（单句/批量）、相似问泛化 | 生产正则关键词与知识库相似问 |
| **AI测试** | Agent自动优化（任务提交/任务库/质检回归测试） | 大模型 Agent 优化跑测 |
| **AI巡检** | 巡检报告中心、Saas规则版话术优化、私有化规则版话术优化 | 规则版话术巡检与优化 |
| **AI质检** | Agent质检（需求提交/质检问题清单/任务库） | 大模型 Agent 通话质检 |

**数据边界（严格隔离）**：

- 质检回归测试（AI测试）的用例**只能**由 AI质检（Agent质检）发现的问题流入——后端强制校验 `sourceTaskId` 必须以 `zj:` 开头，AI巡检模块的问题发起回归会被拒绝（400）。
- AI巡检中的规则版话术优化面向**规则版话术**；巡检报告中心的呼入语义报告可读取对应Bot的提示词与知识库。Agent质检与 Agent自动优化面向**大模型 Agent**（`/api/bot/type` 门禁 + botguard 双重拦截），两域数据互不流入。
- 私有化话术包直优（sy）页面已移除回归测试入口，仅保留问题清单本身。

提交一个百应 botId，平台自动执行完整流水线：

```
话术包导出(huashubao口径) → 通话记录（平台取数 / 用户上传，二选一） → 巡检(guizeyouhua口径) → 待优化库
```

待优化库三要素：**问题问句 · 原正则 · 优化后正则**（附动作/证据/句次）。

## 通话记录来源（二选一）

| 来源 | 说明 |
|---|---|
| **平台取数** | DLC 只读查询近 N 天通话（外呼/呼入表），需数据租户号与钥匙串凭据 |
| **上传通话记录** | 新建任务表单选择「上传通话记录」，支持 `.xlsx/.csv/.jsonl`：百应后台导出（一通一行，"通话记录id"+"通话记录"列，行内 `AI：…/用户：…`）、DLC 逐轮导出（speaker_type/content 列）、calls jsonl 均可 |

上传接口：`POST /api/upload-calls`（multipart，返回 `{uploadId, calls, turns}` 预检结果）→
`POST /api/tasks/with-upload`（带 uploadId 建任务）。上传任务自动跳过 DLC 取数阶段，
任务详情页显示「上传通话：文件名」来源徽标。

## 巡检报告中心（政企部AI运营中心 · 已迁移）

来自 codex 平台的「政企部项目自动化巡检」已并入本平台，作为一级入口：

| 路径 | 内容 |
|---|---|
| `/xj/submit`（默认首页） | **需求提交**：巡检场景（呼入 / 外呼 / 文本）→ 对应模板 → 租户与日历报告周期 → **通话数据来源二选一：租户号+报告起止日期自动取数（qushu-xunjian，无需上传）/ 上传通话记录** → 备注 |
| `/xj/reports` | **报告提取**：状态卡片（全部/制作中/成功/失败）、搜索筛选、制作中任务每 6 秒自动刷新、下载 DOCX、失败一键重试 |

### 执行链路

提交后服务端先按「租户号+报告起止日期」调 **qushu-xunjian** 从 DLC 数仓取指定日期范围、所选方向的通话明细（含首尾两天，支持跨月/跨年）（逐日分片+行数对账，产出
`通话记录id/话术名称/通话状态/通话时长/通话标签/通话记录/起止时间` 标准 Excel），再调 **saas-xunjian-tongyong**
生成报告（数据严格按次隔离，不做跨任务融合）：

| 模板 | skill | 状态 |
|---|---|---|
| 外呼通用 | `qushu-xunjian`（取数，可选）→ `saas-xunjian-tongyong` → generate_report.py | ✅ 已接入 |
| 呼入通用 | `qushu-xunjian` 只读客户端 → `inbound-inspection-report`（配置、全量逐通归类、案例复核） | ✅ Word / PDF |
| 杭州社保（文本） | `hangzhoushebao-report` → generate_hangzhoushebao_report.py | ✅ 已接入 |
| 文本项目通用模板 | `chatbot-xjbg` → generate_text_project_report.py（泛化版） | ✅ 已接入 |
| 余杭社保（呼入） | `inbound-inspection-report` | ✅ 统一呼入语义流程，忽略旧 skill |

页面按呼入巡检、外呼巡检、文本巡检选择，只显示必要字段；语音统一选择自动取数或上传，客户名称和补充要求收进“更多选项”。余杭社保在呼入模板下选择，流程与通用呼入一致：

| 模板 | 必填输入 | 产物 |
|---|---|---|
| 外呼通用 | 通话记录（上传 或 租户号+报告起止日期自动取数） | 巡检报告 DOCX |
| 呼入通用 | Bot ID + 通话记录（上传 或 租户ID+报告起止日期自动取数） | 语义巡检 DOCX / PDF |
| 杭州社保 | 指标 JSON（表单填写）+ 上月报告 DOCX 模板 + 恰好 7 张图表截图（按图表顺序） | 数据分析报告 DOCX |
| 文本项目 | 巡检指标 JSON（表单填写或上传 .json）+ 案例截图（可选） | 巡检报告 DOCX |
| 余杭社保（呼入） | Bot ID + 通话记录（上传Excel/CSV 或 租户ID+周期自动取数） | 语义巡检 DOCX / PDF |

呼入模板 `voice-inbound` 和 `yuhang-shebao` 锁定呼入，只查询 `dwd_call_inbound_instance_sh_di` 与 `dwd_call_byrobotprod_inbound_instance_log_di`；外呼查询 `dwd_call_call_instance_sh_di`。呼入使用独立 `inbound-inspection-report` 技能：读取 Bot 线上提示词和完整知识库，核对实例与日志数量，逐通统计主诉、咨询前十，复核 4 例优秀与 2 例待优化案例，给出下一月计划，输出 Word 和 PDF。真实转人工状态与话术分开，当前配置与历史生效版本分开；不足例数明确披露，不凑数。旧 `saas-general` 显式呼入也进入新流程；余杭不再依赖旧 skill 或第二份知识库表。详情见 [呼入语义巡检接入](docs/2026-12-12-inbound-semantic-inspection.md)。

产物落盘 `data/xj-reports/output/<任务id>/`（每任务独立目录，支持多产物），取数 Excel 和范围对账清单在 `data/xj-reports/fetch/<id>/<tenant>_<start>-<end>/`，执行日志在 `data/xj-reports/runs/<id>/runner.log`。呼入语义流程的配置、实例、日志及逐通台账保留在 `data/xj-reports/runs/<id>/inbound-evidence/`，其取数产物为结构化JSON，报告提供DOCX及PDF两份。

> 文本项目生成器：chatbot-xjbg 原脚本（generate_tianjin_weekly_report.py）为天津河北分局
> 一次性成品（位图版式 + 19 处硬编码），平台使用泛化版 `generate_text_project_report.py`
> （JSON 驱动、保留原配色规范），数据结构见 skill 内 `references/data-schema.md`。

### API

| 接口 | 说明 |
|---|---|
| `POST /api/xj/requests` | multipart 提交：`payload`（JSON：tenant/**tenantId**/**metricsJson**/templateId/periodStart/periodEnd/remarks…）+ `files`（多个，按模板契约校验） |
| `GET /api/xj/requests` | 列表 + 状态计数 |
| `GET /api/xj/requests/:id` | 单条详情（含 fetch_path/fetch_rows 取数对账） |
| `POST /api/xj/requests/:id/retry` | 失败重试 |
| `GET /api/xj/requests/:id/download` | 下载产物；`?idx=N` 按序号（多产物），默认第一个 |
| `GET /api/xj/requests/:id/log` | 执行日志 |
| `GET /api/xj/templates` | 模板目录与接入状态 |

服务重启时，中断的 processing 请求自动重新排队。取数仅复用日期/租户完全匹配、逐日对账完成且SHA256一致的文件，旧范围或损坏文件重新取数。月份参数`periodYm`仅为旧调用兼容，明确起止日期优先；工单及报告中心均无需再填写月份。详见[日期范围取数](docs/2026-12-09-inspection-date-range.md)。

## 启动

```bash
npm install       # 首次
npm run build     # 构建前端（产物在 dist/）
npm start         # 启动本机后端，部署入口见下文 Nginx 部署与登录
```

开发模式（前端热更）：`npm run dev`（5174 端口，应用基路径 /aiops/）。飞书登录走下文部署域名。

## 与 GitHub 同步（代码 + skill 快照）

仓库：https://github.com/sanhuo116/ai-ops-platform （public，main 分支）

**平台源码或其依赖的 skill 有任何变动后，执行一条命令即可同步：**

```bash
./scripts/sync_github.sh                          # 自动生成提交信息
./scripts/sync_github.sh "feat: xxx 功能说明"      # 自定义提交信息
```

脚本做的事：① 把 `.agents/skills/` 里平台依赖的 5 个技能（guizeyouhua / huashubao / siyouhua-xunjianyouhua / jjwl-ls / saas-xunjian-tongyong）快照进 `skills/`（rsync --delete 全量对齐，本机绝对路径自动脱敏为 `<WORKSPACE>`）→ ② `git add -A` → ③ 提交（无变更则跳过）→ ④ 走本机代理（127.0.0.1:7897）推送。

新增平台功能用到新 skill 时，编辑 `scripts/sync_github.sh` 顶部 `SKILLS=(...)` 清单加一行即可。`data/`（通话记录/数据库）永久不入库。


## 页面

| 路径 | 内容 |
|---|---|
| `/` | 巡检任务：新建任务（botId/租户/天数/通话类型/演示模式）、进度、KPI、报告 |
| `/tasks/:id` | 任务详情：走向正确率、分支判定分布、知识库巡检、**待优化库列表**、CSV 导出 |
| `/libs/branch` | **正则库**：67966（公安 SaaS 测试租户）全局分支库 327 组 / 2421 条正则 |
| `/libs/question` | **问题库**：67966 问题库 128 组 / 1012 条正则 |
| `/kw/new?mode=single\|batch` | **关键词生成 · 提交入口**：选择单句输入或批量导入，单句支持结果编辑与重跑 |
| `/kw/tasks?mode=single\|batch` | **关键词生成 · 任务库**：切换查看单句历史或批量批次 |
| `/kw/tasks/single/:id` | 单句任务详情：正则/列表编辑、逐条命中明细、重跑验证 |
| `/kw/tasks/batch/:id` | 批次详情：每条问句的进度与验证结果 |
| `/sy/new` | **私有化话术包直优 · 任务提交入口**：通话记录导入（zip/xlsx/csv/jsonl，后台流式解析）+ botId 提交 |
| `/sy/tasks` | **私有化话术包直优 · 执行结果**：六阶段进度（导入→话术包导出→引擎构建→全量巡检→正则优化回归→四件套交付）、KPI、四件套下载 |
| `/xs/new` | **相似问泛化 · 任务提交**：知识库表格上传（名称/分组/答案）+ 租户/bot/场景（九大场景+其他）+ 每条生成数 |
| `/xs/tasks` | **相似问泛化 · 任务清单**：历史任务、生成预览（逐条相似问标签）、Excel/导入模板/文本版下载 |
| `/ao/new` | **Agent自动优化 · 任务提交**：先选「是否外呼过」——已外呼：botId+租户ID；未外呼：botId+知识库/需求文档多份上传。提交即执行 voiceagent-evidence-driven-optimizer（基线→台账→测试集→freeze→真实跑测→逐案归因） |
| `/ao/tasks` | **Agent自动优化 · 任务库**：任务目录与跑测状态（阶段/进度/逐案 PASS/FAIL/BLOCKED） |
| `/ao/regression` | **Agent自动优化 · 质检回归测试**：回归清单——用例、真实跑测状态、审核结论、失败重试 |
| `/sy/tasks/:id` 质检问题清单 | 全量巡检问题分页浏览，逐条「是否回归测试」勾选发起（仅大模型 Agent bot） |

全平台通话上传共用 `skills/_shared/call_records.py` 的列名与对话格式契约，覆盖 SaaS/私有化规则优化、Agent质检、语音巡检报告、工单转交及Agent历史证据解析。Excel兼容共享字符串、富文本、inlineStr及错误的A1范围声明；CSV兼容BOM和带引号的多行对话。质检先正规化为JSONL再执行，不将Excel二进制改名成JSONL。私有化大文件仍流式解析、共享文本暂存磁盘，完整导入后才替换缓存。报告统计保留无转写实例作为分母，质检/优化只接收有文本的通话。详情见[全平台通话导入兼容](docs/2026-12-14-call-upload-compatibility.md)。

## Agent自动优化（voiceagent-evidence-driven-optimizer 平台化）

- 适用范围：**仅大模型 Agent**（botFlowTypeCode 非 static_flow）。规则版（静态对话流）bot 提交时拦截并引导至「私有化话术包直优」；已删除 bot 同样拦截（`/api/bot/type` 预检 + 后端门禁）。
- 两种模式：**已有通话**（来源botId+租户ID+方向+日历周期）/ **尚无通话**（botId+可选材料）。两者均先创建并核验独立副本，来源 Bot 仅作只读配置/历史来源，真实测试和修改只作用于副本开发态。
- 测试集来源：完整提示词与FAQ嵌套答案、业务材料、政策边界、多轮/动作/兜底、历史用户问法、人设生成语料、用户明确确认的Agent质检问题。尚无通话模式默认通过能力平台 MCP 取回“生产前评测人设生成prompt”规范，再在本地生成人设与测试语料；不要求提交人自己设计人设或在备注写特殊格式。默认12条人设，不等于全部场景覆盖；静态文本语料不等同实时用户模拟器。
- 流程：副本/完整配置基线 → 完整来源与政策台账 → 合并case集 → 结构校验+独立语义审核+指纹冻结 → SockJS独立会话全量执行 → 逐案审核及CLI finalize → 经用户勾选授权，按确认失败最小修改副本 → 写后回读 → 新目录完整回归。默认最多一轮，服务端最多三轮；特殊知识/动作等不支持项停止并保留风险，不强造全通过，不自动正式发布。`done`表示执行完成，`result.accepted`才表示当前冻结文本集通过；未通过的优化不会被工单编排器当成功交付。
- 质检推送：只接收真实完成的Agent质检任务，核对来源Bot与原始通话上下文。用户勾选问题、选择对应优化任务并点击“同意纳入并全量回归”后，持久化同意人/时间/原始证据，幂等去重，创建新版本任务；上一版全部case与新增问题合并后全量回归，保留旧版本/失败结论，不改正在执行的冻结集。规则版AI巡检问题不进入该集合。
- 交付区提供完整casebank、来源/集合版本清单、逐轮结果、人设Excel及优化报告；详情页可展开验收口径和来源。新增知识标准问、高风险重复稳定性及ASR/TTS/SIP现场验证不能由本轮文本通过替代。
- 服务端能力平台 MCP 配置：环境变量 `AIOPS_CAPABILITY_MCP_URL` / `AIOPS_CAPABILITY_MCP_TOKEN`，或本项目忽略版本管理的 `data/runtime/capability-platform.json`（`url`、`token`，文件权限0600）。凭据不会返回页面或写入skill。MCP失败明确停止人设环节，不静默生成其他领域人设。AO模型代理为 `AIOPS_AO_LLM_PROXY`（默认 `HTTPS_PROXY` 或本机7897，空字符串直连）。
- 关键接口：`GET /api/ao/tasks/:id/cases` 查看来源和版本，`POST /api/ao/regressions` 以 `aoTaskId/sourceTaskId/issueKeys/consent:true` 确认纳入，`POST /api/ao/tasks/:id/retry` 仅继续执行失败的任务。所有接口保持登录校验；不接受客户端提供的虚构问题或黄金答案。回归：`node --test tests/ao-continuous.test.mjs tests/ao-workflow.test.mjs`。

## 星球扫码验证（飞书 SSO 页面内托管）

- 登录工作台后打开 `/aiops/planet/qr`。已有有效星球会话时直接显示验证结果。需要扫码时，后端通过项目依赖 `playwright-core` 启动独立的无头 Google Chrome，打开星球原始登录页，将飞书二维码实时返回当前页面。服务主机需要安装 Google Chrome。
- 用飞书扫码确认后，星球原页处理 SSO 回调。后端使用准备保存的 Cookie 请求星球身份接口，校验成功后以 0600 权限原子替换 `~/.local/share/byai-planet-cli/session.json`。可返回任务页重试。关闭页面、刷新或二维码过期会释放本次扫码浏览器。
- 扫码无需常驻 CDP 9222。生产服务用 Playwright 启动专用 Chrome（仅监听 127.0.0.1，配置目录 data/runtime/chrome），兼容使用 9222 的旧任务。端口已占用时沿用原进程。成功扫码后同步星球登录到项目自有浏览器；其他后台仍需各自登录。可设 AIOPS_BROWSER_WORKER=0 使用自行管理的浏览器。原有本机 Chrome 修复和手动粘贴回调链接入口保留。
- 星球浏览器任务的登录告警使用与 GovAide 相同的 AICRM 应用 `cli_aaea1b9ba8619be0`，以机器人身份投递给三火（使用经 union_id 与企业邮箱核对的 AICRM 应用 open_id）。服务账号需在 lark-cli 中配置此应用。扫码页面直接展示二维码。

## 相似问泛化（xiangshiwen-fanhua 平台化）

「通话记录 zip + botId」之外的第二条批量生成线：为知识库条目按场景规范批量生成相似问。

- **五步流程**：①黑名单（标准问+线上已有+同 bot 历史任务产出+语料，归一化合并）→ ②场景规范（文旅/燃气/医院/社保/反诈/医保/信访/运营商/银行 + 其他，句式配比与俗称双轨按《相似问写作要点指南》）→ ③LLM 分批生成（首批 3 条 KB，失败自动对半拆到单条）→ ④五项断言校验（数量/全局唯一/标点/红线价格证件/区分度，全部本地强制）→ ⑤三件套交付
- **缺口补跑**：未达标条目自动进入补跑轮（最多 2 轮，逐条重试）
- **交付三件套**：Excel（相似问交付+校验报告+任务总览）/ 平台批量导入模板 / 换行文本版
- **纪律**：数量精确到条；全局唯一（黑名单撞车即剔除并计数）；不编造价格/日期/证件（红线拦截）；禁句内英文逗号

## 私有化话术包直优（siyouhua-xunjianyouhua）

面向私有化部署 bot 的「通话记录 zip + botId」一站式巡检与正则优化（参考任务：黔南规则版优化）。六阶段流水线：

1. **通话记录导入**：百应线索导出 zip/xlsx（`通话详情` 列 AI:/ME: 逐轮）流式 SAX 解析，支持 30 万+ 通
2. **话术包导出**：CDP 9222 已登录 `sh.planet.byai.com` 页签抓取（sceneDeploy → sceneNode/list → devDecision/decisionTree dev+prod 双环境 + answerRegexSide 具名侧库）；CDP 不可用时可用本地夹具 `referenceBundle`（cos 后台导出 zip）回退
3. **引擎构建**：decisionNodeBO 递归解析 → 巡检单元（一句固定话术+分支集），树方言 `{0<>N}`、语义分支（labelInfoIds 优先）、acceptBreak=0 节点整节点跳过
4. **全量巡检**（v7 口径）：逐句×分支顺序首中；版本混合通话整通剔除；SYS 句/barge-in 语气词不判定；ok/okDefault/okSemantic/errWrong/errDefault/noBranchHit 六桶
5. **正则优化**：badcase 聚类 → 候选式设计（学库内范本：否定环视族/限量间隔/后向排除，树方言输出）→ 三语料回归（pos 误翻转=0 一票否决 / neg 修复>破坏 / gap 增益>0）→ 同式跨簇去重
6. **四件套交付**：①全量巡检问题表 xlsx（分支命中错误/走默认未命中/可补样本/优化方案汇总/巡检总览）②正则改动汇总 xlsx（分 bot：改动总览/每 bot 明细/验证口径）③巡检报告 md ④修改明细 md

**验收（黔南 bot 2927710，284,598 通）**：可判定 475,919 段，正确率 84.0%，问题簇 437 个，候选式 88 条回归后采纳 5 条（误翻全 0），四件套齐全。任务完成先产出优化建议，由用户勾选后点击提交才写入。

私有化与 SaaS 规则版共用在线巡检问题清单：知识库-未命中、知识库-命中错误、分支-未命中、分支-命中错误。私有化清单位于四件套上方；支持分类查看、搜索、分页、保存勾选与统一提交。提交只处理已选项，写前备份、写后元素级回读，逐条显示成功或失败；刷新、跨页、重启保留选择，中断不自动重放。无可靠方案、回归未通过或定位不唯一的条目显示原因，不提供直接写入。

上传包写入本地开发态副本并提供优化包下载；私有化在线任务写入 dev；SaaS 写入任务的优化副本 bot，取消流水线自动同步。旧版整批同步入口已关闭。四件套保留巡检时的报告快照，后续写入结果以在线清单和 `review-backups/` 提交记录为准。历史任务缺少完整原始问题或知识库快照时会明确提示，重新巡检可补齐。接口：`GET /api/{sy/}tasks/:id/review`、`PUT .../review/selection`、`POST .../review/submit`、`GET .../review/bundle`。回归：`node --test tests/optimization-review.test.mjs`，详见 [发布说明](docs/2026-12-09-rule-review-selection.md)。

## 关键词生成（单句 / 批量）

关键词生成导航统一为“提交入口”和“任务库”，进入后切换单句/批量；提交入口切换保留两种表单的输入、文件与进行中的任务。统一地址为 `/kw/new?mode=single|batch` 和 `/kw/tasks?mode=single|batch`，默认单句；任务库与提交入口互跳保留当前方式。原 `/kw/single`、`/kw/batch` 及各自任务库/详情链接继续兼容，历史工单交付链接仍可打开。回归：`node --test tests/kw-navigation.test.mjs`。


把一句用户问句沉淀成「15 条泛化问句 + 10 条规避案例 + 三段式正则」，交付标准：**泛化 15/15 命中、规避 10/10 不命中**（本地逐条验证）。方法沉淀见技能 `zhengze-shengcheng`（`~/.agents/skills/zhengze-shengcheng/`）。

架构：**LLM 只做语义**（意图/泛化列表/规避列表/词元），**正则由引擎确定性组装**（左环视规避 + 核心词 + 右环视规避，风格对齐 `(?<!(没|不|现))在[呢呀啊的](?!.{0,8}[哪没])`），变体搜索 + 自动修复轮保证验证通过；LLM 不可用时走本地兜底（同管线，来源标记 fallback）。

LLM 配置：provider `byai`，baseURL `https://model.indata.cc/v1`，模型 `deepseek-v4.1-flash`；凭据链 = 环境变量 `BYAI_API_KEY` → 钥匙串 `dsh-llm/BYAI_API_KEY`（密钥不落代码不进日志）。

| 接口 | 说明 |
|---|---|
| `POST /api/kw/tasks` | 单句提交 `{question}`，异步生成 |
| `GET /api/kw/tasks?mode=single&q=` | 任务库列表 |
| `GET /api/kw/tasks/:id` | 任务详情（含 verified 逐条结果） |
| `POST /api/kw/tasks/:id/rerun` | 重跑：带 `{general,negatives,regex}` 按编辑重验；空 body 全量重新生成 |
| `DELETE /api/kw/tasks/:id` | 删除任务 |
| `POST /api/kw/batches` | 批量导入：multipart 文件（.txt/.csv/.xlsx/.jsonl，每行一条）或 `{questions:[...]}`；≤200 条自动串行执行 |
| `GET /api/kw/batches` / `GET /api/kw/batches/:id` | 批次列表 / 详情（含子任务进度） |
| `POST /api/kw/batches/:id/retry-failed` | 重试批次失败项（自动排查换策略，直到收敛才交付） |
| `GET /api/kw/batches/:id/export` | 导出批次结果 xlsx（批次汇总 + 逐条验证明细双表） |

相关模块：`server/gen.mjs`（生成+验证+修复引擎）、`server/llm.mjs`（LLM 适配：超时重试/思考泄漏对策/parseJSONLoose）、`server/kwrunner.mjs`（串行执行器）、`server/qfile.mjs`（问句文件解析）、`server/store.mjs`（kw_tasks/kw_batches 表）。

## 流水线四阶段

1. **话术包导出**：经本机 Chrome（CDP 9222）打开 `https://{botTenant}.cos.byai.com/voice-bot/bot-gui/{bot}/flow/dev`
   （编辑端 iframe 无验证码），抓 `x-bind-token` 后拉取 决策树(主流程+多轮) / 知识库(必须带 categoryIds=1,2,3) / 变量 / TTS 等全量配置。
   要求：本机 Chrome 以调试端口启动并已登录百应后台。
2. **通话取数**：DLC 只读查询（腾讯云凭据取自本机钥匙串，由 data-sanhuo 技能脚本执行）：
   - 外呼 `byai_bigdata.dwd_call_call_instance_sh_di`（一通一行，content 数组）
   - 呼入 `byai_bigdata.dwd_call_byrobotprod_inbound_instance_log_di`（一行一轮，按 `inbound_instance_log_id` 排序，关联实例表补属性）
   - 凭据未录入时任务会明确提示录入命令（不会静默返回空数据）
3. **巡检**（决策树口径）：
   - AI 话术与话术包原文**精确匹配**定位 step（规则版话术写死），真实定位率 ~94%
   - 用户回复跑当前 step 各分支正则 → 命中分支去向 vs AI 下一句实际位置
   - 排除三类正常行为：无判定分支的告知话术、节点内顺序推进、开场白纯接听
   - 百应正则方言：`{0<>N}`→`{0,N}`；变长 lookbehind 由 V8 编译
4. **待优化库**（宁缺毋滥，全部带证据与参考正则，**无纯复核行**——最终由业务复核采纳）：
   - `add` 补词：高频漏判句 → 核心词提取 → 锚定正则 → **回测命中率 ≥40% 才入选**；纯语气词占比 >55% 的组不补
   - `add` 默认分支兜底：纯语气应答被线上过宽规则导航走 → 给默认分支补「语气兜底正则」（双向回测：节点语料守准率 + 本组抓取率）
   - `remove` 弱肯定/纯语气肇事规则：定位到具体规则（如 `^嗯。$`）→ 建议移除并给实义肯定替换写法
   - `modify` 走错定位：宽通配肇事正则给收窄写法；知识库未按意图走给知识点参考正则（本组样本 + 节点语料双向回测）
   - `add` 问题库新增正则：框架外意图（什么/哪位/怎么了…知识库无一匹配）
   - 知识库死条目：按标准问法生成锚定参考正则使其可命中

## 正则库与巡检的关系

巡检取词优先级（与 guizeyouhua 技能一致）：

```
节点本地正则(answerKeywordDef) 有 → 用本地（并叠加 regex_side）
本地无 → 按 answerRegexSide 具名分支逐个取正则库
正则库也无 → 才按分支名退化取同名组
```

平台内置的 67966 正则库与实战巡检所用全局分支库**完全一致**（301 组交集全等，已校验），
同名分组被合并展示，但巡检内部仍按具名分支精确取词。

## 数据来源说明

- 种子正则库/问题库：`work/byai-branch/`（2026-11 抓取的全量，companyId=67966）
- 演示任务通话：`work/byai-calls/dialogue_turns.jsonl` 中 bot 420469（宜昌劝阻-投资理财）的 8000 通
- 演示任务话术包：`work/byai-scripts/bot_420469_bundle.json`

## 已知边界

- `spagent.indata.cc:5173` 参考后台有飞书登录墙，本平台 UI 按其设计规范仿建
  （主色 #2563eb / 底色 #f8fafc / 白卡片 / 侧边栏 / shadcn 风格圆角与徽标）。
- 线上模式需要：Chrome(CDP 9222) 登录百应后台 + 钥匙串 DLC 凭据 + 数据租户 company_id + 话术租户号 botTenant。
- 节点命中轨迹依赖 AI 话术反推（通话记录无节点轨迹字段），系统提示音已排除。

## 当前机器的 Nginx 部署与登录

公网入口为 `http://spagent.indata.cc:5173/aiops/`。Nginx 将 `/aiops/` 和精确路径 `/ga/aiops-entry` 转发至本机 `127.0.0.1:8787`。子路径配置见 `deploy/aiops.nginx.conf`。在监听 5173 的现有 server 块中引入该文件后，运行 `nginx -t && nginx -s reload`。

工作台经 `/ga/auth/feishu` 使用 AICRM 已登记的飞书回调。后端通过生产 GovAide 的 `/ga/api/auth/me` 校验账号与会话，沿用其启用状态和专用报表账号限制。AI Ops 会话使用独立的 HttpOnly Cookie，最长 8 小时。退出工作台或重启进程会清除对应的工作台会话。星球扫码属于 bot 操作授权，仍在工作台登录后使用。

本机采用 macOS 用户 LaunchAgent 托管。首次安装可执行：

```bash
npm ci
npm run build
uv venv --python 3.11 data/runtime/venv
uv pip install --python data/runtime/venv/bin/python -r deploy/requirements.txt
python3 deploy/install-launch-agent.py
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/cc.indata.spagent.aiops.plist"
```

更新代码后运行 `npm run build` 和 `launchctl kickstart -k "gui/$(id -u)/cc.indata.spagent.aiops"`。服务日志位于 `~/Library/Logs/cc.indata.spagent.aiops/`。登录回归使用 `node --test tests/auth.test.mjs`。线上冒烟可检查 `/aiops/login` 返回 200、匿名请求 `/aiops/api/tasks` 返回 401，以及飞书登录后能回到原任务页面。

通过 cc-connect 发布时，按 `AGENTS.md` 使用 `/Users/liupeng/.cc-connect/ai-ops-restart` 完成重启。

工单库的列表、详情及提交成功页均提供“再来一单”，所有状态和历史工单均可使用。先打开可编辑的新单表单，带入需求、租户、Bot、接收人、周期、备注及可用需求附件；附件可取消继承并追加上传，原交付日期已过期时需重选。点击入口不创建工单，提交后由当前登录人重新分析、确认下发，附件独立保存，详情可追溯原单；不复用原单执行、交付或通知状态。原附件不可用时显示文件名并提示重新上传，编辑期间原附件清单变更则要求重新核对。回归：`node --test tests/gd-repeat.test.mjs`。

所有时间区间统一通过开始、结束两个日历选择：工单提交（含“再来一单”）、工单方案基础信息及操作参数、巡检报告、规则版优化、Agent优化、Agent质检、工单分析筛选。取消周期文本框和回看/取数天数输入；规则优化默认近30天，Agent优化/质检默认近7天，均可改选。日期含首尾，支持单日、跨月、跨年；界面约束先后顺序，后端校验真实日期，所选日期完整传到取数SQL与Agent证据流程，不再被默认天数覆盖。历史工单的单月、单日、中文及斜线日期会回填日历；旧API与历史任务仍兼容days，无日期时才按旧口径回退。回归：`node --test tests/calendar.test.mjs tests/dlc-query.test.mjs tests/gd-adapter.test.mjs tests/xj-range.test.mjs`。

三类工单提交页仅用租户ID关联租户，移除租户名称；租户ID为必填正整数编号。话术制作和呼出巡检不显示或要求Bot ID，“再来一单”也不提交这两类隐藏的旧Bot；呼入巡检和话术优化的Bot ID为必填正整数编号，前后端同步校验。话术巡检、话术优化还须显式选择呼入（用户打进来）或呼出（机器人主动拨打），不设置默认方向；选择保存到工单、带入分析和取数操作，“再来一单”同样继承。结构化方向优先于描述或模型猜测，操作参数与工单方向冲突时禁止下发；历史缺少方向的复制单需补选。话术制作也必须选择版本（saas / 私有化）和引擎（agent / 规则版），文本与语音均显示；工单prompt与报告操作仅传递数字租户ID，旧租户名称不参与查询。回归：`node --test tests/gd-selectors.test.mjs tests/gd-routes.test.mjs tests/gd-repeat.test.mjs`。

Agent-demo 生成及工单 prompt 制作接受租户名称、纯ID和“名称（ID）”（支持中英文括号）。有ID时只按ID确定目标，名称仅用于缩小查询范围，避免把括号中的编号当作名称一起搜索。登录/权限异常、接口异常、重名和分页未完成分别提示，不误报租户不存在。回归：`node --test tests/demo-tenant.test.mjs`。

Demo创建后通过星球API绑定已有Bot并自动写入开发态提示词和开场白，不依赖控制台免登及编辑器模拟输入。写前核对租户和唯一Prompt流程、备份原配置，保留其他变体与工具行为，写后回读一致才完成；失败保留Bot与生成内容，点击“重试自动写入”只补写现有Bot。新Demo计划允许工具行返回顺序变化（不忽略工具行为字段），历史计划哈希规则不变。配置备份位于 `data/demo-tasks/<任务ID>/write-backups/`。回归：`node --test tests/demo-write.test.mjs`。

工单库以表格展示编号、创建人、提交时间、类型、制作人、状态、租户id、期望完成日期、需求附件和具体话术需求。创建人取登录账号；历史缺失显示“未记录”。未完成且超过期望完成日期的工单显示“已逾期”（当天不算逾期），已完成、已驳回保留原状态；附件可直接下载，点击编号查看详情及处理工单。

导航栏最下方提供“问题反馈”（`/feedback`），手机端也可从顶部进入。用户仅需选择功能、填写需要优化的地方（最多5000字）；账号与时间自动记录，提交后可在“我的反馈”查看个人记录。反馈持久化至本项目SQLite的`aiops_feedback`表，不发送外部消息。`GET /api/feedback/features`、`GET /api/feedback`、`POST /api/feedback`均须登录；列表限定当前账号，提交身份取服务端会话，重复请求去重。回归：`node --test tests/feedback.test.mjs`。

工单采用“需求分析 → 提交人补料、确认操作范围 → 正式派单与自动执行 → 接收人确认交付 → 提交人验收”的流程。系统从10类操作中分析并推荐执行范围，用户核对建议、补齐材料后一次确认即可保存并下发；9类连接已有自动化，规则版流程制作由接收人提交人工交付；依赖操作等待上游完成后执行。缺少必填信息或材料预检失败不能下发。支持失败重试、退回返工、重新确认范围以及历史版本交付保留。规则优化继续使用问题清单中的独立写入确认。

工单库及详情提供交付物窗口：单份自动成果直接进入对应任务交付页，多流程或多批成果按操作汇集；人工交付展示Bot ID、条目/场景ID、链接与可下载文件，返工历史成果单独保留。接收人可将待执行或失败操作显式转为人工处理，执行中的自动任务不可直接接管；人工交付按操作类型校验，文件和链接可二选一（每项最多20个文件、单个50MB），仍须接收人确认和提交人验收。历史人工工单可补录交付物，关闭前须有交付记录。

“工单中心 → 工单管理 → 工单分析”（`/gd/analytics`）展示人工与自动处理占比、处理方式、操作类型、接收人、状态、创建批次趋势与分页明细，支持创建日期/接收人/类型筛选。工作占比、处理方式与工单状态使用可点击图例的环形饼图；操作类型、接收人和创建日期使用柱状图，支持横向滚动与数值提示，批次明细可展开查看。占比按已完成操作项计算，不等于工时；拆批仅计一项，人工验收、失败/待执行项不计入；返工版本去重，历史未知处理方式不猜测。统计覆盖全部工单，不受工单库500条展示限制。API：`GET /api/gd/analytics`、`GET /api/gd/orders/:id/deliverables`，均须登录。详见[交付与分析改造](docs/2026-12-11-work-order-delivery-analytics.md)。

工单详情将需求理解与系统建议操作放在同一区域，按“一、需求目标；二、建议操作与依据；三、材料与信息流转；四、待补充信息；五、交付与确认流程”展示，关键租户、bot、日期和操作名高亮，缺料提示使用警示色。完整分析依据可展开查看。移除手工添加操作类型入口；不需要的建议可跳过，依赖自动联动，确认下发会一并保存当前修改并使用服务端最新版本校验。旧版未确认且为空的操作方案在重启时重新分析，仍需提交人确认，不会自动派单。prompt关联资料超过现有生成器11000字容量时，操作清单提前提示改选重点摘要附件，保留原件。详见[操作确认改造记录](docs/2026-12-10-work-order-scope-confirmation.md)。

工单补充信息提供“缺什么、怎么填、举例、去填写”的说明，共享租户或bot缺项合并成一次填写；已带入参数折叠，必要字段展开，修改后自动只读检查。确认下发、重新分析、补充上传均自动保存当前修改，“保存草稿”为可选。附件引用兼容数字数组、唯一文件名和匹配的“编号-文件名”，不显示NaN；无法确定的关联及操作依赖问题归为系统问题，已上传材料无需重复提交。XMind主题和备注可直接读取。详见[少填表与补充说明](docs/2026-12-10-work-order-simple-intake.md)。

工单通知显式使用本项目已有的AICRM应用 `cli_aaea1b9ba8619be0`，三火、吉米已分别通过真实机器人消息验证。原应用 `cli_a941fd0dc7795bb3` 返回230013，未更改其可用范围。创建与需求确认提醒发给提交人；正式下发及自动化完成提醒发给接收人；接收人通过后才通知提交人验收；最终验收结果通知双方。消息即时持久化入队，后台每2秒检查，失败按5秒至30分钟退避重试，保存消息ID与错误，已送达事件不重复投递。已登录提交人的稳定账号ID用于权限校验，飞书身份通过同应用open_id或union_id/企业邮箱转换；无法解析时提示补充本人通知身份，不猜测其他用户。工单详情可查看及补发失败通知，附件统一通过需登录的详情链接下载。通知依赖本机 `lark-cli` 的AICRM bot授权、应用可用范围及网络；可用 `AIOPS_FEISHU_PROXY` 配置代理（默认本机7897）。工单AI分析单独支持 `AIOPS_GD_LLM_PROXY`（默认HTTPS_PROXY或本机7897，空字符串直连），不改变其他功能的全局网络设置。详见[工单编排与发布验证](docs/2026-12-09-work-order-orchestration.md)。

报告与 DLC 取数运行时按 `AIOPS_PYTHON` → 项目 `data/runtime/venv` → 旧 `DSH_PYTHON` → `python3` 选择解释器，兼容现有 LaunchAgent。
四类报告和正则种子库随仓库分发；巡检和质检取数优先使用已有 `data-sanhuo`，缺失时使用内置 `qushu-xunjian`，凭据仍来自系统凭据库。
`GET /aiops/api/env/check`（需登录）检查技能、种子、Python 依赖与外部登录/凭据；依赖安装后可运行 `node --test tests/report-runtime.test.mjs`，在临时数据库中用合成输入验证四类报告，不写业务任务。

DLC 的 `DescribeUserInfo(DataAuth)` 清单可能与实际执行权限不一致。2026-12-08 已对三张巡检明细表执行单日 `LIMIT 1` 只读探测并确认成功，表名固定在 `skills/qushu-xunjian/references/config.json` 的 `query.explicit_read_tables`。该配置仅补充项目的本地查询范围；腾讯云仍校验实际权限，已知列权限限制与只读 SQL 检查保留，清单中的相近表名不作为替代数据源。回归检查：`data/runtime/venv/bin/python -B tests/test_dlc_scope.py`。

DLC 任务失败会保留云端 `OutputMessage`；`-1` 不能单独作为瞬时错误的依据。已识别的瞬时服务错误最多退避重试 3 次（1/3/9 秒），SQL、权限、取消及未知错误直接保留原因。SaaS 与 Agent 质检共用 CLI 结果校验，未完成/截断结果不会当作零通话。回归：`data/runtime/venv/bin/python -B tests/test_dlc_retry.py`、`node --test tests/dlc-query.test.mjs`。

质检通知失败独立记录，不推翻已完成的质检结论；当前应用与三火身份映射复用工单通知配置。历史通知阶段失败任务可先用 `data/runtime/venv/bin/python -B deploy/recover-zj-notify.py --task <id>` 核验，再加 `--apply` 恢复结果。恢复前自动备份数据库，并校验通话覆盖、明细/汇总、问题清单和全部 Word 报告；不重新质检、不建群、不补发通知。第二轮复核见 [优化记录](docs/2026-12-09-round2-fixes.md)。

首次部署可以空库启动。SaaS 规则巡检依赖原环境导出的 `data/seed/regexlib.json`，补齐后重启即可导入。巡检报告、Agent 质检及 DLC 取数另需相应执行器和业务凭据。

### 批量跑测后的环境健康与重试策略

访问 `/aiops/env` 可查看运行依赖和按模块划分的缺口。`summary.coreReady` 只代表基础技能/种子/Python 齐全；`summary.ready` 还要求 LLM 凭据、DLC、星球会话、CDP 和 Agent 质检引擎就绪。LLM 只检查是否配置，不以此宣称模型服务可用；星球会话通过账号接口独立校验，不依赖固定 bot 或 Chrome 页签。当前会话格式未提供可信到期时间，页面不估算剩余天数。

管理员可在本机终端运行 `python3 deploy/configure-llm.py` 录入 LLM 密钥（隐藏输入，写入系统钥匙串，service=`dsh-llm`、account=`BYAI_API_KEY`）；环境变量优先，兼容历史反置的钥匙串条目。录入后刷新环境健康页并手动重跑失败任务。Agent 质检引擎 `zhijian-all` 已随项目 `skills/` 分发，也可用 `ZHIJIAN_SKILL_DIR` 指定目录；更新后按 `deploy/requirements.txt` 安装依赖（含知识库解析所需的 pandas），运行 `node --test tests/zj-runtime.test.mjs` 验证内置场景与平台按天报告交付。详情见 [Agent 质检发布验证](docs/2026-12-09-agent-review-release.md)。

关键词任务默认最多尝试 60 次，`KW_MAX_ATTEMPTS` 必须为正整数。自动重试和重启都保留累计次数，failed 不自动复活；用户手动重跑才重置预算。缺失 LLM 凭据或不可恢复的认证/网络错误直接终止，保留最后诊断。手工给定列表的纯本地适配不要求模型密钥。完整复核与未满足的外部条件见 [批量跑测复核记录](docs/2026-12-09-batch-review.md)。回归运行 `node --test tests/*.test.mjs`。

工单提交人的飞书通知身份会按登录账号自动核对并转换，跨应用ID失败后继续union_id／邮箱路径，验证后的映射按账号与通知应用保存，后续工单复用。通知记录区可点击“自动识别并恢复通知”；普通提交人无需填写open_id。权限、授权、网络或未匹配原因分别展示，已保存方案无需重新提交；仅原提交人能恢复自己的通知身份，失败补发不自动确认下发。详见[通知身份修复](docs/2026-12-11-work-order-notification-identity.md)。

工单巡检、Agent质检、SaaS规则优化和Agent优化显式区分呼入、外呼（呼出）。需求中方向明确时自动带入，未明确时保留待确认，不默认外呼、不因无数据自动切表。呼入走实例表与逐轮日志表，外呼走外呼实例表；工单租户、Bot、方向与报告日期传入执行器。巡检报告保存方向和可选Bot范围，缓存严格核对方向/表/Bot/日期/租户及SHA256，报告标题、列表、日志和空数据提示使用相同方向。历史缺方向工单在无执行中任务时可由提交人调整方案并重新确认，保留历史交付物。Agent已有通话模式复用同方向上游质检，或按所选方向及天数取数；完整明细留存，前6通有转写记录仅供设计回归用例，不宣称全量语义质检。详见 [方向取数改造](docs/2026-12-11-call-direction.md)。
