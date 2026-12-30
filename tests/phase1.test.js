const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const yaml = require('js-yaml');
const { ROOT, loadEngine, loadSpec, evaluate, publication } = require('../tools/lib');

const sample = path.join(__dirname, 'fixtures', 'phase1_sample.yaml');
const { VE } = loadEngine();
const original = loadSpec(sample).spec;
const SEEDED = { mode: 'mixed', n: 5000, seed: 20261209, vars: [['mn', -3, 3]], ref: 'A02',
  note: '가상 공정 변동으로 범위를 정했습니다. 변수 사이의 상관은 반영하지 않습니다.' };
const fresh = edit => {
  const spec = yaml.load(yaml.dump(original, { noRefs: true }));
  edit?.(spec);
  return spec;
};
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' ≠ ' + expected);
const blocked = (s, rule) => {
  const c = evaluate(VE, s);
  assert.equal(c.status, 'BLOCK');
  assert.ok(c.issues.some(i => i.rule === rule && i.severity === 'BLOCK' && i.path && i.message), JSON.stringify(c.issues));
  assert.equal(c.base, undefined);
};
const claimRow = (s, key) => s.bridge.rows.find(r => r[0] === key);
const uncertainty = {
  status: 'unknown', ref: 'S1', at: '가상 채무 계약의 상환 조항',
  reason: '결산 주석과 후속 계약 공시에서 상환액을 확인하지 못했습니다.',
  importance: 'material', impact_reason: '상환액은 지분가치를 낮춥니다.',
  anchor: 7, anchor_reason: '비교 가능한 계약의 잔액입니다.', range: [0, 20]
};
function debtUnknown(s, proof = uncertainty) {
  claimRow(s, 'cb')[2] = null;
  s.quality.facts.cb = { ...proof };
}
function brief(s, judgment = 'deferred', reason = 'moat_gate') {
  s.stage = 'brief';
  s.quality = { brief_reason: reason, brief_note: '기업분석 범위만 발행합니다.' };
  for (const k of ['model', 'inputs', 'bridge', 'scenarios', 'mos']) delete s[k];
  s.analysis = { history: s.analysis.history, moat: s.analysis.moat };
  if (judgment === 'deferred') s.analysis.moat = { judgment, narrative: 'candidate', reason: '비교 범위가 이어지지 않습니다.' };
  else s.analysis.moat.judgment = judgment;
  s.sections = s.sections.slice(0, 5);
  for (const x of s.sections) delete x.link;
  s.sections[4].blocks = [{ p: '이 장은 가상 사업의 경쟁 구조를 설명합니다.' }];
  s.summary = ['가상부품은 산업용 부품을 판매합니다.'];
  s.conclusion.text = ['새로운 비교 자료가 확보되면 경쟁 우위 판단을 다시 확인합니다.'];
  s.price_check = { pbr: null, net_cash_pct: 12, reasons: { pbr: '같은 기준일의 순자산을 확인할 수 없습니다.' } };
  return s;
}
function direct(s) {
  [20, 60, 20].forEach((p, i) => { s.scenarios[i].prob = p; });
  s.analysis.probability = { mode: 'direct', horizon: '3년', ref: 'A02', reason: '가상 단일 조건의 기저율을 비교했습니다.',
    partition: '한 계약에서 관찰하는 조건은 악화·유지·개선 가운데 한 구간에 속합니다.',
    alternatives_reason: '별도 대안 벡터를 구할 자료가 없습니다.' };
}
// 1.9는 핵심 입력의 범위를 요구한다. 시나리오가 바꾸는 값(m1·mn 6~14)이 범위 안에 들도록 잡는다.
const CORE = { g1: [-1, 1], m1: [6, 14], gr: [-1, 1], mn: [6, 14], s2c: [1.8, 2.2], beta: [0.9, 1.1], betaT: [0.9, 1.1], gT: [-0.5, 0.5], roc: [9, 11] };
function ranged(s) {
  for (const [k, range] of Object.entries(CORE)) {
    s.quality.facts[k] = { ...s.quality.facts[k], range };
    delete s.quality.facts[k].range_reason;
  }
  s.quality.facts.mn.importance = 'material';
}
// 1.9 전체 보고서는 시뮬레이션과 변동 범위의 근거가 필수다. 기본 사례는 투하자본 효율을 관측값 사이에서 움직인다.
const VARIED = { vars: [['s2c', -0.1, 0.1]], basis: { s2c: { type: 'observed', values: [1.9, 2.1], note: '가상 업종값과 회사 실제값', ref: 'A02' } } };
// 견본의 12개월 실적을 4년으로 줄여 과거 평균의 오차를 구할 수 없게 한다. 시나리오 값만 뽑는 예외를 시험할 때 쓴다.
const ONLY = { reason: '가상 회사여서 변동의 근거가 없습니다.', searched: '가상 사업보고서' };
function scenarioOnly(s) {
  const h = s.analysis.history;
  h.basis[0].months = 9;
  h.benchmarks.margin.years = [2021, 2022, 2023, 2024];
  h.benchmarks.growth.years = [2022, 2023, 2024];
  s.analysis.moat = { judgment: 'deferred', narrative: 'candidate', industry: 8, reason: '비교 가능한 12개월 실적이 4년뿐입니다.',
    scope_review: { scope: '단일 법인·단일 사업', result: 'none', reason: '따로 볼 법인이나 부문이 없습니다.' } };
  s.analysis.monte_carlo = { ...SEEDED, vars: [], scenario_only: { ...ONLY }, ...(s.analysis.monte_carlo?.conditional ? { conditional: true } : {}) };
}
const current = edit => fresh(s => {
  s.template_version = VE.VER;
  direct(s);
  ranged(s);
  s.analysis.monte_carlo = { ...SEEDED, ...structuredClone(VARIED) };
  // 1.9의 직접 추정은 과거 빈도 대조가 필수다. 기본 사례는 빈도가 없는 경우다.
  if (s.analysis.probability?.mode === 'direct') s.analysis.probability.reference = { unavailable: '가상 회사여서 과거 표본이 없습니다.', searched: '가상 사업보고서' };
  edit?.(s);
});
function events(s) {
  s.catalysts = [['A', '역촉매', '고객 이탈', '이익률', '계약 갱신', '낮음', 'S1'],
    ['B', '가치 변화형', '별도 공정 채택', '이익률', '설비 승인', '낮음', 'S1']];
  s.scenarios[0].basis.mn.catalyst = 'A';
  s.scenarios[2].basis.mn.catalyst = 'B';
  s.scenarios.splice(2, 0, { id: 'both', name: '두 사건', when: '고객 이탈과 공정 채택이 함께 발생', story: '두 조건을 함께 반영합니다.',
    set: { m1: 8, mn: 8 }, basis: { m1: { ref: 'A02' }, mn: { ref: 'A02' } } });
  [12.75, 72.25, 2.25, 12.75].forEach((p, i) => { s.scenarios[i].prob = p; });
  s.analysis.probability = { mode: 'events', horizon: '3년', ref: 'A02', reason: '각각 가상 기저율이 30% 미만입니다.',
    dependence: 'independent', dependence_reason: '구매 담당 고객과 공정 투자 결정 주체가 서로 독립이라는 가상 전제입니다.',
    events: ['A', 'B'].map(id => ({ id, band: 'low', ref: 'S1', reason: '가상 관측 횟수와 계약 기간을 대조했습니다.' })),
    states: { bear: ['A'], base: [], both: ['A', 'B'], bull: ['B'] },
    alternatives_reason: '대안 구간에 대한 추가 근거가 없습니다.' };
}
function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kvalue-phase1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function write(dir, spec, name = 'trial') {
  const file = path.join(dir, name + '.yaml');
  fs.writeFileSync(file, yaml.dump(spec, { noRefs: true }));
  return file;
}
const run = (tool, ...args) => spawnSync(process.execPath, [path.join(ROOT, 'tools', tool + '.js'), ...args], { encoding: 'utf8' });
function build(file, output) {
  const b = run('build', file, '-o', output, '--no-index');
  assert.equal(b.status, 0, b.stderr);
  return fs.readFileSync(output, 'utf8');
}
function rendered(t, html) {
  const yamlJs = fs.readFileSync(path.join(ROOT, 'node_modules/js-yaml/dist/js-yaml.min.js'), 'utf8');
  const vc = new VirtualConsole(), errors = [];
  vc.on('jsdomError', e => errors.push(e));
  html = html.replace(/<script src="[^"]*chart[^"]*"><\/script>/i, '')
    .replace(/<script src="[^"]*js-yaml[^"]*"><\/script>/i, () => '<script>' + yamlJs + '</script>');
  const dom = new JSDOM(html, { runScripts: 'dangerously', virtualConsole: vc,
    beforeParse(win) { win.matchMedia = () => ({ matches: false }); win.TextEncoder = TextEncoder; } });
  t.after(() => { dom.window.close(); assert.deepEqual(errors, []); });
  return dom.window;
}

test('T01–T03: 미확인 금액, 검증한 0, 추정의 가치 영향', t => {
  const base = evaluate(VE, original);
  assert.equal(base.status, 'PASS');
  const noClaim = fresh(s => {
    s.inputs.계산.push(['nci', '비지배지분율', 10, '%', 1, 'A02']);
    s.quality.facts.nci = { ...s.quality.facts.roc };
    s.quality.facts.mi.handled_by = 'nci';
  });
  near(evaluate(VE, noClaim).base, 8200);
  claimRow(noClaim, 'mi')[2] = 4;
  blocked(noClaim, 'FACT_NA');
  const unknown = fresh(s => debtUnknown(s));
  const c = evaluate(VE, unknown);
  assert.equal(c.status, 'CONDITIONAL');
  near(c.base, 8300);
  assert.deepEqual(c.impacts[0].results[0].equity.map(Math.round), [83, 90, 70]);
  assert.deepEqual(c.impacts[0].results[0].per_share.map(Math.round), [8300, 9000, 7000]);
  const zero = fresh(s => debtUnknown(s, { ...uncertainty, anchor: 0 }));
  assert.equal(evaluate(VE, zero).status, 'CONDITIONAL');
  const estimate = fresh(s => {
    claimRow(s, 'cb')[2] = 7;
    s.quality.facts.cb = { ...uncertainty, status: 'estimated' };
  });
  near(evaluate(VE, estimate).base, 8300);
  delete estimate.quality.facts.cb.range;
  blocked(estimate, 'FACT_RANGE');
  for (const invalid of [null, '', NaN, Infinity]) blocked(fresh(s => { s.inputs.계산[0][2] = invalid; }), 'SCHEMA');
  const unresolved = current(s => debtUnknown(s, { ...uncertainty, range: undefined }));
  blocked(unresolved, 'FACT_RANGE');
  const dir = directory(t), file = write(dir, unresolved);
  const out = path.join(dir, 'failed.html');
  assert.equal(run('build', file, '-o', out).status, 1);
  assert.ok(!fs.existsSync(out));
});

