"""tools/reprice.py의 시험. .venv/bin/python -I tests/reprice_test.py
작은 시세 DB와 가상기업 YAML을 임시 폴더에 만들어 쓴다. 수집기 DB와 reports/를 건드리지 않는다."""
import contextlib
import importlib.util
import io
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('reprice', ROOT / 'tools' / 'reprice.py')
rp = importlib.util.module_from_spec(spec)
sys.modules['reprice'] = rp
spec.loader.exec_module(rp)

OLD, NEW, TODAY = '2026-12-08', '2026-12-24', '2026-12-28'
SHARES = 22_946_994


def make_db(path):
    """12월 8일 2,690원, 12월 24일 2,815원. 22일은 두 종목만 있고 시가총액이 없다. 28일은 행이 하나뿐이다."""
    c = sqlite3.connect(path)
    c.execute('create table companies (stock_code text primary key, name_kr text)')
    c.execute('create table prices_daily (stock_code text, trade_date text, market_cap integer, shares_outstanding integer)')
    names = {'000100': '가상기업', '000200': '비교산업'} | {f'9{i:05d}': f'채움회사{i}' for i in range(20)}
    c.executemany('insert into companies values (?,?)', names.items())
    for d, a, b in ((OLD, 2690, 10000), ('2026-12-23', 2800, 10500), (NEW, 2815, 11000), ('2027-01-04', 2900, 11000),
                    ('2027-01-05', 2950, 11200), ('2027-04-01', 3000, 11000)):
        for code in names:
            px, sh = (a, SHARES) if code == '000100' else (b, 10_000_000)
            c.execute('insert into prices_daily values (?,?,?,?)', (code, d, px * sh, sh))
    c.executemany('insert into prices_daily values (?,?,null,null)', [('000100', '2026-12-22'), ('000200', '2026-12-22'), ('000100', '2026-12-28')])
    c.commit()
    c.close()


def report(**k):
    """전체 보고서 모양의 조각. 발행 검사는 거치지 않는다(verify=False)."""
    body = k.get('body', '12월 8일 종가 2,690원에 견준 값입니다.')
    return f'''# 머리 주석
template_version: {k.get('version', 1.9)}
meta:
  company: "가상기업"
  code: "000100 · 코스닥"
  price_date: "{k.get('od', OLD)}"
  base_year: 2026
headline:
  - ["보통주 주가", "2,690원", "12월 8일 KRX"]
  - ["시가총액", "617.27억원", "보통주 22,946,994주"]
sections:
  - title: "1. 기업 개요"
    blocks:
      - p: "{body}"
inputs:
  rows:
    - [px, "12월 8일 한국거래소 종가", {k.get('px', 2690)}, "원", 1, A11]   # 줄 주석
    - [days, "12월 8일부터 연말까지", 23, "일", 1, A11]
    - [m1, "이익률", 26.9, "%", 1, A01]
quality:
  facts:
    px: {{ref: A11, at: "2026-12-08 KRX 시가총액 ÷ 상장주식 수", range: [2690, 2690]}}
    days: {{ref: A11, at: "12월 8일과 31일의 날짜 차"}}
changelog:
  log:
    - ["첫 발행", "2026-12-09", "12월 8일 종가 2,690원으로 발행.", "처음."]

sources:
  - "[1] KRX 전종목 시세 2026-12-08. 시가총액 61,727,413,860원. 2026-12-09 조회."
  - "[2] 한국은행 ECOS 국고채 10년 2026-12-08 3.843%. 2026-12-09 조회."
'''


class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.TemporaryDirectory()
        cls.db = Path(cls.dir.name) / 'kv.db'
        make_db(cls.db)
        cls.prices = rp.Prices(cls.db)

    @classmethod
    def tearDownClass(cls):
        cls.prices.con.close()
        cls.dir.cleanup()

    def go(self, text, nd=NEW):
        return rp.reprice('가상기업.yaml', text, nd, self.prices, TODAY, verify=False)

    def body(self, text):
        """본문 문단 하나를 갱신한 결과와 확인 사유."""
        r = self.go(report(body=text))
        at = next(i for i, l in enumerate(r.after.split('\n')) if l.startswith('      - p: '))
        got = r.after.split('\n')[at][len('      - p: "'):-1]
        return got, [n.why for n in r.notes if n.line == at + 1 and n.must]


