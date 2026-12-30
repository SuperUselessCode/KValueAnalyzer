#!/usr/bin/env node
// YAML 하나를 검사하고 시나리오별 주당가치를 출력한다.
//   node tools/check.js reports/<종목명>_<기준분기>_<작성일>_<작성자>.yaml [--json]
// stage: brief인 간이 보고서는 계산 없이 1~5장, 해자 지표, 가격 점검만 본다 (가이드라인 3.4절).
// 끝 코드: 0 통과, 1 검사 오류 또는 계산 불가, 2 사용법 오류
const path = require('path');
const { ROOT, loadEngine, loadSpec, publication, round100, isBrief, moatBasis, incrementalMargin } = require('./lib');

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
const brief = !loaded.error && isBrief(loaded.spec);
const res = publication(VE, file, loaded);
const ok = !res.errors.length;

const r0 = ok && !brief ? res.r : null;

// 서술 장의 분량과 구성 (가이드라인 4.0절). 글자 수는 블록에 든 문자열 길이의 합이고,
// 수치는 단위가 붙은 숫자와 {{in.key}} 참조의 개수다.
const STD_TITLES = ['1. 기업 개요', '2. 사업 부문과 비즈니스 모델', '3. 밸류체인', '4. 산업의 특징', '5. 경쟁 구도와', '6. 재무 분석', '7. 자본배분'];
function narrative(s) {
  const secs = VE.arr(s.sections), five = secs.slice(0, 5);
  const len = o => typeof o === 'string' ? o.length : Array.isArray(o) ? o.reduce((a, b) => a + len(b), 0) : o && typeof o === 'object' ? Object.values(o).reduce((a, b) => a + len(b), 0) : 0;
  const str = o => typeof o === 'string' ? o : Array.isArray(o) ? o.map(str).join(' ') : o && typeof o === 'object' ? Object.values(o).map(str).join(' ') : '';
  // 접는 상자(fold) 안의 블록도 함께 센다. 글자 수와 수치는 아래 len과 str이 이미 안까지 센다.
  const flat = bs => VE.arr(bs).flatMap(b => b && b.fold ? [b, ...flat(b.fold.blocks)] : [b]);
  const kind = (sec, k) => flat(sec && sec.blocks).filter(b => b && b[k] !== undefined).map(b => b[k]);
  const text = str(five.map(x => x.blocks)), chars = five.map(x => len(x.blocks));
  const tables = five.map(x => kind(x, 'table'));
  return {
    titles: secs.slice(0, 7).map(x => String(x.title || '')), chars, total: chars.reduce((a, b) => a + b, 0),
    folded: five.map(x => kind(x, 'fold').reduce((a, v) => a + len(v.blocks), 0)),
    numbers: (text.match(/\d[\d,.]*\s?(%|억원|조원|원|배|개|명|년|㎡|달러|주|건|톤)/g) || []).length + (text.match(/\{\{\s*in\./g) || []).length,
    tables: tables.map(x => x.length), table_rows: tables.reduce((a, x) => a + x.reduce((c, v) => c + VE.arr(v.rows).length, 0), 0),
    cols: five.map(x => kind(x, 'cols').length), charts: five.reduce((a, x) => a + kind(x, 'chart').length, 0),
    unknown: (text.match(/미확인|확인되지 않|확인하지 못|공시되지 않|찾지 못/g) || []).length,
    closed: five.flatMap((x, i) => kind(x, 'note').filter(v => /^\s*미확인 요소\s*:/.test(String(v))).map(v => ({ chapter: i + 1, text: String(v) }))),
    links: secs.slice(0, 7).map(x => VE.arr(x.link).length),
    linked: [...new Set(secs.flatMap(x => VE.arr(x.link).flatMap(r => Array.isArray(r) ? String(r[1]).split(/[,\s]+/).filter(Boolean) : [])))],
    acronyms: acronyms(text)
  };
}
// 풀이 없이 처음 나온 영문 약어. 바로 뒤에 괄호 풀이가 오거나 약어 자체가 괄호 안에 있으면 풀이한 것으로 본다.
// 판별이 거칠어서 경고가 아니라 작성자가 훑어볼 목록으로만 쓴다 (가이드라인 14.8절).
function acronyms(text) {
  const skip = /^(IR|DART|KRX|KIND|ECOS|[IVX]+|[CN]\d{2})$/, seen = new Set(), out = [];
  text = text.replace(/\]\([^)]*\)/g, ']').replace(/https?:\/\/\S+/g, '');   // 링크 주소는 보지 않는다
  for (const m of text.matchAll(/(?<![A-Za-z])([A-Z][A-Z0-9&\/-]{1,9})(?![A-Za-z])/g)) {
    const w = m[1]; if (seen.has(w) || skip.test(w)) continue; seen.add(w);
    const before = text.slice(Math.max(0, m.index - 1), m.index), aft = text.slice(m.index + w.length, m.index + w.length + 2);
    if (before !== '(' && !/^\s?\(/.test(aft)) out.push(w);
  }
  return out;
}

// 서술 장의 골격과 분량 (가이드라인 2.1·4.0절). n은 제목을 볼 장의 수다 (전체 보고서 7, 간이 보고서 5).
function skeleton(N, out, n) {
  const nf = v => VE.F(v, 0);
  const badT = STD_TITLES.slice(0, n).map((t, i) => (N.titles[i] || '').startsWith(t) ? null : '"' + t + '"').filter(Boolean);
  if (badT.length) out.push('장 제목이 표준과 다르거나 장이 없습니다: ' + badT.join(', ') + '로 시작해야 합니다 (가이드라인 4.0절).');
  const thin = N.chars.map((c, i) => c < 500 ? (i + 1) + '장 ' + nf(c) + '자' : null).filter(Boolean);
  if (thin.length) out.push('500자에 못 미치는 장: ' + thin.join(', ') + '. 표준 골격의 요소가 빠졌는지 확인하세요 (가이드라인 4.3~4.7절).');
  if (N.total < 4000) out.push('1~5장이 합쳐서 ' + nf(N.total) + '자입니다. 하한은 4,000자입니다 (가이드라인 4.0절).');
  if (N.numbers < 100) out.push('1~5장의 수치가 ' + N.numbers + '개입니다. 하한은 100개입니다 (가이드라인 4.0절).');
  const noT = [0, 1, 4].filter(i => !N.tables[i]).map(i => (i + 1) + '장');
  if (noT.length) out.push(noT.join(', ') + '에 표가 없습니다. 기본 정보 표, 품목별 매출 표, 동종 기업 비교 표와 내러티브 확인 표가 골격에 있습니다 (가이드라인 4.3·4.4·4.7절).');
  if (!N.cols[2]) out.push('3장에 후방·회사·전방 3단(cols)이 없습니다 (가이드라인 4.5절).');
  if (N.closed.length > 3) out.push('1~5장에서 필수 요소 ' + N.closed.length + '개를 미확인으로 닫았습니다. 세 개를 넘으면 YAML을 끝내기 전에 사용자에게 알립니다 (가이드라인 2.1절).');
  const badC = N.closed.filter(c => !/찾아본 곳\s*:/.test(c.text) || !/대신 본 것\s*:/.test(c.text)).map(c => c.chapter + '장');
  if (badC.length) out.push('"미확인 요소:"로 시작하는 블록에 "찾아본 곳:"이나 "대신 본 것:"이 없습니다: ' + badC.join(', ') + ' (가이드라인 2.1절).');
}
const BANNED = ['안전마진 충분', '강력 매수', '지금이 기회', '재평가 확실', '곧 오른다', '촉매 임박', '잃을 수 없는 가격', '무조건', '대박', '폭망'];
function allTexts(s) {
  const texts = [];
  const walk = (v, where) => {
    if (typeof v === 'string') texts.push([where, v]);
    else if (Array.isArray(v)) v.forEach(x => walk(x, where));
    else if (v && typeof v === 'object') for (const k in v) walk(v[k], where === '' ? k : where);
  };
  walk(s, '');
  return texts;
}
function bannedLint(texts, out) {
  const hit = new Set();
  for (const [where, t] of texts) for (const b of BANNED) if (t.includes(b)) hit.add(where + ': "' + b + '"');
  if (hit.size) out.push('피해야 할 표현 (가이드라인 14.3절): ' + [...hit].join(', '));
}
function politeLint(texts, out) {
  let pol = 0, pla = 0;
  for (const [, t] of texts) { pol += (t.match(/니다\./g) || []).length; pla += (t.match(/(?<!니)다\.(?=\s|$|["”')\]])/g) || []).length; }
  if (pol + pla >= 20 && pla > (pol + pla) * 0.1) out.push((pla > pol ? '본문이 한다체입니다' : '합니다체와 한다체가 섞여 있습니다') + ' (합니다체 ' + pol + '문장, 한다체 ' + pla + '문장). 본문은 합니다체로 통일합니다 (가이드라인 14.7절).');
}
function firstItemLint(s, out) {
  const s0 = String(VE.arr(s.summary)[0] || ''), co = String(s.meta.company || '').split(/[\s(]/)[0];
  if (/\{\{\s*(case|case_short|base_value|base_up|ratio|range|weighted|weighted_floor|w_ratio|w_mos|implied|mos_summary)/.test(s0) || (co && !s0.includes(co)))
    out.push('핵심 요약의 첫 항목은 무엇을 하는 회사인지 설명합니다. 회사 이름으로 시작하고 계산 결과로 시작하지 않습니다 (가이드라인 4.2절).');
}
// 해자 지표와 판단의 대조 (가이드라인 4.7절). 지표를 적은 YAML에만 건다.
function moatLint(mo, out) {
  const b = moatBasis(mo);
  if (!b) return;
  const d = b.state;
  if (d === 'none' && mo.judgment !== 'none') out.push(b.cur
    ? '해자 지표 셋이 모두 불리한데(투하자본이익률이 자본비용을 넘은 해가 절반 이하, 평균 이익률이 ' + b.refName + ' 미만, 영업적자 1년 이상) 판단이 "있음"입니다. 구조가 바뀐 사실과 시점, 그 뒤의 햇수를 5장에 적었는지 확인하세요 (가이드라인 4.7절).'
    : '해자 지표 셋이 모두 불리한데(투하자본이익률이 자본비용을 넘은 해가 절반 이하, 평균 이익률이 업종값 미만, 영업적자 2년 이상) 판단이 "있음"입니다. 구조가 바뀐 사실과 시점, 그 뒤의 햇수를 5장에 적었는지 확인하세요 (가이드라인 4.7절).');
  if (d === 'has' && mo.judgment === 'none') out.push('해자 지표 셋이 모두 유리한데 판단이 "없음"입니다. 사유를 5장에 적었는지 확인하세요 (가이드라인 4.7절).');
  if (!b.cur) return;
  // 아래는 2026-11-30 기준(years가 5 이하)으로 쓴 YAML에만 건다.
  const nv = mo.narrative;
  if (mo.excluded !== undefined && (!Array.isArray(mo.excluded) || !mo.excluded.length || mo.excluded.some(y => !Number.isInteger(y)))) out.push('analysis.moat.excluded는 외부 충격으로 지표에서 뺀 연도의 배열입니다(예: [2020, 2021, 2022]). 뺀 해가 없으면 적지 않습니다 (가이드라인 4.7절, SCHEMA.md 6.6절).');
  if (!['none', 'candidate', 'confirmed'].includes(nv)) out.push('analysis.moat.narrative가 없습니다. 내러티브 확인의 결과를 none(서지 않음), candidate(섰고 원천은 후보), confirmed(섰고 증거가 확인된 원천이 있음) 가운데 하나로 적습니다 (가이드라인 4.7절, SCHEMA.md 6.6절).');
  if (nv === 'none') {
    if (mo.judgment !== 'none') out.push('내러티브가 서지 않았는데(narrative: none) 해자 판단이 "있음"입니다. 원천 후보를 하나도 대지 못하면 "확인된 해자 없음"입니다 (가이드라인 4.7절).');
    if (mo.roic_years >= b.years * 0.8) out.push('내러티브가 서지 않았는데 투하자본이익률이 자본비용을 넘은 해가 ' + b.years + '년 가운데 ' + mo.roic_years + '년입니다. 다섯 질문으로 원천을 한 번 더 찾았는지, 판단이 갈릴 수 있는 지점으로 사용자에게 보고하고 간이 결론에 적었는지 확인하세요 (가이드라인 4.7절).');
    return;   // 서지 않은 회사는 동종 기업의 5년 평균과 10년 확인을 구하지 않는다
  }
  if (nv === 'candidate' && mo.judgment === 'narrow' && d !== 'has') out.push('원천이 후보뿐인데(narrative: candidate) 해자 판단이 "좁음"입니다. 후보만으로 인정하려면 세 지표가 모두 유리하고 10년 확인을 통과해야 합니다. 그렇지 않으면 증거가 확인된 원천이 있어야 합니다 (가이드라인 4.7절).');
  if (nv === 'candidate' && mo.judgment === 'wide') out.push('원천이 후보뿐인데(narrative: candidate) 해자 판단이 "넓음"입니다. 넓음에는 증거가 확인된 원천이 있어야 합니다 (가이드라인 4.7절).');
  if (d === 'unconfirmed') out.push('해자 지표 셋이 최근 ' + b.years + '년 기준으로 모두 유리합니다. 과거 10년으로 넓혀 자본비용을 넘은 해와 영업적자 햇수를 다시 세고 analysis.moat.confirm에 적으세요({years, roic_years, loss_years}). 설립 10년이 안 된 법인은 {unavailable, since, ref}로 설립 이후 전체 연도를 씁니다. 적지 않으면 지표가 엇갈린 것으로 봅니다 (가이드라인 4.7절).');
  if (d === 'confirm_failed') out.push('해자 지표 셋이 최근 ' + b.years + '년 기준으로 모두 유리하지만 ' + mo.confirm.years + '년으로 넓히면 자본비용을 넘은 해가 ' + mo.confirm.roic_years + '년, 영업적자가 ' + mo.confirm.loss_years + '년입니다(넘은 해가 절반 이하이거나 영업적자 2년 이상). 지표가 엇갈린 것으로 보고 보조 지표 셋과 증거가 확인된 원천으로 판단했는지 확인하세요 (가이드라인 4.7절).');
  if (mo.judgment === 'wide' && d === 'has') {   // 넓음의 요건 (가이드라인 4.7절, 2026-12-01): 10년 기록과 동종 기업을 웃돈 햇수
    const c = mo.confirm, n = v => typeof v === 'number' && isFinite(v);
    if (c.years < 8 || c.roic_years < c.years * 0.8 || c.loss_years !== 0) out.push('해자 판단이 "넓음"인데 10년 기록이 요건에 못 미칩니다(' + c.years + '년 가운데 넘은 해 ' + c.roic_years + '년, 영업적자 ' + c.loss_years + '년). 넓음은 과거 10년 가운데 넘은 해가 8년 이상이고 영업적자가 없어야 합니다. 외부 충격의 해를 뺐으면 남은 해가 8년 이상이고 그 80% 이상을 넘어야 합니다 (가이드라인 4.7절의 "넓음의 요건").');
    if (b.refName !== '동종 기업') out.push('해자 판단이 "넓음"인데 analysis.moat.peer가 없습니다. 동종 기업(국내 상장, 국내 비상장, 해외 상장 순)과 견주지 못한 회사는 넓음으로 적지 않습니다 (가이드라인 4.7절).');
    else if (!n(c.peer_span) || !n(c.peer_years)) out.push('해자 판단이 "넓음"인데 confirm에 peer_years(동종 기업 평균을 웃돈 햇수)와 peer_span(견줄 수 있었던 햇수)이 없습니다 (가이드라인 4.7절, SCHEMA.md 6.6절).');
    else if (c.peer_span < 5 || c.peer_years < c.peer_span * 0.8) out.push('해자 판단이 "넓음"인데 영업이익률이 동종 기업 평균을 웃돈 해가 ' + c.peer_span + '년 가운데 ' + c.peer_years + '년입니다. 견줄 수 있는 기간이 5년 이상이고 그 80% 이상을 웃돌아야 합니다 (가이드라인 4.7절).');
  }
  if (mo.judgment === 'wide' && d !== 'has') out.push('해자 판단이 "넓음"인데 세 지표가 모두 유리하고 10년 확인을 통과한 경우가 아닙니다. 넓음의 요건을 확인하세요 (가이드라인 4.7절).');
  if (b.refName !== '동종 기업') out.push('analysis.moat.peer가 없어 평균 이익률을 세계 업종값과 견줬습니다. 기준은 동종 기업 두 곳 이상의 같은 기간 평균입니다. 국내 상장, 국내 비상장, 해외 상장 순으로 찾아도 없으면 찾아본 범위를 5장에 적었는지 확인하세요 (가이드라인 4.7절).');
}

// 5장의 첫머리 (가이드라인 4.7절, 2026-12-01): 사업 구조의 설명 다음에 "먼저 떠오르는 의문과 답" 표가 있어야 한다.
// 그날부터 쓴 YAML(years가 5 이하)에만 건다. 문단의 내용은 기계로 볼 수 없어 표의 머리글만 본다.
function moatLeadLint(s, out) {
  const mo = s.analysis && s.analysis.moat;
  if (!mo || !(typeof mo.years === 'number' && mo.years <= 5) || !(String(s.meta && s.meta.written || '') >= '2026-12-01')) return;
  const sec = VE.arr(s.sections)[4], blocks = VE.arr(sec && sec.blocks);
  if (String(s.meta.written) >= '2026-12-02' && !/특수관계자|계열사/.test(JSON.stringify(blocks))) out.push('5장에 특수관계자(계열사) 매출 비중이 없습니다. 최근 두 해의 값을 적고, 없으면 없다고 적습니다. 계열사와의 거래에서 나오는 원천은 후보로 세지 않습니다 (가이드라인 4.7절의 "계열사 거래").');
  const qi = blocks.findIndex(b => b && b.table && VE.arr(b.table.head).some(h => /의문/.test(String(h))));
  if (qi < 0) { out.push('5장에 "먼저 떠오르는 의문과 답" 표가 없습니다. 머리글에 "의문"이 든 표로 적습니다. 그 앞에는 사업 구조로 본 해자를 문단으로 적습니다 (가이드라인 4.7절의 "5장의 첫머리").'); return; }
  const ti = blocks.findIndex(b => b && b.table);
  if (ti < qi) out.push('5장에서 "먼저 떠오르는 의문과 답"보다 앞에 다른 표가 있습니다. 5장은 사업 구조의 설명과 의문에 대한 답으로 시작하고 원천 표, 비교표, 지표 표는 그 뒤에 둡니다 (가이드라인 4.7절).');
  if (!blocks.slice(0, qi).some((b, i) => i > 0 && b && typeof b.p === 'string')) out.push('5장의 결론 문단과 "먼저 떠오르는 의문과 답" 사이에 사업 구조로 본 해자를 적은 문단이 없습니다 (가이드라인 4.7절).');
}

// 작성 모델 (2026-12-15). 보고서 목록이 "<모델> 작성"으로 보여 준다. 그날부터 쓴 YAML에만 건다.
function modelLint(s, out) {
  const m = s.meta || {};
  if (!(String(m.written || '') >= '2026-12-15')) return;
  if (typeof m.model !== 'string' || !m.model.trim()) out.push('meta.model에 보고서를 쓴 모델의 이름과 버전을 적습니다(예: "Fable 5.2"). 보고서 목록에 "Fable 5.2 작성"처럼 나옵니다 (SCHEMA 4.1절).');
}

// 간이 보고서의 점검 (가이드라인 3.4절). 계산 결과가 없으므로 서술 장과 문턱 지표만 본다.
function lintBrief(s) {
  const out = [], texts = allTexts(s), N = narrative(s);
  const ph = new Set();
  for (const [where, t] of texts) for (const m of t.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)) ph.add(where + ': {{' + m[1] + '}}');
  if (ph.size) out.push('간이 보고서에는 계산 결과와 입력값이 없어 자리표시자를 쓸 수 없습니다: ' + [...ph].slice(0, 6).join(', ') + (ph.size > 6 ? ' 등' : ''));
  bannedLint(texts, out);
  skeleton(N, out, 5);
  if (s.analysis && s.analysis.moat) moatLint(s.analysis.moat, out);
  moatLeadLint(s, out);
  modelLint(s, out);
  const pc = s.price_check || {};
  if ((Number.isFinite(pc.pbr) && pc.pbr < 1) || (Number.isFinite(pc.net_cash_pct) && pc.net_cash_pct >= 50)) out.push('가격 점검의 자산 대비 기준에 해당합니다. 사용자에게 전체 보고서 검토를 권합니다 (가이드라인 3.4절).');
  firstItemLint(s, out);
  politeLint(texts, out);
  return out;
}

// 문장과 구성 점검. 계산과 무관하며 끝 코드를 바꾸지 않는다 (가이드라인 16장의 일부를 기계로 본다).
function lint(s, p, r) {
  const out = [], texts = allTexts(s);
  const nAlt = VE.arr(s.analysis.reverse_dcf && s.analysis.reverse_dcf.alt).length;
  const known = new Set(['base_value', 'base_up', 'ratio', 'range', 'weighted', 'weighted_floor', 'w_ratio', 'w_mos', 'implied', 'judgment',
    'mos_summary', 'op_y1', 'rev_y1', 'case', 'case_short', 'case_label', 'op_value', 'ev_ebit', 'ev_nopat', 'reinv10', 'roic10', 'nci_value']);
  for (let i = 1; i <= nAlt; i++) known.add('implied_alt' + i);
  if (VE.modern(s)) for (const k of ['mos_basis', 'mos_comparison']) known.add(k);
  const badPh = new Set();
  for (const [where, t] of texts) {
    for (const m of t.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)) {
      const k = m[1];
      if (k.startsWith('in.')) { if (!(k.slice(3) in p)) badPh.add(where + ': {{' + k + '}}'); }
      else if (!known.has(k)) badPh.add(where + ': {{' + k + '}}');
    }
  }
  if (badPh.size) out.push('채워지지 않는 자리표시자: ' + [...badPh].join(', '));
  bannedLint(texts, out);
  const cats = VE.arr(s.catalysts).filter(c => Array.isArray(c));
  if (cats.length) {
    if (s.template_version >= 1.5 && !VE.arr(s.summary).some(t => /[CN]\d{2}/.test(String(t)))) out.push('핵심 요약에 촉매 ID가 없습니다 (가이드라인 4.2절: 핵심 촉매의 유형, 확인 시점, 확률 구간).');
    for (const [t, name] of [['가치 변화형', '가치 변화형 촉매'], ['괴리 해소형', '괴리 해소형 촉매'], ['역촉매', '역촉매']])
      if (!cats.some(c => String(c[1]).includes(t))) out.push('촉매 등록부에 ' + name + '가 없습니다. 후보가 없었다면 catalyst_notes.excluded에 적었는지 확인하세요.');
  }
  if (s.views) for (const k of ['bull', 'bear']) if (!String(s.views[k] || '').trim()) out.push('views.' + k + '가 비어 있습니다 (가이드라인 4.17절).');
  if (!VE.modern(s) && s.template_version >= 1.5) {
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
  // 2026-11-27 개정의 기준값 점검 (가이드라인 6.7·7.3·7.6절). 1.6 이상으로 적은 YAML에만 건다.
  if (s.template_version >= 1.6) {
    const R = s.analysis.reverse_dcf || {}, ow = new Set(VE.arr(s.analysis.oneway).map(o => o[0]));
    if (!ow.has('mn')) out.push((R.var === 'mn' && p.mn > R.benchmark ? '정상 이익률 ' + p.mn + '%가 역산의 비교 기준 ' + R.benchmark + '%보다 높은데 ' : '') + '한 변수 민감도(analysis.oneway)에 mn이 없습니다. 최근 12개월, 과거 10년 단순 평균, 업종값에서의 주당가치가 보이게 넣습니다 (가이드라인 7.3절).');
    if (p.dwT !== undefined && Math.abs(p.dwT - (p.dw || 0)) > 5 && !ow.has('dwT')) out.push('안정기 부채 비중 dwT ' + p.dwT + '%가 현재 부채 비중 dw ' + (p.dw || 0) + '%와 5%p 넘게 다른데 한 변수 민감도에 dwT가 없습니다. 기준값은 현재 부채 비중입니다 (가이드라인 6.7절).');
    // 서술 장의 골격, 분량, 연결표, 문체 (가이드라인 2.1·4.0·14.7절)
    const N = narrative(s);
    skeleton(N, out, 7);
    // 정상 이익률의 분해 (가이드라인 7.3절)
    const mnRow = VE.arr(s.assumptions).find(a => Array.isArray(a) && /\{\{\s*in\.mn\s*\}\}/.test(String(a[2])));
    if (mnRow && !(/매출총이익률/.test(String(mnRow[3])) && /판매관리비|판관비|비용 항목/.test(String(mnRow[3])))) out.push('가정표의 정상 영업이익률 줄(' + mnRow[0] + ')에 매출총이익률과 판매관리비(또는 주요 비용 항목)로 나눈 산식이 없습니다 (가이드라인 7.3절).');
    // inputs에는 엔진이 읽는 key만 둔다 (SCHEMA.md 1장·6.2절)
    const ENG = /^(rev0|g\d+|m\d+|gr|mn|s2c|tax|taxT|ic0|rf|erp|beta|betaT|gT|roc|sc|px|days|T|pay|sp|vp|pp|dw|kd|dwT|xre\d+|nci|dps|pj_\w+|fx0|fx|pxs|fixc|mshock)$/;
    const inKeys = []; for (const g in s.inputs) for (const row of VE.grows(s.inputs[g])) inKeys.push(row);
    const extra = inKeys.map(x => x[0]).filter(k => !ENG.test(k));
    if (extra.length) out.push('inputs에 엔진이 읽지 않는 key가 ' + extra.length + '개 있습니다: ' + extra.slice(0, 8).join(', ') + (extra.length > 8 ? ' 등' : '') + '. 계산기에 입력칸으로 나옵니다. 연혁, 과거 실적, 비중 같은 사실 숫자는 본문과 표에 직접 적습니다 (SCHEMA.md 1장·6.2절).');
    const dec = v => { const m = String(v).match(/\.(\d+)$/); return m ? m[1].length : 0; };
    const longIn = inKeys.filter(x => ENG.test(x[0]) && x[0] !== 'sc' && x[0] !== 'sp' && dec(x[2]) > 2).map(x => x[0] + ' ' + x[2])
      .concat(VE.brows(s).filter(b => dec(b[2]) > 2).map(b => b[0] + ' ' + b[2]));
    if (longIn.length) out.push('소수 셋째 자리 이상으로 적은 입력값: ' + longIn.slice(0, 8).join(', ') + (longIn.length > 8 ? ' 등 ' + longIn.length + '개' : '') + '. 금액과 비율은 소수 둘째 자리까지 적고 반올림 전의 값은 가정표에 둡니다. 값이 본문에 그대로 찍힙니다 (SCHEMA.md 6.2절).');
    // 정상 이익률의 분해를 검사할 수 있는 모양으로 (가이드라인 7.3절, SCHEMA.md 6.6절)
    const MP = s.analysis.mn_parts, num = v => typeof v === 'number' && isFinite(v), rng = v => Array.isArray(v) && v.length === 2 && v.every(num);
    if ('mn' in p) {
      if (!MP) out.push('analysis.mn_parts가 없습니다. 정상 이익률을 나눈 매출총이익률과 판매관리비 비율, 각각의 과거 10년 범위를 적으면 검사 도구가 대조합니다 (가이드라인 7.3절, SCHEMA.md 6.6절).');
      else if (!num(MP.gm) || !num(MP.sga) || !rng(MP.gm_range) || !rng(MP.sga_range)) out.push('analysis.mn_parts의 모양이 다릅니다. {gm, sga, gm_range: [최저, 최고], sga_range: [최저, 최고]}로 적습니다 (SCHEMA.md 6.6절).');
      else {
        if (Math.abs(MP.gm - MP.sga - p.mn) > 0.051) out.push('mn_parts의 매출총이익률 ' + MP.gm + '% − 판매관리비 ' + MP.sga + '% = ' + VE.F(MP.gm - MP.sga, 2) + '%가 정상 이익률 ' + p.mn + '%와 다릅니다 (가이드라인 7.3절).');
        const off = [];
        if (MP.gm < MP.gm_range[0] || MP.gm > MP.gm_range[1]) off.push('매출총이익률 ' + MP.gm + '% (과거 ' + MP.gm_range.join('~') + '%)');
        if (MP.sga < MP.sga_range[0] || MP.sga > MP.sga_range[1]) off.push('판매관리비 ' + MP.sga + '% (과거 ' + MP.sga_range.join('~') + '%)');
        if (off.length) out.push('정상 이익률을 나눈 값이 과거 10년 범위 밖입니다: ' + off.join(', ') + '. 분해는 기준값을 구한 자료에서 가져오고, 범위 밖의 값은 사유를 가정표에 적습니다 (가이드라인 7.3절).');
      }
      // 해자 판단과 이익률 (가이드라인 4.7절)
      const MO = s.analysis.moat;
      if (!MO) out.push('analysis.moat가 없습니다. 해자 판단(none, narrow, wide)과 업종값, 동종 기업의 영업이익률을 적으면 검사 도구가 정상 이익률과 대조합니다 (가이드라인 4.7절, SCHEMA.md 6.6절).');
      else if (!VE.modern(s) && (!['none', 'narrow', 'wide'].includes(MO.judgment) || !(num(MO.industry) || num(MO.peer)))) out.push('analysis.moat의 모양이 다릅니다. {judgment: none | narrow | wide, industry: 업종값, peer: 동종 기업 값}으로 적습니다 (SCHEMA.md 6.6절).');
      else if (MO.judgment === 'none' && s.template_version !== VE.VER) {   // 1.9는 엔진의 발행 검사가 없음·유보를 함께 막는다 (MOAT_MARGIN, MOAT_ROIC)
        const ref = Math.max(num(MO.industry) ? MO.industry : -Infinity, num(MO.peer) ? MO.peer : -Infinity);
        if (ref > 0 && p.mn > ref * 1.5 + 1e-9) out.push('해자 판단이 "없음"인데 정상 이익률 ' + p.mn + '%가 업종·동종 값 ' + ref + '%의 ' + VE.F(p.mn / ref, 2) + '배입니다(기준 1.5배). 정상 이익률을 업종·동종 값 쪽으로 내리거나, 해자 판단을 "있음"으로 바꾸고 근거와 버티는 기간을 적습니다 (가이드라인 4.7절).');
        if (p.roc - r.wT * 100 > 0.05) out.push('해자 판단이 "없음"인데 안정기 투하자본이익률 ' + p.roc + '%가 안정기 자본비용 ' + VE.F(r.wT * 100, 2) + '%보다 높습니다 (가이드라인 4.7·7.6절).');
      }
      if (MO) moatLint(MO, out);
      moatLeadLint(s, out);
    }
    const noL = N.links.map((c, i) => c ? null : (i + 1) + '장').filter(Boolean);
    for (let i = N.links.length; i < 7; i++) noL.push((i + 1) + '장');
    if (noL.length) out.push('연결표(link)가 없는 장: ' + noL.join(', ') + ' (가이드라인 4.0절, SCHEMA.md 4.3절).');
    const linked = new Set(N.linked), must = new Set(['g1', 'gr', 'mn', 's2c', 'roc'].filter(k => k in p));
    for (const x of VE.arr(s.scenarios)) for (const k in x.set || {}) if (x.set[k] !== p[k]) must.add(k);
    const unl = [...must].filter(k => !linked.has(k));
    if (unl.length) out.push('어느 장의 연결표에도 나오지 않는 입력값: ' + unl.join(', ') + '. 핵심 입력값과 시나리오가 바꾼 입력값은 근거가 되는 장과 이어져야 합니다 (가이드라인 4.0절).');
    // 독자를 위한 점검 (가이드라인 0.1·4.2·14.8절)
    firstItemLint(s, out);
    const vis = [s.summary, VE.arr(s.sections).map(x => x.blocks), s.catalysts, s.catalyst_notes, s.story, s.valuation, VE.arr(s.scenarios).map(x => [x.when, x.story]), s.risks, s.conclusion, s.mos, s.views];
    // 아이콘 이름(icon)과 차트 종류(kind)는 화면에 글자로 나오지 않으므로 뺀다
    const flatStr = o => typeof o === 'string' ? o : Array.isArray(o) ? o.map(flatStr).join(' \n ') : o && typeof o === 'object' ? Object.entries(o).filter(([k]) => k !== 'icon' && k !== 'kind').map(([, v]) => flatStr(v)).join(' \n ') : '';
    const rawK = {};
    for (const m of flatStr(vis).replace(/\{\{[^}]*\}\}/g, '').matchAll(/(?<![A-Za-z0-9_.])([a-z][a-zA-Z0-9]{1,8})(?![A-Za-z0-9_(])/g)) if (m[1] in p) rawK[m[1]] = (rawK[m[1]] || 0) + 1;
    // 숫자 표기 (가이드라인 14.2절). {{in.key}}는 값으로 바꿔서 본다
    const shown = flatStr(vis).replace(/\{\{\s*in\.(\w+)\s*\}\}/g, (m, k) => k in p ? String(p[k]) : '').replace(/\{\{[^}]*\}\}/g, '').replace(/https?:\S+/g, '');
    const bad = new Set();
    for (const m of shown.matchAll(/(?<![\d,.])\d+\.\d{3,}\s*(?:억원|조원|백만원|%p|%|배|원)/g)) bad.add(m[0].replace(/\s+/g, ''));
    for (const m of shown.matchAll(/(?<![\d,.])\d{4,}(?:\.\d+)?\s*(?:억원|조원|백만원|원|주(?![가주총식])|명)/g)) bad.add(m[0].replace(/\s+/g, ''));
    if (bad.size) out.push('본문의 숫자 표기 ' + bad.size + '곳: ' + [...bad].slice(0, 8).join(', ') + (bad.size > 8 ? ' 등' : '') + '. 네 자리 이상에는 쉼표를 넣고 금액과 비율의 소수 자리를 줄입니다 (가이드라인 14.2절).');
    const rk = Object.entries(rawK).sort((a, b) => b[1] - a[1]);
    if (rk.length) out.push('본문에 입력값 key가 그대로 나옵니다: ' + rk.map(x => x[0] + ' ' + x[1] + '회').join(', ') + '. 독자가 읽는 글에는 "정상 영업이익률"처럼 이름으로 적습니다. 장 끝 연결표의 둘째 칸만 key로 적습니다 (가이드라인 14.8절).');
    politeLint(texts, out);
    if (Math.abs(p.roc - r.wT * 100) < 0.05 && r.roic > 2 * r.wT) out.push('안정기 ROIC를 자본비용과 같게 뒀는데 10년차 투하자본이익률 ' + VE.F(r.roic * 100, 1) + '%가 안정기 자본비용 ' + VE.F(r.wT * 100, 2) + '%의 ' + VE.F(r.roic / r.wT, 1) + '배입니다. 해자 판단과 정상 이익률이 맞는지, 장부에 잡히지 않는 자산이 많은 업종인지 사유를 확인하세요 (가이드라인 4.7·7.6절).');
  }
  modelLint(s, out);
  return out;
}
const lints = !ok ? [] : brief ? lintBrief(loaded.spec) : lint(loaded.spec, res.p, r0);
// 부문표 (가이드라인 7.11절). analysis.segments를 적은 YAML에만 건다.
const seg = res.segments;
if (seg && res.status === 'LEGACY') lints.push(...seg.issues);
// 증분 이익률 (가이드라인 7.3절). 참고값이며 analysis.history의 모양이 다를 때만 지적한다.
const inc = ok && !brief ? incrementalMargin(loaded.spec, res.p, r0, VE) : null;
if (inc) lints.push(...inc.issues);
const checks = ok && brief ? { narrative: narrative(loaded.spec) } : ok ? {
  operating_value: r0.opb, reinvestment_10y: r0.reinv, revenue_10y_ratio: r0.rows[9].rev / res.p.rev0, roic_10y: r0.roic,
  ev_ebit_y1: r0.rows[0].ebit > 0 ? r0.opb / r0.rows[0].ebit : null, ev_nopat_y1: r0.rows[0].nopat > 0 ? r0.opb / r0.rows[0].nopat : null,
  bridge_sum: r0.adj, nci_value: 'nci' in res.p ? r0.nci : null,
  wacc_stable: r0.wT, rf_plus_erp: (res.p.rf + res.p.erp) / 100, roic_10y_to_wacc: r0.roic / r0.wT,
  narrative: narrative(loaded.spec)
} : null;
if (inc) checks.incremental_margin = { min_growth: inc.min_growth, projected: inc.projected, history: inc.history };
if (seg && checks) checks.segments = { blend: seg.blend, rows: seg.rows || null, sum: seg.sum === undefined ? null : seg.sum, consolidated: seg.consolidated === undefined ? null : seg.consolidated, diff: seg.diff === undefined ? null : seg.diff };
if (json) {
  const o = { file: rel, template_version: VE.VER, report_version: loaded.spec?.template_version ?? null,
    status: res.status, scope: res.scope, ok, issues: res.issues, errors: res.errors, warnings: res.warnings };
  if (ok && res.history) Object.assign(o, { comparable_history: res.history, impacts: res.impacts, monte_carlo: res.mc, downside: res.downside });
  if (brief) Object.assign(o, { stage: 'brief' }, ok ? { moat: loaded.spec.analysis.moat, price_check: loaded.spec.price_check, checks, lint: lints } : {});
  else if (ok) Object.assign(o, {
    base: res.base, base_rounded: round100(res.base),
    scenarios: res.scenarios.map(x => Object.assign({}, x, { value_rounded: round100(x.value) })),
    weighted: res.noProb ? null : res.weighted, weighted_rounded: res.noProb ? null : round100(res.weighted),
    weighted_floor: res.noProb ? null : res.weightedFloor, weighted_floor_rounded: res.noProb ? null : round100(res.weightedFloor),
    implied_alt: res.impliedAlt,
    project: r0.pj ? { value: r0.pj.val, capex: r0.pj.cap, simple_return: r0.pj.sret } : null,
    implied: res.implied.t, calc_warnings: res.calcWarnings, checks, lint: lints
  });
  // 파이프로 받는 쪽이 다 읽기 전에 process.exit()로 끝내면 출력이 64KB에서 잘린다.
  // 종료 코드만 정해 두고 출력이 다 나간 뒤 스스로 끝나게 한다. 아래의 글자 출력도 같다.
  process.exitCode = ok ? 0 : 1;
  console.log(JSON.stringify(o, null, 2));
  return;
}

console.log('파일: ' + rel);
console.log('발행 검사 '+VE.VER+' · '+res.scope+' · '+(res.status==='LEGACY'?'구버전·신규 검증 미적용':res.status));
res.issues.forEach(x => console.log('  '+x.severity+' ['+x.rule+'] '+x.path+' · '+x.message));
if (!ok) { process.exitCode = 1; return; }
if (brief) {
  const b = loaded.spec, mo = b.analysis.moat, pc = b.price_check, N = checks.narrative, nf = v => VE.F(v, 0);
  const jn = { none: '확인된 해자 없음', narrow: '해자 있음(좁음)', wide: '해자 있음(넓음)', deferred: '판단 유보' }[mo.judgment];
  console.log('회사: ' + b.meta.company + (b.meta.price_date ? ' · 주가 기준일 ' + b.meta.price_date : ''));
  console.log('해자 판단: ' + jn + (mo.years === undefined && VE.modern(b) ? ' · 지표 N/A · '+mo.reason : ' · 과거 ' + (mo.years || 10) + '년 평균 영업이익률 ' + mo.margin_avg + '%'
    + ' (업종 ' + (typeof mo.industry === 'number' ? mo.industry + '%' : '없음') + ', 동종 ' + (typeof mo.peer === 'number' ? mo.peer + '%' : '없음') + ')'
    + ' · 투하자본이익률이 자본비용을 넘은 해 ' + mo.roic_years + '/' + (mo.years || 10) + ' · 영업적자 ' + mo.loss_years + '년'));
  const mb = moatBasis(mo), ST = { none: '모두 불리', has: '모두 유리', unconfirmed: '모두 유리(10년 확인 없음)', confirm_failed: '모두 유리하나 10년 확인에서 엇갈림', mixed: '엇갈림' };
  if (mb) console.log('해자 지표의 기준: ' + (mb.cur ? '최근 ' + mb.years + '년 · 이익률은 ' + mb.refName + ' ' + mb.ref + '%와 대조 (2026-11-30 기준)' : '과거 ' + mb.years + '년 · 이익률은 ' + mb.refName + ' ' + mb.ref + '%와 대조 (2026-11-30 전의 기준. 새 보고서는 years: 5로 적습니다)')
    + (mb.cur ? ' · 내러티브: ' + ({ none: '서지 않음', candidate: '섰음(원천은 후보)', confirmed: '섰음(증거 확인)' }[mo.narrative] || '적지 않음') : '')
    + ' · 세 지표: ' + ST[mb.state]
    + (Array.isArray(mo.excluded) && mo.excluded.length ? ' · 외부 충격으로 뺀 해: ' + mo.excluded.join(', ') : '')
    + (mo.confirm && typeof mo.confirm.years === 'number' ? ' · ' + mo.confirm.years + '년 확인: 넘은 해 ' + mo.confirm.roic_years + ', 영업적자 ' + mo.confirm.loss_years + '년' : ''));
  const price = (k,unit) => Number.isFinite(pc[k]) ? pc[k]+unit : 'N/A ('+pc.reasons?.[k]+')';
  console.log('가격 점검: 주가순자산비율 ' + price('pbr','배') + ', 순현금·금융자산 ÷ 시가총액 ' + price('net_cash_pct','%'));
  if (N.folded.some(x => x > 0)) console.log('접는 상자 안의 글자 (위 장별 글자 수에 포함): ' + N.folded.map(nf).join(' · ') + '자');
  console.log('1~5장 (가이드라인 4.0절): ' + N.chars.map(nf).join(' · ') + '자, 합계 ' + nf(N.total) + '자, 수치 ' + N.numbers + '개, 표 ' + N.tables.reduce((a, c) => a + c, 0) + '개(' + N.table_rows + '행), 3단 '
    + N.cols.reduce((a, c) => a + c, 0) + '개, 차트 ' + N.charts + '개, "미확인" 표현 ' + N.unknown + '회(미확인으로 닫은 필수 요소 ' + N.closed.length + '개)');
  if (N.acronyms.length) console.log('  풀이 없이 처음 나온 영문 약어 (1~5장, 확인용): ' + N.acronyms.slice(0, 20).join(', ') + (N.acronyms.length > 20 ? ' 외 ' + (N.acronyms.length - 20) + '종' : ''));
  if (lints.length) lints.forEach(x => console.log('  점검: ' + x));
  else console.log('문장·구성 점검: 지적 없음');
  console.log('전체 보고서로 이어 가려면 stage와 price_check를 지우고 작업 A의 3단계(전체 평가)부터 진행합니다.');
  return;
}

const s = loaded.spec, p = res.p, r = res.r, { F, W, PC } = VE;
const pad = (t, n) => t + ' '.repeat(Math.max(0, n - [...t].reduce((a, c) => a + (c.charCodeAt(0) > 0x2e7f ? 2 : 1), 0)));
const line = (name, v) => console.log('  ' + pad(name, 18) + W(v).padStart(12) + '   ' + (v > 0 ? '현재가 대비 ' + PC(v / p.px - 1) : '가치 0 이하'));
console.log('회사: ' + (s.meta.company || '(이름 없음)') + ' · 단위 ' + s.meta.unit + (VE.isLtm(s) ? ' · 출발 실적 최근 12개월(' + VE.ltmEnd(s) + '까지)' : ' · 기준 연도 ' + s.meta.base_year) + ' · 현재가 ' + F(p.px) + '원');
console.log('주당가치 (100원 단위 반올림)');
line('입력 기본값', res.base);
res.scenarios.forEach(x => line(x.name + (res.noProb ? '' : ' (' + x.prob + '%)'), x.value));
if (res.noProb) console.log('  확률가중 가치와 확률 민감도 N/A');
else {
  line('확률가중', res.weighted);
  if (res.scenarios.some(x => !(x.value > 0))) line('0 이하를 0으로', res.weightedFloor);
}
const R = s.analysis.reverse_dcf;
if (res.downside) {
  const d = res.downside, pct = x => F(x * 100, 1) + '%';
  const label = (d.conditional ? '조건부 ' : '') + (d.type === 'scenario' ? '시나리오 기반 안전마진 기준 (분포 미산출)' : '모형 기반 안전마진 기준');
  console.log(d.type ? label + ' ' + pct(d.criterion) + ' · ' + (d.type === 'model' ? '분포 중앙값' : '기본 가치') + ' 대비 현재 안전마진 ' + pct(d.mos) + (d.conditional ? ' · 빠진 위험: ' + d.omitted : '') : '안전마진 기준 및 비교 N/A · ' + d.reason);
}
const sized = (res.impacts || []).filter(a => typeof a.width === 'number').sort((a, b) => b.width - a.width);
if (s.template_version === VE.VER && !VE.isBrief(s)) {
  const runs = VE.marginRuns(s);
  if (runs.length) console.log('과거 평균 이익률의 오차 (정상 이익률 변동의 상한 · 표준편차 ÷ √n): ' +
    runs.map(e => e.group + ' ' + e.from + '~' + e.to + '년 ±' + F(e.se, 2) + '%p (평균 ' + F(e.mean, 2) + '%, 표준편차 ' + F(e.sd, 2) + '%p, ' + e.n + '개)').join(' · '));
}
const freq = s.template_version === VE.VER && VE.probFrequency(s);
if (freq) {
  console.log('과거 빈도 대조 (표본 ' + s.analysis.probability.reference.n + '개 · 빈도 → 채택 확률): ' +
    freq.map(r => r.name + ' ' + F(r.freq, 0) + '% → ' + F(r.prob, 0) + '%' + (Math.abs(r.gap) > VE.REFERENCE_GAP ? ' (사유 있음)' : '')).join(', '));
} else if (s.template_version === VE.VER && s.analysis?.probability?.reference?.unavailable) {
  console.log('과거 빈도 대조: 없음 · ' + s.analysis.probability.reference.unavailable);
}
if (sized.length) {
  const mark = { material: '중요', immaterial: '중요하지 않음', undetermined: '미정' };
  const one = a => a.key + ' ' + (a.width_ratio === null ? W(a.width) : F(a.width_ratio * 100, 1) + '%') + ' ' + mark[a.declared] + (a.conclusion_change ? '·결론 변화' : '');
  console.log('입력별 주당가치 폭 (기본값에서 범위 양 끝, 큰 순서 · 작성자가 적은 중요도): ' + sized.slice(0, 10).map(one).join(', ') +
    (sized.length > 10 ? ' 외 ' + (sized.length - 10) + '개' : ''));
}
for (const a of res.impacts || []) {
  const b = a.results.find(x => x.path === 'inputs');
  console.log('  '+a.key+' 채택값 / 하한 / 상한 · 지분가치 '+b.equity.map(x=>F(x,2)).join(' / ')+' '+s.meta.unit+' · 주당가치 '+b.per_share.map(W).join(' / '));
}
console.log('역DCF: 현재가가 정당화되는 ' + (R.name || R.var) + ' ' + res.implied.t + ' (기본 가정 ' + p[R.var] + ')');
const L = VE.lab(s);
if (typeof R.benchmark === 'number') console.log('  비교 기준: ' + R.benchmark + (L[R.var] ? L[R.var][3] : '') + (R.benchmark_label ? ' (' + R.benchmark_label + ')' : ''));
res.impliedAlt.forEach(a => console.log('  ' + a.label + ': ' + (L[a.k] ? L[a.k][1] : a.k) + ' ' + F(a.v, 1) + (L[a.k] ? L[a.k][3] : '') + (a.edge < 0 ? ' 이하' : a.edge > 0 ? ' 이상' : '')));
console.log('자기자본비용 ' + F(r.coe * 100, 2) + '%, 안정기 자본비용 ' + F(r.wT * 100, 2) + '% (무위험이자율 + 주식위험프리미엄 ' + F(p.rf + p.erp, 2) + '%), 터미널 비중 ' + F(r.pvtv / r.opb * 100, 0) + '%');
if (r.px) console.log('가격·환율 배수 ' + F(r.fm, 3) + '배 (환율 ' + F(r.fxr, 3) + ' × 가격 ' + F(r.pxr, 3) + '), 이익률 조정 ' + (r.madj >= 0 ? '+' : '') + F(r.madj, 2) + '%p');
if (r.pj) console.log('신규 사업 블록 ' + F(r.pj.val, 2) + s.meta.unit + (r.pj.sret !== null ? ', 단순 세후 수익률 ' + F(r.pj.sret * 100, 1) + '% (투자 합계 ' + F(r.pj.cap, 2) + s.meta.unit + ')' : ''));
const U = s.meta.unit, mult = v => v === null ? '해당 없음' : F(v, 1) + '배';
console.log('현실성 점검값 (가이드라인 10장): 영업가치 ' + F(checks.operating_value, 0) + U + ', 10년 누적 재투자 ' + F(checks.reinvestment_10y, 0) + U
  + ', ' + VE.yearName(s, 10) + ' 매출은 ' + (VE.isLtm(s) ? '최근 12개월의 ' : '기준 연도의 ') + F(checks.revenue_10y_ratio * 100, 0) + '%, 투하자본이익률 ' + F(checks.roic_10y * 100, 1) + '% (안정기 자본비용의 ' + F(checks.roic_10y_to_wacc, 1) + '배)');
console.log('  내포 배수: 영업가치 ÷ 1년차 영업이익 ' + mult(checks.ev_ebit_y1) + ', ÷ 1년차 세후영업이익 ' + mult(checks.ev_nopat_y1)
  + '. 브릿지 합계 ' + (checks.bridge_sum >= 0 ? '+' : '') + F(checks.bridge_sum, 0) + U
  + (checks.nci_value !== null ? ', 비지배지분 차감 ' + F(checks.nci_value, 0) + U + ' (영업가치의 ' + F(p.nci, 1) + '%)' : ''));
{
  // 증분 이익률: 늘어난 매출의 몇 %가 영업이익으로 남는가. 가정한 경로와 과거 실적을 나란히 찍는다 (가이드라인 7.3절).
  const pm = v => (v >= 0 ? '+' : '') + F(v, 1);
  const one = x => x.label + ' ' + (x.inc === null ? '구하지 않음(매출 ' + pm(x.growth) + '%, 이익률 ' + pm(x.margin_to - x.margin_from) + '%p)' : F(x.inc, 1) + '%' + (x.growth < 0 ? '(매출 감소)' : ''));
  const span = x => (x.inc === null ? '구하지 않음' : F(x.inc, 1) + '%' + (x.growth < 0 ? '(매출 감소)' : '')) + ' (매출 ' + pm(x.growth) + '%, 이익률 ' + F(x.margin_from, 1) + '% → ' + F(x.margin_to, 1) + '%)';
  const P = inc.projected, yr = n => VE.isLtm(s) ? n + '년차' : s.meta.base_year + n;
  console.log('증분 이익률 (영업이익 증가분 ÷ 매출 증가분. 가이드라인 7.3절. 참고값이며 매출 변화가 ' + inc.min_growth + '% 미만인 구간은 구하지 않음)');
  console.log('  가정 ' + yr(1) + '~' + yr(5) + ': ' + P.steps.slice(0, -5).map(one).join(' · ') + ' → 구간 ' + P.y1_5.label + ' ' + span(P.y1_5));
  console.log('  가정 ' + yr(6) + '~' + yr(10) + ': 구간 ' + P.y6_10.label + ' ' + span(P.y6_10));
  if (!P.linked) console.log('  1년차(' + yr(1) + ')는 뺐습니다: ' + P.why + '.');
  if (inc.history) console.log('  과거 ' + inc.history.total.label.replace('→', '~') + ': ' + inc.history.steps.map(one).join(' · ') + ' → 구간 ' + inc.history.total.label + ' ' + span(inc.history.total));
  else if (VE.modern(s)) console.log('  과거값: 같은 범위의 연속 비교 실적이 부족합니다.');
  else console.log(inc.issues.length ? '  과거값: analysis.history의 모양이 달라 견주지 못했습니다 (아래 점검).' : '  과거값: analysis.history가 없어 견주지 못했습니다. 연도별 매출과 영업이익을 적으면 나란히 찍습니다 (SCHEMA.md 6.6절).');
}
if (seg && seg.rows) {
  console.log('부문표 (가이드라인 7.11절): 사업별 영업가치 ' + seg.rows.map(x => x.name + ' ' + F(x.value, 0) + U + '(' + F(x.share * 100, 0) + '%)').join(' · ') + ', 합 ' + F(seg.sum, 0) + U
    + '. 연결 입력값으로 구한 영업가치' + (Object.keys(p).some(q => /^xre\d+$/.test(q)) ? '(추가 투자 제외)' : '') + '는 ' + F(seg.consolidated, 0) + U + '으로 합보다 ' + F(Math.abs(seg.diff) * 100, 1) + '% ' + (seg.diff < 0 ? '작음' : '큼'));
  console.log('  부문표의 베타: 비레버드 가중값 ' + F(seg.blend.beta_u, 2) + ', 차입 반영 ' + F(seg.blend.beta, 2) + ' (입력값 ' + p.beta + ')');
}
{
  const N = checks.narrative, nf = v => F(v, 0);
  if (N.folded.some(x => x > 0)) console.log('접는 상자 안의 글자 (위 장별 글자 수에 포함): ' + N.folded.map(nf).join(' · ') + '자');
  console.log('1~5장 (가이드라인 4.0절): ' + N.chars.map(nf).join(' · ') + '자, 합계 ' + nf(N.total) + '자, 수치 ' + N.numbers + '개, 표 ' + N.tables.reduce((a, b) => a + b, 0) + '개(' + N.table_rows + '행), 3단 '
    + N.cols.reduce((a, b) => a + b, 0) + '개, 차트 ' + N.charts + '개, "미확인" 표현 ' + N.unknown + '회(미확인으로 닫은 필수 요소 ' + N.closed.length + '개). 연결표 ' + (N.links.some(x => x) ? N.links.join('·') + '줄' : '없음'));
}
if (checks.narrative.acronyms.length) console.log('  풀이 없이 처음 나온 영문 약어 (1~5장, 확인용): ' + checks.narrative.acronyms.slice(0, 20).join(', ') + (checks.narrative.acronyms.length > 20 ? ' 외 ' + (checks.narrative.acronyms.length - 20) + '종' : ''));
if (res.status === 'LEGACY') {
  if (res.calcWarnings.length) res.calcWarnings.forEach(x => console.log('  계산기 경고: ' + x));
  else console.log('계산기 경고: 없음');
}
if (lints.length) lints.forEach(x => console.log('  점검: ' + x));
else console.log('문장·구성 점검: 지적 없음');
