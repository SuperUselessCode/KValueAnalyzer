// 선별 도구(tools/screen.js) 검사. 가짜 회사를 담은 임시 DB로 1단계 지표와 2단계 가치를 손계산과 대조한다.
// 해자 지표 선별(--moat)은 따로 만든 임시 DB로 넘은 해, 업종 기준, 등급을 손계산과 대조한다.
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
function open(file) {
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
  return { db, company, fy, q3, bs: db.prepare('insert into financials values(?,?,?,?,?,?,?,?,?)') };
}

function makeDb(file) {
  const { db, company, fy, q3, bs } = open(file);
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

test('2단계: 비금융자산은 금융자산이 아니고, 차입금 계정이 없으면 금융부채를 이자부부채로 본다', () => {
  const row = (id, nm, v, i) => ({ ord: i, account_id: id, account_nm: nm, amount: v * EOK });
  // 한국가스공사 모양: 차입금을 '유동금융부채'·'비유동금융부채'로만 적고, 선급금을 '비금융자산'으로 적는다
  const g = S.classifyBS([row('ifrs-full_CurrentAssets', '유동자산', 600, 1), row('ifrs-full_CashAndCashEquivalents', '현금및현금성자산', 90, 2),
    row('ifrs-full_OtherCurrentAssets', '유동비금융자산', 400, 3), row('ifrs-full_OtherCurrentFinancialAssets', '유동금융자산', 50, 4),
    row('ifrs-full_NoncurrentAssets', '비유동자산', 2000, 5), row('ifrs-full_OtherNoncurrentAssets', '기타 비유동 비금융자산', 1200, 6),
    row('ifrs-full_OtherNoncurrentFinancialAssets', '비유동금융자산', 70, 7),
    row('ifrs-full_CurrentLiabilities', '유동부채', 2100, 8), row('ifrs-full_OtherCurrentFinancialLiabilities', '유동금융부채', 1700, 9),
    row('ifrs-full_OtherCurrentLiabilities', '유동비금융부채', 20, 10),
    row('ifrs-full_NoncurrentLiabilities', '비유동부채', 2500, 11), row('ifrs-full_OtherNoncurrentFinancialLiabilities', '비유동금융부채', 2100, 12)]);
  near(g.cash, 140 * EOK);       // 현금 90 + 유동금융자산 50. 유동비금융자산 400은 세지 않는다
  near(g.longterm, 70 * EOK);    // 비유동금융자산 70. 비금융자산 1,200은 세지 않는다
  near(g.debt, 3800 * EOK);      // 유동금융부채 1,700 + 비유동금융부채 2,100
  // 차입금 계정이 따로 있으면 금융부채는 세지 않는다 (차입금을 묶은 합계일 수 있고, 기타금융부채는 미지급금·보증금이 섞인다)
  const h = S.classifyBS([row('ifrs-full_CurrentLiabilities', '유동부채', 500, 1), row('ifrs-full_ShorttermBorrowings', '단기차입금', 50, 2),
    row('ifrs-full_OtherCurrentFinancialLiabilities', '유동금융부채', 300, 3), row('ifrs-full_OtherCurrentFinancialLiabilities', '기타유동금융부채', 40, 4)]);
  near(h.debt, 50 * EOK);
  // 금융부채가 '기타'뿐이면 이자부부채로 보지 않는다
  const k = S.classifyBS([row('ifrs-full_CurrentLiabilities', '유동부채', 500, 1), row('ifrs-full_OtherCurrentFinancialLiabilities', '기타유동금융부채', 40, 2)]);
  near(k.debt, 0);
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

// ── 해자 지표 선별 ──────────────────────────────────────────────────────────────────────
// 자본비용 8.3%, 세율 27.5%. 매출은 따로 적지 않으면 해마다 1,000억원이다.
// 주요계정의 재무상태(K)는 자본 1,000, 부채총계 300, 유동자산 500 → 어림 투하자본 1,000 − (500 − 300) ÷ 2 = 900.
// 본문(B)은 자본 1,000 + 차입금 100 − 현금 300 − 장기금융상품 50 = 750.
function makeMoatDb(file) {
  const { db, company, fy, bs } = open(file);
  const K = { 유동자산: 500, 부채총계: 300, 자산총계: 1300, 자본총계: 1000 }, B = { eq: 1000, debt: 100, cash: 300, lt: 50 };
  const add = (code, name, industry, ops, o = {}) => {
    company(code, name, industry, 1000, 10_000_000);
    const first = 2025 - ops.length + 1;
    ops.forEach((op, i) => fy(code, first + i, o.revs ? o.revs[i] : 1000, op, o.key || K));
    for (const [y, b] of Object.entries(o.bodies || {})) {
      [['ifrs-full_Assets', '자산총계', 0], ['ifrs-full_CurrentAssets', '유동자산', b.cash + 200], ['ifrs-full_CashAndCashEquivalents', '현금및현금성자산', b.cash],
        ['ifrs-full_NoncurrentAssets', '비유동자산', 0], ['dart_LongTermDepositsNotClassifiedAsCashEquivalents', '장기금융상품', b.lt || 0],
        ['ifrs-full_Equity', '자본총계', b.eq], ['ifrs-full_CurrentLiabilities', '유동부채', 0], ['ifrs-full_ShorttermBorrowings', '단기차입금', b.debt || 0]]
        .forEach(([id, nm, v], i) => bs.run(code, +y, '11011', b.fs || 'CFS', 'BS', id, nm, v * EOK, i + 1));
    }
  };
  const six = b => Object.fromEntries([2020, 2021, 2022, 2023, 2024, 2025].map(y => [y, typeof b === 'function' ? b(y) : b]));
  // 가상업 6개사의 5년 평균 이익률 2, 3, 4, 5, 8, 20% → 상위 25% 자리는 5 + (8 − 5) × 0.75 = 7.25%
  add('100001', '가상해자', '가상업', [200, 200, 200, 200, 200], { bodies: six(B) });           // 145 ÷ 750 = 19.3% → 5/5, A
  add('100002', '가상저마진', '가상업', [50, 50, 50, 50, 50]);                                   // 5% < 7.25% → 업종 기준 미달
  add('100003', '가상어림미달', '가상업', [150, 150, 30, 30, 40]);                               // 8%. 본문이 없고 어림으로 넘은 해 2/5
  add('100004', '가상필러1', '가상업', [20, 20, 20, 20, 20]);
  add('100005', '가상필러2', '가상업', [30, 30, 30, 30, 30]);
  add('100006', '가상필러3', '가상업', [40, 40, 40, 40, 40]);
  // 가상혼합업은 4개사여서 업종 비교를 건너뛴다
  add('100011', '가상혼합', '가상혼합업', [-10, 220, 220, 220, 220, 220, 220], { bodies: six(B) }); // 2019년은 본문이 없고 적자 → B
  add('100012', '가상무본문', '가상혼합업', [300, 300, 300, 150, 150]);                          // 어림 5/5 → 본문 필요
  add('100013', '가상탈락', '가상혼합업', [200, 200, 200, 200, 180],                              // 2024·2025년 말 투하자본이 3,000으로 늘어 3/5
    { revs: [1000, 1000, 1000, 1000, 900], bodies: six(y => y >= 2024 ? { eq: 3000, cash: 0 } : { eq: 1000, cash: 0 }) });
  add('100014', '가상오르막', '가상혼합업', [20, 20, 20, 20, 20, 200, 200, 200, 200, 200], { bodies: six(B) }); // 10년 가운데 5년만 넘는다
  // 가상현금업 3개사
  add('100021', '가상현금', '가상현금업', [60, 60, 60, 60, 60],                                   // 어림 43.5 ÷ 600 = 7.25% → 0/5, 본문 43.5 ÷ 300 = 14.5% → 5/5
    { key: { 유동자산: 900, 부채총계: 100, 자산총계: 1100, 자본총계: 1000 }, bodies: six({ eq: 1000, cash: 700 }) });
  add('100022', '가상순현금', '가상현금업', [50, 50, 50, 50, 50],                                 // 현금 600이 자본 500보다 많다
    { key: { 유동자산: 700, 부채총계: 100, 자산총계: 600, 자본총계: 500 }, bodies: six({ eq: 500, cash: 600 }) });
  add('100023', '가상적자', '가상현금업', [-10, 200, 200, 200, 200]);
  // 가상상장업 2개사. 가상신규상장은 2021년 말 이전의 본문이 없고, 가상별도본문은 2022년까지 별도 본문만 있다 (손익은 모두 연결)
  add('100031', '가상신규상장', '가상상장업', [200, 200, 200, 200, 200], { bodies: Object.fromEntries([2022, 2023, 2024, 2025].map(y => [y, B])) });
  add('100032', '가상별도본문', '가상상장업', [200, 200, 200, 200, 200], { bodies: six(y => y <= 2022 ? { ...B, fs: 'OFS' } : B) });
  add('100033', '가상본문부족', '가상상장업', [200, 200, 200, 200, 200], { bodies: { 2023: B, 2024: B, 2025: B } });
  db.close();
}
const moatFile = path.join(tmp, 'moat.db');
makeMoatDb(moatFile);
const moat = (opt = {}) => { const db = new DatabaseSync(moatFile, { readOnly: true }); try { return S.moatScreen(db, VE, { ...OPT, ...opt }); } finally { db.close(); } };

test('해자 선별: 분위수는 (n − 1) × p 자리를 직선으로 잇는다', () => {
  near(S.quantile([20, 2, 8, 3, 5, 4], 0.75), 7.25);
  near(S.quantile([1, 2, 3, 4, 5], 0.75), 4);
  near(S.roughIc({ eq: 1000, tl: 300, ca: 500 }), 900);
  near(S.roughIc({ eq: 600, tl: 1400, ca: 600 }), 1400);   // 부채가 더 많으면 차이를 모두 더한다
  assert.equal(S.roughIc({ eq: 1000, tl: 300 }), null);
});

test('해자 선별: 등급과 탈락 사유가 손계산과 같다', () => {
  const r = moat(), g = Object.fromEntries(r.pass.map(x => [x.code, x.grade]));
  assert.deepEqual(g, { '100001': 'A', '100021': 'A', '100022': 'A', '100032': 'A', '100011': 'B', '100031': 'B', '100012': '본문 필요', '100033': '본문 필요',
    '100014': '탈락(넓혀 확인)', '100013': '탈락(5년)' });
  assert.deepEqual(r.pass.map(x => x.grade), ['A', 'A', 'A', 'A', 'B', 'B', '본문 필요', '본문 필요', '탈락(넓혀 확인)', '탈락(5년)']);
  assert.equal(r.computed, 16);
  assert.equal(r.basic, 11);                               // 16 − 업종 기준 미달 4 − 영업적자 1
  assert.equal(r.dropped.get('100002'), '업종 기준 미달');
  assert.equal(r.dropped.get('100004'), '업종 기준 미달');
  assert.equal(r.dropped.get('100003'), '본문 없음, 어림 2/5');
  assert.equal(r.dropped.get('100023'), '영업적자');
  // 본문이 없는 회사를 올리는 어림 햇수를 낮추면 가상어림미달이 본문 필요로 올라온다
  assert.equal(moat({ roughYears: 2 }).pass.find(x => x.code === '100003').grade, '본문 필요');
  // 업종 기준을 중앙값으로 낮추면 (4 + 5) ÷ 2 = 4.5% 이상인 가상저마진이 남는다. 어림 36.25 ÷ 900 = 4.0%여서 본문 계산 대상에는 못 오른다
  assert.equal(moat({ peerPct: 50 }).dropped.get('100002'), '본문 없음, 어림 0/5');
});

test('해자 선별: 넘은 해, 업종 기준, 초과이익', () => {
  const by = Object.fromEntries(moat().pass.map(x => [x.code, x])), a = by['100001'], m = a.moat;
  near(m.margin5, 0.20);
  near(m.peer, 0.0725);
  assert.equal(m.peerN, 6);
  assert.equal(m.roughYears, 5);
  assert.equal(m.years5, 5);
  assert.deepEqual([m.confirmYears, m.confirmN, m.confirmRough], [5, 5, 0]);
  near(m.roicLast, 200 * 0.725 / 750 * 100);
  near(m.excess5, 5 * (145 - 0.083 * 750) * EOK);
  assert.deepEqual(a.notes, ['이익률 최고치', '분기 실적 없음', '이력 10년 미만']);
  // 본문이 있으면 어림값이 모자라도 본문으로 센다
  const c = by['100021'].moat;
  assert.deepEqual([c.roughYears, c.years5], [0, 5]);
  near(c.roicLast, 60 * 0.725 / 300 * 100);
  assert.equal(c.peer, null);
  assert.ok(by['100021'].notes.includes('업종 비교 생략'));
  // 투하자본이 0 이하면 이익이 나는 해를 넘은 해로 센다
  const n = by['100022'];
  assert.equal(n.moat.years5, 5);
  assert.equal(n.moat.roicLast, Infinity);
  assert.ok(n.notes.includes('투하자본 0 이하'));
});

test('해자 선별: 넓혀 확인과 본문이 모자란 회사', () => {
  const by = Object.fromEntries(moat().pass.map(x => [x.code, x]));
  // 가상혼합: 2019년은 본문이 없어 어림으로 세고(적자여서 못 넘는다), 10년에 적자 1년은 허용한다
  const b = by['100011'].moat;
  assert.deepEqual([b.years5, b.confirmYears, b.confirmN, b.confirmRough, b.loss10], [5, 6, 7, 1, 1]);
  // 가상오르막: 2020년은 본문으로(14.5 ÷ 750 = 1.9%), 2016~2019년은 어림으로 못 넘어 10년 가운데 5년이다. 절반을 넘지 못한다
  const u = by['100014'].moat;
  assert.deepEqual([u.years5, u.confirmYears, u.confirmN, u.confirmRough], [5, 5, 10, 4]);
  assert.ok(!by['100014'].notes.includes('이력 10년 미만'));
  // 가상탈락: 평균 투하자본 1,000 · 1,000 · 1,000 · 2,000 · 3,000 → 145 ÷ 2,000 = 7.25%와 130.5 ÷ 3,000 = 4.35%는 못 넘는다
  const f = by['100013'];
  assert.equal(f.moat.years5, 3);
  near(f.moat.yearly[3].ic, 2000 * EOK);
  assert.ok(f.notes.includes('매출 역성장'));
  // 가상무본문: 최근 12개월 이익률 15%가 5년 평균 24%의 70%(16.8%)에 못 미친다
  const w = by['100012'];
  assert.equal(w.need, '사업연도 말 본문 0/5년');
  assert.equal(w.moat.years5, undefined);
  assert.ok(w.notes.includes('이익률 하락'));
  // 가상신규상장: 2021년은 본문이 없어 어림으로 센다(145 ÷ 900 = 16.1%). 본문 4년이면 등급을 매기되 B다
  const s = by['100031'].moat;
  assert.deepEqual([s.bodyYears, s.years5, s.confirmYears, s.confirmN, s.confirmRough], [4, 5, 5, 5, 1]);
  near(s.excess5, (145 - 0.083 * 900 + 4 * (145 - 0.083 * 750)) * EOK);
  // 가상별도본문: 연결 본문이 없는 해는 별도 본문으로 센다
  const o = by['100032'];
  assert.deepEqual([o.moat.bodyYears, o.moat.years5, o.moat.confirmRough], [5, 5, 0]);
  assert.ok(o.notes.includes('본문 연결·별도 섞임'));
  assert.ok(!by['100001'].notes.includes('본문 연결·별도 섞임'));
  // 가상본문부족: 본문이 3년뿐이면 등급을 매기지 않는다
  assert.equal(by['100033'].need, '사업연도 말 본문 3/5년');
});

test('해자 선별 명령줄: CSV, 본문이 필요한 코드, 기존 보고서 대조', () => {
  const out = path.join(tmp, 'moat.csv');
  const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'tools', 'screen.js'), '--db', moatFile, '--erp', '4.8', '--date', '2026-12-09', '--moat', ...args], { encoding: 'utf8' });
  const r = run('--out', out);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /자본비용 8\.30%.*업종 기준 상위 25%/);
  assert.match(r.stdout, /영업적자와 업종 기준 통과 11개사 · 그중 본문으로 셌거나 본문 계산 대상 10개사/);
  assert.match(r.stdout, /A 4 · B 2 \(어림값 섞임\) · 본문 필요 2 · 탈락\(넓혀 확인\) 1 · 탈락\(5년\) 1/);
  const lines = fs.readFileSync(out, 'utf8').trim().split('\n');
  assert.equal(lines.length, 11);
  assert.match(lines[0], /^순위,등급,코드,종목명/);
  assert.match(lines.find(l => l.includes('가상해자')), /,A,100001,가상해자,KOSDAQ,가상업,1000,10000,2025FY,5,5,5\/5,0,20\.0,7\.[23],6,/);
  assert.match(lines.find(l => l.includes('가상무본문')), /사업연도 말 본문 0\/5년/);
  assert.deepEqual(run('--codes').stdout.trim().split('\n').sort(), ['100012', '100033']);
  // 기존 보고서의 회사는 가짜 DB에 없다. 판단별 집계까지 오류 없이 낸다
  const k = run('--known');
  assert.equal(k.status, 0, k.stderr);
  assert.match(k.stdout, /수집기에 없음/);
  assert.match(k.stdout, /해자 있음 \d+개사: A·B 0/);
  assert.throws(() => S.parseArgs(['--moat', '--peer-pct', '120', '--erp', '4.8']), /0과 100 사이/);
});
