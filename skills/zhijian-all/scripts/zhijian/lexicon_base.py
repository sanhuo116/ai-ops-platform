# -*- coding: utf-8 -*-
"""通用质检词典（场景无关部分）。

场景特有词表（SPOTS/GROUPS/REGIONS/TOPICS/INTERNAL_TERMS/FALLBACK_HINTS
/PHONE_ALLOWLIST/TRANSFER_* 等）放在 scenarios/<场景>/lexicon.py，
由 scenario loader 按场景动态加载并叠加到本模块命名空间。
"""
from __future__ import annotations

import re

# ---- 固定播报/寒暄（通用骨架，场景名由占位符注入后编译） ----
def build_boiler_pattern(bot_name: str = "") -> re.Pattern:
    """按场景机器人名/开场白关键词编译固定播报正则。
    bot_name: 如「庐小悠」。场景开场白里其他固定短语通过
    scenario lexicon 的 BOILER_EXTRA 提供。"""
    parts = [r"欢迎致电", r"智能接待热线", r"智能接待助手", r"智能客服",
             r"正在为您转接", r"通话将会被录音", r"请您耐心等待",
             r"试运行阶段", r"人工座席",
             r"请问您想咨询", r"请问您是想咨询", r"您主要想咨询",
             r"信号好像不是很好", r"您能再说一下"]
    if bot_name:
        parts.insert(0, re.escape(bot_name))
    return re.compile("|".join(parts))


_FILLER = re.compile(
    r"^(您好|你好|喂|嗯|哦|好的|在的|我在|我在呢|不客气|谢谢|请讲|您说|稍等|"
    r"不好意思|请问有什么可以帮您|请问您想咨询什么|您先忙|祝您).{0,12}$")

# 第三方机构标识（转述客观机构信息不算编造）
THIRD_PARTY_ORG = re.compile(
    r"(派出所|公安局|交警|消防|急救|医院|医疗|卫生|疾控|心理|"
    r"充电宝|租车|快递|外卖|银行|保险|运营商|机场|火车站|汽车站|"
    r"投诉热线|监督电话|"
    r"观光车|索道|缆车|景管|游客中心)")

# 承诺的否定/免责语境（通用中文否定模式）
PROMISE_DENIAL = re.compile(
    r"(没法|不能|无法|不敢|不可以|不会|不一定|不好)"
    r"[^。！？]{0,20}?"
    r"(保证|打包票|承诺|确保|一定能|肯定能|百分之百|绝对)")

# R14 放行守卫：短回复但含具体事实（时间/金额/班次）= 直接给关键信息
CONCRETE_FACT = re.compile(
    r"\d{1,2}[点:：时]|\d+元|一班|最晚|最早|首班|末班|"
    r"上午|下午|早上|晚上")

# 转人工已触发（通用平台播报；场景专属播报在 scenario lexicon 里追加）
TRANSFER_TRIGGERED = re.compile(
    r"(正在为您转接|转接人工|帮您转接|为您转接|转接中|"
    r"坐席正忙|正在排队|转接人工座席|为您接入人工)")

TRANSFER_DONE = re.compile(r"(正在为您转接|转接人工|帮您转接|为您转接|转接中)")

# 用户道别/结束语（R01 豁免）
FAREWELL = re.compile(r"(谢谢|再见|挂了|不用了|没事了)")
