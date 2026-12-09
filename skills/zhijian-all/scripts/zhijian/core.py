# -*- coding: utf-8 -*-
"""zhijian-all 通用质检引擎（规则注册制）。

架构
----
- core.py        本文件：Finding/QualityReport/RuleEngine（注册制）+ 场景加载
- rules_generic  10 条通用规则（任何 AI 电话客服场景直接复用）
- rules_pattern  3 条模式规则（模式通用、基准随场景）
- scenarios/<场景>/  场景包：lexicon.py + rules_scene.py + assets/ + cases.py

设计原则（继承自庐山项目，全场景通用）
------------------------------------
1. 每条规则返回可审计证据（原话+轮次），不做黑箱打分。
2. 宁可漏判不可误判——放行守卫先于判罚；误判会摧毁质检可信度。
3. 红线一票否决；扣分累计 100−Σ；<80 不合格。
4. 场景特有规则通过 @register_rule 挂进引擎，不改 core。
"""
from __future__ import annotations

import importlib
import importlib.util
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional

from .transcript import Call, Turn, contains_any, extract_money, extract_phones, \
    has_question, sentences
from .lexicon_base import (TRANSFER_TRIGGERED, TRANSFER_DONE, FAREWELL,
                           PROMISE_DENIAL, CONCRETE_FACT, THIRD_PARTY_ORG,
                           _FILLER)

PASS = "合格"
FAIL = "不合格"
REVIEW = "待复核"
REDLINE = "红线"
DEDUCT = "扣分"

_SKILL_DIR = Path(__file__).resolve().parent.parent.parent  # scenarios/ 的父目录


# ---------------------------------------------------------------------------
# 场景包加载
# ---------------------------------------------------------------------------
@dataclass
class Scenario:
    """一个质检场景 = 词表 + 场景规则 + 资产 + 机器人标识。"""
    name: str
    tenant_id: str
    bot_name: str = ""
    lexicon: object = None          # 场景词表模块
    rule_ids: List[str] = field(default_factory=list)


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def load_scenario(name: str) -> Scenario:
    """加载 scenarios/<name>/。缺省文件时返回最小可用场景（纯通用规则）。"""
    base = _SKILL_DIR / "scenarios" / name
    if not base.exists():
        raise FileNotFoundError(f"场景不存在: {base}")
    lex = None
    lex_path = base / "lexicon.py"
    if lex_path.exists():
        lex = _load_module(f"zhijian.scenarios.{name}.lexicon", lex_path)
    cfg = {}
    cfg_path = base / "scenario.json"
    if cfg_path.exists():
        import json
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    sc = Scenario(
        name=name,
        tenant_id=cfg.get("tenant_id", ""),
        bot_name=cfg.get("bot_name", ""),
        lexicon=lex,
        rule_ids=cfg.get("extra_rules", []),
    )
    # 场景规则模块（rules_scene.py）在 import 时自行向引擎注册
    scene_rules = base / "rules_scene.py"
    if scene_rules.exists():
        _load_module(f"zhijian.scenarios.{name}.rules_scene", scene_rules)
    # 场景辅助基类：把 SceneBase 的方法/常量就地混入通用 RuleEngine
    sb = base / "scene_base.py"
    if sb.exists():
        mod = _load_module(f"zhijian.scenarios.{name}.scene_base", sb)
        base_cls = getattr(mod, "SceneBase", None)
        if base_cls is not None:
            for attr, val in vars(base_cls).items():
                if attr.startswith("__"):
                    continue
                setattr(RuleEngine, attr, val)
    return sc


# ---------------------------------------------------------------------------
# 规则注册表
# ---------------------------------------------------------------------------
RULE_REGISTRY: Dict[str, callable] = {}
RULE_META: Dict[str, dict] = {}   # rule_id -> {name, level, default_score, kind}


def register_rule(rule_id: str, name: str, level: str, default_score: int,
                  kind: str = "generic"):
    """装饰器：把规则函数注册进引擎。kind: generic/pattern/scene"""
    def deco(fn):
        RULE_REGISTRY[rule_id] = fn
        RULE_META[rule_id] = {"name": name, "level": level,
                              "default_score": default_score, "kind": kind}
        return fn
    return deco


def registered_rules(kind: Optional[str] = None) -> List[str]:
    if kind is None:
        return sorted(RULE_REGISTRY)
    return sorted(r for r, m in RULE_META.items() if m["kind"] == kind)


# ---------------------------------------------------------------------------
# Finding / QualityReport（与庐山版字段兼容，便于复用复核闸门与报告）
# ---------------------------------------------------------------------------
@dataclass
class Finding:
    rule_id: str
    rule_name: str
    level: str
    severity: str
    hit: bool
    score: float
    turn_idx: Optional[int]
    evidence: str
    detail: str
    suggestion: str = ""

    def to_dict(self):
        return self.__dict__.copy()


