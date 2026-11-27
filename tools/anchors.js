#!/usr/bin/env node
// 공통 기준값(anchors/*.json)을 이름표를 붙여 출력한다. 값은 다모다란의 세계(Global) 자료다.
//   node tools/anchors.js industry "<업종 이름>" [--all]      업종의 값. --all이면 원자료의 나머지 칸도
//   node tools/anchors.js list [낱말]                         업종 이름 목록
//   node tools/anchors.js erp <나라> [<나라> ...] [--jan]      나라별 총 ERP. 기본은 가장 새 자료(7월본), --jan이면 1월본
//   node tools/anchors.js rating <이자보상배율> [--large]      합성 등급. 기본은 작은 기업 표
//   모든 명령에 --json을 붙이면 JSON으로 낸다.
// 끝 코드: 0 찾음, 1 이름을 찾지 못함, 2 사용법 오류
// JSON은 tools/anchors_build.py가 만든다. 비율은 소수로 들어 있고 여기서 %로 바꿔 보여 준다.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'anchors');
const USAGE = `사용법:
  node tools/anchors.js industry "<업종 이름>" [--all] [--json]
  node tools/anchors.js list [낱말] [--json]
  node tools/anchors.js erp <나라> [<나라> ...] [--jan] [--json]
  node tools/anchors.js rating <이자보상배율> [--large] [--json]`;

const argv = process.argv.slice(2);
const flags = new Set(argv.filter(a => a.startsWith('--')));
const pos = argv.filter(a => !a.startsWith('--'));
const cmd = pos.shift();
const asJson = flags.has('--json');

function usage(msg) {
  if (msg) console.error(msg);
  console.error(USAGE);
  process.exit(2);
}

// anchors/<prefix>_<YYYY-MM>.json 가운데 가장 새 것. month를 주면 그 달의 것 가운데 가장 새 것.
function load(prefix, month) {
  const re = new RegExp('^' + prefix + '_(\\d{4})-(\\d{2})\\.json$');
  const files = (fs.existsSync(DIR) ? fs.readdirSync(DIR) : []).filter(f => re.test(f) && (!month || re.exec(f)[2] === month)).sort();
  if (!files.length) {
    console.error(`anchors/${prefix}_${month ? 'YYYY-' + month : 'YYYY-MM'}.json이 없습니다. tools/anchors_build.py로 만듭니다.`);
    process.exit(2);
  }
  const file = files[files.length - 1];
  const doc = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
  doc.file = 'anchors/' + file;
  return doc;
}

function fmt(v, unit, decimals) {
  if (v === null || v === undefined) return '없음 (원자료 NA)';
  if (unit === 'ratio') return (v * 100).toFixed(decimals === undefined ? 2 : decimals) + '%';
  if (unit === 'count') return Math.round(v).toLocaleString('en-US');
  if (unit === 'usd_million') return Math.round(v).toLocaleString('en-US') + ' 백만 달러';
  if (unit === 'multiple') return v.toFixed(decimals === undefined ? 4 : decimals) + '배';
  if (unit === 'number') return v.toFixed(decimals === undefined ? 2 : decimals);
  return String(v);
}
const pct = v => fmt(v, 'ratio');

function lev(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}
const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// 이름이 정확히 맞지 않을 때 보여 줄 비슷한 이름. 낱말이 겹치거나 철자가 가까운 순서.
function similar(q, names, n = 8) {
  const nq = norm(q), qt = nq.split(' ').filter(Boolean);
  const scored = names.map(name => {
    const nn = norm(name), nt = nn.split(' ');
    let s = nq && (nn.includes(nq) || nq.includes(nn)) ? 3 : 0;
    for (const t of qt) {
      if (nt.includes(t)) s += 2;
      else if (t.length >= 3 && nt.some(x => x.startsWith(t) || (x.length >= 3 && t.startsWith(x)))) s += 1.5;
      else if (t.length >= 4 && nt.some(x => lev(x, t) <= (t.length > 6 ? 2 : 1))) s += 1;
    }
    return { name, s, d: lev(nn, nq) / Math.max(nn.length, nq.length, 1) };
  });
  const hit = scored.filter(x => x.s > 0).sort((a, b) => b.s - a.s || a.d - b.d);
  const out = hit.length ? hit : scored.filter(x => x.d <= 0.6).sort((a, b) => a.d - b.d);
  return out.slice(0, n).map(x => x.name);
}
// 대소문자만 다른 이름은 같은 이름으로 본다.
const findName = (q, names) => names.find(n => n === q) || names.find(n => n.toLowerCase() === String(q).trim().toLowerCase());

