"""보고서 목록(tools/make_index.py)의 주가 기준일 표시 시험. 실행: .venv/bin/python -I tests/index_test.py"""
import importlib.util
import pathlib
import sys
import unittest
from datetime import date

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("make_index", ROOT / "tools" / "make_index.py")
mi = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mi)

UP = {"value": "95,300원", "up": "+122.3%", "above": True}


def page(meta):
    return f'<textarea id="ya">\nmeta:\n  company: 가상\n{meta}</textarea>'


class CloseDate(unittest.TestCase):
    def test_label(self):
        self.assertIn('<span class="val-change up">12월 30일 종가 대비 +122.3%</span>',
                      mi.value_html(UP, date(2026, 12, 30), 2026))
        self.assertIn(">2026년 12월 30일 종가 대비 +122.3%<", mi.value_html(UP, date(2026, 12, 30), 2027))
        self.assertIn(">1월 4일 종가 대비 +122.3%<", mi.value_html(UP, date(2027, 1, 4), 2027))

    def test_without_ratio_or_date(self):
        self.assertIn(">가치 0 이하<", mi.value_html({"value": "0원", "up": None}, date(2026, 12, 30), 2026))
        self.assertIn(">기준일 종가 대비 +122.3%<", mi.value_html(UP, None, 2026))
        self.assertEqual(mi.value_html(None, date(2026, 12, 30), 2026), '<span class="val"></span>')

    def test_price_date_not_written(self):
        got = mi.parse_report(page('  written: "2026-12-01"\n  price_date: "2026-12-30"\n'))
        self.assertEqual((got[0], got[5]), (date(2026, 12, 1), date(2026, 12, 30)))
        self.assertIsNone(mi.parse_report(page('  written: "2026-12-01"\n'))[5])


if __name__ == "__main__":
    unittest.main()