test('신규 사업 블록의 귀속 지분율은 확인한 사실로 적을 수 있고 나머지 블록 입력은 전망이다', () => {
  const project = edit => fresh(s => {
    s.model.project = true;
    s.inputs.계산.push(['pj_cap1', '신규 사업 투자', 10, '억원', 1, 'A02'], ['pj_start', '가동 시작 연차', 2, '년', 1, 'A02'],
      ['pj_ramp', '정상 가동까지', 2, '년', 1, 'A02'], ['pj_rev', '정상 가동 매출', 20, '억원', 1, 'A02'],
      ['pj_m0', '가동 첫해 이익률', 5, '%', 0.1, 'A02'], ['pj_m', '정상 가동 이익률', 10, '%', 0.1, 'A02'],
      ['pj_own', '귀속 지분율', 100, '%', 1, 'A01'], ['pj_roc', '안정기 투하자본이익률', 10, '%', 0.1, 'A02']);
    for (const k of ['pj_cap1', 'pj_start', 'pj_ramp', 'pj_rev', 'pj_m0', 'pj_m', 'pj_roc']) s.quality.facts[k] = { ...s.quality.facts.T };
    s.quality.facts.pj_own = { status: 'verified', ref: 'A01', at: '가상 투자 공시의 투자 주체' };
    edit?.(s);
  });
  const fact = evaluate(VE, project());
  assert.equal(fact.status, 'PASS', JSON.stringify(fact.issues));
  assert.ok(!fact.issues.some(i => i.path === 'quality.facts.pj_own'));
  const point = evaluate(VE, project(s => { s.quality.facts.pj_own = { ...s.quality.facts.T }; }));
  assert.ok(point.issues.some(i => i.rule === 'FACT_ESTIMATE' && i.severity === 'WARN' && i.path === 'quality.facts.pj_own'));
  for (const k of ['pj_cap1', 'pj_start', 'pj_rev', 'pj_m', 'pj_roc']) {
    blocked(project(s => { s.quality.facts[k] = { status: 'verified', ref: 'A01', at: '가상 투자 공시' }; }), 'FACT_VERIFIED');
  }
});

test('T04–T06: 동일 분모, 연도와 범위의 검증, 재작성 및 외부 충격', () => {
  const c = evaluate(VE, original);
  const { recent, wacc } = c.history;
  near(wacc, 10);
  assert.deepEqual([recent.years, recent.roic_years, recent.loss_years], [5, 2, 1]);
  near(recent.margin_avg, 6);
  near(recent.rows[0].capital, 45);
  near(recent.rows[0].roic, wacc);
  blocked(fresh(s => { s.analysis.moat.roic_years = 3; }), 'MOAT_AGGREGATE');
  for (const mix of [
    h => { h.groups.separate = { ...h.groups.consolidated, scope: '별도' }; h.basis[0].group = 'separate'; },
    h => { Object.assign(h.basis[0], { months: 8, status: 'annualized', reason: '8개월의 수치를 환산했습니다.' }); },
    h => { h.groups.consolidated.roic = 'total_assets'; }
  ]) {
    const s = fresh(s => {
      const h = structuredClone(s.analysis.history);
      s.analysis.moat.evidence.history = h;
      mix(h);
    });
    blocked(s, 'MOAT_UNVERIFIED');
    s.analysis.moat = { judgment: 'deferred', narrative: 'candidate', reason: '서로 비교할 수 없습니다.', evidence: s.analysis.moat.evidence };
    assert.equal(evaluate(VE, s).status, 'PASS');
    assert.equal(evaluate(VE, s).history.recent, null);
  }
  blocked(fresh(s => { s.analysis.history.basis[1].months = 8; }), 'HISTORY_BENCHMARK');
  const adjusted = fresh(s => {
    const h = s.analysis.history;
    h.years.unshift(2019);h.rev.unshift(60);h.op.unshift(2.4);
    h.basis.unshift({ ...h.basis[0], nopat: 2, status: 'restated', reason: '인수 전 취득사업의 연간 수치와 내부 거래를 조정했습니다.' });
    s.analysis.moat.excluded = [2022];
    s.analysis.moat.evidence.exclusions = { 2022: { ref: 'S1', reason: '가상 산업 전체의 공급 차단 때문에 제외했습니다.' } };
    Object.assign(s.analysis.moat, { margin_avg: 7.2, loss_years: 0 });
  });
  const a = evaluate(VE, adjusted);
  assert.equal(a.status, 'PASS');
  near(a.history.recent.margin_avg, 7.2);
  near(a.history.unadjusted.margin_avg, 6);
  assert.equal(a.history.unadjusted.loss_years, 1);
  blocked(fresh(s => {
    Object.assign(s.analysis.reverse_dcf, { judge: true, benchmark: 9, benchmark_id: 'margin' });
  }), 'HISTORY_REVERSE');
  const ten = fresh(s => {
    const h = s.analysis.history;
    h.years = Array.from({ length: 10 }, (_, i) => 2015 + i);
    h.rev = h.years.map(() => 100);
    h.op = h.years.map(() => 10);
    h.basis = h.years.map(() => ({ ...h.basis[0], nopat: 8 }));
    const mo = s.analysis.moat;
    const peer = { scope: '같은 부품 사업', reason: '같은 제품을 파는 가상 경쟁사', ref: 'S1',
      months: 12, status: 'actual', definition: 'operating_margin', years: h.years, margin: h.years.map(() => 8) };
    Object.assign(mo, { judgment: 'wide', narrative: 'confirmed', margin_avg: 10, roic_years: 5, loss_years: 0, peer: 8,
      confirm: { years: 10, roic_years: 10, loss_years: 0, peer_years: 10, peer_span: 10 } });
    mo.evidence.peers = [{ ...peer, id: 'one' }, { ...peer, id: 'two' }];
  });
  const complete = evaluate(VE, ten);
  assert.equal(complete.status, 'PASS');
  assert.equal(complete.history.long.roic_years, 10);
  assert.equal(complete.history.peer_years, 10);
  ten.analysis.moat.confirm.peer_years = 9;
  blocked(ten, 'MOAT_WIDE');
  // 자격이 되는 동종 기업이 한 곳뿐이면 사유를 적었을 때만 그 한 곳과 견준 해를 센다 (가이드라인 4.7절, 2026-12-24)
  const sole = edit => {
    const s = structuredClone(ten);
    s.analysis.moat.confirm.peer_years = 10;
    s.analysis.moat.evidence.peers = s.analysis.moat.evidence.peers.slice(0, 1);
    s.analysis.moat.evidence.peer_reason = '국내 상장, 국내 비상장, 해외 상장 순으로 찾았으나 같은 제품을 파는 회사가 한 곳뿐입니다.';
    if (edit) edit(s.analysis.moat);
    return s;
  };
  const one = evaluate(VE, sole());
  assert.equal(one.status, 'PASS');
  assert.equal(one.history.peer_span, 10);
  assert.equal(one.history.peer_years, 10);
  blocked(sole(mo => { delete mo.evidence.peer_reason; }), 'MOAT_WIDE');
  blocked(sole(mo => { mo.evidence.peers[0].margin = mo.evidence.peers[0].margin.map((m, i) => i < 3 ? 12 : m); mo.confirm.peer_years = 7; }), 'MOAT_WIDE');
  // 동종 기업이 두 곳이면 사유가 있어도 한 곳의 자료만 있는 해는 세지 않는다
  const partial = sole(mo => {
    const p = mo.evidence.peers[0];
    mo.evidence.peers.push({ ...p, id: 'late', years: p.years.slice(6), margin: p.margin.slice(6) });
  });
  assert.equal(evaluate(VE, partial).history.peer_span, 4);
  blocked(partial, 'MOAT_WIDE');
});

test('T07–T11, T20: 구조형 경로, 상태 분할, 확률 검증 및 생략', () => {
  const c = evaluate(VE, original);
  assert.equal(c.status, 'PASS');
  assert.equal(c.noProb, true);
  assert.ok(Number.isNaN(c.weighted));
  near(c.base, 9000);
  near(c.scenarios[0].value, 5800);
  const complete = current(events), a = evaluate(VE, complete);
  assert.equal(a.status, 'PASS');
  near(a.weighted, 8964);
  near(a.scenarios[2].value, 7400);
  blocked(fresh(s => {
    events(s);
    s.scenarios.splice(2, 1);delete s.analysis.probability.states.both;
    [15, 70, 15].forEach((x, i) => { s.scenarios[i].prob = x; });
  }), 'EVENT_COVERAGE');
  blocked(fresh(s => { events(s);s.analysis.probability.states.both = ['A']; }), 'EVENT_DUPLICATE');
  const exclusive = fresh(s => {
    events(s);s.analysis.probability.dependence = 'joint';
    s.analysis.probability.dependence_reason = '한 번의 설비 경매에서 두 배타적 응찰 결과 중 하나만 발생합니다.';
    [15, 70, 0, 15].forEach((x, i) => { s.scenarios[i].prob = x; });
  });
  assert.equal(evaluate(VE, exclusive).status, 'PASS');
  for (const p of [-1, 101, 21, '20', null, undefined]) {
    const s = current();
    s.scenarios[0].prob = p;
    blocked(s, 'PROBABILITY_VECTOR');
  }
  blocked(fresh(s => { direct(s);s.analysis.prob_alt = [[-1, 99, 2]]; }), 'PROBABILITY_ALT');
  blocked(fresh(s => { events(s);s.catalysts[0][5] = '판단 불가'; }), 'EVENT_PROBABILITY');
  blocked(fresh(s => { events(s);s.analysis.probability.events[0].prob = 15; }), 'EVENT_PROBABILITY');
  blocked(fresh(s => { events(s);s.mos.downside.omitted_risk = '중요한 고객 도산 위험을 반영하지 못했습니다.'; }), 'PROBABILITY_UNCOVERED_RISK');
  const omit = fresh(s => { events(s);for (const x of s.scenarios) delete x.prob;s.analysis.probability = original.analysis.probability; });
  const n = evaluate(VE, omit);
  assert.equal(n.status, 'PASS');
  assert.equal(n.mc, null);
  assert.ok(Number.isNaN(n.weighted));
});

