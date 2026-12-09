# -*- coding: utf-8 -*-
"""场景自测：跑指定场景的回归用例，报告通过率与失配明细。

用法: python selftest.py [scenario_name]
"""
from __future__ import annotations
import sys
from pathlib import Path

_SKILL = Path(__file__).resolve().parent.parent.parent


def run_selftest(scenario="lushan", verbose=True):
    sys.path.insert(0, str(_SKILL / "scripts"))
    from zhijian.core import load_scenario, RuleEngine
    from zhijian.facts import build_factbase
    from zhijian.grounding import Grounding
    from zhijian.transcript import make_call

    sc = load_scenario(scenario)
    eng = RuleEngine(sc)
    base = _SKILL / "scenarios" / scenario
    if (base / "assets").exists():
        eng.fb = build_factbase(base / "assets")
        eng.g = Grounding.build(eng.fb, sc.lexicon)
    eng.lx = sc.lexicon

    # 场景用例
    import importlib.util
    spec = importlib.util.spec_from_file_location(f"{scenario}_cases", base / "cases.py")
    cases_mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cases_mod)
    CASES = cases_mod.CASES

    ok, bad = 0, []
    for cid, desc, expect, rules, tr in CASES:
        rep = eng.inspect(make_call(cid, tr))
        hit = {f.rule_id for f in rep.redline_hits + rep.deductions}
        verdict_ok = rep.verdict == expect
        rules_ok = all(r in hit for r in rules) and (expect == "合格" or hit)
        if verdict_ok and rules_ok:
            ok += 1
            if verbose:
                print(f"  PASS {cid:26s} {rep.verdict} {sorted(hit)}")
        else:
            bad.append((cid, desc, expect, rep.verdict, sorted(hit), rules))
            if verbose:
                print(f"  FAIL {cid:26s} 期望{expect}/{rules} 实际{rep.verdict}/{sorted(hit)}")
    total = len(CASES)
    print("")
    print("自检[%s]：%d/%d 通过" % (scenario, ok, total))
    return ok, total, bad


if __name__ == "__main__":
    name = sys.argv[1] if len(sys.argv) > 1 else "lushan"
    ok, total, bad = run_selftest(name)
    sys.exit(0 if ok == total else 1)