function head(doc) {
  const m = doc.meta;
  return {
    name: m.name, region: m.region, region_ko: m.region_ko, source_updated: m.source_updated,
    source_update_note: m.source_update_note || m.source_updated_note || undefined,
    retrieved: m.retrieved, saved: m.saved, file: doc.file,
    sources: m.sources.map(s => ({ file: s.file, url: s.url, updated_in_file: s.updated_in_file, file_last_saved: s.file_last_saved })),
  };
}
function headLines(doc) {
  const m = doc.meta;
  const upd = m.source_updated ? m.source_updated + (m.source_update_note ? ` (${m.source_update_note})` : '')
    : `파일에 없음 (파일의 마지막 저장일 ${String(m.sources[0].file_last_saved).slice(0, 10)})`;
  return [`${m.name} · ${m.region_ko}`, `갱신일 ${upd} · 받은 날 ${m.retrieved} · ${doc.file}`];
}
const out = o => console.log(JSON.stringify(o, null, 2));

// ---------- industry ----------
function industry() {
  if (pos.length !== 1) usage('업종 이름을 하나 적습니다. 빈칸이 있으면 따옴표로 묶습니다.');
  const doc = load('damodaran_global');
  const names = Object.keys(doc.industries);
  const name = findName(pos[0], names);
  if (!name) {
    const sim = similar(pos[0], names);
    if (asJson) out({ meta: head(doc), error: 'not_found', query: pos[0], similar: sim });
    else {
      console.error(`업종 "${pos[0]}"이 없습니다. 이름을 정확히 적습니다.`);
      console.error(sim.length ? '비슷한 이름:\n' + sim.map(s => '  ' + s).join('\n') : '비슷한 이름이 없습니다. node tools/anchors.js list 로 전체 목록을 봅니다.');
    }
    process.exit(1);
  }
  const rec = doc.industries[name], all = flags.has('--all');
  const groups = [];
  for (const [g, cols] of Object.entries(doc.columns)) {
    const items = [];
    for (const [key, c] of Object.entries(cols)) {
      if (!(key in rec[g]) || (!c.core && !all)) continue;
      items.push({ group: g, key, ko: c.ko, source: c.source, header: c.header, value: rec[g][key], unit: c.unit, decimals: c.decimals, role: c.role, role_ko: c.role_ko });
    }
    groups.push({ g, items });
  }
  const A = doc.meta.assumptions;
  if (asJson) {
    return out({
      meta: head(doc), industry: name,
      values: groups.flatMap(x => x.items).map(({ decimals, ...v }) => v),
      assumptions: A, notes: rec.notes || [],
    });
  }
  const L = headLines(doc);
  L.push(`업종: ${name}`);
  for (const { g, items } of groups) {
    if (!items.length) continue;
    const same = g === 'roc' && doc.meta.checks.roc_eva_equals_fundgr ? ' (EVAGlobal.xls의 ROC와 같다)' : '';
    L.push('', `[${doc.meta.groups_ko[g] || g}] ${[...new Set(items.map(i => i.source))].join(', ')}${same}`);
    if (g === 'wacc') L.push(`  표의 전제: 무위험이자율 ${pct(A.wacc.riskfree_rate)}, 주식위험프리미엄 ${pct(A.wacc.equity_risk_premium)} (${A.wacc.basis}), 세계 부도 스프레드 ${pct(A.wacc.global_default_spread)}, 한계세율 ${pct(A.wacc.marginal_tax_rate)}`);
    let gap = false;
    for (const i of items) {
      const line = `  ${i.ko} [${i.header}]: ${fmt(i.value, i.unit, i.decimals)}`;
      if (i.role_ko) {
        L.push('', `${line}   <== ${i.role_ko}`);
        gap = true;
      } else {
        if (gap) L.push('');
        L.push(line);
        gap = false;
      }
    }
  }
  if (rec.notes) L.push('', ...rec.notes.map(n => '주의: ' + n));
  if (!all) L.push('', '원자료의 나머지 칸은 --all로 봅니다.');
  console.log(L.join('\n'));
}

// ---------- list ----------
function list() {
  const doc = load('damodaran_global');
  const word = pos.join(' ').toLowerCase();
  const names = Object.keys(doc.industries).filter(n => n.toLowerCase().includes(word));
  if (asJson) out({ meta: head(doc), word: word || null, industries: names });
  else {
    console.log(headLines(doc).join('\n'));
    console.log(`업종 ${names.length}개${word ? ` ("${pos.join(' ')}"이 든 것)` : ' (Total Market 두 행 포함)'}`);
    console.log(names.map(n => '  ' + n).join('\n'));
  }
  process.exit(names.length ? 0 : 1);
}

