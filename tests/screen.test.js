// 선별 도구(tools/screen.js) 검사. 가짜 회사를 담은 임시 DB로 1단계 지표와 2단계 가치를 손계산과 대조한다.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { ROOT, loadEngine } = require('../tools/lib');
const S = require('../tools/screen');

const { VE } = loadEngine();
const EOK = 1e8;
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), a + ' ≠ ' + b);
// 기준일을 주지 않으면 2,000종목 이상의 시세가 든 날을 찾으므로, 가짜 DB에서는 날짜를 준다.
const OPT = { ...S.DEFAULTS, erp: 4.8, year: 2026, date: '2026-12-09' };

// 수집기 DB에서 이 도구가 읽는 표와 열만 만든다.
function makeDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`create table companies(stock_code text, name_kr text, market text, industry text, main_products text, fiscal_month integer, is_active integer);
    create table company_flags(stock_code text, flag_type text, released_date text);
    create table prices_daily(stock_code text, trade_date text, market_cap integer, shares_outstanding integer);
    create table key_financials(stock_code text, bsns_year integer, reprt_code text, fs_div text, sj_div text, account_nm text, amount integer, amount_acc integer, term text);
    create table financials(stock_code text, bsns_year integer, reprt_code text, fs_div text, sj_div text, account_id text, account_nm text, amount integer, ord integer);`);
  const key = db.prepare('insert into key_financials values(?,?,?,?,?,?,?,?,?)');
  const company = (code, name, industry, cap, shares, o = {}) => {
    db.prepare('insert into companies values(?,?,?,?,?,?,1)').run(code, name, 'KOSDAQ', industry, o.products || null, 12);
    db.prepare('insert into prices_daily values(?,?,?,?)').run(code, '2026-12-09', cap * EOK, shares);
    if (o.flag) db.prepare('insert into company_flags values(?,?,null)').run(code, o.flag);
  };
  // 사업보고서 손익(억원)과 재무상태. 분기는 [3개월 값, 누적 값]으로 넣는다.
  const fy = (code, y, rev, op, bs, fsd = 'CFS') => {
    key.run(code, y, '11011', fsd, 'IS', '매출액', rev * EOK, null, 'thstrm');
    key.run(code, y, '11011', fsd, 'IS', '영업이익', op * EOK, null, 'thstrm');
    for (const [n, v] of Object.entries(bs || {})) key.run(code, y, '11011', fsd, 'BS', n, v * EOK, null, 'thstrm');
  };
  const q3 = (code, y, rev, op, bs, fsd = 'CFS') => {
    key.run(code, y, '11014', fsd, 'IS', '매출액', rev[0] * EOK, rev[1] * EOK, 'thstrm');
    key.run(code, y, '11014', fsd, 'IS', '영업이익', op[0] * EOK, op[1] * EOK, 'thstrm');
    for (const [n, v] of Object.entries(bs || {})) key.run(code, y, '11014', fsd, 'BS', n, v * EOK, null, 'thstrm');
  };
  // A: 통과. 최근 12개월 매출 1,000 + 900 − 750 = 1,150, 영업이익 150 + 135 − 110 = 175
  company('000001', '가상제조', '기타 화학제품 제조업', 1000, 10_000_000);
  fy('000001', 2023, 1000, 100); fy('000001', 2024, 1000, 120);
  fy('000001', 2025, 1000, 150, { 유동자산: 700, 부채총계: 350, 자산총계: 1500, 자본총계: 1150 });
  q3('000001', 2025, [250, 750], [40, 110]);
  q3('000001', 2026, [300, 900], [45, 135], { 유동자산: 800, 부채총계: 300, 자산총계: 1600, 자본총계: 1300 });
  // B: 금융업이라 제외
  company('000002', '가상캐피탈', '기타 금융업', 500, 5_000_000);
  fy('000002', 2023, 100, 50); fy('000002', 2024, 100, 50); fy('000002', 2025, 100, 50, { 유동자산: 100, 부채총계: 50 });
  // C: 최근 5년에 영업적자가 있어 탈락
  company('000003', '가상적자', '전자부품 제조업', 300, 3_000_000);
  fy('000003', 2023, 500, -20); fy('000003', 2024, 500, 80); fy('000003', 2025, 500, 100, { 유동자산: 300, 부채총계: 100 });
  // D: 관리종목이라 제외
  company('000004', '가상관리', '전자부품 제조업', 100, 1_000_000, { flag: '관리종목' });
  fy('000004', 2023, 500, 80); fy('000004', 2024, 500, 80); fy('000004', 2025, 500, 100, { 유동자산: 300, 부채총계: 100 });
  // E: 부채가 유동자산보다 많다. 분기 자료가 없어 사업보고서 값을 쓴다. 별도 재무제표만 있다
  company('000005', '가상부채', '자동차 신품 부품 제조업', 400, 4_000_000);
  fy('000005', 2023, 2000, 300, null, 'OFS'); fy('000005', 2024, 2000, 300, null, 'OFS');
  fy('000005', 2025, 2000, 360, { 유동자산: 600, 부채총계: 1400, 자산총계: 2000, 자본총계: 600 }, 'OFS');
  // F~H: 지주회사(종목명, 업종)와 광고업이라 제외. I: 업종 이름에는 없고 주요 제품에만 타이어가 있다
  company('000006', '가상홀딩스', '기타 화학제품 제조업', 500, 5_000_000);
  company('000007', '가상본부', '회사 본부 및 경영 컨설팅 서비스업', 500, 5_000_000);
  company('000008', '가상광고', '광고업', 500, 5_000_000);
  company('000009', '가상고무', '고무제품 제조업', 400, 4_000_000, { products: '타이어 제조' });
  for (const c of ['000006', '000007', '000008', '000009']) {
    fy(c, 2023, 1000, 100); fy(c, 2024, 1000, 100); fy(c, 2025, 1000, 100, { 유동자산: 300, 부채총계: 100, 자산총계: 900, 자본총계: 800 });
  }
  // A의 재무상태표 본문. 합계 행(기타유동금융자산 100)과 그 내역(단기금융상품 100)이 함께 온다
  const bs = db.prepare('insert into financials values(?,?,?,?,?,?,?,?,?)');
  [['ifrs-full_Assets', '자산총계', 1600], ['ifrs-full_CurrentAssets', '유동자산', 800], ['ifrs-full_CashAndCashEquivalents', '현금및현금성자산', 200],
    ['ifrs-full_OtherCurrentFinancialAssets', '기타유동금융자산', 100], ['ifrs-full_ShorttermDepositsNotClassifiedAsCashEquivalents', '단기금융상품', 100],
    ['ifrs-full_TradeAndOtherCurrentReceivables', '매출채권 및 기타채권', 300], ['ifrs-full_NoncurrentAssets', '비유동자산', 800],
    ['dart_LongTermDepositsNotClassifiedAsCashEquivalents', '장기금융상품', 40], ['ifrs-full_PropertyPlantAndEquipment', '유형자산', 700],
    ['ifrs-full_Equity', '자본총계', 1300], ['ifrs-full_NoncontrollingInterests', '비지배지분', 30],
    ['ifrs-full_CurrentLiabilities', '유동부채', 200], ['ifrs-full_ShorttermBorrowings', '단기차입금', 50], ['ifrs-full_CurrentLeaseLiabilities', '리스부채', 10],
    ['ifrs-full_Liabilities', '부채총계', 300], ['ifrs-full_NoncurrentLiabilities', '비유동부채', 100],
    ['ifrs-full_NoncurrentRecognisedLiabilitiesDefinedBenefitPlan', '순확정급여부채', 20], ['dart_PresentValueOfDefinedBenefitObligation', '확정급여채무의현재가치', 60]]
    .forEach(([id, nm, v], i) => bs.run('000001', 2026, '11014', 'CFS', 'BS', id, nm, v * EOK, i + 1));
  db.close();
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-'));
const file = path.join(tmp, 'kvalue.db');
makeDb(file);
const result = () => { const db = new DatabaseSync(file, { readOnly: true }); try { return S.screen(db, VE, OPT); } finally { db.close(); } };

