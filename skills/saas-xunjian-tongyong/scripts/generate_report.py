from __future__ import annotations

import argparse
import copy
import csv
import json
import math
import re
import statistics
import tempfile
import textwrap
from datetime import timedelta
from collections import Counter
from datetime import datetime
from pathlib import Path
from zipfile import ZipFile

from PIL import Image, ImageDraw, ImageFont
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor
from openpyxl import load_workbook

from fraud_tag import classify_fraud_status  # noqa: F401  (保留供案例筛选使用)
from report_helpers import (
    BLUE,
    GRAY,
    LIGHT_BORDER,
    NAVY,
    PALE_BLUE,
    PALE_GREEN,
    PALE_YELLOW,
    TEXT,
    add_caption,
    add_header_footer,
    clear_paragraph,
    add_heading,
    add_body,
    set_cell_border,
    set_cell_margins,
    set_cell_shading,
    set_para,
    set_repeat_table_header,
    set_row_cant_split,
    set_run_font,
    set_table_widths,
    style_table,
    set_grid_widths,
)


SKILL_DIR = Path(__file__).resolve().parents[1]
DEFAULT_LOGO = SKILL_DIR / "assets" / "logo.png"

FIELD_ALIASES = {
    "通话记录id": ["通话记录id", "通话记录ID", "call_id"],
    "话术名称": ["话术名称", "活动名称", "campaign", "script"],
    "通话开始时间": ["通话开始时间", "开始时间", "start_time", "通话时间"],
    "通话结束时间": ["通话结束时间", "结束时间", "end_time"],
    "通话状态": ["通话状态", "呼叫状态", "status"],
    "通话时长": ["通话时长", "通话时长（秒）", "通话时长(秒)", "时长", "duration"],
    "通话记录": ["通话记录", "通话内容", "对话记录", "transcript"],
    "通话标签": ["通话标签", "客户标签", "标签", "tags"],
    "意向标签": ["意向标签", "通话总结", "summary", "call_summary"],
}

FONT_CANDIDATES = [
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
]


def font(size: int, bold: bool = False):
    for path in FONT_CANDIDATES:
        try:
            return ImageFont.truetype(path, size=size, index=0)
        except Exception:
            continue
    return ImageFont.load_default()


def parse_seconds(value) -> int:
    match = re.search(r"(\d+)", str(value or ""))
    return int(match.group(1)) if match else 0


def parse_tags(value) -> list[str]:
    if not value:
        return []
    if isinstance(value, list):
        return [str(item).strip() for item in value if str(item).strip()]
    if str(value).strip() in {"\\N", "N/A"}:
        return []
    try:
        result = json.loads(value)
        return result if isinstance(result, list) else []
    except Exception:
        tags = []
        for item in re.split(r"[|｜；;,\n]+", str(value)):
            item = re.sub(r"^\s*\d+\s*[.、:：]\s*", "", item).strip()
            if item:
                tags.append(item)
        return tags


def dedupe_records(path: Path) -> tuple[list[dict], int, dict[str, bool]]:
    if str(path).lower().endswith(".csv"):
        # 平台直接导出的 CSV（UTF-8 BOM），大文件可达数十万行，
        # 用 csv 模块流式读取，避免 openpyxl 与一次性 list 造成的内存压力。
        csv.field_size_limit(10**9)
        with open(path, encoding="utf-8-sig", newline="") as fh:
            reader = csv.reader(fh)
            raw_rows = list(reader)
        headers = [str(x).strip() if x is not None else "" for x in raw_rows[0]]
        rows = [tuple(row) for row in raw_rows]
        del raw_rows
    else:
        # Some exports declare the worksheet dimension as A1 even though cells
        # beyond column A contain data. Non-read-only mode reads those cells.
        workbook = load_workbook(path, read_only=False, data_only=True)
        worksheet = workbook[workbook.sheetnames[0]]
        rows = list(worksheet.iter_rows(values_only=True))
        headers = [str(x).strip() if x is not None else "" for x in rows[0]]
    header_index = {header: idx for idx, header in enumerate(headers) if header}
    field_presence = {
        logical_name: any(candidate in header_index for candidate in candidates)
        for logical_name, candidates in FIELD_ALIASES.items()
    }

    def source_value(row, logical_name):
        for candidate in FIELD_ALIASES.get(logical_name, [logical_name]):
            idx = header_index.get(candidate)
            if idx is not None and idx < len(row):
                return row[idx]
        return None

    records = []
    seen = set()
    duplicate_rows = 0
    for row_number, row in enumerate(rows[1:], start=2):
        record = dict(zip(headers, row))
        record_id = str(source_value(row, "通话记录id") or f"row-{row_number}")
        if record_id in seen:
            duplicate_rows += 1
            continue
        seen.add(record_id)

        duration_value = source_value(row, "通话时长")
        duration_seconds = parse_seconds(duration_value)
        status_value = source_value(row, "通话状态")
        if re.fullmatch(r"\s*通话\d+秒\s*", str(status_value or "")) and duration_seconds > 0:
            # This SaaS call-record variant uses the status column to repeat
            # the duration. Treat a positive-duration record as answered.
            status_value = "已接听"
        elif not status_value:
            # Some call-record variants omit status and only retain duration.
            status_value = "已接听" if duration_seconds > 0 else "未接"

        start_value = source_value(row, "通话开始时间")
        end_value = source_value(row, "通话结束时间")
        if start_value and not end_value and duration_seconds:
            try:
                end_value = datetime.fromisoformat(str(start_value)) + timedelta(seconds=duration_seconds)
            except ValueError:
                end_value = start_value

        record["通话记录id"] = record_id
        record["话术名称"] = source_value(row, "话术名称") or "未标注话术"
        record["通话开始时间"] = start_value
        record["通话结束时间"] = end_value
        record["通话状态"] = status_value or ""
        record["通话时长"] = duration_value or ""
        transcript_value = source_value(row, "通话记录")
        record["通话记录"] = normalize_transcript(transcript_value)
        tag_value = source_value(row, "通话标签")
        if tag_value is None:
            # "通话总结" is the closest categorical field in this export.
            tag_value = source_value(row, "意向标签")
        record["通话标签"] = json.dumps(parse_tags(tag_value), ensure_ascii=False) if tag_value else ""
        records.append(record)
    return records, duplicate_rows, field_presence


def parse_audio_date(value) -> datetime | None:
    match = re.search(r"/(20\d{6})/", str(value or ""))
    if not match:
        return None
    try:
        return datetime.strptime(match.group(1), "%Y%m%d")
    except ValueError:
        return None


def wrap_text(draw, text: str, text_font, max_width: int) -> list[str]:
    lines: list[str] = []
    for paragraph in str(text or "").splitlines() or [""]:
        current = ""
        for char in paragraph:
            candidate = current + char
            if draw.textbbox((0, 0), candidate, font=text_font)[2] <= max_width:
                current = candidate
            else:
                if current:
                    lines.append(current)
                current = char
        if current:
            lines.append(current)
        if not paragraph:
            lines.append("")
    return lines


