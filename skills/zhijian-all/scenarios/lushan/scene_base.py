# -*- coding: utf-8 -*-
"""庐山场景判定辅助（原 RuleEngine 辅助方法与类常量整体搬运）。

SceneBase 继承通用 RuleEngine 并追加场景判定辅助；
load_scenario('lushan') 会把引擎类替换为 SceneBase。
"""
from __future__ import annotations
import re
from typing import List, Optional
from zhijian.core import RuleEngine, REDLINE, DEDUCT
from zhijian.transcript import Call, extract_money, sentences, contains_any

class SceneBase(RuleEngine):
    """通用引擎 + 场景判定辅助。lx 由调用方注入（eng.lx = 场景词表模块）。"""

    @property
    def LX(self):
        return self.lx
    _GENERIC_REGIONS = {"庐山", "九江", "江西", "景区"}
    _DIM_ORDER = ["票价", "资格/对象", "证件", "日期/有效期", "适用范围", "办理方式", "限制提示"]
    _SERVICE_INTENT = re.compile(r"(发票|开票|退票|退款|改签|报销|投诉|失物)")
    _ASK_MARK = re.compile(
        r"(请问|想问|问一下|问下|咨询|？|\?|吗|呢|多少|什么|怎么|怎样|如何|哪|几)")
    _POLICY_ASK = re.compile(
        r"(多少钱|多少元|几块|什么价|价格[是多]|票价|[优惠折扣免费半价门票]{2,3}[吗呢么]|"
        r"可以优惠|能优惠|怎么优惠|怎么收费|什么政策|政策是|什么条件|什么证件|"
        r"带什么证|需要证|资格|哪些人|哪类人|谁能|"
        r"(?:怎么|如何|怎样)(?:办|办理|申请|享受|参与|使用|获得|预约))")
    _DATE_SPAN = re.compile(r"(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日")
    _OWN_HUKOU = re.compile(
        r"(?:我(?:们)?(?:是|家)?(?:户口|户籍|身份证)(?:在|是|号)?|我(?:是|家在)?([\u4e00-\u9fa5]{2,6})(?:人|户籍|户口|的))")
    _NON_HUKOU_HINT = re.compile(r"(上学|工作|上班|旅游|出差|住在|游玩|玩|过来)")
    _WHERE_ASK = re.compile(r"(哪里人|哪儿人|哪的人|什么地方的人|是哪里|户籍|户口|老家|来自哪里|从哪里来)")
    _REGION_DENY = re.compile(
        r"(没有|没看到|看不到|未见|暂无|没查到|没找到|不设|不提供)"
        r"[^。！？；\n]{0,14}(优惠|免票|活动|政策|折扣)|"
        r"(优惠|免票|活动|政策|折扣)[^。！？；\n]{0,10}"
        r"(没有|没看到|看不到|未见|暂无|没查到|没找到)")
    _REGION_POS = re.compile(r"(有|可以|能|可享|可购|享)[^。！？；\n]{0,10}(优惠|免票|活动|折扣)")
    _TRANSPORT_SCOPE = re.compile(r"(索道|缆车|观光车)")
    _CABLE_KW = re.compile(r"(索道|观光车|缆车)")
    _CABLE_EXCLUDE_AFTER = re.compile(
        r"(观光车|索道|缆车)\S{0,12}(另外|单独|自理|另行|需购票|需要购票|"
        r"需购买|需要购买|自理|自付|不(?:免|含|包))|"
        r"(?:另外|单独|自理|另行)[^。！？\n]{0,8}(购买|购票|付费|买票)?\s*"
        r"(观光车|索道|缆车)")
    _CABLE_GRANT = re.compile(
        r"(索道|观光车|缆车)[^。！？\n；、]{0,10}?(免费|免票|包含|含在|已含|"
        r"可以优惠|有优惠|享\s*.\s*折|打\s*.\s*折|半价|为您免|给您免|"
        r"免费坐|免费乘)|"
        r"(免费|免票|包含|半价|打\s*.\s*折|享\s*.\s*折)[^。！？\n；、]{0,10}?"
        r"(索道|观光车|缆车)")
    _TICKET_INCLUDES = re.compile(
        r"(门票|票)[^。！？\n]{0,20}(包含|已包含|含)[^。！？\n]{0,15}(索道|观光车|缆车)")
    _CABLE_EXCLUDE_OK = re.compile(r"(不含|不包含|不适用|不叠加|除外|另外收费|单独收费|不含索道)")
    _AGE_EXPR = re.compile(r"(\d{1,3})\s*周岁|(\d{1,3})\s*岁(?!半)")
    _BOUNDARY = re.compile(r"(岁|周岁)(以上|以下|以上才|才能|方可|才可以)")
    _RELATIVES = re.compile(
        r"(?:最多|可以带|可携带|最多携带|带上?|限)\s*(\d+)\s*(?:名|位|个)?\s*"
        r"(?:随行)?(?:亲属|家长|大人)")
    def _transfer_happened_before(self, call: Call, idx: int) -> bool:
        # 转接播报或排队播报都算转人工已触发
        return any(t.idx < idx and _TRANSFER_TRIGGERED.search(t.text) for t in call.ai_turns)

    # ------------------------------------------------------------------
    # 条款匹配：按用户问题的实体重合度选条款
    # ------------------------------------------------------------------
    # 几乎出现在每个条款名里的通用词，不能作为匹配依据
    _GENERIC_REGIONS = {"庐山", "九江", "江西", "景区"}


    def _match_clauses(self, question: str, section: Optional[str] = None, topk=2):
        """按用户问题与条款名的实体重合度选条款。

        关键：只有“区分性实体”才参与匹配。像“庐山/九江”这类通用地名几乎
        出现在每个条款名里，若参与匹配会把任何问门票的问题都错配到音乐节条款。
        """
        q_reg = {w for w in self.LX.REGIONS if w in question and w not in self._GENERIC_REGIONS}
        q_grp = {w for w in self.LX.GROUPS if w in question}
        q_spot = {w for w in self.LX.SPOTS if w in question
                  and w not in ("门票", "核心景区", "索道", "缆车", "观光车")}
        if not (q_reg or q_grp or q_spot):
            return []
        scored = []
        for c in self.fb.policy_clauses:
            if section and c.section != section:
                continue
            name = c.name
            c_reg = {w for w in self.LX.REGIONS if w in name and w not in self._GENERIC_REGIONS}
            c_grp = {w for w in self.LX.GROUPS if w in name}
            c_spot = {w for w in self.LX.SPOTS if w in name
                      and w not in ("门票", "核心景区", "索道", "缆车", "观光车")}
            score = len(q_reg & c_reg) * 3 + len(q_grp & c_grp) * 3 + len(q_spot & c_spot) * 2
            if score == 0:
                continue
            scored.append((score, c))
        if not scored:
            return []
        scored.sort(key=lambda x: -x[0])
        best = scored[0][0]
        return [c for s, c in scored if s == best][:topk]

    # ------------------------------------------------------------------

    @classmethod
    def _user_asks_policy(cls, q: str) -> bool:
        """用户是否在真实询问优惠政策本身。

        只看带疑问语气的句子：把服务类词（发票/退票等）剔除后，
        句中仍含政策询问关键词才算。背景叙述里顺带提到"学生票""优惠票"
        不触发 R05，否则会把问发票、问退票的通话误判成优惠漏项。
        """
        for sent in re.split(r"[。！\n]", q):
            body = cls._SERVICE_INTENT.sub("", sent)
            if cls._ASK_MARK.search(body) and cls._POLICY_ASK.search(body):
                return True
        return False



    @staticmethod
    def _clause_dims(body: str) -> List[str]:
        """条款自带的要点维度。只有条款里明确写了某维度，才要求回复也覆盖。"""
        dims = []
        if extract_money(body):
            dims.append("票价")
        if any(w in body for w in self.LX.GROUPS):
            dims.append("资格/对象")
        if any(w in body for w in self.LX.PROOFS):
            dims.append("证件")
        if re.search(r"\d{1,2}\s*月|\d{4}\s*年|有效期|自.*起|活动期", body):
            dims.append("日期/有效期")
        if any(w in body for w in ("不含", "不包含", "不适用", "不叠加", "最多", "限一", "仅")):
            dims.append("限制提示")
        return dims


    @staticmethod
    def _dim_in_reply(dim: str, reply: str) -> bool:
        if dim == "票价":
            return bool(extract_money(reply))
        if dim == "资格/对象":
            return any(w in reply for w in self.LX.ELIGIBILITY_WORDS)
        if dim == "证件":
            return any(w in reply for w in self.LX.PROOFS)
        if dim == "日期/有效期":
            return bool(re.search(r"\d{1,2}\s*月|\d{4}\s*年|有效期|活动期|至\d", reply))
        if dim == "适用范围":
            return any(w in reply for w in self.LX.SPOTS)
        if dim == "办理方式":
            return any(w in reply for w in self.LX.CHANNELS)
        if dim == "限制提示":
            return any(w in reply for w in ("不含", "不包含", "不适用", "不叠加", "最多", "仅"))
        return True

    # ==================================================================
    # R06 汇总计算总价
    # ==================================================================

    @staticmethod
    def _similarity(a: str, b: str) -> float:
        sa, sb = set(a), set(b)
        if not sa or not sb:
            return 0.0
        return len(sa & sb) / len(sa | sb)

    # ==================================================================
    # R13 要求转人工未执行
    # ==================================================================

    def _clause_date_pairs(self, clause):
        """条款中的活动期 [(start, end)]。

        兼容「2026年11月15日至11月30日」——第二段缺年份时沿用前段年份。
        """
        import datetime as _dt
        # 抓 "YYYY年M月D日 至 (YYYY年)M月D日"
        pat = re.compile(
            r"(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*[至到-]+\s*"
            r"(?:(\d{4})\s*年)?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日")
        pairs = []
        for m in pat.finditer(clause.text):
            try:
                y0, mo0, d0 = int(m.group(1)), int(m.group(2)), int(m.group(3))
                y1 = int(m.group(4)) if m.group(4) else y0
                mo1, d1 = int(m.group(5)), int(m.group(6))
                pairs.append((_dt.date(y0, mo0, d0), _dt.date(y1, mo1, d1)))
            except ValueError:
                pass
        if pairs:
            return pairs
        # 回退：两个独立完整日期配对
        ds = []
        for m in self._DATE_SPAN.finditer(clause.text):
            try:
                ds.append(_dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3))))
            except ValueError:
                pass
        return [(ds[i], ds[i + 1]) for i in range(0, len(ds) - 1, 2)]


    def _date_in_activity(self, text: str, clause):
        """AI 回复中的具体日期是否落在活动期内。

        True=期内 / False=出界 / None=无法判断（回复或条款无完整日期）。
        """
        import datetime as _dt
        pairs = self._clause_date_pairs(clause)
        if not pairs:
            return None
        # 完整日期（含年份）
        spans = self._DATE_SPAN.findall(text)
        if spans:
            try:
                d = _dt.date(int(spans[0][0]), int(spans[0][1]), int(spans[0][2]))
                return any(a <= d <= b for a, b in pairs)
            except ValueError:
                pass
        # 口语日期："12月5号/日"（无年份）→ 用条款活动期年份推断
        m = re.search(r"(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]", text)
        if m:
            mo, dd = int(m.group(1)), int(m.group(2))
            for a, b in pairs:
                try:
                    d = _dt.date(a.year, mo, dd)
                except ValueError:
                    continue
                if a <= d <= b:
                    return True
                # 年份归到活动期起点年仍未中 → 视为出界（同一年语境）
                return False
        return None

    _OWN_HUKOU = re.compile(
        r"(?:我(?:们)?(?:是|家)?(?:户口|户籍|身份证)(?:在|是|号)?|我(?:是|家在)?([\u4e00-\u9fa5]{2,6})(?:人|户籍|户口|的))")


    def _own_hukou(self, user_text: str) -> list:
        """提取用户自述的"自己的户籍地"，排除只是询问的优惠地区。

        "我是山东户籍的，能享受深圳居民优惠吗" → 自身户籍=山东，
        「深圳」只是询问对象，不算自身资格。
        城市名（厦门/杭州等）按 CITY_PROVINCE 归一到省份后返回：
        游客常报城市不说省，户籍条款名单以省为单位，不归一就没法比对。
        """
        out = set()
        for m in re.finditer(r"(?:户籍|户口|身份证)(?:在|是|地是|所在地是)?([\u4e00-\u9fa5]{2,6})", user_text):
            out.add(m.group(1))
        for m in re.finditer(r"我是([\u4e00-\u9fa5]{2,6})(?:人|户籍|户口)", user_text):
            out.add(m.group(1))
        for m in re.finditer(
                r"(?:是|在)?([\u4e00-\u9fa5]{2,4}(?:县|市|区))[的]?(?:居民|户口|户籍|人)",
                user_text):
            out.add(m.group(1))
        for m in re.finditer(
                r"([\u4e00-\u9fa5]{2,4}(?:县|市|区))的?(?:居民|户籍|户口)",
                user_text):
            out.add(m.group(1))
        # 归一：REGIONS 认得的直接保留；城市名映射到省份（两种都保留，
        # 由调用方按需使用——省份用于名单比对，城市用于证据回溯）
        norm = set()
        for w in out:
            _w0 = re.sub(r"(县|市|区|省)$", "", w) or w
            if any(r in w or w in r or r in _w0 or _w0 in r for r in self.LX.REGIONS):
                norm.add(w)
                norm.add(_w0)
                for r in self.LX.REGIONS:
                    if r in _w0 or _w0 in r:
                        norm.add(r)
            elif w in self.LX.CITY_PROVINCE:
                norm.add(self.LX.CITY_PROVINCE[w])
                norm.add(w)
        return sorted(norm)


    def _eligibility_verdict(self, user_text: str, clause):
        """游客自述户籍是否符合条款适用范围。

        True=相符 / False=明确不符 / None=无法判定。
        只用"自己的户籍"判定；用户提到但不属于自己的地区（如询问的
        优惠地区名）不参与。
        """
        c_reg = [w for w in self.LX.REGIONS if w in clause.text and w not in self._GENERIC_REGIONS]
        u_reg = self._own_hukou(user_text) or             [w for w in self.LX.REGIONS if w in user_text and w not in self._GENERIC_REGIONS]
        if not c_reg or not u_reg:
            return None
        return any(r in c_reg for r in u_reg)


    def _call_date(self, call: Call):
        """从通话元数据取通话日期（用于活动期门控），取不到返回 None。"""
        import datetime as _dt
        m = re.match(r"(\d{4})-(\d{2})-(\d{2})", str(call.meta.get("通话时间") or ""))
        if m:
            try:
                return _dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
            except ValueError:
                pass
        return None


    def _clause_active_on(self, clause, day):
        """条款在 day 是否处于活动期。None=条款无日期区间或日期未知（视为长期有效）。"""
        pairs = self._clause_date_pairs(clause)
        if not pairs or day is None:
            return None
        return any(a <= day <= b for a, b in pairs)


    def _self_hukou_all(self, call: Call):
        """全通户籍自述：显式自述（我是X人/户籍在X）+ 回答"哪里人"提问时报出的地区。

        回答轮含 出差/旅游/工作/过来 等非户籍指向词时不采信，
        避免"我在杭州工作"被当成杭州户籍。
        返回 (原始地区词集, 归一后的省份集)；户籍条款名单以省为单位。
        """
        raw = set(self._own_hukou(call.me_text))
        for i, t in enumerate(call.turns):
            if t.is_ai:
                continue
            prev_ai = next((p for p in reversed(call.turns[:i]) if p.is_ai), None)
            if prev_ai is None or not self._WHERE_ASK.search(prev_ai.text):
                continue
            if self._NON_HUKOU_HINT.search(t.text):
                continue
            for w in self.LX.CITY_PROVINCE:
                if w in t.text:
                    raw.add(w)
            for w in self.LX.REGIONS:
                if w in t.text and w not in self._GENERIC_REGIONS:
                    raw.add(w)
        provs = set()
        for w in raw:
            p = self.LX.CITY_PROVINCE.get(w)
            if p is None and w in self.LX.REGIONS:
                p = w
            if p:
                provs.add(p)
        return raw, provs


