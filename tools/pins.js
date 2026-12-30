#!/usr/bin/env node
// 고정 목록(dist/pinned.txt)을 docs/고정목록.md의 규칙으로 고른다. 계산은 템플릿의 엔진으로 한다.
//   node tools/pins.js            후보 표와 고른 결과를 보인다 (파일을 바꾸지 않는다)
//   node tools/pins.js --write    dist/pinned.txt를 고친다
//   node tools/pins.js --all      1.9 전체 보고서 모두의 시나리오별 가치와 종가의 차이를 보인다
// 3단계 등급은 사람이 판단해 docs/고정목록.md의 "3단계 등급의 근거" 표에 적은 것을 읽는다.
// 끝 코드: 0 정상, 1 고를 수 없음(기준일이 다름, 등급 없음), 2 사용법 오류
const fs = require('fs');
const path = require('path');
const { ROOT, loadEngine, loadSpec, publication, isBrief } = require('./lib');

const RULE = { count: 4, weighted: 1, bear: 0, harsh: 0, keep: 0.1 };
const SOURCE = { confirmed: '확인', candidate: '후보' };

// 브릿지의 항목 [key, 이름, 금액, 부호]. 보고서에 따라 묶음 안에 들어 있다.
function bridgeItems(node, out = []) {
  if (Array.isArray(node) && typeof node[0] === 'string' && typeof node[2] === 'number' && Math.abs(node[3]) === 1) out.push(node);
  else if (node && typeof node === 'object') Object.values(node).forEach(x => bridgeItems(x, out));
  return out;
}

// 2단계: 더하는 항목을 0으로, 베타를 1 이상으로 둔 기본 시나리오의 상승여력
function harshUp(VE, spec) {
  const p = VE.flat(spec), z = { ...p };
  for (const [key, , , sign] of bridgeItems(spec.bridge)) if (sign === 1 && p[key] > 0) z[key] = 0;
  z.beta = Math.max(1, p.beta);
  z.betaT = Math.max(1, p.betaT);
  return VE.engine(spec, z).vc / p.px - 1;
}

// "3단계 등급의 근거" 표에서 회사별 등급을 읽는다. "나쁨 ①"은 "나쁨"으로 본다.
function readGrades(text) {
  const from = text.indexOf('### 3단계 등급의 근거');
  if (from < 0) throw new Error('docs/고정목록.md에서 "3단계 등급의 근거"를 찾지 못했습니다.');
  const end = text.slice(from + 4).search(/\n#{2,3} /);
  const grades = {};
  for (const m of text.slice(from, end < 0 ? undefined : from + 4 + end).matchAll(/^\| ([^|]+?) \| (좋음|주의|나쁨)[^|]*\|/gm)) grades[m[1]] = m[2];
  return grades;
}

const group = c => c.source === 'confirmed' || c.grade === '좋음' ? '가' : '나';

// 규칙의 네 단계. 후보마다 결과(why)를 달고, 고른 것과 예비 후보를 돌려준다.
function choose(rows, pinned = [], rule = RULE) {
  const pass = [], out = [];
  for (const c of rows) {
    if (!(c.weighted >= rule.weighted) || !(c.bear >= rule.bear)) continue;
    c.group = group(c);
    if (!(c.harsh > rule.harsh)) c.why = '제외 (2단계)';
    else if (!c.grade) c.why = '등급 없음';
    else if (c.grade === '나쁨') c.why = '제외 (3단계)';
    (c.why ? out : pass).push(c);
  }
  pass.sort((a, b) => a.group.localeCompare(b.group, 'ko') || b.harsh - a.harsh);
  let picks = pass.slice(0, rule.count), rest = pass.slice(rule.count);
  // 같은 묶음에서 차이가 10%p 이내면 지금 고정된 회사를 둔다.
  for (const old of rest.filter(c => pinned.includes(c.html))) {
    const rival = picks.filter(c => !pinned.includes(c.html) && c.group === old.group && c.harsh - old.harsh <= rule.keep).pop();
    if (!rival) continue;
    picks = picks.map(c => c === rival ? old : c);
    rest = rest.map(c => c === old ? rival : c);
  }
  const order = c => pass.indexOf(c);
  picks.sort((a, b) => order(a) - order(b));
  rest.sort((a, b) => order(a) - order(b));
  picks.forEach(c => { c.why = '선정'; });
  rest.forEach((c, i) => { c.why = i ? '' : '예비 후보'; });
  return { picks, reserve: rest[0], rows: [...picks, ...rest, ...out], missing: out.filter(c => c.why === '등급 없음') };
}

function collect(VE, dir) {
  const latest = new Map(), failed = [];
  for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.yaml')).sort()) {
    const file = path.join(dir, name), loaded = loadSpec(file);
    if (loaded.error) { failed.push(name + ': ' + loaded.error); continue; }
    const s = loaded.spec;
    if (s.template_version !== VE.VER || isBrief(s)) continue;
    const key = String(s.meta.code || s.meta.company).slice(0, 6), old = latest.get(key);
    if (!old || String(s.meta.written) >= String(old.spec.meta.written)) latest.set(key, { name, file, loaded, spec: s });
  }
  const rows = [];
  for (const { name, file, loaded, spec: s } of latest.values()) {
    const res = publication(VE, file, loaded);
    if (res.errors.length) { failed.push(name + ': 발행 검사에 걸림'); continue; }
    const px = VE.flat(s).px, up = v => v / px - 1;
    const values = res.scenarios.map(x => ({ name: x.name, up: up(x.value) }));
    rows.push({ company: s.meta.company, html: name.replace(/\.yaml$/, '.html'), date: String(s.meta.price_date), px,
      moat: s.analysis.moat.judgment, source: s.analysis.moat.narrative, values, base: up(res.base), weighted: up(res.weighted),
      bear: Math.min(...values.map(x => x.up)), harsh: harshUp(VE, s) });
  }
  return { rows, failed };
}