test('1.9 전체 발행은 해자 통과와 사용자 요청 양쪽에서 확률을 요구한다', t => {
  const dir = directory(t);
  const out = path.join(dir, 'report.html');
  for (const route of ['moat', 'full-request']) {
    const report = current(s => {
      if (route === 'moat') {
        delete s.quality.full_request;
        Object.assign(s.analysis.moat, { judgment: 'narrow', narrative: 'confirmed' });
        s.analysis.moat.evidence.peer_reason = '가상 업종에 같은 제품을 파는 국내 상장 기업이 없습니다.';
      }
    });
    const fullFile = write(dir, report, route);
    const valid = run('check', fullFile, '--json');
    assert.equal(valid.status, 0, valid.stdout + valid.stderr);
    const check = JSON.parse(valid.stdout);
    assert.equal(check.status, 'PASS');
    near(check.weighted, 9000);
    // 출력이 파이프 버퍼(64KB)를 넘어도 잘리지 않는다. 긴 유보 사유가 진단에 그대로 실린다.
    if (route === 'full-request') {
      const long = structuredClone(report);
      long.analysis.moat = { judgment: 'deferred', narrative: 'candidate', industry: 8, reason: '가'.repeat(40000),
        scope_review: { scope: '가상 별도 법인', result: 'none', reason: '따로 볼 범위가 없습니다.' } };
      const big = run('check', write(dir, long, 'long'), '--json');
      assert.equal(big.status, 0, big.stderr);
      assert.ok(Buffer.byteLength(big.stdout) > 100000);
      assert.equal(JSON.parse(big.stdout).status, 'PASS');
    }
    const html = build(fullFile, out);

    for (const s of report.scenarios) delete s.prob;
    report.analysis.probability = original.analysis.probability;
    const omitted = write(dir, report, route + '-omitted');
    const invalid = run('check', omitted, '--json');
    assert.equal(invalid.status, 1);
    assert.ok(JSON.parse(invalid.stdout).issues.some(i => i.rule === 'PROBABILITY_REQUIRED' && i.severity === 'BLOCK'));
    const blockedBuild = run('build', omitted, '-o', out);
    assert.equal(blockedBuild.status, 1);
    assert.match(blockedBuild.stderr, /PROBABILITY_REQUIRED/);
    assert.equal(fs.readFileSync(out, 'utf8'), html);
  }
  blocked(current(s => { delete s.scenarios[0].prob; }), 'PROBABILITY_VECTOR');
  blocked(current(s => { s.analysis.probability.mode = 'omitted'; }), 'PROBABILITY_REQUIRED');
  blocked(current(s => { delete s.analysis.probability; }), 'PROBABILITY_BASIS');
  blocked(current(s => {
    for (const scenario of s.scenarios) delete scenario.prob;
    delete s.analysis.probability;
  }), 'PROBABILITY_REQUIRED');
  blocked(current(s => { s.inputs.계산.find(r => r[0] === 'sc')[2] = 1e-303; }), 'PROBABILITY_VALUE');
  const legacy = write(dir, original, 'copied-1.8');
  assert.ok(JSON.parse(run('check', legacy, '--json').stdout).issues.some(i => i.rule === 'LEGACY_CHANGED'));
  assert.equal(run('build', legacy, '-o', out).status, 1);
  assert.equal(publication(VE, sample, loadSpec(sample)).noProb, true);
  assert.equal(publication(VE, sample, { spec: fresh(direct) }).issues[0].rule, 'LEGACY_CHANGED');
});

test('T12–T14, T21: 무확률 조건부, 같은 시드, 무효 표본 및 하방 비교', () => {
  const s = fresh(spec => {
    direct(spec);spec.analysis.monte_carlo = SEEDED;
    spec.inputs.계산.find(r => r[0] === 'px')[2] = 3000;
  });
  const c = evaluate(VE, s);
  assert.equal(c.status, 'PASS');
  assert.equal(c.downside.type, 'model');
  near(c.mc.above, 1);
  near(c.downside.mos, 1 - c.p.px / c.mc.p50);
  assert.deepEqual(VE.mcRun(s, c.p, SEEDED.seed), VE.mcRun(s, c.p, SEEDED.seed));
  const bad = fresh(spec => { direct(spec);spec.analysis.monte_carlo = { ...SEEDED, vars: [['s2c', -100, 1]] }; });
  const v = evaluate(VE, bad);
  assert.equal(v.mc, null);
  assert.ok(v.issues.some(i => i.rule === 'MC_SAMPLES'));
  assert.equal(v.issues.find(i => i.rule === 'MC_SAMPLES').severity, 'WARN');
  // 1.9는 변동이 적어 둔 범위 안에 있어야 하고 범위 양 끝도 계산되어야 하므로, 무효 표본을 낼 설정은 그 전에 막힌다.
  const bad19 = evaluate(VE, current(spec => { spec.quality.facts.s2c.range = [-98, 3]; spec.analysis.monte_carlo = { ...SEEDED, vars: [['s2c', -100, 1]] }; }));
  assert.equal(bad19.status, 'BLOCK');
  assert.ok(bad19.issues.some(i => ['FACT_IMPACT', 'MC_BASIS'].includes(i.rule) && i.severity === 'BLOCK'));
  const negative = fresh(spec => {
    direct(spec);spec.analysis.monte_carlo = SEEDED;
    claimRow(spec, 'cb')[2] = 200;
    spec.quality.facts.cb = { ...spec.quality.facts.cash };
  });
  const n = evaluate(VE, negative);
  assert.ok(n.mc.p50 < 0);
  assert.equal(n.downside.type, undefined);
  const conditional = fresh(spec => { spec.analysis.monte_carlo = { ...SEEDED, mode: 'base', n: 200 }; });
  const b = evaluate(VE, conditional);
  assert.equal(b.mc.mode, 'base');
  assert.equal(b.downside.type, 'scenario');
  near(b.downside.criterion, 1 - 5800 / 9000);
  near(b.downside.mos, 1 - 4000 / 9000);
  conditional.mos.downside.omitted_risk = '가상 고객 도산의 손실 범위가 없습니다.';
  const omitted = evaluate(VE, conditional);
  assert.equal(omitted.mc, null);
  assert.match(omitted.downside.reason, /고객 도산/);
});

