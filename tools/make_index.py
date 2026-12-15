#!/usr/bin/env python3
"""dist/ 폴더의 HTML 보고서 목록을 index.html로 만든다.

사용법: npm run index [-- 폴더] [--pin 패턴 ...]
        (.venv/bin/python -I tools/make_index.py [폴더] [--pin 패턴 ...]. 폴더의 기본값은 dist)
`npm run build`가 dist/에 보고서를 만들 때마다 이 스크립트를 실행한다 (tools/build.js).

- 날짜: 보고서 YAML의 meta.written(작성일)을 쓴다. 없으면 파일 수정 날짜를 쓴다.
- 상단 고정: 폴더 안의 pinned.txt에 파일 이름을 한 줄에 하나씩 적는다 (* 와일드카드 가능).
- 주당가치: 보고서에 들어 있는 계산 엔진을 Node.js로 그대로 실행해 구한다.
  PyYAML(저장소의 .venv에 들어 있다)이나 node가 없으면 이 칸만 비운다.
- 해자: 보고서 YAML의 analysis.moat.judgment가 narrow나 wide이면 제목 옆에 표시한다.
  해자 없음, 판단 유보, 판단을 적지 않은 보고서에는 표시하지 않는다. PyYAML이 없으면 표시하지 않는다.
- 정렬: 현재가 대비 높은 순이 기본이고, 화면의 버튼으로 최신순과 바꿔 볼 수 있다.
"""
import argparse
import fnmatch
import html
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import urllib.parse
from datetime import date, datetime
from itertools import groupby

try:
    import yaml
except ImportError:
    yaml = None

PAGE_TITLE = "보고서"
PIN_FILE = "pinned.txt"
NEW_HOURS = 48
DEFAULT_SORT = "up"  # "up": 현재가 대비 높은 순, "date": 최신순
VALUE_LABEL = "기본 시나리오 주당가치"
WEEKDAYS = "월화수목금토일"
MOAT_LABEL = {"narrow": "좁은해자", "wide": "넓은해자"}  # analysis.moat.judgment → 제목 옆 표시

TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)
YAML_RE = re.compile(r'<textarea\b[^>]*\bid="ya"[^>]*>(.*?)</textarea>', re.S)
ENGINE_RE = re.compile(r'<script\b[^>]*\bid="engine"[^>]*>(.*?)</script>', re.S)
PUBLICATION_RE = re.compile(r'<meta name="kvalue-publication" content="([^"]*)">')
VALIDATION_LABEL = {
    "PASS": "필수 검사 통과",
    "CONDITIONAL": "조건부 가치",
    "BRIEF": "기업분석 검사 통과",
    "LEGACY": "구버전·신규 검증 미적용",
    "UNVERIFIED": "발행 검사 미확인",
}
WRITTEN_RE = re.compile(r'^[ \t]+written:[ \t]*["\']?(\d{4}-\d{1,2}-\d{1,2})', re.M)
DATE_RE = re.compile(r"\s*(\d{4})-(\d{1,2})-(\d{1,2})")

# 보고서의 엔진 블록(VE)을 격리된 컨텍스트에서 실행해 기본 가정의 주당가치를 구한다.
NODE_RUNNER = r"""
const fs = require('fs'), vm = require('vm');
const jobs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const CALL = [
  ';(function () {',
  'if (typeof VE === "undefined" || !VE.engine || !VE.flat) return null;',
  'var s = JSON.parse(__SPEC__);',
  'var brief = VE.isBrief && VE.isBrief(s);',
  'var c = VE.validate ? VE.validate(s) : null;',
  'var state = "LEGACY";',
  'if (c && c.e && c.e.length) return JSON.stringify({state: "UNVERIFIED"});',
  'if (VE.modern && VE.modern(s)) {',
  '  if (!c || !["PASS","CONDITIONAL"].includes(c.status) || __PUBLICATION__ !== VE.VER + ":" + c.status)',
  '    return JSON.stringify({state: "UNVERIFIED"});',
  '  state = brief ? "BRIEF" : c.status;',
  '}',
  'if (brief) return JSON.stringify({state});',
  'var p = VE.flat(s), r = VE.engine(s, p);',
  'if (!r || !isFinite(r.vc) || !(p.px > 0)) return null;',
  'return JSON.stringify({state, value: VE.W(r.vc), up: r.vc > 0 ? VE.PC(r.vc / p.px - 1) : null,',
  '  above: r.vc >= p.px, ratio: r.vc / p.px - 1});',
  '})()'
].join('\n');
const out = jobs.map(function (job) {
  try {
    const res = vm.runInNewContext(job.engine + '\n' + CALL,
      {__SPEC__: job.spec, __PUBLICATION__: job.publication}, {timeout: 10000});
    return res ? JSON.parse(res) : null;
  } catch (e) {
    return null;
  }
});
process.stdout.write(JSON.stringify(out));
"""