const pc = v => (v >= 0 ? '+' : '') + (v * 100).toFixed(0).replace('-0', '0') + '%';

function main(argv) {
  const bad = argv.filter(a => !['--write', '--all'].includes(a));
  if (bad.length) { console.error('사용법: node tools/pins.js [--write | --all]'); return 2; }
  const { VE } = loadEngine();
  const { rows, failed } = collect(VE, path.join(ROOT, 'reports'));
  failed.forEach(x => console.error('빠짐: ' + x));
  if (argv.includes('--all')) {
    console.log('| 회사 | 종가 | 기준일 | 시나리오별 가치와 종가의 차이 | 확률가중 |\n|---|---|---|---|---|');
    for (const r of rows.sort((a, b) => b.weighted - a.weighted)) {
      console.log(`| ${r.company} | ${r.px.toLocaleString('ko-KR')}원 | ${r.date} | ${r.values.map(x => x.name + ' ' + pc(x.up)).join(' · ')} | ${pc(r.weighted)} |`);
    }
    return 0;
  }
  const moated = rows.filter(r => ['narrow', 'wide'].includes(r.moat));
  const grades = readGrades(fs.readFileSync(path.join(ROOT, 'docs', '고정목록.md'), 'utf8'));
  moated.forEach(r => { r.grade = grades[r.company]; });
  const pinFile = path.join(ROOT, 'dist', 'pinned.txt');
  const pinned = fs.readFileSync(pinFile, 'utf8').split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('#'));
  const res = choose(moated, pinned);

  console.log('| 순서 | 회사 | 확률가중 | 비관 | 가혹 | 해자의 원천 | 환원·지배구조 | 결과 |\n|---|---|---|---|---|---|---|---|');
  let n = 0;
  for (const c of res.rows) {
    const live = !/제외|등급/.test(c.why);
    console.log(`| ${live ? ++n : '-'} | ${c.company} | ${pc(c.weighted)} | ${pc(c.bear)} | ${pc(c.harsh)} | ${SOURCE[c.source] || c.source} | ${c.grade || '-'} | ${live ? c.group + ' 묶음' + (c.why ? '. ' + c.why : '') : c.why} |`);
  }
  const dates = [...new Set(moated.map(r => r.date))].sort();
  const next = res.picks.map(c => c.html), stop = [];
  if (dates.length > 1) stop.push('주가 기준일이 다릅니다 (' + dates.join(', ') + '). npm run reprice로 먼저 맞추세요.');
  if (res.missing.length) stop.push('3단계 등급이 없습니다: ' + res.missing.map(c => c.company).join(', ') + '. docs/고정목록.md의 "3단계 등급의 근거"에 적으세요.');
  console.log('\n기준일 ' + dates.join(', ') + ' · 예비 후보 ' + (res.reserve ? res.reserve.company : '없음'));
  console.log('들어감: ' + (res.picks.filter(c => !pinned.includes(c.html)).map(c => c.company).join(', ') || '없음')
    + ' · 빠짐: ' + (pinned.filter(x => !next.includes(x)).map(x => x.split('_')[0]).join(', ') || '없음'));
  if (stop.length) { stop.forEach(x => console.error('멈춤: ' + x)); return 1; }
  if (next.join() === pinned.join()) console.log('고정 목록은 그대로입니다.');
  else if (argv.includes('--write')) {
    const lost = next.filter(x => !fs.existsSync(path.join(ROOT, 'dist', x)));
    if (lost.length) { console.error('멈춤: dist/에 HTML이 없습니다. 먼저 빌드하세요: ' + lost.join(', ')); return 1; }
    fs.writeFileSync(pinFile, next.join('\n') + '\n');
    console.log('dist/pinned.txt를 고쳤습니다. npm run index로 목록을 다시 만드세요.');
  } else console.log('고정 목록이 바뀝니다. 고치려면 --write를 붙이세요.');
  return 0;
}

module.exports = { bridgeItems, harshUp, readGrades, choose, RULE };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
