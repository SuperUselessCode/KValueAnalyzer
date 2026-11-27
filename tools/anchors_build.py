#!/usr/bin/env python3
# 다모다란 원자료(엑셀, HTML)에서 공통 기준값 JSON을 만든다. 반기마다 새 자료를 받아 다시 돌린다.
#
# 실행법 (저장소 루트에서):
#   uv run --no-project --with xlrd --with openpyxl --with olefile python -I tools/anchors_build.py \
#       <원자료 폴더> [--betas <BetasGlobal.html>] [--out anchors] [--retrieved YYYY-MM-DD] [--saved YYYY-MM-DD]
#
# 원자료 폴더에 있어야 하는 파일 (모두 세계(Global) 자료. 미국 자료를 넣으면 오류로 멈춘다):
#   marginGlobal.xls capexGlobal.xls waccGlobal.xls EVAGlobal.xls fundgrEBGlobal.xls ratings.xls
#   ctryprem*.xls / ctryprem*.xlsx  (있는 만큼 모두. 파일마다 JSON 하나)
#   BetasGlobal.html                (다른 곳에 있으면 --betas로 지정)
# 받는 곳: 엑셀은 https://pages.stern.nyu.edu/~adamodar/pc/datasets/<파일명>,
#          베타는 https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/BetasGlobal.html
#
# 만드는 파일 (<out> 폴더, 이름의 연-월은 원자료에 적힌 갱신일에서 정한다):
#   damodaran_global_<YYYY-MM>.json  업종별 값
#   country_risk_<YYYY-MM>.json      나라별 주식위험프리미엄 (ctryprem 파일마다)
#   ratings_<YYYY-MM>.json           합성 등급표 (파일 안에 갱신일이 없어 파일의 마지막 저장일로 정한다)
#
# 규칙:
#   - 칸은 머리글 이름으로만 찾는다 (공백과 대소문자는 무시). 찾는 머리글이 없거나 둘 이상이면 오류로 멈춘다.
#   - 비율은 모두 소수로 적는다 (0.0479 = 4.79%). 배수와 베타는 그대로. 소수 6자리로 반올림한다.
#   - 원자료의 'NA'와 '#N/A'는 null로 적는다.
#   - --retrieved는 원자료를 받은 날, --saved는 JSON 저장일이다. 생략하면 둘 다 오늘이다.
#   - 조회는 node tools/anchors.js 로 한다.

import argparse
import datetime
import glob
import html
import json
import os
import re
import sys
import warnings
import zipfile
from html.parser import HTMLParser

import olefile
import openpyxl
import xlrd

XLS_URL = 'https://pages.stern.nyu.edu/~adamodar/pc/datasets/'
BETAS_URL = 'https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/BetasGlobal.html'
UNITS = ('비율은 소수로 적는다 (0.0479 = 4.79%). unit이 ratio인 칸이 비율이다. '
         'multiple(배수)과 number(베타 등)는 그대로, count는 개수, usd_million은 백만 달러. 소수 6자리로 반올림했다.')
NA = ('', 'NA', 'N/A', '#N/A', 'NR')


class BuildError(Exception):
    pass


def fail(msg):
    raise BuildError(msg)


def norm(s):
    return re.sub(r'\s+', '', str(s)).lower()


def rnd(v):
    return None if v is None else round(float(v), 6)


def num(v, where):
    if v is None or (isinstance(v, str) and v.strip() in NA):
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        fail(f'{where}: 숫자가 아닌 값 {v!r}')
    return rnd(v)


def pct_or_num(s, where):
    """HTML 표의 글자를 숫자로. '48.34%'는 0.4834."""
    s = s.strip().replace(',', '')
    if s in NA:
        return None
    try:
        return rnd(float(s[:-1]) / 100) if s.endswith('%') else rnd(float(s))
    except ValueError:
        fail(f'{where}: 숫자가 아닌 값 {s!r}')


# ---------- 원자료 읽기 ----------

def load_sheets(path):
    """{시트 이름: 행 목록}. 빈 칸과 오류 칸은 None, 날짜는 date, 글자는 앞뒤 공백을 뗀다."""
    out = {}
    if path.lower().endswith('.xlsx'):
        with warnings.catch_warnings():
            warnings.simplefilter('ignore')
            wb = openpyxl.load_workbook(path, data_only=True)
        for ws in wb.worksheets:
            rows = []
            for row in ws.iter_rows(values_only=True):
                vals = []
                for v in row:
                    if isinstance(v, datetime.datetime):
                        v = v.date()
                    elif isinstance(v, str):
                        v = v.strip()
                        if v == '' or v.startswith('#'):
                            v = None
                    vals.append(v)
                rows.append(vals)
            out[ws.title] = rows
    else:
        wb = xlrd.open_workbook(path)
        for sh in wb.sheets():
            rows = []
            for r in range(sh.nrows):
                vals = []
                for c in range(sh.ncols):
                    cell = sh.cell(r, c)
                    v = cell.value
                    if cell.ctype in (xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK, xlrd.XL_CELL_ERROR):
                        v = None
                    elif cell.ctype == xlrd.XL_CELL_DATE:
                        v = xlrd.xldate_as_datetime(v, wb.datemode).date()
                    elif isinstance(v, str):
                        v = v.strip() or None
                    vals.append(v)
                rows.append(vals)
            out[sh.name] = rows
    return out


def file_last_saved(path):
    """엑셀 파일 속성의 마지막 저장 시각 (ISO 글자). 없으면 None."""
    try:
        if path.lower().endswith('.xlsx'):
            core = zipfile.ZipFile(path).read('docProps/core.xml').decode('utf-8', 'replace')
            m = re.search(r'<dcterms:modified[^>]*>([^<]+)<', core)
            return m.group(1).rstrip('Z') if m else None
        ole = olefile.OleFileIO(path)
        try:
            t = ole.get_metadata().last_saved_time
        finally:
            ole.close()
        return t.replace(microsecond=0).isoformat() if t else None
    except Exception:
        return None


