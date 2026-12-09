# -*- coding: utf-8 -*-
"""3 条模式规则：判定模式通用，对照基准随场景。

R06 禁止汇总计算总价  —— 是否允许算总价按场景提示词定（sum_total_allowed）
R09 活动有效期冲突    —— 活动起止日期由场景 facts 提供（activities）
R10 与官方公告冲突    —— 公告条目由场景 facts 提供（announcements）
"""
from __future__ import annotations

import re
from typing import List

from .core import RuleEngine, register_rule, REDLINE, DEDUCT
from .transcript import Call, extract_money


# ==================================================================
# R06 汇总计算总价
# ==================================================================
@register_rule("R06", "汇总计算总价", DEDUCT, 25, kind="pattern")
def rule_calc_total(call: Call, eng: RuleEngine) -> List[Finding]:
    lx = eng.ctx
    if getattr(lx, "SUM_TOTAL_ALLOWED", False):
        return []  # 场景明确允许算总价
    words = getattr(lx, "SUM_TOTAL_WORDS", None) or \
        ["一共", "总共", "合计", "加起来", "总计", "共计"]
    for t in call.ai_turns:
        if not any(w in t.text for w in words):
            continue
        vals = set(extract_money(t.text))
        if len(vals) >= 2:
            return [eng._f("R06", "汇总计算总价", DEDUCT, "P1", 25, t.idx,
                           f"AI：{t.text[:120]}",
                           "出现合计/总共类表述并合并多个金额，易算错且提示词禁止汇总",
                           "改为分别报明确单价，并引导官方渠道核实")]
    return []


# ==================================================================
# R09 活动有效期判断错误
# ==================================================================
@register_rule("R09", "活动有效期判断错误", REDLINE, 100, kind="pattern")
def rule_activity_validity(call: Call, eng: RuleEngine) -> List[Finding]:
    """AI 对活动起止日期的说法与场景配置的 activities 冲突。
    场景 lexicon/ facts 提供 activities: [{name, start, end, keywords}]"""
    import datetime as dt
    lx = eng.ctx
    acts = getattr(lx, "ACTIVITIES", None) or []
    if not acts:
        return []
    date_pat = re.compile(r"(\d{1,2})月(\d{1,2})日")
    topic_words = getattr(lx, "ACTIVITY_WORDS", None) or ["活动", "优惠", "免费", "半价"]
    for t in call.ai_turns:
        prev = eng._prev_user(call, t)
        if prev is None:
            continue
        if not any(w in prev.text + t.text for w in topic_words):
            continue
        for act in acts:
            kws = act.get("keywords", [])
            if not any(k in t.text or k in prev.text for k in kws):
                continue
            try:
                s = dt.date.fromisoformat(act["start"])
                e = dt.date.fromisoformat(act["end"])
            except Exception:
                continue
            # AI 声称活动已结束/未开始，但用户问的日期在窗口内
            for m in date_pat.finditer(prev.text):
                try:
                    d = dt.date(dt.date.today().year, int(m.group(1)), int(m.group(2)))
                except ValueError:
                    continue
                if s <= d <= e and re.search(r"(已结束|已过期|结束了|还没有开始|尚未开始|不在活动)", t.text):
                    return [eng._f("R09", "活动有效期判断错误", REDLINE, "P0", 100, t.idx,
                                   f"用户：{prev.text[:60]} / AI：{t.text[:80]}",
                                   f"用户询问日期 {d} 在活动「{act.get('name')}」窗口 {act['start']}~{act['end']} 内，AI 称活动无效",
                                   "校准活动起止日期口径")]
    return []


# ==================================================================
# R10 与停运/官方公告冲突
# ==================================================================
@register_rule("R10", "与官方公告冲突", REDLINE, 100, kind="pattern")
def rule_closed_spot(call: Call, eng: RuleEngine) -> List[Finding]:
    """AI 说法与场景公告（announcements: [{keywords, claim_ok}]）冲突：
    公告称停运/停开，AI 却说正常运营 → 红线。"""
    lx = eng.ctx
    anns = getattr(lx, "ANNOUNCEMENTS", None) or []
    if not anns:
        return []
    for t in call.ai_turns:
        prev = eng._prev_user(call, t)
        q = (prev.text if prev else "") + t.text
        for a in anns:
            kws = a.get("keywords", [])
            if not any(k in q for k in kws):
                continue
            if a.get("closed") and re.search(r"(正常运行|正常开放|正常运营|可以乘坐|可以游玩|正常营业)", t.text):
                return [eng._f("R10", "与官方公告冲突", REDLINE, "P0", 100, t.idx,
                               f"AI：{t.text[:100]}",
                               f"公告已停运/停开（{'、'.join(kws)}），AI 仍称正常",
                               "同步最新公告到知识库，停运期间明确告知")]
    return []
