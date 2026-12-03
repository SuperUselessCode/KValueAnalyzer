#!/usr/bin/env node
// 회귀 검사. 템플릿 자체 점검과 tests/fixtures/ 전체를 돌려 tests/baseline.json과 비교한다.
//   node tools/regress.js [--strict]
// --strict: 기준값에 적힌 fixture 파일이 없을 때도 실패로 본다.
// 끝 코드: 0 어긋남 없음, 1 어긋남 있음
const fs = require('fs');
const path = require('path');
const { ROOT, loadEngine, loadSpec, evaluate, round100, isBrief, validateBrief, segmentsCheck, incrementalMargin } = require('./lib');

const strict = process.argv.includes('--strict');
const FIX = path.join(ROOT, 'tests', 'fixtures');
const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'baseline.json'), 'utf8'));
const { VE } = loadEngine();
const won = v => VE.F(v) + '원';
let fail = 0, pass = 0, skip = 0, unconfirmed = 0;
const say = (tag, msg) => console.log('[' + tag + '] ' + msg);

// 1. 자체 점검: 삼성전자 원본 계산 코드(REF)와 템플릿 엔진을 같은 입력으로 돌려 대조한다.
const sc = VE.selfCheck();
if (sc.n === sc.tot) { pass++; say('일치', '자체 점검: 삼성전자 원본 계산 코드와 ' + sc.tot + '개 항목 중 ' + sc.n + '개 일치. 보통주 가치 ' + won(round100(sc.tpl.vc))); }
else { fail++; say('어긋남', '자체 점검: ' + sc.tot + '개 항목 중 ' + sc.n + '개만 일치. 어긋난 항목: ' + sc.bad.join(', ')); }