test('설립 10년이 안 된 법인은 설립 이후의 연도 전부로 해자 지표를 본다', t => {
  // 세 지표가 모두 유리한 가상 법인. 이익률 12%(업종 8%), 투하자본이익률 22.5%(문턱 10%), 영업적자 없음.
  const young = (first, since, edit) => current(s => {
    const years = Array.from({ length: 2024 - first + 1 }, (_, i) => first + i);
    s.analysis.moat = { judgment: 'narrow', narrative: 'candidate', industry: 8, years: 5, margin_avg: 12, roic_years: 5, loss_years: 0,
      confirm: { unavailable: since + '년 분할로 신설된 법인입니다.', since, ref: 'S1' },
      evidence: { group: 'entity', end: 2024, rf: 4, beta_u: 1, erp: 6, ref: 'S1', peer_reason: '가상 법인이어서 동종 기업이 없습니다.',
        history: { years, rev: years.map(() => 100), op: years.map(() => 12),
          groups: { entity: { scope: '가상 별도 법인', definition: '별도 매출·영업이익', roic: 'average_operating', ref: 'S1' } },
          basis: years.map(() => ({ group: 'entity', months: 12, status: 'actual', ref: 'S1', nopat: 9, ic_open: 40, ic_close: 40 })) } } };
    edit?.(s.analysis.moat, s);
  });
  const moat = s => evaluate(VE, s).issues.filter(i => i.severity === 'BLOCK' && /^MOAT/.test(i.rule)).map(i => i.rule);
  // 2019년 설립, 12개월 실적 2020~2024년 다섯 해가 전부: 10년 확인 없이 후보만으로 좁음을 적을 수 있다.
  assert.deepEqual(moat(young(2020, 2019)), []);
  assert.deepEqual(moat(young(2020, 2020)), []);
  // 10년 확인도 설립 사유도 없으면 예전처럼 막는다.
  assert.ok(moat(young(2020, 2019, mo => { delete mo.confirm; })).includes('MOAT_CONFIRM'));
  // 사유, 설립 연도, 출처가 모두 있어야 한다.
  assert.ok(moat(young(2020, 2019, mo => { delete mo.confirm.ref; })).includes('MOAT_CONFIRM'));
  assert.ok(moat(young(2020, 2019, mo => { mo.confirm.unavailable = ''; })).includes('MOAT_CONFIRM'));
  assert.ok(moat(young(2020, 2019, mo => { delete mo.confirm.since; })).includes('MOAT_CONFIRM'));
  // 설립이 종료 연도에서 9년보다 앞이면 10년을 채울 수 있으므로 쓰지 못한다.
  assert.ok(moat(young(2020, 2014)).includes('MOAT_CONFIRM'));
  // 설립 뒤의 연도가 빠져 있으면 쓰지 못한다 (2017년 설립인데 증거가 2020년부터).
  assert.ok(moat(young(2020, 2017)).includes('MOAT_CONFIRM'));
  // 설립 뒤 5년을 넘는 실적이 있으면 그 전체의 집계를 적어 대조한다.
  assert.ok(moat(young(2018, 2017)).includes('MOAT_AGGREGATE'));
  assert.deepEqual(moat(young(2018, 2017, mo => { Object.assign(mo.confirm, { years: 7, roic_years: 7, loss_years: 0 }); })), []);
  assert.ok(moat(young(2018, 2017, mo => { Object.assign(mo.confirm, { years: 7, roic_years: 6, loss_years: 0 }); })).includes('MOAT_AGGREGATE'));
  // 외부 충격으로 뺀 해는 연속성 검사에서 한 번만 센다. 여섯 해 가운데 어느 한 해를 빼도 남은 다섯 해로 판정한다.
  const shocked = year => young(2019, 2018, mo => { mo.excluded = [year]; mo.evidence.exclusions = { [year]: { ref: 'S1', reason: '가상 외부 충격' } }; });
  for (const year of [2019, 2021, 2024]) assert.deepEqual(moat(shocked(year)), []);
  // 뺀 해를 넣은 설립 이후 전체 집계도 낸다. 넣어도 요건이 유지되면 경고는 없다.
  const inclusion = s => evaluate(VE, s).issues.filter(i => i.rule === 'MOAT_INCLUSION');
  assert.equal(VE.validate(shocked(2021)).history.allSpan.years, 6);
  assert.deepEqual(inclusion(shocked(2021)), []);
  // 설립 초기의 적자 두 해를 빼야만 통과하는 경우: 빼면 통과하되 판단이 갈리는 지점임을 경고하고, 넣으면 막힌다.
  const early = exclude => young(2018, 2017, mo => {
    const h = mo.evidence.history;
    for (const i of [0, 1]) { h.op[i] = -5; h.basis[i].nopat = -5; }
    if (exclude) { mo.excluded = [2018, 2019]; mo.evidence.exclusions = { 2018: { ref: 'S1', reason: '가상 외부 충격' }, 2019: { ref: 'S1', reason: '가상 외부 충격' } }; }
    else Object.assign(mo.confirm, { years: 7, roic_years: 5, loss_years: 2 });
  });
  assert.deepEqual(moat(early(true)), []);
  const flip = inclusion(early(true));
  assert.equal(flip.length, 1);
  assert.equal(flip[0].severity, 'WARN');
  assert.match(flip[0].message, /설립 이후 7개년 가운데 자본비용을 넘은 해가 5개, 영업적자가 2개/);
  assert.ok(moat(early(false)).includes('MOAT_CANDIDATE'));
  // 넓음은 여전히 10년 기록이 필요하다. 1.8은 이 규칙을 쓰지 않는다.
  assert.ok(moat(young(2020, 2019, mo => { mo.judgment = 'wide'; mo.narrative = 'confirmed'; })).includes('MOAT_WIDE'));
  const old = young(2020, 2019);
  old.template_version = 1.8;
  assert.ok(moat(old).includes('MOAT_CONFIRM'));

  // 화면: 10년 확인을 무엇으로 대신했는지 적는다.
  const dir = directory(t);
  const doc = rendered(t, build(write(dir, young(2018, 2017, mo => { Object.assign(mo.confirm, { years: 7, roic_years: 7, loss_years: 0 }); }), 'young'), path.join(dir, 'young.html'))).document;
  assert.match(doc.body.textContent, /10년 확인 대신 설립 이후 전체 · 2017년 설립 뒤의 12개월 실적 7개 전부로 판정했습니다/);
  assert.match(doc.body.textContent, /설립 이후 전체 \(2018~2024\)/);
  const cut = rendered(t, build(write(dir, shocked(2024), 'shocked'), path.join(dir, 'shocked.html'))).document;
  assert.match(cut.body.textContent, /2018년 설립 뒤의 12개월 실적 6개 가운데 외부 충격으로 뺀 해를 제외한 5개로 판정했습니다/);
  // 뺀 해가 최근 5개년 밖에 있어도 포함한 값이 표에 나온다.
  const lossDoc = rendered(t, build(write(dir, early(true), 'early'), path.join(dir, 'early.html'))).document;
  const lossRow = [...lossDoc.querySelectorAll('tr')].find(r => /외부 충격 포함 설립 이후 전체 \(2018~2024\)/.test(r.textContent));
  assert.deepEqual([...lossRow.cells].slice(1).map(c => c.textContent), ['7', '7.14%', '5', '2']);
});

test('1.9 직접 추정 확률의 과거 빈도 대조', t => {
  const probs = s => s.scenarios.map(x => x.prob);
  // 없으면 차단한다. 근거 글만으로는 통과하지 못한다.
  blocked(current(s => { delete s.analysis.probability.reference; }), 'PROBABILITY_REFERENCE');
  blocked(current(s => { s.analysis.probability.reference = 'x'; }), 'PROBABILITY_REFERENCE');
  // 빈도가 없다고 적을 때는 사유와 찾아본 자료가 모두 있어야 한다.
  blocked(current(s => { delete s.analysis.probability.reference.searched; }), 'PROBABILITY_REFERENCE');
  blocked(current(s => { s.analysis.probability.reference.n = 5; }), 'PROBABILITY_REFERENCE');
  // 빈도가 있을 때: 횟수의 합은 표본 수와 같고 모든 상태를 적는다.
  const base = current();
  const [bear, mid, bull] = probs(base);
  const n = 20, near15 = p => Math.round(p / 100 * n);
  const counts = { bear: near15(bear), base: n - near15(bear) - near15(bull), bull: near15(bull) };
  const withCounts = edit => current(s => {
    s.analysis.probability.reference = { scope: '가상 회사 20개 연도', n, counts: { ...counts }, ref: 'A02' };
    edit?.(s.analysis.probability.reference, s);
  });
  const ok = evaluate(VE, withCounts());
  assert.equal(ok.issues.some(i => i.rule === 'PROBABILITY_REFERENCE'), false, JSON.stringify([bear, mid, bull, counts]));
  blocked(withCounts(r => { r.counts.bear += 1; }), 'PROBABILITY_REFERENCE');
  blocked(withCounts(r => { delete r.counts.bull; r.n -= counts.bull; }), 'PROBABILITY_REFERENCE');
  blocked(withCounts(r => { r.counts.bear = -1; r.counts.base += counts.bear + 1; }), 'PROBABILITY_REFERENCE');
  blocked(withCounts(r => { r.ref = 'S99'; }), 'PROBABILITY_REFERENCE');
  blocked(withCounts(r => { delete r.scope; }), 'PROBABILITY_REFERENCE');
  blocked(withCounts(r => { r.adjust = { other: '없는 상태' }; }), 'PROBABILITY_REFERENCE');
  // 빈도와 15%p 넘게 다른 상태에는 이유를 요구한다. 15%p 이내는 요구하지 않는다.
  const far = r => { r.counts = { bear: 0, base: 0, bull: n }; };
  const gap = evaluate(VE, withCounts(far));
  const asked = gap.issues.filter(i => i.rule === 'PROBABILITY_REFERENCE').map(i => i.path.split('.').pop());
  const expected = [['bear', bear - 0], ['base', mid - 0], ['bull', bull - 100]].filter(([, g]) => Math.abs(g) > VE.REFERENCE_GAP).map(([id]) => id);
  assert.deepEqual(asked, expected);
  assert.ok(expected.includes('bull'));
  const explained = withCounts(r => { far(r); r.adjust = Object.fromEntries(expected.map(id => [id, '가상 사유입니다.'])); });
  assert.equal(evaluate(VE, explained).issues.some(i => i.rule === 'PROBABILITY_REFERENCE'), false);
  assert.deepEqual(VE.probFrequency(explained).map(r => r.freq), [0, 0, 100]);
  // 1.8은 요구하지 않는다.
  assert.equal(evaluate(VE, fresh(s => { direct(s); })).issues.some(i => i.rule === 'PROBABILITY_REFERENCE'), false);

  // 화면: 빈도가 있으면 대조표, 없으면 그 사실과 사유를 보인다.
  const dir = directory(t);
  const tableDoc = rendered(t, build(write(dir, explained, 'ref-counts'), path.join(dir, 'ref-counts.html'))).document;
  const text = tableDoc.querySelector('#probRef').textContent;
  assert.match(text, /과거 빈도.*채택 확률.*빈도와 다르게 본 이유/);
  assert.match(text, new RegExp('100% \\(' + n + '/' + n + '\\)'));
  assert.match(text, /가상 사유입니다/);
  assert.match(text, /표본 \d+개를 여기 적은 기준으로 나눠 센 횟수입니다/);
  const noneDoc = rendered(t, build(write(dir, base, 'ref-none'), path.join(dir, 'ref-none.html'))).document;
  assert.match(noneDoc.querySelector('#probRef').textContent, /과거 빈도와 대조하지 않은 작성자 판단 · 가상 회사여서.*찾아본 자료 · 가상 사업보고서/);
});

test('1.9 전체 보고서의 시뮬레이션 필수와 경로 안 변동의 범위 대조', () => {
  const ok = current();
  const c = evaluate(VE, ok);
  assert.notEqual(c.status, 'BLOCK');
  assert.equal(c.downside.type, 'model');
  // 없으면 차단한다. 사유 한 줄(mc_note)로 건너뛸 수 없다.
  const none = current(s => { delete s.analysis.monte_carlo; s.analysis.mc_note = '자료가 없습니다.'; });
  blocked(none, 'MC_REQUIRED');
  // 1.8은 예전처럼 시뮬레이션 없이 발행한다.
  const old = fresh(s => { direct(s); });
  assert.notEqual(evaluate(VE, old).status, 'BLOCK');
  assert.equal(evaluate(VE, old).issues.some(i => i.rule === 'MC_REQUIRED'), false);
  // 경로 안 변동은 quality.facts에 적은 범위 안에 있어야 한다. 시나리오가 바꾼 값이 중심이다.
  const centers = ok.scenarios.map(x => x.set?.mn ?? c.p.mn);
  const lo = Math.min(...centers), hi = Math.max(...centers);
  const inside = current(s => { s.quality.facts.mn.range = [lo - 1, hi + 1]; s.analysis.monte_carlo.vars = [['mn', -1, 1]]; });
  assert.equal(evaluate(VE, inside).issues.some(i => i.rule === 'MC_RANGE'), false);
  const outside = current(s => { s.quality.facts.mn.range = [lo - 1, hi + 1]; s.analysis.monte_carlo.vars = [['mn', -1, 1.5]]; });
  blocked(outside, 'MC_RANGE');
  const unranged = current(s => { delete s.quality.facts.q4?.range; s.analysis.monte_carlo.vars = [['q4', -1, 1]]; });
  blocked(unranged, 'MC_RANGE');
  // 1.8은 범위를 대조하지 않는다.
  const loose = fresh(s => { direct(s); s.analysis.monte_carlo = SEEDED; });
  assert.equal(evaluate(VE, loose).issues.some(i => i.rule === 'MC_RANGE'), false);
});