def need_sheet(sheets, name, fname):
    if name not in sheets:
        fail(f'{fname}: 시트 "{name}"가 없다. 있는 시트: {", ".join(sheets)}')
    return sheets[name]


def find_row(rows, label, fname, col=0, start=0, prefix=False):
    """col 칸의 글자가 label인(prefix면 label로 시작하는) 첫 행 번호."""
    want = norm(label)
    for r in range(start, len(rows)):
        v = rows[r][col] if col < len(rows[r]) else None
        if isinstance(v, str) and (norm(v).startswith(want) if prefix else norm(v) == want):
            return r
    fail(f'{fname}: "{label}" 행을 찾지 못했다')


def labelled(rows, label, fname, kind=(int, float)):
    """label로 시작하는 행에서 label 오른쪽의 첫 값(kind 형)."""
    r = find_row(rows, label, fname, prefix=True)
    for v in rows[r][1:]:
        if isinstance(v, kind) and not isinstance(v, bool):
            return v
    fail(f'{fname}: "{label}" 행에 값이 없다')


def header_map(row, fname, c0=0):
    """머리글 행 → {정규화한 이름: (칸 번호, 원래 이름)}. 같은 이름이 둘이면 오류."""
    m = {}
    for c in range(c0, len(row)):
        v = row[c]
        if v is None:
            if c > c0 and m:
                break  # 빈 칸에서 표가 끝난다
            continue
        k = norm(v)
        if k in m:
            fail(f'{fname}: 머리글 "{v}"가 둘 이상이다')
        m[k] = (c, str(v))
    return m


def col_of(hmap, names, fname):
    """names 가운데 하나와 이름이 같은 칸. 없으면 오류."""
    names = [names] if isinstance(names, str) else list(names)
    for n in names:
        if norm(n) in hmap:
            return hmap[norm(n)]
    fail(f'{fname}: 머리글 "{" / ".join(names)}"를 찾지 못했다. 있는 머리글: '
         + ', '.join(v[1] for v in hmap.values()))


def read_industry_table(path, spec):
    """'Industry Averages' 시트에서 spec의 칸을 읽는다. → (머리말 정보, {업종: {key: 값}}, {key: 원래 머리글}, {업종: 기업 수}, 시트의 행)."""
    fname = os.path.basename(path)
    rows = need_sheet(load_sheets(path), 'Industry Averages', fname)
    updated = labelled(rows, 'Date updated:', fname, kind=datetime.date)
    r = find_row(rows, 'What is this data?', fname)
    what = next((v for v in rows[r][1:] if isinstance(v, str)), None)
    if not any(isinstance(v, str) and norm(v) == 'global' for v in rows[r]):
        fail(f'{fname}: "What is this data?" 행에 Global 표시가 없다. 세계(Global) 자료가 아니다')
    h = find_row(rows, 'Industry Name', fname)
    hmap = header_map(rows[h], fname)
    cols = {key: col_of(hmap, header, fname) for key, header, *_ in spec}
    firms_c = col_of(hmap, 'Number of firms', fname)[0]
    data, firms = {}, {}
    for row in rows[h + 1:]:
        name = row[0]
        if not isinstance(name, str):
            continue
        if name in data:
            fail(f'{fname}: 업종 "{name}"이 두 번 나온다')
        data[name] = {key: num(row[c], f'{fname} {name} {hdr}') for key, (c, hdr) in cols.items()}
        firms[name] = num(row[firms_c], f'{fname} {name} 기업 수')
    if not data:
        fail(f'{fname}: 업종 행이 없다')
    info = {'file': fname, 'url': XLS_URL + fname, 'sheet': 'Industry Averages', 'what': what,
            'updated_in_file': updated.isoformat(), 'file_last_saved': file_last_saved(path)}
    return info, data, {key: hdr for key, (c, hdr) in cols.items()}, firms, rows


