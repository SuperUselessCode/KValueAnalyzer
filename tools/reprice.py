#!/usr/bin/env python3
"""보고서의 주가 기준일을 옮긴다. 종가, 시가총액, 일수, 배수, 날짜 문장을 함께 고친다.

  npm run reprice                                    직전 거래일 시세로 미리보기 (아무것도 고치지 않는다)
  npm run reprice -- --write                         YAML 수정
  npm run reprice -- --write --build                 확인할 것이 없는 보고서는 HTML까지
  npm run reprice -- --only 케이엘넷                 이름에 그 글자가 든 보고서만
  npm run reprice -- reports/<파일>.yaml --write     방금 쓴 보고서 (커밋 전이어도 고친다)
  npm run reprice -- --date 2026-12-24               기준일을 직접 지정

확실한 것만 고치고 나머지는 tmp/reprice_<날짜>.txt에 적는다 (docs/명령어.md).
시세는 수집기 DB를 읽기만 한다. 종가는 KRX 시가총액 ÷ 상장주식 수다. 시세를 스스로 수집하지 않는다.
계산과 발행 검사는 tools/check.js와 tools/build.js를 부른다. 여기에 계산 코드를 두지 않는다.
끝 코드: 0 정상, 1 고치지 못한 보고서가 있음, 2 사용법 오류이거나 시세가 없음
"""
import argparse
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
DB = ROOT.parent / 'kvalue-collector' / 'data' / 'db' / 'kvalue.db'
VERSION = '1.9'
ROLL_DAYS = 90   # 평가 시점을 지나도 갱신할 수 있는 일수. 템플릿 엔진의 ROLL_DAYS와 같다
JOBS = 4


class Stop(Exception):
    """이 보고서는 고칠 수 없다. 메시지를 그대로 보여 준다."""


# ---------------------------------------------------------------- 시세

@dataclass
class Quote:
    cap: int
    shares: int

    @property
    def px(self):
        return round(self.cap / self.shares)


class Prices:
    """수집기 DB의 KRX 시세. 읽기 전용으로 연다."""

    def __init__(self, path=DB):
        if not Path(path).exists():
            raise Stop(f'수집기 DB가 없습니다: {path}')
        self.con = sqlite3.connect(f'file:{Path(path).resolve()}?mode=ro', uri=True)
        self.names = dict(self.con.execute('select stock_code, name_kr from companies'))
        self._days = {}

    def day(self, d):
        if d not in self._days:
            self._days[d] = {c: Quote(m, s) for c, m, s in self.con.execute(
                'select stock_code, market_cap, shares_outstanding from prices_daily '
                'where trade_date=? and market_cap>0 and shares_outstanding>0', (d,))}
        return self._days[d]

    def counts(self, until):
        """최근 날짜의 (모든 행 수, 시가총액이 있는 행 수)."""
        since = (date.fromisoformat(until) - timedelta(days=60)).isoformat()
        return {d: (n, k) for d, n, k in self.con.execute(
            'select trade_date, count(*), count(market_cap) from prices_daily '
            'where trade_date between ? and ? group by trade_date', (since, until))}

    def complete(self, d):
        """전 종목에 시가총액이 있는 날인가. 가까운 날들의 최댓값과 견준다."""
        c = self.counts(d)
        return d in c and c[d][1] >= 0.9 * max(k for _, k in c.values()) > 0

    def previous(self, today):
        """직전 거래일(오늘보다 앞선 날)과, 그 뒤에 시세가 빠진 평일 [(날짜, 거래일이 확실한가)]."""
        before = (date.fromisoformat(today) - timedelta(days=1)).isoformat()
        c = self.counts(before)
        full = [d for d in sorted(c) if self.complete(d)]
        if not full:
            return None, []
        gap, d = [], date.fromisoformat(full[-1]) + timedelta(days=1)
        while d.isoformat() < today:
            if d.weekday() < 5:
                gap.append((d.isoformat(), d.isoformat() in c))
            d += timedelta(days=1)
        return full[-1], gap


def snapshot_hint(d):
    return f'cd ../kvalue-collector && uv run kvc collect snapshot --date {d.replace("-", "")}'


# ---------------------------------------------------------------- 숫자 표기

def fmt(x, d=0):
    return f'{x:,.{d}f}'


def decimals(s):
    return len(s.split('.')[1]) if '.' in s else 0


def number(s):
    return float(s.replace(',', ''))