def nfc(s):
    """macOS의 풀어쓴 한글 파일 이름을 조합형으로 맞춘다."""
    return unicodedata.normalize("NFC", s)


def notice(msg):
    print("알림: " + msg, file=sys.stderr)


def read_title(text, fallback):
    m = TITLE_RE.search(text[:65536])
    title = html.unescape(" ".join(m.group(1).split())) if m else ""
    return title or fallback


def human_size(n):
    if n < 1024:
        return f"{n} B"
    if n < 1024 ** 2:
        return f"{n / 1024:.0f} KB"
    return f"{n / 1024 ** 2:.1f} MB"


def to_date(v):
    """YAML 값(문자열이나 날짜)을 date로 바꾼다. 읽을 수 없으면 None."""
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    if isinstance(v, str):
        m = DATE_RE.match(v)
        if m:
            try:
                return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
            except ValueError:
                return None
    return None


def load_pins(root):
    f = root / PIN_FILE
    if not f.is_file():
        return []
    lines = (nfc(ln.strip()) for ln in f.read_text(encoding="utf-8-sig").splitlines())
    return [ln for ln in lines if ln and not ln.startswith("#")]


def pin_rank(rel, pins):
    name = rel.rsplit("/", 1)[-1]
    for i, pat in enumerate(pins):
        if pat in (rel, name) or fnmatch.fnmatchcase(rel, pat) or fnmatch.fnmatchcase(name, pat):
            return i
    return None


def parse_report(text):
    """보고서에서 작성일(meta.written), 주당가치 계산 작업, 해자 판단을 꺼낸다.

    (작성일 또는 None, 작업 또는 None, "narrow"·"wide" 또는 None)을 돌려준다.
    """
    y = YAML_RE.search(text)
    if not y:
        return None, None, None
    source = html.unescape(y.group(1))

    spec = None
    if yaml is not None:
        loader = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
        try:
            spec = yaml.load(source, Loader=loader)
        except yaml.YAMLError:
            spec = None
        if not isinstance(spec, dict):
            spec = None

    written = None
    if spec is not None and isinstance(spec.get("meta"), dict):
        written = to_date(spec["meta"].get("written"))
    if written is None:
        # PyYAML이 없거나 YAML을 읽지 못해도 작성일만은 원문에서 찾는다.
        m = WRITTEN_RE.search(source)
        written = to_date(m.group(1)) if m else None

    moat = None
    if spec is not None:
        analysis = spec.get("analysis")
        judged = analysis.get("moat") if isinstance(analysis, dict) else None
        judgment = judged.get("judgment") if isinstance(judged, dict) else None
        if isinstance(judgment, str) and judgment in MOAT_LABEL:
            moat = judgment

    job = None
    e = ENGINE_RE.search(text)
    if spec is not None and e:
        try:
            marker = PUBLICATION_RE.search(text)
            job = {"engine": e.group(1), "spec": json.dumps(spec, default=str, allow_nan=False),
                   "publication": marker.group(1) if marker else None}
        except (ValueError, TypeError):
            job = None
    return written, job, moat


def run_engines(jobs):
    """작업마다 {'value', 'up', 'above', 'ratio'} 또는 None을 돌려준다."""
    empty = [None] * len(jobs)
    if not jobs:
        return empty
    node = shutil.which("node") or shutil.which("nodejs")
    if node is None:
        notice("node를 찾지 못해 주당가치를 표시하지 않습니다.")
        return empty
    with tempfile.TemporaryDirectory() as tmp:
        runner = pathlib.Path(tmp, "runner.cjs")
        data = pathlib.Path(tmp, "jobs.json")
        runner.write_text(NODE_RUNNER, encoding="utf-8")
        data.write_text(json.dumps(jobs), encoding="utf-8")
        try:
            proc = subprocess.run([node, str(runner), str(data)], capture_output=True,
                                  text=True, encoding="utf-8", timeout=300)
            results = json.loads(proc.stdout)
        except (OSError, subprocess.SubprocessError, ValueError) as err:
            notice(f"주당가치 계산에 실패했습니다: {err}")
            return empty
    return results if isinstance(results, list) and len(results) == len(jobs) else empty


