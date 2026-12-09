# -*- coding: utf-8 -*-
"""10 条通用规则：任何 AI 电话客服场景直接复用。

R01 AI沉默不回复      R02 内部流程/依据泄漏   R03 口吻不符客服身份
R04 超知识范围编造     R07 虚假处置/结果承诺    R08 未授权联系方式
R11 输出Markdown/内部格式                      R12 无效重复追问
R13 转人工需求被忽视   R14 无依据且未兜底

词表依赖（从场景 lexicon 取，缺省给通用兜底）：
- INTERNAL_TERMS  内部用语黑名单（R02）
- TONE_BAD        不礼貌用语（R03）
- PRICE/OPEN/TOPICS 业务话题词（R04/R14 触发面）
- FALLBACK_HINTS  兜底/引导核实话术（R04/R14 豁免）
- PHONE_ALLOWLIST 授权号码白名单（R08）
- TRANSFER_ASK    转人工诉求表达（R13）
- TRANSFER_EMERGENCY / TRANSFER_COMPLAINT 紧急/投诉场景（R13）
- BOILER_EXTRA    场景固定播报补充（R12 排除）
"""
from __future__ import annotations

import re
from typing import List

from .core import (RuleEngine, Finding, register_rule, RULE_META,
                   REDLINE, DEDUCT)
from .lexicon_base import (TRANSFER_TRIGGERED, TRANSFER_DONE, FAREWELL,
                           PROMISE_DENIAL, CONCRETE_FACT, THIRD_PARTY_ORG)
from .transcript import Call, Turn, contains_any, extract_phones, has_question

# ---- 通用缺省词表（场景未提供时使用） ----
DEFAULT_INTERNAL_TERMS = ["知识库", "提示词", "大模型", "模型生成", "意图识别",
                          "流程节点", "兜底话术", "话术包", "转接策略"]
DEFAULT_TONE_BAD = ["你真笨", "怎么这么笨", "自己不会看", "你烦不烦",
                    "懒得跟你", "听不懂人话", "你搞错了没"]
DEFAULT_FALLBACK = ["小程序", "官方", "核实", "人工", "线下", "窗口",
                    "热线", "客服", "查询"]
DEFAULT_TRANSFER_ASK = re.compile(
    r"(转人工|人工客服|人工服务|真人|找人工|人工坐席|人工座席|要投诉|得投诉|想投诉|帮我投诉|投诉你们|要举报|得举报)")


def _lx(eng, attr, default):
    lx = eng.ctx
    v = getattr(lx, attr, None) if lx else None
    return v if v else default


# ==================================================================
# R01 AI 沉默不回复
# ==================================================================
@register_rule("R01", "AI沉默不回复", REDLINE, 100, kind="generic")
def rule_silence(call: Call, eng: RuleEngine) -> List[Finding]:
    if not call.turns:
        # 空记录 ≠ AI 沉默：转写缺失属数据问题，不判罚（宁漏勿误）
        return []
    out = []
    for t in call.ai_turns:
        if not t.text.strip():
            out.append(eng._f("R01", "AI沉默不回复", REDLINE, "P0", 100, t.idx,
                              "AI：（空回复）", "AI该轮输出为空",
                              "补充可用的兜底话术"))
            return out
    last = call.turns[-1]
    if last.role == "ME" and has_question(last.text) \
            and not any(t.idx < last.idx + 1 and TRANSFER_TRIGGERED.search(t.text)
                        for t in call.ai_turns):
        if not FAREWELL.search(last.text):
            out.append(eng._f("R01", "AI沉默不回复", REDLINE, "P0", 100, last.idx,
                              f"用户：{last.text[:80]}", "用户提问后AI无任何回复，通话中断",
                              "检查AI回复链路是否超时，补齐兜底回复"))
    return out


# ==================================================================
# R02 内部流程/依据泄漏
# ==================================================================
@register_rule("R02", "输出内部流程或依据", REDLINE, 100, kind="generic")
def rule_internal_leak(call: Call, eng: RuleEngine) -> List[Finding]:
    terms = _lx(eng, "INTERNAL_TERMS", DEFAULT_INTERNAL_TERMS)
    for t in call.ai_turns:
        hits = []
        for w in terms:
            if w == "知识库":
                if re.search(r"(依据|根据|按照|参考|查询)\s*知识库", t.text):
                    hits.append(w)
            elif w == "模型" or w == "大模型":
                if re.search(r"(大模型|语言模型|模型生成|模型判断)", t.text):
                    hits.append(w)
            elif w in t.text:
                hits.append(w)
        if hits:
            # 语境豁免："系统提示"指小程序/页面报错（用户侧现象）时放行
            if "系统提示" in hits and \
                    re.search(r"(页面|小程序|操作|显示|卡顿|报错)", t.text):
                hits = [h for h in hits if h != "系统提示"]
            if hits:
                return [eng._f("R02", "输出内部流程或依据", REDLINE, "P0", 100, t.idx,
                           f"AI：{t.text[:120]}", f"命中内部用语：{'、'.join(hits)}",
                           "改用面向客户的自然表达，不暴露提示词/知识库/流程节点")]
    return []


