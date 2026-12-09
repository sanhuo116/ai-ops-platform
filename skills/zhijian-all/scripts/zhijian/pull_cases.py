#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按场景租户拉取通话记录并生成自测案例。

三种数据来源（优先级从高到低）：
1. --data-dir 指定的本地呼入记录 xlsx（离线，推荐：已有定时任务落盘数据）
2. 场景 scenario.json 里 pull_cmd 指定的平台拉取命令（如 node pull.mjs）
3. 仅输出空壳（人工投放）

抽样策略（"合适的40通"）：
- 按日期分层，每天均匀抽；优先覆盖不同话题/结论
- 引擎预跑一遍：保留不合格通话（上限 ~1/3）+ 合格通话，保证红绿都有
- 去重 call_id；turns>=4（太短的接通即挂无质检价值）

输出（scenarios/<场景>/cases/）：
- pulled_calls.xlsx    40 通原始记录（call_id/日期/转写/引擎预判）
- pulled_cases.json    自测案例草稿（期望=引擎预判，需人工复核后转正）
- 人工复核通过后把条目并入 cases.py 或 pulled_cases.py 供 selftest 回归
"""
from __future__ import annotations

import argparse
import json
import random
import sys
from collections import defaultdict
from pathlib import Path

_SKILL = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(_SKILL / "scripts"))


def build_engine(scenario: str):
    from zhijian.core import load_scenario, RuleEngine
    from zhijian.facts import build_factbase
    from zhijian.grounding import Grounding

    sc = load_scenario(scenario)
    eng = RuleEngine(sc)
    assets = _SKILL / "scenarios" / scenario / "assets"
    if assets.exists():
        eng.fb = build_factbase(assets)
        eng.g = Grounding.build(eng.fb, sc.lexicon)
    eng.lx = sc.lexicon
    return sc, eng


def collect_calls(data_dir: Path):
    from zhijian.transcript import load_calls
    calls = {}
    for f in sorted(data_dir.glob("呼入记录_*.xlsx")):
        try:
            for c in load_calls(f):
                if c.call_id not in calls and len(c.turns) >= 4:
                    calls[c.call_id] = c
        except Exception as e:
            print(f"  跳过 {f.name}: {e}")
    return calls


def stratified_sample(calls: dict, n: int, eng, fail_ratio: float = 0.34):
    """按日分层 + 结论配比抽样。返回 (sampled, preview_rows)。"""
    by_day = defaultdict(list)
    verdicts = {}
    for cid, c in calls.items():
        rep = eng.inspect(c)
        verdicts[cid] = rep
        day = str((c.meta or {}).get("呼叫开始时间", ""))[:10] or "unknown"
        by_day[day].append(cid)
    days = sorted(by_day)
    per_day = max(1, n // max(1, len(days)))
    rng = random.Random(20261125)  # 固定种子：可复现
    sampled = []
    # 先保证不合格名额
    fails = [cid for cid, r in verdicts.items() if r.verdict == "不合格"]
    rng.shuffle(fails)
    quota_fail = min(len(fails), int(n * fail_ratio))
    sampled.extend(fails[:quota_fail])
    # 再按天均匀补合格
    need = n - len(sampled)
    per = max(1, need // max(1, len(days)))
    for d in days:
        pool = [cid for cid in by_day[d]
                if cid not in sampled and verdicts[cid].verdict == "合格"]
        rng.shuffle(pool)
        sampled.extend(pool[:per])
        if len(sampled) >= n:
            break
    # 不足则用剩余合格补齐
    if len(sampled) < n:
        rest = [cid for cid in calls if cid not in sampled]
        rng.shuffle(rest)
        sampled.extend(rest[: n - len(sampled)])
    return sampled[:n], verdicts


def main():
    ap = argparse.ArgumentParser(description="拉取通话生成自测案例")
    ap.add_argument("scenario")
    ap.add_argument("--tenant", default=None, help="租户ID（缺省读 scenario.json）")
    ap.add_argument("-n", type=int, default=40)
    ap.add_argument("--data-dir", default=str(Path.home() / "Library/Application Support/dsh-inbound/output"))
    ap.add_argument("--fail-ratio", type=float, default=0.34)
    args = ap.parse_args()

    sc, eng = build_engine(args.scenario)
    tenant = args.tenant or sc.tenant_id
    print(f"场景={args.scenario} 租户={tenant} 目标={args.n}通")

    data_dir = Path(args.data_dir)
    calls = collect_calls(data_dir)
    print(f"本地数据池: {len(calls)} 通（去重、turns>=4）")
    if not calls:
        print("本地无数据；请先用平台拉取命令落盘 xlsx 到 data-dir")
        sys.exit(1)

    sampled, verdicts = stratified_sample(calls, args.n, eng, args.fail_ratio)
    n_fail = sum(1 for cid in sampled if verdicts[cid].verdict == "不合格")
    print(f"抽样: {len(sampled)} 通（不合格 {n_fail} / 合格 {len(sampled)-n_fail}）")

    out_dir = _SKILL / "scenarios" / args.scenario / "cases"
    out_dir.mkdir(parents=True, exist_ok=True)

    # JSON 案例草稿
    items = []
    for cid in sampled:
        c = calls[cid]
        r = verdicts[cid]
        items.append({
            "call_id": cid,
            "date": str((c.meta or {}).get("呼叫开始时间", ""))[:10],
            "expect_verdict": r.verdict,
            "expect_rules": sorted({f.rule_id for f in r.redline_hits + r.deductions}),
            "score": round(r.score, 1),
            "transcript": "\n".join(
                ("AI:" if t.role == "AI" else "ME:") + t.text for t in c.turns),
            "reviewed": False,  # 人工复核后改 True
        })
    (out_dir / "pulled_cases.json").write_text(
        json.dumps({"scenario": args.scenario, "tenant": tenant,
                    "generated": "auto-labeled; 人工复核 reviewed=true 后转正"},
                   ensure_ascii=False, indent=1) + "\n" +
        json.dumps(items, ensure_ascii=False, indent=1), encoding="utf-8")

    # xlsx 记录表
    wb = None
    try:
        from openpyxl import Workbook
        wb = Workbook()
    except ImportError:
        pass
    if wb:
        ws = wb.active
        ws.title = "抽检40通"
        ws.append(["call_id", "日期", "引擎预判", "得分", "命中规则", "转写"])
        for it in items:
            ws.append([it["call_id"], it["date"], it["expect_verdict"],
                       it["score"], ",".join(it["expect_rules"]), it["transcript"]])
        wb.save(out_dir / "pulled_calls.xlsx")
    print(f"输出: {out_dir/'pulled_cases.json'}" + (" + pulled_calls.xlsx" if wb else ""))


if __name__ == "__main__":
    main()