def draw_donut(title: str, items: list[tuple[str, int]], output: Path, colors: list[str]) -> None:
    width, height = 1600, 900
    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)
    title_font = font(34, True)
    body_font = font(25)
    small_font = font(21)
    draw.text((width // 2, 44), title, fill="#17365D", font=title_font, anchor="ma")

    total = sum(value for _, value in items) or 1
    cx, cy, radius = 430, 475, 260
    start = -90
    for idx, (_, value) in enumerate(items):
        angle = 360 * value / total
        draw.pieslice(
            (cx - radius, cy - radius, cx + radius, cy + radius),
            start=start,
            end=start + angle,
            fill=colors[idx % len(colors)],
            outline="white",
            width=3,
        )
        start += angle
    inner = 125
    draw.ellipse(
        (cx - inner, cy - inner, cx + inner, cy + inner),
        fill="white",
    )
    draw.text((cx, cy - 18), f"{total:,}", fill="#17365D", font=title_font, anchor="mm")
    draw.text((cx, cy + 32), "条记录", fill="#666666", font=small_font, anchor="mm")

    legend_x, legend_y = 820, 150
    for idx, (label, value) in enumerate(items):
        y = legend_y + idx * 76
        color = colors[idx % len(colors)]
        draw.rounded_rectangle((legend_x, y + 7, legend_x + 24, y + 31), radius=5, fill=color)
        percent = value / total * 100
        label = textwrap.shorten(label, width=22, placeholder="…")
        draw.text((legend_x + 42, y), label, fill="#222222", font=body_font)
        draw.text((1420, y), f"{value:,}  ({percent:.1f}%)", fill="#666666", font=small_font, anchor="ra")

    image.save(output)


def draw_case_card(
    title: str,
    script: str,
    record_id: str,
    duration: str,
    tags: list[str],
    transcript: str,
    output: Path,
    accent: str,
) -> None:
    width, height = 1200, 820
    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)
    title_font = font(30, True)
    meta_font = font(20)
    body_font = font(22)
    draw.rectangle((0, 0, width, 84), fill=accent)
    draw.text((35, 24), title, fill="white", font=title_font)
    meta = f"话术：{script}    通话记录ID：{record_id}    时长：{duration}"
    draw.text((35, 112), meta, fill="#17365D", font=meta_font)
    if tags:
        draw.text((35, 148), "标签：" + "、".join(tags[:6]), fill="#666666", font=meta_font)
    # Keep the source dialogue readable in the visual case card.
    full_transcript = str(transcript or "")
    marker = "条件判断-条件判断节点"
    if marker in full_transcript:
        marker_pos = full_transcript.index(marker)
        start = max(0, marker_pos - 360)
        body = full_transcript[start : start + 1450]
        if start:
            body = "……|" + body
        if start + 1450 < len(full_transcript):
            body += "|……"
    else:
        body = full_transcript[:1700]
        if len(full_transcript) > 1700:
            body += "|……"
    body = body.replace("|", "\n")
    y = 205
    for line in wrap_text(draw, body, body_font, width - 70)[:26]:
        draw.text((35, y), line, fill="#222222", font=body_font)
        y += 30
        if y > height - 55:
            break
    draw.line((35, height - 34, width - 35, height - 34), fill="#D9EAF7", width=2)
    draw.text((35, height - 25), "依据：本期AI外呼通话记录；同一通话记录ID按一条通话计入", fill="#777777", font=meta_font)
    image.save(output)


def add_image_to_cell(cell, image_path: Path, width_cm: float = 4.5) -> None:
    cell.text = ""
    paragraph = cell.paragraphs[0]
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.space_before = Pt(0)
    paragraph.paragraph_format.space_after = Pt(0)
    paragraph.add_run().add_picture(str(image_path), width=Cm(width_cm))


def add_case_table(
    doc: Document,
    headers: list[str],
    cases: list[dict],
    widths: list[float],
    fill: str,
    caption: str,
) -> None:
    if not cases:
        add_body(
            doc,
            "本期通话文本中未筛选出满足本节案例条件的记录；报告不以标签替代对话证据。",
            first_line=False,
            after=4,
        )
        add_caption(doc, caption + "（本期无可展示案例）")
        return
    table = doc.add_table(rows=1, cols=len(headers))
    for idx, header in enumerate(headers):
        table.cell(0, idx).text = header
    for case in cases:
        cells = table.add_row().cells
        cells[0].text = case["no"]
        cells[1].text = case["scene"]
        add_image_to_cell(cells[2], case["image"], width_cm=4.5)
        cells[3].text = case["finding"]
        cells[4].text = case["action"]
    set_table_widths(table, widths)
    style_table(table, header_rows=1, title_rows=0, banded=True)
    for cell in table.rows[0].cells:
        set_cell_shading(cell, fill)
    for row in table.rows:
        set_row_cant_split(row)
    add_caption(doc, caption)


def add_case_table_compact(
    doc: Document,
    headers: list[str],
    cases: list[dict],
    widths: list[float],
    fill: str,
    caption: str,
    columns: list[str],
) -> None:
    """精简版案例表：不含通话卡片缩略图，按指定列取值。

    columns 里的取值键：
    - ``id``      通话记录id
    - ``scene``   场景
    - ``finding`` 发现与影响 / 优秀表现
    - ``action``  优化动作 / 备注
    """
    if not cases:
        add_body(
            doc,
            "本期通话文本中未筛选出满足本节案例条件的记录；报告不以标签替代对话证据。",
            first_line=False,
            after=4,
        )
        add_caption(doc, caption + "（本期无可展示案例）")
        return
    table = doc.add_table(rows=1, cols=len(headers))
    for idx, header in enumerate(headers):
        table.cell(0, idx).text = header
    for case in cases:
        cells = table.add_row().cells
        record = case["record"]
        for idx, key in enumerate(columns):
            if key == "id":
                value = str(record.get("通话记录id") or "")
            elif key == "scene":
                value = case["scene"]
            elif key == "finding":
                value = case["finding"]
            else:
                value = case["action"]
            cells[idx].text = value
    set_table_widths(table, widths)
    style_table(table, header_rows=1, title_rows=0, banded=True)
    for cell in table.rows[0].cells:
        set_cell_shading(cell, fill)
    for row in table.rows:
        set_row_cant_split(row)
    add_caption(doc, caption)


# 通话标签（意向等级）归并为「受骗状态」三大类。
# 各家标签体系不同：鄞州使用字母风险等级（含受骗与高危语义），
# 青田/江北/慈溪使用 A~F 意向强度等级。这里按语义统一归类，
# 未在映射表中的标签归入「其他」，避免臆测。
FRAUD_TAG_RULES: list[tuple[tuple[str, ...], str]] = [
    # 已受骗：明确损失、历史被骗、近期被骗、财产损失
    (("财产损失", "历史被骗", "近期被骗", "已被骗", "已被诈骗", "被骗"), "已受骗"),
    # 高危但尚未确认损失：高危行为、高危、中危、高风险、中风险
    (("高危", "中危", "高风险", "中风险", "可疑群聊", "优质陌生人", "异常弹窗"), "高危未受骗"),
    # 参与型：刷单返利参与
    (("参与刷单", "参与"), "高危未受骗"),
    # 未命中 / 未受骗
    (("未命中",), "未受骗"),
    (("低危", "低风险"), "低风险"),
    (("无需跟进",), "无跟进必要"),
]

A_LEVEL_LABELS = {
    "A级": "意向较强",
    "B级": "意向一般",
    "C级": "意向很少",
    "D级": "需筛选",
    "E级": "需要再次跟进",
    "F级": "无需跟进",
    "R级": "已注销",
}


def classify_fraud_tag(tag: str) -> str:
    """把单个原始标签归入受骗状态大类。"""
    text = str(tag or "").strip()
    if not text:
        return "未标注"
    for keywords, group in FRAUD_TAG_RULES:
        if any(keyword in text for keyword in keywords):
            return group
    # A~F 意向强度体系：自身不含受骗判定，按意向强度呈现
    for prefix, name in A_LEVEL_LABELS.items():
        if text.startswith(prefix):
            return name
    return "其他"


def call_type_label(name: str) -> str:
    """把原始话术名清洗为客户可读的简短话术类型。

    模板要求（2026-11 定稿）：话术类型不得出现供应商/制作人后缀与项目前缀。
    例：通用劝阻（垒土） -> 通用劝阻
        大额取现【岚夕】 -> 大额取现
        青田宣防-虚假投资理财 -> 虚假投资理财
        青田分局-购买黄金+取现 -> 购买黄金+取现
    """
    label = str(name)
    # 季度前缀
    label = re.sub(r"^(?:三季度|四季度|一季度|二季度)-", "", label)
    # 项目/单位前缀（青田宣防-、青田分局-、鄞州劝阻-、呈贡公安- 等）
    label = re.sub(r"^[^-\s]{1,12}?(?:宣防|劝阻|分局|公安|中心|反诈)-", "", label)
    label = re.sub(r"^.+?劝阻-", "", label)
    # 「昆明公安局呈贡分局-通用劝阻-哈哈」这类：末段只是制作人随手起的备注，
    # 应保留类别（通用劝阻），去掉单位前缀与备注后缀
    # 仅当中间段确实是话术类别、且末段是 1-4 字的随口备注时才启用
    match = re.match(r"^.*?-(通用劝阻|通用宣防)-[^-]{1,4}$", str(name))
    if match:
        return match.group(1)
    # 统一的「ai接待 / AI接待」不是有效话术类型，归为热线接待
    label = re.sub(r"^\s*(?i:ai)?\s*接待\s*$", "反诈热线接待", label)
    # 版本号 / 结构后缀
    label = re.sub(r"(?:V\d+(?:\.\d+)?|结构[A-Za-z0-9]+)$", "", label)
    # 供应商或制作人后缀：（）【】
    label = re.sub(r"[（(][^）)]{1,8}[）)]\s*$", "", label)
    label = re.sub(r"【[^】]{1,8}】\s*$", "", label)
    return label.strip(" -_")


# 通话标签中的业务主题类标签（用于话术单一时替代话术分布）
TOPIC_TAGS = {
    "网络贷款", "冒充客服", "冒充公检法", "投资理财", "刷单兼职",
    "杀猪盘诈骗", "非官方购物", "官方平台购物", "婚恋交友", "冒充领导",
}

TURN_PATTERN = re.compile(
    # 数据源的说话人分隔符有半角 : 与全角 ： 两种写法，均需识别
    r"(?:^|[|\n])\s*\d*\s*:?\s*(AI|ME)\s*[:：](.*?)(?=[|\n]|$)", re.S
)


def normalize_transcript(value) -> str:
    """把通话记录统一成「每轮一行」的纯文本。

    数据源里的通话记录有两种形态：
    1. JSON 数组字符串：'["0000:AI:…","0001:ME:…"]'
    2. 已带换行的纯文本：'0000:AI:…\\n0001:ME:…'
    每轮通常带四位轮次编号前缀（如 ``0000:AI:``）。统一后再按轮次解析，
    避免因编号前缀或分隔符差异导致角色识别不到。
    """
    text = str(value or "").strip()
    if not text:
        return ""
    if text.startswith("["):
        try:
            loaded = json.loads(text)
        except (json.JSONDecodeError, TypeError):
            loaded = None
        if isinstance(loaded, list):
            text = "\n".join(str(item) for item in loaded)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    return text.strip()


# 无说话人标记的数据源（如呈贡呼入热线）：按 | 或换行分段，
# 再用话术特征判断该段是 AI（话术播报）还是市民发言。
AI_SPEECH_HINTS = re.compile(
    # 开场与身份播报
    r"这里是.{0,12}(公安局|分局|派出所|反诈中心)|该热线是|您好，这里是|"
    r"我是.{0,6}(民警|反诈)|感谢您的接听|"
    r"^您好[。，]?在吗|^您好，您能听到|您能听见的话|"
    r"麻烦您回复我一下|请问您能听到|听到我的说话"
    # AI 的提问口径（含「那你是因为…」「您报案的金额…」等追问）
    r"听清楚了吗|知道了嘛|知道吗|"
    r"那你是因为|因为什么事情|您报案的金额|"
    r"好的，那您|您现在在|在红河州吗|"
    r"我们建议你|警方提醒|请您务必|千万不要|不要继续|请拨打|"
    # 收尾
    r"再见$|祝您"
)


def _segments(text: str) -> list[str]:
    return [seg.strip() for seg in re.split(r"\s*[|｜]\s*|\n", text) if seg.strip()]


def build_ai_template_set(records: list[dict], min_repeat: int = 8) -> set[str]:
    """从全量语料中找出高频重复的分段，作为 AI 话术模板句。

    这类数据源（呈贡呼入热线）的 AI 使用固定话术库，同一句会重复成百上千次；
    而市民发言几乎都是口语短句、重复率极低。用重复次数区分角色比用关键词稳定得多。
    """
    counter: Counter = Counter()
    for record in records:
        for seg in _segments(str(record.get("通话记录") or "")):
            if len(re.sub(r"[^\u4e00-\u9fff]", "", seg)) >= 6:
                counter[seg] += 1
    return {seg for seg, n in counter.items() if n >= min_repeat}


def _split_unlabeled(
    text: str, ai_templates: set[str] | None = None
) -> list[tuple[str, str]]:
    """无角色标记时，按分段与话术模板推断说话人。"""
    ai_templates = ai_templates or set()
    turns: list[tuple[str, str]] = []
    for seg in _segments(text):
        if seg in ai_templates:
            turns.append(("AI", seg))
        elif AI_SPEECH_HINTS.search(seg):
            turns.append(("AI", seg))
        else:
            turns.append(("ME", seg))
    return turns


# 由 build_ai_template_set() 在加载数据后填充，供无标记数据源区分说话人
AI_TEMPLATE_SET: set[str] = set()


def parse_turns(transcript: str) -> list[tuple[str, str]]:
    """按轮次拆出 (说话人, 内容)，说话人为 AI 或 ME。

    优先按 ``AI:`` / ``ME:`` 标记解析；若整段没有任何标记
    （呈贡等呼入热线数据源），则回退到按话术模板推断。
    """
    text = normalize_transcript(transcript)
    turns = [
        (match.group(1), match.group(2).strip())
        for match in TURN_PATTERN.finditer(text)
    ]
    if turns:
        return turns
    return _split_unlabeled(text, AI_TEMPLATE_SET)


def user_turns(transcript: str) -> list[str]:
    return [content for speaker, content in parse_turns(transcript) if speaker == "ME" and content]


def ai_turns(transcript: str) -> list[str]:
    return [content for speaker, content in parse_turns(transcript) if speaker == "AI" and content]



def scene_suffix(record: dict, script_total: int) -> str:
    """案例表的场景附注。

    话术名在整期只有一种时，把它重复写进场景列没有区分度，
    改为优先使用该通话的业务主题标签；没有主题标签则留空。
    """
    if script_total > 1:
        label = call_type_label(record.get("话术名称", ""))
        return f"\n{label}" if label else ""
    for tag in parse_tags(record.get("通话标签")):
        name = str(tag).strip()
        if name in TOPIC_TAGS:
            return f"\n{name}"
    return ""


def select_pending_case(records: list[dict], kind: str, exclude_ids: set[str] | None = None) -> dict:
    exclude_ids = exclude_ids or set()
    candidates = []
    for record in records:
        transcript = str(record.get("通话记录") or "")
        record_id = str(record.get("通话记录id") or "")
        if not transcript or record_id in exclude_ids:
            continue
        user_text = " ".join(user_turns(transcript))
        ai_text = " ".join(ai_turns(transcript))
        if kind == "node":
            matched = "条件判断-条件判断节点" in transcript
            score = transcript.count("条件判断-条件判断节点") * 5
        elif kind == "refusal":
            refusal_words = ["不方便", "不用了", "不需要", "不要说了", "不要给我打", "不打了", "现在有点事情"]
            matched = any(word in user_text for word in refusal_words) and len(ai_text) > 80
            score = sum(user_text.count(word) for word in refusal_words) * 5 + len(ai_turns(transcript))
        elif kind == "misunderstanding":
            understanding_words = ["听不懂", "没听懂", "听不清", "没听清", "听不到"]
            matched = any(word in user_text for word in understanding_words) and len(ai_text) > 80
            score = sum(user_text.count(word) for word in understanding_words) * 6 + len(ai_turns(transcript))
        elif kind == "question":
            question_words = [
                "放贷额度", "信用卡", "地址在哪里", "银行卡", "什么事", "什么东西",
                "能详细说", "怎么说", "哪位", "哪里的", "哪里", "能不能",
            ]
            script_markers = ["近期有很多骗子", "警方提醒", "投资理财一定要选择正规平台"]
            matched = any(word in user_text for word in question_words) and any(
                marker in ai_text for marker in script_markers
            )
            score = sum(user_text.count(word) for word in question_words) * 5 + sum(
                ai_text.count(marker) for marker in script_markers
            )
        elif kind == "voicemail":
            voicemail_words = ["语音留言", "通话已转至语音留言", "智能助理", "小助理"]
            matched = any(word in transcript for word in voicemail_words) and (
                any(word in ai_text for word in ["很有可能正在被骗", "警方提醒", "近期诈骗", "近期有很多骗子", "最近诈骗"])
            )
            score = sum(transcript.count(word) for word in voicemail_words) * 5 + (
                "很有可能正在被骗" in ai_text
            ) * 4
        else:
            matched = False
            score = 0
        if matched:
            candidates.append((score, -len(transcript), record))
    if candidates:
        return max(candidates, key=lambda item: (item[0], item[1]))[2]
    return {}


def select_good_case(records: list[dict], mode: str, exclude_ids: set[str] | None = None) -> dict:
    exclude_ids = exclude_ids or set()
    candidates = []
    for record in records:
        transcript = str(record.get("通话记录") or "")
        tags = parse_tags(record.get("通话标签"))
        if not transcript or str(record.get("通话记录id") or "") in exclude_ids:
            continue
        turns = user_turns(transcript)
        user_text = " ".join(turns)
        ai_text = " ".join(ai_turns(transcript))
        has_action = any(
            re.search(r"(?:我|自己).{0,12}(?:删除|删掉|删了|卸载|拉黑|屏蔽|退出群|退群|举报)", turn)
            and not re.search(r"被(?:删除|拉黑|屏蔽)", turn)
            for turn in turns
        )
        has_confirmation = any(word in user_text for word in ["知道了", "明白", "清楚", "好的", "谢谢", "再见", "拜拜"])
        has_closure = any(word in ai_text for word in ["不打扰了", "再见", "先挂"])
        has_money = "已被骗" in tags or any(
            word in user_text for word in ["汇款", "充值", "转账", "转钱", "投钱", "损失", "被骗"]
        )
        has_no_money = any(tag in tags for tag in ["非诈骗", "未被骗"]) or any(
            word in user_text for word in ["没有", "没用", "没下过", "未使用"]
        )
        has_risk_evidence = "已被骗" in tags or any(
            word in user_text for word in ["被骗", "损失", "转账", "充值", "汇款", "报案"]
        )
        if mode == "高风险" and not (has_money and has_risk_evidence):
            continue
        if mode == "主动处置" and not has_action:
            continue
        if mode == "低风险宣防" and not has_no_money:
            continue
        if not has_confirmation or not has_closure:
            continue
        if mode == "主动处置" and not any(
            marker in ai_text for marker in ["不要转账", "不要相信", "警方提醒", "96110", "派出所"]
        ):
            continue
        if mode == "低风险宣防" and not any(
            marker in ai_text for marker in ["96110", "派出所"]
        ):
            continue
        if "条件判断-条件判断节点" in transcript:
            continue
        score = (
            8 * has_action
            + 5 * has_confirmation
            + 4 * has_closure
            + 3 * any(tag in tags for tag in ["宣传成功", "预警准确", "未被骗", "已卸载", "自主识诈"])
            + 2 * ("用户配合" in "、".join(tags))
            - 4 * max(transcript.count("以后碰到类似的软件都不要再下") - 1, 0)
            - 4 * max(transcript.count("有没有进行过汇款充值") - 1, 0)
            - 2 * max(transcript.count("AI:哎你好") - 1, 0)
            - len(transcript) // 100
        )
        if mode == "高风险":
            score += 6 * ("已被骗" in tags)
        candidates.append((score, record))
    quality = [
        item for item in candidates
        if item[1].get("通话记录")
        and str(item[1].get("通话记录") or "").count("以后碰到类似的软件都不要再下") <= 1
        and str(item[1].get("通话记录") or "").count("有没有进行过汇款充值") <= 1
        and str(item[1].get("通话记录") or "").count("您好。在吗") <= 1
    ]
    if quality:
        candidates = quality
    if candidates:
        return max(candidates, key=lambda item: item[0])[1]
    return {}


def merge_docx(parts: list[Path], output: Path, footers: list[str] | None = None) -> None:
    """把多份 DOCX 的正文按顺序合并成一份，每部分独立分节。

    用于「第一部分 呼入 / 第二部分 呼出」这类双部分报告：两部分各自独立生成，
    数据互不混合，只在版面上拼接。每个部分单独成节，页脚标注各自方向，
    避免整篇都写成同一个方向。
    """
    from docx.opc.constants import RELATIONSHIP_TYPE as RT
    from docx.opc.packuri import PackURI
    from docx.opc.part import Part
    from docx.enum.section import WD_SECTION

    base = Document(str(parts[0]))
    used_names = {str(part.partname) for part in base.part.package.iter_parts()}

    for part_index, part_path in enumerate(parts):
        if part_index == 0:
            # 首份文档已作为 base 载入，正文无需再次追加
            continue
        source = Document(str(part_path))
        if part_index > 0:
            # 新起一节（连续分节 + 分页），页面设置沿用首节
            new_section = base.add_section(WD_SECTION.NEW_PAGE)
            first = base.sections[0]
            new_section.page_width = first.page_width
            new_section.page_height = first.page_height
            new_section.top_margin = first.top_margin
            new_section.bottom_margin = first.bottom_margin
            new_section.left_margin = first.left_margin
            new_section.right_margin = first.right_margin
            new_section.header_distance = first.header_distance
            new_section.footer_distance = first.footer_distance
            # 页眉页脚不继承首节，改为本部分自己的文字
            new_section.header.is_linked_to_previous = False
            new_section.footer.is_linked_to_previous = False
            if footers and part_index < len(footers):
                set_para(
                    new_section.footer.paragraphs[0],
                    footers[part_index],
                    size=8.5,
                    color=GRAY,
                    align=WD_ALIGN_PARAGRAPH.CENTER,
                    first_line=False,
                    before=0,
                    after=0,
                    line=1.0,
                )
            # 页眉复制首节的 logo
            header_para = new_section.header.paragraphs[0]
            clear_paragraph(header_para)
            header_para.alignment = WD_ALIGN_PARAGRAPH.LEFT
            header_para.paragraph_format.space_after = Pt(0)
            if DEFAULT_LOGO.exists():
                header_para.add_run().add_picture(str(DEFAULT_LOGO), width=Cm(3.0))

        # 复制图片等资源，建立旧 rId -> 新 rId 映射
        id_map: dict[str, str] = {}
        for rel_id, rel in source.part.rels.items():
            if rel.reltype != RT.IMAGE:
                continue
            target = rel.target_part
            base_name = str(target.partname)
            stem, _, ext = base_name.rpartition(".")
            new_name, counter = base_name, 1
            while new_name in used_names:
                counter += 1
                new_name = f"{stem}_{counter}.{ext}"
            used_names.add(new_name)
            cloned = Part(
                PackURI(new_name), target.content_type, target.blob, base.part.package
            )
            id_map[rel_id] = base.part.relate_to(cloned, RT.IMAGE)

        target_body = base.sections[-1]._sectPr.getparent()
        anchor = base.sections[-1]._sectPr
        for element in list(source.element.body):
            if element.tag == qn("w:sectPr"):
                continue
            cloned_element = copy.deepcopy(element)
            for node in cloned_element.iter():
                for attr, value in list(node.attrib.items()):
                    if value in id_map:
                        node.set(attr, id_map[value])
            anchor.addprevious(cloned_element)

    base.save(str(output))


def build_dual_report(args: argparse.Namespace) -> None:
    """生成「第一部分 呼入 + 第二部分 呼出」合并报告。

    两部分各自走完整的单份生成流程，数据严格隔离：
    呼入文件只用于第一部分，呼出文件只用于第二部分。
    """
    part_specs = [
        ("inbound", args.inbound_calls, f"第一部分  {args.customer_name}AI呼入通话巡检"),
        ("outbound", args.outbound_calls, f"第二部分  {args.customer_name}AI呼出通话巡检"),
    ]
    with tempfile.TemporaryDirectory(prefix="dual_report_") as tmp:
        generated: list[Path] = []
        for direction, source, title in part_specs:
            sub_args = argparse.Namespace(**vars(args))
            sub_args.calls = source
            sub_args.call_direction = direction
            sub_args.title = title
            sub_args.inbound_calls = None
            sub_args.outbound_calls = None
            sub_args.dual = True
            sub_args.part_label = "（一）" if direction == "inbound" else "（二）"
            part_path = Path(tmp) / f"{direction}.docx"
            sub_args.output = part_path
            main(sub_args)
            generated.append(part_path)
        merge_docx(
            generated,
            Path(args.output),
            footers=[
                f"{args.customer_name}AI呼入通话巡检报告",
                f"{args.customer_name}AI呼出通话巡检报告",
            ],
        )
        print(args.output)


def main(args: argparse.Namespace) -> None:
    # 呼入热线与外呼在标题、周期与指标口径上措辞不同，统一由方向词控制
    direction = "呼入" if args.call_direction == "inbound" else "外呼"
    # 双部分报告里，第二部分沿用第一部分的图表编号继续递增
    # 双部分报告靠「第一部分/第二部分」承担层级，章节序号不再叠加（一）（二）
    part_prefix = ""
    # 只有双部分合并报告才需要延续编号；单份报告一律从 1 开始
    if getattr(args, "dual", False):
        tab_base = 1 if args.call_direction == "inbound" else 6
        fig_base = 1 if args.call_direction == "inbound" else 4
    else:
        tab_base = 1
        fig_base = 1
    records, duplicate_rows, field_presence = dedupe_records(args.calls)
    total = len(records)
    has_transcript = any(str(d.get("通话记录") or "").strip() for d in records)
    status_counts = Counter(str(d.get("通话状态") or "") for d in records)
    script_counts = Counter(str(d.get("话术名称") or "") for d in records)
    answered = [d for d in records if d.get("通话状态") == "已接听"]
    answered_seconds = [parse_seconds(d.get("通话时长")) for d in answered]
    transcript_records = [d for d in records if str(d.get("通话记录") or "").strip()]
    # 无角色标记的数据源需要先用全量语料识别 AI 话术模板，再解析说话人
    global AI_TEMPLATE_SET
    AI_TEMPLATE_SET = build_ai_template_set(records)
    labeled_records = [d for d in records if parse_tags(d.get("通话标签"))]

    starts = []
    ends = []
    for record in records:
        for key, values in [("通话开始时间", starts), ("通话结束时间", ends)]:
            value = record.get(key)
            if not value:
                continue
            try:
                values.append(datetime.fromisoformat(str(value)))
            except ValueError:
                continue
    audio_dates = [date for date in (parse_audio_date(d.get("通话录音")) for d in records) if date]
    if starts and ends:
        start_time, end_time = min(starts), max(ends)
        data_period = f"{start_time.year}年{start_time.month}月{start_time.day}日-{end_time.year}年{end_time.month}月{end_time.day}日"
        data_period_note = f"本期纳入记录的通话时间实际覆盖{data_period}，以下统计按纳入记录计算。"
    elif audio_dates:
        audio_start, audio_end = min(audio_dates), max(audio_dates)
        data_period = f"{audio_start.year}年{audio_start.month}月{audio_start.day}日-{audio_end.year}年{audio_end.month}月{audio_end.day}日"
        data_period_note = f"本期报告周期为{args.period or data_period}，以下统计按本期纳入的独立通话记录计算。"
    else:
        data_period = args.period or "本期指定周期"
        data_period_note = f"本期报告周期为{data_period}，以下统计按本期纳入的独立通话记录计算。"
    period = args.period or data_period
    period_short = period.replace("年", ".").replace("月", ".").replace("日", "").replace("-", "-")
    if period_short == period:
        period_short = f"{start_time.month}.{start_time.day}-{end_time.month}.{end_time.day}"
    # 年份重复的跨月区间（2026.1.1-2026.11.11）压缩为 2026.1.1-11.11，
    # 避免日期列被挤成两行
    period_short = re.sub(r"^(\d{4}\.\d{1,2}\.\d{1,2})-\1?\d{4}\.", r"\1-", period_short)

    unavailable_statuses = {"停机", "关机", "空号", "天盾拦截", "线路盲区", "黑名单"}
    unavailable = sum(status_counts[s] for s in unavailable_statuses)
    effective = total - unavailable
    # 「其他」按残差计算：有效外呼中不属于已接听/未接/拒接/无法接通的部分，
    # 这样呼入数据源的「呼损」等任意状态体系都能被自洽地纳入汇总表。
    other_count = max(
        0,
        effective
        - status_counts["已接听"]
        - status_counts["未接"]
        - status_counts["拒接"]
        - status_counts["无法接通"],
    )
    full_connect_rate = status_counts["已接听"] / total if total else 0
    effective_connect_rate = status_counts["已接听"] / effective if effective else 0
    avg_seconds = sum(answered_seconds) / len(answered_seconds) if answered_seconds else 0
    median_seconds = statistics.median(answered_seconds) if answered_seconds else 0
    over_60 = sum(x >= 60 for x in answered_seconds)

    tag_counts = Counter()
    for record in records:
        for tag in parse_tags(record.get("通话标签")):
            tag_counts[tag] += 1
    repeat_warning_records = sum(
        str(record.get("通话记录") or "").count("好的，那警方提醒") > 1
        for record in records
    )
    listening_loop_records = sum(
        (
            str(record.get("通话记录") or "").count("没听懂") >= 2
            or str(record.get("通话记录") or "").count("您好。在吗") >= 2
        )
        for record in records
    )
    voicemail_records = sum(
        any(
            marker in str(record.get("通话记录") or "")
            for marker in ["语音留言", "通话已转至语音留言", "智能助理", "小助理"]
        )
        for record in records
    )

    with tempfile.TemporaryDirectory(prefix="jj_call_report_assets_") as asset_dir:
        assets = Path(asset_dir)
        palette = ["#3F72D8", "#40B7D7", "#F2B84B", "#E26D5A", "#61B15A", "#8E6CCB", "#7B8794", "#E68A3F"]
        # 话术只有一种时，按话术作图无信息量，改用通话标签的业务主题分布
        single_script = len(script_counts) <= 1
        topic_counter: Counter = Counter()
        if single_script:
            for record in records:
                for tag in parse_tags(record.get("通话标签")):
                    name = str(tag).strip()
                    if name in TOPIC_TAGS:
                        topic_counter[name] += 1
        if single_script and topic_counter:
            type_items = topic_counter.most_common(8)
            type_dimension = "通话主题"
        else:
            type_items = [(call_type_label(name), count) for name, count in script_counts.most_common()]
            type_dimension = "话术类型"
        status_order = [
            "已接听", "未接", "拒接", "无法接通", "占线",
            "停机", "关机", "空号", "天盾拦截", "线路盲区",
        ]
        status_order.extend(name for name in status_counts if name not in status_order)
        status_items = [(name, status_counts.get(name, 0)) for name in status_order if status_counts.get(name, 0)]
        duration_buckets = [
            ("0-10秒", sum(x <= 10 for x in answered_seconds)),
            ("11-30秒", sum(11 <= x <= 30 for x in answered_seconds)),
            ("31-60秒", sum(31 <= x <= 60 for x in answered_seconds)),
            ("61-120秒", sum(61 <= x <= 120 for x in answered_seconds)),
            ("121秒以上", sum(x >= 121 for x in answered_seconds)),
        ]
        chart_type = assets / "chart_type.png"
        chart_status = assets / "chart_status.png"
        chart_duration = assets / "chart_duration.png"
        draw_donut(f"AI{direction}话术类型分布", type_items, chart_type, palette)
        draw_donut(f"AI{direction}通话状态分布", status_items, chart_status, palette)
        draw_donut("已接听通话时长分布", duration_buckets, chart_duration, palette)

        transcript_pool = transcript_records or records
        pending_candidates = {}
        used_pending_ids = set()
        for key, kind in [
            ("node", "node"),
            ("misunderstanding", "misunderstanding"),
            ("voicemail", "voicemail"),
        ]:
            pending_candidates[key] = select_pending_case(transcript_pool, kind, used_pending_ids)
            if pending_candidates[key].get("通话记录id"):
                used_pending_ids.add(str(pending_candidates[key]["通话记录id"]))
        good_candidates = {}
        used_good_ids = set()
        for key, mode in [
            ("主动处置", "主动处置"),
            ("低风险宣防", "低风险宣防"),
        ]:
            good_candidates[key] = select_good_case(records, mode, used_good_ids)
            if good_candidates[key].get("通话记录id"):
                used_good_ids.add(str(good_candidates[key]["通话记录id"]))

        pending_cases = [
            {
                "no": "01",
                "scene": f"流程节点信息外显{scene_suffix(pending_candidates['node'], len(script_counts))}",
                "record": pending_candidates["node"],
                "finding": "AI回复中直接出现“条件判断-条件判断节点”内部流程标记，用户侧收到非服务性内容，形成明确的回复错误。",
                "action": "清理用户侧输出中的内部节点名称；流程节点只保留在系统日志中，用户侧统一输出自然、完整的服务话术。",
                "accent": "#C88A00",
            },
            {
                "no": "02",
                "scene": f"听不懂后未切换表达{scene_suffix(pending_candidates['misunderstanding'], len(script_counts))}",
                "record": pending_candidates["misunderstanding"],
                "finding": "市民连续说明“听不懂”或“听不清”，AI未切换为简短易懂的解释，仍继续输出固定宣传内容，未有效解决沟通障碍。",
                "action": "增加听不清场景的短句复述、普通话/方言适配和人工承接；连续两次无法理解后直接结束或转人工。",
                "accent": "#C88A00",
            },
            {
                "no": "03",
                "scene": f"留言场景错误播报风险判断{scene_suffix(pending_candidates['voicemail'], len(script_counts))}",
                "record": pending_candidates["voicemail"],
                "finding": "通话实际进入语音留言、智能助理或小助理应答，AI仍输出面向真人的风险判断和宣传内容，未识别有效对话尚未建立。",
                "action": "增加语音信箱、智能助理和小助理识别；命中后停止风险判断，礼貌结束并单独归类为无效接通。",
                "accent": "#C88A00",
            },
        ]
        pending_cases = [
            case for case in pending_cases
            if case["record"].get("通话记录id")
        ]
        # 支持按主题跳过指定案例（客户定稿可能不采用某些案例），并重排序号，
        # 保证正文引言里的案例条数与表格行数、序号三者始终一致。
        skip_topics = {item.strip() for item in str(args.skip_case or "").split(",") if item.strip()}
        if skip_topics:
            pending_cases = [
                case for case in pending_cases
                if not any(topic in case["scene"] for topic in skip_topics)
            ]
        for index, case in enumerate(pending_cases, start=1):
            case["no"] = f"{index:02d}"
        excellent_cases = [
            {
                "no": "01",
                "scene": f"用户主动处置{scene_suffix(good_candidates['主动处置'], len(script_counts))}",
                "record": good_candidates["主动处置"],
                "finding": "用户明确表达已删除、卸载、拉黑或退出等处置动作，AI承接该动作并补充后续不要再次下载、不要继续接触等风险提醒，形成闭环。",
                "action": "复用“认可用户处置动作→补充下一步防范要求→确认无新增资金风险→及时结束”的回应结构。",
                "accent": "#4E9F62",
            },
            {
                "no": "02",
                "scene": f"用户明确确认{scene_suffix(good_candidates['低风险宣防'], len(script_counts))}",
                "record": good_candidates["低风险宣防"],
                "finding": "用户明确否认下载或资金投入，AI围绕涉诈APP风险完成集中提醒，并以用户确认、致谢或告别结束通话。",
                "action": "保留“分层核实关键动作→给出简明风险提示→确认用户理解→及时结束”的节奏，避免对低风险用户重复延长通话。",
                "accent": "#4E9F62",
            },
        ]
        excellent_cases = [
            case for case in excellent_cases
            if case["record"].get("通话记录id")
        ]
        if skip_topics:
            excellent_cases = [
                case for case in excellent_cases
                if not any(topic in case["scene"] for topic in skip_topics)
            ]
        for index, case in enumerate(excellent_cases, start=1):
            case["no"] = f"{index:02d}"
        if not has_transcript:
            pending_cases = []
            excellent_cases = []

        for case in pending_cases + excellent_cases:
            record = case["record"]
            card_path = assets / f"case_{case['no']}_{len(case['scene'])}.png"
            draw_case_card(
                "待优化案例" if case in pending_cases else "优秀案例",
                call_type_label(str(record.get("话术名称") or "")),
                str(record.get("通话记录id") or ""),
                str(record.get("通话时长") or ""),
                parse_tags(record.get("通话标签")),
                str(record.get("通话记录") or ""),
                card_path,
                case["accent"],
            )
            case["image"] = card_path

        doc = Document()
        section = doc.sections[0]
        section.top_margin = Cm(2.0)
        section.bottom_margin = Cm(1.8)
        section.left_margin = Cm(2.1)
        section.right_margin = Cm(2.1)
        section.header_distance = Cm(0.8)
        section.footer_distance = Cm(0.8)
        normal = doc.styles["Normal"]
        normal.font.name = "PingFang SC"
        normal._element.rPr.rFonts.set(qn("w:eastAsia"), "PingFang SC")
        normal.font.size = Pt(10.5)
        normal.font.color.rgb = RGBColor.from_string(TEXT)
        normal.paragraph_format.line_spacing = 1.5
        normal.paragraph_format.space_after = Pt(6)

        logo_path = Path(args.logo) if args.logo else DEFAULT_LOGO
        add_header_footer(doc, logo_path)
        set_para(
            doc.sections[0].footer.paragraphs[0],
            f"{args.customer_name}AI{direction}巡检报告",
            size=8.5,
            color=GRAY,
            align=WD_ALIGN_PARAGRAPH.CENTER,
            first_line=False,
            before=0,
            after=0,
            line=1.0,
        )

        p = doc.add_paragraph()
        report_title = args.title or f"{args.customer_name}AI{direction}巡检报告"
        set_para(p, report_title, size=20, bold=True,
                 color=NAVY, align=WD_ALIGN_PARAGRAPH.CENTER, first_line=False,
                 before=20, after=6, line=1.0)
        p = doc.add_paragraph()
        set_para(p, f"{direction}周期：{period}", size=12, color=GRAY,
                 align=WD_ALIGN_PARAGRAPH.CENTER, first_line=False,
                 before=0, after=14, line=1.0)
        # 客户定稿不保留开篇的「共纳入 N 条」说明段，记录数已在第二节与汇总表中呈现。
        if period != data_period or not (field_presence["通话开始时间"] and field_presence["通话结束时间"]):
            add_body(doc, data_period_note, first_line=False, after=8)
        if not has_transcript:
            add_body(
                doc,
                "本期记录未提供通话文本字段，通话文本覆盖为0条；系统通话分析、待优化案例和优秀案例仅对已提供字段进行统计，不对通话内容作推断。",
                first_line=False,
                after=8,
            )

        add_heading(doc, f"{part_prefix}一、AI{direction}诈骗类型分析")
        # 话术名称只有一种时（如单一热线接待话术），按话术分布作图没有信息量，
        # 此时改用通话标签的业务构成呈现通话主题分布。
        if single_script:
            if topic_counter:
                topic_items = topic_counter.most_common(8)
                topic_text = "、".join(
                    f"{name}{count:,}次（{count / sum(topic_counter.values()) * 100:.1f}%）"
                    for name, count in topic_items
                )
                add_body(
                    doc,
                    f"本期累计纳入{total:,}条独立通话记录，统一使用「{call_type_label(next(iter(script_counts)))}」"
                    f"一套热线接待话术，因此按通话主题维度呈现。带有业务主题标签的通话共"
                    f"{sum(topic_counter.values()):,}条，分布为：{topic_text}。",
                )
            else:
                only_name = call_type_label(next(iter(script_counts))) if script_counts else "未标注"
                add_body(
                    doc,
                    f"本期累计纳入{total:,}条独立通话记录，统一使用「{only_name}」一套热线接待话术；"
                    f"通话标签未记录可归类的业务主题，因此本期不按诈骗类型分层呈现。",
                )
        else:
            top_scripts = script_counts.most_common(4)
            top_text = "、".join(f"{call_type_label(k)}{v:,}次（{v / total * 100:.1f}%）" for k, v in top_scripts)
            script_note = (
                "本期按通话记录中的话术名称字段统计，不将APP名称改写为话术名称。"
                if not field_presence["话术名称"]
                else "本节按通话记录中的话术名称字段统计。"
            )
            add_body(
                doc,
                f"本期累计纳入{total:,}条独立通话记录。其中{top_text}。",
            )
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.add_run().add_picture(str(chart_type), width=Inches(5.95))
        add_caption(doc, f"图{fig_base}  AI{direction}{type_dimension}分布（本期{total:,}条独立通话记录）")

        type_table = doc.add_table(rows=1, cols=4)
        for idx, header in enumerate([type_dimension, f"{direction}量（次）", "占比（%）", "已接听（次）"]):
            type_table.cell(0, idx).text = header
        if single_script and topic_counter:
            topic_base = sum(topic_counter.values())
            for name, count in type_items:
                row = type_table.add_row().cells
                row[0].text = name
                row[1].text = f"{count:,}"
                row[2].text = f"{count / topic_base * 100:.1f}%"
                row[3].text = f"{sum(1 for d in records if name in parse_tags(d.get('通话标签')) and d.get('通话状态') == '已接听'):,}"
        else:
            for name, count in script_counts.most_common():
                row = type_table.add_row().cells
                row[0].text = call_type_label(name)
                row[1].text = f"{count:,}"
                row[2].text = f"{count / total * 100:.1f}%"
                row[3].text = f"{sum(1 for d in records if d.get('话术名称') == name and d.get('通话状态') == '已接听'):,}"
        set_table_widths(type_table, [6.2, 3.0, 3.0, 3.8])
        style_table(type_table, header_rows=1, title_rows=0, banded=True)
        add_caption(doc, f"表{tab_base}  AI{direction}{type_dimension}统计")

        add_heading(doc, f"{part_prefix}二、{direction}情况分析")
        status_note = (
            "按通话时长大于0秒的记录归入“已接听”；"
            if not field_presence["通话状态"]
            else "按通话状态字段统计；"
        )
        status_text = "、".join(
            f"{name}{count:,}条（{count / total * 100:.1f}%）"
            for name, count in status_items
        )
        add_body(
            doc,
            (
                f"{status_note}{status_text}。剔除停机、关机、空号、天盾拦截、线路盲区及黑名单共{unavailable:,}条后，"
                f"实际有效{direction}{effective:,}条；按有效{direction}口径计算接通率为{effective_connect_rate * 100:.1f}%，"
                f"按全量{direction}口径计算为{full_connect_rate * 100:.1f}%。"
                if unavailable
                else f"{status_note}{status_text}。本期未出现停机、关机、空号、天盾拦截、线路盲区及黑名单等不可达状态，"
                f"接通率为{full_connect_rate * 100:.1f}%。"
            ),
        )
        add_body(doc, "具体情况如下：", first_line=False, after=4)
        # 「外呼明细」复合大表：上半段为日期汇总，下半段为状态明细。
        # 版式要点（对应客户反馈的观感问题）：
        # 1. 由 12 列收紧为 10 列，去掉原先末尾无内容的空列，避免右侧留白带；
        # 2. 标题行不再固定超高行高，改为按内容自适应，消除大片空白；
        # 3. 上下两段用深色分段头分隔，层级一眼可辨；
        # 4. 数值列右对齐、名称列左对齐，数字不再参差。
        AMOUNT_COLS = 10
        block = doc.add_table(rows=4 + len(status_items), cols=AMOUNT_COLS)

        def fill(row_index: int, spans: list) -> None:
            for start_col, end_col, text in spans:
                block.cell(row_index, start_col).text = text

        # 第 0 行：整表标题
        fill(0, [(0, AMOUNT_COLS - 1, f"{getattr(args, 'part_label', '')}{args.customer_name}AI{direction}汇总表")])

        # 第 1-2 行：日期汇总
        fill(1, [
            (0, 0, "日期"),
            (1, 1, f"{direction}总量"),
            (2, 2, "空关停/拦截"),
            (3, 3, f"实际{direction}"),
            (4, 4, "已接听"),
            (5, 5, "未接"),
            (6, 6, "其他"),
            (7, 7, "拒接"),
            (8, 8, "无法接通"),
            (9, 9, "接通率"),
        ])
        fill(2, [
            (0, 0, period_short),
            (1, 1, f"{total:,}"),
            (2, 2, f"{unavailable:,}"),
            (3, 3, f"{effective:,}"),
            (4, 4, f"{status_counts['已接听']:,}"),
            (5, 5, f"{status_counts['未接']:,}"),
            (6, 6, f"{other_count:,}"),
            (7, 7, f"{status_counts['拒接']:,}"),
            (8, 8, f"{status_counts['无法接通']:,}"),
            (9, 9, f"{effective_connect_rate * 100:.1f}%"),
        ])

        # 第 3 行：状态明细分段头
        fill(3, [
            (0, 1, "通话状态"),
            (2, 5, "通话量（次）"),
            (6, 9, "占总通话量（%）"),
        ])

        # 状态明细行
        for offset, (name, count) in enumerate(status_items):
            row_index = 4 + offset
            fill(row_index, [
                (0, 1, name),
                (2, 5, f"{count:,}"),
                (6, 9, f"{count / total * 100:.1f}%"),
            ])

        # 合并单元格（写在文本之后，避免网格缩短导致索引越界）
        block.cell(0, 0).merge(block.cell(0, AMOUNT_COLS - 1))
        for start_col, end_col in [(0, 1), (2, 5), (6, 9)]:
            block.cell(3, start_col).merge(block.cell(3, end_col))
            for offset in range(len(status_items)):
                row_index = 4 + offset
                block.cell(row_index, start_col).merge(block.cell(row_index, end_col))

        # 复合表含大量合并单元格，必须同步 tblGrid 才能保留差异化列宽
        set_grid_widths(
            block,
            [3.52, 1.62, 2.18, 1.62, 1.42, 1.24, 1.24, 1.26, 1.66, 1.63],
        )
        style_table(block, header_rows=2, title_rows=1, banded=False)
        # 收紧左右边距，避免「外呼总量」「空关停/拦截」等列名折成两行
        for row in block.rows:
            for cell in row.cells:
                set_cell_margins(cell, top=60, start=45, bottom=60, end=45)

        # 收紧标题行行高，去掉过大的留白
        title_tr = block.rows[0]._tr
        tr_pr = title_tr.get_or_add_trPr()
        existing = tr_pr.find(qn("w:trHeight"))
        if existing is not None:
            tr_pr.remove(existing)
        h = OxmlElement("w:trHeight")
        h.set(qn("w:val"), str(int(0.72 * 567)))
        h.set(qn("w:hRule"), "atLeast")
        tr_pr.append(h)

        # 分段头用深色，突出上下两段层级
        for cell in block.rows[3].cells:
            set_cell_shading(cell, NAVY)
            for p_ in cell.paragraphs:
                for run in p_.runs:
                    set_run_font(run, size=9.0, bold=True, color="FFFFFF")

        # 日期列内容较长，字号略小以保证整段区间单行显示
        for row_index in (2,):
            for run in block.cell(row_index, 0).paragraphs[0].runs:
                run.font.size = Pt(8.4)

        # 数值右对齐、文本左对齐
        name_cols = {0}
        for ri in range(1, len(block.rows)):
            for ci, cell in enumerate(block.rows[ri].cells):
                align = WD_ALIGN_PARAGRAPH.LEFT if ci in name_cols else WD_ALIGN_PARAGRAPH.RIGHT
                for p_ in cell.paragraphs:
                    p_.alignment = align

        add_caption(doc, f"表{tab_base + 1}  通话状态明细（分母为本期独立通话记录）")

        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.add_run().add_picture(str(chart_status), width=Inches(5.95))
        add_caption(doc, f"图{fig_base + 1}  AI{direction}通话状态分布")

        add_heading(doc, f"{part_prefix}三、通话时长分析")
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.add_run().add_picture(str(chart_duration), width=Inches(5.75))
        add_caption(doc, f"图{fig_base + 2}  已接听通话时长分布")
        if not answered_seconds:
            add_body(
                doc,
                "本期纳入记录中已接听通话为0条，通话时长不形成统计结果；本节图表按0条已接听通话呈现，接通情况见第二节。",
            )
        else:
            top_name, top_count = max(duration_buckets, key=lambda item: item[1])
            bucket_text = "、".join(f"{name}{count:,}条（{count / len(answered) * 100:.1f}%）" for name, count in duration_buckets)
            add_body(
                doc,
                (
                    f"本期已接听通话平均时长为{avg_seconds:.1f}秒，中位数为{median_seconds:.0f}秒，其中60秒以上通话{over_60:,}条，占已接听通话的{over_60 / len(answered) * 100:.1f}%。时长区间分布为{bucket_text}，其中{top_name}区间条数最多，为{top_count:,}条；本期未提供通话文本，时长数据仅用于描述通话分布，不对话术效果作判断。"
                    if not has_transcript
                    else f"本期已接听通话平均时长为{avg_seconds:.1f}秒，中位数为{median_seconds:.0f}秒，其中60秒以上通话{over_60:,}条，占已接听通话的{over_60 / len(answered) * 100:.1f}%。时长区间分布为{bucket_text}，其中{top_name}区间条数最多，为{top_count:,}条；时长分布用于描述通话时长，不单独作为宣防完成度判断依据。"
                ),
            )

        add_heading(doc, "系统通话分析", level=2)
        # 2026-11 模板定稿：本节直接统计数据源的「通话标签」字段
        # （DLC call_tags，多值，分号分隔），不再从通话文本推断受骗状态。
        # call_tags 为空表示该通话未生成标签，不计入占比分母。
        tag_counter: Counter = Counter()
        tagged_calls = 0
        for record in records:
            tags = parse_tags(record.get("通话标签"))
            if tags:
                tagged_calls += 1
                for tag in tags:
                    tag_counter[str(tag).strip()] += 1

        # 表中展示的标签顺序（只取核心语义，命中才展示）
        display_tags = [
            "已被骗", "未被骗",
            "已报警", "未报警",
            "宣传成功", "重点已宣传", "预警准确", "自主识诈",
            "非诈骗", "疑似存在风险", "高危群众",
            # 接通质量类标签：呼出场景下「语音助手挂机」占比最高，必须入表
            "语音助手挂机", "质疑是机器人", "在忙",
            "多次拨打", "未接通", "已卸载", "已人工宣防",
        ]
        shown_tags = [(t, tag_counter.get(t, 0)) for t in display_tags if tag_counter.get(t, 0) > 0]
        tag_base = tagged_calls or 1

        def _tag_count(name: str) -> int:
            return tag_counter.get(name, 0)

        victim_count = _tag_count("已被骗")
        not_victim_count = _tag_count("未被骗")
        reported_count = _tag_count("已报警")
        not_reported_count = _tag_count("未报警")
        promo_count = _tag_count("宣传成功")
        accurate_count = _tag_count("预警准确")
        nonfraud_count = _tag_count("非诈骗")
        risky_count = _tag_count("疑似存在风险")
        # 同一通话同时出现互斥标签时（如「已被骗」与「未被骗」并存），
        # 两条计数都会累加，需在正文如实说明，避免读者把两项直接相加。
        conflict_count = sum(
            1
            for record in records
            if {"已被骗", "未被骗"} <= {str(t).strip() for t in parse_tags(record.get("通话标签"))}
        )

        add_body(
            doc,
            (
                f"受骗状态方面，已被骗{victim_count:,}条、未被骗{not_victim_count:,}条；"
                f"报警情况方面，已报警{reported_count:,}条、未报警{not_reported_count:,}条；"
                f"宣传结果方面，宣传成功{promo_count:,}条、预警准确{accurate_count:,}条、"
                f"非诈骗{nonfraud_count:,}条、疑似存在风险{risky_count:,}条。"
                f"标签仅覆盖已生成标签的通话（本期{tagged_calls:,}条，占全部记录的"
                f"{tagged_calls / total * 100:.1f}%），未生成标签的通话不计入占比分母；"
                f"多值标签按出现次数分别计入，其中同时命中「已被骗」与「未被骗」的通话"
                f"{conflict_count:,}条，两项不建议直接相加。"
                if tagged_calls
                else "本期通话记录未生成系统通话标签，本节不呈现标签分布；数据建设重点见下。"
            ),
        )
        add_caption(doc, f"表{tab_base + 2}  通话标签（系统标签）分析")
        profile = doc.add_table(rows=1, cols=3)
        for idx, value in enumerate(["通话标签", "通话量（次）", "占已标注通话（%）"]):
            profile.cell(0, idx).text = value
        rows_out = []
        for tag_name, count in shown_tags:
            rows_out.append([tag_name, f"{count:,}", f"{count / tag_base * 100:.1f}%"])
        # 多值字段：标签命中数之和大于通话数，合计以「已标注通话数」为口径
        rows_out.append(["已标注通话合计", f"{tagged_calls:,}", "—"])
        for values in rows_out:
            cells = profile.add_row().cells
            for idx, value in enumerate(values):
                cells[idx].text = value
        set_grid_widths(profile, [7.2, 4.0, 4.6])
        style_table(profile, header_rows=1, title_rows=0, banded=True)
        add_body(
            doc,
            (
                f"本期系统标签明确记录语音助手挂机{_tag_count('语音助手挂机'):,}条、"
                f"质疑是机器人{_tag_count('质疑是机器人'):,}条、在忙{_tag_count('在忙'):,}条；"
                "本期确定的优化动作聚焦于无有效对话识别退出、机器人身份自证与拉黑拦截处理，"
                "以及宣传结果标签的回传完整性。"
                if tagged_calls
                else "本期通话记录未生成系统通话标签，未对无有效对话、机器人身份识别等场景作标签层判定；"
                "本期数据建设重点是打通通话标签回传链路。"
            ),
        )

        doc.add_page_break()
        add_heading(doc, "待优化案例", level=2)
        add_body(
            doc,
            (
                "本期未提供通话文本，依据对话内容选取待优化案例的规则未形成可展示案例；数据补齐动作见本节说明。"
                if not has_transcript
                else f"以下列出本期通话文本中有原文依据的{len(pending_cases)}条待优化案例；每条均附通话记录ID及实际对话片段。"
            ),
            first_line=False,
            after=8,
        )
        if args.case_layout == "compact":
            add_case_table_compact(
                doc,
                ["通话记录id", "问题", "优化动作"],
                pending_cases,
                [3.6, 8.6, 4.0],
                PALE_YELLOW,
                f"表{tab_base + 3}  待优化案例清单",
                ["id", "finding", "action"],
            )
        else:
            add_case_table(
                doc,
                ["序号", "场景", "通话内容卡片", "发现与影响", "优化动作"],
                pending_cases,
                [0.8, 2.0, 5.0, 4.0, 4.4],
                PALE_YELLOW,
                f"表{tab_base + 3}  待优化案例清单",
            )

        add_heading(doc, "优秀案例", level=2)
        add_body(
            doc,
            (
                "本期未提供通话文本，依据对话内容选取优秀案例的规则未形成可展示案例；报告不以意向标签替代通话内容评价。"
                if not has_transcript
                else (
                    f"以下列出本期通话文本中有原文依据的{len(excellent_cases)}条优秀案例；每条均附通话记录ID，可从对话中核实用户回应、风险提醒和结束语。"
                    if excellent_cases
                    else "本期通话文本中未筛选出同时满足用户明确行动或确认、匹配场景的风险提醒及清晰结束语条件的优秀案例；报告不以标签替代对话证据。"
                )
            ),
            first_line=False,
            after=8,
        )
        if args.case_layout == "compact":
            add_case_table_compact(
                doc,
                ["通话记录id", "备注"],
                excellent_cases,
                [3.6, 12.6],
                PALE_GREEN,
                f"表{tab_base + 4}  优秀案例清单",
                ["id", "finding"],
            )
        else:
            add_case_table(
                doc,
                ["序号", "场景", "通话内容卡片", "优秀表现", "标准化动作"],
                excellent_cases,
                [0.8, 2.0, 5.0, 4.0, 4.4],
                PALE_GREEN,
                f"表{tab_base + 4}  优秀案例清单",
            )

        add_heading(doc, f"{part_prefix}五、后续的AI智能度训练优化")
        add_body(doc, f"围绕本次巡检结果，本期确定以下AI{direction}优化动作：", first_line=False)
        if not has_transcript:
            add_body(doc, "1、在通话记录中补充可审阅的通话文本字段，并确保与通话记录id一一对应。")
            add_body(doc, "2、将通话状态、通话时长、通话开始时间和通话结束时间拆分为独立标准字段，保留原始字段含义。")
            add_body(doc, "3、将意向标签与实际处置结果分离统计，形成接通、转人工、处置完成和用户反馈等可追踪指标。")
            add_body(doc, "4、完成通话文本接入后，按流程节点泄漏、重复追问、角色混淆、错误分支和闭环完整度建立案例质检规则。")
        elif args.call_direction == "inbound":
            add_body(doc, "1、缩短开场身份播报与风险提示的连续长段落，把核实问题前置，减少接通后10秒内的短时挂断。")
            add_body(doc, "2、完善市民反问与情绪表达的承接分支，避免连续重复播报同一段提醒内容。")
            add_body(doc, "3、对「已被骗」通话直接给出报警引导与止损步骤，并在通话结束时明确是否需要人工跟进。")
            add_body(doc, "4、统一通话标签回传口径，让每通已接听通话都有可统计的受骗状态与宣传结果标签。")
        else:
            add_body(doc, "1、完善用户明确否认、未下载、已卸载等高频分支，完成一次必要核实后直接进入简短提醒和结束语。")
            add_body(doc, "2、为已播报的风险提示设置会话级完成标记，用户确认后仅补充缺失动作，避免重复播报整段内容。")
            add_body(doc, "3、增加留言、语音信箱和连续无用户回应识别，命中后礼貌结束并单独计入无效接通。")
            add_body(doc, "4、将资金投入、APP安装、本人使用和用户配合等字段与处置结果关联统计，形成宣防闭环指标。")

        doc.core_properties.title = f"{report_title}（{period}）"
        doc.core_properties.subject = f"AI{direction}巡检报告"
        doc.core_properties.author = "百应"
        doc.save(Path(args.output))
        print(args.output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="从AI通话记录Excel生成客户巡检报告")
    parser.add_argument("--calls", type=Path, help="通话记录文件路径（xlsx 或 csv）；单份报告必填")
    parser.add_argument("--customer-name", required=True, help="客户名称，用于标题、页脚和汇总表")
    parser.add_argument("--output", required=True, type=Path, help="输出DOCX路径")
    parser.add_argument("--title", help="报告标题，默认使用“客户名称+AI外呼巡检报告”")
    parser.add_argument(
        "--call-direction",
        choices=["outbound", "inbound"],
        default="outbound",
        help="通话方向：outbound=外呼（默认），inbound=呼入热线，用于调整标题与指标措辞",
    )
    parser.add_argument("--period", help="报告展示周期；不传时使用记录中的最早开始时间至最晚结束时间")
    parser.add_argument("--inbound-calls", type=Path, help="呼入通话记录文件（双部分报告的第一部分）")
    parser.add_argument("--outbound-calls", type=Path, help="呼出通话记录文件（双部分报告的第二部分）")
    parser.add_argument("--logo", type=Path, help="可选logo图片路径，默认使用skill内置logo")
    parser.add_argument(
        "--skip-case",
        help="按场景关键词跳过指定案例，多个关键词用逗号分隔（例如：流程节点信息外显）",
    )
    parser.add_argument(
        "--case-layout",
        choices=["detailed", "compact"],
        default="detailed",
        help="案例表版式：detailed=5列含通话卡片(默认)，compact=按通话记录id的精简表",
    )
    args = parser.parse_args()
    OUTPUT = args.output
    if args.inbound_calls and args.outbound_calls:
        # 双部分报告：两部分数据各自独立生成后按版面合并，不做任何跨方向汇总
        if args.period is None:
            args.period = None
        build_dual_report(args)
    elif args.inbound_calls or args.outbound_calls:
        parser.error("--inbound-calls 与 --outbound-calls 必须同时提供")
    else:
        if not args.calls:
            parser.error("单份报告需要 --calls；双部分报告请使用 --inbound-calls 与 --outbound-calls")
        main(args)
