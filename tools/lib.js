// 명령줄 도구가 함께 쓰는 부분.
// 엔진과 YAML 검사는 template/template.html의 <script id="engine"> 블록을 그대로 읽어 실행한다.
// 계산 코드를 이 폴더에 복사해 두지 않는다.
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..');
const TEMPLATE = path.join(ROOT, 'template', 'template.html');

function readTemplate(file = TEMPLATE) {
  return fs.readFileSync(file, 'utf8');
}

function loadEngine(file = TEMPLATE) {
  const m = readTemplate(file).match(/<script id="engine">([\s\S]*?)<\/script>/);
  if (!m) throw new Error(path.relative(ROOT, file) + '에서 <script id="engine"> 블록을 찾지 못했습니다.');
  return new Function(m[1] + '\nreturn {VE, REF};')();
}

// YAML 파일을 읽어 { text, spec } 또는 { text, error }를 돌려준다.
function loadSpec(file) {
  const text = fs.readFileSync(file, 'utf8');
  try {
    return { text, spec: yaml.load(text) };
  } catch (e) {
    return { text, error: 'YAML 문법 오류: ' + e.message };
  }
}

// 검사와 계산을 한 번에 한다. 화면의 계산기가 처음 열렸을 때와 같은 값이다.
function evaluate(VE, spec) {
  const check = VE.validate(spec);
  const out = { errors: check.e, warnings: check.w };
  if (check.e.length) return out;
  const p = VE.flat(spec);
  const r = VE.engine(spec, p);
  if (!r) {
    out.errors = ['입력 기본값으로 계산할 수 없습니다. 안정기 자본비용이 영구성장률보다 큰지, s2c·roc·sc·px가 0보다 큰지, days가 0 이상인지 확인하세요.'];
    return out;
  }
  const sv = VE.scen(spec, p);
  const pr = {};
  spec.scenarios.forEach(x => { pr[x.id] = x.prob; });
  out.p = p;
  out.r = r;
  out.base = r.vc;
  out.scenarios = spec.scenarios.map(x => ({ id: x.id, name: x.name, prob: x.prob, value: sv[x.id] }));
  out.weighted = VE.wavg(spec, sv, pr);
  out.weightedFloor = VE.wfloor(spec, sv, pr);
  out.noProb = VE.noProb(spec);
  out.impliedAlt = VE.arr(spec.analysis.reverse_dcf.alt).map(a => Object.assign({ label: a.label }, VE.impliedX(spec, p, a)));
  out.implied = VE.implied(spec, p);
  out.calcWarnings = VE.warnings(spec, p, r);
  return out;
}

const round100 = v => Math.round(v / 100) * 100;

// 간이 보고서 (가이드라인 3.4절, SCHEMA.md 11장): 해자 판단이 "없음"이어서 1~5장과 결론에서 멈춘 YAML.
// 검사와 화면은 템플릿에 있다 (엔진의 validateBrief, 화면 코드의 renderBrief). 여기서는 엔진의 검사를 부르기만 한다.
const isBrief = spec => !!spec && spec.stage === 'brief';
const isNum = v => typeof v === 'number' && isFinite(v);
let engineOnce = null;
function validateBrief(spec) {
  engineOnce = engineOnce || loadEngine().VE;
  const c = engineOnce.validateBrief(spec);
  return { errors: c.e, warnings: c.w };
}

