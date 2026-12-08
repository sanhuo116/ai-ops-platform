"""基于通话文本的「受骗状态」语义标签判定（v2）。

仅凭关键词匹配会把「你们监测到我被骗了吗」这类反问误判为已受骗，
因此改为「AI 提问 → 用户作答」的对话配对判定：

1. 先把对话拆成 (role, text) 序列；
2. 识别 AI 提出「是否转账/是否被骗/是否有损失」等关键问题；
3. 取该问题之后、下一个 AI 发言之前最近的用户回答，作为判定证据；
4. 对回答做肯定/否定/含糊三分类。

这样反问句会落在「含糊」而非「已受骗」，避免误判。
"""
from __future__ import annotations

import re

# ── 系统提示（非真人发言）────────────────────────────────────────
SYSTEM_PROMPT_RE = re.compile(
    r"转至语音留言|话已转至语音留言|电话已转至语音留言|已转至语音留言|"
    r"您拨打的电话正在通话中|我是机主的智能助理|我帮您转达|"
    r"稍后我会转达给机主|这个话题不在我的能力范围内|您还有其他事情需要我转达|"
    r"录音完成后挂断|请在提示音后录制留言|您尝试联系的用户无法接听|"
    r"您拨打的用户正忙|请稍后再拨"
)

# ── AI 关键提问：是否已发生资金损失/被诈骗 ────────────────────────
ASK_LOSS_RE = re.compile(
    r"有没有.{0,12}(转|汇|打)过?钱|是否.{0,12}(转|汇|打)过?钱|"
    r"有没有(被)?骗|是否(被)?骗|有没有损失|是否有损失|"
    r"现在(是否)?已经被骗|已经.{0,6}转账|"
    r"(转|汇|打)过.{0,6}钱(给对方|给骗子)|"
    r"有没有.{0,10}(损失|转出去)"
)

# ── 用户回答：肯定（承认受骗/损失）────────────────────────────────
# 需排除反问与假设语气
CONFIRM_RE = re.compile(
    r"^(?:嗯|对|是|是的|有|有的|已经|确实|嗯嗯)[，,。\s]*(?:我)?"
    r"(?:已经)?被(?:人)?(?:骗|诈骗)|"
    r"我(?:已经|确实|真的|就)?(?:被)?骗(?:了|过)|"
    r"被(?:人)?骗(?:了|过)\s*[\d一二三四五六七八九十百千万]|"
    r"(?:损失|被骗)(?:了)?\s*[\d一二三四五六七八九十百千万]+|"
    r"最大(?:的)?损失|总共损失|一共损失|"
    r"(?:已经|刚刚|前两天|昨天|前天)(?:转|汇|打)(?:了|出去)?\s*[\d一二三四五六七八九十百千万]|"
    r"我(?:已经)?(?:转|汇|打)(?:了|出去)\s*[\d一二三四五六七八九十百千万]"
)
# 反问句：不能判为肯定
# 明确与受骗无关的表述，命中则跳过
IRRELEVANT_RE = re.compile(
    r"打了[\d一二三四五六七八九十百千]+(?:个|次|回)电话|"
    r"给我打了|打了(?:四|五|三|十|二十)|"
    r"骗子是很多|骗子(?:很|太)多|诈骗(?:很|太)多|"
    r"你们(?:已经|又).{0,6}打|反诈中心电话|"
    r"电话已经打了|也打过|误会|取了"
)

RHETORICAL_RE = re.compile(
    r"吗[？?]|难道|怎么(可能|会)|你说呢|凭什么|什么意思|"
    r"你们(是|怎么).{0,8}(知道|监测|判断)|如果|假如|要是|"
    r"又不是|还是我|是不是|或者|或者说|万一"
)

# ── 用户回答：否定（否认受骗/损失）────────────────────────────────
DENY_RE = re.compile(
    r"没有?(?:被)?骗(?:过|的)?|没(?:有)?(?:被)?骗(?:过|的)?|"
    r"没被(?:人家|别人|人)骗|没有被(?:人家|别人|人)|"
    r"真没有|确实没有|我没有过|"
    r"没有[，,。\s]*没有|没有没有|"
    r"不会(?:被)?骗|不可能(?:被)?骗|从来没(?:有)?(?:被)?骗|"
    r"没有?(?:转|汇|打)(?:钱|款|账|过)?|没(?:有)?损失|"
    r"一分(?:钱)?(?:都)?没|没上(?:当|钩)|不会上当|"
    r"^(?:没有|没|无|不是|不用|不曾)[。，,\s]*$|"
    r"没有(?:遇到|这)?(?:种)?(?:情况|事)|"
    r"我(?:很|挺)?(?:清楚|明白|知道|懂)"
)

