#!/usr/bin/env node
// 전 종목 선별. 수집기 DB만 읽어 "비관 가정에서도 가치가 주가보다 높을 만한 종목"을 추린다.
//   node tools/screen.js                 1단계(전 종목)와 2단계(재무제표 본문이 있는 통과 종목)를 돌려 tmp/에 CSV를 쓴다
//   node tools/screen.js --codes         1단계는 통과했지만 본문이 없어 2단계를 못 돌린 종목 코드만 한 줄씩 낸다
//   node tools/screen.js --known         기존 전체 보고서의 비관 ÷ 주가와 기계적 값을 나란히 낸다
//   node tools/screen.js --moat          해자 세 지표(가이드라인 4.7절)로 추린다. --codes, --known과 함께 쓸 수 있다 (아래 "해자 지표 선별")
//   node tools/screen.js --moat --wide   그 가운데 넓음의 기록 요건(10년 가운데 8년 이상, 업종 상위 자리를 웃돈 해 80% 이상)을 채운 회사만 낸다 (아래 "넓음의 기록 요건")
// 옵션: --db <파일> --date <YYYY-MM-DD> --min-yield <%> --rf <%> --erp <%> --tax <%> --worst-years <n> --top <n> --out <파일>
//       --exclude <정규식>            업종 이름이나 주요 제품이 맞는 회사를 뺀다 (예: --exclude "자동차|타이어")
//       --exclude-industry <정규식>   업종 이름이 맞는 회사만 뺀다 (예: --exclude-industry "건설업|공사업")
//       --peer-pct <0~100>            --moat에서 5년 평균 이익률을 견줄 같은 업종 안의 분위 (기본 75 = 상위 25%)
//       --rough-years <n>             --moat에서 본문이 없는 회사를 본문 계산 대상으로 올리는 어림 햇수 (기본 3)
//       기본값은 수익률 8%, 무위험이자율 3.5%, 한국 주식위험프리미엄(anchors/), 세율 27.5%, 최저 이익률 구간 5년이다
//
// 1단계는 주요계정(key_financials)과 KRX 시세만 쓴다. 2단계는 재무제표 본문(financials)의 재무상태표로 브릿지를 만들고
// template/template.html의 엔진으로 계산한다. 계산 코드를 여기에 따로 두지 않는다.
// 결과는 후보를 추린 것이다. 해자, 일회성 이익, 업종 위험은 보지 않는다 (AGENTS.md "후보 선별").
// --moat도 숫자만 본다. 해자의 원천과 증거, 계열사 거래, 외부 충격의 해는 보지 못한다.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { ROOT, loadEngine, loadSpec } = require('./lib');

const DEFAULT_DB = path.join(ROOT, '..', 'kvalue-collector', 'data', 'db', 'kvalue.db');
const ANCHORS = path.join(ROOT, 'anchors');
// 보고서 코드. 순위는 같은 사업연도 안에서의 앞뒤다.
const REP = { '11013': { rank: 1, label: 'Q1' }, '11012': { rank: 2, label: 'Q2' }, '11014': { rank: 3, label: 'Q3' }, '11011': { rank: 4, label: 'FY' } };
const QUARTERS = ['11014', '11012', '11013'];
const KEY_NAMES = { '매출액': 'rev', '영업이익': 'op', '영업이익(손실)': 'op', '유동자산': 'ca', '자산총계': 'ta', '부채총계': 'tl', '자본총계': 'eq' };
// 금융·보험업과 지주회사는 영업이익과 투하자본의 뜻이 달라 이 모형에 맞지 않는다 (SCHEMA 9장).
// 지주회사는 업종이 "기타 금융업"(금융업으로 빠진다)이거나 "회사 본부"이거나 종목명에 홀딩스·지주가 든 회사다.
// 광고대행사는 광고주에게서 받아 매체에 넘길 돈이 현금에 섞여 순금융자산이 부푼다.
const FINANCIAL = /금융|보험|은행|신탁/, HOLDING_INDUSTRY = /회사 본부/, HOLDING_NAME = /홀딩스|지주/, AD = /광고/;
function exclusion(c, flags, opt) {
  if (FINANCIAL.test(c.industry)) return '금융업';
  if (HOLDING_INDUSTRY.test(c.industry) || HOLDING_NAME.test(c.name)) return '지주회사';
  if (AD.test(c.industry)) return '광고업';
  if (opt.exclude && (opt.exclude.test(c.industry) || opt.exclude.test(c.products))) return '지정 업종';
  if (opt.excludeIndustry && opt.excludeIndustry.test(c.industry)) return '지정 업종';
  if (flags?.has('관리종목')) return '관리종목';
  return null;
}
const num = x => typeof x === 'number' && Number.isFinite(x);
const UNIT = 1e8; // 엔진에는 억원으로 넣는다

// 무위험이자율은 저장소에 원자료가 없어 기본값을 둔다. 주가 기준일의 10년 국고채 수익률로 바꿔 넣는다.
const DEFAULTS = { rf: 3.5, tax: 27.5, minYield: 8, worstYears: 5, top: 40, peerPct: 75, roughYears: 3 };

function koreaErp() {
  const files = (fs.existsSync(ANCHORS) ? fs.readdirSync(ANCHORS) : []).filter(f => /^country_risk_\d{4}-\d{2}\.json$/.test(f)).sort();
  if (!files.length) return null;
  const j = JSON.parse(fs.readFileSync(path.join(ANCHORS, files[files.length - 1]), 'utf8'));
  const v = j.countries?.Korea?.total_erp;
  return num(v) ? { value: Math.round(v * 10000) / 100, source: j.meta?.name + ' · ' + files[files.length - 1] } : null;
}

function openDb(file) {
  if (!fs.existsSync(file)) throw new Error('수집기 DB를 찾지 못했습니다: ' + file + ' (--db로 경로를 주세요)');
  return new DatabaseSync(file, { readOnly: true });
}

// 주가 기준일. 주지 않으면 시가총액이 2,000종목 이상 들어 있는 가장 최근 날이다.
function snapshotDate(db, date) {
  if (date) {
    const n = db.prepare('select count(*) c from prices_daily where trade_date=? and market_cap>0').get(date).c;
    if (!n) throw new Error(date + '의 KRX 시세가 수집기에 없습니다. 수집기에서 collect snapshot --date로 받으세요.');
    return date;
  }
  const r = db.prepare('select trade_date d from prices_daily where market_cap>0 group by 1 having count(*)>=2000 order by 1 desc limit 1').get();
  if (!r) throw new Error('전 종목 시세가 든 날이 수집기에 없습니다. 수집기에서 collect snapshot으로 받으세요.');
  return r.d;
}

function loadUniverse(db, date) {
  const prices = new Map();
  for (const r of db.prepare('select stock_code c,cast(market_cap as real) m,cast(shares_outstanding as real) s from prices_daily where trade_date=? and market_cap>0 and shares_outstanding>0').all(date))
    prices.set(r.c, { cap: r.m, shares: r.s, px: r.m / r.s });
  const companies = new Map();
  for (const r of db.prepare('select stock_code c,name_kr n,market m,industry i,main_products p,fiscal_month f from companies where is_active=1').all())
    companies.set(r.c, { code: r.c, name: r.n, market: r.m, industry: r.i || '', products: r.p || '', fiscalMonth: r.f });
  const flags = new Map();
  for (const r of db.prepare('select stock_code c,flag_type t from company_flags where released_date is null').all()) {
    if (!flags.has(r.c)) flags.set(r.c, new Set());
    flags.get(r.c).add(r.t);
  }
  return { prices, companies, flags };
}

