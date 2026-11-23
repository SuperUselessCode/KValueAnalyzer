#!/usr/bin/env node
// YAML 하나를 검사하고 시나리오별 주당가치를 출력한다.
//   node tools/check.js reports/<회사>_<기준분기>.yaml [--json]
// 끝 코드: 0 통과, 1 검사 오류 또는 계산 불가, 2 사용법 오류
const path = require('path');
const { ROOT, loadEngine, loadSpec, evaluate, round100 } = require('./lib');

const args = process.argv.slice(2);
const json = args.includes('--json');
const file = args.find(a => !a.startsWith('--'));
if (!file) {
  console.error('사용법: node tools/check.js <report.yaml> [--json]');
  process.exit(2);
}

const { VE } = loadEngine();
const inRoot = path.relative(ROOT, path.resolve(file));
const rel = inRoot.startsWith('..') ? file : inRoot;
const loaded = loadSpec(file);
const res = loaded.error ? { errors: [loaded.error], warnings: [] } : evaluate(VE, loaded.spec);
const ok = !res.errors.length;

const r0 = ok ? res.r : null;
if (json) {
  const o = { file: rel, template_version: VE.VER, ok, errors: res.errors, warnings: res.warnings };
  if (ok) Object.assign(o, {
    base: res.base, base_rounded: round100(res.base),
    scenarios: res.scenarios.map(x => Object.assign({}, x, { value_rounded: round100(x.value) })),
    weighted: res.noProb ? null : res.weighted, weighted_rounded: res.noProb ? null : round100(res.weighted),
    weighted_floor: res.noProb ? null : res.weightedFloor, weighted_floor_rounded: res.noProb ? null : round100(res.weightedFloor),
    implied_alt: res.impliedAlt,
    project: r0.pj ? { value: r0.pj.val, capex: r0.pj.cap, simple_return: r0.pj.sret } : null,
    implied: res.implied.t, calc_warnings: res.calcWarnings
  });
  console.log(JSON.stringify(o, null, 2));
  process.exit(ok ? 0 : 1);
}

console.log('파일: ' + rel);
console.log('템플릿 ' + VE.VER + ' YAML 검사: ' + (ok ? '통과' : '오류 ' + res.errors.length + '건'));
res.warnings.forEach(x => console.log('  경고: ' + x));
res.errors.forEach(x => console.log('  오류: ' + x));
if (!ok) process.exit(1);

const s = loaded.spec, p = res.p, r = res.r, { F, W, PC } = VE;
const pad = (t, n) => t + ' '.repeat(Math.max(0, n - [...t].reduce((a, c) => a + (c.charCodeAt(0) > 0x2e7f ? 2 : 1), 0)));
const line = (name, v) => console.log('  ' + pad(name, 18) + W(v).padStart(12) + '   ' + (v > 0 ? '현재가 대비 ' + PC(v / p.px - 1) : '가치 0 이하'));
console.log('회사: ' + (s.meta.company || '(이름 없음)') + ' · 단위 ' + s.meta.unit + ' · 기준 연도 ' + s.meta.base_year + ' · 현재가 ' + F(p.px) + '원');
console.log('주당가치 (100원 단위 반올림)');
line('입력 기본값', res.base);
res.scenarios.forEach(x => line(x.name + (res.noProb ? '' : ' (' + x.prob + '%)'), x.value));
if (res.noProb) console.log('  확률을 부여하지 않아 확률가중 가치는 산출하지 않습니다.');
else {
  line('확률가중', res.weighted);
  if (res.scenarios.some(x => !(x.value > 0))) line('0 이하를 0으로', res.weightedFloor);
}
const R = s.analysis.reverse_dcf;
console.log('역DCF: 현재가가 정당화되는 ' + (R.name || R.var) + ' ' + res.implied.t + ' (기본 가정 ' + p[R.var] + ')');
const L = VE.lab(s);
res.impliedAlt.forEach(a => console.log('  ' + a.label + ': ' + (L[a.k] ? L[a.k][1] : a.k) + ' ' + F(a.v, 1) + (L[a.k] ? L[a.k][3] : '') + (a.edge < 0 ? ' 이하' : a.edge > 0 ? ' 이상' : '')));
console.log('자기자본비용 ' + F(r.coe * 100, 2) + '%, 안정기 자본비용 ' + F(r.wT * 100, 2) + '%, 터미널 비중 ' + F(r.pvtv / r.opb * 100, 0) + '%');
if (r.px) console.log('가격·환율 배수 ' + F(r.fm, 3) + '배 (환율 ' + F(r.fxr, 3) + ' × 가격 ' + F(r.pxr, 3) + '), 이익률 조정 ' + (r.madj >= 0 ? '+' : '') + F(r.madj, 2) + '%p');
if (r.pj) console.log('신규 사업 블록 ' + F(r.pj.val, 2) + s.meta.unit + (r.pj.sret !== null ? ', 단순 세후 수익률 ' + F(r.pj.sret * 100, 1) + '% (투자 합계 ' + F(r.pj.cap, 2) + s.meta.unit + ')' : ''));
if (res.calcWarnings.length) res.calcWarnings.forEach(x => console.log('  계산기 경고: ' + x));
else console.log('계산기 경고: 없음');