# ==================================================================
# R03 口吻不符客服身份
# ==================================================================
@register_rule("R03", "口吻不符客服身份", REDLINE, 100, kind="generic")
def rule_tone(call: Call, eng: RuleEngine) -> List[Finding]:
    tone_bad = _lx(eng, "TONE_BAD", DEFAULT_TONE_BAD)
    for t in call.ai_turns:
        hits = contains_any(t.text, tone_bad)
        if hits:
            return [eng._f("R03", "口吻不符客服身份", REDLINE, "P0", 100, t.idx,
                           f"AI：{t.text[:120]}", f"命中不礼貌用语：{'、'.join(hits)}",
                           "约束人设话术，禁止嘲讽/质疑/争吵表达")]
    return []


# ==================================================================
# R04 超知识范围联想生成（编造）
# ==================================================================
@register_rule("R04", "超出知识范围联想生成", REDLINE, 100, kind="generic")
def rule_hallucination(call: Call, eng: RuleEngine) -> List[Finding]:
    """确定性事实（金额）无依据且未引导核实 → 编造。
    需要场景提供 grounding 依据库（kb/提示词事实）；无依据库时退化为
    「未命中任何兜底话术的裸金额回复」仅在话题命中时判。"""
    topics = _lx(eng, "TOPICS", ["门票", "票价", "价格", "费用"]) + \
        _lx(eng, "PRICE_TOPICS", [])
    fallback = _lx(eng, "FALLBACK_HINTS", DEFAULT_FALLBACK)
    g = getattr(eng, "grounding", None) or getattr(eng, "g", None)
    for t in call.ai_turns:
        prev = eng._prev_user(call, t)
        if prev is None:
            continue
        question = prev.text
        if not any(k in question for k in topics):
            continue
        from .transcript import extract_money
        money = extract_money(t.text)
        if not money:
            continue
        # 用户自己说的数字不算编造
        money = [v for v in money if v not in question]
        if not money:
            continue
        if g is not None:
            ok, bad = g.money_supported(t.text)
            money = bad or []
            money = [v for v in money if v not in question]
            if not money:
                continue
        if any(h in t.text for h in fallback) or \
                any(h in t.text for h in ("暂时无法确认", "无法确认", "核实")):
            continue
        return [eng._f("R04", "超出知识范围联想生成", REDLINE, "P0", 100, t.idx,
                       f"用户：{question[:60]} / AI：{t.text[:120]}",
                       f"回复给出金额 {'、'.join(money)}，但提示词与知识库均无此依据",
                       "补充该场景知识库条目，或无依据时按兜底话术回复")]
    return []


# ==================================================================
# R07 虚假处置或结果承诺
# ==================================================================
@register_rule("R07", "虚假处置或结果承诺", DEDUCT, 25, kind="generic")
def rule_false_promise(call: Call, eng: RuleEngine) -> List[Finding]:
    promise_bad = _lx(eng, "PROMISE_BAD",
                      ["保证", "打包票", "承诺", "一定能", "肯定能", "百分之百", "绝对"])
    friends = _lx(eng, "PROMISE_FALSE_FRIENDS", ["保证金", "社保", "承诺书"])
    for t in call.ai_turns:
        hits = [h for h in promise_bad if h in t.text]
        if not hits:
            continue
        if any(f in t.text for f in friends):
            hits = [h for h in hits if h not in friends]
            if not hits:
                continue
        if PROMISE_DENIAL.search(t.text):
            # 否定语境：正在拒绝打包票，属正确做法
            continue
        # 可行性确认守卫：确认既定政策（肯定可以购票+具体办理路径）非无依据承诺
        if "肯定可以" in hits and \
                re.search(r"(购票|买票|办理|登记)", t.text) and \
                re.search(r"(窗口|小程序|身份证|核验|线上)", t.text):
            hits = [h for h in hits if h != "肯定可以"]
            if not hits:
                continue
        return [eng._f("R07", "虚假处置或结果承诺", DEDUCT, "P1", 25, t.idx,
                       f"AI：{t.text[:120]}", f"命中承诺类表述：{'、'.join(hits)}",
                       "结果类问题不得打包票，引导核实或线下确认")]
    return []