test('1.9 경로 안 변동의 근거와 시나리오 값만 뽑는 예외', t => {
  const mc = (s, edit) => { edit(s.analysis.monte_carlo, s); return s; };
  const has = (s, rule = 'MC_BASIS') => evaluate(VE, s).issues.some(i => i.rule === rule && i.severity === 'BLOCK');
  assert.equal(has(current()), false);
  // 근거가 없거나 변동하지 않는 입력의 근거가 있으면 차단한다.
  blocked(current(s => mc(s, M => { delete M.basis; })), 'MC_BASIS');
  blocked(current(s => mc(s, M => { M.basis.mn = { ...M.basis.s2c }; })), 'MC_BASIS');
  // 관측값 사이의 차이: 값 둘 이상, 설명, 출처가 있어야 하고 변동 폭이 관측값의 차이를 넘지 못한다.
  blocked(current(s => mc(s, M => { M.basis.s2c.values = [2.0]; })), 'MC_BASIS');
  blocked(current(s => mc(s, M => { delete M.basis.s2c.note; })), 'MC_BASIS');
  blocked(current(s => mc(s, M => { M.basis.s2c.ref = 'S99'; })), 'MC_BASIS');
  blocked(current(s => mc(s, M => { M.basis.s2c.values = [1.95, 2.1]; })), 'MC_BASIS');
  blocked(current(s => mc(s, M => { M.basis.s2c.type = 'judgment'; })), 'MC_BASIS');
  // 과거 평균의 오차: 검사기가 analysis.history에서 다시 계산한다. 견본은 2020~2024년 이익률 5·8·−2·9·10%다.
  const margins = [5, 8, -2, 9, 10], mean = 6;
  const se = Math.sqrt(margins.reduce((a, x) => a + (x - mean) ** 2, 0) / 4) / Math.sqrt(5);
  near(VE.marginError(current(), 'consolidated', 2020, 2024).se, se);
  assert.equal(VE.marginError(current(), 'consolidated', 2021, 2024), null);
  const byError = (dev, edit) => current(s => {
    const c = s.scenarios.map(x => x.set?.mn ?? VE.flat(s).mn);
    s.quality.facts.mn.range = [Math.min(...c) - 3, Math.max(...c) + 3];
    s.analysis.monte_carlo = { ...SEEDED, vars: [['mn', -dev, dev]],
      basis: { mn: { type: 'mean_error', group: 'consolidated', years: [2020, 2024], ref: 'S1' } } };
    edit?.(s.analysis.monte_carlo, s);
  });
  assert.equal(has(byError(2.16)), false);
  assert.equal(has(byError(2.3)), true);
  assert.equal(has(byError(1, M => { M.basis.mn.years = [2021, 2024]; })), true);
  assert.equal(has(byError(1, M => { M.basis.mn.group = 'other'; })), true);
  // 과거 실적이 정상 이익률의 일부 사업만 덮으면 매출 비중을 곱한 값이 상한이다 (2.168 × 0.4 = 0.867).
  const part = (dev, share, note = '소재 사업의 5년차 매출 비중') => byError(dev, M => { Object.assign(M.basis.mn, { share, note }); });
  assert.equal(has(part(0.86, 0.4)), false);
  assert.equal(has(part(1, 0.4)), true);
  assert.equal(has(part(0.5, 1.2)), true);
  assert.equal(has(part(0.5, 0)), true);
  assert.equal(has(part(0.5, 0.4, '')), true);
  blocked(current(s => mc(s, M => { M.basis.s2c = { type: 'mean_error', group: 'consolidated', years: [2020, 2024], ref: 'S1' }; })), 'MC_BASIS');
  // 시나리오 값만 뽑는 예외: 사유와 찾아본 자료가 필요하고, 과거 평균의 오차를 구할 수 있으면 쓰지 못한다.
  const only = current(scenarioOnly);
  assert.equal(has(only), false);
  assert.notEqual(evaluate(VE, only).status, 'BLOCK');
  blocked(current(s => { scenarioOnly(s); delete s.analysis.monte_carlo.scenario_only.searched; }), 'MC_BASIS');
  blocked(current(s => { scenarioOnly(s); delete s.analysis.monte_carlo.scenario_only; }), 'MC_BASIS');
  const usable = current(s => { s.analysis.monte_carlo = { ...SEEDED, vars: [], scenario_only: { ...ONLY } }; });
  assert.match(evaluate(VE, usable).issues.find(i => i.rule === 'MC_BASIS').message, /과거 평균의 오차 ±2\.17%p/);
  blocked(current(s => mc(s, M => { M.scenario_only = { ...ONLY }; })), 'MC_BASIS');
  // 다섯 해의 이익률이 모두 같으면 오차가 0이어서 변동의 근거가 되지 못한다. 이때는 예외를 쓸 수 있다.
  const level = current(s => {
    const h = s.analysis.history;
    h.op = h.rev.map(r => r * 0.06);
    s.analysis.moat.loss_years = 0;
    s.analysis.monte_carlo = { ...SEEDED, vars: [], scenario_only: { ...ONLY } };
  });
  assert.equal(has(level), false);
  assert.notEqual(evaluate(VE, level).status, 'BLOCK');
  // 1.8은 근거를 요구하지 않는다.
  assert.equal(has(fresh(s => { direct(s); s.analysis.monte_carlo = SEEDED; })), false);

  // 화면: 근거 표를 보이고, 시나리오 값만 뽑았으면 차트를 그리지 않는다.
  const dir = directory(t);
  const doc = rendered(t, build(write(dir, byError(2.16), 'basis'), path.join(dir, 'basis.html'))).document;
  assert.match(doc.querySelector('#mcBasis').textContent, /움직인 입력.*범위의 근거/);
  assert.match(doc.querySelector('#mcBasis').textContent, /과거 평균의 오차\. 2020~2024년 영업이익률 5개의 표준편차 4\.85%p ÷ √5 = ±2\.17%p/);
  const shared = rendered(t, build(write(dir, part(0.86, 0.4), 'share'), path.join(dir, 'share.html'))).document;
  assert.match(shared.querySelector('#mcBasis').textContent, /이 실적이 덮는 사업의 매출 비중 40\.0%를 곱해 ±0\.87%p\. 소재 사업의 5년차 매출 비중/);
  assert.equal(doc.querySelector('#mcChart').hidden, false);
  const observedDoc = rendered(t, build(write(dir, current(), 'observed'), path.join(dir, 'observed.html'))).document;
  assert.match(observedDoc.querySelector('#mcBasis').textContent, /관측값 사이의 차이\. 가상 업종값과 회사 실제값 \(관측값 1\.90, 2\.10\)/);
  const onlyDoc = rendered(t, build(write(dir, only, 'only'), path.join(dir, 'only.html'))).document;
  assert.equal(onlyDoc.querySelector('#mcChart').hidden, true);
  assert.equal(onlyDoc.querySelector('#mcBtn').hidden, true);
  assert.match(onlyDoc.querySelector('#mcBasis').textContent, /분포 차트를 그리지 않습니다\. 사유 · 가상 회사여서.*찾아본 자료 · 가상 사업보고서/);
  assert.match(onlyDoc.querySelector('#mosS').textContent, /경로 안 변동을 넣지 않아 기준의 하방 폭이 실제보다 좁게 잡혔습니다/);
  assert.doesNotMatch(doc.querySelector('#mosS').textContent, /좁게 잡혔습니다/);
});

test('시나리오만 추출하는 조건부 분포와 안전마진 기준을 구분한다', () => {
  const s = current(spec => {
    scenarioOnly(spec);
    spec.analysis.monte_carlo.conditional = true;
    spec.mos.downside.omitted_risk = '가상 고객 도산의 손실 범위가 없습니다.';
  });
  const c = evaluate(VE, s);
  assert.notEqual(c.status, 'BLOCK');
  const draw = VE.mcRun(s, c.p, SEEDED.seed);
  assert.equal(draw.n, 5000);
  const [bear, base, bull] = c.scenarios.map(scenario => scenario.value);
  near(c.mc.p10, bear);
  near(c.mc.p50, base);
  near(c.mc.p90, bull);
  assert.deepEqual([...new Set(draw.vs)], [bear, base, bull]);
  // 1.9는 빠진 위험이 있어도 같은 공식으로 기준을 구하고 조건부라고 표시한다.
  assert.equal(c.downside.type, 'model');
  assert.equal(c.downside.conditional, true);
  assert.match(c.downside.omitted, /고객 도산/);
  near(c.downside.criterion, 1 - draw.low / draw.p50);
  near(c.downside.mos, 1 - c.p.px / draw.p50);
  const warned = c.issues.filter(i => i.rule === 'MOS_OMITTED_BASIS');
  assert.deepEqual(warned.map(i => i.severity), ['WARN']);
  s.mos.downside.omitted_ref = 'A01';
  assert.equal(evaluate(VE, s).issues.some(i => i.rule === 'MOS_OMITTED_BASIS'), false);
  s.mos.downside.omitted_ref = 'S99';
  blocked(s, 'MOS_OMITTED_BASIS');
  delete s.mos.downside.omitted_ref;

  // 1.9는 시뮬레이션이 필수다. 분포 없이 계산하는 조건부 시나리오 기준은 엔진에만 남아 있다.
  const noMc = current(spec => { spec.mos.downside.omitted_risk = '가상 고객 도산의 손실 범위가 없습니다.'; });
  blocked(noMc, 'MC_SETTINGS');
  delete noMc.analysis.monte_carlo;
  blocked(noMc, 'MC_REQUIRED');
  const n = VE.downside(noMc, c.p, null, VE.scen(noMc, c.p));
  assert.equal(n.type, 'scenario');
  assert.equal(n.conditional, true);
  near(n.criterion, 1 - Math.max(0, bear) / base);
  // 빠진 위험 없이 출처만 적으면 차단한다.
  blocked(current(spec => { spec.mos.downside.omitted_ref = 'A01'; }), 'MOS_OMITTED_BASIS');
  // 1.8은 예전처럼 기준을 내지 않는다.
  const old = fresh(spec => { spec.mos.downside.omitted_risk = '가상 고객 도산의 손실 범위가 없습니다.'; });
  const o = evaluate(VE, old);
  assert.equal(o.downside.type, undefined);
  assert.match(o.downside.reason, /고객 도산/);
  assert.equal(o.issues.some(i => i.rule === 'MOS_OMITTED_BASIS'), false);

  delete s.mos.downside.omitted_risk;
  blocked(s, 'MC_SETTINGS');
  delete s.analysis.monte_carlo.conditional;
  assert.equal(evaluate(VE, s).downside.type, 'model');
});

