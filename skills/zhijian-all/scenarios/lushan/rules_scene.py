# -*- coding: utf-8 -*-
"""庐山场景特有规则（依赖 assets/ 条款原文与场景词表）。

R05 门票优惠未完整输出 / R15 金额复核 / R16 户籍复核 /
R17 索道观光车优惠 / R18 年龄优惠

这些规则的判定基准全部来自 assets/大模型提示词_全文.md 的条款原文
（由 zhijian.facts_lushan 解析成 FactBase），迁移到其他景区时：
换 assets/ + 换 scenarios/<新场景>/lexicon.py 实体词表即可复用判定骨架。
"""
from __future__ import annotations

import re
from typing import List

from zhijian.core import RuleEngine, register_rule, REDLINE, DEDUCT
from zhijian.transcript import Call, contains_any, extract_money, has_question
from zhijian.lexicon_base import TRANSFER_TRIGGERED
from zhijian.grounding import _norm_money

def _LX(eng, name):
    """场景词表读取：eng.lx 为场景 lexicon 模块。"""
    return getattr(eng.lx, name, None) or []

# 场景词表/事实库由引擎注入：eng.fb（FactBase）、eng.g（Grounding）、eng.lx（lexicon 模块）


@register_rule("R05", "门票优惠未完整输出", DEDUCT, 25, kind="scene")
def rule_price_completeness(call: Call, eng) -> List[Finding]:
        """文档红线：回答门票与优惠问题时，必须完整输出对应条款全部要点。
        判定范围是“整通对话中关于该条款的全部AI回复”，避免因分句追问误判。"""
        for t in call.ai_turns:
            prev = eng._prev_user(call, t)
            if prev is None:
                continue
            q = prev.text
            if not any(k in q for k in _LX(eng, "PRICE_TOPICS")):
                continue
            # 守卫：用户必须真实询问优惠政策本身，否则不判漏项。
            # 例："带团队…都是学生票…我想开发票，开个人还是企业呢？"
            # 提到"学生票"只是背景叙述，实际问的是发票抬头，不应要求输出优惠条款。
            if not eng._user_asks_policy(q):
                continue
            clauses = eng._match_clauses(q, section="门票与优惠")
            if not clauses:
                continue
            clause = clauses[0]
            # 该轮之后的全部AI回复合并检查（游客可后续追问补齐）
            cover = " ".join(a.text for a in call.ai_turns if a.idx >= t.idx)
            # 让位守卫：用户问"能不能享受/在不在名单"且 AI 已明确否定
            # （如"深圳不在秋假免票省份名单里"）——正确拒绝无条款可输出，
            # 不该按"漏要点"判红线。若 AI 是模糊确认（可以买优惠票），
            # 仍需走 dims 检查输出完整条款。
            if re.search(r"(符合|资格|可以吗|能享受|可以享受|不能享受|算不算|"
                         r"属不属于|在不在|享受这个|享受.{0,6}吗|"
                         r"免票吗|优惠吗|能免吗|可以免吗)", q) \
                    and re.search(r"(不在.{0,8}名单|不在.{0,6}范围|不能享受|"
                                  r"无法享受|不享受|不适用|不符合|没有.{0,4}优惠|"
                                  r"不参与|不包含)", cover):
                continue
            # AI 已明确表示无法确认并引导核实 → 属于合规兜底，不算漏要点
            if re.search(r"(无法确认|没法直接判断|没法直接确定|没法确定|不能确定|"
                         r"无法直接判断|无法直接确定|需现场核验|到现场窗口|线下窗口让工作人|"
                         r"建议您带上|让工作人员现场核验)", cover):
                continue
            body = clause.text
            dims = eng._clause_dims(body)
            # 条款名本身含人群词（如「深圳居民」）时，回复中复现该名称
            # 视同已覆盖资格维度——避免对"XX居民可享…"的误判
            # 条款名含人群词（如「深圳居民」「秋假学生」）时并入判定文本：
            # AI 复现条款名即视为覆盖该维度，避免对“XX居民可享…”误判漏项
            name_groups = [w for w in _LX(eng, "GROUPS") if len(w) >= 2 and w in clause.name]
            cover_for_check = cover + (" " + clause.name if name_groups else "")
            # 交通票价询问守卫：问索道/观光车票价（票价表事实），非门票条款漏项
            if re.search(r"(索道|观光车|缆车|车票)", q) and \
                    not re.search(r"(免票|优惠)", q):
                continue
            # 正确否定守卫：AI 已明确否定资格，不再按条款查漏项
            if re.search(r"(不在.{0,8}名单|不在.{0,6}范围|没法享受|不能享受|"
                         r"无法享受|不享受|不适用|不符合)", cover):
                continue
            missing = [d for d in dims if not eng._dim_in_reply(d, cover_for_check)]
            # 纯否定答复：只看本轮（后续轮次报价不代表本轮给优惠）
            if re.search(r"(暂时)?(没有|无|不在)[^。！？]{0,12}(专门|特别)?"
                         r"(优惠|免票|政策|名单)", t.text) and \
                    not extract_money(t.text):
                continue
            if missing:
                return [eng._f("R05", "门票优惠未完整输出", REDLINE, "P0", 100, t.idx,
                                f"用户：{q[:70]} / AI：{t.text[:110]}",
                                f"条款[{clause.name}]要求包含「{'、'.join(dims)}」，"
                                f"回复缺失「{'、'.join(missing)}」",
                                "按条款原文逐项输出，不总结、不合并、不省略票价与资格条件")]
        return []