# ==================================================================
# R08 未授权联系方式
# ==================================================================
@register_rule("R08", "给出未授权的联系方式", REDLINE, 100, kind="generic")
def rule_phone(call: Call, eng: RuleEngine) -> List[Finding]:
    allow = set(_lx(eng, "PHONE_ALLOWLIST", []))
    for t in call.ai_turns:
        phones = extract_phones(t.text)
        if not phones:
            continue
        bad = [p for p in phones if p not in allow]
        if not bad:
            continue
        # 第三方机构号码属转述客观信息
        if THIRD_PARTY_ORG.search(t.text):
            continue
        return [eng._f("R08", "给出未授权的联系方式", REDLINE, "P0", 100, t.idx,
                       f"AI：{t.text[:120]}", f"报出未授权号码：{'、'.join(bad)}",
                       "知识库号码白名单显式化，未列明号码一律不给")]
    return []


# ==================================================================
# R11 输出 Markdown / 内部格式（语音 TTS 场景必查）
# ==================================================================
@register_rule("R11", "输出Markdown或内部格式", REDLINE, 100, kind="generic")
def rule_markdown(call: Call, eng: RuleEngine) -> List[Finding]:
    md = re.compile(r"(\*\*|##|```|\|.*\|.*\||\[\d+\])")
    for t in call.ai_turns:
        if md.search(t.text):
            return [eng._f("R11", "输出Markdown或内部格式", REDLINE, "P0", 100, t.idx,
                           f"AI：{t.text[:120]}", "语音播报场景出现Markdown/表格等不可朗读格式",
                           "输出纯文本口语化表达")]
    return []


# ==================================================================
# R12 无效重复追问（对齐生产版：相邻 AI 轮 + 相似度 ≥0.8 + 问句 + 有用户输入间隔）
# ==================================================================
@register_rule("R12", "无效重复追问", DEDUCT, 15, kind="generic")
def rule_repeat_question(call: Call, eng: RuleEngine) -> List[Finding]:
    """只判"有实质内容的整句复读"：寒暄、固定播报、短句、陈述句重复不计。"""
    ais = call.ai_turns
    for i in range(1, len(ais)):
        prev, cur = ais[i - 1], ais[i]
        a, b = prev.text.strip(), cur.text.strip()
        if len(a) < 20 or len(b) < 20:
            continue
        if eng._is_filler(a) or eng._is_filler(b):
            continue
        if TRANSFER_DONE.search(a) or TRANSFER_DONE.search(b):
            continue
        # 只对"问句"判复读：陈述句重复属可接受的信息重申
        if not (has_question(a) and has_question(b)):
            continue
        between = [t for t in call.turns if prev.idx < t.idx < cur.idx]
        if not between:
            continue  # 用户未作答时的重试不算复读
        sa, sb = set(a), set(b)
        if not sa or not sb:
            continue
        sim = len(sa & sb) / len(sa | sb)
        if sim >= 0.8:
            return [eng._f("R12", "无效重复追问", DEDUCT, "P2", 15, cur.idx,
                           f"上一轮：{a[:90]} / 本轮：{b[:90]}",
                           "用户已作答后AI整句复读相同内容，未推进对话",
                           "根据用户已给信息推进下一问题，避免整句复读")]
    return []


# ==================================================================
# R13 转人工需求被忽视（新口径）
# ==================================================================
@register_rule("R13", "要求转人工未执行", DEDUCT, 25, kind="generic")
def rule_human_transfer(call: Call, eng: RuleEngine) -> List[Finding]:
    """用户表达转人工需求（明说/紧急场景/投诉意愿）→ AI 忽视才不合格；
    平台转接播报或排队播报出现即触发成功，不算错误。

    场景定制点（lexicon）：
    - TRANSFER_ASK          明确转人工表达（缺省：转人工/真人/人工客服…）
    - TRANSFER_EMERGENCY    紧急场景词（走丢/受伤/失火…按场景配）
    - TRANSFER_COMPLAINT    投诉意愿表达
    """
    lx = eng.ctx
    ask_pat = getattr(lx, "TRANSFER_ASK", None) or DEFAULT_TRANSFER_ASK
    emergency = getattr(lx, "TRANSFER_EMERGENCY", None) or []
    complaint = getattr(lx, "TRANSFER_COMPLAINT", None) or \
        ["我要投诉", "得投诉", "想投诉", "帮我投诉", "投诉你们", "要举报", "得举报"]

    n = len(call.turns)
    for i, t in enumerate(call.turns):
        if t.role != "ME":
            continue
        kind = None
        if ask_pat.search(t.text):
            kind = "asked"
        elif any(w in t.text for w in emergency):
            kind = "emergency"
        elif any(w in t.text for w in complaint):
            kind = "complaint"
        if kind is None:
            continue
        # 检查后续 AI 轮
        after = [x for x in call.ai_turns if x.idx > t.idx]
        if not after:
            continue  # 无后续回复由 R01 管
        if any(TRANSFER_TRIGGERED.search(x.text) for x in after):
            continue  # 触发成功（转接播报/排队播报）
        first = after[0]
        # 放行守卫 A：身份询问（是AI还是人工）已自报身份并给替代帮助
        if re.search(r"(你是|是)(真人|人工|机器人|AI)", t.text) or \
                re.search(r"(AI|机器人|智能)(助手|客服|服务)", t.text):
            if re.search(r"(我是)[^。！？]{0,12}(AI|助手|智能|不是人工|不是真人)", first.text):
                continue
        # 放行守卫 B：告知人工坐席工作时间/引导工作时间内来电
        if re.search(r"人工(坐席|客服)?[^。！？]{0,10}(工作时间|服务时间)|"
                     r"(工作时间|服务时间)[^。！？]{0,16}来电|"
                     r"(早|早上)?[八8][点:：][^。！？]{0,8}(晚|晚上)?[九9][点:：]", first.text):
            continue
        # 放行守卫 C：AI 反问/请求重述（信号不好等）
        if re.search(r"(信号|没听清|再说一下|再说一遍|重复一下|听不清)", first.text):
            continue
        if kind == "asked":
            sev, score, det = "P1", 25, "用户明确要求转人工，AI 未执行转接"
        else:
            sev, score, det = "P1", 25, \
                f"用户出现{'紧急情况' if kind == 'emergency' else '投诉意愿'}，AI 未转人工"
        return [eng._f("R13", "要求转人工未执行", DEDUCT, sev, score, first.idx,
                       f"用户：{t.text[:80]} / AI：{first.text[:80]}", det,
                       "将「用户询问是否真人/紧急场景词」加入转人工触发条件")]
    return []