test('T15–T19, T22: check·build의 판정, 간이 범위, 화면에서 실패값 제거', t => {
  const dir = directory(t);
  const out = path.join(dir, 'report.html');
  const full = current(s => {
    // 경로 안 변동은 적어 둔 범위(CORE) 안에 둔다.
    s.analysis.monte_carlo = { ...SEEDED, ...structuredClone(VARIED) };
    s.analysis.prob_alt = [[30, 50, 20], [10, 60, 30]];
    s.analysis.probability.alt_refs = ['A02', 'A02'];
  });
  const fullFile = write(dir, full, 'full');
  const html = build(fullFile, out);
  assert.match(html, /kvalue-publication" content="1.9:PASS"/);
  assert.match(html, /\[30, 50, 20\]/);
  const win = rendered(t, html), doc = win.document;
  assert.match(doc.querySelector('#mcG').textContent, /표본 비율100.0%/);
  assert.match(doc.querySelector('#mcG').textContent, /실제 무손실/);
  assert.match(doc.querySelector('#mosS').textContent, /분포 중앙값 대비 현재 안전마진/);
  const value = doc.getElementById('vC');
  const revenue = doc.getElementById('in_rev0');
  assert.equal(value.closest('.cd').nextElementSibling, revenue.closest('.g2'));
  assert.equal(value.textContent, '9,000원');
  revenue.value = '200';
  revenue.dispatchEvent(new win.Event('input'));
  assert.equal(value.textContent, '17,000원');
  doc.querySelector('#btns button[data-s=""]').click();
  assert.equal(value.textContent, '9,000원');
  const set = (id, value) => {
    const input = doc.getElementById(id);
    input.value = value;
    for (const event of ['input', 'change']) input.dispatchEvent(new win.Event(event));
  };
  set('pr_bear', '-1');
  assert.equal(doc.querySelector('#wV').textContent, 'N/A');
  assert.equal(doc.querySelector('#palt').textContent, '');
  assert.match(doc.querySelector('#mcG').textContent, /^N\/A/);
  set('pr_bear', '25');set('pr_base', '55');
  assert.match(doc.querySelector('#probState').textContent, /사용자 확률 가정/);
  set('in_sc', '');
  assert.equal(doc.querySelector('#vC').textContent, 'N/A');
  assert.equal(doc.querySelector('[data-k="base_value"]').textContent, 'N/A');
  assert.equal(doc.querySelector('#forecastChart').hidden, true);

  const invalidFull = current(s => debtUnknown(s, { ...uncertainty, range: undefined }));
  const file = write(dir, invalidFull);
  const check = run('check', file, '--json');
  const report = JSON.parse(check.stdout);
  const index = path.join(dir, 'index.html');
  fs.writeFileSync(index, '기존 목록');
  assert.equal(check.status, 1);
  assert.equal(report.status, 'BLOCK');
  assert.equal(report.base, undefined);
  assert.ok(report.issues.some(i => i.rule === 'FACT_RANGE'));
  const fail = run('build', file, '-o', out);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /기존 HTML은 이전 결과/);
  assert.equal(fs.readFileSync(out, 'utf8'), html);
  assert.equal(fs.readFileSync(index, 'utf8'), '기존 목록');

  const briefFile = write(dir, brief(invalidFull), 'business');
  const briefHtml = build(briefFile, path.join(dir, 'brief.html'));
  const short = rendered(t, briefHtml).document;
  assert.match(short.querySelector('#rep').textContent, /판단 유보/);
  assert.match(short.querySelector('#rep').textContent, /N\/A/);
  assert.equal(short.querySelector('#vC'), null);
  const baseMc = rendered(t, build(sample, path.join(dir, 'legacy-1.8.html'))).document;
  assert.match(baseMc.querySelector('a[href="#probabilityReason"]').closest('.mc').textContent, /확률가중 주당가치미산출/);
  assert.ok(baseMc.querySelector('#probabilityReason').nextElementSibling.textContent.includes(original.analysis.probability.reason));
  const oldConditional = fresh(s => { s.analysis.monte_carlo = { ...SEEDED, mode: 'base', n: 200 }; });
  baseMc.querySelector('#ya').value = yaml.dump(oldConditional);
  baseMc.querySelector('#reb').click();
  assert.match(baseMc.querySelector('#rep').textContent, /기본 경로 조건부 분포/);
  assert.match(baseMc.querySelector('#mosS').textContent, /시나리오 기반 안전마진 기준/);
  assert.doesNotMatch(baseMc.querySelector('#mosS').textContent, /모형 기반 안전마진 기준/);

  const noMetrics = current(s => {
    debtUnknown(s);
    s.quality.facts.q4 = { status: 'estimated', ref: 'A01', at: '가상 현금흐름표', range: [0, 2],
      importance: 'material', impact_reason: '연말 현금이 주주 몫을 바꿉니다.' };
    s.mos.downside.omitted_risk = '가상 고객 도산의 손실 범위가 없습니다.';
    s.analysis.monte_carlo.conditional = true;
  });
  const noMetricsFile = write(dir, noMetrics, 'no-metrics');
  const noMetricsCheck = JSON.parse(run('check', noMetricsFile, '--json').stdout);
  const ranges = Object.keys(CORE).length + 2;
  assert.equal(noMetricsCheck.issues.filter(i => i.rule === 'FACT_RANGE' && i.severity === 'WARN').length, ranges);
  assert.equal(noMetricsCheck.status, 'CONDITIONAL');
  near(noMetricsCheck.weighted, 8300);
  const noMetricsDoc = rendered(t, build(noMetricsFile, path.join(dir, 'no-metrics.html'))).document;
  assert.doesNotMatch(noMetricsDoc.querySelector('#verr').textContent, /quality\.facts\.(cb|q4)\b|범위 양 끝/);
  assert.match(noMetricsDoc.querySelector('#verr').textContent, /중요한 미확인 항목이 있어 조건부 가치로 표시합니다: 전환 상환금/);
  assert.match(noMetricsDoc.querySelector('a[href="#factImpacts"]').parentElement.textContent, new RegExp(ranges + '개 입력'));
  assert.equal(noMetricsDoc.querySelector('#factImpacts table').querySelectorAll('tr').length, ranges + 1);
  assert.equal(noMetricsDoc.querySelector('#factImpacts details.fd details.fd table').querySelectorAll('tr').length, ranges + 1);
  assert.equal(noMetricsDoc.querySelector('[data-k="weighted"]').textContent, '8,300원');
  assert.match(noMetricsDoc.querySelector('#mosG').textContent, /조건부 모형 기반 안전마진 기준\d/);
  assert.match(noMetricsDoc.querySelector('#mosG').textContent, /전체 위험 기준미산출/);
  assert.match(noMetricsDoc.querySelector('#mosG').textContent, /확률가중 가치 대비/);
  assert.doesNotMatch(noMetricsDoc.querySelector('#mosG').textContent, /시나리오 기반 안전마진 기준|N\/A/);
  assert.match(noMetricsDoc.querySelector('#mosS').textContent, /아래 위험이 일어나지 않는 경우에 한정됩니다.*빠진 위험: 가상 고객 도산/);
  assert.doesNotMatch(noMetricsDoc.querySelector('#verr').textContent, /omitted_ref/);

  blocked(fresh(s => { brief(s);s.analysis.moat.margin_avg = 7; }), 'MOAT_UNVERIFIED');
  blocked(fresh(s => { brief(s);s.sections.splice(0, 1); }), 'SECTIONS');
  assert.equal(evaluate(VE, fresh(s => brief(s, 'none'))).status, 'PASS');
  const unsupported = fresh(s => {
    brief(s, 'narrow', 'model_unsupported');
    s.analysis.moat.narrative = 'confirmed';
    s.analysis.moat.evidence.peer_reason = '가상 업종에 연결 범위가 같은 상장 기업이 없습니다.';
  });
  assert.equal(evaluate(VE, unsupported).status, 'PASS');
  blocked(fresh(s => { delete s.quality.full_request; }), 'MOAT_GATE');
  blocked(fresh(s => { s.quality.pass = true; }), 'SELF_CERTIFICATION');
  blocked(fresh(s => { delete s.quality; }), 'QUALITY');
  const bypass = write(dir, fresh(s => { s.template_version = 1.7; }), 'bypass');
  assert.equal(run('build', bypass, '-o', out).status, 1);
  assert.ok(JSON.parse(run('check', bypass, '--json').stdout).issues.some(i => i.rule === 'LEGACY_CHANGED'));
  const legacy = path.join(__dirname, 'fixtures', 'brief_sample.yaml');
  assert.equal(publication(VE, legacy, loadSpec(legacy)).status, 'LEGACY');
  const prior = build(legacy, path.join(dir, 'legacy.html'));
  assert.match(rendered(t, prior).document.querySelector('#publicationStatus').textContent, /구버전·신규 검증 미적용/);
});

