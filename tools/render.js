#!/usr/bin/env node
// 화면 점검. YAML을 템플릿에 넣어 jsdom으로 그려 보고 화면 코드의 오류를 찾는다.
//   node tools/render.js [report.yaml ...] [--text | --reader] [--folded]
// 파일을 주지 않으면 tests/fixtures/와 reports/의 YAML을 모두 그린다.
// --text: 파일 하나를 그린 화면 글자를 출력한다 (수정 전후 비교용).
// --reader: 독자 시험용. --text와 같되 입력칸을 값만 찍는다 (가이드라인 10.2절).
// --folded: --text나 --reader와 함께 쓴다. 접는 상자는 제목만 찍고 안의 글은 뺀다 (화면을 처음 열었을 때 보이는 글).
// 계산값은 보지 않는다 (regress.js가 본다). 차트는 그리지 않는다 (Chart.js 없이 실행).
// 간이 보고서(stage: brief)도 같은 템플릿으로 그린다. 계산기가 없어 화면 상태는 하나다.
// 끝 코드: 0 오류 없음 또는 jsdom 없음, 1 오류 있음, 2 사용법 오류
const fs = require('fs');
const path = require('path');
const { ROOT, readTemplate, loadSpec, isBrief } = require('./lib');

let JSDOM, VirtualConsole;
try { ({ JSDOM, VirtualConsole } = require('jsdom')); }
catch (e) {
  console.log('[건너뜀] 화면 점검: jsdom이 설치되어 있지 않습니다. npm install 뒤에 다시 실행하세요.');
  process.exit(0);
}

const args = process.argv.slice(2);
const reader = args.includes('--reader');
const folded = args.includes('--folded');
const wantText = args.includes('--text') || reader;
let files = args.filter(a => !a.startsWith('--'));
if (!files.length) {
  for (const dir of ['tests/fixtures', 'reports']) {
    const d = path.join(ROOT, dir);
    if (fs.existsSync(d)) files.push(...fs.readdirSync(d).filter(x => /\.ya?ml$/.test(x)).sort().map(x => path.join(dir, x)));
  }
}
if (wantText && files.length !== 1) { console.error('사용법: node tools/render.js <report.yaml> --text'); process.exit(2); }
// 간이 보고서(stage: brief)는 결과 줄의 이름표만 다르다.
const briefSet = new Set(files.filter(f => { const l = loadSpec(path.resolve(ROOT, f)); return !l.error && isBrief(l.spec); }));

const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const jsYaml = fs.readFileSync(path.join(ROOT, 'node_modules', 'js-yaml', 'dist', 'js-yaml.min.js'), 'utf8');

function page(yamlText) {
  let html = readTemplate();
  html = html.replace(/<script src="[^"]*chart[^"]*"><\/script>/i, '')
    .replace(/<script src="[^"]*js-yaml[^"]*"><\/script>/i, () => '<script>' + jsYaml + '</script>')
    .replace(/<link rel="stylesheet"[^>]*>/, '');
  return html.replace(/(<textarea id="ya"[^>]*>)<\/textarea>/, (_, open) => open + '\n' + esc(yamlText) + '</textarea>');
}

function textOf(doc) {
  const out = [];
  const walk = n => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) { const t = c.textContent.replace(/\s+/g, ' ').trim(); if (t) out.push(t); }
      else if (c.nodeType === 1) {
        if (c.tagName === 'INPUT') { out.push(reader ? c.value : '[입력 ' + c.id + '=' + c.value + ']'); continue; }
        if (folded && c.tagName === 'DETAILS' && !c.open) { const sm = c.querySelector('summary'); out.push('[접힘: ' + (sm ? sm.textContent.replace(/\s+/g, ' ').trim() : '') + ']', '\n'); continue; }
        walk(c);
        if (/^(P|DIV|TR|LI|H1|H2|H3|TABLE|LABEL)$/.test(c.tagName)) out.push('\n');
      }
    }
  };
  walk(doc.getElementById('rep'));
  return out.join(' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n');
}

// 화면 글자에서 그려지지 않은 흔적을 찾는다.
function scan(t, state, problems) {
  if (t.length < 500) problems.push(state + ': 화면이 그려지지 않았습니다.');
  if (t.includes('{{')) problems.push(state + ': 채워지지 않은 자리표시자가 있습니다. ' + (t.match(/\{\{[^}]*\}\}/) || [''])[0]);
  const bad = t.match(/[^\n]{0,30}\b(NaN|undefined|Infinity)\b[^\n]{0,30}/);
  if (bad) problems.push(state + ': 화면에 ' + bad[1] + '이(가) 보입니다. "' + bad[0].trim() + '"');
}

function draw(file) {
  const problems = [];
  const loaded = loadSpec(path.resolve(ROOT, file));
  if (loaded.error) return { problems: [loaded.error], states: 0, text: '' };
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => problems.push('스크립트 오류: ' + (e.detail && e.detail.message || e.message)));
  const dom = new JSDOM(page(loaded.text), {
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win) { win.matchMedia = () => ({ matches: false }); win.TextEncoder = require('util').TextEncoder; }
  });
  const doc = dom.window.document;
  const inspect = state => {
    const verr = doc.getElementById('verr').textContent.trim();
    if (/오류|문제를 찾았습니다/.test(verr)) problems.push(state + ': ' + verr.slice(0, 200));
    const t = textOf(doc);
    scan(t, state, problems);
    return t;
  };
  const first = inspect('처음 화면');
  let states = 1;
  const btns = doc.querySelectorAll('#btns button');
  for (const b of btns) {
    try { b.click(); } catch (e) { problems.push('버튼 ' + (b.dataset.s || '처음 값으로') + ': ' + e.message); }
    inspect((b.dataset.s || '처음 값으로') + ' 버튼');
    states++;
  }
  dom.window.close();
  return { problems, states, text: first, brief: briefSet.has(file) };
}

// 글자를 다 내보낸 뒤에 끝낸다. 바로 끝내면 파이프로 받을 때 뒷부분이 잘린다.
if (wantText) { const r = draw(files[0]); r.problems.forEach(x => console.error('문제: ' + x)); process.stdout.write(r.text + '\n', () => process.exit(r.problems.length ? 1 : 0)); return; }

let fail = 0;
for (const f of files) {
  const r = draw(f);
  if (r.problems.length) { fail++; console.log('[오류] ' + f); [...new Set(r.problems)].forEach(x => console.log('  ' + x)); }
  else if (r.brief) console.log('[정상] ' + f + ': 간이 보고서 화면 (계산기 없음)');
  else console.log('[정상] ' + f + ': 화면 ' + r.states + '개 상태 (처음, 시나리오 버튼, 처음 값으로)');
}
console.log('');
console.log('화면 점검 · 정상 ' + (files.length - fail) + ' · 오류 ' + fail + ' (차트는 점검하지 않음)');
process.exit(fail ? 1 : 0);