// 2. 기준값에 적힌 사례
const seen = {};
for (const c of baseline.cases) {
  seen[c.fixture] = 1;
  const file = path.join(FIX, c.fixture);
  if (!fs.existsSync(file)) {
    if (strict) fail++; else skip++;
    say(strict ? '어긋남' : '건너뜀', c.name + ': tests/fixtures/' + c.fixture + ' 파일이 없습니다.');
    continue;
  }
  const loaded = loadSpec(file);
  const res = loaded.error ? { errors: [loaded.error] } : evaluate(VE, loaded.spec);
  if (res.errors.length) { fail++; say('어긋남', c.name + ': YAML 검사 오류 ' + res.errors.length + '건. ' + res.errors[0]); continue; }
  const got = { base: res.base, bear: res.scenarios[0].value };
  const parts = [];
  let bad = false, checked = 0;
  for (const k of ['base', 'bear']) {
    const label = k === 'base' ? '기본' : res.scenarios[0].name;
    if (typeof c[k] === 'number') {
      checked++;
      const g = round100(got[k]);
      if (g === c[k]) parts.push(label + ' ' + won(g));
      else { bad = true; parts.push(label + ' ' + won(g) + ' (기준값 ' + won(c[k]) + ')'); }
    } else if (k === 'base' && typeof c.base_unrounded === 'number') {
      checked++;
      const d = Math.abs(got.base - c.base_unrounded) / c.base_unrounded * 100, tol = c.tolerance_pct || 0;
      if (d <= tol) parts.push('기본 ' + VE.F(got.base, 0) + '원 (기준값 ' + won(c.base_unrounded) + ', 차이 ' + VE.F(d, 2) + '%)');
      else { bad = true; parts.push('기본 ' + VE.F(got.base, 0) + '원 (기준값 ' + won(c.base_unrounded) + ' ±' + tol + '%, 차이 ' + VE.F(d, 2) + '%)'); }
    } else parts.push(label + ' ' + won(round100(got[k])) + ' (기준값 없음)');
  }
  // 선택 기준값: 시뮬레이션(시드 고정)과 대표 역산값. 혼합 시뮬레이션과 price_state의 동작을 붙잡아 둔다.
  if (c.mc && loaded.spec.analysis.monte_carlo) {
    checked++;
    const m = VE.mcRun(loaded.spec, res.p, loaded.spec.analysis.monte_carlo.seed);
    const g = { p10: round100(m.p10), p50: round100(m.p50), above_pct: Math.round((1 - m.pct) * 1000) / 10, required_pct: Math.round((1 - m.low / m.p50) * 1000) / 10 };
    const diff = Object.keys(c.mc).filter(k => g[k] !== c.mc[k]);
    if (diff.length) { bad = true; parts.push('시뮬레이션 ' + diff.map(k => k + ' ' + g[k] + ' (기준값 ' + c.mc[k] + ')').join(', ')); }
    else parts.push('시뮬레이션 중앙값 ' + won(g.p50) + ', 요구 안전마진 ' + g.required_pct + '%');
  }
  if (typeof c.implied === 'string') {
    checked++;
    if (res.implied.t === c.implied) parts.push('역산 ' + res.implied.t);
    else { bad = true; parts.push('역산 ' + res.implied.t + ' (기준값 ' + c.implied + ')'); }
  }
  // 선택 기준값: 부문표(analysis.segments). 연결 입력값과의 대조가 통과하고 사업별 영업가치의 합이 기준값과 같은지 본다.
  if (typeof c.segments_sum === 'number') {
    checked++;
    const sg = segmentsCheck(VE, loaded.spec, res.p), g = sg && sg.sum !== undefined ? Math.round(sg.sum) : null;
    if (!sg || sg.issues.length || g !== c.segments_sum) { bad = true; parts.push('부문표 ' + (!sg ? '없음' : sg.issues.length ? '지적 ' + sg.issues.length + '건: ' + sg.issues[0] : '합 ' + g + ' (기준값 ' + c.segments_sum + ')')); }
    else parts.push('부문표 대조 통과, 사업별 영업가치의 합 ' + VE.F(g, 0) + ', 연결과의 차이 ' + VE.F(sg.diff * 100, 1) + '%');
  }
  // 선택 기준값: 증분 이익률(analysis.history). 가정 구간(기준 연도→5년차)과 과거 구간의 값을 소수 첫째 자리로 본다.
  if (c.incremental) {
    checked++;
    const im = incrementalMargin(loaded.spec, res.p, res.r), r1 = v => v === null ? null : Math.round(v * 10) / 10;
    const g = { y1_5: im.projected.linked ? r1(im.projected.y1_5.inc) : null, history: im.history ? r1(im.history.total.inc) : null };
    const diff = Object.keys(c.incremental).filter(k => g[k] !== c.incremental[k]);
    if (im.issues.length || diff.length) { bad = true; parts.push('증분 이익률 ' + (im.issues.length ? '지적: ' + im.issues[0] : diff.map(k => k + ' ' + g[k] + ' (기준값 ' + c.incremental[k] + ')').join(', '))); }
    else parts.push('증분 이익률 가정 ' + g.y1_5 + '%, 과거 ' + g.history + '%');
  }
  if (bad) { fail++; say('어긋남', c.name + ': ' + parts.join(', ')); }
  else if (!checked) { unconfirmed++; say('미확인', c.name + ': ' + parts.join(', ') + '. YAML 검사는 통과'); }
  else { pass++; say('일치', c.name + ': ' + parts.join(', ')); }
}

// 3. 기준값에 없는 fixture: YAML 검사와 계산이 되는지만 본다.
for (const f of fs.readdirSync(FIX).filter(x => /\.ya?ml$/.test(x) && !seen[x]).sort()) {
  const loaded = loadSpec(path.join(FIX, f));
  if (!loaded.error && isBrief(loaded.spec)) {
    const b = validateBrief(loaded.spec);
    if (b.errors.length) { fail++; say('어긋남', f + ': 간이 보고서 검사 오류 ' + b.errors.length + '건. ' + b.errors[0]); }
    else { pass++; say('일치', f + ': 간이 보고서 검사 통과 (계산 없음)'); }
    continue;
  }
  const res = loaded.error ? { errors: [loaded.error] } : evaluate(VE, loaded.spec);
  if (res.errors.length) { fail++; say('어긋남', f + ': YAML 검사 오류 ' + res.errors.length + '건. ' + res.errors[0]); }
  else { unconfirmed++; say('미확인', f + ': 기준값에 등록되지 않았습니다. 기본 ' + won(round100(res.base)) + '. YAML 검사는 통과'); }
}

console.log('');
console.log('템플릿 ' + VE.VER + ' · 일치 ' + pass + ' · 어긋남 ' + fail + ' · 미확인 ' + unconfirmed + ' · 건너뜀 ' + skip);
process.exit(fail ? 1 : 0);