// 해자 지표 셋을 기준에 대 본 결과 (가이드라인 4.7절). 지표가 없으면 null.
// years가 5 이하이면 2026-11-30 기준이다: 최근 5년, 국내 동종 기업 평균(peer. 없으면 업종값), 영업적자 1년 이상이 불리,
// 모두 유리하면 10년으로 넓혀 확인한 값(confirm)이 있어야 한다. years가 없거나 5보다 크면 그전 기준이다: 10년, 세계 업종값, 영업적자 2년 이상.
// state: none(모두 불리), has(모두 유리), unconfirmed(모두 유리한데 10년 확인이 없음), confirm_failed(10년 확인에서 걸림), mixed(엇갈림)
function moatBasis(mo) {
  if (!mo || !isNum(mo.margin_avg) || !isNum(mo.roic_years) || !isNum(mo.loss_years)) return null;
  const yrs = isNum(mo.years) ? mo.years : 10, cur = yrs <= 5;
  const usePeer = cur ? isNum(mo.peer) : !isNum(mo.industry);
  const ref = usePeer ? mo.peer : mo.industry;
  if (!isNum(ref)) return null;
  const b = { years: yrs, cur, ref, refName: usePeer ? '동종 기업' : '업종값', state: 'mixed' };
  if (mo.roic_years <= yrs / 2 && mo.margin_avg < ref && mo.loss_years >= (cur ? 1 : 2)) b.state = 'none';
  else if (mo.roic_years >= yrs * 0.8 && mo.margin_avg >= ref && mo.loss_years === 0) {
    const c = mo.confirm;
    if (!cur) b.state = 'has';
    else if (!c || !isNum(c.years) || !isNum(c.roic_years) || !isNum(c.loss_years) || c.years <= yrs) b.state = 'unconfirmed';
    else b.state = c.roic_years <= c.years / 2 || c.loss_years >= 2 ? 'confirm_failed' : 'has';
  }
  return b;
}
// 지표 셋이 한쪽으로 모였을 때의 기본 판정. 엇갈렸거나 10년 확인을 통과하지 못했으면 null.
function moatDefault(mo) {
  const b = moatBasis(mo);
  return b && (b.state === 'none' || b.state === 'has') ? b.state : null;
}