test('1단계: 제외와 통과, 지표가 손계산과 같다', () => {
  const r = result();
  assert.equal(r.date, '2026-12-09');
  assert.deepEqual(r.excluded, { 금융업: 1, 지주회사: 2, 광고업: 1, '지정 업종': 0, 관리종목: 1 });
  assert.deepEqual(r.pass.map(x => x.code), ['000001', '000009', '000005']);
  const a = r.pass[0];
  assert.equal(a.asof, '2026Q3');
  near(a.rev, 1150 * EOK);
  near(a.ttmMargin, 175 / 1150);
  near(a.normal, (0.10 + 0.12 + 0.15) / 3);      // 평균 12.33% < 최근 12개월 15.22%
  near(a.worst, 0.10);
  // 기업가치 = 1,000 − (800 − 300) ÷ 2 = 750, 세후영업이익 = 1,150 × 12.33% × (1 − 27.5%)
  near(a.yield, 1150 * (0.37 / 3) * 0.725 / 750 * 100);
  near(a.cagr, 0);
  assert.deepEqual(a.notes, ['이력 5년 미만']);
});

test('1단계: --exclude는 업종 이름과 주요 제품을 함께 본다', () => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const r = S.screen(db, VE, { ...OPT, exclude: /자동차|타이어/ });
    assert.equal(r.excluded['지정 업종'], 2);      // 가상부채(업종), 가상고무(주요 제품)
    assert.deepEqual(r.pass.map(x => x.code), ['000001']);
  } finally { db.close(); }
  // --exclude-industry는 업종 이름만 본다. 주요 제품에만 타이어가 든 가상고무는 남는다
  const db2 = new DatabaseSync(file, { readOnly: true });
  try {
    const r = S.screen(db2, VE, { ...OPT, excludeIndustry: /자동차|타이어/ });
    assert.equal(r.excluded['지정 업종'], 1);
    assert.deepEqual(r.pass.map(x => x.code), ['000001', '000009']);
  } finally { db2.close(); }
  assert.ok(S.parseArgs(['--exclude-industry', '건설업', '--erp', '4.81']).o.excludeIndustry.test('건물 건설업'));
  assert.ok(S.parseArgs(['--exclude', '자동차', '--erp', '4.81']).o.exclude.test('자동차 신품 부품 제조업'));
  assert.throws(() => S.parseArgs(['--exclude']), /정규식/);
});