// 금액은 정수 범위를 넘는 값이 있어(조 단위 원) 실수로 읽는다.
// 주요계정을 종목 → "연도|보고서|연결구분" → {rev, op, ca, ta, tl, eq}로 읽는다. 금액은 원이다.
// 분기 손익은 연초부터의 누적값을 쓴다. 같은 자리에 비교 표시 값과 당기 값이 함께 있으면 당기 값이 남는다.
function loadKey(db) {
  const out = new Map();
  const names = Object.keys(KEY_NAMES).map(() => '?').join(',');
  const rows = db.prepare(`select stock_code c,bsns_year y,reprt_code r,fs_div f,sj_div j,account_nm a,cast(amount as real) v,cast(amount_acc as real) acc
    from key_financials where account_nm in (${names})
    order by case term when 'thstrm' then 2 when 'frmtrm' then 1 else 0 end`).all(...Object.keys(KEY_NAMES));
  for (const r of rows) {
    if (!REP[r.r]) continue;
    const v = r.j === 'IS' && r.r !== '11011' && r.acc !== null ? r.acc : r.v;
    if (v === null) continue;
    if (!out.has(r.c)) out.set(r.c, new Map());
    const m = out.get(r.c), k = r.y + '|' + r.r + '|' + r.f;
    if (!m.has(k)) m.set(k, { year: r.y, rep: r.r, fs: r.f });
    m.get(k)[KEY_NAMES[r.a]] = v;
  }
  return out;
}

const at = (kf, y, rep, fs) => kf.get(y + '|' + rep + '|' + fs);
const income = x => x && x.rev > 0 && num(x.op);
// 그해 사업보고서의 손익. 연결이 있으면 연결, 없으면 별도다.
const annual = (kf, y) => ['CFS', 'OFS'].map(fs => at(kf, y, '11011', fs)).find(income) || null;

// 1단계. 주요계정과 시가총액만으로 정상 세후영업이익 ÷ 기업가치를 구한다.
//   최근 12개월 = 직전 사업연도 + 올해 누적 − 전년 동기 누적 (같은 연결 구분끼리)
//   정상 이익률 = 최근 12개월과 과거 평균(최대 10년) 가운데 낮은 쪽
//   기업가치    = 시가총액 + 순부채(부채총계 − 유동자산). 유동자산이 더 크면 초과분의 절반만 뺀다
function stage1(company, kf, price, opt) {
  const skip = reason => ({ ...company, skip: reason });
  if (!kf) return skip('주요계정 없음');
  if (!price) return skip('시세 없음');
  const years = [...new Set([...kf.values()].filter(x => x.rep === '11011' && income(x)).map(x => x.year))].sort((a, b) => a - b);
  const Y = years[years.length - 1];
  if (!Y || Y < opt.year - 2) return skip('최근 사업보고서 없음');
  const hist = [];
  for (let y = Y - 9; y <= Y; y++) { const a = annual(kf, y); if (a) hist.push(a); }
  if (hist.length < 3) return skip('사업보고서 3개 미만');

  let ttm = null;
  for (const rep of QUARTERS) {
    for (const fs of ['CFS', 'OFS']) {
      const fy = at(kf, Y, '11011', fs), cur = at(kf, Y + 1, rep, fs), prev = at(kf, Y, rep, fs);
      if (income(fy) && cur && prev && num(cur.rev) && num(cur.op) && num(prev.rev) && num(prev.op)) {
        ttm = { rev: fy.rev + cur.rev - prev.rev, op: fy.op + cur.op - prev.op, fs, asof: (Y + 1) + REP[rep].label, bs: cur, year: Y + 1, rep };
        break;
      }
    }
    if (ttm) break;
  }
  const last = hist[hist.length - 1];
  if (!ttm) ttm = { rev: last.rev, op: last.op, fs: last.fs, asof: Y + 'FY', bs: last, year: Y, rep: '11011' };
  if (!(ttm.rev > 0)) return skip('최근 12개월 매출 없음');
  const bs = num(ttm.bs.ca) && num(ttm.bs.tl) ? ttm.bs : last;
  if (!num(bs.ca) || !num(bs.tl)) return skip('재무상태표 없음');

  const margins = hist.map(x => x.op / x.rev), ttmM = ttm.op / ttm.rev;
  const avg = margins.reduce((a, b) => a + b, 0) / margins.length;
  const normal = Math.min(ttmM, avg);
  const worst = Math.min(ttmM, ...margins.slice(-opt.worstYears));
  const losses = hist.slice(-5).filter(x => x.op < 0).length + (ttm.op < 0 ? 1 : 0);
  const net = bs.tl - bs.ca; // 순부채. 음수면 유동자산이 부채총계보다 많다
  const ev = price.cap + (net > 0 ? net : net / 2);
  const nopat = ttm.rev * normal * (1 - opt.tax / 100);
  const yld = ev > 0 ? nopat / ev * 100 : (nopat > 0 ? Infinity : -Infinity);
  // 과거 5년 매출 성장률. 5년이 안 되면 있는 기간으로 구한다.
  const from = hist[Math.max(0, hist.length - 6)], span = last.year - from.year;
  const cagr = span > 0 ? (Math.pow(last.rev / from.rev, 1 / span) - 1) * 100 : 0;
  const prevTa = annual(kf, Y - 1)?.ta, ta = bs.ta;
  const notes = [];
  if (hist.length >= 5 && ttmM >= Math.max(...margins)) notes.push('이익률 최고치');
  if (hist.length < 5) notes.push('이력 5년 미만');
  if (num(ta) && num(prevTa) && prevTa > 0 && ta / prevTa > 1.5) notes.push('자산 급증');
  if (ttm.rep === '11011') notes.push('분기 실적 없음');
  if (company.fiscalMonth && company.fiscalMonth !== 12) notes.push(company.fiscalMonth + '월 결산');
  return { ...company, cap: price.cap, px: price.px, shares: price.shares, baseYear: ttm.year, asof: ttm.asof, period: ttm.year + '|' + ttm.rep,
    fs: ttm.fs, rev: ttm.rev, ttmMargin: ttmM, normal, worst, years: hist.length, losses, cagr, ev, yield: yld,
    equity: bs.eq, pass: yld >= opt.minYield && losses === 0 && normal > 0, notes };
}