@dataclass
class QualityReport:
    call_id: str
    verdict: str
    score: float
    redline_hits: List[Finding] = field(default_factory=list)
    deductions: List[Finding] = field(default_factory=list)
    observations: List[str] = field(default_factory=list)
    meta: dict = field(default_factory=dict)
    stats: dict = field(default_factory=dict)

    def to_dict(self):
        return {
            "call_id": self.call_id,
            "verdict": self.verdict,
            "score": round(self.score, 1),
            "redline_hits": [f.to_dict() for f in self.redline_hits],
            "deductions": [f.to_dict() for f in self.deductions],
            "observations": self.observations,
            "meta": self.meta,
            "stats": self.stats,
        }


# ---------------------------------------------------------------------------
# 引擎
# ---------------------------------------------------------------------------
class RuleEngine:
    """注册制引擎：inspect 时按场景启用规则集。

    规则函数签名统一为 fn(call, ctx) -> List[Finding]；
    ctx 提供场景词表与通用守卫，规则函数不再各自 import lexicon。
    """

    def __init__(self, scenario: Optional[Scenario] = None, enabled: Optional[List[str]] = None):
        self.sc = scenario
        self.enabled = enabled or registered_rules()
        # ctx：规则函数取场景词表用
        self.ctx = scenario.lexicon if scenario else None
        self.bot_name = scenario.bot_name if scenario else ""

    # ---- 通用工具 ----
    @staticmethod
    def _prev_user(call: Call, turn: Turn) -> Optional[Turn]:
        prev = None
        for u in call.turns:
            if u.idx < turn.idx and u.role == "ME":
                prev = u
        return prev

    @staticmethod
    def _f(rule_id, name, level, severity, score, turn, evidence, detail,
           suggestion=""):
        return Finding(rule_id, name, level, severity, True, score, turn,
                       evidence.strip(), detail, suggestion)

    def _is_filler(self, t: str) -> bool:
        """固定播报/寒暄判定（bot 名由场景注入）。"""
        s = t.strip()
        if _FILLER.match(s):
            return True
        if self.bot_name and self.bot_name in s and len(s) <= 120:
            return True
        from .lexicon_base import build_boiler_pattern
        pat = build_boiler_pattern(self.bot_name)
        return len(s) <= 120 and bool(pat.search(s))

    def inspect(self, call: Call) -> QualityReport:
        findings: List[Finding] = []
        for rid in self.enabled:
            fn = RULE_REGISTRY.get(rid)
            if fn is None:
                continue
            try:
                findings += fn(call, self) or []
            except Exception as e:  # 单规则异常不拖垮整通
                findings.append(self._f(rid, RULE_META.get(rid, {}).get("name", rid),
                                        DEDUCT, "P2", 0, None,
                                        "", f"规则执行异常: {e}", ""))
        red = [f for f in findings if f.hit and f.level == REDLINE]
        ded = [f for f in findings if f.hit and f.level == DEDUCT]
        score = max(0.0, 100.0 - sum(f.score for f in ded))
        if red:
            verdict, score = FAIL, 0.0
        elif ded:
            verdict = FAIL if score < 80 else PASS
        else:
            verdict = PASS
        obs = ["未发现红线或扣分项"] if not red and not ded else []
        return QualityReport(
            call_id=call.call_id, verdict=verdict, score=score,
            redline_hits=red, deductions=sorted(ded, key=lambda f: -f.score),
            observations=obs, meta=call.meta,
            stats={"turns": len(call.turns), "ai_turns": len(call.ai_turns),
                   "me_turns": len(call.me_turns)},
        )


def summarize(reports: List[QualityReport]) -> dict:
    """全量汇总（与庐山版口径一致）。"""
    n = len(reports)
    fails = [r for r in reports if r.verdict == FAIL]
    red = {r.call_id for r in reports if r.redline_hits}
    by_rule: Dict[str, int] = {}
    for r in reports:
        for f in r.redline_hits + r.deductions:
            by_rule[f.rule_id] = by_rule.get(f.rule_id, 0) + 1
    avg = (sum(r.score for r in reports) / n) if n else 0.0
    return {
        "total": n,
        "pass": n - len(fails),
        "fail": len(fails),
        "fail_rate": round(len(fails) / n, 4) if n else 0.0,
        "redline_calls": len(red),
        "by_rule": dict(sorted(by_rule.items(), key=lambda kv: -kv[1])),
        "avg_score": round(avg, 1),
    }


# ---- 内置规则自动注册 ----
from . import rules_generic  # noqa: E402,F401  (10 条通用规则)
from . import rules_pattern  # noqa: E402,F401  (3 条模式规则)