test('1단계: 부채가 더 많으면 순부채를 모두 더하고, 분기가 없으면 사업보고서 값을 쓴다', () => {
  const e = result().pass.find(x => x.code === '000005');
  assert.equal(e.asof, '2025FY');
  assert.equal(e.fs, 'OFS');
  near(e.normal, (0.15 + 0.15 + 0.18) / 3);
  // 기업가치 = 400 + (1,400 − 600) = 1,200
  near(e.yield, 2000 * 0.16 * 0.725 / (400 + 800) * 100);
  assert.ok(e.notes.includes('분기 실적 없음') && e.notes.includes('이력 5년 미만'));
  assert.equal(e.need, '본문 없음');
});

test('1단계: 영업적자가 있으면 수익률이 높아도 탈락한다', () => {
  const db = new DatabaseSync(file, { readOnly: true });
  const { prices, companies } = S.loadUniverse(db, '2026-12-09'), key = S.loadKey(db);
  const c = S.stage1(companies.get('000003'), key.get('000003'), prices.get('000003'), OPT);
  db.close();
  assert.equal(c.losses, 1);
  assert.ok(c.yield > OPT.minYield);
  assert.equal(c.pass, false);
});

test('2단계: 재무상태표 분류에서 합계 행과 채무의 현재가치를 두 번 세지 않는다', () => {
  const db = new DatabaseSync(file, { readOnly: true });
  const b = S.classifyBS(S.latestBS(db, '000001').rows);
  db.close();
  near(b.cash, 300 * EOK);       // 현금 200 + 단기금융상품 100 (기타유동금융자산 100은 합계 행)
  near(b.longterm, 40 * EOK);
  near(b.debt, 60 * EOK);
  near(b.pension, 20 * EOK);
  near(b.nci, 30 * EOK);
  near(b.equity, 1300 * EOK);
  // 금액이 같은 별개 계정은 합계로 보지 않는다. 묶음 계정("차입금(사채 포함)")만 내역의 합과 같을 때 뺀다
  const row = (id, nm, v, i) => ({ ord: i, account_id: id, account_nm: nm, amount: v * EOK });
  const d = S.classifyBS([row('ifrs-full_CurrentLiabilities', '유동부채', 300, 1), row('ifrs-full_ShorttermBorrowings', '단기차입금', 50, 2),
    row('ifrs-full_NoncurrentLiabilities', '비유동부채', 200, 3), row('ifrs-full_LongtermBorrowings', '장기차입금(사채 포함)', 120, 4),
    row('dart_LongTermBorrowingsGross', '장기차입금', 50, 5), row('ifrs-full_NoncurrentPortionOfNoncurrentBondsIssued', '사채', 70, 6)]);
  near(d.debt, 170 * EOK);       // 단기차입금 50 + 장기차입금 50 + 사채 70
});