class Text(Base):
    def test_structured_values(self):
        t = self.go(report()).after
        for want in ('price_date: "2026-12-24"', '"2,815원", "12월 24일 KRX"', '"645.96억원"',
                     '[px, "12월 24일 한국거래소 종가", 2815, "원", 1, A11]   # 줄 주석',
                     '[days, "12월 24일부터 연말까지", 7, "일", 1, A11]', 'range: [2815, 2815]', '# 머리 주석',
                     '12월 24일과 31일의 날짜 차', '시가총액 64,595,788,110원', '[m1, "이익률", 26.9, "%", 1, A01]'):
            self.assertIn(want, t)

    def test_partial_number(self):
        s, _ = self.body('12월 8일 종가 2,690원이고 매출은 12,690원, 2,690억원, 2,690.5원입니다.')
        self.assertEqual(s, '12월 24일 종가 2,815원이고 매출은 12,690원, 2,690억원, 2,690.5원입니다.')

    def test_other_dates_kept(self):
        for t in ('12월 8일 국고채 10년 금리는 3.843%입니다.', '환율은 12월 8일 1,319.60원입니다.',
                  '12월 8일 공시한 신탁 계약입니다.', '외국인 보유율은 12월 8일 21.29%입니다.'):
            self.assertEqual(self.body(t)[0], t)
        after = self.go(report()).after
        self.assertIn('국고채 10년 2026-12-08 3.843%. 2026-12-09 조회."', after)
        self.assertIn('2026-12-24. 시가총액 64,595,788,110원. 2026-12-09 조회(12월 24일 시세는 2026-12-28 조회)."', after)

    def test_multiple_verified(self):
        # 617.27 ÷ 92.20 = 6.7배, 645.96 ÷ 92.20 = 7.0배
        s, _ = self.body('12월 8일 시가총액 617.27억원은 순이익 92.20억원의 6.7배입니다.')
        self.assertEqual(s, '12월 24일 시가총액 645.96억원은 순이익 92.20억원의 7.0배입니다.')

    def test_multiple_unverified(self):
        s, why = self.body('12월 8일 시가총액 617.27억원은 순이익 92.20억원의 9.9배입니다.')
        self.assertIn('9.9배', s)
        self.assertIn('배수가 검산되지 않음', why)

    def test_percent(self):
        # 455.16 ÷ 645.96 = 70.46%
        self.assertEqual(self.body('현금 455.16억원은 시가총액의 73.7%입니다.')[0], '현금 455.16억원은 시가총액의 70.5%입니다.')

    def test_bare_percent(self):
        # 60 ÷ 617.27 = 9.72%, 60 ÷ 645.96 = 9.29%
        self.assertTrue(self.body('순현금은 시가총액의 50.0%입니다. 일부를 빼면 60.00억원, 9.72%입니다.')[0].endswith('60.00억원, 9.29%입니다.'))
        s, _ = self.body('시가총액을 봅니다. 20억원은 자본의 4.3%, 60.00억원은 9.72%입니다.')
        self.assertIn('9.72%', s)

    def test_unlisted_market(self):
        t = '비상장회사의 12월 8일 코넥스 시세를 썼습니다.'
        self.assertEqual(self.body(t)[0], t)

    def test_rescale_ambiguous(self):
        self.assertIsNone(rp.rescale('12.5', 100e8, 101e8, [], False, 100))
        self.assertEqual(rp.rescale('50', 100e8, 200e8, [], False, 100), '25')

    def test_peer_cap(self):
        s, _ = self.body('비교산업의 12월 8일 시가총액은 1,000.00억원입니다.')
        self.assertEqual(s, '비교산업의 12월 24일 시가총액은 1,100.00억원입니다.')

    def test_held_stock_listed(self):
        s, why = self.body('보유한 비교산업 주식을 12월 8일 종가 10,000원으로 평가했습니다.')
        self.assertIn('10,000원', s)
        self.assertTrue(any('비교산업' in w for w in why))

    def test_past_and_option(self):
        for t in ('작성 당시인 12월 8일 주가 2,690원으로 계산했습니다.', '11월 3일 종가 2,690원에서 출발했습니다.',
                  '주가 2,690원, 행사가 2,700원, 변동성 30%로 계산했습니다.'):
            self.assertEqual(self.body(t)[0], t)

    def test_days(self):
        self.assertEqual(self.body('결산일까지 23일입니다. 23일 뒤 공시합니다.')[0], '결산일까지 7일입니다. 23일 뒤 공시합니다.')

    def test_iso_particle(self):
        self.assertEqual(self.body('주가 기준일 2026-12-08과 연말 사이입니다.')[0], '주가 기준일 2026-12-24와 연말 사이입니다.')

    def test_range_listed(self):
        s, why = self.body('최근 1년 종가 범위는 2,100~2,690원입니다.')
        self.assertIn('2,690원', s)
        self.assertIn('1년 범위', why)

    def test_cap_forms(self):
        f = {a: b for a, b, _ in rp.cap_forms(3_833_456_000_000, 4_001_122_000_000)}
        self.assertEqual(f['3조 8,334.56억'[:-1]], '4조 11.22')
        self.assertEqual(f['38,334.56'], '40,011.22')
        self.assertEqual(f['3,833,456백만'], '4,001,122백만')


