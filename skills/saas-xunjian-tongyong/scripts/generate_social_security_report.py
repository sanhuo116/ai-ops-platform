from __future__ import annotations

import argparse
import re
import statistics
import tempfile
from collections import Counter
from datetime import datetime
from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor

from generate_report import (
    DEFAULT_LOGO,
    add_case_table,
    draw_case_card,
    draw_donut,
    dedupe_records,
    parse_seconds,
    parse_tags,
)
from report_helpers import (
    GRAY,
    NAVY,
    PALE_BLUE,
    PALE_GREEN,
    PALE_YELLOW,
    TEXT,
    add_caption,
    add_header_footer,
    add_heading,
    add_body,
    set_para,
    set_repeat_table_header,
    set_table_widths,
    style_table,
)


def speaker_turns(transcript: str, speaker: str) -> list[str]:
    pattern = rf"(?:^|[\n|])(?:\d+:)?{speaker}:(.*?)(?=[\n|](?:\d+:)?(?:AI|ME):|$)"
    return [match.group(1).strip() for match in re.finditer(pattern, str(transcript or "")) if match.group(1).strip()]


def line_label(record: dict) -> str:
    script = str(record.get("话术名称") or "")
    scene = str(record.get("呼入场景") or "")
    if "岱山" in script or "岱山" in scene:
        return "岱山县"
    if "普陀" in script or "普陀" in scene:
        return "普陀区"
    if "定海" in script or "定海" in scene:
        return "定海区"
    return "舟山市本级"


def format_period(value: str) -> str:
    return value.replace("年", ".").replace("月", ".").replace("日", "")


def select_case(records: list[dict], predicate, score, exclude_ids: set[str] | None = None) -> dict:
    exclude_ids = exclude_ids or set()
    candidates = [
        record
        for record in records
        if str(record.get("通话记录") or "").strip()
        and str(record.get("通话记录id") or "") not in exclude_ids
        and predicate(record)
    ]
    if candidates:
        return max(candidates, key=score)
    fallback = [
        record
        for record in records
        if str(record.get("通话记录") or "").strip()
        and str(record.get("通话记录id") or "") not in exclude_ids
    ]
    return max(fallback, key=lambda record: len(str(record.get("通话记录") or ""))) if fallback else {}


def make_case(
    no: str,
    scene: str,
    record: dict,
    finding: str,
    action: str,
    accent: str,
) -> dict:
    return {
        "no": no,
        "scene": scene,
        "record": record,
        "finding": finding,
        "action": action,
        "accent": accent,
    }


def add_simple_table(doc: Document, headers: list[str], rows: list[list[str]], widths: list[float], caption: str) -> None:
    add_caption(doc, caption)
    table = doc.add_table(rows=1, cols=len(headers))
    for index, header in enumerate(headers):
        table.cell(0, index).text = header
    for row_data in rows:
        cells = table.add_row().cells
        for index, value in enumerate(row_data):
            cells[index].text = value
    set_repeat_table_header(table.rows[0])
    set_table_widths(table, widths)
    style_table(table, header_rows=1, title_rows=0, banded=True)