// 부문표 (가이드라인 7.11절, SCHEMA.md 6.6절). analysis.segments를 적은 YAML에만 건다. 템플릿은 이 항목을 읽지 않는다.
// 사업별 경로를 합친 연결 입력값을 inputs와 대조하고, 템플릿의 엔진을 사업마다 한 번씩 돌려 사업별 영업가치를 구한다.
// 돌려주는 값: null(항목 없음) 또는 { issues, blend, rows: [{name, value, share}], sum, consolidated, diff }
function segmentsCheck(VE, spec, p) {
  const S = spec.analysis && spec.analysis.segments;
  if (S === undefined) return null;
  const k = spec.model.explicit_years, cyc = spec.model.cyclical, H = Math.max(5, k), issues = [];
  const numA = a => Array.isArray(a) && a.length === k && a.every(isNum);
  if (!Array.isArray(S) || S.length < 2 || S.some(x => !x || typeof x.name !== 'string' || !(x.rev0 > 0) || !numA(x.g) || !numA(x.m) || !isNum(x.gr) || !isNum(x.mn) || !(x.s2c > 0) || !(x.beta_u > 0)))
    return { issues: ['analysis.segments의 모양이 다릅니다. 사업을 둘 이상 적고, 사업마다 {name, rev0, g: [명시 연도 수만큼], m: [명시 연도 수만큼], gr, mn, s2c, beta_u}를 적습니다 (SCHEMA.md 6.6절). 명시 연도는 ' + k + '년입니다.'] };
  if (k !== 5) issues.push('부문표를 쓰는 보고서는 model.explicit_years를 5로 둡니다 (지금 ' + k + '). 1~5년차는 사업별 경로를 합친 값을, 그 뒤는 5년차 매출 비중으로 가중한 값을 씁니다 (가이드라인 7.11절).');
  // 사업별 경로. 엔진과 같은 규칙이다: 명시 연도 뒤 5년차까지는 gr로 자라고 이익률은 mn으로 선형 수렴한다.
  const paths = S.map(x => {
    let rev = x.rev0; const rows = [];
    for (let y = 1; y <= H; y++) {
      const g = y <= k ? x.g[y - 1] : x.gr, m = y <= k ? x.m[y - 1] : x.m[k - 1] + (x.mn - x.m[k - 1]) * (y - k) / (5 - k);
      const prev = rev; rev *= 1 + g / 100; const d = rev - prev;
      rows.push({ rev, ebit: rev * m / 100, re: (cyc ? Math.max(0, d) : d) / x.s2c });
    }
    return rows;
  });
  const sum = f => paths.reduce((a, r, i) => a + f(r, S[i]), 0);
  const blend = { rev0: S.reduce((a, x) => a + x.rev0, 0) };
  let prev = blend.rev0, dR = 0, re = 0;
  for (let y = 1; y <= H; y++) {
    const rev = sum(r => r[y - 1].rev), d = rev - prev;
    if (y <= k) { blend['g' + y] = (rev / prev - 1) * 100; blend['m' + y] = sum(r => r[y - 1].ebit) / rev * 100; }
    dR += cyc ? Math.max(0, d) : d; re += sum(r => r[y - 1].re); prev = rev;
  }
  blend.gr = sum((r, x) => r[H - 1].rev * x.gr) / prev;
  blend.mn = sum((r, x) => r[H - 1].rev * x.mn) / prev;
  blend.s2c = dR > 0 && re > 0 ? dR / re : null;
  // 베타: 업종 비레버드 베타를 1년차 영업이익 비중으로 가중하고 연결의 부채 비중으로 차입을 반영한다 (가이드라인 6.4절)
  const e1 = paths.map(r => r[0].ebit), eOk = e1.every(v => v > 0), wB = eOk ? e1 : paths.map(r => r[0].rev), wS = wB.reduce((a, b) => a + b, 0);
  if (!eOk) issues.push('1년차 영업이익이 0 이하인 사업이 있어 베타를 매출 비중으로 가중했습니다. 가중 방식을 가정표에 적습니다 (가이드라인 7.11절).');
  const dw = (p.dw || 0) / 100, lever = 1 + (1 - p.taxT / 100) * dw / (1 - dw);
  blend.beta_u = S.reduce((a, x, i) => a + wB[i] / wS * x.beta_u, 0);
  blend.beta = blend.beta_u * lever;
  const off = [], cmp = (key, v, tol, d) => { if (v !== null && isNum(p[key]) && Math.abs(p[key] - v) > tol) off.push(key + ' ' + p[key] + ' (부문표 ' + VE.F(v, d) + ')'); };
  cmp('rev0', blend.rev0, 0.011, 2);
  for (let y = 1; y <= k; y++) { cmp('g' + y, blend['g' + y], 0.011, 2); cmp('m' + y, blend['m' + y], 0.011, 2); }
  cmp('gr', blend.gr, 0.011, 2); cmp('mn', blend.mn, 0.011, 2); cmp('s2c', blend.s2c, 0.011, 2); cmp('beta', blend.beta, 0.026, 2);
  if (off.length) issues.push('부문표에서 구한 연결 입력값과 inputs가 다릅니다: ' + off.join(', ') + '. 부문표를 고치거나 입력값을 다시 구합니다. 일부러 달리 뒀으면 사유를 가정표에 적습니다 (가이드라인 7.11절).');
  // 사업별 영업가치. 사업의 베타만 바꾸고 나머지(세율, 무위험이자율, 안정기 베타, 영구성장률, 안정기 투하자본이익률)는 연결 입력값을 쓴다.
  // 연도별 추가 투자(xre)는 사업에 나눌 수 없으므로 양쪽에서 뺀다.
  const base = Object.assign({}, p); for (let y = 1; y <= 10; y++) delete base['xre' + y];
  const rc = VE.engine(spec, base);
  const vals = S.map(x => {
    const q = Object.assign({}, base, { rev0: x.rev0, gr: x.gr, mn: x.mn, s2c: x.s2c, beta: x.beta_u * lever });
    for (let y = 1; y <= k; y++) { q['g' + y] = x.g[y - 1]; q['m' + y] = x.m[y - 1]; }
    const r = VE.engine(spec, q); return r ? r.opb : null;
  });
  if (!rc || vals.some(v => v === null)) { issues.push('부문표의 값으로 사업별 영업가치를 계산할 수 없습니다. 사업별 매출 대비 투하자본과 베타를 확인하세요.'); return { issues, blend }; }
  const total = vals.reduce((a, b) => a + b, 0), diff = rc.opb / total - 1;
  if (Math.abs(diff) > 0.05) issues.push('연결 입력값으로 구한 영업가치가 사업별 영업가치의 합과 ' + VE.F(diff * 100, 1) + '% 다릅니다 (기준 5%). 한 엔진에 섞어 넣은 왜곡이 크므로 사용자에게 알리고 한계에 적습니다 (가이드라인 7.11절).');
  return { issues, blend, rows: S.map((x, i) => ({ name: x.name, value: vals[i], share: vals[i] / total })), sum: total, consolidated: rc.opb, diff };
}

module.exports = { ROOT, TEMPLATE, readTemplate, loadEngine, loadSpec, evaluate, round100, isBrief, validateBrief, moatBasis, moatDefault, segmentsCheck };
