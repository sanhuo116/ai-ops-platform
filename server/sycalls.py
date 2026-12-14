"""Stream lead-export XLSX cells, including shared strings, into call JSONL."""
import json
import re
import sys
import tempfile
import zipfile
from array import array
from functools import lru_cache
from xml.parsers import expat
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/_shared"))
from call_records import calls_from_records, group_records, has_field, parse_turns, pick, read_rows


class PerTurnFormat(Exception):
    pass


def parse_common(xlsx, output):
    rows = list(read_rows(xlsx))
    records = group_records(rows)
    calls = calls_from_records(records)
    with open(output, "w", encoding="utf-8") as out:
        for call in calls:
            out.write(json.dumps(call, ensure_ascii=False, default=str) + "\n")
    return {"count": len(calls), "rows": len(rows), "empty": len(records) - len(calls)}


def local(name):
    return name.rsplit(":", 1)[-1]


class SharedStrings:
    """Keep text on disk and only compact offsets in memory for large exports."""

    def __init__(self, archive):
        self.file = tempfile.TemporaryFile()
        self.offsets = array("Q", [0])
        if "xl/sharedStrings.xml" not in archive.namelist():
            return
        parser = expat.ParserCreate()
        state = {"parts": [], "text": False, "phonetic": False}

        def start(name, _attrs):
            name = local(name)
            if name == "si":
                state["parts"] = []
            elif name == "rPh":
                state["phonetic"] = True
            elif name == "t":
                state["text"] = not state["phonetic"]

        def end(name):
            name = local(name)
            if name == "t":
                state["text"] = False
            elif name == "rPh":
                state["phonetic"] = False
            elif name == "si":
                self.file.write("".join(state["parts"]).encode("utf-8"))
                self.offsets.append(self.file.tell())

        parser.StartElementHandler = start
        parser.EndElementHandler = end
        parser.CharacterDataHandler = lambda text: state["parts"].append(text) if state["text"] else None
        with archive.open("xl/sharedStrings.xml") as source:
            parser.ParseFile(source)
        self.file.flush()

    @lru_cache(maxsize=4096)
    def get(self, index):
        index = int(index)
        if index < 0 or index + 1 >= len(self.offsets):
            raise ValueError("共享字符串索引无效，请重新导出 Excel 文件")
        start, stop = self.offsets[index:index + 2]
        self.file.seek(start)
        return self.file.read(stop - start).decode("utf-8")

    def close(self):
        self.get.cache_clear()
        self.file.close()


def parse_calls(xlsx, output):
    if Path(xlsx).suffix.lower() == ".xls" and not zipfile.is_zipfile(xlsx):
        return parse_common(xlsx, output)
    with zipfile.ZipFile(xlsx) as archive, open(output, "w", encoding="utf-8") as out:
        sheets = [name for name in archive.namelist() if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", name)]
        if not sheets:
            raise ValueError("Excel 中没有工作表，请上传包含通话记录的 .xlsx 文件")
        strings = SharedStrings(archive)
        state = {"cells": {}, "column": None, "type": None, "parts": [], "capture": False,
                 "phonetic": False, "header": None, "count": 0, "rows": 0, "empty": 0}
        parser = expat.ParserCreate()

        def start(name, attrs):
            name = local(name)
            if name == "row":
                state["cells"] = {}
            elif name == "c":
                match = re.match(r"([A-Z]+)", attrs.get("r", ""))
                state.update(column=match[1] if match else None, type=attrs.get("t"), parts=[], capture=False)
            elif name == "rPh":
                state["phonetic"] = True
            elif name in ("t", "v"):
                state["capture"] = not state["phonetic"]

        def end(name):
            name = local(name)
            if name in ("t", "v"):
                state["capture"] = False
            elif name == "rPh":
                state["phonetic"] = False
            elif name == "c":
                value = "".join(state["parts"])
                if state["type"] == "s" and value:
                    value = strings.get(value)
                if state["column"]:
                    state["cells"][state["column"]] = value
                state["capture"] = False
            elif name == "row":
                cells = state["cells"]
                if state["header"] is None:
                    if not any(value.strip() for value in cells.values()):
                        return
                    state["header"] = {col: value.strip().lstrip("\ufeff") for col, value in cells.items()}
                    if not has_field(dict.fromkeys(state["header"].values()), "text"):
                        raise ValueError("未识别到通话文本列：Excel 表头须包含「通话记录」或「通话详情」，例如 AI:您好、ME:我要咨询")
                    if has_field(dict.fromkeys(state["header"].values()), "role"):
                        raise PerTurnFormat()
                    return
                if not any(value.strip() for value in cells.values()):
                    return
                state["rows"] += 1
                data = {header: cells.get(col, "") for col, header in state["header"].items()}
                detail = pick(data, "text")
                turns = parse_turns(detail)
                if not turns:
                    state["empty"] += 1
                    return
                cid = pick(data, "id", "r" + str(state["count"]))
                template = pick(data, "tpl")
                out.write(json.dumps({"id": str(cid), "tpl": template, "turns": turns}, ensure_ascii=False) + "\n")
                state["count"] += 1
                if state["count"] % 50000 == 0:
                    print(f'  parsed {state["count"]} calls', file=sys.stderr, flush=True)

        parser.StartElementHandler = start
        parser.EndElementHandler = end
        parser.CharacterDataHandler = lambda text: state["parts"].append(text) if state["capture"] else None
        try:
            with archive.open(sheets[0]) as source:
                parser.ParseFile(source)
        finally:
            strings.close()
        return {key: state[key] for key in ("count", "rows", "empty")}


if __name__ == "__main__":
    try:
        result = parse_calls(sys.argv[1], sys.argv[2])
    except PerTurnFormat:
        result = parse_common(sys.argv[1], sys.argv[2])
    print(f'DONE {result["count"]}', file=sys.stderr)
    print(json.dumps(result))