def build(args: argparse.Namespace) -> None:
    records, duplicate_rows, field_presence = dedupe_records(args.calls)
    total = len(records)
    answered = [record for record in records if record.get("通话状态") == "已接听"]
    answered_seconds = [parse_seconds(record.get("通话时长")) for record in answered]
    transcripts = [record for record in records if str(record.get("通话记录") or "").strip()]
    labels = Counter(tag for record in records for tag in parse_tags(record.get("通话标签")))
    line_counts = Counter(line_label(record) for record in records)
    status_counts = Counter(record.get("通话状态") for record in records)
    transfer_records = sum("转人工" in parse_tags(record.get("通话标签")) for record in records)
    transfer_text_records = sum(
        "转人工" in " ".join(speaker_turns(record.get("通话记录", ""), "ME"))
        for record in records
    )

    starts = []
    for record in records:
        value = record.get("通话开始时间")
        if isinstance(value, datetime):
            starts.append(value)
        elif value:
            try:
                starts.append(datetime.fromisoformat(str(value)))
            except ValueError:
                pass
    period = args.period or (
        f"{min(starts).year}年{min(starts).month}月{min(starts).day}日-"
        f"{max(starts).year}年{max(starts).month}月{max(starts).day}日"
        if starts
        else "本期"
    )
    avg_seconds = statistics.mean(answered_seconds) if answered_seconds else 0
    median_seconds = statistics.median(answered_seconds) if answered_seconds else 0
    over_60 = sum(seconds >= 60 for seconds in answered_seconds)
    duration_buckets = [
        ("0-10秒", sum(seconds <= 10 for seconds in answered_seconds)),
        ("11-30秒", sum(11 <= seconds <= 30 for seconds in answered_seconds)),
        ("31-60秒", sum(31 <= seconds <= 60 for seconds in answered_seconds)),
        ("61-120秒", sum(61 <= seconds <= 120 for seconds in answered_seconds)),
        ("121秒以上", sum(seconds >= 121 for seconds in answered_seconds)),
    ]

    themes = [
        ("转人工", ["转人工"]),
        ("参保与缴费", ["参保", "缴费"]),
        ("灵活就业", ["灵活就业"]),
        ("社保转移接续", ["转移"]),
        ("养老待遇与退休", ["养老", "退休"]),
        ("停保与减员", ["停保", "减员"]),
        ("社保查询", ["查询"]),
        ("补缴与缴费记录", ["补缴", "缴费"]),
        ("医保边界咨询", ["医疗保险", "医保"]),
        ("失业待遇", ["失业"]),
    ]
    theme_rows = []
    for theme, keywords in themes:
        count = sum(
            all(
                keyword in " ".join(speaker_turns(record.get("通话记录", ""), "ME"))
                for keyword in keywords
            )
            for record in records
        )
        if count:
            theme_rows.append([theme, f"{count:,}", f"{count / total * 100:.1f}%"])

    with tempfile.TemporaryDirectory(prefix="zhoushan_social_security_report_") as asset_dir:
        assets = Path(asset_dir)
        palette = ["#3F72D8", "#40B7D7", "#F2B84B", "#E26D5A", "#61B15A", "#8E6CCB"]
        chart_line = assets / "chart_line.png"
        chart_status = assets / "chart_status.png"
        chart_duration = assets / "chart_duration.png"
        draw_donut("舟山社保智能接待线路分布", line_counts.most_common(), chart_line, palette)
        draw_donut("舟山社保通话状态分布", status_counts.most_common(), chart_status, palette)
        draw_donut("已接听通话时长分布", duration_buckets, chart_duration, palette)

        used_pending_ids = set()
        node_case = select_case(
            transcripts,
            lambda record: "条件判断-条件判断节点" in str(record.get("通话记录") or ""),
            lambda record: -len(str(record.get("通话记录") or "")),
        )
        used_pending_ids.add(str(node_case.get("通话记录id") or ""))
        non_hours_case = select_case(
            transcripts,
            lambda record: (
                "非人工接待时间" in str(record.get("通话记录") or "")
                and str(record.get("通话记录") or "").count("非人工接待时间") >= 2
                and "转人工" in str(record.get("通话记录") or "")
            ),
            lambda record: (
                str(record.get("通话记录") or "").count("非人工接待时间"),
                -len(str(record.get("通话记录") or "")),
            ),
            used_pending_ids,
        )
        used_pending_ids.add(str(non_hours_case.get("通话记录id") or ""))
        transfer_loop_case = select_case(
            transcripts,
            lambda record: str(record.get("通话记录") or "").count("人工坐席全忙") >= 2
            or str(record.get("通话记录") or "").count("如需使用智能客服") >= 3,
            lambda record: (
                str(record.get("通话记录") or "").count("人工坐席全忙")
                + str(record.get("通话记录") or "").count("如需使用智能客服"),
                -len(str(record.get("通话记录") or "")),
            ),
            used_pending_ids,
        )
        used_pending_ids.add(str(transfer_loop_case.get("通话记录id") or ""))
        wrong_branch_case = select_case(
            transcripts,
            lambda record: (
                any(
                    marker in " ".join(speaker_turns(record.get("通话记录", ""), "ME"))
                    for marker in ["有没有到账", "有没有缴费成功", "缴费有没有成功"]
                )
                and "缴费基数" in str(record.get("通话记录") or "")
            ),
            lambda record: (
                sum(
                    marker in " ".join(speaker_turns(record.get("通话记录", ""), "ME"))
                    for marker in ["有没有到账", "有没有缴费成功", "缴费有没有成功"]
                ),
                -len(str(record.get("通话记录") or "")),
            ),
            used_pending_ids,
        )
        used_pending_ids.add(str(wrong_branch_case.get("通话记录id") or ""))
        boundary_case = select_case(
            transcripts,
            lambda record: (
                "不能断交" in " ".join(speaker_turns(record.get("通话记录", ""), "ME"))
                and "挂靠" in " ".join(speaker_turns(record.get("通话记录", ""), "ME"))
                and "参保缴费、转移接续" in str(record.get("通话记录") or "")
            ),
            lambda record: -len(str(record.get("通话记录") or "")),
            used_pending_ids,
        )

        excellent_answer = select_case(
            transcripts,
            lambda record: (
                "每月缴费金额标准为997.2元至5059.8元" in str(record.get("通话记录") or "")
                and "满意" in " ".join(speaker_turns(record.get("通话记录", ""), "ME"))
                and "谢谢" in " ".join(speaker_turns(record.get("通话记录", ""), "ME"))
            ),
            lambda record: (
                len(" ".join(speaker_turns(record.get("通话记录", ""), "ME"))),
                -len(str(record.get("通话记录") or "")),
            ),
        )
        excellent_transfer = select_case(
            transcripts,
            lambda record: (
                "社会保险网报系统" in str(record.get("通话记录") or "")
                and "满意" in " ".join(speaker_turns(record.get("通话记录", ""), "ME"))
                and "没问题了" in " ".join(speaker_turns(record.get("通话记录", ""), "ME"))
            ),
            lambda record: -len(str(record.get("通话记录") or "")),
        )
        excellent_boundary = select_case(
            transcripts,
            lambda record: (
                "社保证明打印" in str(record.get("通话记录") or "")
                and "满意" in " ".join(speaker_turns(record.get("通话记录", ""), "ME"))
                and "没有了" in " ".join(speaker_turns(record.get("通话记录", ""), "ME"))
            ),
            lambda record: -len(str(record.get("通话记录") or "")),
        )

        pending_cases = [
            make_case(
                "01",
                f"流程节点标记暴露\n{line_label(node_case)}",
                node_case,
                "通话文本开场直接出现“条件判断-条件判断节点”，将内部流程标记暴露在服务对话中，影响市民对智能接待专业性和稳定性的感知。",
                "清理外显文本中的流程节点名称；内部节点仅保留在系统日志中，用户侧统一输出自然的服务开场语。",
                "#C88A00",
            ),
            make_case(
                "02",
                f"非人工时段重复承接\n{line_label(non_hours_case)}",
                non_hours_case,
                "市民明确提出转人工后，系统重复播放非人工接待时间和自助服务提示，未直接说明当前无法转接的处理路径。",
                "增加非人工时段转人工分支：一次性告知服务时间、可办理事项和12333咨询渠道，避免重复播报同一段提示。",
                "#C88A00",
            ),
            make_case(
                "03",
                f"转人工等待提示重复\n{line_label(transfer_loop_case)}",
                transfer_loop_case,
                "用户多次表达转人工诉求后，系统重复播报人工坐席繁忙及继续排队提示，未及时给出明确的等待状态、替代咨询渠道或结束路径。",
                "增加转人工状态记忆和重复播报上限；连续触发后一次性说明排队状态、智能咨询和12333咨询渠道，避免同一提示循环出现。",
                "#C88A00",
            ),
            make_case(
                "04",
                f"缴费到账查询未直答\n{line_label(wrong_branch_case)}",
                wrong_branch_case,
                "市民多次询问社保缴费是否到账或成功，AI转而播报缴费基数和月缴费区间，没有回应个人缴费结果能否查询，也未及时说明查询边界。",
                "先识别“缴费结果查询”与“缴费标准咨询”；无法读取个人账户时，明确告知查询边界，并直接提供官方查询路径或人工转接。",
                "#C88A00",
            ),
            make_case(
                "05",
                f"离职续缴问题未有效回应\n{line_label(boundary_case)}",
                boundary_case,
                "市民说明离职后原单位停止代缴，并明确提出“不能断交、如何自己缴”；AI重复播报可咨询事项菜单，未给出续缴办理路径或关键条件。",
                "识别离职后个人续缴场景，询问参保身份和当前参保状态，再说明适用办理入口、所需条件；无法确认时直接转人工并说明原因。",
                "#C88A00",
            ),
        ]
        excellent_cases = [
            make_case(
                "01",
                f"灵活就业缴费标准说明\n{line_label(excellent_answer)}",
                excellent_answer,
                "市民询问灵活就业社保月缴费金额后，AI说明缴费比例、缴费基数区间及月缴费范围；市民表示没有其他问题并作出满意评价，形成明确答复闭环。",
                "沉淀“确认参保类型→说明缴费比例与基数→列明月缴费区间→确认是否解决”的答复结构。",
                "#4E9F62",
            ),
            make_case(
                "02",
                f"单位参保办理指引\n{line_label(excellent_transfer)}",
                excellent_transfer,
                "市民咨询单位参保后，AI给出浙江政务服务网的办理路径；在市民要求重述后再次说明，市民明确表示没有其他问题并作出满意评价。",
                "保留分步骤、可复述的线上办理指引，并在答复后确认市民是否已获取所需路径。",
                "#4E9F62",
            ),
            make_case(
                "03",
                f"个人社保证明查询指引\n{line_label(excellent_boundary)}",
                excellent_boundary,
                "市民咨询个人权益记录查询后，AI说明通过浙里办查询及打印的具体步骤；市民表示已无其他问题并给出满意评价。",
                "固化“识别查询类型→说明应用入口→列出具体事项与操作→确认问题解决”的服务闭环。",
                "#4E9F62",
            ),
        ]

        for case in pending_cases + excellent_cases:
            record = case["record"]
            card_path = assets / f"case_{case['no']}_{len(case['scene'])}_{record.get('通话记录id', '')}.png"
            draw_case_card(
                "待优化案例" if case in pending_cases else "优秀案例",
                line_label(record),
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
        normal.font.name = "Arial Unicode MS"
        normal._element.rPr.rFonts.set(qn("w:eastAsia"), "Arial Unicode MS")
        normal.font.size = Pt(10.5)
        normal.font.color.rgb = RGBColor.from_string(TEXT)
        normal.paragraph_format.line_spacing = 1.5
        normal.paragraph_format.space_after = Pt(6)

        logo_path = Path(args.logo) if args.logo else DEFAULT_LOGO
        add_header_footer(doc, logo_path)
        set_para(
            doc.sections[0].footer.paragraphs[0],
            f"{args.customer_name}智能接待巡检报告",
            size=8.5,
            color=GRAY,
            align=WD_ALIGN_PARAGRAPH.CENTER,
            first_line=False,
            before=0,
            after=0,
            line=1.0,
        )

        title = args.title or f"{args.customer_name}智能接待巡检报告"
        p = doc.add_paragraph()
        set_para(
            p,
            title,
            size=20,
            bold=True,
            color=NAVY,
            align=WD_ALIGN_PARAGRAPH.CENTER,
            first_line=False,
            before=20,
            after=6,
            line=1.0,
        )
        p = doc.add_paragraph()
        set_para(
            p,
            f"接待周期：{period}",
            size=12,
            color=GRAY,
            align=WD_ALIGN_PARAGRAPH.CENTER,
            first_line=False,
            before=0,
            after=14,
            line=1.0,
        )
        add_body(
            doc,
            f"{period}{args.customer_name}智能接待共纳入{total:,}条独立通话记录；同一通话记录ID按一条通话计入。本报告所有统计、图表与案例均基于这{total:,}条独立通话记录。",
            first_line=False,
            after=10,
        )
        if duplicate_rows:
            add_body(doc, f"本期发现重复通话记录{duplicate_rows:,}条，已按通话记录ID去重后统计。", first_line=False, after=8)

        add_heading(doc, "一、咨询数据分析")
        add_body(
            doc,
            f"本期共纳入{len(line_counts)}条接待线路，其中舟山市本级{line_counts['舟山市本级']:,}条、普陀区{line_counts['普陀区']:,}条、定海区{line_counts['定海区']:,}条、岱山县{line_counts['岱山县']:,}条。已接听{status_counts['已接听']:,}条，占总通话量{status_counts['已接听'] / total * 100:.1f}%；呼损{status_counts['呼损']:,}条，占比{status_counts['呼损'] / total * 100:.1f}%。",
        )
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.add_run().add_picture(str(chart_line), width=Inches(5.95))
        add_caption(doc, f"图1  舟山社保智能接待线路分布（本期{total:,}条独立通话记录）")
        add_simple_table(
            doc,
            ["接待线路", "通话量（次）", "占比（%）"],
            [[name, f"{count:,}", f"{count / total * 100:.1f}%"] for name, count in line_counts.most_common()],
            [7.0, 4.0, 4.2],
            "表1  舟山社保智能接待线路统计",
        )

        add_heading(doc, "二、会话明细分析")
        add_body(
            doc,
            f"本期通话文本覆盖{len(transcripts):,}条，占总通话量{len(transcripts) / total * 100:.1f}%；其中标签标注“转人工”{transfer_records:,}条，占总通话量{transfer_records / total * 100:.1f}%，通话文本中出现转人工诉求{transfer_text_records:,}条。标签统计用于呈现服务分流需求，不将标签数量直接表述为人工接通成功量。",
        )
        status_items = status_counts.most_common()
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.add_run().add_picture(str(chart_status), width=Inches(5.95))
        add_caption(doc, "图2  舟山社保通话状态分布")
        add_simple_table(
            doc,
            ["通话状态", "通话量（次）", "占总通话量（%）"],
            [[name, f"{count:,}", f"{count / total * 100:.1f}%"] for name, count in status_items],
            [7.0, 4.0, 4.2],
            "表2  舟山社保通话状态统计",
        )
        transfer_label_count = labels.get("转人工", 0)
        add_body(
            doc,
            f"通话标签标注“转人工”{transfer_label_count:,}条，占总通话量{transfer_label_count / total * 100:.1f}%；主要服务分流需求集中在人工咨询衔接。通话文本中反复出现人工坐席繁忙、继续排队和智能客服切换提示，服务流程的状态记忆、重复播报控制和人工承接说明是本期重点。",
        )

        add_heading(doc, "三、通话时长分析")
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.add_run().add_picture(str(chart_duration), width=Inches(5.75))
        add_caption(doc, "图3  已接听通话时长分布")
        add_body(
            doc,
            f"本期已接听通话平均时长为{avg_seconds:.1f}秒，中位数为{median_seconds:.0f}秒，其中60秒以上通话{over_60:,}条，占已接听通话{over_60 / len(answered) * 100:.1f}%。通话时长主要集中在61-120秒区间，说明部分咨询已进入政策问答或人工衔接流程。",
        )

        add_heading(doc, "四、线上优化动作")
        add_body(
            doc,
            f"本期市民咨询主题按市民发言中的关键词统计，重点涉及转人工、参保缴费、灵活就业、社保转移接续、养老待遇与退休等事项；一条通话可涉及多个主题。以下为本期主题分布。",
            first_line=False,
        )
        add_simple_table(doc, ["业务主题", "涉及通话数（次）", "占总通话量（%）"], theme_rows, [7.0, 4.0, 4.2], "表3  市民咨询高频业务主题")
        for text in [
            "1、完善身份与事项识别。首轮区分单位职工、灵活就业人员、企业经办人及待遇领取人员，再匹配参保、缴费、停保、转移和待遇类回答。",
            "2、完善转人工状态承接。记录用户转人工意图，明确当前坐席状态、排队路径、智能咨询入口及12333咨询渠道，限制同一提示连续播报。",
            "3、补齐高频复杂事项。围绕灵活就业参保缴费、社保转移接续、停保减员、补缴记录、养老待遇和跨部门事项边界补充口语化问法及组合条件。",
            "4、建立回答闭环。对每个政策咨询同步给出结论、适用条件、办理入口、材料要求和下一步操作，避免只输出政策说明而未形成办理指引。",
        ]:
            add_body(doc, text)

        doc.add_page_break()
        add_heading(doc, "五、待优化案例")
        add_body(
            doc,
            "以下五例分别呈现流程节点外显、非人工时段重复提示、转人工等待循环、缴费结果查询未直答及离职续缴问题未有效回应。",
            first_line=False,
            after=8,
        )
        add_case_table(
            doc,
            ["序号", "场景", "通话内容卡片", "发现与影响", "优化动作"],
            pending_cases,
            [0.8, 2.0, 5.0, 4.0, 4.4],
            PALE_YELLOW,
            "表4  待优化案例清单",
        )

        add_heading(doc, "六、优秀案例")
        add_body(
            doc,
            "以下三例均包含清晰的政策或办理指引，并在对话中获得市民确认，体现缴费政策说明、单位参保办理和个人社保证明查询的服务闭环。",
            first_line=False,
            after=8,
        )
        add_case_table(
            doc,
            ["序号", "场景", "通话内容卡片", "优秀表现", "标准化动作"],
            excellent_cases,
            [0.8, 2.0, 5.0, 4.0, 4.4],
            PALE_GREEN,
            "表5  优秀案例清单",
        )

        add_heading(doc, "七、后续优化重点")
        add_body(doc, "围绕本次巡检结果，本期确定以下智能接待优化动作：", first_line=False)
        for text in [
            "1、将内部流程节点与用户侧话术彻底分离，统一规范开场、转人工、排队和结束语。",
            "2、建立“转人工”会话级状态记忆，明确人工坐席忙、排队中、转接成功和转接失败的差异化话术。",
            "3、围绕灵活就业、停保减员、社保转移、补缴记录和养老待遇建立组合条件问答模板，优先回答市民的核心诉求。",
            "4、将政策结论、办理条件、线上入口、线下渠道和咨询电话纳入统一答复结构，提升复杂业务的可执行性。",
        ]:
            add_body(doc, text)

        doc.core_properties.title = f"{title}（{period}）"
        doc.core_properties.subject = "智能接待巡检报告"
        doc.core_properties.author = "百应"
        args.output.parent.mkdir(parents=True, exist_ok=True)
        doc.save(args.output)
        print(args.output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="从舟山社保通话记录生成智能接待巡检报告")
    parser.add_argument("--calls", required=True, type=Path)
    parser.add_argument("--customer-name", default="舟山市社会保险事业管理中心")
    parser.add_argument("--title")
    parser.add_argument("--period", default="2026年8月1日-8月31日")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--logo", type=Path)
    build(parser.parse_args())