// 2단계의 재료. 재무제표 본문의 재무상태표 행을 금융자산, 이자부부채, 순확정급여부채, 비지배지분으로 가른다.
// 행은 표시 순서대로 오고 묶음 머리(유동자산, 비유동자산, 유동부채, 비유동부채)가 딸린 행보다 앞에 온다.
// 합계 행과 그 내역 행이 함께 오는 회사가 있다. 묶음 계정으로 보이는 행(기타금융자산, "차입금(사채 포함)" 등)이
// 같은 갈래 안에서 이어지는 행들의 합과 같으면 합계로 보고 뺀다. 묶음 계정이 아닌 행은 금액이 우연히 같아도 빼지 않는다
// (단기차입금 50억 원과 장기차입금 50억 원처럼 금액이 같은 별개 계정이 있다).
const AGGREGATE_ID = /_(Other(Current|Noncurrent)Financial(Assets|Liabilities)|(Current|Noncurrent)FinancialAssets|Borrowings|LongtermBorrowings|Current\w+And\w+)$/;
const aggregate = x => AGGREGATE_ID.test(x[3] || '') || /기타|포함|합계/.test(x[1] || '');
function dropTotals(list) {
  const same = (a, b) => Math.abs(a - b) <= Math.max(1, Math.abs(a) * 1e-9), drop = new Set();
  list.forEach((x, i) => {
    if (!aggregate(x)) return;
    for (const step of [1, -1]) {
      let sum = 0;
      for (let j = i + step; j >= 0 && j < list.length && !drop.has(j); j += step) {
        sum += list[j][2];
        if (same(sum, x[2])) { drop.add(i); return; }
      }
    }
  });
  return list.filter((x, i) => !drop.has(i));
}
function classifyBS(rows) {
  const o = { cash: 0, debt: 0, pension: 0, nci: 0, longterm: 0, equity: null, current: null, used: [] };
  const HEAD = { 'ifrs-full_CurrentAssets': 'CA', 'ifrs-full_NoncurrentAssets': 'NCA', 'ifrs-full_CurrentLiabilities': 'CL',
    'ifrs-full_NoncurrentLiabilities': 'NCL', 'ifrs-full_Assets': 'A', 'ifrs-full_Liabilities': 'L', 'ifrs-full_Equity': 'EQ', 'ifrs-full_EquityAndLiabilities': null };
  let sec = null;
  const add = (kind, r) => o.used.push([kind, r.account_nm, r.amount, r.account_id]);
  for (const r of [...rows].sort((a, b) => a.ord - b.ord)) {
    const id = r.account_id || '', nm = String(r.account_nm || '').replace(/\s/g, ''), v = r.amount;
    if (id in HEAD) {
      sec = HEAD[id];
      if (id === 'ifrs-full_Equity') o.equity = v;
      if (id === 'ifrs-full_CurrentAssets') o.current = v;
      continue;
    }
    if (!num(v) || v === 0) continue;
    if (/NoncontrollingInterests/.test(id) || nm === '비지배지분') { if (!o.used.some(u => u[0] === 'nci')) add('nci', r); continue; }
    if (/Derivative|Lease.*Receivable|FinanceLeaseReceivable/.test(id) || /파생|리스채권|매출채권/.test(nm)) continue;
    if (sec === 'EQ' || /자본변동|잉여금|자본금|평가손익/.test(nm)) continue; // 자본 항목
    const idNon = /Noncurrent|NonCurrent|LongTerm|Longterm/.test(id), idCur = /Current|Shortterm|ShortTerm/.test(id) && !idNon;
    const asset = sec === 'CA' || sec === 'NCA' || sec === 'A', liab = sec === 'CL' || sec === 'NCL' || sec === 'L';
    if (asset || sec === null) {
      if (/CashAndCashEquivalents/.test(id) || nm.includes('현금및현금성자산')) { add('cash', r); continue; }
      // '비금융자산'(선급금, 선급비용 등)은 이름에 금융자산이 들어 있어도 금융자산이 아니다.
      const fin = !nm.includes('비금융') && (/FinancialAssets?|Deposits|FairValueFinancialAsset/.test(id) || /금융자산|금융상품|금융기관예치금|단기투자/.test(nm));
      const hold = /InvestmentProperty|InvestmentsIn(Associates|Subsidiaries)|InvestmentAccountedForUsingEquityMethod/.test(id) || /투자부동산|관계기업|공동기업|지분법/.test(nm);
      if (hold && asset) { add('longterm', r); continue; }
      if (fin && asset) { add(sec === 'NCA' || (sec !== 'CA' && idNon) ? 'longterm' : (sec === 'CA' || idCur ? 'cash' : 'longterm'), r); continue; }
    }
    if (liab) {
      if (/Borrowings|LoansReceived|Bonds|LeaseLiabilit|Debenture/.test(id) || /차입금|차입부채|사채|리스부채/.test(nm)) { add('debt', r); continue; }
      // 차입금을 따로 적지 않고 '유동금융부채'·'비유동금융부채'로만 적는 회사가 있다 (한국가스공사). 아래에서 차입금 계정이 하나도 없을 때만 쓴다.
      if (/^(유동|비유동|단기|장기)?금융부채$/.test(nm)) { add('fdebt', r); continue; }
      // 확정급여채무의 현재가치(사외적립자산을 빼기 전)는 내역이어서 세지 않는다.
      if (/PresentValueOfDefinedBenefitObligation/.test(id) || /확정급여채무/.test(nm)) continue;
      if (/DefinedBenefit|PostemploymentBenefitObligations/.test(id) || /확정급여부채|퇴직급여(충당)?부채|퇴직급여채무/.test(nm)) { add('pension', r); continue; }
    }
  }
  const kept = [];
  for (const kind of ['cash', 'longterm', 'debt', 'pension', 'nci']) for (const u of dropTotals(o.used.filter(x => x[0] === kind))) { o[kind] += u[2]; kept.push(u); }
  if (!kept.some(u => u[0] === 'debt')) for (const u of dropTotals(o.used.filter(x => x[0] === 'fdebt'))) { o.debt += u[2]; kept.push(['debt', u[1], u[2], u[3]]); }
  o.used = kept;
  return o;
}

// 종목의 가장 최근 재무상태표 본문. 연결이 있으면 연결을 쓴다.
function latestBS(db, code) {
  const periods = db.prepare("select distinct bsns_year y,reprt_code r,fs_div f from financials where stock_code=? and sj_div='BS'").all(code)
    .filter(x => REP[x.r]).sort((a, b) => b.y - a.y || REP[b.r].rank - REP[a.r].rank || (a.f === 'CFS' ? -1 : 1));
  if (!periods.length) return null;
  const p = periods[0];
  const rows = db.prepare("select ord,account_id,account_nm,cast(amount as real) amount from financials where stock_code=? and bsns_year=? and reprt_code=? and fs_div=? and sj_div='BS'").all(code, p.y, p.r, p.f);
  return { period: p.y + '|' + p.r, fs: p.f, rows };
}

// 2단계. 규칙으로 정한 입력을 엔진에 넣어 비관·기본 주당가치를 구한다.
//   비관: 성장률 0%, 이익률은 최근 5년(--worst-years) 연간 최저와 최근 12개월 가운데 낮은 쪽
//   기본: 정상 이익률, 성장률은 과거 5년 매출 성장률과 무위험이자율 가운데 낮은 쪽(0 미만이면 0)
//   공통: 베타 1, 안정기 투하자본이익률 = 자본비용 (해자 없음 가정), 세율은 한계세율
function stage2(VE, s, bs, opt) {
  const b = classifyBS(bs.rows), notes = [];
  if (num(b.current) && b.cash > b.current * 1.001) { b.cash = b.current; notes.push('금융자산 계정 중복 의심'); }
  const equity = num(b.equity) ? b.equity : s.equity;
  const ic = (num(equity) ? equity : 0) + b.debt + b.pension - b.cash - b.longterm;
  const s2c = ic > 0 ? Math.min(5, Math.max(0.3, s.rev / ic)) : 5;
  const coc = opt.rf + opt.erp, g = Math.min(opt.rf, Math.max(0, s.cagr));
  const spec = { template_version: VE.VER, meta: { base_year: s.baseYear, unit: '억원' }, model: { explicit_years: 1, cyclical: false },
    bridge: { rows: [['nc', '순금융자산', 0, 1], ['pen', '순확정급여부채', 0, -1], ['mi', '비지배지분', 0, -1]] } };
  const common = { rev0: s.rev / UNIT, s2c, tax: opt.tax, taxT: opt.tax, ic0: Math.max(ic, 1) / UNIT, rf: opt.rf, erp: opt.erp, beta: 1, betaT: 1,
    roc: coc, sc: s.shares / 1e6, px: s.px, days: 0, nc: (b.cash - b.debt) / UNIT, pen: b.pension / UNIT, mi: b.nci / UNIT };
  const bearP = { ...common, g1: 0, gr: 0, gT: 0, m1: s.worst * 100, mn: s.worst * 100 };
  const baseP = { ...common, g1: g, gr: g, gT: g, m1: s.ttmMargin * 100, mn: s.normal * 100 };
  const run = p => { const r = VE.engine(spec, p); return r ? r.vc : NaN; };
  const bear = run(bearP), base = run(baseP), bearAll = run({ ...bearP, nc: bearP.nc + b.longterm / UNIT });
  if (b.longterm / s.cap >= 0.3) notes.push('장기 금융자산·투자자산 큼');
  if ((b.cash - b.debt) / s.cap >= 2) notes.push('순금융자산이 시총의 2배 이상 (금융 자회사 연결 의심)');
  if (bs.period !== s.period) notes.push('본문 기준 ' + bs.period.replace('|', ' ') + ' (손익은 ' + s.asof + ')');
  return { bear, base, bearAll, bearPx: bear / s.px, basePx: base / s.px, bearAllPx: bearAll / s.px,
    netCash: (b.cash - b.debt) / s.cap, longterm: b.longterm / s.cap, s2c, bs: b, notes };
}