class TableParser(HTMLParser):
    """HTML의 표 행을 칸 글자의 목록으로 모은다. 칸 안의 태그는 버리고 글자를 잇는다."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows, self.row, self.cell, self.span = [], None, None, 1
        self.text = []

    def _close_cell(self):
        if self.cell is not None and self.row is not None:
            self.row.extend([re.sub(r'\s+', ' ', ''.join(self.cell)).strip()] + [''] * (self.span - 1))
        self.cell = None

    def _close_row(self):
        self._close_cell()
        if self.row is not None:
            self.rows.append(self.row)
        self.row = None

    def handle_starttag(self, tag, attrs):
        if tag == 'tr':
            self._close_row()
            self.row = []
        elif tag in ('td', 'th'):
            self._close_cell()
            if self.row is None:
                self.row = []
            self.cell = []
            try:
                self.span = max(1, int(dict(attrs).get('colspan') or 1))
            except ValueError:
                self.span = 1

    def handle_endtag(self, tag):
        if tag in ('td', 'th'):
            self._close_cell()
        elif tag in ('tr', 'table'):
            self._close_row()

    def handle_data(self, data):
        self.text.append(data)
        if self.cell is not None:
            self.cell.append(data)


def read_betas_html(path, spec):
    fname = os.path.basename(path)
    raw = open(path, 'rb').read()
    m = re.search(rb'charset=([\w-]+)', raw[:4000])
    enc = {'macintosh': 'mac_roman'}.get(m.group(1).decode().lower(), m.group(1).decode()) if m else 'latin-1'
    p = TableParser()
    p.feed(raw.decode(enc, 'replace'))
    p.close()
    p._close_row()
    text = re.sub(r'\s+', ' ', ' '.join(p.text))
    if not re.search(r'Betas by Sector \(Global\)', text):
        fail(f'{fname}: 제목에 "Betas by Sector (Global)"이 없다. 세계(Global) 자료가 아니다')
    m = re.search(r'Data used is as of (\w+) (\d{4})', text)
    if not m:
        fail(f'{fname}: "Data used is as of <월> <연도>" 문구를 찾지 못했다')
    try:
        month = datetime.datetime.strptime(m.group(1)[:3], '%b').month
    except ValueError:
        fail(f'{fname}: 갱신 월을 읽지 못했다: {m.group(0)}')
    h = next((i for i, r in enumerate(p.rows) if r and norm(r[0]) == norm('Industry Name')), None)
    if h is None:
        fail(f'{fname}: "Industry Name" 머리글 행을 찾지 못했다')
    hmap = {}
    for c, v in enumerate(p.rows[h]):
        if v:
            if norm(v) in hmap:
                fail(f'{fname}: 머리글 "{v}"가 둘 이상이다')
            hmap[norm(v)] = (c, v)
    cols = {key: col_of(hmap, header, fname) for key, header, *_ in spec}
    data = {}
    for row in p.rows[h + 1:]:
        if not row or not row[0]:
            continue
        name = row[0]
        if name in data:
            fail(f'{fname}: 업종 "{name}"이 두 번 나온다')
        if len(row) <= max(c for c, _ in cols.values()):
            fail(f'{fname}: 업종 "{name}" 행의 칸 수가 모자란다')
        data[name] = {key: pct_or_num(row[c], f'{fname} {name} {hdr}') for key, (c, hdr) in cols.items()}
    if not data:
        fail(f'{fname}: 업종 행이 없다')
    tax_mode = None
    tax_rate = None
    for row in p.rows[:h]:
        if row and row[0].startswith('Do you want to use marginal or effective tax rates'):
            tax_mode = next((v for v in row[1:] if v), None)
        if row and row[0].startswith('If marginal tax rate'):
            tax_rate = next((pct_or_num(v, fname) for v in row[1:] if v.endswith('%')), None)
    footer = re.search(r'Last Updated in (\w+ \d{4})', text)
    info = {'file': fname, 'url': BETAS_URL, 'sheet': None, 'what': 'Betas by Sector (Global)',
            'updated_in_file': f'{m.group(2)}-{month:02d}', 'updated_text': m.group(0),
            'footer_text': footer.group(0) if footer else None, 'file_last_saved': None,
            'precision': 'HTML 표에 보이는 자릿수 그대로다 (베타는 소수 2자리, 비율은 0.01%p)'}
    return info, data, {key: hdr for key, (c, hdr) in cols.items()}, {'tax_rate_used': tax_mode, 'marginal_tax_rate': tax_rate}


# ---------- 업종별 값 ----------
# (key, 원자료 머리글, 한국어 이름표, 단위, 소수 자릿수, 기본 출력 여부[, 표시])
BETA_SPEC = [
    ('n_firms', 'Number of firms', '기업 수', 'count', 0, True),
    ('beta', 'Beta', '회귀 베타', 'number', 2, True),
    ('de_ratio', 'D/E Ratio', '부채 ÷ 자기자본 (D/E)', 'ratio', 2, True),
    ('effective_tax_rate', 'Effective Tax rate', '유효세율', 'ratio', 2, True),
    ('unlevered_beta', 'Unlevered beta', '비레버드 베타', 'number', 2, True),
    ('cash_to_firm_value', 'Cash/Firm value', '현금 ÷ 기업가치', 'ratio', 2, True),
    ('unlevered_beta_cash_adj', 'Unlevered beta corrected for cash', '현금 보정 비레버드 베타', 'number', 2, True),
    ('hilo_risk', 'HiLo Risk', '고저 위험 (HiLo)', 'number', 4, False),
    ('std_equity', 'Standard deviation of equity', '주가 표준편차', 'ratio', 2, False),
    ('std_operating_income', 'Standard deviation in operating income (last 10 years)', '영업이익 표준편차 (10년)', 'ratio', 2, False),
]
MARGIN_SPEC = [
    ('gross_margin', 'Gross Margin', '총이익률', 'ratio', 2, True),
    ('operating_margin_pretax', 'Pre-tax Unadjusted Operating Margin', '세전 영업이익률 (조정 전)', 'ratio', 2, True),
    ('operating_margin_pretax_lease_adj', 'Pre-tax Lease adjusted Margin', '세전 영업이익률 (리스 조정)', 'ratio', 2, True),
    ('operating_margin_pretax_pre_sbc', 'Pre-tax, Pre-stock compensation Operating Margin', '세전 영업이익률 (주식보상 차감 전)', 'ratio', 2, True),
    ('operating_margin_pretax_lease_rd_adj', 'Pre-tax Lease & R&D adj Margin', '세전 영업이익률 (리스·R&D 조정)', 'ratio', 2, True),
    ('net_margin', 'Net Margin', '순이익률', 'ratio', 2, True),
    ('ebitda_to_sales', 'EBITDA/Sales', 'EBITDA ÷ 매출', 'ratio', 2, True),
    ('operating_margin_aftertax', 'After-tax Unadjusted Operating Margin', '세후 영업이익률 (조정 전)', 'ratio', 2, False),
    ('operating_margin_aftertax_lease_adj', 'After-tax Lease Adjusted Margin', '세후 영업이익률 (리스 조정)', 'ratio', 2, False),
    ('operating_margin_aftertax_lease_rd_adj', 'After-tax Lease & R&D adj Margin', '세후 영업이익률 (리스·R&D 조정)', 'ratio', 2, False),
    ('ebitda_sga_to_sales', 'EBITDASG&A/Sales', '(EBITDA + 판관비) ÷ 매출', 'ratio', 2, False),
    ('ebitda_rd_to_sales', 'EBITDAR&D/Sales', '(EBITDA + R&D) ÷ 매출', 'ratio', 2, False),
    ('cogs_to_sales', 'COGS/Sales', '매출원가 ÷ 매출', 'ratio', 2, False),
    ('rd_to_sales', 'R&D/Sales', 'R&D ÷ 매출', 'ratio', 2, False),
    ('sga_to_sales', 'SG&A/ Sales', '판관비 ÷ 매출', 'ratio', 2, False),
    ('sbc_to_sales', 'Stock-Based Compensation/Sales', '주식보상 ÷ 매출', 'ratio', 2, False),
    ('lease_expense_to_sales', 'Lease Expense/Sales', '리스 비용 ÷ 매출', 'ratio', 2, False),
]
CAPEX_SPEC = [
    ('net_capex_to_sales', 'Net Cap Ex/Sales', '순설비투자 ÷ 매출', 'ratio', 2, True),
    ('sales_to_invested_capital', 'Sales/ Invested Capital (LTM)', '매출 ÷ 투하자본', 'multiple', 4, True,
     {'role': 's2c', 'role_ko': '재투자 가정(s2c)에 쓰는 값'}),
    ('capex_to_depreciation', 'Cap Ex/Deprecn', '설비투자 ÷ 감가상각', 'multiple', 4, True,
     {'role': 'not_s2c', 'role_ko': '쓰지 않는 값 (s2c가 아니다. 매출 ÷ 투하자본과 헷갈리지 말 것)'}),
    ('net_capex_to_ebit_aftertax', 'Net Cap Ex/ EBIT (1-t)', '순설비투자 ÷ 세후 영업이익', 'ratio', 2, False),
    ('capex_usd_million', 'Capital Expenditures (US $ millions)', '설비투자', 'usd_million', 0, False),
    ('depreciation_usd_million', 'Depreciation & Amort ((US $ millions)', '감가상각·상각', 'usd_million', 0, False),
    ('acquisitions_usd_million', 'Acquisitions (US $ millions)', '인수', 'usd_million', 0, False),
    ('net_rd_usd_million', 'Net R&D (US $ millions)', '순 R&D', 'usd_million', 0, False),
]
WACC_SPEC = [
    ('cost_of_equity', 'Cost of Equity', '자기자본비용 (달러 기준)', 'ratio', 2, True),
    ('cost_of_debt_pretax', 'Cost of Debt', '세전 타인자본비용 (달러 기준)', 'ratio', 2, True),
    ('cost_of_debt_aftertax', 'After-tax Cost of Debt', '세후 타인자본비용 (달러 기준)', 'ratio', 2, True),
    ('debt_to_capital', 'D/(D+E)', '부채 비중 D/(D+E)', 'ratio', 2, True),
    ('cost_of_capital', 'Cost of Capital', '자본비용 (달러 기준)', 'ratio', 2, True),
    ('beta', 'Beta', '회귀 베타 (자본비용 표, 반올림 전)', 'number', 4, False),
    ('equity_to_capital', 'E/(D+E)', '자기자본 비중 E/(D+E)', 'ratio', 2, False),
    ('std_stock', 'Std Dev in Stock', '주가 표준편차', 'ratio', 2, False),
    ('tax_rate', 'Tax Rate', '유효세율 (자본비용 표)', 'ratio', 2, False),
]
FUNDGR_SPEC = [
    ('roc', 'ROC', '투하자본이익률 (ROC)', 'ratio', 2, True),
    ('reinvestment_rate', 'Reinvestment Rate', '재투자율', 'ratio', 2, False),
    ('expected_growth_ebit', 'Expected Growth in EBIT', '기대 영업이익 성장률 (ROC × 재투자율)', 'ratio', 2, False),
]
EVA_SPEC = [
    ('roc_eva', 'ROC', '투하자본이익률 (ROC, EVA 표)', 'ratio', 2, True),
    ('roe', 'ROE', '자기자본이익률 (ROE)', 'ratio', 2, False),
]
GROUPS_KO = {'beta': '베타', 'margin': '이익률', 'capex': '설비투자·재투자', 'wacc': '자본비용', 'roc': '투하자본이익률'}


def columns_meta(spec, headers, fname):
    out = {}
    for key, _h, ko, unit, dec, core, *extra in spec:
        out[key] = {'ko': ko, 'source': fname, 'header': headers[key], 'unit': unit, 'decimals': dec, 'core': core}
        if extra:
            out[key].update(extra[0])
    return out


def build_industry(src, betas_path, allow_mixed):
    p = lambda f: need_file(os.path.join(src, f))
    m_info, margin, m_hdr, m_firms, _ = read_industry_table(p('marginGlobal.xls'), MARGIN_SPEC)
    c_info, capex, c_hdr, c_firms, _ = read_industry_table(p('capexGlobal.xls'), CAPEX_SPEC)
    w_info, wacc, w_hdr, w_firms, w_rows = read_industry_table(p('waccGlobal.xls'), WACC_SPEC)
    e_info, eva, e_hdr, e_firms, _ = read_industry_table(p('EVAGlobal.xls'), EVA_SPEC)
    f_info, fund, f_hdr, f_firms, _ = read_industry_table(p('fundgrEBGlobal.xls'), FUNDGR_SPEC)
    b_info, beta, b_hdr, b_assume = read_betas_html(need_file(betas_path), BETA_SPEC)

    tables = [('BetasGlobal', beta), ('marginGlobal', margin), ('capexGlobal', capex), ('waccGlobal', wacc),
              ('EVAGlobal', eva), ('fundgrEBGlobal', fund)]
    names = list(wacc)
    for tname, t in tables:
        if set(t) != set(names):
            diff = sorted(set(t) ^ set(names))
            fail(f'{tname}의 업종 이름이 waccGlobal과 다르다: {diff[:10]}')

    # 기업 수가 표마다 같은지 본다. 다르면 서로 다른 시점의 자료가 섞인 것이다.
    notes, mixed = [], []
    for tname, firms in [('marginGlobal', m_firms), ('capexGlobal', c_firms), ('EVAGlobal', e_firms),
                         ('fundgrEBGlobal', f_firms), ('BetasGlobal', {k: v['n_firms'] for k, v in beta.items()})]:
        bad = [k for k in names if firms[k] != w_firms[k]]
        if bad:
            mixed.append(f'{tname}의 기업 수가 waccGlobal과 다르다 ({len(bad)}개 업종, 예: {bad[0]})')
    infos = [b_info, m_info, c_info, w_info, e_info, f_info]
    months = [i['updated_in_file'][:7] for i in infos]
    vintage = max(set(months), key=months.count)
    for i in infos:
        if i['updated_in_file'][:7] != vintage:
            msg = (f'{i["file"]}에 적힌 갱신일은 {i["updated_in_file"]}로 다른 표({vintage})와 다르다. '
                   f'파일의 마지막 저장일은 {i["file_last_saved"]}이다.')
            if mixed:
                mixed.append(msg)
            else:
                notes.append(msg + ' 기업 수가 모든 업종에서 다른 표와 같아 같은 시점의 자료로 보고 넣었다 (머리말의 날짜만 고쳐지지 않은 것으로 판단).')
    if b_info.get('footer_text') and b_info['updated_text'][-4:] not in b_info['footer_text']:
        notes.append(f'{b_info["file"]}의 맨 아래에는 "{b_info["footer_text"]}"라고 적혀 있으나 '
                     f'맨 위의 "{b_info["updated_text"]}"를 갱신일로 썼다.')
    if mixed:
        if not allow_mixed:
            fail('서로 다른 시점의 자료가 섞였다. 원자료를 다시 받거나 --allow-mixed를 붙인다.\n  ' + '\n  '.join(mixed))
        notes.extend(mixed)

    # ROC가 EVAGlobal과 fundgrEBGlobal에서 같은지 본다. 다른 업종에만 roc_eva를 남긴다.
    roc_diff = [k for k in names if eva[k]['roc_eva'] != fund[k]['roc']]
    beta_diff = [k for k in names if beta[k]['beta'] is not None and abs(round(wacc[k]['beta'], 2) - beta[k]['beta']) > 0.0051]
    if beta_diff:
        notes.append(f'베타 표의 회귀 베타가 자본비용 표의 베타(반올림)와 다른 업종: {", ".join(beta_diff[:10])}')

    industries = {}
    for k in names:
        roc = dict(fund[k])
        roc['roe'] = eva[k]['roe']
        if k in roc_diff:
            roc['roc_eva'] = eva[k]['roc_eva']
        industries[k] = {'beta': beta[k], 'margin': margin[k], 'capex': capex[k], 'wacc': wacc[k], 'roc': roc}

    # 합계 행의 값이 다른 업종 행과 소수 끝자리까지 같으면 원자료의 수식 오류일 수 있어 표시한다.
    for k in names:
        if not k.startswith('Total Market'):
            continue
        for g, key in (('roc', 'roc'), ('roc', 'roe')):
            v = industries[k][g][key]
            twins = [o for o in names if o != k and v is not None and industries[o][g][key] == v]
            if twins:
                msg = (f'{k}의 {key.upper()} {v}는 원자료에서 "{twins[0]}" 행의 값과 끝자리까지 같다. '
                       '원자료의 수식 오류일 수 있으니 쓰기 전에 확인한다.')
                industries[k].setdefault('notes', []).append(msg)
                notes.append(msg)

    columns = {
        'beta': columns_meta(BETA_SPEC, b_hdr, b_info['file']),
        'margin': columns_meta(MARGIN_SPEC, m_hdr, m_info['file']),
        'capex': columns_meta(CAPEX_SPEC, c_hdr, c_info['file']),
        'wacc': columns_meta(WACC_SPEC, w_hdr, w_info['file']),
        'roc': {**columns_meta(FUNDGR_SPEC, f_hdr, f_info['file']),
                **{k: v for k, v in columns_meta(EVA_SPEC, e_hdr, e_info['file']).items()}},
    }
    # roc 묶음의 순서: roc, roc_eva, 나머지
    order = ['roc', 'roc_eva', 'roe', 'reinvestment_rate', 'expected_growth_ebit']
    columns['roc'] = {k: columns['roc'][k] for k in order}
    columns['roc']['roc_eva']['ko'] += '. fundgrEBGlobal의 ROC와 다른 업종에만 있다'

    wname = w_info['file']
    assumptions = {
        'wacc': {
            'riskfree_rate': rnd(labelled(w_rows, 'Long Term Treasury bond rate', wname)),
            'equity_risk_premium': rnd(labelled(w_rows, 'Risk Premium to Use for Equity', wname)),
            'global_default_spread': rnd(labelled(w_rows, 'Global Default Spread to add to cost of debt', wname)),
            'marginal_tax_rate': rnd(labelled(w_rows, 'If yes, enter the marginal tax rate to use', wname)),
            'basis': next((v for v in w_rows[find_row(w_rows, 'Risk Premium to Use for Equity', wname, prefix=True)][1:]
                           if isinstance(v, str)), None),
            'ko': '자본비용 표의 전제. 달러 기준 무위험이자율, 주식위험프리미엄(세계 가중평균), 세계 부도 스프레드, 한계세율',
        },
        'beta': {**b_assume, 'ko': '베타 표에서 레버리지를 걷어낼 때 쓴 세율'},
    }
    meta = {
        'name': 'Damodaran 업종별 자료 (베타, 이익률, 설비투자, 자본비용, 투하자본이익률)',
        'region': 'Global',
        'region_ko': '세계(Global) 자료. 미국(US) 자료가 아니다',
        'vintage': vintage,
        'source_updated': max(i['updated_in_file'] for i in infos if i['updated_in_file'][:7] == vintage and len(i['updated_in_file']) == 10),
        'units': UNITS,
        'groups_ko': GROUPS_KO,
        'sources': infos,
        'assumptions': assumptions,
        'checks': {
            'industries': len(names),
            'n_firms_same_in_all_tables': not any('기업 수' in m for m in mixed),
            'roc_eva_equals_fundgr': not roc_diff,
            'roc_differs_in': roc_diff,
        },
        'notes': notes,
    }
    return vintage, {'meta': meta, 'columns': columns, 'industries': industries}


# ---------- 나라별 주식위험프리미엄 ----------

def build_country(path):
    fname = os.path.basename(path)
    sheets = load_sheets(path)
    rows = need_sheet(sheets, 'ERPs by country', fname)
    r = find_row(rows, 'Date of update:', fname)
    updated = next((v for v in rows[r][1:] if isinstance(v, datetime.date)), None)
    if updated is None:
        fail(f'{fname}: "Date of update:" 행에 날짜가 없다')
    update_note = next((v for v in rows[r][1:] if isinstance(v, str)), None)
    mature = labelled(rows, 'Enter the current risk premium for a mature equity market', fname)
    us = labelled(rows, 'Enter the current risk premium for the US', fname)
    mult = labelled(rows, 'If yes, enter the multiplier to use on the default spread', fname)

    h = find_row(rows, 'Country', fname)
    hmap = header_map(rows[h], fname)
    spec = [
        ('moodys_rating', "Moody's rating", '무디스 등급', 'text'),
        ('default_spread', 'Rating-based Default Spread', '등급 기반 부도 스프레드', 'ratio'),
        ('country_risk_premium', 'Country Risk Premium', '국가위험프리미엄', 'ratio'),
        ('total_erp', 'Total Equity Risk Premium', '총 주식위험프리미엄 (총 ERP)', 'ratio'),
        ('cds_spread', 'Sovereign CDS, net of Swiss CDS', '국가 CDS 스프레드 (스위스 CDS 차감)', 'ratio'),
        ('country_risk_premium_cds', 'Country Risk Premium3', '국가위험프리미엄 (CDS 기반)', 'ratio'),
        ('total_erp_cds', 'Total Equity Risk Premium2', '총 주식위험프리미엄 (CDS 기반)', 'ratio'),
    ]
    cols = {key: col_of(hmap, header, fname) for key, header, *_ in spec}
    p = find_row(rows, 'Frontier Markets (no sovereign ratings)', fname, start=h)
    countries = {}
    for row in rows[h + 1:p]:
        name = row[0]
        if not isinstance(name, str):
            continue
        if name in countries:
            fail(f'{fname}: 나라 "{name}"이 두 번 나온다')
        rec = {'table': 'rating'}
        for key, _hd, _ko, unit in spec:
            c, hdr = cols[key]
            v = row[c]
            rec[key] = (v if isinstance(v, str) and v not in NA else None) if unit == 'text' else num(v, f'{fname} {name} {hdr}')
        if rec['total_erp'] is None:
            fail(f'{fname}: 나라 "{name}"의 총 ERP가 비어 있다')
        countries[name] = rec

    ph = find_row(rows, 'Country', fname, start=p)
    pmap = header_map(rows[ph], fname)
    pspec = [
        ('prs_score', 'PRS Composite Risk Score', 'PRS 종합 위험 점수', 'number'),
        ('default_spread', 'Default Spread', '부도 스프레드 (PRS 점수 기반)', 'ratio'),
        ('country_risk_premium', 'CRP', '국가위험프리미엄 (PRS 점수 기반)', 'ratio'),
        ('total_erp', 'ERP', '총 주식위험프리미엄 (PRS 점수 기반)', 'ratio'),
    ]
    pcols = {key: col_of(pmap, header, fname) for key, header, *_ in pspec}
    n_prs = 0
    for row in rows[ph + 1:]:
        name = row[0]
        if not isinstance(name, str):
            if n_prs:
                break  # 빈 행에서 표가 끝난다
            continue
        if name in countries:
            fail(f'{fname}: 나라 "{name}"이 등급 표와 PRS 표에 모두 있다')
        rec = {'table': 'prs', 'moodys_rating': None}
        for key, _hd, _ko, _unit in pspec:
            c, hdr = pcols[key]
            rec[key] = num(row[c], f'{fname} {name} {hdr}')
        countries[name] = rec
        n_prs += 1
    if not n_prs:
        fail(f'{fname}: PRS 표(Frontier Markets)에 나라가 없다')

    # 무디스 등급이 없어 S&P·Fitch 등급에서 환산한 나라를 표시한다.
    srows = need_sheet(sheets, "Sovereign Ratings (Moody's,S&P)", fname)
    sh = find_row(srows, 'Country', fname)
    smap = header_map(srows[sh], fname)
    c_adj, _ = col_of(smap, "Moody's rating", fname)
    c_raw, raw_hdr = col_of(smap, "Moody's Rating (unadj)", fname)
    imputed = []
    for row in srows[sh + 1:]:
        name = row[0]
        if isinstance(name, str) and name in countries and countries[name]['table'] == 'rating':
            if row[c_raw] != row[c_adj]:
                countries[name]['rating_imputed'] = True
                imputed.append(name)

    # 산식(국가위험프리미엄 = 부도 스프레드 × 배수)에서 벗어난 나라를 적어 둔다. 미국이 그렇다.
    off = [k for k, c in countries.items()
           if abs(c['default_spread'] * mult - c['country_risk_premium']) > 2e-6
           or abs(mature + c['country_risk_premium'] - c['total_erp']) > 2e-6]

    columns = {
        'rating': {key: {'ko': ko, 'header': cols[key][1], 'unit': unit} for key, _h, ko, unit in spec},
        'prs': {key: {'ko': ko, 'header': pcols[key][1], 'unit': unit} for key, _h, ko, unit in pspec},
    }
    meta = {
        'name': f'Damodaran 나라별 주식위험프리미엄 ({updated.year}년 {updated.month}월)',
        'region': 'Global',
        'region_ko': '세계(Global) 자료. 나라별 값',
        'vintage': f'{updated.year}-{updated.month:02d}',
        'source_updated': updated.isoformat(),
        'source_update_note': update_note,
        'mature_market_erp': rnd(mature),
        'us_erp': rnd(us),
        'equity_volatility_multiplier': rnd(mult),
        'formula': '국가위험프리미엄 = 부도 스프레드 × 주식 변동성 배수, 총 ERP = 성숙시장 프리미엄 + 국가위험프리미엄',
        'units': UNITS,
        'tables_ko': {'rating': '국가 신용등급 기반 표', 'prs': 'PRS 점수 기반 표 (Frontier Markets. 국가 신용등급이 없는 나라)'},
        'sources': [{'file': fname, 'url': XLS_URL + fname, 'sheet': 'ERPs by country',
                     'updated_in_file': updated.isoformat(), 'file_last_saved': file_last_saved(path)}],
        'checks': {'countries': len(countries), 'rating_table': len(countries) - n_prs, 'prs_table': n_prs},
        'notes': [
            '등급 표의 머리글 행에서 지역 칸의 이름이 "Africa"로 적혀 있어(머리글이 아니라 값) 지역은 담지 않았다.',
            f'"{cols["moodys_rating"][1]}" 칸에는 무디스 등급이 없는 나라의 S&P·Fitch 환산 등급이 섞여 있다. '
            f'"{raw_hdr}"가 다른 나라에 rating_imputed를 붙였다: {", ".join(imputed) if imputed else "없음"}.',
            'CDS 기반 값은 CDS가 없는 나라에서 null이다.',
            'formula의 산식에서 벗어난 나라(원자료가 부도 스프레드에 배수를 곱하지 않고 그대로 더한 나라): '
            + (', '.join(off) if off else '없음') + '.',
        ],
    }
    return meta['vintage'], {'meta': meta, 'columns': columns, 'countries': countries}


# ---------- 합성 등급표 ----------

RATING_TABLES = [
    ('large', 'For large non-financial service firms', '큰 기업 표 (시가총액 50억 달러 이상)'),
    ('small', 'For smaller and riskier non-financial service firms', '작은 기업 표 (시가총액 50억 달러 미만)'),
]
RATING_COLS = [
    ('gt', ['greater than', '>'], '이자보상배율 하한', 'multiple'),
    ('lte', ['≤ to', '<= to'], '이자보상배율 상한', 'multiple'),
    ('rating', ['Rating is'], '등급 (무디스/S&P)', 'text'),
    ('spread', ['Spread is'], '부도 스프레드', 'ratio'),
]


def build_ratings(path):
    fname = os.path.basename(path)
    sheets = load_sheets(path)
    rows = next((rs for rs in sheets.values()
                 if any(isinstance(v, str) and norm(v) == norm(RATING_TABLES[0][1]) for r in rs for v in r)), None)
    if rows is None:
        fail(f'{fname}: "{RATING_TABLES[0][1]}" 표가 있는 시트를 찾지 못했다')
    tables, columns = {}, {}
    for key, title, ko in RATING_TABLES:
        pos = next(((r, c) for r, row in enumerate(rows) for c, v in enumerate(row)
                    if isinstance(v, str) and norm(v) == norm(title)), None)
        if pos is None:
            fail(f'{fname}: 표 제목 "{title}"을 찾지 못했다')
        r0, c0 = pos
        h = next((r for r in range(r0 + 1, min(r0 + 6, len(rows)))
                  if any(isinstance(v, str) and norm(v) == norm('Rating is') for v in rows[r][c0:])), None)
        if h is None:
            fail(f'{fname}: "{title}" 아래에서 머리글 행("Rating is")을 찾지 못했다')
        hmap = header_map(rows[h], fname, c0)
        cols = {k: col_of(hmap, names, fname) for k, names, *_ in RATING_COLS}
        out = []
        for row in rows[h + 1:]:
            if row[cols['rating'][0]] is None:
                break
            rating = str(row[cols['rating'][0]])
            parts = rating.split('/')
            out.append({'gt': num(row[cols['gt'][0]], f'{fname} {title} 하한'),
                        'lte': num(row[cols['lte'][0]], f'{fname} {title} 상한'),
                        'rating': rating, 'moodys': parts[0], 'sp': parts[-1],
                        'spread': num(row[cols['spread'][0]], f'{fname} {title} {rating}')})
        if len(out) < 2 or any(a['gt'] >= b['gt'] for a, b in zip(out, out[1:])):
            fail(f'{fname}: "{title}" 표의 구간이 오름차순이 아니거나 행이 모자란다')
        tables[key] = {'title': title, 'ko': ko, 'rows': out}
        columns[key] = {k: {'ko': ko_, 'header': cols[k][1], 'unit': unit} for k, _n, ko_, unit in RATING_COLS}
    size_note = next((v for r in rows for v in r if isinstance(v, str) and v.startswith('Small:')), None)
    saved = file_last_saved(path)
    meta = {
        'name': 'Damodaran 합성 등급표 (이자보상배율 → 등급 → 부도 스프레드)',
        'region': 'Global',
        'region_ko': '세계(Global) 공통 표. 나라 구분이 없다',
        'vintage': saved[:7] if saved else None,
        'source_updated': None,
        'source_updated_note': '파일 안에 갱신일이 없다. 파일의 마지막 저장일(file_last_saved)로 시점을 정했다.',
        'size_rule': size_note,
        'lookup_rule': '이자보상배율이 하한(gt) 이상인 행 가운데 맨 아래 행을 쓴다 (원자료 엑셀의 VLOOKUP과 같다).',
        'units': UNITS,
        'sources': [{'file': fname, 'url': XLS_URL + fname, 'sheet': next(k for k, v in sheets.items() if v is rows),
                     'updated_in_file': None, 'file_last_saved': saved}],
        'notes': ['원자료에는 금융회사용 표와 인프라·유틸리티용 표도 있으나 담지 않았다.',
                  '큰 기업 표와 작은 기업 표는 하한 칸의 머리글이 다르다 (">"와 "greater than").'],
    }
    return meta['vintage'], {'meta': meta, 'columns': columns, 'tables': tables}


# ---------- 쓰기 ----------

def need_file(path):
    if not os.path.isfile(path):
        fail(f'원자료가 없다: {path}')
    return path


def dump(doc, rows_key):
    """meta와 columns는 들여 쓰고, 업종·나라·표는 한 줄에 하나씩 적는다."""
    js = lambda o, **kw: json.dumps(o, ensure_ascii=False, **kw)
    parts = []
    for k, v in doc.items():
        if k != rows_key:
            body = js(v, indent=1).replace('\n', '\n ')
        else:
            body = '{\n' + ',\n'.join(f'  {js(name)}: {js(rec)}' for name, rec in v.items()) + '\n }'
        parts.append(f' {js(k)}: {body}')
    return '{\n' + ',\n'.join(parts) + '\n}\n'


def main():
    ap = argparse.ArgumentParser(description='다모다란 원자료에서 anchors/*.json을 만든다')
    ap.add_argument('src', help='원자료 폴더')
    ap.add_argument('--betas', help='BetasGlobal.html 경로 (기본: <원자료 폴더>/BetasGlobal.html)')
    ap.add_argument('--out', default='anchors', help='JSON을 둘 폴더 (기본: anchors)')
    ap.add_argument('--retrieved', help='원자료를 받은 날 YYYY-MM-DD (기본: 오늘)')
    ap.add_argument('--saved', help='JSON 저장일 YYYY-MM-DD (기본: 오늘)')
    ap.add_argument('--allow-mixed', action='store_true', help='시점이 다른 표가 섞여도 멈추지 않는다')
    a = ap.parse_args()
    today = datetime.date.today().isoformat()
    for d in (a.retrieved, a.saved):
        if d and not re.fullmatch(r'\d{4}-\d{2}-\d{2}', d):
            ap.error(f'날짜는 YYYY-MM-DD로 적는다: {d}')
    stamp = {'retrieved': a.retrieved or today, 'saved': a.saved or today}

    try:
        if not os.path.isdir(a.src):
            fail(f'원자료 폴더가 없다: {a.src}')
        outputs = []
        vintage, doc = build_industry(a.src, a.betas or os.path.join(a.src, 'BetasGlobal.html'), a.allow_mixed)
        outputs.append((f'damodaran_global_{vintage}.json', doc, 'industries'))
        ctry = sorted(glob.glob(os.path.join(a.src, 'ctryprem*.xls')) + glob.glob(os.path.join(a.src, 'ctryprem*.xlsx')))
        if not ctry:
            fail(f'{a.src}에 ctryprem*.xls(x)가 없다')
        seen = {}
        for path in ctry:
            vintage, doc = build_country(path)
            if vintage in seen:
                fail(f'갱신일이 같은 ctryprem 파일이 둘이다 ({vintage}): {seen[vintage]}, {os.path.basename(path)}')
            seen[vintage] = os.path.basename(path)
            outputs.append((f'country_risk_{vintage}.json', doc, 'countries'))
        vintage, doc = build_ratings(need_file(os.path.join(a.src, 'ratings.xls')))
        if not vintage:
            fail('ratings.xls의 마지막 저장일을 읽지 못해 파일 이름의 연-월을 정할 수 없다')
        outputs.append((f'ratings_{vintage}.json', doc, 'tables'))
    except BuildError as e:
        print(f'오류: {e}', file=sys.stderr)
        sys.exit(1)

    os.makedirs(a.out, exist_ok=True)
    for name, doc, rows_key in outputs:
        meta = doc['meta']
        doc['meta'] = {**{k: meta[k] for k in ('name', 'region', 'region_ko', 'vintage', 'source_updated')},
                       **stamp, **{k: v for k, v in meta.items() if k not in ('name', 'region', 'region_ko', 'vintage', 'source_updated')}}
        path = os.path.join(a.out, name)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(dump(doc, rows_key))
        print(f'{path}: {rows_key} {len(doc[rows_key])}개, 갱신일 {meta["source_updated"] or "(파일에 없음)"}')
        for n in meta.get('notes', []):
            print(f'  참고: {n}')


if __name__ == '__main__':
    main()