class Whole(Base):
    def test_changelog(self):
        r = self.go(report())
        d = rp.yaml.safe_load(r.after)
        self.assertEqual(len(d['changelog']['log']), 2)
        self.assertIn('종가 2,690원으로 발행', d['changelog']['log'][0][2])   # 옛 기록은 그대로
        self.assertIn('종가 2,690원 → 2,815원', d['changelog']['log'][1][2])
        no = report().split('changelog:')[0] + 'sources:\n  - "[1] 자료"\n'
        self.assertEqual(len(rp.yaml.safe_load(self.go(no).after)['changelog']['log']), 1)

    def test_twice(self):
        a = self.go(report()).after
        self.assertEqual(self.go(a).status, '같음')
        back = self.go(a, '2026-12-23').after
        self.assertEqual(back.count('시세는 2026-12-28 조회'), 1)

    def test_legacy_skipped(self):
        self.assertEqual(self.go(report(version=1.7)).status, '건너뜀')

    def test_stops(self):
        with self.assertRaisesRegex(rp.Stop, '90일 넘게'):
            self.go(report(), '2027-04-01')
        with self.assertRaisesRegex(rp.Stop, '되돌리지'):
            self.go(self.go(report(), '2027-01-04').after, NEW)
        with self.assertRaisesRegex(rp.Stop, 'KRX 종가'):
            self.go(report(px=2700))
        with self.assertRaisesRegex(rp.Stop, '수집기에 없습니다'):
            self.go(report(od='2026-12-22'))

    def test_complete_and_previous(self):
        self.assertFalse(self.prices.complete('2026-12-22'))
        self.assertTrue(self.prices.complete(NEW))
        day, gap = self.prices.previous('2026-12-29')
        self.assertEqual(day, NEW)
        self.assertEqual(gap, [('2026-12-25', False), ('2026-12-28', True)])
        self.assertEqual(self.prices.previous('2026-12-25'), (NEW, []))


class NextYear(Base):
    """평가 시점(2026-12-31)을 지난 기준일."""
    DAY = '2027-01-04'

    def text(self, s, nd=DAY):
        r = self.go(report(body=s), nd)
        i = next(i for i, l in enumerate(r.after.split('\n')) if l.startswith('      - p: '))
        return r.after.split('\n')[i][len('      - p: "'):-1], [n.why for n in r.notes if n.line == i + 1 and n.must]

    def test_values(self):
        r = self.go(report(), self.DAY)
        for want in ('price_date: "2027-01-04"', '[days, "연말부터 2027년 1월 4일까지", -4, "일", 1, A11]',
                     '12월 31일과 2027년 1월 4일의 날짜 차', '"2,900원", "2027년 1월 4일 KRX"',
                     '2026-12-09 조회(2027년 1월 4일 시세는 2026-12-28 조회)', '12월 8일에서 2027년 1월 4일로 바꿈'):
            self.assertIn(want, r.after)
        self.assertIn('배당락', [n.why for n in r.notes])
        self.assertIn('배당락일이 지났으면', next(n.text for n in r.notes if n.why == '배당락'))
        self.assertIn('전년도 배당금', next(n.text for n in r.notes if n.why == '배당락'))
        self.assertNotIn('배당락', [n.why for n in self.go(report()).notes])

    def test_year_prefix(self):
        self.assertEqual(self.text('2026년 12월 8일 종가 2,690원입니다.')[0], '2027년 1월 4일 종가 2,900원입니다.')
        t = '2025년 12월 8일 종가는 3,000원이었습니다.'
        self.assertEqual(self.text(t)[0], t)
        self.assertEqual(self.body(t)[0], t)

    def test_discount_words(self):
        self.assertEqual(self.text('2026년 말 기준이고 주가 기준일까지 23일만큼 당겨 옵니다.')[0],
                         '2026년 말 기준이고 주가 기준일까지 지난 4일만큼 자기자본비용으로 늘려 잡습니다.')
        self.assertEqual(self.text('주당가치는 주가 기준일까지 23일만큼 자기자본비용으로 할인한 값입니다.')[0],
                         '주당가치는 주가 기준일까지 지난 4일만큼 자기자본비용으로 늘린 값입니다.')
        self.assertEqual(self.text('결산일까지 23일입니다.')[0], '결산일에서 4일 지났습니다.')
        s, why = self.text('12월 8일에서 31일까지 23일입니다.')
        self.assertEqual(s, '12월 8일에서 31일까지 23일입니다.')
        self.assertIn('평가 시점을 지나 앞뒤가 뒤집힌 날짜', why)
        self.assertIn('평가 시점을 지나 다시 써야 할 일수', why)

    def test_reversed_meaning(self):
        for s in ('연말 지분가치는 12월 8일로 할인합니다.', '브릿지에서 한 번만 반영하고 연말 가치를 12월 8일에 맞춰 할인합니다.'):
            self.assertIn('평가 시점을 지나 다시 써야 할 할인 문장', self.text(s)[1])
        for s in ('주가 기준일까지 23일만큼 자기자본비용으로 할인합니다(약 7억원).',
                  '주가 기준일까지 23일만큼 자기자본비용으로 할인한 값입니다. 그래서 자기자본 가치가 조금 작습니다.'):
            self.assertIn('늘린 일수에 따라 다시 볼 금액이나 크기 비교', self.text(s)[1])
        self.assertNotIn('평가 시점을 지나 다시 써야 할 할인 문장', self.text('할인율은 연말 기준으로 정했습니다.')[1])

    def test_again(self):
        first = report(body='주가 기준일까지 23일만큼 당겨 옵니다. 12월 8일 종가 2,690원입니다.')
        first = first.replace('  base_year: 2026\n', '  base_year: 2026\n  written: "2026-12-09"\n')
        a = self.go(first, self.DAY).after
        b = self.go(a, '2027-01-05').after
        c = self.go(self.go(report(body='계산은 12월 8일까지 23일만큼 당겨 옵니다.'), self.DAY).after, '2027-01-05').after
        self.assertIn('계산은 2027년 1월 5일까지 지난 5일만큼 자기자본비용으로 늘려 잡습니다.', c)
        for want in ('지난 5일만큼 자기자본비용으로 늘려 잡습니다. 2027년 1월 5일 종가 2,950원', '"연말부터 2027년 1월 5일까지", -5',
                     '12월 31일과 2027년 1월 5일의 날짜 차', '(2027년 1월 5일 시세는 2026-12-28 조회)'):
            self.assertIn(want, b)