// ---------- erp ----------
function erp() {
  const doc = load('country_risk', flags.has('--jan') ? '01' : undefined);
  const m = doc.meta, names = Object.keys(doc.countries);
  if (!pos.length) usage('나라 이름을 하나 이상 적습니다. 예: erp Korea "United States" France');
  const found = [], missing = [];
  for (const q of pos) {
    const name = findName(q, names);
    if (!name) { missing.push({ query: q, similar: similar(q, names) }); continue; }
    const r = doc.countries[name];
    found.push({
      country: name, total_erp: r.total_erp, country_risk_premium: r.country_risk_premium, default_spread: r.default_spread,
      moodys_rating: r.moodys_rating, rating_imputed: r.rating_imputed || false,
      table: r.table, table_ko: m.tables_ko[r.table], prs_score: r.table === 'prs' ? r.prs_score : undefined,
      total_erp_cds: r.total_erp_cds, country_risk_premium_cds: r.country_risk_premium_cds, cds_spread: r.cds_spread,
    });
  }
  const top = { mature_market_erp: m.mature_market_erp, us_erp: m.us_erp, equity_volatility_multiplier: m.equity_volatility_multiplier };
  if (asJson) out({ meta: { ...head(doc), ...top, formula: m.formula }, columns: doc.columns, countries: found, not_found: missing });
  else {
    const L = headLines(doc), C = doc.columns;
    L.push(`성숙시장 프리미엄 ${pct(top.mature_market_erp)} · 미국 ERP ${pct(top.us_erp)} · 주식 변동성 배수 ${top.equity_volatility_multiplier.toFixed(4)}`);
    L.push(`원자료 칸: 총 ERP [${C.rating.total_erp.header}], 국가위험프리미엄 [${C.rating.country_risk_premium.header}], 부도 스프레드 [${C.rating.default_spread.header}], 등급 [${C.rating.moodys_rating.header}]`);
    if (found.some(f => f.table === 'prs')) L.push(`PRS 표의 칸: 총 ERP [${C.prs.total_erp.header}], 국가위험프리미엄 [${C.prs.country_risk_premium.header}], 부도 스프레드 [${C.prs.default_spread.header}], 점수 [${C.prs.prs_score.header}]`);
    L.push('');
    for (const f of found) {
      const rating = f.table === 'prs' ? `등급 없음 · ${f.table_ko}, 점수 ${f.prs_score}`
        : `무디스 등급 ${f.moodys_rating}${f.rating_imputed ? ' (무디스 등급이 없어 S&P·Fitch 등급에서 환산)' : ''} · ${f.table_ko}`;
      L.push(`${f.country}: 총 ERP ${pct(f.total_erp)} · 국가위험프리미엄 ${pct(f.country_risk_premium)} · 부도 스프레드 ${pct(f.default_spread)} · ${rating}`);
    }
    console.log(L.join('\n'));
    for (const x of missing) {
      console.error(`나라 "${x.query}"이 없습니다.` + (x.similar.length ? ' 비슷한 이름: ' + x.similar.join(', ') : ' 비슷한 이름이 없습니다.'));
    }
  }
  process.exit(missing.length ? 1 : 0);
}

// ---------- rating ----------
function rating() {
  const icr = Number(pos[0]);
  if (pos.length !== 1 || !Number.isFinite(icr)) usage('이자보상배율을 숫자 하나로 적습니다. 예: rating 6.2');
  const doc = load('ratings');
  const selected = flags.has('--large') ? 'large' : 'small';
  const results = {};
  for (const [key, t] of Object.entries(doc.tables)) {
    // 하한 이상인 행 가운데 맨 아래 행 (원자료 엑셀의 VLOOKUP과 같다)
    const row = [...t.rows].reverse().find(r => icr >= r.gt) || t.rows[0];
    results[key] = { table_ko: t.ko, title: t.title, rating: row.rating, moodys: row.moodys, sp: row.sp, spread: row.spread, gt: row.gt, lte: row.lte };
  }
  if (asJson) return out({ meta: { ...head(doc), size_rule: doc.meta.size_rule, lookup_rule: doc.meta.lookup_rule }, interest_coverage: icr, selected, result: results[selected], results });
  const L = headLines(doc);
  L.push(`이자보상배율 ${icr} · 기준: ${doc.meta.lookup_rule}`, '');
  for (const key of [selected, ...Object.keys(results).filter(k => k !== selected)]) {
    const r = results[key], c = doc.columns[key];
    const lo = r.gt <= -99999 ? '하한 없음' : `${r.gt} 이상`, hi = r.lte >= 99999 ? '상한 없음' : `${r.lte} 이하`;
    L.push(`${key === selected ? '선택' : '참고'} · ${r.table_ko} [${r.title}]`);
    L.push(`  합성 등급 [${c.rating.header}]: ${r.rating}`);
    L.push(`  부도 스프레드 [${c.spread.header}]: ${pct(r.spread)}`);
    L.push(`  구간 [${c.gt.header} · ${c.lte.header}]: ${lo}, ${hi}`);
  }
  console.log(L.join('\n'));
}

if (!cmd || flags.has('--help')) usage();
else if (cmd === 'industry') industry();
else if (cmd === 'list') list();
else if (cmd === 'erp') erp();
else if (cmd === 'rating') rating();
else usage(`모르는 명령: ${cmd}`);