def value_html(v):
    if not v:
        return '<span class="val"></span>'
    change = f'분석일 종가 대비 {v["up"]}' if v.get("up") else "가치 0 이하"
    cls = "up" if v.get("above") else "down"
    return ('<span class="val"><span class="val-top">'
            f'<span class="val-label">{VALUE_LABEL}</span>'
            f'<span class="val-num">{html.escape(str(v["value"]))}</span></span>'
            f'<span class="val-change {cls}">{html.escape(change)}</span></span>')


ROW = """<li class="row" data-day="{day_key}" data-search="{search}">
<a href="{href}">
<span class="date"><span class="day">{day}</span><span class="weekday">{sub}</span></span>
<span class="body"><span class="title">{title}{moat}<span class="badge">신규</span></span><span class="file">{rel}{validation}</span></span>
{value}
<span class="size">{size}</span>
</a>
</li>"""

SECTION = """<section class="month{extra}">
<h2>{heading} <small>{count}개</small></h2>
<ul>
{rows}
</ul>
</section>"""

VIEW = """<div class="view" data-view="{name}"{hidden}>
{sections}
</div>"""

SORT_CONTROL = """<div class="sort" role="group" aria-label="정렬">
      <button type="button" data-sort="up" aria-pressed="{up}">현재가 대비순</button>
      <button type="button" data-sort="date" aria-pressed="{date}">최신순</button>
    </div>"""


def moat_html(moat):
    label = MOAT_LABEL.get(moat)
    return f'<span class="badge moat {moat}">{label}</span>' if label else ""


def row_html(r, flat=False):
    when = r["when"]
    moat_label = MOAT_LABEL.get(r["moat"], "")
    # 여러 달이 섞이는 목록(고정, 현재가 대비순)은 요일 대신 연·월을 적는다.
    sub = f"{when.year}.{when.month:02d}" if flat else WEEKDAYS[when.weekday()] + "요일"
    return ROW.format(
        day_key=when.strftime("%Y-%m-%d"),
        search=html.escape(f'{r["title"]} {r["rel"]} {moat_label}'.strip().lower(), quote=True),
        href=urllib.parse.quote(r["rel"]),
        day=when.day,
        sub=sub,
        title=html.escape(r["title"]),
        moat=moat_html(r["moat"]),
        rel=html.escape(r["rel"]),
        validation=html.escape(" · " + r["validation"]) if r["validation"] else "",
        value=value_html(r["value"]),
        size=r["size"],
    )


def flat_section(heading, items, extra=" flat"):
    return SECTION.format(extra=extra, heading=heading, count=len(items),
                          rows="\n".join(row_html(r, flat=True) for r in items))


def month_sections(items):
    """최신순으로 정렬된 보고서를 월별 묶음으로 만든다."""
    sections = []
    for (year, month), group in groupby(items, key=lambda r: (r["when"].year, r["when"].month)):
        group = list(group)
        sections.append(SECTION.format(
            extra="", heading=f"{year}년 {month}월", count=len(group),
            rows="\n".join(row_html(r) for r in group)))
    return sections