test('2단계: 비관·기본 가치가 엔진 밖에서 다시 계산한 값과 같다', () => {
  const a = result().pass[0], w = (OPT.rf + OPT.erp) / 100, t = OPT.tax / 100, shares = 10_000_000;
  // 비관: 성장이 0이면 세후영업이익이 해마다 같아 영업가치는 세후영업이익 ÷ 자본비용이다
  const bridge = 300 - 60 - 20 - 30, nopat = 1150 * 0.10 * (1 - t);
  near(a.v.bear, (nopat / w + bridge) * EOK / shares, 1e-9);
  near(a.v.bearAll, (nopat / w + bridge + 40) * EOK / shares, 1e-9);
  near(a.v.bearPx, a.v.bear / 10000, 1e-12);
  // 기본: 성장률 0%(과거 매출이 그대로), 이익률은 1년차 15.22%에서 5년차 12.33%로 내려간다
  let pv = 0;
  for (let y = 1; y <= 10; y++) {
    const m = y <= 5 ? 175 / 1150 + (0.37 / 3 - 175 / 1150) * (y - 1) / 4 : 0.37 / 3;
    pv += 1150 * m * (1 - t) / Math.pow(1 + w, y);
  }
  pv += 1150 * (0.37 / 3) * (1 - t) / w / Math.pow(1 + w, 10);
  near(a.v.base, (pv + bridge) * EOK / shares, 1e-9);
  near(a.v.netCash, 240 / 1000);
});

test('명령줄: CSV를 쓰고, 본문이 필요한 종목 코드를 낸다', () => {
  const out = path.join(tmp, 'out.csv');
  const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'tools', 'screen.js'), '--db', file, '--erp', '4.8', '--date', '2026-12-09', '--exclude', '타이어', ...args], { encoding: 'utf8' });
  const r = run('--out', out);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /지정 업종\(타이어\) 1, 관리종목 1/);
  assert.match(r.stdout, /1단계 통과 2개사/);
  const lines = fs.readFileSync(out, 'utf8').trim().split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^1,000001,가상제조,/);
  assert.match(lines[2], /본문 없음/);
  const codes = run('--codes');
  assert.equal(codes.stdout, '000005\n');
  const bad = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'screen.js'), '--db', file, '--erp', '4.8'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /전 종목 시세가 든 날이 수집기에 없습니다/);
});