// 본문이 손익 기준 시점보다 오래됐으면 새로 받아야 한다.
const older = (a, b) => { const [ay, ar] = a.split('|'), [by, br] = b.split('|'); return +ay < +by || (+ay === +by && REP[ar].rank < REP[br].rank); };

function screen(db, VE, opt) {
  const date = snapshotDate(db, opt.date), o = { ...opt, year: +date.slice(0, 4) };
  const { prices, companies, flags } = loadUniverse(db, date), key = loadKey(db);
  const rows = [], excluded = { 금융업: 0, 지주회사: 0, 광고업: 0, '지정 업종': 0, 관리종목: 0 };
  for (const c of companies.values()) {
    const f = flags.get(c.code), why = exclusion(c, f, o);
    if (why) { excluded[why]++; continue; }
    const r = stage1(c, key.get(c.code), prices.get(c.code), o);
    if (!r.skip) for (const t of ['거래정지', '투자주의환기', '불성실공시']) if (f?.has(t)) r.notes.push(t);
    rows.push(r);
  }
  const done = rows.filter(r => !r.skip), pass = done.filter(r => r.pass);
  for (const r of pass) {
    const bs = latestBS(db, r.code);
    if (!bs || older(bs.period, r.period)) { r.need = bs ? '본문이 오래됨' : '본문 없음'; continue; }
    r.v = stage2(VE, r, bs, o);
    r.notes.push(...r.v.notes);
  }
  pass.sort((a, b) => (b.v ? 1 : 0) - (a.v ? 1 : 0) || (a.v ? b.v.bearPx - a.v.bearPx : b.yield - a.yield));
  return { date, opt: o, total: companies.size, excluded, skipped: rows.filter(r => r.skip), computed: done.length, pass };
}

// 기존 전체 보고서와의 대조. 회사마다 가장 최근에 쓴 전체 보고서의 가장 낮은 시나리오 가치 ÷ 그 보고서의 주가를 쓴다.
function knownReports(VE) {
  const dir = path.join(ROOT, 'reports'), out = new Map();
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.yaml'))) {
    const s = loadSpec(path.join(dir, f)).spec;
    if (!s || s.stage === 'brief' || !Array.isArray(s.scenarios)) continue;
    const code = /[0-9][0-9A-Z]{5}/.exec(String(s.meta?.code || ''))?.[0];
    if (!code) continue;
    let ratio;
    try { const p = VE.flat(s), sv = VE.scen(s, p); ratio = Math.min(...Object.values(sv)) / p.px; } catch (e) { continue; }
    if (!num(ratio)) continue;
    const written = String(s.meta?.written || '');
    if (!out.has(code) || written >= out.get(code).written) out.set(code, { code, name: s.meta?.company, written, ratio, file: f });
  }
  return out;
}

function compareKnown(db, VE, opt) {
  const date = snapshotDate(db, opt.date), o = { ...opt, year: +date.slice(0, 4) };
  const { prices, companies } = loadUniverse(db, date), key = loadKey(db);
  const rows = [];
  for (const k of knownReports(VE).values()) {
    const c = companies.get(k.code) || { code: k.code, name: k.name, industry: '' };
    const r = stage1(c, key.get(k.code), prices.get(k.code), o), bs = r.skip ? null : latestBS(db, k.code);
    rows.push({ ...k, s: r, v: bs && !older(bs.period, r.period) ? stage2(VE, r, bs, o) : null });
  }
  return { date, opt: o, rows: rows.sort((a, b) => b.ratio - a.ratio) };
}