PAGE = """<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>__TITLE__</title>
<base id="base">
<script>
  document.getElementById('base').href = location.pathname.replace(/\\/$/, '') + '/';
</script>
<style>
:root {
  color-scheme: light dark;
  --bg: #EEF1F4;
  --surface: #FFFFFF;
  --ink: #16202B;
  --muted: #5F6C7B;
  --line: #D5DBE2;
  --accent: #1F6F5C;
  --accent-soft: #DCEDE8;
  --new: #8A5200;
  --new-soft: #FBEBCF;
  --up: #1F6F5C;
  --down: #A8322B;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #121820;
    --surface: #1A222D;
    --ink: #E6EBF1;
    --muted: #93A0AF;
    --line: #2B3644;
    --accent: #6FD0B5;
    --accent-soft: #1D3A35;
    --new: #F0B454;
    --new-soft: #3A2D14;
    --up: #6FD0B5;
    --down: #F0918A;
  }
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 16px/1.55 system-ui, -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif;
  -webkit-text-size-adjust: 100%;
}
.wrap {
  max-width: 56rem;
  margin: 0 auto;
  padding: clamp(2rem, 6vw, 4.5rem) clamp(1rem, 4vw, 2rem) 5rem;
}
h1 {
  margin: 0 0 .75rem;
  font-size: clamp(2.5rem, 8vw, 4rem);
  font-weight: 800;
  line-height: 1.05;
  letter-spacing: -.035em;
}
.summary { margin: 0; color: var(--muted); }

.search { position: relative; margin: 2.25rem 0 .75rem; }
.search svg {
  position: absolute; left: 1.1rem; top: 50%;
  width: 1.25rem; height: 1.25rem;
  transform: translateY(-50%);
  color: var(--muted);
  pointer-events: none;
}
.search input {
  width: 100%;
  padding: .85rem 1.25rem .85rem 3rem;
  font: inherit; font-size: 1.0625rem; color: inherit;
  background: var(--surface);
  border: 1.5px solid var(--line);
  border-radius: 999px;
  -webkit-appearance: none; appearance: none;
}
.search input::placeholder { color: var(--muted); }
.search input:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.toolbar {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
  gap: .5rem 1rem;
  min-height: 2.5rem;
}
.status { margin: 0; padding-left: 1.25rem; font-size: .875rem; color: var(--muted); }
.sort {
  display: inline-flex; margin-left: auto; padding: 3px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 999px;
}
.sort button {
  padding: .35rem .9rem;
  font: inherit; font-size: .875rem; color: var(--muted);
  background: none; border: 0; border-radius: 999px;
  cursor: pointer;
}
.sort button[aria-pressed="true"] { background: var(--accent); color: var(--surface); font-weight: 600; }
.sort button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

.month { margin-top: 1.5rem; }
.month h2 {
  position: sticky; top: 0; z-index: 1;
  display: flex; justify-content: space-between; align-items: baseline;
  margin: 0; padding: .75rem .25rem .6rem;
  background: var(--bg);
  font-size: 1rem; font-weight: 700;
}
.month h2 small { font-size: .875rem; font-weight: 400; color: var(--muted); }
.month ul {
  list-style: none; margin: 0; padding: 0;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
}
.pinned ul { border-color: var(--accent); }
.row:not([hidden]) ~ .row:not([hidden]) { border-top: 1px solid var(--line); }
.row a {
  display: grid;
  grid-template-columns: 4rem minmax(0, 1fr) auto;
  gap: 0 1rem;
  align-items: center;
  padding: .9rem 1.25rem .9rem 1rem;
  color: inherit; text-decoration: none;
}
.has-val .row a { grid-template-columns: 4rem minmax(0, 1fr) 13.5rem 3.75rem; }
.row a:hover { background: var(--accent-soft); }
.row a:focus-visible {
  outline: 2px solid var(--accent); outline-offset: -2px;
  background: var(--accent-soft);
}
.date {
  display: flex; flex-direction: column; align-items: center;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}
.day { font-size: 1.75rem; font-weight: 800; letter-spacing: -.03em; color: var(--accent); }
.weekday { margin-top: .15rem; font-size: .75rem; color: var(--muted); }
.same-day .date { opacity: 0; }
.body { display: flex; flex-direction: column; min-width: 0; }
.title { font-size: 1.0625rem; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
.file {
  font-size: .8125rem; color: var(--muted);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.val { display: none; }
.has-val .val {
  display: flex; flex-direction: column; align-items: flex-end;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
}
.val-top {
  display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: baseline;
  gap: 0 .4rem;
}
.val-label { font-size: .6875rem; color: var(--muted); }
.val-num { font-size: 1rem; font-weight: 700; }
.val-change { font-size: .8125rem; font-weight: 600; }
.val-change.up { color: var(--up); }
.val-change.down { color: var(--down); }
.size {
  font-size: .8125rem; color: var(--muted); text-align: right;
  font-variant-numeric: tabular-nums; white-space: nowrap;
}
.badge {
  display: none;
  margin-left: .5rem; padding: .1rem .45rem;
  border-radius: 999px;
  background: var(--new-soft); color: var(--new);
  font-size: .6875rem; font-weight: 700;
  vertical-align: .15em;
}
.is-new .badge { display: inline-block; }
.badge.moat {
  display: inline-block;
  border: 1px solid var(--accent);
  background: none; color: var(--accent);
}
.badge.moat.wide { background: var(--accent); color: var(--surface); }
.empty {
  margin: 2.5rem 0 0; padding: 2rem 1.25rem;
  border: 1.5px dashed var(--line); border-radius: 14px;
  color: var(--muted);
}
.empty strong { color: var(--ink); }
.sr-only {
  position: absolute; width: 1px; height: 1px; overflow: hidden;
  clip: rect(0 0 0 0); white-space: nowrap;
}
@media (max-width: 720px) {
  .row a, .has-val .row a { grid-template-columns: 3.25rem minmax(0, 1fr); padding-left: .75rem; }
  .date { grid-row: 1 / span 2; }
  .day { font-size: 1.5rem; }
  .size { display: none; }
  .has-val .val { grid-column: 2; align-items: flex-start; margin-top: .4rem; }
  .has-val .val:empty { display: none; }
  .val-top { justify-content: flex-start; }
}
</style>
</head>
<body>
<main class="wrap__HASVAL__">
  <h1>__TITLE__</h1>
  <p class="summary">__SUMMARY__</p>

  <div class="search">
    <label class="sr-only" for="q">보고서 검색</label>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
    <input id="q" type="search" placeholder="제목이나 파일 이름으로 찾기" autocomplete="off">
  </div>
  <div class="toolbar">
    <p class="status" id="status" aria-live="polite"></p>
    __SORT__
  </div>

__SECTIONS__

  <p class="empty" id="empty" hidden><strong>'<span id="empty-q"></span>'</strong>에 맞는 보고서가 없어요. 다른 검색어로 찾아보세요.</p>
</main>
<script>
(function () {
  var input = document.getElementById('q');
  var status = document.getElementById('status');
  var empty = document.getElementById('empty');
  var emptyQ = document.getElementById('empty-q');
  var slice = Array.prototype.slice;
  var sections = slice.call(document.querySelectorAll('.month'));
  var views = slice.call(document.querySelectorAll('.view'));
  var buttons = slice.call(document.querySelectorAll('.sort button'));
  var NEW_MS = __NEW_HOURS__ * 60 * 60 * 1000;

  // 작성일 0시부터 NEW_HOURS 시간 안이면 신규로 표시한다.
  slice.call(document.querySelectorAll('.row')).forEach(function (row) {
    var d = row.dataset.day.split('-');
    var start = new Date(Number(d[0]), Number(d[1]) - 1, Number(d[2])).getTime();
    if (Date.now() - start < NEW_MS) row.classList.add('is-new');
  });

  // 지금 보이는 정렬 화면과 고정 묶음에만 검색을 적용한다.
  function apply() {
    var q = input.value.trim().toLowerCase();
    var shown = 0;
    var total = 0;
    sections.forEach(function (section) {
      var view = section.closest('.view');
      if (view && view.hidden) return;
      var flat = section.classList.contains('flat');
      var lastDay = null;
      var any = false;
      slice.call(section.querySelectorAll('.row')).forEach(function (row) {
        var hit = !q || row.dataset.search.indexOf(q) !== -1;
        total += 1;
        row.hidden = !hit;
        if (!hit) return;
        any = true;
        shown += 1;
        row.classList.toggle('same-day', !flat && row.dataset.day === lastDay);
        lastDay = row.dataset.day;
      });
      section.hidden = !any;
    });
    emptyQ.textContent = input.value.trim();
    empty.hidden = !q || shown !== 0;
    status.textContent = q ? total + '개 중 ' + shown + '개' : '';
  }

  function setSort(name) {
    views.forEach(function (view) { view.hidden = view.dataset.view !== name; });
    buttons.forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.sort === name)); });
    apply();
  }

  buttons.forEach(function (b) {
    b.addEventListener('click', function () { setSort(b.dataset.sort); });
  });
  input.addEventListener('input', apply);
  document.addEventListener('keydown', function (e) {
    if (e.key === '/' && document.activeElement !== input) {
      e.preventDefault();
      input.focus();
    } else if (e.key === 'Escape' && document.activeElement === input) {
      input.value = '';
      apply();
    }
  });
  apply();
})();
</script>
</body>
</html>
"""