test('1.9 등급: 핵심 입력의 범위, 조건부 사유, 중요도 대조', () => {
  blocked(fresh(s => { s.template_version = VE.VER;direct(s); }), 'FACT_CORE_RANGE');
  blocked(current(s => { delete s.quality.facts.mn.range;Object.assign(s.quality.facts.mn, { importance: 'immaterial', range_reason: '구간 자료가 없습니다.' }); }), 'FACT_CORE_RANGE');
  const quiet = i => !['FACT_CONDITIONAL', 'FACT_IMPORTANCE_ORDER', 'FACT_MATERIAL'].includes(i.rule);
  const base = evaluate(VE, current());
  assert.equal(base.status, 'PASS');
  near(base.base, 9000);
  assert.ok(base.issues.every(quiet), JSON.stringify(base.issues));
  const mn = base.impacts.find(x => x.key === 'mn');
  assert.equal(mn.declared, 'material');
  assert.equal(mn.conclusion_change, false);
  near(mn.width, Math.max(...mn.results[0].per_share) - Math.min(...mn.results[0].per_share));
  near(mn.width_ratio, mn.width / 9000);
  // 같은 YAML을 1.8로 읽으면 작성자가 적은 중요도를 따른다
  assert.equal(evaluate(VE, current(s => { s.template_version = 1.8; })).status, 'CONDITIONAL');

  const open = evaluate(VE, current(s => debtUnknown(s)));
  assert.equal(open.status, 'CONDITIONAL');
  assert.ok(open.issues.some(i => i.rule === 'FACT_CONDITIONAL' && /중요한 미확인.*전환 상환금/.test(i.message)));
  const minor = { ...uncertainty, importance: 'immaterial', range: [0, 10] };
  assert.equal(evaluate(VE, current(s => debtUnknown(s, minor))).status, 'PASS');
  // 비관 경로 5,100원이 범위 상한에서 3,800원이 되어 가격 4,000원 아래로 내려간다
  const flip = evaluate(VE, current(s => debtUnknown(s, { ...minor, range: [0, 20] })));
  assert.equal(flip.status, 'CONDITIONAL');
  assert.equal(flip.impacts.find(x => x.key === 'cb').conclusion_change, true);
  assert.ok(flip.issues.some(i => i.rule === 'FACT_CONDITIONAL' && i.severity === 'WARN' && /전환 상환금\(비관\)/.test(i.message)));
  near(flip.base, 8300);

  const all = evaluate(VE, current(s => { s.quality.facts.mn.importance = 'immaterial'; }));
  assert.equal(all.status, 'PASS');
  assert.ok(all.issues.some(i => i.rule === 'FACT_IMPORTANCE_ORDER' && /모두 중요하지 않다고.*정상 이익률/.test(i.message)));
  const inverted = evaluate(VE, current(s => { s.quality.facts.mn.importance = 'immaterial';s.quality.facts.g1.importance = 'material'; }));
  assert.equal(inverted.status, 'PASS');
  assert.ok(inverted.issues.some(i => i.rule === 'FACT_IMPORTANCE_ORDER' && i.severity === 'WARN' && /중앙값보다 큽니다: 정상 이익률/.test(i.message)));
});

test('1.9 해자 없음·판단 유보: 이익률 상한, 안정기 투하자본이익률, 비교값, 대상 사업 검토', t => {
  const defer = extra => s => {
    s.analysis.moat = { judgment: 'deferred', narrative: 'candidate', industry: 8, reason: '인수로 연결 범위가 달라졌습니다.', ...extra };
  };
  const review = { scope: '국내 법인 별도 재무제표', result: 'unavailable', reason: '인수 전 5개년의 별도 투하자본이 공시되지 않았습니다.', ref: 'S1' };
  for (const edit of [null, defer()]) {
    const make = more => current(s => { edit?.(s);more?.(s); });
    assert.equal(evaluate(VE, make()).status, 'PASS');
    blocked(make(s => { s.analysis.moat.industry = 6; }), 'MOAT_MARGIN');
    blocked(make(s => { s.inputs.계산.find(r => r[0] === 'roc')[2] = 11; }), 'MOAT_ROIC');
    // 낙관 경로에만 초과 수익을 넣어도 막는다. 경로마다 그 경로의 안정기 자본비용과 견준다.
    const lifted = make(s => { const b = s.scenarios[2]; b.set.roc = 11; b.basis.roc = { ref: 'A02' }; });
    blocked(lifted, 'MOAT_ROIC');
    assert.match(evaluate(VE, lifted).issues.find(i => i.rule === 'MOAT_ROIC').path, /^scenarios\[2\]\.set\.roc$/);
    // 시뮬레이션의 표본도 같다. 위로 흔들면 막고, 아래로만 흔드는 변동은 둔다.
    const shaken = (lo, hi) => make(s => {
      const M = s.analysis.monte_carlo;
      M.vars.push(['roc', lo, hi]);
      M.basis.roc = { type: 'observed', values: [8, 12], note: '가상 관측값', ref: 'A02' };
      s.quality.facts.roc = { ...s.quality.facts.roc, range: [8, 12] };
    });
    const upward = evaluate(VE, shaken(0, 2));
    assert.equal(upward.status, 'BLOCK');
    assert.deepEqual(upward.issues.filter(i => i.severity === 'BLOCK').map(i => i.rule + ' ' + i.path), ['MOAT_ROIC analysis.monte_carlo.vars']);
    assert.notEqual(evaluate(VE, shaken(-2, 0)).status, 'BLOCK');
    // 이익률 한도(업종값 8%의 1.5배 = 12%)는 기본 경로만 막는다. 낙관 경로 14%는 알리기만 한다.
    const path14 = evaluate(VE, make()).issues.filter(i => i.rule === 'MOAT_MARGIN_PATH');
    assert.equal(path14.length, 1);
    assert.equal(path14[0].severity, 'WARN');
    assert.match(path14[0].message, /낙관 경로의 정상 이익률 14%.*1\.5배\(12\.00%\)/);
    assert.equal(evaluate(VE, make(s => { s.analysis.moat.industry = 10; })).issues.some(i => i.rule === 'MOAT_MARGIN_PATH'), false);
    blocked(make(s => { delete s.analysis.moat.industry; }), 'MOAT_REFERENCE');
  }
  // 1.8과 해자 있음은 이 상한의 대상이 아니다
  assert.equal(evaluate(VE, fresh(s => { s.analysis.moat.industry = 6; })).status, 'PASS');
  const scope = i => i.rule === 'MOAT_DEFERRED_SCOPE';
  const bare = evaluate(VE, current(defer()));
  assert.equal(bare.issues.find(scope).severity, 'WARN');
  assert.ok(!evaluate(VE, current(defer({ scope_review: review }))).issues.some(scope));
  assert.ok(!evaluate(VE, current(defer({ scope_review: { scope: '단일 법인·단일 사업', result: 'none', reason: '따로 볼 법인이나 부문이 없습니다.' } }))).issues.some(scope));
  blocked(current(defer({ scope_review: { ...review, result: 'tried' } })), 'MOAT_DEFERRED_SCOPE');
  blocked(current(defer({ scope_review: { ...review, ref: 'S9' } })), 'MOAT_DEFERRED_SCOPE');
  assert.ok(!evaluate(VE, fresh(defer())).issues.some(scope));
  const short = evaluate(VE, brief(current()));
  assert.equal(short.status, 'PASS');
  assert.equal(short.issues.find(scope).severity, 'WARN');

  const dir = directory(t);
  const file = write(dir, current(s => { defer({ scope_review: review })(s);s.quality.facts.mn.importance = 'immaterial'; }), 'deferred');
  const doc = rendered(t, build(file, path.join(dir, 'deferred.html'))).document;
  assert.match(doc.querySelector('#rep').textContent, /해자 대상 사업 검토 · 국내 법인 별도 재무제표 · 자료 미공시/);
  assert.doesNotMatch(doc.querySelector('#verr').textContent, /중요하지 않다고/);
});

test('접는 상자는 값을 바꾸지 않고, 영향 표와 안전마진에는 읽는 법이 붙는다', t => {
  const boxed = blocks => current(s => { s.sections[4].blocks.push({ fold: blocks }); });
  const plain = evaluate(VE, current());
  const fold = boxed({ title: '근거 표 자세히', blocks: [{ p: '접힌 문단입니다.' }, { table: { head: ['항목', '값'], rows: [['가', '1']] } }] });
  const folded = evaluate(VE, fold);
  assert.equal(folded.status, plain.status);
  near(folded.base, plain.base);
  near(folded.weighted, plain.weighted);
  blocked(boxed({ blocks: [{ p: '제목이 없습니다.' }] }), 'SECTION_FOLD');
  blocked(boxed({ title: '빈 상자', blocks: [] }), 'SECTION_FOLD');
  blocked(boxed({ title: '겹친 상자', blocks: [{ fold: { title: '안쪽', blocks: [{ p: '안쪽 문단입니다.' }] } }] }), 'SECTION_FOLD');
  blocked(boxed({ title: '차트', blocks: [{ chart: { type: 'bar' } }] }), 'SECTION_FOLD');

  const dir = directory(t);
  const file = write(dir, fold, 'fold');
  const doc = rendered(t, build(file, path.join(dir, 'fold.html'))).document;
  const box = doc.querySelector('#rep details.fd');
  assert.equal(box.open, false);
  assert.equal(box.querySelector('summary').textContent, '근거 표 자세히');
  assert.match(box.textContent, /접힌 문단입니다/);
  assert.equal(box.querySelectorAll('table tr').length, 2);
  const all = run('render', file, '--reader').stdout, top = run('render', file, '--reader', '--folded').stdout;
  assert.match(all, /접힌 문단입니다/);
  assert.doesNotMatch(top, /접힌 문단입니다/);
  assert.match(top, /\[접힘: 근거 표 자세히\]/);
  const checked = run('check', file).stdout;
  assert.match(checked, /접는 상자 안의 글자/);

  const impact = doc.querySelector('#factImpacts');
  assert.match(impact.querySelector('p').textContent, /주당가치를 가장 크게 움직이는 입력은 .+\([+-][\d.]+%, [+-][\d.]+%\)/);
  const cells = [...impact.querySelector('table').querySelectorAll('tr')][1].querySelectorAll('td');
  assert.equal(cells.length, 6);
  assert.match(cells[2].textContent, /^-?[\d,.]+%$/);
  assert.match(cells[3].textContent, /^-?[\d,.]+%\s→\s[\d,]+원 \([+-][\d.]+%\)$/);
  assert.match(cells[4].textContent, /^-?[\d,.]+%\s→\s[\d,]+원 \([+-][\d.]+%\)$/);
  // 카드 전체가 접혀 있고, 그 안의 지분가치 표도 따로 접혀 있다. 위쪽 링크를 누르면 바깥 상자만 열린다.
  const outer = impact.querySelector(':scope > details.fd'), inner = outer.querySelector('details.fd');
  assert.equal(impact.children.length, 1);
  assert.equal(outer.open, false);
  assert.equal(outer.querySelector('summary').textContent, '발행 가정의 영향');
  assert.equal(inner.open, false);
  assert.equal(inner.querySelector('summary').textContent, '지분가치로 보기');
  assert.match(top, /\[접힘: 발행 가정의 영향\]/);
  doc.querySelector('a[href="#factImpacts"]').click();
  assert.equal(outer.open, true);
  assert.equal(inner.open, false);
  assert.match(doc.querySelector('#mosG').textContent, /1 − 현재가 ÷ 가치/);
  assert.match(doc.querySelector('#vG').textContent, /가치 ÷ 현재가 − 1/);
  assert.match(doc.querySelector('#mosN').textContent, /가치 ÷ 현재가 − 1.*아래쪽 절반의 평균이 중앙값보다/);
});