// ── 해자 지표 선별 (--moat) ──────────────────────────────────────────────────────────────
// 가이드라인 4.7절의 세 지표(자본비용을 넘은 햇수, 평균 영업이익률, 영업적자 햇수)를 기계적으로 센다.
//   1단계(주요계정): 최근 5년과 최근 12개월에 영업적자가 없고 10년에 1년 이하,
//                    5년 평균 영업이익률이 같은 업종의 기준 분위(--peer-pct) 이상.
//                    최근 5년 가운데 사업연도 말 본문이 4년에 못 미치는 회사는 어림 투하자본으로 넘은 해가 --rough-years 이상일 때만 본문 계산 대상에 올린다.
//   2단계(재무제표 본문): 영업 투하자본 = 자본 + 이자부부채 − 현금·금융자산 − 장기 금융자산·투자자산 (classifyBS의 분류 그대로).
//                    그해 평균 투하자본으로 나눠 넘은 해를 다시 세고(5년 가운데 4년 이상), 있는 연도 전부(최대 10년)로 넓혀 확인한다.
//                    본문이 없는 해는 어림값으로 센다. 최근 5년 가운데 본문이 4년 이상 있어야 등급을 매긴다(상장 전 연도는 본문을 받을 수 없다).
//                    손익은 연결인데 그해 본문이 별도뿐이면(연결을 처음 낸 해의 앞 연도) 별도 본문을 쓴다.
// 가이드라인과 다른 점: 자본비용은 전 종목이 같고(베타 1), 동종 기업은 수집기의 업종 분류로 갈음하며, 외부 충격의 해를 빼지 않는다.
const MIN_PEERS = 5;
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
// 분위수. 작은 순서로 세운 값의 (n − 1) × p 자리를 직선으로 잇는다.
function quantile(values, p) {
  const s = [...values].sort((a, b) => a - b), pos = (s.length - 1) * p, lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
// 투하자본이 0 이하면(금융자산이 자본과 차입을 넘는다) 이익이 나는 해를 넘은 해로 센다.
const exceeds = (nopat, ic, coc) => ic > 0 ? nopat / ic * 100 > coc : nopat > 0;
// 주요계정으로 어림한 투하자본. 1단계의 기업가치와 같은 규칙이다: 부채총계가 유동자산보다 많으면 그 차이를 더하고, 유동자산이 더 많으면 초과분의 절반만 뺀다.
function roughIc(x) {
  if (!x || !num(x.eq) || !num(x.tl) || !num(x.ca)) return null;
  const net = x.tl - x.ca;
  return x.eq + (net > 0 ? net : net / 2);
}
const average = (end, start) => end === null ? null : (start === null ? end : (end + start) / 2);

function moat1(company, kf, price, opt) {
  const s = stage1(company, kf, price, opt);
  if (s.skip) return s;
  // 1단계와 같은 방법으로 최근 10개 사업연도를 모은다
  const Y = Math.max(...[...kf.values()].filter(x => x.rep === '11011' && income(x)).map(x => x.year)), hist = [];
  for (let y = Y - 9; y <= Y; y++) { const a = annual(kf, y); if (a) hist.push(a); }
  if (hist.length < 5) return { ...company, skip: '사업보고서 5개 미만' };
  const keep = 1 - opt.tax / 100, coc = opt.rf + opt.erp;
  const yearly = hist.map(x => {
    const prev = at(kf, x.year - 1, '11011', x.fs), nopat = x.op * keep, ic = average(roughIc(x), roughIc(prev));
    return { year: x.year, fs: x.fs, op: x.op, rev: x.rev, margin: x.op / x.rev, nopat, roughIc: ic, rough: ic === null ? null : exceeds(nopat, ic, coc), ic: null, over: null };
  });
  const last5 = yearly.slice(-5);
  const m = { yearly, margin5: mean(last5.map(x => x.margin)), roughYears: last5.filter(x => x.rough).length, loss5: s.losses,
    loss10: yearly.filter(x => x.op < 0).length + (s.ttmMargin < 0 ? 1 : 0), peer: null, peerN: 0 };
  const notes = s.notes.filter(n => n !== '이력 5년 미만');
  if (yearly.length < 10) notes.push('이력 10년 미만');
  if (new Set(last5.map(x => x.fs)).size > 1) notes.push('연결·별도 섞임');
  if (last5[4].year - last5[0].year > 4) notes.push('빠진 사업연도 있음');
  if (s.ttmMargin < m.margin5 * 0.7) notes.push('이익률 하락');
  if (s.cagr < 0) notes.push('매출 역성장');
  return { ...s, notes, moat: m };
}

// 본문으로 넘은 해를 다시 센다. icOf(연도, 연결구분)은 그해 말의 투하자본이며 본문이 없으면 null이다.
function moat2(r, icOf, opt) {
  const m = r.moat, coc = opt.rf + opt.erp;
  for (const x of m.yearly) {
    x.ic = average(icOf(x.year, x.fs), icOf(x.year - 1, x.fs));
    x.over = x.ic === null ? null : exceeds(x.nopat, x.ic, coc);
  }
  const last5 = m.yearly.slice(-5);
  m.bodyYears = last5.filter(x => x.over !== null).length;
  return m.bodyYears >= 4;
}
function grade(r, opt) {
  const m = r.moat, coc = opt.rf + opt.erp, last5 = m.yearly.slice(-5), n = m.yearly.length;
  // 본문이 없는 해는 어림값으로 센다
  const over = x => x.over === null ? x.rough : x.over, ic = x => x.ic === null ? x.roughIc : x.ic;
  m.years5 = last5.filter(over).length;
  m.excess5 = last5.reduce((a, x) => ic(x) === null ? a : a + x.nopat - coc / 100 * ic(x), 0);
  const last = last5[4];
  m.roicLast = ic(last) === null ? null : ic(last) > 0 ? last.nopat / ic(last) * 100 : (last.nopat > 0 ? Infinity : -Infinity);
  m.confirmRough = m.yearly.filter(x => x.over === null).length;
  m.confirmYears = m.yearly.filter(over).length;
  m.confirmN = n;
  if (last5.some(x => x.ic !== null && x.ic <= 0)) r.notes.push('투하자본 0 이하');
  if (m.years5 < 4) return '탈락(5년)';
  if (!(m.confirmYears > n / 2 && m.loss10 < 2)) return '탈락(넓혀 확인)';
  return m.confirmRough === 0 ? 'A' : 'B';
}

// ── 넓음의 기록 요건 (--moat --wide) ─────────────────────────────────────────────────────
// 가이드라인 4.7절의 넓음 다섯 요건 가운데 숫자로 셀 수 있는 둘만 센다.
//   기록 ①: 사업연도 10개가 모두 있고, 넘은 해가 8년 이상이며, 10년과 최근 12개월에 영업적자가 없다.
//   기록 ②: 영업이익률이 그해 같은 업종 회사들(자기 제외, 5곳 이상)의 상위 자리(--peer-pct, 기본 상위 25%)를 웃돈 해가 견준 해의 80% 이상이고
//           견준 해가 5년 이상이다. 중앙값은 거의 거르지 못해(해자 지표가 이미 5년 평균의 상위 25%를 요구한다) 칸으로만 보인다.
// 방향 신호 셋은 판정에 쓰지 않고 칸으로만 보인다. 음수가 둘 이상이면 "약화"로 읽는다.
//   이익률 변화    = 최근 3년 평균 이익률 − 그 앞 연도 평균
//   업종 격차 변화 = (이익률 − 업종 중앙값)의 최근 3년 평균 − 그 앞 연도 평균
//   매출 몫 변화   = 최근 연도와 5년 전에 모두 매출이 있는 같은 업종 회사들의 매출 합에서 차지한 몫의 차이
// 가이드라인과 다른 점: 동종 기준은 회사가 적은 경쟁사의 평균이 아니라 업종 분류의 상위 자리다(이익률이 −수백%인 회사가 평균을 끌어내린다).
// 원천의 증거, 실제 점유율, 반증은 보지 못한다. "충족"은 해자 판단이 아니다.
const WIDE = { years: 10, over: 8, peerSpan: 5, peerShare: 0.8, recent: 3, shareSpan: 5 };
// 업종별·연도별로 계산 대상 회사의 이익률과 매출을 모은다.
function industryYears(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!r.industry) continue;
    if (!by.has(r.industry)) by.set(r.industry, new Map());
    const years = by.get(r.industry);
    for (const x of r.moat.yearly) { if (!years.has(x.year)) years.set(x.year, []); years.get(x.year).push({ code: r.code, margin: x.margin, rev: x.rev }); }
  }
  return by;
}
// 최근 몇 해의 평균에서 그 앞 연도의 평균을 뺀다. 최근 값이 하나라도 비었거나 앞 연도가 그만큼 없으면 구하지 않는다.
function recentChange(values, recent = WIDE.recent) {
  const tail = values.slice(-recent), head = values.slice(0, -recent).filter(v => v !== null);
  return tail.length === recent && tail.every(v => v !== null) && head.length >= recent ? mean(tail) - mean(head) : null;
}
function wideRecord(r, years, opt) {
  const m = r.moat, w = { compared: 0, above: 0, aboveTop: 0, gap: null, dMargin: null, dGap: null, dShare: null, signals: 0, weak: 0, record: '', needBody: false };
  const gaps = m.yearly.map(x => {
    const peers = (years?.get(x.year) || []).filter(p => p.code !== r.code).map(p => p.margin);
    if (peers.length < MIN_PEERS) return null;
    const mid = quantile(peers, 0.5);
    w.compared++;
    if (x.margin > mid) w.above++;
    if (x.margin > quantile(peers, opt.peerPct / 100)) w.aboveTop++;
    return x.margin - mid;
  });
  const seen = gaps.filter(v => v !== null);
  if (seen.length) w.gap = mean(seen);
  w.dMargin = recentChange(m.yearly.map(x => x.margin));
  w.dGap = recentChange(gaps);
  const last = m.yearly[m.yearly.length - 1], then = m.yearly.find(x => x.year === last.year - WIDE.shareSpan);
  if (then) {
    const before = new Map((years?.get(then.year) || []).map(p => [p.code, p.rev])), both = (years?.get(last.year) || []).filter(p => before.has(p.code));
    if (both.length > MIN_PEERS) w.dShare = last.rev / both.reduce((a, p) => a + p.rev, 0) - then.rev / both.reduce((a, p) => a + before.get(p.code), 0);
  }
  const signals = [w.dMargin, w.dGap, w.dShare].filter(v => v !== null);
  w.signals = signals.length; w.weak = signals.filter(v => v < 0).length;
  m.wide = w;
  if (!num(m.confirmYears)) return w;                      // 본문이 모자라 등급을 매기지 못한 회사
  const peerOk = w.compared >= WIDE.peerSpan && w.aboveTop / w.compared >= WIDE.peerShare;
  if (m.yearly.length < WIDE.years) w.record = '이력 부족';
  else if (m.loss10 > 0 || m.confirmYears < WIDE.over || !(r.grade === 'A' || r.grade === 'B')) w.record = '미달';
  else if (w.compared < WIDE.peerSpan) w.record = '업종 비교 불가';
  else w.record = peerOk ? '충족' : '미달';
  // 어림값으로 센 해가 모두 넘은 해로 바뀌면 8년이 되는 회사. 어림값은 현금이 많은 회사의 넘은 해를 적게 센다.
  w.needBody = m.yearly.length >= WIDE.years && m.loss10 === 0 && peerOk && m.confirmYears < WIDE.over && r.grade !== '탈락(5년)'
    && m.yearly.filter(x => x.over === true).length + m.confirmRough >= WIDE.over;
  return w;
}
// 넓음 기록을 충족한 회사만 남겨 업종 상위 자리를 웃돈 해의 비율, 업종과의 평균 격차 순으로 세운다.
function wideRows(result) {
  return result.pass.filter(r => r.moat.wide?.record === '충족')
    .sort((a, b) => b.moat.wide.aboveTop / b.moat.wide.compared - a.moat.wide.aboveTop / a.moat.wide.compared || b.moat.wide.gap - a.moat.wide.gap);
}