def main():
    ap = argparse.ArgumentParser(description="보고서 폴더의 index.html을 만든다.")
    ap.add_argument("folder", nargs="?", default="dist", help="보고서 폴더 (기본: dist)")
    ap.add_argument("--pin", action="append", default=[], metavar="패턴",
                    help=f"상단에 고정할 파일 이름. 여러 번 쓸 수 있고 {PIN_FILE} 뒤에 이어 붙는다")
    args = ap.parse_args()

    root = pathlib.Path(args.folder)
    if not root.is_dir():
        sys.exit(f"폴더가 없습니다: {root}")
    pins = load_pins(root) + [nfc(p) for p in args.pin]

    reports, jobs, owners = [], [], []
    yaml_needed = False
    for p in sorted(root.rglob("*.html")):
        rel = nfc(p.relative_to(root).as_posix())
        if rel == "index.html" or any(part.startswith(".") for part in rel.split("/")):
            continue
        try:
            st = p.stat()
            text = p.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        written, job, moat = parse_report(text)
        report = {
            "rel": rel,
            "title": read_title(text, nfc(p.stem)),
            # 작성일이 없는 보고서는 파일 수정 날짜를 쓴다.
            "when": written or datetime.fromtimestamp(st.st_mtime).date(),
            "written": written is not None,
            "mtime": st.st_mtime,
            "size": human_size(st.st_size),
            "pin": pin_rank(rel, pins),
            "moat": moat,
            "value": None,
            "ratio": None,
            "validation": None,
        }
        reports.append(report)
        if yaml is None and YAML_RE.search(text):
            yaml_needed = True
        if job:
            jobs.append(job)
            owners.append(report)

    if yaml_needed:
        notice("PyYAML이 없어 주당가치를 표시하지 않습니다 (pip install pyyaml).")
    for report, result in zip(owners, run_engines(jobs)):
        if not isinstance(result, dict):
            continue
        report["validation"] = VALIDATION_LABEL.get(result.get("state"))
        if result.get("value"):
            ratio = result.get("ratio")
            report["value"] = result
            report["ratio"] = float(ratio) if isinstance(ratio, (int, float)) else float("-inf")

    for i, pat in enumerate(pins):
        if not any(r["pin"] == i for r in reports):
            notice(f"고정 목록의 '{pat}'에 맞는 보고서가 없습니다.")

    def newest(r):
        """작성일이 같으면 나중에 수정한 파일이 먼저 오도록 한다."""
        return (-r["when"].toordinal(), -r["mtime"])

    pinned = sorted((r for r in reports if r["pin"] is not None),
                    key=lambda r: (r["pin"],) + newest(r))
    others = sorted((r for r in reports if r["pin"] is None), key=newest)

    # 현재가 대비순: 주당가치가 있는 보고서를 높은 순으로, 없는 보고서는 그 아래에 최신순으로.
    with_value = sorted((r for r in others if r["value"]),
                        key=lambda r: (-r["ratio"],) + newest(r))
    without_value = [r for r in others if not r["value"]]
    sortable = bool(with_value)
    default_sort = DEFAULT_SORT if sortable and DEFAULT_SORT in ("up", "date") else "date"

    parts = []
    if pinned:
        parts.append(flat_section("고정된 보고서", pinned, extra=" pinned flat"))
    if sortable:
        up_sections = [flat_section("현재가 대비 높은 순", with_value)]
        if without_value:
            up_sections.append(flat_section("주당가치가 없는 보고서", without_value))
        parts.append(VIEW.format(name="up", hidden="" if default_sort == "up" else " hidden",
                                 sections="\n".join(up_sections)))
    parts.append(VIEW.format(name="date", hidden="" if default_sort == "date" else " hidden",
                             sections="\n".join(month_sections(others))))

    sort_control = SORT_CONTROL.format(
        up="true" if default_sort == "up" else "false",
        date="true" if default_sort == "date" else "false") if sortable else ""

    now = datetime.now()
    if reports:
        summary = (f"{len(reports)}개의 보고서가 있어요. "
                   f"목록은 {now.year}년 {now.month}월 {now.day}일 {now:%H:%M}에 만들어졌어요.")
    else:
        summary = "아직 올라온 보고서가 없어요."
    valued = sum(1 for r in reports if r["value"])
    undated = sum(1 for r in reports if not r["written"])

    page = (PAGE
            .replace("__TITLE__", html.escape(PAGE_TITLE))
            .replace("__SUMMARY__", html.escape(summary))
            .replace("__HASVAL__", " has-val" if valued else "")
            .replace("__NEW_HOURS__", str(NEW_HOURS))
            .replace("__SORT__", sort_control)
            .replace("__SECTIONS__", "\n".join(parts)))
    (root / "index.html").write_text(page, encoding="utf-8")
    moated = sum(1 for r in reports if r["moat"])
    print(f"{root / 'index.html'}: 보고서 {len(reports)}개 "
          f"(고정 {len(pinned)}개, 주당가치 표시 {valued}개, 해자 표시 {moated}개)")
    if undated:
        notice(f"작성일(meta.written)이 없는 보고서 {undated}개는 파일 수정 날짜를 썼습니다.")


if __name__ == "__main__":
    main()