class Ltm(Base):
    def test_no_days(self):
        import re
        t = report().replace('  base_year: 2026\n', '  base_year: 2026\n  valuation_basis: ltm\n')
        t = re.sub(r'    - \[days, .*\n|    days: \{.*\n', '', t)
        for nd, ex in ((NEW, False), ('2027-01-04', True), ('2027-04-01', True)):
            r = self.go(t, nd)
            self.assertIn(f'price_date: "{nd}"', r.after)
            self.assertNotIn('할인 일수', r.after)
            self.assertIn('출발 실적은 그대로', r.after)
            why = [n.why for n in r.notes]
            self.assertIn('재무제표 날짜 뒤의 사건', why)
            self.assertEqual('배당락' in why, ex)


class Command(Base):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir2 = Path(self.tmp.name)
        self.file = self.dir2 / '가상기업.yaml'
        self.file.write_text(report(), encoding='utf-8')

    def tearDown(self):
        self.tmp.cleanup()

    def run_main(self, *a):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            try:
                code = rp.main(['--db', str(self.db), '--reports', str(self.dir2), '--out', str(self.dir2 / 'tmp'), '--today', '2026-12-29', *a])
            except SystemExit as e:
                code = e.code
        return code, out.getvalue()

    def test_needs_snapshot(self):
        code, out = self.run_main('--write')
        self.assertEqual(code, 2)
        self.assertIn('snapshot --date 20261228', out)

    def test_bad_arguments(self):
        for a in (('--build',), ('--date', '2026-12-22'), ('--date', '2027-01-05'), ('--date', '내일'), ('없는파일.yaml',)):
            self.assertEqual(self.run_main(*a)[0], 2, a)

    def test_blocked_report_untouched(self):
        # 조각이라 발행 검사를 통과하지 못한다. --write여도 파일은 그대로여야 한다
        code, out = self.run_main('--date', NEW, '--write')
        self.assertEqual(code, 1)
        self.assertIn('BLOCK', out)
        self.assertEqual(self.file.read_text(encoding='utf-8'), report())

    def test_dirty(self):
        import subprocess
        subprocess.run(['git', 'init', '-q'], cwd=self.dir2, check=True)
        code, out = self.run_main('--date', NEW, '--write')
        self.assertIn('커밋되지 않은 변경', out)
        _, out = self.run_main('--date', NEW, str(self.file))   # 이름을 대면 막지 않는다
        self.assertNotIn('커밋되지 않은 변경', out)


if __name__ == '__main__':
    unittest.main()