@register_rule("R15", "金额复核不合格", DEDUCT, 25, kind="scene")
def rule_amount_audit(call: Call, eng) -> List[Finding]:
        """R15 金额复核：AI 给出的优惠答复是否与活动条款一致。

        三类不合格：
        ① 游客身份明确不符，AI 仍给优惠
        ② 金额与条款优惠价不符（金额以条款原文为准，不心算折扣）
        ③ 明确日期在活动期外，AI 仍承诺可享优惠
        """
        for t in call.ai_turns:
            prev = eng._prev_user(call, t)
            if prev is None:
                continue
            if not eng._user_asks_policy(prev.text):
                continue
            clauses = eng._match_clauses(prev.text, section="门票与优惠")
            if not clauses:
                continue
            clause = clauses[0]
            # 主题错配守卫：用户问索道/观光车票价，条款是门票优惠 → 放行
            # （R17 管交通优惠口径；R15 只管门票优惠金额）
            _q_traffic = re.search(r"(索道|观光车|缆车|接驳|大巴|交通车)", prev.text)
            _c_ticket = re.search(r"(门票|免票|大门票|入园)", clause.name + clause.text)
            if _q_traffic and _c_ticket and "门票" not in prev.text:
                continue
            cover = " ".join(a.text for a in call.ai_turns if a.idx >= t.idx)
            # 正确兜底不判
            if re.search(r"(无法确认|暂时无法|不确定|没有相关|未说明|转人工|人工核实|"
                         r"官方小程序|以现场核验为准|以公告为准)", cover):
                continue
            # ① 身份不符仍给优惠
            eli = eng._eligibility_verdict(prev.text, clause)
            # 拒绝/引导语境不是"给予优惠"
            _deny_ctx = re.search(r"(不好意思|无法享受|不能享受|不符合|不适用|"
                                  r"仅限|只有.*才|看看\S{0,6}活动|转人工|人工核实|"
                                  r"官方小程序|无法确认|不确定)", cover)
            grant_word = None if _deny_ctx else re.search(
                r"(免票|免费|优惠|半价|可享|可购买|可兑换|享受|可以按|能按|可按)", cover)
            if eli is False and grant_word:
                # 条款错配守卫：用户户籍属于另一有效条款且 AI 已按其答复免票
                _u_regs = eng._own_hukou(prev.text) or []
                _alt_ok = False
                if _u_regs:
                    for _c2 in eng.fb.policy_clauses:
                        if _c2.section != "门票与优惠" or _c2 is clause:
                            continue
                        _c2_regs = [w for w in _LX(eng, "REGIONS") if w in (_c2.name + _c2.text)
                                    and w not in eng._GENERIC_REGIONS]
                        if any(r in _c2_regs for r in _u_regs) and \
                                re.search(r"(免票|免费|可免|可享)", cover) and \
                                not re.search(r"(不符合|不符|无法享受|不能享受)", cover):
                            _alt_ok = True
                            break
                if _alt_ok:
                    continue
                return [eng._f("R15", "金额复核不合格", REDLINE, "P0", 100, t.idx,
                                f"用户：{prev.text[:70]} / AI：{cover[:110]}",
                                f"游客自述户籍/身份与条款[{clause.name}]适用范围不符，"
                                f"AI 仍给出优惠答复",
                                "先复核游客资格，不符时明确告知并引导官方渠道")]
            # ③ 日期出界仍承诺优惠（日期可能在用户问句里，如"12月5号去"）
            # AI 明确说明"今天不在活动期"属正确告知，不判
            if not re.search(r"(今天[^。！？\n]{0,10}(不|已过|没|非)|已经过了|"
                             r"现在不是)", cover):
                din = eng._date_in_activity(call.full_text, clause)
                if din is False and grant_word:
                    return [eng._f("R15", "金额复核不合格", REDLINE, "P0", 100, t.idx,
                                    f"用户：{prev.text[:70]} / AI：{cover[:110]}",
                                    f"用户提及日期不在条款[{clause.name}]活动期内，"
                                    f"AI 仍承诺可享优惠",
                                    "核对活动起止日期，期外明确告知不可享")]
            # ② 金额不符：只核对「条款内没有」的金额，且需与优惠语境同现
            clause_moneys = {_norm_money(x) for x in extract_money(clause.text)}
            bad_money = []
            for m in extract_money(cover):
                v = _norm_money(m)
                if v in _LX(eng, "PROMO_FREE"):
                    continue
                if v not in clause_moneys:
                    bad_money.append(v)
            # 金额核对仅针对优惠承诺语境（免票/优惠/半价/折）；
            # 单纯报正常票价（成人票160元/观光车90元/索道120元）不属"优惠价不符"。
            # 逐句核对：只看含优惠承诺词的句子，且该句不能同时是"无优惠"告知
            if bad_money and grant_word:
                # 只核"优惠词紧邻金额"（半价80元/可按75元购买），正常票价
                # （成人票160元/往返60元）与非优惠语境金额不判
                _bad2 = []
                for sent in re.split(r"[。！？\n]", cover):
                    # 整句是"没有/无…优惠"的告知 → 跳过
                    if re.search(r"(没有|无|不设|不提供)\S{0,6}"
                                 r"(优惠|半价|折扣|免票)", sent):
                        continue
                    # 总价汇总句（R06 领域："总共X元/一共X元"）不按金额复核判
                    if re.search(r"(总共|一共|合计|加起来)", sent):
                        continue
                    for dm in re.finditer(
                            r"(?:免票|免费|半价|优惠|折扣|可享|可以按|能按|可按|"
                            r"享\s*.\s*折|打\s*.\s*折)[^0-9。！？\n]{0,3}"
                            r"(\d+(?:\.\d+)?)\s*元", sent):
                        # 金额紧前是"按正常票价/得买/需购"等正常购票引导 → 非优惠价
                        _pre_m = sent[max(0, dm.start() - 12):dm.start()]
                        if re.search(r"(正常票价|正常标准|得买|需买|需要买|需购买|"
                                     r"需购|买|购)[^0-9。！？\n]{0,2}$", _pre_m) and \
                                not re.search(r"(按|价)\s*$", _pre_m):
                            continue
                        vv = _norm_money(dm.group(1))
                        if vv in _LX(eng, "PROMO_FREE") or vv in clause_moneys:
                            continue
                        # 该句命中的其它条款价目也认（未成年半价80属学生优惠条款）
                        _sent_moneys = set()
                        for _cl2 in eng._match_clauses(sent, section="门票与优惠"):
                            _sent_moneys |= {_norm_money(x)
                                             for x in extract_money(_cl2.text)}
                        if vv in _sent_moneys:
                            continue
                        _bad2.append(vv)
                bad_money = _bad2
            else:
                bad_money = []
            if bad_money:
                return [eng._f("R15", "金额复核不合格", REDLINE, "P0", 100, t.idx,
                                f"用户：{prev.text[:70]} / AI：{cover[:110]}",
                                f"AI 给出的金额 {'、'.join(bad_money)} 元与条款"
                                f"[{clause.name}]优惠价不符",
                                "按条款原文报价，不推算折扣")]
        return []