def cap_forms(old, new):
    """원 단위 시가총액 두 값을 보고서의 표기 쌍으로 바꾼다. (옛 표기, 새 표기, 시가총액이라는 문맥이 있어야 하는가)"""
    a, b = old / 1e8, new / 1e8
    out = [(f'{old:,}', f'{new:,}', False), (f'{fmt(old / 1e6)}백만', f'{fmt(new / 1e6)}백만', False)]

    def jo(v, d):
        if round(v, d) < 10000:
            return fmt(v, d)
        j = int(round(v, d) // 10000)
        return f'{j}조 {fmt(v - j * 10000, d)}'
    for d in (2, 1, 0):
        tail = '억' if d == 0 else ''
        out.append((fmt(a, d) + tail, fmt(b, d) + tail, d < 2))
        if a >= 10000:
            out.append((jo(a, d) + tail, jo(b, d) + tail, d < 2))
    if a >= 10000 and b >= 10000:
        out += [(fmt(a / 1e4, d) + '조원', fmt(b / 1e4, d) + '조원', True) for d in (2, 1)]
    return out


def find(raw, text):
    """숫자의 일부만 겹치는 자리(2,690과 12,690)를 빼고 찾는다. 줄바꿈으로 접힌 띄어쓰기도 맞춘다."""
    pat = re.escape(text).replace(r'\ ', r'\s+')
    return re.finditer(rf'(?<![\d,.]){pat}(?!\d|,\d|\.\d)', raw)


AMOUNT = re.compile(r'(?<![\d,.])(?:(\d+)조\s*)?(\d[\d,]*(?:\.\d+)?)(억|백만|만)?\s*원')


def amounts(text):
    """글에 적힌 금액. (원 단위 값, 반올림 오차의 절반)"""
    out = []
    for m in AMOUNT.finditer(text):
        try:
            unit = {'억': 1e8, '백만': 1e6, '만': 1e4, None: 1}[m[3]]
            out.append((number(m[2]) * unit + int(m[1] or 0) * 1e12, 0.5 * unit * 10 ** -decimals(m[2])))
        except ValueError:
            pass
    return out


def rescale(shown, old, new, pairs, invert, scale):
    """비율 표기 shown을 새 시세의 값으로 바꾼다. 확실하지 않으면 None.

    먼저 글 안의 금액 A로 옛 비율이 검산되는지 보고(A ÷ 옛 값 또는 옛 값 ÷ A) 새 비율을 그 금액으로 구한다.
    맞는 금액이 없으면 옛 비율을 시세 변화만큼 늘리되, 반올림 때문에 답이 갈리면 정하지 않는다.
    """
    v, d = number(shown), decimals(shown)
    half = 0.5 * 10 ** -d
    got = set()
    for a, err in pairs:
        if a <= 0:
            continue
        was = (old / a if invert else a / old) * scale
        if abs(was - v) <= half * 1.02 + was * err / a:
            got.add(fmt((new / a if invert else a / new) * scale, d))
    if len(got) == 1:
        return got.pop()
    q = new / old if invert else old / new
    lo, hi = fmt((v - half * 0.999) * q, d), fmt((v + half * 0.999) * q, d)
    return lo if lo == hi else None


# ---------------------------------------------------------------- 글 고치기

PRICE = r'종가|주가|시가총액|시총|현재가|시세|KRX|한국거래소|스냅샷|상장\s*(?:보통)?주식|상장\s*보통주'
OTHER = (r'국고채|한국은행|ECOS|원/달러|달러|환율|매매기준율|금리|외국인|보유율|외환|공시|이사회|결의|접수|보도|보고\s*기준|주주명부|'
         r'계약|특허|만료|이용자|발표|체결|배당\s*기준|코넥스|나스닥')
MOVE = (r'비싸|비쌉|싸|쌉|높|낮|넘|웃돌|밑돌|비슷|같아|되려면|전제|저점|고점|올랐|올라|내렸|내려|떨어|상승|하락|'
        r'차이|크|작|많|적은|미달|여유|괴리|반영|내포')
PRICE_WORD = r'종가|주가(?!순자산|수익|매출)|시가총액|시총|현재가|지금 가격|가격에|가격 기준'
SENT = re.compile(r'(?<=[.!?])["\']?\s+')
FROZEN_FACTS = {'beta', 'betaT', 'dw', 'dwT'}


@dataclass
class Move:
    """옛 시세와 새 시세."""
    code: str
    od: str
    nd: str
    old: Quote
    new: Quote
    name: str = ''
    odays: int = None
    ndays: int = None
    peers: dict = field(default_factory=dict)  # 본문에 나오는 다른 상장사 {이름: (옛 시세, 새 시세)}
    pref: tuple = None                         # 우선주 (옛 종가, 새 종가)
    today: str = ''
    ltm: bool = False                          # 최근 12개월 방식. 주가 기준일이 평가 시점이라 주가가 바뀌어도 가치는 그대로다
    year: str = ''                             # 보고서를 쓴 해. 다른 해의 날짜에는 연도를 붙인다

    def say(self, d):
        return ('' if d[:4] == self.year else f'{d[:4]}년 ') + md(d)

    @property
    def crossing(self):
        """이번에 평가 시점을 넘어선다. 할인하던 글이 늘리는 글로 바뀐다."""
        return self.odays is not None and self.odays >= 0 > self.ndays


def md(d):
    return f'{int(d[5:7])}월 {int(d[8:])}일'


def md_pat(d):
    """연도가 없거나 그 날짜의 연도가 붙은 'M월 D일'. 2025년 12월 24일은 2026년 12월 24일이 아니다."""
    return rf'(?<!\d)(?<!\d년\s)(?:{d[:4]}년\s+)?{int(d[5:7])}월\s+{int(d[8:])}일'


@dataclass
class Note:
    line: int
    why: str
    text: str
    must: bool = True  # False면 참고. HTML 빌드를 막지 않는다


class Editor:
    """글 하나(YAML 스칼라)에서 바꿀 자리와 확인할 문장을 찾는다. 모든 판단은 고치기 전 글로 한다."""

    def __init__(self, mv, raw, path, around, label, head=''):
        self.mv, self.raw, self.path, self.label = mv, raw, path, label
        self.around = around          # 같은 줄(행)의 다른 칸과 표 머리
        self.head = head              # 표에서 이 칸의 머리
        self.edits, self.notes = {}, []
        self.sec = str(path[0])

    def edit(self, s, e, new):
        if any(s < b and a < e for a, b in self.edits):
            return
        self.edits[(s, e)] = new

    def edited(self, s, e):
        return any(a <= s and e <= b for a, b in self.edits)

    def note(self, pos, why, must=True):
        self.notes.append((pos, why, must))

    def sentence(self, pos):
        a = 0
        for m in SENT.finditer(self.raw):
            if m.end() > pos:
                return a, m.start()
            a = m.end()
        return a, len(self.raw)

    def words(self, pos):
        a, b = self.sentence(pos)
        return self.raw[a:b]

    # 작성 당시 값으로 두는 곳: 베타와 부채 비중의 산식
    def frozen_scalar(self):
        if self.path[:2] == ('quality', 'facts') and len(self.path) > 2 and self.path[2] in FROZEN_FACTS:
            return True
        return self.sec == 'assumptions' and bool(re.search(r'베타|부채\s*비중|부채비율', self.label))

    def frozen_at(self, pos):
        s = self.words(pos)
        return bool(re.search(r'(부채|차입금|리스)[^.]*(?:\.\d[^.]*)*÷[^÷]*(시가총액|시총)', s) and re.search(r'베타|비중|1\s*−', s))

    def option_at(self, pos):
        return self.path[:3] == ('quality', 'facts', 'opt') or \
            bool(re.search(r'행사가|변동성|블랙|이항|옵션\s*가치|선택권[^.]*(가치|공정가치)', self.words(pos)))

    def past_at(self, pos):
        """바로 앞에 다른 날짜가 적혀 있으면 과거 값이다."""
        before = self.raw[max(0, pos - 34):pos]
        ds = list(re.finditer(r'(?:\d{4}년\s+)?\d+월\s+\d+일|\d{4}-\d\d-\d\d|작성\s*당시', before))
        if not ds:
            return False
        last = ds[-1].group(0)
        if any(re.match('작성', d.group(0)) for d in ds[-2:]):
            return True
        return not (re.fullmatch(md_pat(self.mv.od), last) or last == self.mv.od)

    def date_freeze(self):
        """산식에 쓴 시가총액에 날짜가 없으면 옛 날짜를 적어 둔다."""
        for a, _, _ in cap_forms(self.mv.old.cap, self.mv.new.cap):
            for m in find(self.raw, a):
                k = re.search(r'(?:보통주\s*)?(?:KRX\s*)?(시가총액|시총)\s*\(?$', self.raw[:m.start()])
                if k and not re.search(r'(일|일의|-\d\d|작성 당시)\s*$', self.raw[:k.start()]):
                    self.edit(k.start(), k.start(), self.mv.say(self.mv.od) + ' ')

    def prices(self):
        mv, raw = self.mv, self.raw
        pairs = [(mv.old.px, mv.new.px)] + ([mv.pref] if mv.pref else [])
        for o, n in pairs:
            for m in find(raw, f'{o:,}'):
                unit = re.match(r'\s*원', raw[m.end():])
                whole = raw.strip('\'"') == m.group(0) and re.search(PRICE, self.around)
                if not (unit or whole):
                    continue
                if raw[m.start() - 1:m.start()] == '~' or raw[m.end():m.end() + 1] == '~' or \
                        re.search(r'~\s*$', raw[:m.start()]):
                    self.note(m.start(), '종가가 범위의 끝에 적혀 있음')
                elif self.option_at(m.start()):
                    self.note(m.start(), '주식선택권 산식의 주가')
                elif self.past_at(m.start()) or re.search(r'(행사가|목표|액면|공모가|최저|최고|저점|고점)[^\d]{0,12}$', raw[:m.start()]):
                    self.note(m.start(), '종가와 같은 숫자이나 다른 값일 수 있음')
                else:
                    self.edit(m.start(), m.end(), f'{n:,}')

    def caps(self):
        mv, raw = self.mv, self.raw
        ctx = raw + ' ' + self.around
        for a, b, need in cap_forms(mv.old.cap, mv.new.cap):
            for m in find(raw, a):
                if self.edited(m.start(), m.end()):
                    continue
                if self.frozen_at(m.start()):
                    self.date_freeze()
                elif need and not re.search(r'시가총액|시총', ctx):
                    self.note(m.start(), '시가총액과 같은 숫자이나 문맥이 없음')
                elif self.past_at(m.start()):
                    self.note(m.start(), '시가총액과 같은 숫자이나 다른 날짜가 앞에 있음')
                else:
                    self.edit(m.start(), m.end(), b)
        for name, (o, n) in mv.peers.items():
            if name not in ctx:
                continue
            for a, b, need in cap_forms(o.cap, n.cap):
                if len(re.sub(r'\D', '', a)) < 4:
                    continue
                for m in find(raw, a):
                    if self.edited(m.start(), m.end()) or not re.search(r'시가총액|시총', ctx):
                        continue
                    if self.sec in ('inputs', 'bridge') or re.search(r'보유|몫|시가로', self.words(m.start())):
                        self.note(m.start(), f'보유한 상장주식일 수 있음 ({name})')
                    elif self.past_at(m.start()):
                        self.note(m.start(), f'{name}의 시가총액 앞에 다른 날짜가 있음')
                    else:
                        self.edit(m.start(), m.end(), b)

    def dates(self):
        mv, raw = self.mv, self.raw
        source = self.sec == 'sources'
        for m in re.finditer(md_pat(mv.od) + rf'|(?<![\d-]){mv.od}(?![\d-])', raw):
            s, e = m.span()
            new = mv.nd if '-' in m.group(0) else f'{mv.nd[:4]}년 {md(mv.nd)}' if '년' in m.group(0) else mv.say(mv.nd)
            after, before = raw[e:e + 26], raw[max(0, s - 22):s]
            if raw[e:e + 1] == '~' or raw[max(0, s - 1):s] == '~':
                if re.search(PRICE, self.words(s)):
                    self.note(s, '기간의 끝에 적힌 옛 기준일')
                continue
            if re.match(r'\s*(에\s*)?조회', after) or re.search(r'조회일?:?\s*$', before):
                continue                                     # 다른 자료를 조회한 날
            if re.search(r'작성\s*당시(인|의)?\s*$', before):
                continue
            if self.frozen_at(s):
                continue
            if re.search(r'코넥스|나스닥|뉴욕증권', after[:14]):
                continue                                     # KRX 전종목 시세에 없는 주식
            if re.search(OTHER, after[:14]) and not re.search(PRICE, after[:14]):
                continue                                     # 금리, 환율, 공시의 날짜
            if re.search(OTHER, before[-18:]) and not re.search(r'시가총액|시총|KRX|한국거래소|주가', before[-8:] + after[:14]):
                if re.search(PRICE, after[:14]) and not source:
                    self.note(s, '다른 자료의 날짜일 수 있음')
                continue
            if re.match(r'\s*\d[\d,]*\.\d+(?!\d|억)|\s*\d+년', after) or re.match(r'까지\s*기준일', after):
                continue                                     # 뒤에 다른 수치(금리, 환율, 보유율)가 바로 붙음
            if '외국인' in raw + self.around and not re.search(PRICE, after[:14]) and '-' not in m.group(0):
                self.note(s, '외국인 보유율의 날짜일 수 있음')
                continue
            if source and not re.search(PRICE, before[-16:] + ' ' + after[:20]):
                continue
            if re.match(r'(이|에|의)?\s*(장중\s*)?(최고|최저|고점|저점|신고가|신저가)', after):
                self.note(s, '최고·최저 날짜')
                continue
            is_days = re.search(r'31일|연말|결산일|평가\s*(시점|일)|날짜 차|일의 차이|일(만큼|치)?\s+당겨|할인|까지\s+지난\s+\d+일만큼', raw[s:e + 40]) or \
                (re.search(r'(연말|결산일)부터\s*$', before) and raw[e:e + 2] == '까지')
            table = len(raw.strip('\'"')) < 40 and re.search(PRICE, self.around)
            wide = raw[max(0, s - 30):s] + ' ' + raw[e:e + 34]
            if not (re.search(PRICE + r'|시가|가격', wide) or is_days or table):
                if not source:
                    self.note(s, '옛 기준일과 같은 날짜', must='기준' in before + after)
                continue
            if mv.crossing and re.search(r'31일|연말|결산일|평가\s*(시점|일)', after[:18]):
                # 순서가 뒤집힌다: 12월 24일부터 연말까지 → 연말부터 2027년 1월 4일까지
                x = re.match(r'과\s+(?:12월\s+)?31일의\s+날짜\s+차', raw[e:])
                y = re.match(r'부터\s+(연말|결산일)까지', raw[e:])
                if x:
                    self.edit(s, e + x.end(), f'12월 31일과 {new}의 날짜 차')
                elif y:
                    self.edit(s, e + y.end(), f'{y[1]}부터 {new}까지')
                elif re.match(r'(과|와)\s+\d{4}-\d\d-\d\d', raw[e:]):
                    self.edit(s, e, new)
                else:
                    self.note(s, '평가 시점을 지나 앞뒤가 뒤집힌 날짜')
                continue
            if self.option_at(s):
                self.note(s, '주식선택권 산식의 날짜')
                continue
            tied = re.match(r'(?:의|에|\s|KRX|한국거래소|정규장|정규시장|보통주|\()*(종가|주가|시가총액|시총)?'
                            r'(?:\s|은|는|이|가|\()*((?:\d+조\s*)?\d[\d,]*(?:\.\d+)?)\s*(억|백만|원)', raw[e:])
            if tied:
                a, b = e + tied.start(2), e + tied.end(2)
                same = {f for x, y, _ in cap_forms(mv.old.cap, mv.new.cap) if x == y for f in (x.rstrip('억'),)}
                same |= {f'{mv.old.px:,}'} if mv.old.px == mv.new.px else set()
                if not any(x < b and a < y for x, y in self.edits) and tied[2] not in same:
                    self.note(s, '날짜에 붙은 숫자가 옛 시세와 맞지 않음')
                    continue
            # 2026-12-24와, 2026-12-28과: 끝 숫자의 받침에 조사를 맞춘다
            j = re.match(r'(과|와|은|는|을|를|이(?=\s)|가(?=\s)|으로|로)', raw[e:]) if '-' in m.group(0) else None
            if j:
                final, l = new[-1] in '013678', new[-1] in '178'
                for x, y in (('과', '와'), ('은', '는'), ('을', '를'), ('이', '가')):
                    if j[1] in (x, y):
                        self.edit(s, e + 1, new + (x if final else y))
                if j[1] in ('으로', '로'):
                    self.edit(s, e + len(j[1]), new + ('으로' if final and not l else '로'))
            self.edit(s, e, new)

        for m in re.finditer(rf'(?<![\d-]){mv.od[5:]}(?![\d-])', raw):
            if re.search(PRICE, raw + self.around):
                self.edit(*m.span(), mv.nd if mv.nd[:4] != mv.od[:4] else mv.nd[5:])

    def days(self):
        mv, raw = self.mv, self.raw
        if mv.odays is None or mv.odays == mv.ndays:
            return
        if mv.ndays < 0:
            return self.rolled()
        fact = self.path[:3] == ('quality', 'facts', 'days')
        for m in re.finditer(rf'(?<![\d,.월])(?<!월\s){mv.odays}일(?!\d)', raw):
            s = self.words(m.start())
            if fact or re.search(r'(연말|결산일|평가\s*(시점|일)|기준일|31일)[^.]*할인|할인[^.]*(연말|결산일|기준일)|'
                                 r'(연말|결산일|기준일|평가\s*(시점|일)|31일)(까지|의)[^.\d]{0,24}\d+일|\d+일만큼\s+당겨|차이는\s+\d+일', s) and \
                    re.search(r'까지|차이|할인|당겨|남', s):
                self.edit(m.start(), m.start() + len(str(mv.odays)), str(mv.ndays))
            elif re.search(r'할인|연말|결산일|당겨', s):
                self.note(m.start(), '할인 일수일 수 있음')

    def rolled(self):
        """평가 시점을 지난 뒤의 일수 문장. 뜻이 분명한 표현만 '할인'에서 '늘림'으로 바꾸고 나머지는 적어 둔다."""
        mv, raw = self.mv, self.raw
        n, k = abs(mv.odays), -mv.ndays
        if mv.odays >= 0:
            rules = ((rf'(?<=까지\s){n}일만큼\s+당겨\s+옵니다', f'지난 {k}일만큼 자기자본비용으로 늘려 잡습니다'),
                     (rf'(?<=까지\s){n}일(?:만큼|을|치를)?\s+(?:자기자본비용으로\s+)?할인합니다', f'지난 {k}일만큼 자기자본비용으로 늘립니다'),
                     (rf'(?<=까지\s){n}일(?:만큼|을|치를)?\s+(?:자기자본비용으로\s+)?할인했습니다', f'지난 {k}일만큼 자기자본비용으로 늘렸습니다'),
                     (rf'(?<=까지\s){n}일(?:만큼|을|치를)?\s+(?:자기자본비용으로\s+)?할인한\s+값', f'지난 {k}일만큼 자기자본비용으로 늘린 값'),
                     (rf'결산일까지\s+{n}일입니다', f'결산일에서 {k}일 지났습니다'))
        else:
            rules = ((rf'지난\s+{n}일만큼', f'지난 {k}일만큼'), (rf'결산일에서\s+{n}일\s+지났', f'결산일에서 {k}일 지났'))
        for a, b in rules:
            for m in re.finditer(a, raw):
                self.edit(*m.span(), b)
                x = re.search(r'\d억|\d원|작습니다|적습니다|낮습니다|작아|낮아', raw[m.end():m.end() + 110])
                if x:
                    self.note(m.end() + x.start(), '늘린 일수에 따라 다시 볼 금액이나 크기 비교')
        if mv.crossing:
            for m in re.finditer(r'할인(?!율|된\s*가격|\s*판매)', raw):
                s = self.words(m.start())
                if not any(a <= m.start() < b for a, b in self.edits) and \
                        re.search(rf'연말|평가\s*시점|기준일|{md_pat(mv.od)}|{mv.od}', s) and not re.search(rf'(?<!\d){n}일(?!\d)', s):
                    self.note(m.start(), '평가 시점을 지나 다시 써야 할 할인 문장')
        for m in re.finditer(rf'(?<![\d,.월])(?<!월\s){n}일(?!\d)', raw):
            if not self.edited(*m.span()) and re.search(r'할인|당겨|연말|결산일|기준일|31일|평가\s*(시점|일)|차이', self.words(m.start())):
                self.note(m.start(), '평가 시점을 지나 다시 써야 할 일수')

    def ratios(self):
        mv, raw = self.mv, self.raw
        num = r'(\d[\d,]*(?:\.\d+)?)'
        row = self.around

        def other(pos):
            """이 자리의 시가총액이나 주가가 다른 회사나 다른 날의 것인가."""
            before = raw[max(0, pos - 24):pos]
            return self.past_at(pos) or any(n in before for n in mv.peers)

        def put(m, g, was, now, invert, scale):
            pos = m.start(g)
            if self.edited(pos, m.end(g)):
                return
            if other(m.start()):
                self.note(pos, '다른 회사나 다른 날짜의 비율일 수 있음')
                return
            if was == now:
                return self.edit(pos, m.end(g), m[g])
            v = rescale(m[g], was, now, amounts(self.words(pos)) + amounts(row), invert, scale)
            if v is None:
                self.note(pos, '비율이 검산되지 않음')
            else:
                self.edit(pos, m.end(g), v)
        for m in re.finditer(rf'(시가총액|시총)의\s+(?:약\s+)?{num}(%|배)', raw):
            put(m, 2, mv.old.cap, mv.new.cap, False, 100 if m[3] == '%' else 1)
        for m in re.finditer(rf'(종가|주가)(?:\s*{num}원)?의\s+(?:약\s+)?{num}(%|배)', raw):
            put(m, 3, mv.old.px, mv.new.px, False, 100 if m[4] == '%' else 1)
        # "순이익 1,685.39억원의 22.7배". 시가총액이나 시가총액에서 순현금을 뺀 값을 나눈 배수
        ev = None
        for m in re.finditer(rf'(?:시가총액|시총)[^.]{{0,90}}?(?:뺀\s+(?:값|금액)은\s+(?:약\s+)?|뺀\s+|빼면[^.\d]{{0,30}}값은\s+(?:약\s+)?){num}억원', raw):
            v = number(m[1]) * 1e8
            nums = [a for a, _ in amounts(raw[self.sentence(m.start())[0]:m.start(1)] + ' ' + row)]
            fits = any(abs(mv.old.cap - a - v) <= 1e6 * 10 ** (2 - decimals(m[1])) for a in nums) or \
                any(abs(mv.old.cap - a - v) <= 1.1e6 for a, _ in amounts(raw))
            if fits and not other(m.start()):
                ev = (v, v + mv.new.cap - mv.old.cap)
                if ev[1] > 0:
                    self.edit(m.start(1), m.end(1), fmt(ev[1] / 1e8, decimals(m[1])))
            elif re.search(r'뺀', m.group(0)):
                self.note(m.start(1), '시가총액에서 뺀 값이 검산되지 않음')
        for m in re.finditer(rf'{num}(억원|원)의\s+(?:약\s+)?{num}배', raw):
            if self.edited(m.start(3), m.end(3)) or number(m[1]) == 0:
                continue
            a, y, d = number(m[1]) * (1e8 if m[2] == '억원' else 1), number(m[3]), decimals(m[3])
            bases = [(mv.old.cap, mv.new.cap)] + ([ev] if ev else []) if m[2] == '억원' else [(mv.old.px, mv.new.px)]
            k = self.sentence(m.start())[0]
            ctx = re.search(PRICE_WORD, (self.words(max(0, k - 2)) if k else '') + self.words(m.start()))
            tol = 0.51 * 10 ** -d
            hit = [n for o, n in bases if abs(o / a - y) <= tol + y * 0.5 * 10 ** -decimals(m[1]) / number(m[1])]
            if hit and ctx and len(re.sub(r'\D', '', m[3]).lstrip('0')) >= 2:
                self.edit(m.start(3), m.end(3), fmt(hit[0] / a, d))
            elif ctx:
                self.note(m.start(3), '배수가 검산되지 않음')

        # "1,010.9억원, 21.62%". 같은 문단에 시가총액이 있고 옛 시가총액으로 검산되는 비율
        if re.search(r'시가총액|시총', raw + row):
            for m in re.finditer(rf'{num}억원[^.\d%]{{0,8}}\(?{num}%', raw):
                a, x, d = number(m[1]) * 1e8, number(m[2]), decimals(m[2])
                if self.edited(m.start(2), m.end(2)) or len(re.sub(r'\D', '', m[2]).lstrip('0')) < 3:
                    continue
                # 바로 앞에 적힌 비율의 분모가 시가총액이 아니면("자본의 4.3%, 49.0억원은 10.4%") 우연히 맞은 것일 수 있다
                base = re.findall(r'(\S+)의\s+(?:약\s+)?\d[\d,.]*%', raw[:m.start()] or '')
                if base and not re.search(r'시가총액|시총', base[-1]):
                    continue
                if abs(a / mv.old.cap * 100 - x) <= 0.51 * 10 ** -d and not self.past_at(m.start()):
                    self.edit(m.start(2), m.end(2), fmt(a / mv.new.cap * 100, d))

    def source(self):
        """시세 출처에 새 시세의 조회일을 남긴다."""
        mv, raw = self.mv, self.raw
        if not any(v.endswith((mv.nd, md(mv.nd))) for v in self.edits.values()):
            return
        note = f'{mv.say(mv.nd)} 시세는 {mv.today} 조회'
        m = re.search(r'(?:\d{4}년\s+)?\d+월\s+\d+일\s+(?:시세는|종가와\s+시가총액은)\s+\d{4}-\d\d-\d\d(\s+조회)?', raw)
        if m:
            self.edits = {k: v for k, v in self.edits.items() if not (m.start() <= k[0] < m.end())}
            return self.edit(m.start(), m.end(), note)
        k = list(re.finditer(r'\d{4}-\d\d-\d\d\s+조회|조회일?:?\s+\d{4}-\d\d-\d\d', raw))
        if k:
            e = k[-1].end()
            self.edit(e, e, f', {note}' if raw[e:e + 1] == ')' else f'({note})')
        else:
            self.note(0, '시세 출처에 조회일이 없음')

    def review(self):
        """고치지 않은 것 가운데 사람이 볼 문장."""
        mv, raw = self.mv, self.raw
        a = 0
        cuts = [m.span() for m in SENT.finditer(raw)] + [(len(raw), len(raw))]
        body = self.sec in ('summary', 'sections', 'conclusion', 'views', 'analysis', 'headline', 'catalysts', 'catalyst_notes',
                            'scenarios', 'reverse_dcf', 'price_check', 'moat', 'risks', 'closing', 'story')
        for s, e in cuts:
            t, base = raw[a:s], a
            a = e
            free = [m for m in re.finditer(r'(?<![\d,.])\d[\d,]*(?:\.\d+)?\s*(?:%|배)', t)
                    if not self.edited(base + m.start(), base + m.start() + 1)]
            if re.search(r'52주|최근 1년|지난 1년|1년 전|1년간', t) and re.search(PRICE_WORD + r'|52주|저점|고점|장중', t) \
                    and re.search(r'\d', t):
                self.note(base, '1년 범위')
            elif re.search(PRICE_WORD, t) and free and not re.search(r'국고채|스프레드', t):
                self.note(base + free[0].start(), '주가 문장의 비율이 그대로임')
            elif re.search(PRICE_WORD, t) and re.search(MOVE, t):
                self.note(base, '주가를 해석한 문장', must=False)
            if self.sec == 'sources' and re.search(r'스냅샷|시세|KRX', t) and re.search(r'0건|없어|반환되지|비어|다릅니다|차이', t) \
                    or re.search(r'(스냅샷|시세|전종목|원자료|수집값)[^.]*(0건|없어|반환되지|비어)|키움', t):
                self.note(base, '시세를 구한 경위')
            if self.edits and re.search(PRICE_WORD, raw):
                for m in re.finditer(r'(뺀|빼면|곱한|더한|나눈)[^.\d]{0,30}값은\s+(약\s+)?(\d[\d,]*(?:\.\d+)?)억원', t):
                    if not self.edited(base + m.start(3), base + m.end(3)):
                        self.note(base + m.start(3), '시가총액으로 계산한 금액일 수 있음')
            m = re.search(r'(빼도|빼면|차감하면)[^.]{0,30}?(\d[\d,]*(?:\.\d+)?)%', t)
            if m and re.search(r'시가총액|시총|순현금', raw) and not self.edited(base + m.start(2), base + m.end(2)):
                self.note(base + m.start(2), '시가총액에 견준 비율일 수 있음')
            if body and re.search(r'(약\s+[\d,]+원|[\d,]+원쯤|[\d,]+원\s*안팎)', t):
                self.note(base, '조건별 계산값 (할인 일수가 바뀌면 조금 달라짐)', must=False)
        ctx = raw + ' ' + self.around
        for n, (o, _) in mv.peers.items():
            if n not in ctx:
                continue
            hit = next((m for m in find(raw, f'{o.px:,}') if re.match(r'\s*원', raw[m.end():])), None)
            if hit:
                self.note(hit.start(), f'다른 상장사의 옛 종가 ({n})')
            elif self.sec in ('inputs', 'bridge', 'assumptions', 'quality', 'sections', 'summary', 'headline', 'story') and n in raw and \
                    re.search(r'시가(?!총)|종가|시세|상장', raw) and re.search(r'보유|지분|주식|몫|평가', raw):
                self.note(raw.find(n), f'보유한 상장주식일 수 있음 ({n})')
        # 표에서 머리가 시가총액이나 주가인 칸인데 숫자를 고치지 못한 것
        if len(self.path) > 3 and self.path[-3] == 'rows' and not self.edits and re.search(r'\d(억원|조원|원)?["\']?$', raw) and \
                re.search(r'시가총액|시총|종가|주가(?!순)', self.head):
            self.note(0, '시가총액이나 주가의 칸이 그대로임')
        if mv.old.shares != mv.new.shares:
            for m in find(raw, f'{mv.old.shares:,}'):
                self.note(m.start(), '옛 상장주식 수')

    def run(self):
        if self.sec == 'changelog' or (self.sec == 'meta' and self.path[1:2] != ('price_note',)):
            return self
        if self.frozen_scalar():
            self.date_freeze()
            return self
        self.prices()
        self.caps()
        self.ratios()
        self.dates()
        self.days()
        if self.sec == 'sources':
            if re.search(r'KRX|한국거래소|전종목|스냅샷|시가총액', self.raw):
                self.source()
            self.notes = [n for n in self.notes if n[1] != '옛 기준일과 같은 날짜']
        self.review()
        return self


# ---------------------------------------------------------------- YAML

def scalars(node, path=(), around='', label=''):
    """(경로, 노드, 같은 행의 글, 행의 이름)을 차례로 낸다."""
    if isinstance(node, yaml.ScalarNode):
        yield path, node, around, label
    elif isinstance(node, yaml.MappingNode):
        flat = ' '.join(v.value for _, v in node.value if isinstance(v, yaml.ScalarNode))
        head = next((v for k, v in node.value if k.value == 'head'), None)
        for k, v in node.value:
            if k.value == 'rows' and isinstance(head, yaml.SequenceNode) and isinstance(v, yaml.SequenceNode):
                cols = [h.value if isinstance(h, yaml.ScalarNode) else '' for h in head.value]
                for i, r in enumerate(v.value):
                    if not isinstance(r, yaml.SequenceNode):
                        yield from scalars(r, path + ('rows', i), flat)
                        continue
                    cells = ' '.join(c.value for c in r.value if isinstance(c, yaml.ScalarNode))
                    for j, c in enumerate(r.value):
                        yield from scalars(c, path + ('rows', i, j), cells + '\n' + (cols[j] if j < len(cols) else ''))
            else:
                yield from scalars(v, path + (k.value,), flat, label)
    elif isinstance(node, yaml.SequenceNode):
        items = [c.value for c in node.value if isinstance(c, yaml.ScalarNode)]
        # 문단 목록(summary)의 이웃은 문맥이 아니다. 짧은 칸으로 된 행만 이웃을 본다.
        row = node.flow_style or (items and len(items) == len(node.value) and len(path) > 1 and path[0] != 'sources')
        for i, c in enumerate(node.value):
            yield from scalars(c, path + (i,), ' '.join(items) if row else '', items[1] if row and len(items) > 1 else label)


def shape(x, path=()):
    """구조와 글 아닌 값. 고치기 전후가 같은지 견준다."""
    if isinstance(x, dict):
        return {k: shape(v, path + (k,)) for k, v in x.items() if (path + (k,)) != ('changelog',)}
    if isinstance(x, list):
        return [shape(v, path + (i,)) for i, v in enumerate(x)]
    return '글' if isinstance(x, (str, date)) else x


def allowed(d, new):
    """바꿔도 되는 숫자를 새 값으로 채운 사본. shape 대조에 쓴다."""
    d = json.loads(json.dumps(d, default=str))
    for path, v in new.items():
        x = d
        for k in path[:-1]:
            x = x[k]
        x[path[-1]] = v
    return d


def check(text, tmp):
    """tools/check.js로 계산과 발행 검사. 임시 파일로 돌리므로 보고서를 건드리지 않는다."""
    fd, p = tempfile.mkstemp(suffix='.yaml', dir=tmp)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(text)
        r = subprocess.run(['node', str(ROOT / 'tools' / 'check.js'), p, '--json'], capture_output=True, text=True, cwd=ROOT)
        try:
            return json.loads(r.stdout)
        except ValueError:
            raise Stop('tools/check.js가 결과를 내지 못했습니다. ' + r.stderr.strip()[-300:])
    finally:
        os.unlink(p)


def won(x):
    return f'{fmt(round(x / 100) * 100 if x >= 10000 else round(x / 10) * 10)}원'


def version(text):
    m = re.search(r'^template_version:\s*["\']?([\d.]+)', text, re.M)
    return m[1] if m else '1'


@dataclass
class Result:
    file: str
    status: str = ''      # 고침, 같음, 건너뜀, 멈춤
    message: str = ''
    notes: list = field(default_factory=list)
    crossed: list = field(default_factory=list)
    before: str = ''
    after: str = ''
    edits: int = 0
    px: tuple = ()

    @property
    def must(self):
        return bool(self.crossed) or any(n.must for n in self.notes)


def reprice(name, text, nd, prices, today, tmp=None, verify=True):
    """보고서 글 하나를 새 기준일로 옮긴다. 파일은 고치지 않는다."""
    r = Result(name, before=text)
    v = version(text)
    if v != VERSION:
        r.status, r.message = '건너뜀', f'옛 버전({v}). 내용 지문으로 잠겨 있음'
        return r
    if re.search(rf'^ +price_date:\s*["\']?{nd}\b', text, re.M):
        r.status, r.message = '같음', f'이미 {nd} 종가 기준'
        return r
    try:
        root = yaml.compose(text, Loader=yaml.SafeLoader)
        data = yaml.safe_load(text)
    except yaml.YAMLError as e:
        raise Stop('YAML을 읽지 못했습니다. ' + str(e).split('\n')[0])
    meta = data['meta']
    od = str(meta.get('price_date') or '')
    if not re.fullmatch(r'\d{4}-\d\d-\d\d', od):
        raise Stop('meta.price_date가 없습니다.')
    code = re.match(r'\d[0-9A-Z]{5}', str(meta.get('code', '')))
    if not code:
        raise Stop('meta.code에서 종목 코드를 찾지 못했습니다.')
    code = code[0]
    old, new = prices.day(od).get(code), prices.day(nd).get(code)
    if not old:
        raise Stop(f'옛 기준일 {od}의 KRX 시세가 수집기에 없습니다. {snapshot_hint(od)}')
    if not new:
        raise Stop(f'{nd}의 KRX 시세에 이 종목({code})이 없습니다.')
    rows = {row[0]: i for i, row in enumerate(data.get('inputs', {}).get('rows', [])) if isinstance(row, list) and row} \
        if isinstance(data.get('inputs'), dict) else {}
    mv = Move(code, od, nd, old, new, name=prices.names.get(code, ''), today=today, year=str(meta.get('written') or od)[:4])
    nums = {}   # 바꿀 숫자 {경로: 새 값}
    leaves = list(scalars(root))
    keyed = {}  # inputs의 [키, 이름, 값, …] 행
    for path, node, _, _ in leaves:
        if path[0] == 'inputs' and path[-1] == 0:
            keyed.setdefault(node.value, path[:-1])

    def at(path):
        x = data
        for k in path:
            x = x[k]
        return x
    if 'px' in keyed:
        p = keyed['px'] + (2,)
        if round(at(p)) != old.px:
            raise Stop(f'보고서의 종가 {fmt(at(p))}원이 {od} KRX 종가 {fmt(old.px)}원과 다릅니다.')
        nums[p] = new.px
    ex_dividend = Note(0, '배당락', f'{od} 뒤 {nd}까지 배당 기준일이 지났으면 주가는 배당만큼 낮아졌으므로, 아직 지급하지 않은 배당을 브릿지(div)에서 뺌. 공시된 금액을 쓰고, 공시되지 않았으면 전년도 배당금을 씀 (가이드라인 8.5절)')
    if meta.get('valuation_basis') == 'ltm':
        mv.ltm = True
        r.notes.append(Note(0, '재무제표 날짜 뒤의 사건', f'{nd}까지 공시된 증자, 소각, 인수, 배당 지급이 있으면 주식 수와 브릿지에 반영'))
        if (date(int(od[:4]), 12, 31) - date.fromisoformat(nd)).days <= 2:
            r.notes.append(ex_dividend)
    elif 'days' in keyed:
        val = str(meta.get('valuation_date') or f'{meta.get("base_year")}-12-31')
        left = (date.fromisoformat(val) - date.fromisoformat(nd)).days
        if left < -ROLL_DAYS:
            raise Stop(f'새 기준일이 평가 시점({val})을 {ROLL_DAYS}일 넘게 지났습니다. 새 사업보고서로 기준 연도와 입력값을 다시 잡아야 합니다.')
        p = keyed['days'] + (2,)
        mv.odays, mv.ndays = at(p), left
        if mv.odays != (date.fromisoformat(val) - date.fromisoformat(od)).days:
            raise Stop(f'보고서의 일수 {mv.odays}일이 {od}부터 {val}까지의 일수와 다릅니다.')
        if mv.odays < 0 <= left:
            raise Stop('평가 시점 뒤의 기준일을 앞으로 되돌리지 못합니다. 늘린다고 적은 문장을 되돌려 쓸 수 없습니다. git에서 옛 파일을 되살리세요.')
        nums[p] = left
        if left <= 2:   # 12월 결산 회사의 결산 배당락(폐장일 하루 전)부터
            r.notes.append(ex_dividend)
    if 'pp' in keyed:
        p, c = keyed['pp'] + (2,), code[:5] + '5'
        a, b = prices.day(od).get(c), prices.day(nd).get(c)
        if not (a and b and round(at(p)) == a.px):
            raise Stop('우선주 종가를 KRX 시세와 맞추지 못했습니다.')
        nums[p], mv.pref = b.px, (a.px, b.px)
    mv.peers = {n: (q, prices.day(nd)[c]) for c, q in prices.day(od).items() if c != code and c in prices.day(nd)
                for n in [prices.names.get(c, '')] if len(n) >= 2 and n in text and n not in (mv.name, meta.get('company'))}
    # 한 회사의 이름이 다른 회사 이름의 일부면(SK와 SK하이닉스) 긴 쪽만 남긴다
    mv.peers = {n: q for n, q in mv.peers.items() if re.search(rf'(?<![가-힣A-Za-z]){re.escape(n)}', text)}

    facts = (data.get('quality') or {}).get('facts') or {}
    for k in ('px', 'days'):
        rng = facts.get(k, {}).get('range') if isinstance(facts.get(k), dict) else None
        was, now = (old.px, new.px) if k == 'px' else (mv.odays, mv.ndays)
        for i, x in enumerate(rng or []):
            if x == was:
                nums[('quality', 'facts', k, 'range', i)] = now
    line = lambda pos: text.count('\n', 0, pos) + 1
    clip = lambda pos: re.sub(r'\s+', ' ', text[max(text.rfind('\n', 0, pos) + 1, pos - 40):pos + 90].split('\n')[0]).strip()
    pc = data.get('price_check') or {}
    whole = amounts(text)
    for k, invert, scale in (('pbr', True, 1), ('net_cash_pct', False, 100)):
        if not isinstance(pc.get(k), (int, float)):
            continue
        node = next(n for q, n, _, _ in leaves if q == ('price_check', k))
        shown = node.value
        fixed = rescale(shown, old.cap, new.cap, [w for w in whole if w[0] >= 1e8], invert, scale)
        if fixed is None:
            fixed = fmt(number(shown) * (new.cap / old.cap if invert else old.cap / new.cap), decimals(shown))
            r.notes.append(Note(line(node.start_mark.index), '가격 점검 값의 끝자리가 확실하지 않음', f'{k}: {shown} → {fixed}'))
        nums[('price_check', k)] = number(fixed)

    changes = []
    for path, node, around, label in leaves:
        s, e = node.start_mark.index, node.end_mark.index
        raw = text[s:e]
        if path == ('meta', 'price_date'):
            changes.append((s, e, raw.replace(od, nd)))
        elif path in nums:
            now = nums[path]
            d = decimals(raw)
            changes.append((s, e, f'{now:.{d}f}'))
        elif node.tag == 'tag:yaml.org,2002:str':
            head = around.rpartition('\n')[2] if len(path) > 3 and path[-3] == 'rows' and '\n' in around else ''
            ed = Editor(mv, raw, path, around, label, head).run()
            changes += [(s + a, s + b, t) for (a, b), t in ed.edits.items()]
            seen = set()
            for pos, why, must in sorted(ed.notes, key=lambda x: (x[0], not x[2])):
                if (why, must) not in seen or must:
                    r.notes.append(Note(line(s + pos), why, clip(s + pos), must))
                seen.add((why, must))
    held = [n for n in r.notes if '상장주식일 수' in n.why or '다른 상장사' in n.why]
    if held and mv.odays is not None:
        who = sorted({n.why[n.why.index('(') + 1:-1] for n in held})
        r.notes.insert(0, Note(0, '다른 상장사의 시가가 쓰였을 수 있음', ', '.join(who) + '. 브릿지에 시가로 넣었으면 값, 합계, 민감도, 처분 세금을 함께 고침'))
        # 브릿지에 시가로 넣은 값은 본문 여러 곳에 되풀이된다. 같은 숫자가 있는 곳을 모두 적는다
        vals = {f'{at(p[:-1] + (2,)):,.2f}' for p, n, _, _ in leaves
                if p[0] in ('bridge', 'inputs') and p[-1] == 1 and re.search(r'시가(?!총)|상장주식|보유 주식|등\)', n.value)
                and isinstance(at(p[:-1]), list) and len(at(p[:-1])) > 2 and isinstance(at(p[:-1] + (2,)), (int, float))}
        for x in sorted(v for v in vals if len(v) >= 5):
            for path, n, _, _ in leaves:
                if path[0] != 'changelog':
                    for m in find(text[n.start_mark.index:n.end_mark.index], x):
                        pos = n.start_mark.index + m.start()
                        r.notes.append(Note(line(pos), '보유 주식의 시가가 든 값', clip(pos)))
    changes = sorted(c for c in changes if text[c[0]:c[1]] != c[2])
    if old.shares != new.shares:
        r.notes.insert(0, Note(0, '상장주식 수 변동', f'{old.shares:,}주 → {new.shares:,}주. 입력 sc와 설명을 확인'))
    out, pos = [], 0
    for s, e, t in changes:
        out += [text[pos:s], t]
        pos = e
    body = ''.join(out) + text[pos:]
    r.px, r.edits = (old.px, new.px), len(changes)
    uniq = {}
    for n in r.notes:
        uniq.setdefault((n.line, n.why, n.text if n.line == 0 else ''), n)
    r.notes = list(uniq.values())

    try:
        after = yaml.safe_load(body)
    except yaml.YAMLError as e:
        raise Stop('고친 글을 YAML로 읽지 못했습니다. ' + str(e).split('\n')[0])
    if shape(after) != shape(allowed(data, nums)):
        raise Stop('허용한 항목 밖의 구조나 숫자가 바뀌었습니다.')

    a = b = None
    if verify:
        a, b = check(text, tmp), check(body, tmp)
        if not a.get('ok'):
            raise Stop('고치기 전부터 발행 검사에 걸립니다(BLOCK). 먼저 해결하세요.')
        if not b.get('ok'):
            raise Stop('고친 뒤 발행 검사에 걸립니다(BLOCK). ' + ' / '.join(b.get('errors', []))[:300])
        for x in b.get('issues', []):
            if x.get('rule') == 'LTM_STALE':
                r.notes.append(Note(0, '새 정기보고서 확인', x['message']))
        if a.get('base') is not None:
            pairs = [(x['name'], x['value'], y['value']) for x, y in zip(a['scenarios'], b['scenarios'])]
            if a.get('weighted') is not None:
                pairs.append(('확률가중', a['weighted'], b['weighted']))
            r.crossed = [f'주가가 {n} 가치를 {"넘어섬" if new.px > y else "밑돌게 됨"} ({fmt(old.px)}원/{won(x)} → {fmt(new.px)}원/{won(y)})'
                         for n, x, y in pairs if (old.px > x) != (new.px > y)]
        elif pc:
            for k, lim in (('pbr', 1), ('net_cash_pct', 50)):
                if isinstance(pc.get(k), (int, float)) and (pc[k] >= lim) != (nums[('price_check', k)] >= lim):
                    r.crossed.append(f'가격 점검의 {k}가 기준 {lim}을 넘나듦 ({pc[k]} → {nums[("price_check", k)]})')
    # 주가가 크게 움직였거나 가치를 넘나들었으면 해석 문장도 꼭 본다
    if r.crossed or abs(new.px / old.px - 1) >= 0.05:
        for n in r.notes:
            n.must = n.must or n.why == '주가를 해석한 문장'
    r.after = add_log(body, log_row(mv, a, b))
    yaml.safe_load(r.after)
    r.status = '고침'
    return r


def log_row(mv, a, b):
    o, n = fmt(mv.old.px), fmt(mv.new.px)
    msg = f'주가 기준일을 {mv.say(mv.od)}에서 {mv.say(mv.nd)}로 바꿈. ' + (f'종가 {o}원 → {n}원' if o != n else f'종가는 {o}원으로 같음')
    full = a and a.get('base') is not None
    if full:
        msg += f'. 기본 주당가치 {won(a["base"])} → {won(b["base"])}'
        if a.get('weighted') is not None:
            msg += f', 확률가중 {won(a["weighted"])} → {won(b["weighted"])}'
    why = '직전 거래일 종가로 갱신. ' + ('영업 가정, 할인율, 출발 실적은 그대로. '
                               "'약 OO원'으로 적은 조건별 계산값은 다시 계산하지 않음. " if mv.ltm else'영업 가정과 할인율은 그대로이며, 가치가 조금 달라진 것은 ' +
                               ('할인 일수가 바뀌어서임. ' if (mv.ndays or 0) >= 0 else f'평가 시점에서 지난 {-mv.ndays}일만큼 가치를 늘려서임. ') +
                               "'약 OO원'으로 적은 조건별 계산값은 다시 계산하지 않음. " if full or mv.odays is not None
                               else '해자 판단과 기업분석은 그대로. ') + 'tools/reprice.py로 고침'
    return f'["주가 기준일 변경", "{mv.today}", "{msg}.", "{why}."]'


def add_log(text, row):
    """changelog.log의 끝에 한 줄을 더한다."""
    root = yaml.compose(text, Loader=yaml.SafeLoader)
    top = {k.value: (k, v) for k, v in root.value}
    if 'changelog' in top:
        ch = top['changelog'][1]
        log = next((v for k, v in ch.value if k.value == 'log'), None) if isinstance(ch, yaml.MappingNode) else None
        if ch.flow_style or not isinstance(ch, yaml.MappingNode) or (log is not None and (log.flow_style or not log.value)):
            raise Stop('changelog의 모양이 달라 기록을 더하지 못했습니다.')
        if log is None:
            at = text.index('\n', top['changelog'][0].start_mark.index) + 1
            pad = ' ' * ch.start_mark.column
            return text[:at] + f'{pad}log:\n{pad}  - {row}\n' + text[at:]
        end = len(text[:log.end_mark.index].rstrip())
        # 끝에 붙은 주석 줄은 목록 안에 두고 그 앞에 더한다
        last = log.value[-1]
        while isinstance(last, (yaml.SequenceNode, yaml.MappingNode)) and not last.flow_style and last.value:
            last = last.value[-1][1] if isinstance(last, yaml.MappingNode) else last.value[-1]
        end = min(end, len(text[:last.end_mark.index].rstrip()))
        eol = text.find('\n', end)
        eol = len(text) if eol < 0 else eol
        return text[:eol] + f'\n{" " * log.start_mark.column}- {row}' + text[eol:]
    m = re.search(r'^sources:', text, re.M)
    block = f'changelog:\n  log:\n    - {row}\n'
    if m:
        return text[:m.start()] + block + '\n' + text[m.start():]
    return text.rstrip('\n') + '\n' + block


# ---------------------------------------------------------------- 실행

_P = None


def _one(job):
    global _P
    path, nd, db, today, tmp = job
    _P = _P or Prices(db)
    name = os.path.basename(path)
    try:
        return reprice(name, Path(path).read_text(encoding='utf-8'), nd, _P, today, tmp)
    except Stop as e:
        return Result(name, '멈춤', str(e))


def dirty(folder):
    """커밋되지 않은 변경이 있는 보고서 이름. git 저장소가 아니면 빈 집합."""
    r = subprocess.run(['git', 'status', '--porcelain', '-z', '--untracked-files=all', '--', '.'],
                       cwd=folder, capture_output=True, text=True)
    return {os.path.basename(x[3:] if x[2:3] == ' ' else x) for x in r.stdout.split('\0') if x} if r.returncode == 0 else set()


def listing(results, nd):
    """확인 목록. 주가가 가치를 넘나든 보고서를 맨 위에 둔다."""
    out = [f'주가 기준일 {nd} 갱신의 확인 목록',
           '[확인]은 고친 뒤 빌드한다. [참고]는 그대로 둬도 되지만 읽어 볼 문장이다. 줄 번호는 고치기 전 파일 기준이다.', '']
    for r in sorted((r for r in results if r.status == '고침'), key=lambda r: (not r.crossed, r.file)):
        out.append(f'## {r.file}  {fmt(r.px[0])}원 → {fmt(r.px[1])}원, 고친 곳 {r.edits}')
        out += ['  [확인] ' + c for c in r.crossed]
        for n in sorted(r.notes, key=lambda n: (not n.must, n.line)):
            out.append(f'  [{"확인" if n.must else "참고"}] {n.line}행 · {n.why} · {n.text}')
        if not r.crossed and not r.notes:
            out.append('  확인할 것 없음')
        out.append('')
    for st in ('멈춤', '건너뜀', '같음'):
        x = [r for r in results if r.status == st]
        if x:
            out += [f'## {st} {len(x)}개'] + [f'  {r.file} · {r.message}' for r in x] + ['']
    return '\n'.join(out)


def main(argv=None):
    ap = argparse.ArgumentParser(prog='npm run reprice --', description='보고서의 주가 기준일을 옮긴다. 기본은 미리보기다.')
    ap.add_argument('files', nargs='*', help='고칠 YAML. 이름을 대면 커밋되지 않은 보고서도 고친다')
    ap.add_argument('--date', help='새 주가 기준일 YYYY-MM-DD. 생략하면 직전 거래일')
    ap.add_argument('--only', action='append', default=[], help='파일 이름에 이 글자가 든 보고서만')
    ap.add_argument('--write', action='store_true', help='YAML을 고친다')
    ap.add_argument('--build', action='store_true', help='확인할 것이 없는 보고서의 HTML과 목록을 만든다 (--write와 함께)')
    ap.add_argument('--reports', default=str(ROOT / 'reports'), help=argparse.SUPPRESS)
    ap.add_argument('--db', default=str(DB), help=argparse.SUPPRESS)
    ap.add_argument('--out', default=str(ROOT / 'tmp'), help=argparse.SUPPRESS)
    ap.add_argument('--today', default=date.today().isoformat(), help=argparse.SUPPRESS)
    o = ap.parse_args(argv)
    if o.build and not o.write:
        ap.error('--build는 --write와 함께 씁니다.')
    try:
        prices = Prices(o.db)
        if o.date:
            try:
                nd = date.fromisoformat(o.date).isoformat()
            except ValueError:
                ap.error('--date는 YYYY-MM-DD로 적습니다.')
            if nd > o.today:
                ap.error('--date가 오늘보다 뒤입니다.')
            if not prices.complete(nd):
                raise Stop(f'{nd}의 전 종목 KRX 시세가 수집기에 없습니다. 거래일이면 먼저 받으세요.\n  {snapshot_hint(nd)}')
        else:
            nd, gap = prices.previous(o.today)
            if not nd:
                raise Stop('최근 60일 안에 전 종목 KRX 시세가 있는 날이 없습니다.')
            if gap:
                print(f'시세가 있는 마지막 날은 {nd}입니다. 그 뒤의 평일에 전 종목 KRX 시세가 없습니다.')
                for d, sure in gap:
                    print(f'  {d}{" (거래일)" if sure else ""}  {snapshot_hint(d)}')
                if o.write:
                    raise Stop(f'직전 거래일의 시세를 먼저 받으세요. 위 날짜가 모두 휴장일이면 --date {nd}를 붙이세요.')
                print(f'미리보기는 {nd} 시세로 보여 줍니다.\n')
    except Stop as e:
        print(str(e), file=sys.stderr)
        return 2

    folder = Path(o.reports)
    if o.files:
        paths = [Path(f).resolve() for f in o.files]
        miss = [str(p) for p in paths if not p.is_file()]
        if miss:
            ap.error('파일이 없습니다: ' + ', '.join(miss))
        busy = set()
    else:
        paths, busy = sorted(folder.glob('*.yaml')), dirty(folder)
    paths = [p for p in paths if not o.only or any(x in p.name for x in o.only)]
    if not paths:
        ap.error('해당하는 보고서가 없습니다.')
    out = Path(o.out)
    out.mkdir(parents=True, exist_ok=True)
    held = [Result(p.name, '멈춤', '커밋되지 않은 변경이 있음. 이 보고서를 고치려면 파일 이름을 대세요')
            for p in paths if p.name in busy]
    todo = [p for p in paths if p.name not in busy]
    with tempfile.TemporaryDirectory(dir=out) as tmp, ProcessPoolExecutor(JOBS) as ex:
        results = held + list(ex.map(_one, [(str(p), nd, o.db, o.today, tmp) for p in todo]))

    where = {p.name: p for p in paths}
    if o.write:
        for r in results:
            if r.status != '고침':
                continue
            p = where[r.file]
            if p.read_text(encoding='utf-8') != r.before:
                r.status, r.message = '멈춤', '갱신하는 동안 다른 곳에서 파일을 고침'
                continue
            t = p.with_name('.' + p.name + '.tmp')
            t.write_text(r.after, encoding='utf-8')
            os.replace(t, p)

    done = [r for r in results if r.status == '고침']
    lst = out / f'reprice_{nd}.txt'
    lst.write_text(listing(results, nd), encoding='utf-8')
    print(f'주가 기준일 {nd} · ' + (f'{len(done)}개의 YAML을 고쳤습니다' if o.write else f'미리보기 {len(done)}개 (고치지 않았습니다)'))
    for r in done:
        k = len(r.crossed) + sum(n.must for n in r.notes)
        print(f'  {r.file}  {fmt(r.px[0])}원 → {fmt(r.px[1])}원 · 고친 곳 {r.edits} · 확인 {k} · 참고 {sum(not n.must for n in r.notes)}'
              + (' · ' + r.crossed[0] if r.crossed else ''))
    for st in ('멈춤', '건너뜀', '같음'):
        x = [r for r in results if r.status == st]
        if x:
            print(f'{st} {len(x)}개' + ('' if st == '멈춤' else ': ' + ', '.join(r.file.removesuffix('.yaml') for r in x)))
            if st == '멈춤':
                print('\n'.join(f'  {r.file} · {r.message}' for r in x))
    print(f'확인 목록: {os.path.relpath(lst, ROOT)}')

    failed = any(r.status == '멈춤' for r in results)
    if o.build:
        ready = [r for r in done if not r.must]

        def build(r):
            return r, subprocess.run(['node', str(ROOT / 'tools' / 'build.js'), str(where[r.file]), '--no-index'],
                                     cwd=ROOT, capture_output=True, text=True)
        with ThreadPoolExecutor(JOBS) as ex:
            for r, b in ex.map(build, ready):
                if b.returncode:
                    failed = True
                    print(f'빌드 실패 {r.file}\n{b.stderr.strip()}')
        if ready:
            b = subprocess.run([sys.executable, '-I', str(ROOT / 'tools' / 'make_index.py'), 'dist'], cwd=ROOT, capture_output=True, text=True)
            if b.returncode:
                failed = True
                print('목록을 만들지 못했습니다. npm run index로 다시 실행하세요.\n' + b.stderr.strip())
        wait = [r.file for r in done if r.must]
        print(f'빌드 {len(ready)}개' + (f'. 확인할 것이 남아 빌드하지 않은 보고서 {len(wait)}개는 문장을 고친 뒤 npm run build로 만드세요.' if wait else ''))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
