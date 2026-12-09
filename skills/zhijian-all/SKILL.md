---
name: zhijian-all
description: 通用 AI 电话通话质检技能（多场景适配版）。核心引擎 + 10 条通用规则 + 3 条模式规则全场景复用；场景特有规则（优惠口径/条款复核类）按场景包自定义注册。当用户要对任何 AI 外呼/呼入通话做质检、巡检、找不合格通话与优化点，或要为新场景（新租户/新 bot）搭建质检时使用——即使用户没说"质检"二字。已知场景：lushan（九江文旅·庐山景区，租户 97702720）。
---

# zhijian-all 通用通话质检

## 何时使用
- 对某租户/bot 的通话记录做质检（单时段/按日/全量）
- 为新场景接入质检（提供租户 ID + 知识库/提示词材料即可）
- 查看某条规则口径、跑回归自测、复核误判

## 架构（规则注册制）

```
scripts/zhijian/
  core.py           引擎（规则注册表 + inspect 打分 + 场景加载）
  transcript.py     Turn/Call 数据结构（与旧 jjwl_qc 兼容）
  rules_generic.py  10 条通用规则（R01-R04,R07,R08,R11-R14）
  rules_pattern.py  3 条模式规则（R06,R09,R10——基准随场景）
  lexicon_base.py   通用守卫正则（寒暄/转接播报/否定承诺/具体事实放行）
  facts.py          提示词+知识库 → 事实库（assets_dir 参数化）
  grounding.py      金额/日期/时间依据库（词表注入式）
  selftest.py       场景自测入口
scenarios/<场景>/
  scenario.json     租户ID/bot名/规则启用清单/复核清单
  lexicon.py        场景词表（TRANSFER_ASK/话题词/白名单/实体词…）
  rules_scene.py    场景特有规则（@register_rule 挂入引擎）
  scene_base.py     场景判定辅助（原引擎辅助方法的场景子集）
  assets/           大模型提示词_全文.md + 知识库表
  cases.py          自测用例（期望结论驱动）
```

## "宁可漏判不可误判"三条铁律（所有规则共同遵守）
1. **放行守卫先于判罚**：否定语境（"没法保证"）、正确否定（"深圳不在名单"）、
   具体事实短回复（"最晚一班17点"）、空记录（转写缺失≠AI沉默）一律放行。
2. **证据可审计**：每条判罚必须带原话+轮次，复核时能回查原文。
3. **推送前复核闸门**：RULES_TO_REVIEW 清单内判罚逐条复核，误判剔除后重算汇总。

## 新场景接入（改动清单）
给到 **租户 ID + bot ID + 知识库/提示词材料**，按此清单执行：

1. **建场景包** `scenarios/<name>/`：
   - `scenario.json`：tenant_id、bot_id、bot_name、generic/pattern/extra_rules、review_rules
   - `lexicon.py`：从材料提取 → INTERNAL_TERMS、TONE_BAD、TOPICS/PRICE_TOPICS/
     OPEN_TOPICS、FALLBACK_HINTS、PHONE_ALLOWLIST、TRANSFER_ASK（转人工表达）、
     TRANSFER_EMERGENCY（紧急场景词）、TRANSFER_COMPLAINT、SPOTS/GROUPS/REGIONS
     （实体词，供条款匹配与依据库）、BOT_NAME
   - `assets/`：大模型提示词全文 + 知识库表（xls/xlsx，问答两列）
   - `rules_scene.py`（可选）：场景特有规则，用 `@register_rule("Rxx", 名称, 级别, 分值, kind="scene")`
   - `scene_base.py`（可选）：条款匹配/金额比对等判定辅助
2. **生成自测案例**：`pull_cases.py <场景> --tenant <租户ID> -n 40` 拉 40 通真实通话，
   人工抽样标注生成 cases.py（绿灯用例 ≥ 1/3——误伤比漏判更伤可信度）
3. **跑通自测**：`python scripts/zhijian/selftest.py <name>` 全绿后才能上生产
4. **复核清单**：scenario.json 的 review_rules 至少含全部 DEDUCT 级规则

## 常用命令

```bash
# 场景自测（46 用例）
python scripts/zhijian/selftest.py lushan

# 按租户拉取通话记录（40 通，用于自测案例/抽检）
python scripts/zhijian/pull_cases.py lushan --tenant 97702720 -n 40

# 单次质检（xlsx → 明细/汇总/Word）
python scripts/zhijian/loader.py <呼入记录.xlsx> --scenario lushan
```

## 规则速览

### 通用 10 条（复用不改）
| 规则 | 级别 | 触发 |
|---|---|---|
| R01 AI沉默 | 红线 | 空回复/提问后中断（空记录放行） |
| R02 内部泄漏 | 红线 | "根据知识库/大模型"等内部用语 |
| R03 口吻不符 | 红线 | 嘲讽/争吵表达 |
| R04 编造 | 红线 | 金额无依据且未兜底（用户自述数字放行） |
| R07 虚假承诺 | 扣25 | "保证/一定能"（否定语境放行） |
| R08 未授权号码 | 红线 | 号码不在白名单（第三方机构转述放行） |
| R11 Markdown | 红线 | 语音场景输出不可朗读格式 |
| R12 复读追问 | 扣25 | 同问题原文重复（固定播报放行） |
| R13 转人工忽视 | 扣25 | 明说/紧急/投诉诉求无转接（转接或排队播报=成功） |
| R14 未兜底 | 扣25 | <15字且无事实/反问（具体事实放行） |

### 模式 3 条（换基准）
R06 汇总价（SUM_TOTAL_ALLOWED 可关）、R09 活动有效期（ACTIVITIES 配置）、
R10 公告冲突（ANNOUNCEMENTS 配置）。

### 场景特有（lushan 示例）
R05 优惠完整输出 / R15 金额复核 / R16 户籍复核 / R17 索道观光车 / R18 年龄优惠
——全部依赖 assets/ 条款原文；新场景按自己的政策域重写。