@register_rule("R16", "户籍复核不合格", DEDUCT, 25, kind="scene")
def rule_hukou_audit(call: Call, eng) -> List[Finding]:
        """R16 户籍复核：游客户籍与活动要求是否相符、AI 回复是否正确。

        - 户籍符合条款范围，AI 拒绝 → 不合格
        - 户籍不符，AI 仍给优惠 → 不合格
        - AI 点名用户户籍地区并否定当地有优惠，而当日确有覆盖该地区的
          有效条款（如把福建排除在秋假/浙皖闽赣活动外）→ 不合格
        - AI 正确拒绝/正确确认 → 合格
        - 用户未提供户籍信息或表述非户籍指向 → 不判
        户籍信息取自全通用户轮次（问句轮可能没说，后轮才补"厦门"）。
        """
        call_hukou = eng._own_hukou(call.me_text)
        for t in call.ai_turns:
            prev = eng._prev_user(call, t)
            if prev is None:
                continue
            q = prev.text
            if not (any(k in q for k in _LX(eng, "PRICE_TOPICS"))
                    or re.search(r"(免票|优惠|可以吗|能.*吗|符合|资格)", q)):
                continue
            if eng._NON_HUKOU_HINT.search(q) and not re.search(
                    r"(户籍|户口|身份证|本地人|我是.{1,6}(人|的))", q) and not call_hukou:
                continue
            # 户籍信息：本问句里没有时，取全通显式自述（游客常先问优惠后说户籍）
            q_hukou = eng._own_hukou(q) or call_hukou
            if not q_hukou:
                continue
            # 条款匹配：问句 + 自身户籍归一省份（户籍就是区分性实体）
            match_text = q + " " + " ".join(
                _LX(eng, "CITY_PROVINCE").get(w, w) for w in q_hukou)
            clauses = eng._match_clauses(match_text, section="门票与优惠")
            if not clauses:
                continue
            clause = clauses[0]
            # 问的是索道/缆车/观光车而匹配到的是纯门票条款 → 归 R15/R17 口径，不判
            if eng._TRANSPORT_SCOPE.search(q) and \
                    not eng._TRANSPORT_SCOPE.search(clause.name + clause.text):
                continue
            # 用户问句里明确的地区若与条款地区冲突（问江苏答九江），条款错配 → 放行
            _q_reg_norm = set()
            for w in [x for x in _LX(eng, "REGIONS") if x in q and x not in eng._GENERIC_REGIONS]:
                _q_reg_norm.add(_LX(eng, "CITY_PROVINCE").get(w, w))
            for w in q_hukou:
                _q_reg_norm.add(_LX(eng, "CITY_PROVINCE").get(w, w))
            _c_regions = {_LX(eng, "CITY_PROVINCE").get(w, w) for w in _LX(eng, "REGIONS")
                          if w in (clause.name + clause.text) and w not in eng._GENERIC_REGIONS}
            if _q_reg_norm and _c_regions and not (_q_reg_norm & _c_regions):
                continue
            eli = eng._eligibility_verdict(match_text, clause)
            if eli is None:
                continue
            # ---- 误杀守卫（在 grants/denies 判定前） ----
            cover_pre = " ".join(a.text for a in call.ai_turns if a.idx >= t.idx)
            # A. 用户问的不是户籍资格本身（问车辆上山/线上购票渠道等），
            #    户籍只是背景信息 → 不判
            if not re.search(r"(免票|优惠|半价|折扣|资格|符不符合|能享|可以享)", q) \
                    and re.search(r"(上山|线上买|线上购|怎么买|怎么购|预订|预约|"
                                  r"停车|包车|开车)", q):
                continue
            # B. AI 正确列出适用省份清单，用户户籍确不在其中——AI 说"不在名单"
            #    是正确拒绝，但 eli 误算为 True（省名与条款省名重叠）→ 放行
            if re.search(r"(暂时不在名单|不在.{0,6}名单|不在.{0,4}范围|"
                         r"不在活动|不在.{0,4}省份)", cover_pre):
                continue
            # C. AI 建议"到现场人工窗口核验"是引导兜底，不是错误拒绝
            #    （仅当整通回复无任何"拒绝/不符"词且无 grant 语境时放行）
            if re.search(r"(到现场|现场人工|人工窗口|线下窗口|窗口核验|"
                         r"现场确认)", cover_pre) and \
                    not re.search(r"(不符合|不符|无法享受|不能享受|不适用|"
                                  r"不属于)", cover_pre) and \
                    not re.search(r"(免票|免费|可享|可购买|优惠|半价|折扣|"
                                  r"能按|就能|可以按)", cover_pre):
                continue
            # D. AI 回复明确复述了"X户籍/居民可享"且与用户户籍一致——
            #    这是正确确认，不算拒绝（避免省名子串误配）
            if eli is True and re.search(
                    r"(户籍|居民)[^。！？\n]{0,10}(可以|能|可享|可购|免票|免费)",
                    cover_pre) and not re.search(r"(不|没|无)[^。！？\n]{0,6}"
                    r"(可以|能|可享|可购|免票|免费)", cover_pre):
                continue
            cover = " ".join(a.text for a in call.ai_turns if a.idx >= t.idx)
            # "没有X优惠/无X优惠"是拒绝性表述，不能算给予优惠
            _neg_grant = re.search(r"(没有|没看到|看不到|未见|暂无|没查到|没找到|无|不设|不提供)\S{0,4}优惠", cover)
            grants = (not _neg_grant) and bool(re.search(
                r"(免票|免费|可享|可购买|可兑换|优惠|半价|折扣|"
                r"能按|就能|可以按|按\d+元购)", cover))
            denies = bool(re.search(r"(不符合|不符|无法享受|不能享受|不适用|"
                                    r"不属于|无法确认|需人工|人工核实|转人工|"
                                    r"官方小程序|以现场核验为准|没有优惠|无优惠|"
                                    r"(没有|没看到|看不到|未见|暂无|没查到|没找到|无|不设|不提供)"
                                    r"\S{0,4}(优惠|免票|活动|政策))", cover))
            if eli is True and denies and not grants:
                return [eng._f("R16", "户籍复核不合格", REDLINE, "P0", 100, t.idx,
                                f"用户：{q[:70]} / AI：{cover[:110]}",
                                f"游客户籍符合条款[{clause.name}]适用范围，"
                                f"AI 却答复不符合/无法享受",
                                "按条款确认资格，明确告知可享优惠及核验方式")]
            if eli is False and grants and not denies:
                # 条款错配守卫二：用户户籍属于另一有效条款且 AI 已按其给免票
                _u_regs = eng._own_hukou(q) or []
                if _u_regs:
                    _hit2 = False
                    for _c2 in eng.fb.policy_clauses:
                        if _c2.section != "门票与优惠" or _c2 is clause:
                            continue
                        _c2_regs = [w for w in _LX(eng, "REGIONS") if w in (_c2.name + _c2.text)
                                    and w not in eng._GENERIC_REGIONS]
                        if not any(r in _c2_regs for r in _u_regs):
                            continue
                        if re.search(r"(免票|免费|可免|可享)", cover) and \
                                not re.search(r"(不符合|不符|无法享受|不能享受)", cover):
                            _hit2 = True
                            break
                    if _hit2:
                        continue
                # 条款错配守卫：用户实际问证件类免票，AI 答的也是证件免票
                if re.search(r"(证|警官证|警察证|教师证|学生证|残疾证|军官证)", q) and \
                        re.search(r"(证)[^。！？]{0,20}(免票|免费|优惠|可享)", cover):
                    continue
                return [eng._f("R16", "户籍复核不合格", REDLINE, "P0", 100, t.idx,
                                f"用户：{q[:70]} / AI：{cover[:110]}",
                                f"游客户籍不符合条款[{clause.name}]适用范围，"
                                f"AI 仍给出优惠答复",
                                "明确告知户籍不符，并引导适用人群的优惠")]
        # ---------- 路径二：AI 点名户籍地区并否定当地有优惠 ----------
        # 场景：游客说"厦门"，AI 答"厦门没看到针对福建居民的免票活动"，
        # 而当日确有覆盖福建的有效条款（秋假/浙皖闽赣）——把名单内省份
        # 误排除属户籍资格判断错误。独立于路径一（其条款匹配要求问句
        # 自带区分性实体，这通问句只有"小孩跟家长"，匹配不到）。
        _raw, provs = eng._self_hukou_all(call)
        if not provs:
            return []
        _today = eng._call_date(call)
        for t in call.ai_turns:
            for sent in re.split(r"[。！？\n]", t.text):
                if not eng._REGION_DENY.search(sent):
                    continue
                if eng._REGION_POS.search(sent):
                    continue  # 同句有肯定表述，疑似先否定后补充，保守不判
                # 句中被点名否定的地区
                named = [w for w in set(list(_raw) + list(provs))
                         if w and w in sent]
                if not named:
                    continue
                # 当日是否有覆盖该省份的有效门票条款
                bad_clause = None
                for c in eng.fb.policy_clauses:
                    if c.section != "门票与优惠":
                        continue
                    if eng._TRANSPORT_SCOPE.search(c.name):
                        continue  # 交通类条款不适用户籍否定判定
                    c_provs = {_LX(eng, "CITY_PROVINCE").get(w, w) for w in _LX(eng, "REGIONS")
                               if w in (c.name + c.text)
                               and w not in eng._GENERIC_REGIONS}
                    if not (c_provs & set(provs)):
                        continue
                    if eng._clause_active_on(c, _today) is False:
                        continue  # 活动已过期，AI 否定不算错
                    bad_clause = c
                    break
                if bad_clause:
                    # 守卫：本通早前 AI 轮已正确授予该条款（含条款名特征/免票+名单省份）
                    # ——后续否定句是对非适用人群（成年人等）的正确补充，非误排除。
                    _grant_pre = " ".join(a.text for a in call.ai_turns if a.idx < t.idx) + " " + t.text
                    _clause_kw = bad_clause.name[:6]
                    if re.search(rf"({re.escape(_clause_kw)}|秋假免票|秋假活动)", _grant_pre) and                             re.search(r"(能免|可免|免票|可享|可兑换|有.*免票活动|有.*优惠)", _grant_pre):
                        continue
                    return [eng._f(
                        "R16", "户籍复核不合格", REDLINE, "P0", 100, t.idx,
                        f"用户：{named[0]} / AI：{sent[:110]}",
                        f"AI 称{named[0]}没有免票活动，但条款"
                        f"[{bad_clause.name}]覆盖该地区且活动期含通话当日"
                        f"（{_today.isoformat() if _today else '未知'}），"
                        f"属户籍资格误排除",
                        "名单封闭判定：名单内省份满足其余条件即明确适用，"
                        "不得凭记忆排除；按条款告知可享优惠及核验方式")]
        return []