const GRADE_ORDER = { A: 0, B: 1, '본문 필요': 2, '탈락(넓혀 확인)': 3, '탈락(5년)': 4 };
function moatScreen(db, VE, opt) {
  const date = snapshotDate(db, opt.date), o = { ...opt, year: +date.slice(0, 4) };
  const { prices, companies, flags } = loadUniverse(db, date), key = loadKey(db);
  const rows = [], excluded = { 금융업: 0, 지주회사: 0, 광고업: 0, '지정 업종': 0, 관리종목: 0 };
  const dropped = new Map(); // 표에 오르지 못한 종목과 그 사유
  for (const c of companies.values()) {
    const f = flags.get(c.code), why = exclusion(c, f, o);
    if (why) { excluded[why]++; dropped.set(c.code, '제외(' + why + ')'); continue; }
    const r = moat1(c, key.get(c.code), prices.get(c.code), o);
    if (r.skip) dropped.set(c.code, r.skip);
    else for (const t of ['거래정지', '투자주의환기', '불성실공시']) if (f?.has(t)) r.notes.push(t);
    rows.push(r);
  }
  const done = rows.filter(r => !r.skip), byIndustry = new Map();
  for (const r of done) { if (!byIndustry.has(r.industry)) byIndustry.set(r.industry, []); byIndustry.get(r.industry).push(r.moat.margin5); }
  const body = db.prepare("select ord,account_id,account_nm,cast(amount as real) amount from financials where stock_code=? and bsns_year=? and reprt_code='11011' and fs_div=? and sj_div='BS'");
  const basic = [];
  for (const r of done) {
    const m = r.moat, peers = r.industry ? byIndustry.get(r.industry) : [];
    m.peerN = peers.length;
    if (peers.length >= MIN_PEERS) m.peer = quantile(peers, o.peerPct / 100); else r.notes.push('업종 비교 생략');
    if (!(m.loss5 === 0 && m.loss10 <= 1)) { dropped.set(r.code, '영업적자'); continue; }
    if (m.peer !== null && m.margin5 < m.peer) { dropped.set(r.code, '업종 기준 미달'); continue; }
    basic.push(r);
  }
  const pass = [];
  for (const r of basic) {
    const kf = key.get(r.code), cache = new Map();
    let mixed = false;
    const read = (y, fsd) => {
      const lines = body.all(r.code, y, fsd), b = lines.length ? classifyBS(lines) : null, eq = b && num(b.equity) ? b.equity : at(kf, y, '11011', fsd)?.eq;
      return b && num(eq) ? eq + b.debt - b.cash - b.longterm : null;
    };
    const icOf = (y, fsd) => {
      const k = y + fsd;
      if (!cache.has(k)) {
        let v = read(y, fsd);
        if (v === null && (v = read(y, fsd === 'CFS' ? 'OFS' : 'CFS')) !== null) mixed = true;
        cache.set(k, v);
      }
      return cache.get(k);
    };
    const enough = moat2(r, icOf, o);
    if (mixed) r.notes.push('본문 연결·별도 섞임');
    if (enough) r.grade = grade(r, o);
    else if (r.moat.roughYears >= o.roughYears) { r.grade = '본문 필요'; r.need = '사업연도 말 본문 ' + r.moat.bodyYears + '/5년'; }
    else { dropped.set(r.code, '본문 없음, 어림 ' + r.moat.roughYears + '/5'); continue; } // 어림으로도 넘은 해가 모자라 본문 계산 대상에 올리지 않는다
    pass.push(r);
    const bs = latestBS(db, r.code); // 가격 칸. 기존 2단계를 그대로 쓴다
    if (bs && !older(bs.period, r.period)) { r.v = stage2(VE, r, bs, o); r.notes.push(...r.v.notes); }
  }
  const years = industryYears(done);
  for (const r of pass) wideRecord(r, years.get(r.industry), o);
  pass.sort((a, b) => GRADE_ORDER[a.grade] - GRADE_ORDER[b.grade] || b.yield - a.yield);
  return { date, opt: o, total: companies.size, excluded, skipped: rows.filter(r => r.skip), computed: done.length, basic: basic.length, pass, dropped };
}

// 기존 보고서의 해자 판단. 회사마다 가장 최근에 쓴 보고서를 쓰고, 같은 날 쓴 보고서의 판단이 다르면 함께 적는다.
function knownMoats() {
  const dir = path.join(ROOT, 'reports'), out = new Map();
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.yaml'))) {
    let s; try { s = loadSpec(path.join(dir, f)).spec; } catch (e) { continue; }
    const code = /[0-9][0-9A-Z]{5}/.exec(String(s?.meta?.code || ''))?.[0], m = s?.analysis?.moat;
    if (!code || !m || !m.judgment) continue;
    const written = String(s.meta?.written || ''), k = out.get(code), j = String(m.judgment);
    const five = !m.years || m.years === 5, e = { code, name: s.meta?.company, written, judgments: [j], roicYears: five && num(m.roic_years) ? m.roic_years : null, excluded: !!m.excluded, file: f };
    if (!k || written > k.written) out.set(code, e);
    else if (written === k.written) { if (!k.judgments.includes(j)) k.judgments.push(j); if (k.roicYears === null) k.roicYears = e.roicYears; }
  }
  return out;
}
function compareKnownMoats(db, VE, opt) {
  const r = moatScreen(db, VE, opt), by = new Map(r.pass.map(x => [x.code, x]));
  const rows = [...knownMoats().values()].map(k => ({ ...k, r: by.get(k.code) || null, why: r.dropped.get(k.code) || '수집기에 없음' })).sort((a, b) => a.name < b.name ? -1 : 1);
  return { ...r, rows };
}

function moatCsv(result, rows = result.pass) {
  const head = ['순위', '등급', '코드', '종목명', '시장', '업종', '시가총액(억원)', '주가(원)', '손익 기준', '넘은 해(5년)', '넘은 해(어림, 5년)', '넓혀 확인(넘은 해/연수)',
    '그중 어림(년)', '5년 평균 이익률(%)', '업종 기준 이익률(%)', '업종 회사 수', '최근 12개월 이익률(%)', '최저 이익률(%)', '10년 영업적자(년)', '최근 연도 투하자본이익률(%)',
    '5년 누적 초과이익(억원)', '1단계 수익률(%)', '비관÷주가', '기본÷주가', '상태', 'Warning Flag',
    '넓음 기록', '업종 상위 자리 웃돈 해(해/견준 해)', '업종 중앙값 웃돈 해', '업종 격차(%p, 평균)', '이익률 변화(%p)', '업종 격차 변화(%p)', '업종 매출 몫 변화(%p, 어림)', '약화 신호(개/본 것)'];
  const lines = rows.map((r, i) => {
    const m = r.moat, graded = num(m.years5), w = m.wide || {}, pp = v => num(v) ? f1(v * 100) : '';
    return [i + 1, r.grade, r.code, r.name, r.market, r.industry, f1(r.cap / UNIT, 0), f1(r.px, 0), r.asof, graded ? m.years5 : '', m.roughYears,
      graded ? m.confirmYears + '/' + m.confirmN : '', graded ? m.confirmRough : '', f1(m.margin5 * 100), m.peer === null ? '' : f1(m.peer * 100), m.peerN, f1(r.ttmMargin * 100), f1(r.worst * 100),
      m.loss10, graded ? f1(m.roicLast) : '', graded ? f1(m.excess5 / UNIT, 0) : '', f1(r.yield), f1(r.v?.bearPx, 2), f1(r.v?.basePx, 2), r.need || '평가함', r.notes.join(' · '),
      w.record || '', w.compared ? w.aboveTop + '/' + w.compared : '', w.compared ? w.above + '/' + w.compared : '', pp(w.gap), pp(w.dMargin), pp(w.dGap), pp(w.dShare),
      w.signals ? w.weak + '/' + w.signals : ''];
  });
  return [head, ...lines].map(l => l.map(csvCell).join(',')).join('\n') + '\n';
}

