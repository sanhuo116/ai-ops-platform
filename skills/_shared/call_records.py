"""Shared call-upload contract used by platform tasks and report executors."""
import argparse
import csv
import json
import math
import re
import sys
import zipfile
from pathlib import Path

FIELDS = {
    "id": ["id", "call_id", "call_instance_id", "inbound_instance_id", "instance_id", "通话记录id", "通话ID", "实例ID", "线索编号"],
    "text": ["turns", "通话记录", "通话详情", "通话内容", "对话记录", "对话内容", "通话文本", "transcript", "content", "文本", "text"],
    "role": ["speaker_type", "speaker", "role", "角色"],
    "order": ["inbound_instance_log_id", "log_id", "turn", "轮次"],
    "tpl": ["tpl", "话术名称", "外呼任务模板", "Bot名称", "robot_name", "botName", "活动名称", "campaign", "script"],
    "start": ["start_time", "通话开始时间", "开始时间", "通话时间"],
    "end": ["end_time", "通话结束时间", "结束时间"],
    "duration": ["duration", "通话时长", "通话时长(秒)", "通话时长（秒）", "时长"],
    "status": ["finish_status", "通话状态", "呼叫状态", "status"],
    "transfer": ["transfer_status", "转人工状态"],
    "company": ["company_name", "companyName", "租户名称"],
}
ROLES = {"AI": "AI", "机器人": "AI", "ME": "ME", "USER": "ME", "用户": "ME", "客户": "ME",
         "CS": "CS", "人工客服": "CS"}
LABEL = re.compile(r"^\s*(?:\d+\s*[:：]\s*)?(AI|ME|USER|用户|客户|机器人|人工客服|CS)\s*[:：]\s*(.*)$", re.S | re.I)
BOUNDARY_LABEL = re.compile(r"(?:^|\n|(?<=[。！？]))\s*(?:\d+\s*[:：]\s*)?(AI|ME|USER|用户|客户|机器人|人工客服|CS)\s*[:：]\s*", re.I)


def key(value):
    return str(value or "").strip().lstrip("\ufeff").casefold()


def pick(row, field, default=""):
    metadata = row.get("metadata") if isinstance(row.get("metadata"), dict) else {}
    by_key = {key(k): v for k, v in {**metadata, **row}.items()}
    for name in FIELDS.get(field, [field]):
        value = by_key.get(key(name))
        if value is not None and value != "":
            return value
    return default


def has_field(row, field):
    return bool({key(k) for k in row}.intersection(key(k) for k in FIELDS.get(field, [field])))


def clean(value):
    return re.sub(r"<break[^>]*>|条件判断-条件判断节点", "", str(value if value is not None else "")).strip()


def parse_turns(value, *, strict=False, preserve_human=False):
    if value is None:
        return []
    multiline = False
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return []
        if text.startswith("["):
            try:
                decoded = json.loads(text)
                if not isinstance(decoded, list):
                    raise ValueError("通话 JSON 文本须为对话数组")
                value = decoded
            except json.JSONDecodeError as error:
                raise ValueError("通话记录中的 JSON 对话数组损坏，请检查原始文本") from error
        else:
            labels = list(BOUNDARY_LABEL.finditer(text))
            if labels:
                prefix = text[:labels[0].start()].strip()
                if prefix and strict:
                    raise ValueError("上传对话需标明 AI/用户角色，例如 AI：您好\n用户：门票多少钱")
                value = [{"role": "ME", "text": prefix}] if prefix else []
                value.extend({"role": match[1], "text": text[match.end():labels[i + 1].start() if i + 1 < len(labels) else len(text)]}
                             for i, match in enumerate(labels))
            else:
                multiline = True
                value = text.splitlines()
    if not isinstance(value, list):
        raise ValueError("通话记录须为带角色的文本或对话数组")
    result = []
    for item in value:
        if isinstance(item, dict):
            text = clean(pick(item, "text"))
            label = str(pick(item, "role")).upper()
            role = ROLES.get(label)
            extra = {k: item[k] for k in ("log_id", "offset_ms") if k in item}
        else:
            text = clean(item)
            match = LABEL.match(text)
            role = ROLES.get(match[1].upper()) if match else None
            text = clean(match[2]) if match else text
            extra = {}
        if not text:
            continue
        if multiline and role is None and result:
            result[-1]["text"] += "\n" + text
            continue
        if role is None and strict:
            raise ValueError("上传对话需标明 AI/用户角色，例如 AI：您好\n用户：门票多少钱")
        role = role or "ME"
        if role == "CS" and not preserve_human:
            role = "ME"
        result.append({"role": role, "text": text, **extra})
    return result