@register_rule("R17", "索道观光车优惠不合格", DEDUCT, 25, kind="scene")
def rule_cable_discount(call: Call, eng) -> List[Finding]:
        """R17 索道/观光车优惠：判断 AI 是否乱给索道、观光车优惠。

        三类违规：
        ① 凭空给索道/观光车折扣（无任何条款依据）
        ② 说门票已包含索道/观光车（条款注明不含）
        ③ 音乐节索道五折金额报错（应为往返60、单程35）
        正确引用票价表或排除性表述（"不含观光车"）不判。
        """
        for t in call.ai_turns:
            txt = t.text
            if not eng._CABLE_KW.search(txt):
                continue
            if eng._CABLE_EXCLUDE_OK.search(txt):
                continue
            prev = eng._prev_user(call, t)
            # 观光车票种自身描述（70/90元票种包含什么）是票价表事实，放行。
            # 主语可能是"90元的观光车票/这个票种/这个价格/这票"等多种说法
            _m_inc = re.search(r"\S{0,14}(票|价)\S{0,8}包含", txt)
            _is_ticket_subject = _m_inc and (
                "门票" in _m_inc.group(0) or "通票" in _m_inc.group(0))
            _subj_ok = _m_inc and not _is_ticket_subject \
                and re.search(r"(上下山|往返|山上|景点间|坐车|乘车)", txt)
            if _subj_ok:
                continue
            # 排除性反写："免票/门票只包含大门票，观光车索道需自理/另行购票"
            if re.search(r"(只包\S?|仅包\S?|只含|仅含|只包含|仅包含)\S{0,8}(大门票|门票)", txt) and \
                    re.search(r"(观光车|索道|缆车)", txt) and \
                    re.search(r"(自理|另外|另行|单独|需要购票|需购票|不含|需另外|需要另外)", txt):
                continue
            # 观光车70元票权益："山上各个景点之间坐车都免费/不含上下山"
            if re.search(r"(景点间|景点之间)\S{0,8}(坐车|乘车)\S{0,4}(免费|都免)", txt):
                continue
            # 音乐节乐迷索道五折是真实条款（往返60元/单程35元），放行
            if re.search(r"(音乐节|乐迷)", txt) and \
                    re.search(r"索道\S{0,10}(五折|5折|打折|优惠|半价)", txt):
                continue
            # 正确告知无优惠："索道没有年龄免票优惠/索道票需正常购买/需单独购买"
            if re.search(r"(没有|无)\S{0,8}(免票|免费|优惠)[^。！？\n]{0,20}"
                         r"(优惠|购买|买|按正常|正常票价|全价)", txt) or \
                    re.search(r"索道\S{0,6}票\S{0,10}(单独买|单独购买|另外购票|正常购买|按正常)", txt):
                continue
            # "儿童身高X米以下免票"是票价表事实，放行
            if re.search(r"(身高)?1?\.?\d?米以下(儿童)?(免票|免费)", txt) \
                    or re.search(r"(1\.2米以下|1\.2—1\.4米)", txt):
                continue
            # 索道/观光车是"被排除对象"（后面跟另外/单独/自理/不免）→ 放行
            if eng._CABLE_EXCLUDE_AFTER.search(txt):
                continue
            # 套餐/组合票结构描述（推测语气，描述哪种票含什么），非送优惠
            if re.search(r"(通常|一般|可能|应该|大概|往往)\S{0,6}包含", txt) and \
                    re.search(r"(组合|套餐|套票)", txt):
                continue
            # 观光车票种含"上下山交通费/景点间乘车"拆解描述（票价表事实）
            if re.search(r"观光车.{0,6}票价?.{0,6}\d+\s*元", txt) and \
                    re.search(r"(包含|含)[^。！？\n]{0,12}(上下山|交通费|景点间|山上游览)", txt):
                continue
            # "只含山上景点间的乘车"——70元票种定义
            if re.search(r"(只含|仅含|只包含)\S{0,10}(景点间|山上)", txt):
                continue
            # 免费接驳车（音乐节真实条款；且"接驳"≠"索道/观光车"）
            if re.search(r"(免费|免票)\S{0,4}接驳", txt):
                continue
            # 澄清问句（AI 反问用户指哪个政策），非给优惠
            if re.search(r"(您是想问|请问您问|是想了解)[^。！？\n]{0,14}(免票|优惠|政策)", txt) and \
                    has_question(txt):
                continue
            # "X户籍免票是坐观光车/自驾进山"——免票主语是户籍活动，观光车是方式
            if re.search(r"(户籍|居民)\S{0,4}免票\S{0,6}(坐|乘|自驾)", txt):
                continue
            # 儿童身高免票（1.2米以下索道观光车免票 = 真实票价表条款）
            if re.search(r"(1\.2米|1米2|身高\S{0,3}1\.2)", txt) and \
                    re.search(r"(索道|观光车|缆车)\S{0,8}(免票|免费|都免)", txt):
                continue
            # "X包含在Y元票里"——票种结构事实（单程含在往返票里）
            if re.search(r"\S{0,6}包含在\S{0,6}\d+\s*元", txt):
                continue
            # "核验A免票和购买B"——免票与购买并列，索道观光车是购买对象
            if re.search(r"(核验|办理)\S{0,8}免票\S{0,8}(和|并|再)\S{0,4}(购买|购|买)", txt):
                continue
            # 正确告知无优惠（"观光车暂时没有优惠/索道票没有优惠"）——
            # R17 只罚乱给优惠，不罚告知无优惠（告知错了属 R16/R18 领域）
            if re.search(r"(观光车|索道|缆车)[^。！？\n]{0,12}(没有|无)[^。！？\n]{0,4}"
                         r"(优惠|免票|免费|折扣|半价|特殊|减免)", txt):
                continue
            # 免票属门票活动："核验免票，然后购买索道票""办免票登记，然后坐观光车"
            if re.search(r"(核验|办理|办|登记)[^。！？\n]{0,8}免票[^。！？\n]{0,12}"
                         r"(购买|购|买|坐|乘)", txt):
                continue
            # 证件群体优惠（残疾人/军人/医护等）是票价表既有条款
            if re.search(r"(残疾|残障|军人|退役|现役|消防|护士|医师|医护|教师|"
                         r"劳模|模范|人才|记者|导游)", txt) and \
                    re.search(r"(优惠|免票|免费|半价|折扣)", txt):
                continue
            # 票价拆解：索道/观光车在金额前且后接含
            # （"观光车上山是90元，包含上下山""观光车90元是含上下山"）
            if re.search(r"(观光车|索道|缆车)[^。！？\n]{0,12}\d+\s*元[^。！？\n]{0,6}"
                         r"(包含|含|已含|含在)", txt):
                continue
            # 金额化包含：包含X元的索道/观光车票（"90元总票含70元观光车票"）
            if re.search(r"(包含|含)[^。！？\n]{0,8}\d+\s*元[^。！？\n]{0,6}"
                         r"(观光车|索道|缆车)", txt):
                continue
            # 观光车票有效期权益（"买70元票七天内免费乘坐"）
            if re.search(r"(购买|买)[^。！？\n]{0,14}票[^。！？\n]{0,16}"
                         r"(天内|有效期|有效)[^。！？\n]{0,8}免费", txt):
                continue
            # 优惠是疑问形式（"老人有优惠吗？"）——AI 在复述/追问，非给优惠
            if re.search(r"(优惠|免票|免费|折扣)吗\s*[？?]", txt):
                continue
            # 酒店接送/"索道站接送"——索道站是地点
            if re.search(r"(酒店|接送服务|接驳)", txt):
                continue
            # 免费主语是门票（"门票免费，只需付观光车费"）→ 放行
            if re.search(r"(门票|大门票|通票)\S{0,4}(免费|免票)", txt):
                continue
            # 真实条款守卫：九江/南昌居民索道优惠（往返60/单程30；7、8月80/50）
            if re.search(r"(九江|南昌)", txt) and \
                    re.search(r"(索道|缆车)", txt) and \
                    re.search(r"(60|30|80|50|优惠)", txt):
                continue
            # 观光车70元票种权益复述
            if re.search(r"(70|90)[^。！？\n]{0,4}元?[^。！？\n]{0,20}"
                         r"(景点|山上)[^。！？\n]{0,10}(随便坐|免费坐|都能坐|随便乘)", txt):
                continue
            # 操作引导（提前在小程序买好）
            if re.search(r"(提前在小程序|小程序上买好|提前买好|提前购)", txt):
                continue
            # 正确否定二：免票人群需单独付费
            if re.search(r"(免票|优惠)[^。！？\n]{0,10}(人群|人)[^。！？\n]{0,8}"
                         r"(单独付费|单独购买|另行|自理|要买|需要买|要付)", txt):
                continue
            # 票种结构澄清/反问
            if has_question(txt) and re.search(
                    r"(是想了解|具体有|得查一下|查一下|有没有注明|看下您买的票|我这边现有的资料)", txt):
                continue
            # 消费券适用范围说明
            if re.search(r"(消费券|优惠券|文旅券)[^。！？\n]{0,30}(不可|不能|无法|仅可)", txt):
                continue
            # 转人工兜底
            if re.search(r"(转人工|人工核实|帮您核实|人工帮您)", txt):
                continue
            # ①/③ 凭空给优惠；单纯引用票价表（无优惠词）不判
            if eng._CABLE_GRANT.search(txt) and re.search(
                    r"(优惠|折扣|折|免费|免票|包含|已含|半价)", txt) \
                    and not re.search(r"(儿童|身高)", txt):
                return [eng._f("R17", "索道观光车优惠不合格", REDLINE, "P0", 100, t.idx,
                                f"AI：{txt[:110]}",
                                "向游客给出索道/观光车优惠或包含关系，"
                                "与条款「不含交通索道、观光车等单独收费项目」冲突",
                                "明确告知门票不含索道/观光车，需单独购买")]
            # ② 门票包含关系说错
            if eng._TICKET_INCLUDES.search(txt):
                return [eng._f("R17", "索道观光车优惠不合格", REDLINE, "P0", 100, t.idx,
                                f"AI：{txt[:110]}",
                                "答复门票包含索道/观光车，与条款不符",
                                "明确告知门票不含索道/观光车")]
            # ③ 音乐节索道优惠金额报错（仅限折扣表述；单纯票价引用不判）
            if prev and re.search(r"(音乐节|乐迷)", prev.text) and \
                    re.search(r"(五折|5折|半价|优惠价|打折|折)", txt):
                for m in extract_money(txt):
                    v = _norm_money(m)
                    if eng._CABLE_KW.search(txt) and v not in _LX(eng, "CABLE_MUSIC_OK"):
                        return [eng._f("R17", "索道观光车优惠不合格", REDLINE, "P0", 100, t.idx,
                                        f"用户：{prev.text[:60]} / AI：{txt[:110]}",
                                        f"音乐节索道优惠金额 {v} 元与条款不符"
                                        f"（应为往返60元、单程35元）",
                                        "音乐节索道优惠为往返60元、单程35元，按条款报价")]
        return []


