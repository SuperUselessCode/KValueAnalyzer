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
if (ok && res.noProb) res.warnings.push('시나리오 확률이 없습니다. 가치 변화형 촉매와 역촉매가 하나도 없을 때만 생략할 수 있습니다 (가이드라인 9.6절, 11.2절).');

const r0 = ok ? res.r : null;

// 문장과 구성 점검. 계산과 무관하며 끝 코드를 바꾸지 않는다 (가이드라인 16장의 일부를 기계로 본다).
function lint(s, p) {
  const out = [], texts = [];
  const walk = (v, where) => {
    if (typeof v === 'string') texts.push([where, v]);
    else if (Array.isArray(v)) v.forEach(x => walk(x, where));
    else if (v && typeof v === 'object') for (const k in v) walk(v[k], where === '' ? k : where);
  };
  walk(s, '');
  const nAlt = VE.arr(s.analysis.reverse_dcf && s.analysis.reverse_dcf.alt).length;
  const known = new Set(['base_value', 'base_up', 'ratio', 'range', 'weighted', 'weighted_floor', 'w_ratio', 'w_mos', 'implied', 'judgment',
    'mos_summary', 'op_y1', 'rev_y1', 'case', 'case_short', 'case_label', 'op_value', 'ev_ebit', 'ev_nopat', 'reinv10', 'roic10', 'nci_value']);
  for (let i = 1; i <= nAlt; i++) known.add('implied_alt' + i);
  const badPh = new Set();
  for (const [where, t] of texts) {
    for (const m of t.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)) {
      const k = m[1];
      if (k.startsWith('in.')) { if (!(k.slice(3) in p)) badPh.add(where + ': {{' + k + '}}'); }
      else if (!known.has(k)) badPh.add(where + ': {{' + k + '}}');
    }
  }
  if (badPh.size) out.push('채워지지 않는 자리표시자: ' + [...badPh].join(', '));
  const banned = ['안전마진 충분', '강력 매수', '지금이 기회', '재평가 확실', '곧 오른다', '촉매 임박', '잃을 수 없는 가격', '무조건', '대박', '폭망'];
  const hit = new Set();
  for (const [where, t] of texts) for (const b of banned) if (t.includes(b)) hit.add(where + ': "' + b + '"');
  if (hit.size) out.push('피해야 할 표현 (가이드라인 14.3절): ' + [...hit].join(', '));
  const cats = VE.arr(s.catalysts).filter(c => Array.isArray(c));
  if (cats.length) {
    if (s.template_version >= 1.5 && !VE.arr(s.summary).some(t => /[CN]\d{2}/.test(String(t)))) out.push('핵심 요약에 촉매 ID가 없습니다 (가이드라인 4.2절: 핵심 촉매의 유형, 확인 시점, 확률 구간).');
    for (const [t, name] of [['가치 변화형', '가치 변화형 촉매'], ['괴리 해소형', '괴리 해소형 촉매'], ['역촉매', '역촉매']])
      if (!cats.some(c => String(c[1]).includes(t))) out.push('촉매 등록부에 ' + name + '가 없습니다. 후보가 없었다면 catalyst_notes.excluded에 적었는지 확인하세요.');
  }
  if (s.views) for (const k of ['bull', 'bear']) if (!String(s.views[k] || '').trim()) out.push('views.' + k + '가 비어 있습니다 (가이드라인 4.17절).');
  if (s.template_version >= 1.5) {
    const bk = new Set(VE.brows(s).map(b => b[0]));
    const miss = [];
    if (!bk.has('cash') && !bk.has('nc')) miss.push('cash (또는 nc)');
    if (!bk.has('debt') && !bk.has('nc')) miss.push('debt');
    for (const k of ['fin', 'q4', 'cb', 'pension', 'div', 'opt']) if (!bk.has(k)) miss.push(k);
    if (!bk.has('mi') && !('nci' in p)) miss.push('mi (또는 입력값 nci)');
    if (miss.length) out.push('bridge에 표준 key가 없습니다: ' + miss.join(', ') + '. 해당 사항이 없으면 금액 0으로 줄을 남깁니다 (SCHEMA.md 6.3절).');
    const S = VE.arr(s.scenarios);
    if (S.length >= 2 && !VE.noProb(s)) for (const x of [S[0], S[S.length - 1]]) if (!x.def) out.push('시나리오 ' + x.name + '에 def가 없어 확률을 촉매 구간과 대조하지 못했습니다 (SCHEMA.md 6.5절).');
  }
  return out;
}
const lints = ok ? lint(loaded.spec, res.p) : [];
const checks = ok ? {
  operating_value: r0.opb, reinvestment_10y: r0.reinv, revenue_10y_ratio: r0.rows[9].rev / res.p.rev0, roic_10y: r0.roic,
  ev_ebit_y1: r0.rows[0].ebit > 0 ? r0.opb / r0.rows[0].ebit : null, ev_nopat_y1: r0.rows[0].nopat > 0 ? r0.opb / r0.rows[0].nopat : null,
  bridge_sum: r0.adj, nci_value: 'nci' in res.p ? r0.nci : null
} : null;
if (json) {
  const o = { file: rel, template_version: VE.VER, ok, errors: res.errors, warnings: res.warnings };
  if (ok) Object.assign(o, {
    base: res.base, base_rounded: round100(res.base),
    scenarios: res.scenarios.map(x => Object.assign({}, x, { value_rounded: round100(x.value) })),
    weighted: res.noProb ? null : res.weighted, weighted_rounded: res.noProb ? null : round100(res.weighted),
    weighted_floor: res.noProb ? null : res.weightedFloor, weighted_floor_rounded: res.noProb ? null : round100(res.weightedFloor),
    implied_alt: res.impliedAlt,
    project: r0.pj ? { value: r0.pj.val, capex: r0.pj.cap, simple_return: r0.pj.sret } : null,
    implied: res.implied.t, calc_warnings: res.calcWarnings, checks, lint: lints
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
const U = s.meta.unit, mult = v => v === null ? '해당 없음' : F(v, 1) + '배';
console.log('현실성 점검값 (가이드라인 10장): 영업가치 ' + F(checks.operating_value, 0) + U + ', 10년 누적 재투자 ' + F(checks.reinvestment_10y, 0) + U
  + ', ' + (s.meta.base_year + 10) + '년 매출은 기준 연도의 ' + F(checks.revenue_10y_ratio * 100, 0) + '%, 투하자본이익률 ' + F(checks.roic_10y * 100, 1) + '%');
console.log('  내포 배수: 영업가치 ÷ 1년차 영업이익 ' + mult(checks.ev_ebit_y1) + ', ÷ 1년차 세후영업이익 ' + mult(checks.ev_nopat_y1)
  + '. 브릿지 합계 ' + (checks.bridge_sum >= 0 ? '+' : '') + F(checks.bridge_sum, 0) + U
  + (checks.nci_value !== null ? ', 비지배지분 차감 ' + F(checks.nci_value, 0) + U + ' (영업가치의 ' + F(p.nci, 1) + '%)' : ''));
if (res.calcWarnings.length) res.calcWarnings.forEach(x => console.log('  계산기 경고: ' + x));
else console.log('계산기 경고: 없음');
if (lints.length) lints.forEach(x => console.log('  점검: ' + x));
else console.log('문장·구성 점검: 지적 없음');