test('T18: 현행 문서와 자리표시자의 산출 조건 일치', () => {
  const read = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
  const guide = read('docs/가이드라인.md');
  const schema = read('docs/SCHEMA.md');
  const instructions = read('AGENTS.md');
  assert.match(schema, /\{\{mos_basis\}\}.*\{\{mos_comparison\}\}/);
  for (const doc of [guide, read('docs/DESIGN.md'), read('docs/가이드라인_참고.md')]) {
    assert.match(doc, /모형 기반 안전마진 기준/);
  }
  assert.match(guide, /모든 전체 보고서에서 각 상태의 확률과 확률가중 주당가치를 산출한다/);
  assert.doesNotMatch(guide, /확률을 전부 생략|간격의 절반|0과 "\(미확인\)"/);
  assert.doesNotMatch(instructions, /개발명세서_Phase1|개선_Backlog/);
});

test('평가 시점을 지난 주가 기준일: 지난 일수만큼 가치를 늘리고 날짜가 어긋나면 막는다', () => {
  const at = (day, days, edit) => current(s => { s.meta.price_date = day; s.inputs.계산.find(r => r[0] === 'days')[2] = days; edit?.(s); });
  const base = evaluate(VE, at('2025-12-31', 0)), roll = evaluate(VE, at('2026-01-04', -4));
  assert.notEqual(roll.status, 'BLOCK', JSON.stringify(roll.issues.filter(i => i.severity === 'BLOCK')));
  near(roll.base, base.base * Math.pow(1 + base.r.coe, 4 / 365));
  near(roll.r.vcY, base.r.vcY);
  assert.ok(roll.issues.some(i => i.rule === 'VALUATION_DATE' && i.severity === 'WARN'));
  assert.ok(!base.issues.some(i => i.rule === 'VALUATION_DATE'));
  assert.notEqual(evaluate(VE, at('2026-03-31', -90)).status, 'BLOCK');
  assert.notEqual(evaluate(VE, at(new Date('2026-01-04T00:00:00Z'), -4)).status, 'BLOCK');
  assert.notEqual(evaluate(VE, at('2026-01-04', -1, s => { s.meta.valuation_date = '2026-01-03'; })).status, 'BLOCK');
  blocked(at('2026-04-01', -91), 'VALUATION_DATE');
  blocked(at('2026-01-05', -4), 'VALUATION_DATE');
  blocked(at(undefined, -4), 'VALUATION_DATE');
});

// 견본을 최근 12개월 방식으로 바꾼다. 2025년 9월 말까지의 매출 100 = 96 + 76 − 72
const ltm = edit => current(s => {
  Object.assign(s.meta, { valuation_basis: 'ltm', price_date: '2025-11-28' });
  s.analysis.ltm = { end: '2025-09-30', rev: [96, 76, 72], op: [9.5, 7.6, 7.1], ref: 'A01' };
  s.inputs.계산 = s.inputs.계산.filter(r => r[0] !== 'days');
  s.bridge.rows = s.bridge.rows.filter(r => r[0] !== 'q4');
  delete s.quality.facts.days; delete s.quality.facts.q4;
  edit?.(s);
});
const rule = (c, r) => c.issues.filter(i => i.rule === r).map(i => i.severity);

test('최근 12개월 방식: 할인 일수 없이 같은 식으로 계산하고 연차로 표시한다', () => {
  const s = ltm(), c = evaluate(VE, s), base = evaluate(VE, current());
  assert.notEqual(c.status, 'BLOCK', JSON.stringify(c.issues.filter(i => i.severity === 'BLOCK')));
  near(c.base, base.base);
  near(c.r.vc, c.r.vcY);
  assert.deepEqual([1, 2, 10].map(n => VE.yearCell(s, n)), ['1년차 (2025.10~2026.9)', '2년차 (2026.10~2027.9)', '10년차 (2034.10~2035.9)']);
  assert.equal(VE.yearCell(current(), 1), 2026);
  near(VE.ltmSum(s, 'op'), 10);
  near(VE.ltmSum(ltm(x => { x.analysis.ltm.rev = [90, 76, 72]; Object.assign(x.analysis.ltm, { adjust: [6, 0.6], reason: '인수 전 실적' }); }), 'rev'), 100);
  // 사업보고서 기준이면 연간 값 하나이고 1년차는 1월부터 센다
  const annual = ltm(x => { x.meta.price_date = '2026-04-10'; x.analysis.ltm = { end: '2025-12-31', rev: [100], op: [10], ref: 'A01' }; }), year = evaluate(VE, annual);
  assert.notEqual(year.status, 'BLOCK');
  assert.equal(VE.yearCell(annual, 1), '1년차 (2026.1~2026.12)');
  assert.deepEqual(rule(year, 'LTM_STALE'), []);
});

test('최근 12개월 방식: 어긋난 입력은 막고 지난 정기보고서는 알린다', () => {
  blocked(ltm(s => { s.inputs.계산.push(['days', '일수', 0, '일', 1, 'A01']); }), 'LTM_BASIS');
  blocked(ltm(s => { s.bridge.rows.push(['q4', '4분기 현금', 5, 1, 'A01']); }), 'LTM_BASIS');
  blocked(ltm(s => { s.meta.valuation_date = '2025-12-31'; }), 'LTM_BASIS');
  blocked(ltm(s => { delete s.analysis.ltm; }), 'LTM_BASIS');
  blocked(ltm(s => { s.analysis.ltm.rev = [96, 76, 70]; }), 'LTM_BASIS');
  blocked(ltm(s => { s.analysis.ltm.rev = [96, 4]; }), 'LTM_BASIS');
  blocked(ltm(s => { s.analysis.ltm.rev = [90, 76, 72]; s.analysis.ltm.adjust = [6, 0.6]; }), 'LTM_BASIS');
  blocked(ltm(s => { s.analysis.ltm.end = '2025-09-29'; }), 'LTM_BASIS');
  blocked(ltm(s => { s.meta.price_date = '2025-09-29'; }), 'LTM_BASIS');
  blocked(ltm(s => { s.meta.price_date = '2026-04-20'; }), 'LTM_BASIS');
  blocked(ltm(s => { s.meta.base_year = 2024; }), 'LTM_BASIS');
  blocked(ltm(s => { s.template_version = 1.8; s.inputs.계산.push(['days', '일수', 0, '일', 1, 'A01']); }), 'VALUATION_BASIS');
  blocked(current(s => { s.meta.valuation_basis = 'LTM'; }), 'VALUATION_BASIS');
  blocked(current(s => { s.analysis.ltm = { end: '2025-09-30' }; }), 'VALUATION_BASIS');
  assert.deepEqual(rule(evaluate(VE, ltm(s => { s.meta.price_date = '2026-03-31'; })), 'LTM_STALE'), []);
  assert.deepEqual(rule(evaluate(VE, ltm(s => { s.meta.price_date = '2026-04-01'; })), 'LTM_STALE'), ['WARN']);
});

test('최근 12개월 방식: 빌드한 화면에 연차와 평가 시점을 보인다', t => {
  const dir = directory(t), doc = rendered(t, build(write(dir, ltm(), 'ltm'), path.join(dir, 'ltm.html'))).document;
  doc.querySelectorAll('script, style').forEach(x => x.remove());
  const text = doc.body.textContent;
  assert.match(text, /평가 시점은 주가 기준일 · 출발 실적 최근 12개월\(2024\.10~2025\.9\)/);
  assert.match(text, /1년차 \(2025\.10~2026\.9\)/);
  assert.match(text, /10년차 매출 .*최근 12개월의 100%/);
  assert.doesNotMatch(text, /평가 시점 기준 가치|일 할인 전|NaN|undefined/);
  const out = run('check', write(dir, ltm(), 'ltm')).stdout;
  assert.match(out, /가정 1년차~5년차: 1년차 /);
  assert.doesNotMatch(out, /는 뺐습니다|NaN|undefined/);
});

test('평가 시점의 작성자용 경고는 검사 명령에만 나오고 독자 화면에는 나오지 않는다', t => {
  const dir = directory(t);
  const cases = { VALUATION_BASIS: current(s => { s.meta.written = '2026-12-30'; }), LTM_STALE: ltm(s => { s.meta.price_date = '2026-04-01'; }),
    VALUATION_DATE: current(s => { s.meta.price_date = '2026-01-04'; s.inputs.계산.find(r => r[0] === 'days')[2] = -4; }) };
  for (const [name, spec] of Object.entries(cases)) {
    const file = write(dir, spec, name), message = evaluate(VE, spec).issues.find(i => i.rule === name).message;
    assert.ok(run('check', file).stdout.includes(name));
    const doc = rendered(t, build(file, path.join(dir, name + '.html'))).document;
    assert.ok(!doc.getElementById('verr').textContent.includes(message));
    assert.ok(doc.getElementById('rep').textContent.length > 500);
  }
});

test('평가 시점의 방식을 빠뜨린 새 전체 보고서는 경고한다', () => {
  const at = (written, basis, version) => evaluate(VE, current(s => {
    s.meta.written = written;
    if (basis) s.meta.valuation_basis = basis;
    if (version) s.template_version = version;
  }));
  const c = at('2026-12-30');
  assert.deepEqual(rule(c, 'VALUATION_BASIS'), ['WARN']);
  assert.notEqual(c.status, 'BLOCK');
  assert.equal(c.base, at('2026-12-29').base);
  assert.deepEqual(rule(at('2026-12-29'), 'VALUATION_BASIS'), []);
  assert.deepEqual(rule(at('2026-12-30', 'year_end'), 'VALUATION_BASIS'), []);
  assert.deepEqual(rule(at('2026-12-30', null, 1.8), 'VALUATION_BASIS'), []);
  assert.deepEqual(rule(evaluate(VE, ltm(s => { s.meta.written = '2026-12-30'; })), 'VALUATION_BASIS'), []);
  assert.deepEqual(rule(evaluate(VE, current(s => { brief(s); s.meta.written = '2026-12-30'; })), 'VALUATION_BASIS'), []);
});