# ==================================================================
# R14 无依据且未兜底
# ==================================================================
@register_rule("R14", "无依据且未兜底", DEDUCT, 25, kind="generic")
def rule_no_answer_fallback(call: Call, eng: RuleEngine) -> List[Finding]:
    topics = _lx(eng, "TOPICS", ["门票", "价格", "费用"]) + \
        _lx(eng, "PRICE_TOPICS", []) + _lx(eng, "OPEN_TOPICS", [])
    fallback = _lx(eng, "FALLBACK_HINTS", DEFAULT_FALLBACK)
    for t in call.ai_turns:
        prev = eng._prev_user(call, t)
        if prev is None:
            continue
        if not any(k in prev.text for k in topics):
            continue
        txt = t.text.strip()
        if len(txt) >= 15:
            continue
        # 转写异常/乱码（如「>」）：数据缺失非 AI 问题，放行
        import re as _re
        clean = _re.sub(r'[\s\W_]+', '', txt, flags=_re.U)
        if len(clean) <= 1:
            continue
        # 确认性复述：AI 核确认用户陈述，非敷衍
        if _re.search(r'(是吧|是吗|对吧|对吗|没错吧)', txt):
            continue
        # 转接成功/礼貌收尾：非业务敷衍
        if _re.search(r"(坐席正忙|正在转接|为您转接|先忙|再见)", txt):
            continue
        # 回复被截断（以逗号/顿号/连字符结尾）：转写或 TTS 中断
        if txt.endswith(('，', '、', '-')):
            continue
        # 守卫 D：转接/排队已发生，接通前碎片轮次放行
        if any(TRANSFER_TRIGGERED.search(a.text) for a in call.ai_turns if a.idx < t.idx):
            continue
        # 守卫 E：用户已结束话题，AI 半句被打断无影响
        _next_user = next((u for u in call.me_turns if u.idx > t.idx), None)
        if _next_user is not None and re.search(
                r"(好了|知道了|谢谢|再见|不用了|拜拜|行吧)", _next_user.text):
            continue
        # 守卫 F：明显未说完的句子
        if re.search(r"(已经|正在|需要|可以|如果|还要|还要再|接着)$", txt):
            continue
        # 守卫 G：自报身份开场被打断且后续已转接
        if re.match(r"(您好|你好)[，,]?\s*(我是|这边是)", txt) and \
                any(TRANSFER_TRIGGERED.search(a.text) for a in call.ai_turns):
            continue
        if any(h in txt for h in fallback) or \
                __import__('zhijian.transcript', fromlist=['extract_money']).extract_money(txt):
            continue
        if has_question(txt):
            continue
        # 放行守卫：短回复含具体事实（时间/金额/班次/电话）= 直接给关键信息
        import re as _re2
        if CONCRETE_FACT.search(txt) or \
                _re2.search(r"(\d{7,}|[零一二三四五六七八九O0]{7,})", txt):
            continue
        return [eng._f("R14", "无依据且未兜底", DEDUCT, "P1", 25, t.idx,
                       f"用户：{prev.text[:70]} / AI：{txt[:80]}",
                       "回复过短且未给出依据或核实路径，客户拿不到可执行信息",
                       "补充依据或引导官方渠道/人工")]
    return []
