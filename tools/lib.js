// 명령줄 도구가 함께 쓰는 부분.
// 엔진과 YAML 검사는 template/template.html의 <script id="engine"> 블록을 그대로 읽어 실행한다.
// 계산 코드를 이 폴더에 복사해 두지 않는다.
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const yaml = require('js-yaml');
const assert = require('assert');
const legacyReports = require('./legacy-reports.json');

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
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { error: 'YAML을 열 수 없습니다. 파일 경로를 확인하세요. ' + e.message };
  }
  try {
    return { text, spec: yaml.load(text) };
  } catch (e) {
    return { text, error: 'YAML 문법 오류: ' + e.message };
  }
}

// 검사와 계산을 한 번에 한다. 화면의 계산기가 처음 열렸을 때와 같은 값이다.
function evaluate(VE, spec) {
  const check = VE.validate(spec);
  const { e: errors, w: warnings, distribution, ...result } = check;
  const out = { errors, warnings, ...result };
  if (errors.length || isBrief(spec)) return out;
  const p = VE.flat(spec);
  const r = VE.engine(spec, p);
  if (!r) {
    out.errors = ['입력 기본값으로 계산할 수 없습니다. 안정기 자본비용이 영구성장률보다 큰지, s2c·roc·sc·px가 0보다 큰지, days가 0 이상(평가 시점을 지난 주가 기준일이면 −90 이상)인지 확인하세요.'];
    out.issues.push({ rule: 'DCF_INVALID', severity: 'BLOCK', path: 'inputs', message: out.errors[0] });
    out.status = 'BLOCK';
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
  out.mc = distribution ? { p10: distribution.p10, p50: distribution.p50, p90: distribution.p90, above: distribution.above,
    mode: VE.mcMix(spec) ? 'mixed' : 'base' } : null;
  return out;
}

// 구버전 보고서의 지문. meta.model(작성 모델)은 보고서 목록에만 쓰는 정보라 빼고 계산한다 (2026-12-15).
// 그 밖의 내용이 바뀌면 지문이 달라져 여전히 LEGACY_CHANGED로 막힌다.
function legacyDigest(spec) {
  let s = spec;
  if (spec && spec.meta && typeof spec.meta === 'object' && Object.hasOwn(spec.meta, 'model')) {
    const { model, ...meta } = spec.meta;
    s = { ...spec, meta };
  }
  return createHash('sha256').update(JSON.stringify(s)).digest('hex');
}

// 발행용 검사. 파일 경로·원본 지문을 확인할 수 없는 브라우저에서는 공통 엔진 검사만 실행한다.
function publication(VE, file, loaded) {
  const failed = (rule, path, message) => ({ status: 'BLOCK', scope: isBrief(loaded.spec) ? 'brief' : 'full',
    issues: [{ rule, severity: 'BLOCK', path, message }], errors: [message], warnings: [] });
  if (loaded.error) return failed('YAML', 'yaml', loaded.error);
  const { spec } = loaded;
  if (spec && spec.template_version !== VE.VER) {
    const rel = path.relative(ROOT, fs.realpathSync(file)).split(path.sep).join('/');
    const digest = legacyDigest(spec);
    if (!Object.hasOwn(legacyReports, rel) || legacyReports[rel] !== digest) {
      return failed('LEGACY_CHANGED', 'template_version', '새 파일이나 내용이 바뀐 보고서는 최신 스키마 '+VE.VER+'과 필수 근거를 사용하세요.');
    }
  }
  const res = evaluate(VE, spec);
  if (res.errors.length || isBrief(spec)) return res;
  const seg = segmentsCheck(VE, spec, res.p);
  res.segments = seg;
  if (VE.modern(spec) && seg) {
    const add = (rule, message, severity) => {
      res.issues.push({ rule, severity, path: 'analysis.segments', message });
      (severity === 'BLOCK' ? res.errors : res.warnings).push(message);
    };
    const scope = spec.analysis.segments_scope;
    const sourceIds = spec.sources.map((_, i) => 'S' + (i + 1));
    if (!scope || scope.group !== spec.analysis.history?.base_group || !scope.group || typeof scope.reconciliation !== 'string' ||
      !scope.reconciliation.trim() || !(sourceIds.includes(scope.ref) || VE.arr(spec.assumptions).some(a => a?.[0] === scope.ref && a[3]))) {
      add('SEGMENT_SCOPE', '같은 사업 범위의 부문표를 사용하고 연결 범위·내부거래 조정과 그 출처를 기록하세요.', 'BLOCK');
    }
    for (const [i, message] of seg.issues.entries()) add('SEGMENT_RECONCILIATION', message, seg.blocking?.includes(i) ? 'BLOCK' : 'WARN');
  }
  if (res.errors.length) return { status: 'BLOCK', scope: res.scope, issues: res.issues, errors: res.errors, warnings: res.warnings };
  return res;
}

const round100 = v => Math.round(v / 100) * 100;

// 간이 보고서 (가이드라인 3.4절, SCHEMA.md 11장): 해자 판단이 "없음"이어서 1~5장과 결론에서 멈춘 YAML.
// 검사와 화면은 템플릿에 있다 (엔진의 validateBrief, 화면 코드의 renderBrief). 여기서는 엔진의 검사를 부르기만 한다.
const isBrief = spec => !!spec && spec.stage === 'brief';
const isNum = v => typeof v === 'number' && isFinite(v);
let engineOnce = null;
function validateBrief(spec) {
  engineOnce = engineOnce || loadEngine().VE;
  const c = engineOnce.validate(spec);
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
    // 설립 10년이 안 된 법인은 설립 이후의 연도 전부로 본다 (가이드라인 4.7절). 5년을 넘는 연도가 있으면 그 집계로 다시 본다.
    else if (c && c.unavailable !== undefined) b.state = isNum(c.years) && (c.roic_years <= c.years / 2 || c.loss_years >= 2) ? 'confirm_failed' : 'has';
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
  const k = spec.model.explicit_years, cyc = spec.model.cyclical, H = Math.max(5, k), issues = [], blocking = [];
  const block = msg => { blocking.push(issues.length); issues.push(msg); };
  const numA = a => Array.isArray(a) && a.length === k && a.every(isNum);
  if (!Array.isArray(S) || S.length < 2 || S.some(x => !x || typeof x.name !== 'string' || !(x.rev0 > 0) || !numA(x.g) || !numA(x.m) || !isNum(x.gr) || !isNum(x.mn) || !(x.s2c > 0) || !(x.beta_u > 0)))
    return { issues: ['analysis.segments의 모양이 다릅니다. 사업을 둘 이상 적고, 사업마다 {name, rev0, g: [명시 연도 수만큼], m: [명시 연도 수만큼], gr, mn, s2c, beta_u}를 적습니다 (SCHEMA.md 6.6절). 명시 연도는 ' + k + '년입니다.'], blocking: [0] };
  if (k !== 5) block('부문표를 쓰는 보고서는 model.explicit_years를 5로 둡니다 (지금 ' + k + '). 1~5년차는 사업별 경로를 합친 값을, 그 뒤는 5년차 매출 비중으로 가중한 값을 씁니다 (가이드라인 7.11절).');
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
  if (off.length) block('부문표에서 구한 연결 입력값과 inputs가 다릅니다: ' + off.join(', ') + '. 부문표와 연결 입력값을 같은 기준으로 조정하고 가정표에 근거를 적으세요 (가이드라인 7.11절).');
  // 사업별 영업가치. 사업의 베타만 바꾸고 나머지(세율, 무위험이자율, 안정기 베타, 영구성장률, 안정기 투하자본이익률)는 연결 입력값을 쓴다.
  // 연도별 추가 투자(xre)는 사업에 나눌 수 없으므로 양쪽에서 뺀다.
  const base = Object.assign({}, p); for (let y = 1; y <= 10; y++) delete base['xre' + y];
  const rc = VE.engine(spec, base);
  const vals = S.map(x => {
    const q = Object.assign({}, base, { rev0: x.rev0, gr: x.gr, mn: x.mn, s2c: x.s2c, beta: x.beta_u * lever });
    for (let y = 1; y <= k; y++) { q['g' + y] = x.g[y - 1]; q['m' + y] = x.m[y - 1]; }
    const r = VE.engine(spec, q); return r ? r.opb : null;
  });
  if (!rc || vals.some(v => v === null)) { block('부문표의 값으로 사업별 영업가치를 계산할 수 없습니다. 사업별 매출 대비 투하자본과 베타를 확인하세요.'); return { issues, blend, blocking }; }
  const total = vals.reduce((a, b) => a + b, 0), diff = rc.opb / total - 1;
  if (Math.abs(diff) > 0.05) issues.push('연결 입력값으로 구한 영업가치가 사업별 영업가치의 합과 ' + VE.F(diff * 100, 1) + '% 다릅니다 (기준 5%). 한 엔진에 섞어 넣은 왜곡이 크므로 사용자에게 알리고 한계에 적습니다 (가이드라인 7.11절).');
  return { issues, blocking, blend, rows: S.map((x, i) => ({ name: x.name, value: vals[i], share: vals[i] / total })), sum: total, consolidated: rc.opb, diff };
}

// 증분 이익률 (가이드라인 7.3절, SCHEMA.md 6.6절): 영업이익 증가분 ÷ 매출 증가분.
// 엔진은 이익률을 경로로 받을 뿐 고정비와 변동비를 나눠 계산하지 않는다. 그래서 가정한 이익률 경로가 매출이 늘 때
// 늘어난 매출의 몇 %를 영업이익으로 남긴다고 전제하는지를 꺼내, 과거에 실제로 남긴 비율(analysis.history)과 나란히 보여 준다.
// 참고값이다. 가격이 움직인 해, 제품 구성이 바뀐 해, 인수로 매출이 뛴 해에는 고정비와 무관한 변화가 섞이므로 문턱을 두고 경고하지 않는다.
// 매출 변화가 직전 매출의 INC_MIN_GROWTH% 미만인 구간은 분모가 작아 값이 튀므로 비율을 구하지 않고 이익률 변화만 남긴다.
// 돌려주는 값: { min_growth, issues, projected: { linked, why, steps, y1_5, y6_10 }, history: null | { steps, total } }
//   step: { label, growth(매출 변화 %), margin_from, margin_to, inc(증분 이익률 %. 구하지 않았으면 null) }
const INC_MIN_GROWTH = 3;
function incStep(label, rev0, op0, rev1, op1) {
  const growth = (rev1 / rev0 - 1) * 100;
  return { label, growth, margin_from: op0 / rev0 * 100, margin_to: op1 / rev1 * 100, inc: Math.abs(growth) >= INC_MIN_GROWTH ? (op1 - op0) / (rev1 - rev0) * 100 : null };
}
function incrementalMargin(spec, p, r, VE) {
  const out = { min_growth: INC_MIN_GROWTH, issues: [], projected: null, history: null };
  const by = spec.meta.base_year, ltm = VE && VE.isLtm(spec), H = spec.analysis && spec.analysis.history;
  let hist = null;
  if (H !== undefined) {
    const n = H && Array.isArray(H.years) ? H.years.length : 0;
    const modern = VE && VE.modern(spec);
    const okShape = n >= 2 && H.years.every((y, i) => Number.isInteger(y) && (i === 0 || y > H.years[i - 1]))
      && Array.isArray(H.rev) && H.rev.length === n && H.rev.every(v => isNum(v) && v > 0)
      && Array.isArray(H.op) && H.op.length === n && H.op.every(isNum);
    if (modern) {
      const rows = H.years.map((year, i) => ({ ...H.basis[i], year, rev: H.rev[i], op: H.op[i] }));
      const eligible = rows.filter(x => VE.comparable(x, H.base_group) && !spec.analysis.moat.excluded?.includes(x.year));
      const start = eligible.findLastIndex((x, i) => i > 0 && x.year !== eligible[i - 1].year + 1);
      const selected = eligible.slice(Math.max(0, start));
      if (selected.length) hist = { years: selected.map(x => x.year), rev: selected.map(x => x.rev), op: selected.map(x => x.op) };
    } else if (!okShape) out.issues.push('analysis.history의 모양이 다릅니다. {years: [연도…], rev: [매출…], op: [영업이익…]}로 적습니다. 세 배열의 길이가 같고 연도는 오름차순, 매출은 0보다 커야 합니다 (SCHEMA.md 6.6절).');
    else hist = H;
  }
  // 기준 연도의 영업이익. history의 마지막 해가 기준 연도이고 그 매출이 rev0와 1% 안에서 같을 때만 1년차를 잇는다.
  let op0 = null, why = null;
  if (ltm) op0 = VE.ltmSum(spec, 'op');
  else if (!hist) why = (H === undefined ? 'analysis.history가 없어' : 'analysis.history의 모양이 달라') + ' 기준 연도의 영업이익을 알 수 없습니다';
  else {
    const i = hist.years.length - 1;
    if (hist.years[i] !== by) why = 'analysis.history의 마지막 해(' + hist.years[i] + ')가 기준 연도(' + by + ')와 다릅니다';
    else if (Math.abs(hist.rev[i] / p.rev0 - 1) > 0.01) why = 'analysis.history의 ' + by + '년 매출 ' + hist.rev[i] + '이 기준 매출(rev0) ' + p.rev0 + '과 1% 넘게 다릅니다';
    else op0 = hist.op[i];
  }
  const pts = [{ rev: p.rev0, op: op0 }].concat(r.rows.map(x => ({ rev: x.rev, op: x.ebit })));
  const step = (a, b, label) => incStep(label, pts[a].rev, pts[a].op, pts[b].rev, pts[b].op);
  const first = op0 === null ? 1 : 0, steps = [];
  for (let y = first + 1; y <= 10; y++) steps.push(step(y - 1, y, ltm ? y + '년차' : by + y));
  const at = y => ltm ? (y ? y + '년차' : '최근 12개월') : by + y;
  out.projected = { linked: op0 !== null, why, steps, y1_5: step(first, 5, at(first) + '→' + at(5)), y6_10: step(5, 10, at(5) + '→' + at(10)) };
  if (hist && hist.years.length>=2) {
    const hs = [], n = hist.years.length;
    for (let i = 1; i < n; i++) if (hist.years[i] === hist.years[i - 1] + 1) hs.push(incStep(hist.years[i], hist.rev[i - 1], hist.op[i - 1], hist.rev[i], hist.op[i]));
    out.history = { steps: hs, total: incStep(hist.years[0] + '→' + hist.years[n - 1], hist.rev[0], hist.op[0], hist.rev[n - 1], hist.op[n - 1]) };
  }
  return out;
}

// 숫자만 든 여러 줄 배열(`- 15` 줄의 나열)을 한 줄 배열(`[15, 70, 15]`)로 바꾼 YAML 글을 돌려준다. 빌드가 HTML에 넣는 글에 쓴다.
// 줄마다 하이픈과 숫자만 이어지는 표기는 사용자가 파일을 여는 경로의 개인정보 가림이 전화번호로 읽어 지운 일이 있다
// (prob_alt 두 행이 통째로 `[REDACTED-PHONE]`이 되어 열리지 않은 HTML 다섯 건, 2026-12. archive/이력_2026-12.md "템플릿과 도구").
// 쉼표로 적은 배열에서는 생기지 않았다.
// 값은 바꾸지 않는다: 숫자는 원문 글자 그대로 옮기고, 바꾼 글을 다시 읽은 결과가 원문과 다르면 원문을 그대로 돌려준다.
// 줄 끝에 주석이 달린 배열과 이미 한 줄로 적은 배열은 건드리지 않는다.
// 돌려주는 값: { text, changed: 바꾼 배열 수, error: 바꾸지 못한 사유(있을 때만) }
function inlineNumberLists(text) {
  const same = (a, b) => { try { assert.deepStrictEqual(a, b); return true; } catch (e) { return false; } };
  const edits = [], stack = [];
  let spec;
  try {
    spec = yaml.load(text, {
      listener(ev, st) {
        if (ev === 'open') { stack.push(st.position); return; }
        const start = stack.pop();
        if (st.kind !== 'sequence' || !Array.isArray(st.result) || !st.result.length || !st.result.every(v => typeof v === 'number')) return;
        const raw = text.slice(start, st.position);
        const lead = raw.match(/^\s*/)[0];
        const lines = raw.slice(lead.length).split('\n');
        // 배열 뒤에 딸려 온 빈 줄과 주석 줄은 그대로 남긴다.
        let n = lines.length;
        while (n > 0 && /^\s*(#.*)?$/.test(lines[n - 1])) n--;
        if (n !== st.result.length) return;
        const toks = [];
        for (let i = 0; i < n; i++) {
          const m = lines[i].match(/^\s*-[ \t]+([-+.\w]+)\s*$/);
          if (!m) return;
          let v;
          try { v = yaml.load(m[1]); } catch (e) { return; }
          if (typeof v !== 'number' || !Object.is(v, st.result[i])) return;
          toks.push(m[1]);
        }
        const tail = lines.slice(n).join('\n');
        edits.push({ start, end: st.position, to: (lead.includes('\n') ? ' ' : lead) + '[' + toks.join(', ') + ']' + (n < lines.length ? '\n' + tail : '') });
      },
    });
  } catch (e) {
    return { text, changed: 0 };
  }
  if (!edits.length) return { text, changed: 0 };
  let out = text;
  edits.sort((a, b) => b.start - a.start).forEach(x => { out = out.slice(0, x.start) + x.to + out.slice(x.end); });
  let again;
  try { again = yaml.load(out); } catch (e) { return { text, changed: 0, error: '바꾼 글을 다시 읽지 못했습니다: ' + e.message }; }
  if (!same(again, spec)) return { text, changed: 0, error: '바꾼 글을 다시 읽은 값이 원문과 다릅니다.' };
  return { text: out, changed: edits.length };
}

module.exports = { ROOT, TEMPLATE, readTemplate, loadEngine, loadSpec, inlineNumberLists, publication, evaluate, round100, isBrief, validateBrief, moatBasis, moatDefault, segmentsCheck, incrementalMargin };