const f1 = (x, d = 1) => num(x) ? x.toFixed(d) : (x === Infinity ? '∞' : '');
const csvCell = x => /[",\n]/.test(String(x)) ? '"' + String(x).replace(/"/g, '""') + '"' : String(x);
function toCsv(result) {
  const head = ['순위', '코드', '종목명', '시장', '업종', '시가총액(억원)', '주가(원)', '손익 기준', '1단계 수익률(%)', '최근 12개월 이익률(%)', '정상 이익률(%)',
    '최저 이익률(%)', '이력(년)', '비관÷주가', '기본÷주가', '비관(장기자산 포함)÷주가', '순금융자산÷시총', '장기자산÷시총', '상태', 'Warning Flag'];
  const lines = result.pass.map((r, i) => [i + 1, r.code, r.name, r.market, r.industry, f1(r.cap / UNIT, 0), f1(r.px, 0), r.asof, f1(r.yield), f1(r.ttmMargin * 100),
    f1(r.normal * 100), f1(r.worst * 100), r.years, f1(r.v?.bearPx, 2), f1(r.v?.basePx, 2), f1(r.v?.bearAllPx, 2), f1(r.v?.netCash, 2), f1(r.v?.longterm, 2),
    r.v ? '평가함' : r.need, r.notes.join(' · ')]);
  return [head, ...lines].map(l => l.map(csvCell).join(',')).join('\n') + '\n';
}

function parseArgs(argv) {
  const o = { ...DEFAULTS, db: DEFAULT_DB }, flag = new Set(), NUM = { '--min-yield': 'minYield', '--rf': 'rf', '--erp': 'erp', '--tax': 'tax', '--worst-years': 'worstYears', '--top': 'top',
    '--peer-pct': 'peerPct', '--rough-years': 'roughYears' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a in NUM) { const v = Number(argv[++i]); if (!num(v)) throw new Error(a + ' 뒤에 숫자를 적으세요.'); o[NUM[a]] = v; }
    else if (a === '--db' || a === '--date' || a === '--out') { o[a.slice(2)] = argv[++i]; if (!o[a.slice(2)]) throw new Error(a + ' 뒤에 값을 적으세요.'); }
    else if (a === '--exclude' || a === '--exclude-industry') {
      if (!argv[i + 1]) throw new Error(a + ' 뒤에 정규식을 적으세요.');
      o[a === '--exclude' ? 'exclude' : 'excludeIndustry'] = new RegExp(argv[++i]);
    }
    else if (a === '--codes' || a === '--known' || a === '--moat' || a === '--wide') flag.add(a.slice(2));
    else throw new Error('모르는 인자: ' + a);
  }
  if (flag.has('wide') && !flag.has('moat')) throw new Error('--wide는 --moat와 함께 적으세요.');
  if (!(o.peerPct >= 0 && o.peerPct <= 100)) throw new Error('--peer-pct는 0과 100 사이로 적으세요.');
  if (!num(o.erp)) {
    const e = koreaErp();
    if (!e) throw new Error('anchors/에서 한국 주식위험프리미엄을 찾지 못했습니다. --erp로 주세요.');
    o.erp = e.value; o.erpSource = e.source;
  }
  return { o, flag };
}

function main() {
  const { o, flag } = parseArgs(process.argv.slice(2));
  const { VE } = loadEngine(), db = openDb(o.db);
  const head = d => `주가 기준일 ${d} · 무위험이자율 ${o.rf}% · 주식위험프리미엄 ${o.erp}%${o.erpSource ? ' (' + o.erpSource + ')' : ''} · 자본비용 ${f1(o.rf + o.erp, 2)}% · 세율 ${o.tax}% · 최저 이익률 구간 ${o.worstYears}년`;
  if (flag.has('moat')) return moatMain(db, VE, o, flag);
  if (flag.has('known')) {
    const k = compareKnown(db, VE, o);
    console.log(head(k.date));
    console.log('보고서의 비관 ÷ 주가는 그 보고서를 쓴 날의 주가 기준이고, 기계적 값은 주가 기준일의 값입니다.\n');
    console.log(['보고서', '1단계%', '통과', '기계 비관', '기계 기본', '장기자산 포함', '종목 (보고서 작성일)'].join('\t'));
    for (const x of k.rows) console.log([f1(x.ratio, 2), x.s.skip ? '-' : f1(x.s.yield), x.s.skip ? x.s.skip : (x.s.pass ? '○' : '×'),
      f1(x.v?.bearPx, 2), f1(x.v?.basePx, 2), f1(x.v?.bearAllPx, 2), x.name + ' (' + x.written + ')'].join('\t'));
    const pos = k.rows.filter(x => x.ratio >= 1), neg = k.rows.filter(x => x.ratio < 1), hit = x => x.v && x.v.bearPx >= 1;
    console.log(`\n보고서에서 비관 가치가 주가 이상인 ${pos.length}개사: 1단계 통과 ${pos.filter(x => x.s.pass).length}, 그중 기계적 비관도 주가 이상 ${pos.filter(x => x.s.pass && hit(x)).length}`);
    console.log(`보고서에서 주가 미만인 ${neg.length}개사: 1단계 통과 ${neg.filter(x => x.s.pass).length}, 그중 기계적 비관이 주가 이상 ${neg.filter(x => x.s.pass && hit(x)).length}`);
    return;
  }
  const r = screen(db, VE, o), need = r.pass.filter(x => !x.v), ok = r.pass.filter(x => x.v);
  if (flag.has('codes')) { for (const x of need) console.log(x.code); return; }
  const out = o.out || path.join(ROOT, 'tmp', 'screen_' + r.date.replace(/-/g, '') + '.csv');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, toCsv(r));
  console.log(head(r.date));
  console.log(`전체 ${r.total}개사 · 제외 ${Object.entries(r.excluded).filter(([k, v]) => v || k !== '지정 업종').map(([k, v]) => (k === '지정 업종' ? `지정 업종(${[o.exclude, o.excludeIndustry].filter(Boolean).map(x => x.source).join(', ')})` : k) + ' ' + v).join(', ')} · 계산 ${r.computed} · 계산 못 함 ${r.skipped.length}`);
  console.log(`1단계 통과 ${r.pass.length}개사 (수익률 ${o.minYield}% 이상, 최근 5년 영업적자 없음) · 2단계 평가 ${ok.length} · 본문이 없어 평가 못 함 ${need.length}`);
  console.log(`2단계에서 비관 가치가 주가 이상: ${ok.filter(x => x.v.bearPx >= 1).length}개사\n`);
  console.log(['순위', '비관÷주가', '기본÷주가', '장기자산 포함', '1단계%', '시총(억)', '종목', 'Warning Flag'].join('\t'));
  ok.slice(0, o.top).forEach((x, i) => console.log([i + 1, f1(x.v.bearPx, 2), f1(x.v.basePx, 2), f1(x.v.bearAllPx, 2), f1(x.yield), f1(x.cap / UNIT, 0), x.name, x.notes.join(' · ')].join('\t')));
  console.log('\n전체 표: ' + path.relative(process.cwd(), out));
  if (need.length) console.log(`본문이 필요한 ${need.length}개사의 코드는 --codes로 냅니다. 수집기에서 종목마다 collect quarterly <코드>를 돌린 뒤 다시 실행하세요.`);
}

