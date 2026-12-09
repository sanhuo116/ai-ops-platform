#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""场景化质检 CLI：xlsx 呼入记录 → 质检明细/汇总（JSON）。

用法:
  python loader.py <呼入记录.xlsx> [--scenario lushan] [--out 输出目录]
支持多文件/通配。输出: 质检明细.json / 质检汇总.json
"""
from __future__ import annotations
import argparse, json, sys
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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("inputs", nargs="+")
    ap.add_argument("--scenario", default="lushan")
    ap.add_argument("--out", default=None)
    args = ap.parse_args()
    sc, eng = build_engine(args.scenario)
    from zhijian.transcript import load_calls
    from zhijian.core import summarize
    import glob
    files = []
    for pat in args.inputs:
        files.extend(sorted(glob.glob(pat)))
    all_rows = []
    for f in files:
        if not Path(f).exists():
            continue
        calls = load_calls(Path(f))
        for c in calls:
            all_rows.append(eng.inspect(c).to_dict())
    sm = summarize([type("R", (), {"verdict": r["verdict"], "score": r["score"],
                                   "redline_hits": [], "deductions": []})() for r in all_rows])
    out = Path(args.out) if args.out else Path.cwd()
    out.mkdir(parents=True, exist_ok=True)
    (out / "质检明细.json").write_text(json.dumps(all_rows, ensure_ascii=False, indent=1), encoding="utf-8")
    (out / "质检汇总.json").write_text(json.dumps(sm, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"[{args.scenario}] {len(all_rows)} 通 → {out}")


if __name__ == "__main__":
    main()
