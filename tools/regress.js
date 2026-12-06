#!/usr/bin/env node
// 회귀 검사. 템플릿 자체 점검과 tests/fixtures/ 전체를 돌려 tests/baseline.json과 비교한다.
// 끝에 빌드가 HTML에 넣는 YAML의 표기(숫자만 든 여러 줄 배열을 한 줄로)를 점검한다.
//   node tools/regress.js [--strict]
// --strict: 기준값에 적힌 fixture 파일이 없을 때도 실패로 본다.
// 끝 코드: 0 어긋남 없음, 1 어긋남 있음
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const yaml = require('js-yaml');
const { ROOT, loadEngine, loadSpec, inlineNumberLists, evaluate, round100, isBrief, validateBrief, segmentsCheck, incrementalMargin } = require('./lib');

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

// 4. 빌드가 HTML에 넣는 YAML의 표기 (lib.js의 inlineNumberLists, build.js).
// 줄마다 하이픈과 숫자만 이어지는 배열은 여는 경로의 개인정보 가림이 전화번호로 읽어 지운 일이 있어, 빌드가 한 줄 배열로 바꿔 넣는다.
// fixture를 모두 여러 줄 표기로 바꿔 쓴 글(js-yaml의 dump)에서 숫자만 든 여러 줄 배열이 남지 않고 값이 같은지 보고,
// 그 가운데 하나를 실제로 빌드해 HTML 안의 YAML과 계산값을 원본과 대조한다.
{
  const same = (a, b) => { try { assert.deepStrictEqual(a, b); return true; } catch (e) { return false; } };
  const files = fs.readdirSync(FIX).filter(x => /\.ya?ml$/.test(x)).sort();
  const bad = [];
  let lists = 0, buildFrom = null;
  for (const f of files) {
    const loaded = loadSpec(path.join(FIX, f));
    if (loaded.error) continue;
    const asIs = inlineNumberLists(loaded.text);
    if (asIs.error || !same(yaml.load(asIs.text), loaded.spec)) bad.push(f + ' (원문): ' + (asIs.error || '값이 달라졌습니다'));
    const block = yaml.dump(loaded.spec, { flowLevel: -1, lineWidth: -1 });
    const r = inlineNumberLists(block);
    lists += r.changed;
    if (r.error) bad.push(f + ': ' + r.error);
    else if (!r.changed) bad.push(f + ': 여러 줄 표기로 바꿔 쓴 글에서 바꾼 배열이 없습니다');
    else if (!same(yaml.load(r.text), loaded.spec)) bad.push(f + ': 값이 달라졌습니다');
    else if (inlineNumberLists(r.text).changed) bad.push(f + ': 숫자만 든 여러 줄 배열이 남았습니다');
    if (!buildFrom && !isBrief(loaded.spec) && Array.isArray(loaded.spec.analysis.prob_alt) && loaded.spec.analysis.prob_alt.length) buildFrom = { f, spec: loaded.spec, block };
  }
  if (!buildFrom) bad.push('prob_alt가 있는 fixture가 없어 빌드 점검을 하지 못했습니다');
  else {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kvalue-regress-'));
    try {
      const src = path.join(dir, 'multiline.yaml'), out = path.join(dir, 'multiline.html');
      fs.writeFileSync(src, buildFrom.block);
      const b = spawnSync(process.execPath, [path.join(__dirname, 'build.js'), src, '-o', out, '--no-index'], { encoding: 'utf8' });
      if (b.status !== 0) bad.push(buildFrom.f + ' 빌드 실패: ' + ((b.stderr || '') + (b.stdout || '')).trim().split('\n')[0]);
      else {
        const m = fs.readFileSync(out, 'utf8').match(/<textarea id="ya"[^>]*>\n([\s\S]*?)<\/textarea>/);
        const text = m ? m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : null;
        const spec = text === null ? null : yaml.load(text);
        const pa = buildFrom.spec.analysis.prob_alt;
        if (text === null) bad.push(buildFrom.f + ': 빌드한 HTML에서 YAML 입력칸을 찾지 못했습니다');
        else if (inlineNumberLists(text).changed) bad.push(buildFrom.f + ': 빌드한 HTML의 YAML에 숫자만 든 여러 줄 배열이 남았습니다');
        else if (!pa.every(v => text.includes('[' + v.join(', ') + ']'))) bad.push(buildFrom.f + ': 빌드한 HTML의 prob_alt가 한 줄 배열이 아닙니다');
        else if (!same(spec, buildFrom.spec)) bad.push(buildFrom.f + ': 빌드한 HTML의 YAML 값이 원본과 다릅니다');
        else {
          const a = evaluate(VE, buildFrom.spec), g = evaluate(VE, spec);
          const pick = x => ({ errors: x.errors, base: x.base, scenarios: x.scenarios, weighted: x.weighted });
          if (!same(pick(g), pick(a))) bad.push(buildFrom.f + ': 빌드한 HTML의 YAML로 구한 주당가치가 원본과 다릅니다');
        }
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  if (bad.length) { fail++; say('어긋남', '빌드 표기: ' + bad.join(' / ')); }
  else { pass++; say('일치', '빌드 표기: fixture ' + files.length + '개를 여러 줄 표기로 바꿔 쓴 글에서 숫자 배열 ' + lists + '개를 한 줄로 바꿨고 값이 같음. ' + buildFrom.f + '를 여러 줄 표기로 빌드한 HTML의 prob_alt와 주당가치가 원본과 같음'); }
}

console.log('');
console.log('템플릿 ' + VE.VER + ' · 일치 ' + pass + ' · 어긋남 ' + fail + ' · 미확인 ' + unconfirmed + ' · 건너뜀 ' + skip);
process.exit(fail ? 1 : 0);