def read_rows(file):
    """Decode cells once; preserve original columns and metadata for statistics."""
    file = Path(file)
    if file.suffix.lower() == ".jsonl":
        with file.open(encoding="utf-8-sig") as source:
            for number, line in enumerate(source, 1):
                if line.strip():
                    try:
                        row = json.loads(line)
                        if not isinstance(row, dict):
                            raise ValueError("须为 JSON 对象")
                    except ValueError as error:
                        raise ValueError(f"通话 JSONL 第 {number} 行无效：{error}") from error
                    yield row
        return
    if file.suffix.lower() == ".csv":
        csv.field_size_limit(10**9)
        with file.open(encoding="utf-8-sig", newline="") as source:
            yield from _table_rows(csv.reader(source))
        return
    if file.suffix.lower() in (".xlsx", ".xls", ".xlsm"):
        if file.suffix.lower() == ".xls" and not zipfile.is_zipfile(file):
            import xlrd
            book = xlrd.open_workbook(file, on_demand=True)
            try:
                sheet = book.sheet_by_index(0)
                yield from _table_rows([xlrd.xldate_as_datetime(cell.value, book.datemode) if cell.ctype == xlrd.XL_CELL_DATE else cell.value
                                        for cell in sheet.row(i)] for i in range(sheet.nrows))
            finally:
                book.release_resources()
        else:
            from openpyxl import load_workbook
            # A few exports have incorrect A1 dimensions; stream actual cells instead.
            with file.open("rb") as source:
                book = load_workbook(source, read_only=True, data_only=True)
                try:
                    sheet = book.worksheets[0]
                    sheet.reset_dimensions()
                    yield from _table_rows(sheet.iter_rows(values_only=True))
                finally:
                    book.close()
        return
    raise ValueError("不支持的通话文件格式，支持 .xlsx/.xls/.csv/.jsonl")


def _table_rows(values):
    header = None
    for row in values:
        if not any(value is not None and str(value).strip() for value in row):
            continue
        if header is None:
            header = [str(value if value is not None else "").strip().lstrip("\ufeff") for value in row]
        else:
            yield {name: row[index] if index < len(row) else None for index, name in enumerate(header)}


def group_records(rows, *, require_text=True):
    """Merge per-turn inbound exports; retain metadata and the real turn order."""
    records = []
    grouped = {}
    for index, row in enumerate(rows):
        if require_text and not has_field(row, "text"):
            raise ValueError("未识别到通话文本列，请提供「通话记录」「通话详情」或 content 列")
        if not has_field(row, "role") or isinstance(pick(row, "text"), list):
            records.append(row)
            continue
        rid = str(pick(row, "id")).strip()
        if not rid:
            raise ValueError("逐轮通话记录缺少通话ID，请提供 inbound_instance_id 或「通话记录id」")
        if rid not in grouped:
            entry = {**row, "turns": [], "_order_reliable": True}
            grouped[rid] = {"row": entry, "turns": [], "orders": set()}
            records.append(entry)
        entry = grouped[rid]
        order = pick(row, "order", None)
        try:
            order = int(order)
        except (TypeError, ValueError):
            order = index
            entry["row"]["_order_reliable"] = False
        else:
            if order in entry["orders"]:
                raise ValueError("同一通话的轮次ID重复，请核对原始文件")
            entry["orders"].add(order)
        text = pick(row, "text")
        if clean(text):
            entry["turns"].append((order, {"role": pick(row, "role"), "text": text, "log_id": str(order)}))
    for entry in grouped.values():
        entry["row"]["turns"] = [turn for _, turn in sorted(entry["turns"], key=lambda pair: pair[0])]
    return records


def read_records(file, *, require_text=True):
    return group_records(read_rows(file), require_text=require_text)


def seconds(value):
    if value is None or str(value).strip() == "":
        return None
    text = str(value).strip()
    if text.casefold() in {"\\n", "n/a", "nan", "null", "none", "-", "--", "未知"}:
        return None
    try:
        number = float(text)
        if not math.isfinite(number) or number < 0:
            raise ValueError("时长须为非负有限数值")
        return number
    except ValueError:
        pass
    if re.fullmatch(r"\d+:\d{1,2}(?::\d{1,2})?", text):
        result = 0
        for part in text.split(":"):
            result = result * 60 + int(part)
        return float(result)
    match = re.fullmatch(r"(?:通话)?\s*(?:(\d+(?:\.\d+)?)\s*分(?:钟)?)?\s*(?:(\d+(?:\.\d+)?)\s*秒)?", text)
    if match and any(match.groups()):
        return float(match[1] or 0) * 60 + float(match[2] or 0)
    raise ValueError("通话时长格式无效，例如 60、60秒、1分30秒或00:01:30")


def calls_from_records(records):
    calls = []
    for index, row in enumerate(records):
        turns = parse_turns(pick(row, "text"))
        if not turns:
            continue
        start = str(pick(row, "start"))
        metadata = dict(row["metadata"]) if isinstance(row.get("metadata"), dict) else {}
        for field, name in {"start": "start_time", "end": "end_time", "duration": "duration",
                            "status": "finish_status", "transfer": "transfer_status"}.items():
            value = pick(row, field, None)
            if value is not None and value != "":
                metadata.setdefault(name, value)
        calls.append({"id": str(pick(row, "id", f"row{index}")), "turns": turns,
                      "tpl": str(pick(row, "tpl")), "day": str(row.get("day") or start[:10]),
                      "start_time": start, "robotName": str(pick(row, "tpl")),
                      "companyName": str(pick(row, "company")), "metadata": metadata})
    return calls


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("file", nargs="?")
    args = parser.parse_args()
    if args.file:
        result = calls_from_records(read_records(args.file))
    else:
        data = json.load(sys.stdin)
        result = calls_from_records(group_records(dict(zip(data["header"], row)) for row in data["rows"]))
    print(json.dumps(result, ensure_ascii=False, default=str))