const JUDGMENT = { narrow: '있음(좁음)', wide: '있음(넓음)', none: '없음', deferred: '유보' };
function moatMain(db, VE, o, flag) {
  const head = d => `주가 기준일 ${d} · 자본비용 ${f1(o.rf + o.erp, 2)}% (무위험이자율 ${o.rf}% + 주식위험프리미엄 ${o.erp}%${o.erpSource ? ', ' + o.erpSource : ''}, 베타 1) · 세율 ${o.tax}% · 업종 기준 상위 ${f1(100 - o.peerPct, 0)}%`;
  const cell = x => x.r ? [x.r.grade, num(x.r.moat.years5) ? x.r.moat.years5 + '/5' : '-', x.r.moat.roughYears + '/5'] : [x.why, '-', '-'];
  if (flag.has('known')) {
    const k = compareKnownMoats(db, VE, o), kept = x => x.r && (x.r.grade === 'A' || x.r.grade === 'B');
    console.log(head(k.date));
    console.log('보고서의 넘은 해는 그 보고서의 자본비용(업종 베타)과 제외 연도로 센 값이고, 기계 값은 전 종목 같은 자본비용으로 센 값입니다.\n');
    const wide = x => { const w = x.r?.moat.wide; return w ? [w.record || '-', num(x.r.moat.confirmYears) ? x.r.moat.confirmYears + '/' + x.r.moat.confirmN : '-', w.compared ? w.aboveTop + '/' + w.compared : '-', w.signals ? w.weak + '/' + w.signals : '-'] : ['-', '-', '-', '-']; };
    console.log(['판단', '보고서 넘은 해', '등급', '본문', '어림', '넓음 기록', '넓혀 확인', '상위 자리 웃돈 해', '약화 신호', '종목 (보고서 작성일)'].join('\t'));
    for (const x of k.rows) console.log([x.judgments.map(j => JUDGMENT[j] || j).join('/'), x.roicYears === null ? '-' : x.roicYears + '/5' + (x.excluded ? '*' : ''), ...cell(x), ...wide(x), x.name + ' (' + x.written + ')'].join('\t'));
    console.log('\n* 외부 충격의 해를 빼고 센 보고서');
    for (const [j, label] of [['narrow', '해자 있음'], ['wide', '해자 있음(넓음)'], ['none', '확인된 해자 없음'], ['deferred', '판단 유보']]) {
      const g = k.rows.filter(x => x.judgments.length === 1 && x.judgments[0] === j);
      if (g.length) console.log(`${label} ${g.length}개사: A·B ${g.filter(kept).length}, 본문 필요 ${g.filter(x => x.r?.grade === '본문 필요').length}, 탈락·대상 밖 ${g.filter(x => !x.r || /^탈락/.test(x.r.grade)).length}`);
    }
    const both = k.rows.filter(x => x.roicYears !== null && !x.excluded && x.r && num(x.r.moat.years5));
    const met = k.rows.filter(x => x.r?.moat.wide?.record === '충족');
    console.log(`넓음 기록 충족 ${met.length}개사의 보고서 판단: ${['narrow', 'wide', 'none', 'deferred'].map(j => (JUDGMENT[j] || j) + ' ' + met.filter(x => x.judgments.includes(j)).length).join(', ')}. 기록은 원천의 증거와 방향, 반증을 보지 않는다.`);
    console.log(`넘은 해를 둘 다 센 ${both.length}개사: 같음 ${both.filter(x => x.r.moat.years5 === x.roicYears).length}, 1년 이내 ${both.filter(x => Math.abs(x.r.moat.years5 - x.roicYears) <= 1).length}`);
    return;
  }
  const r = moatScreen(db, VE, o), need = r.pass.filter(x => x.grade === '본문 필요'), count = g => r.pass.filter(x => x.grade === g).length;
  const wide = wideRows(r), wideNeed = r.pass.filter(x => x.moat.wide?.needBody);
  if (flag.has('wide')) {
    if (flag.has('codes')) { for (const x of wideNeed) console.log(x.code); return; }
    const out = o.out || path.join(ROOT, 'tmp', 'wide_' + r.date.replace(/-/g, '') + '.csv');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, moatCsv(r, wide));
    console.log(head(r.date));
    console.log(`넓음의 기록 요건: 사업연도 ${WIDE.years}개 가운데 넘은 해 ${WIDE.over}년 이상, 영업적자 없음, 업종 상위 ${f1(100 - o.peerPct, 0)}% 자리를 웃돈 해 ${WIDE.peerShare * 100}% 이상(견준 해 ${WIDE.peerSpan}년 이상)`);
    console.log(`해자 지표 A·B ${count('A') + count('B')}개사 가운데 기록 충족 ${wide.length}개사. 원천의 증거, 방향, 반증은 보지 않았으므로 해자 판단이 아닙니다.\n`);
    console.log(['순위', '등급', '넓혀 확인', '상위 자리', '중앙값', '업종 격차%p', '이익률 변화', '격차 변화', '매출 몫 변화', '약화', '시총(억)', '종목', 'Warning Flag'].join('\t'));
    const pp = v => num(v) ? f1(v * 100) : '-';
    wide.slice(0, o.top).forEach((x, i) => { const w = x.moat.wide; console.log([i + 1, x.grade, x.moat.confirmYears + '/' + x.moat.confirmN, w.aboveTop + '/' + w.compared, w.above + '/' + w.compared,
      pp(w.gap), pp(w.dMargin), pp(w.dGap), pp(w.dShare), w.weak + '/' + w.signals, f1(x.cap / UNIT, 0), x.name, x.notes.join(' · ')].join('\t')); });
    console.log('\n전체 표: ' + path.relative(process.cwd(), out));
    if (wideNeed.length) console.log(`어림값으로 센 해 때문에 넘은 해가 ${WIDE.over}년에 못 미친 ${wideNeed.length}개사의 코드는 --moat --wide --codes로 냅니다. 수집기에서 종목마다 collect financials <코드> --years-back 11을 돌린 뒤 다시 실행하세요.`);
    return;
  }
  if (flag.has('codes')) { for (const x of need) console.log(x.code); return; }
  const out = o.out || path.join(ROOT, 'tmp', 'moat_' + r.date.replace(/-/g, '') + '.csv');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, moatCsv(r));
  console.log(head(r.date));
  console.log(`전체 ${r.total}개사 · 제외 ${Object.entries(r.excluded).filter(([k, v]) => v || k !== '지정 업종').map(([k, v]) => k + ' ' + v).join(', ')} · 계산 ${r.computed} · 계산 못 함 ${r.skipped.length}`);
  console.log(`영업적자와 업종 기준 통과 ${r.basic}개사 · 그중 본문으로 셌거나 본문 계산 대상 ${r.pass.length}개사`);
  console.log(`A ${count('A')} · B ${count('B')} (어림값 섞임) · 본문 필요 ${need.length} · 탈락(넓혀 확인) ${count('탈락(넓혀 확인)')} · 탈락(5년) ${count('탈락(5년)')}\n`);
  console.log(['순위', '등급', '넘은 해', '넓혀 확인', '5년 이익률%', '업종 기준%', '1단계%', '비관÷주가', '시총(억)', '종목', 'Warning Flag'].join('\t'));
  r.pass.filter(x => x.grade === 'A' || x.grade === 'B').slice(0, o.top).forEach((x, i) => console.log([i + 1, x.grade, x.moat.years5 + '/5', x.moat.confirmYears + '/' + x.moat.confirmN,
    f1(x.moat.margin5 * 100), x.moat.peer === null ? '-' : f1(x.moat.peer * 100), f1(x.yield), f1(x.v?.bearPx, 2), f1(x.cap / UNIT, 0), x.name, x.notes.join(' · ')].join('\t')));
  console.log('\n전체 표: ' + path.relative(process.cwd(), out));
  console.log(`넓음의 기록 요건을 채운 회사는 ${wide.length}개사입니다. --moat --wide로 따로 냅니다.`);
  if (need.length) console.log(`본문이 필요한 ${need.length}개사의 코드는 --moat --codes로 냅니다. 수집기에서 종목마다 collect financials <코드> --years-back 6을 돌린 뒤 다시 실행하세요.`);
}

if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
}

module.exports = { stage1, stage2, classifyBS, loadKey, loadUniverse, snapshotDate, latestBS, screen, compareKnown, knownReports, toCsv, parseArgs, koreaErp, DEFAULTS,
  moat1, moat2, grade, moatScreen, knownMoats, compareKnownMoats, moatCsv, quantile, roughIc, wideRecord, wideRows, recentChange, industryYears, WIDE };