# ── 无效接通 ────────────────────────────────────────────────────
VOICEMAIL_RE = re.compile(
    r"语音留言|智能助理|小助理|您拨打的电话|正在通话中|无法接听|"
    r"自动应答|机主|您拨打的用户"
)


def _clean_user_turns(turns: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """剔除系统提示与极短语气词，保留真实发言。"""
    out = []
    for role, text in turns:
        body = str(text or "").strip()
        if not body:
            continue
        if role == "ME" and SYSTEM_PROMPT_RE.search(body):
            continue
        if len(re.sub(r"[^\u4e00-\u9fff]", "", body)) < 2 and role == "ME":
            continue
        out.append((role, body))
    return out


def _answers_after_question(turns: list[tuple[str, str]]) -> list[str]:
    """找出 AI 问「是否被骗/损失」之后紧邻的用户回答。"""
    answers: list[str] = []
    for idx, (role, text) in enumerate(turns):
        if role != "AI" or not ASK_LOSS_RE.search(text):
            continue
        # 向后取最近的用户发言
        for j in range(idx + 1, min(idx + 5, len(turns))):
            next_role, next_text = turns[j]
            if next_role == "AI":
                break
            if next_role == "ME":
                answers.append(next_text)
                break
    return answers


def classify_fraud_status(turns: list[tuple[str, str]], has_transcript: bool) -> tuple[str, str]:
    """返回 (受骗状态, 判定依据)。

    受骗状态：已受骗 / 未受骗 / 需关注 / 无效接通
    """
    if not has_transcript:
        return "无效接通", "无通话文本"

    cleaned = _clean_user_turns(turns)
    user_all = [t for r, t in cleaned if r == "ME"]

    if not user_all:
        return "无效接通", "无用户发言"

    # 语音信箱 / 智能助理：全部用户发言都是系统提示
    joined = " ".join(user_all)
    if VOICEMAIL_RE.search(joined) and len(user_all) <= 1:
        return "无效接通", "语音信箱或智能助理应答"

    answers = _answers_after_question(cleaned)

    # 优先看针对「是否被骗/损失」问题的回答
    for answer in answers:
        if RHETORICAL_RE.search(answer) or IRRELEVANT_RE.search(answer):
            continue
        # 先判否定：同一句里既有否定又有金额时（如「没有，真没有…转了一笔」）
        # 不应算作承认受骗
        if DENY_RE.search(answer):
            return "未受骗", f"用户应答：{answer[:40]}"
        # 句首即为否定的回答（没有…/真没有…），即使后文提到金额也不算承认
        if re.match(r"^[^，,。]{0,4}(没有|没|无|不是)", answer):
            return "未受骗", f"用户应答：{answer[:40]}"
        if CONFIRM_RE.search(answer):
            return "已受骗", f"用户应答：{answer[:40]}"

    # 无针对性问答时，回退到全文否定表述（明确否认受骗）
    for text in user_all:
        if RHETORICAL_RE.search(text) or IRRELEVANT_RE.search(text):
            continue
        if DENY_RE.search(text):
            continue
        if re.match(r"^[^，,。]{0,4}(没有|没|无|不是)", text):
            continue
        if CONFIRM_RE.search(text):
            return "已受骗", f"用户陈述：{text[:40]}"

    if any(DENY_RE.search(t) for t in user_all):
        return "未受骗", "用户否认受骗或损失"

    return "需关注", "用户有应答但未明确表态"


def summarize_fraud_status(records: list[dict], parse_turns_fn, has_transcript: bool) -> dict:
    """统计各受骗状态的条数与占比，并保留判定依据样例。"""
    from collections import Counter

    counter: Counter = Counter()
    samples: dict[str, list[dict]] = {}
    total = len(records)
    for record in records:
        turns = parse_turns_fn(record.get("通话记录") or "")
        usable = has_transcript and bool(record.get("通话记录"))
        label, reason = classify_fraud_status(turns, usable)
        counter[label] += 1
        if label in ("已受骗", "需关注") and len(samples.get(label, [])) < 3:
            samples.setdefault(label, []).append(
                {"id": str(record.get("通话记录id") or ""), "reason": reason}
            )
    order = ["已受骗", "需关注", "未受骗", "无效接通"]
    items = [
        (label, counter.get(label, 0), (counter.get(label, 0) / total * 100) if total else 0)
        for label in order
    ]
    return {"items": items, "samples": samples, "total": total}