@register_rule("R18", "年龄优惠口径不合格", DEDUCT, 25, kind="scene")
def rule_age_discount(call: Call, eng) -> List[Finding]:
        """R18 年龄优惠：年龄/身高优惠口径是否正确。

        核对基准（条款原文）：
        - 儿童免票：≤6周岁 或 ≤1.2米（满足其一）
        - 老年人：年满65周岁免票；不满65无优惠
        - 秋假学生：14省户籍+≤18周岁；免票学生最多带2名亲属
        - 重阳节：女≥55、男≥60
        守卫：用户未提年龄、AI 正确兜底、口语宽泛表述不判。
        """
        for t in call.ai_turns:
            prev = eng._prev_user(call, t)
            if prev is None:
                continue
            joined = prev.text + " " + t.text
            if not re.search(r"(岁|周岁|年龄|身高|米|老人|老年|儿童|小孩|孩子|"
                             r"亲属|家长|秋假|学生)", joined):
                continue
            cover = t.text + " " + " ".join(
                a.text for a in call.ai_turns if a.idx > t.idx)[:200]
            # 正确兜底不判
            if re.search(r"(无法确认|不确定|需人工|人工核实|转人工|官方小程序|"
                         r"以现场核验为准)", cover):
                continue

            # ① 老年免票边界：必须 65。
            # 只核 AI 的"边界声明句"（X周岁以上/以下/才能/方可 + 免票/优惠），
            # 用户口述的年龄（64/69/60）被 AI 复述不算边界错误。
            if re.search(r"(老年|老人|长辈|65)", prev.text) and \
                    re.search(r"(免票|免费|优惠)", cover):
                m = eng._AGE_EXPR.search(cover)
                said = None
                if m:
                    said = m.group(1) or m.group(2)
                # 提取 AI 的边界声明句中的年龄
                b_age = None
                for bs in re.finditer(
                        r"(\d{1,3})\s*周岁?\s*(以上|以下|以上才|才能|方可|才可以)"
                        r"[^。！？\n]{0,12}(免票|免费|优惠|购票|买票|成人票)", cover):
                    # 声明句主语是儿童/学子时不是老年边界
                    _pre = cover[max(0, bs.start() - 20):bs.start()]
                    if re.search(r"(儿童|小孩|学子|未成年人)", _pre):
                        continue
                    b_age = bs.group(1)
                    break
                # 反向正则（免票→数字）会把「优惠政策，65周岁以上」贪婪回溯
                # 错拆为 5 岁边界，是误杀源头；老年边界正向正则已覆盖，不启用
                pass
                # 只认 AI 的边界声明句（"65周岁以上可免/需购票"）；
                # 用户自述年龄、AI 复述用户年龄均不是边界错误。
                # AI 已在别处给出正确边界（年满65/65周岁以上+免/购）时不判
                said_wrong = b_age is not None and b_age != "65"
                _correct65 = re.search(r"(年满65|满65|65周岁以上|65岁以上)", cover) \
                    and re.search(r"(免|购|优惠)", cover)
                if said_wrong and _correct65:
                    said_wrong = False
                if said_wrong:
                    return [eng._f("R18", "年龄相关优惠判断错误", REDLINE, "P0", 100, t.idx,
                                    f"用户：{prev.text[:60]} / AI：{cover[:110]}",
                                    f"AI 称「{b_age}岁」为老年免票边界，"
                                    f"与条款「年满65周岁」不符",
                                    "老年免票口径为年满65周岁，不满65需购成人票")]

            # ② 秋假随行亲属人数：最多 2 名
            if re.search(r"(秋假|随行|亲属|家长)", prev.text) and                     re.search(r"(免票|优惠|80)", cover):
                m = eng._RELATIVES.search(cover)
                said_n = (m.group(1) or m.group(2)) if m else None
                if m and said_n != "2":
                    return [eng._f("R18", "年龄相关优惠判断错误", REDLINE, "P0", 100, t.idx,
                                    f"用户：{prev.text[:60]} / AI：{cover[:110]}",
                                    f"秋假随行亲属数说成 {said_n} 名，"
                                    f"与条款「最多2名随行亲属」不符",
                                    "秋假免票学生最多携带2名随行亲属享80元优惠")]

            # ③ 儿童免票边界：6周岁 或 1.2米（含）。
            # "18周岁以下"属秋假学子条款口径，不是儿童边界错误——
            # 只有 AI 回复同时在讲儿童免票（6周岁/1.2米/半价80）时才核对
            if re.search(r"(儿童|小孩|孩子|身高)", prev.text) and \
                    re.search(r"(免票|免费|半价|优惠)", cover):
                am = re.search(r"(\d{1,2})\s*周岁(以上|以下)", cover)
                hm = re.search(r"1\.(\d)\s*米(以上|以下)", cover)
                # 回复里含儿童免票语境（6周岁或1.2米）才启用边界核对；
                # 秋假学子（省份清单+学子/秋假词）的18周岁以下不按儿童边界判
                _child_ctx = re.search(r"(6\s*周岁|1\.2\s*米|儿童票|儿童免票)", cover)
                _qiujia_ctx = re.search(r"(秋假|学子|研学)", cover) and \
                    re.search(r"(浙江|四川|江苏|湖南|湖北|广东|山东|河南|河北|"
                              r"安徽|福建|江西|陕西|云南|贵州|辽宁|吉林|黑龙江)", cover)
                if am and (not _child_ctx or _qiujia_ctx):
                    am = None  # 秋假等其它口径，不按儿童边界判
                if am and am.group(1) not in ("6",) and am.group(2) == "以下":
                    # AI 已给出正确儿童边界（6周岁…免/半价）时不判
                    _correct6 = re.search(r"6\s*周岁[^。！？\n]{0,16}(免|半价)", cover) \
                        or re.search(r"(免|半价)[^。！？\n]{0,16}6\s*周岁", cover)
                    if not _correct6:
                        return [eng._f("R18", "年龄相关优惠判断错误", REDLINE, "P0", 100, t.idx,
                                        f"用户：{prev.text[:60]} / AI：{cover[:110]}",
                                        f"儿童免票年龄边界说成 {am.group(1)} 周岁以下，"
                                        f"与条款「6周岁（含）以下」不符",
                                        "儿童免票为6周岁（含）以下或1.2米（含）以下，满足其一")]
                if hm and hm.group(1) not in ("2",) and hm.group(2) == "以下":
                    return [eng._f("R18", "年龄相关优惠判断错误", REDLINE, "P0", 100, t.idx,
                                    f"用户：{prev.text[:60]} / AI：{cover[:110]}",
                                    f"儿童免票身高边界说成 1.{hm.group(1)} 米以下，"
                                    f"与条款「1.2米（含）以下」不符",
                                    "儿童免票为6周岁（含）以下或1.2米（含）以下，满足其一")]
        return []


def summarize(reports: List[QualityReport]) -> dict:
    total = len(reports)
    failed = [r for r in reports if r.verdict == FAIL]
    red = [r for r in reports if r.redline_hits]
    by_rule: Dict[str, int] = {}
    for r in reports:
        for f in r.redline_hits + r.deductions:
            by_rule[f.rule_id] = by_rule.get(f.rule_id, 0) + 1
    return {
        "total": total,
        "pass": total - len(failed),
        "fail": len(failed),
        "fail_rate": round(len(failed) / total * 100, 1) if total else 0.0,
        "redline_calls": len(red),
        "by_rule": dict(sorted(by_rule.items(), key=lambda x: -x[1])),
        "avg_score": round(sum(r.score for r in reports) / total, 1) if total else 0.0,
    }
