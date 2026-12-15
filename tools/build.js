#!/usr/bin/env node
// 보고서 빌드. YAML을 템플릿에 넣은 단독 HTML을 dist/에 만든다.
//   node tools/build.js reports/<종목명>_<기준분기>_<작성일>_<작성자>.yaml [-o dist/이름.html] [--no-index]
// YAML 검사를 통과하지 못하면 만들지 않는다. 간이 보고서(stage: brief)도 같은 템플릿에 넣는다 (계산기 없는 화면).
// HTML에 넣는 YAML은 숫자만 든 여러 줄 배열을 한 줄 배열로 바꾼 글이다 (lib.js의 inlineNumberLists). 값은 원문과 같다.
// 만든 파일은 열자마자 보고서를 그린다. Chart.js, js-yaml, 아이콘 글꼴은 CDN에서 받으므로 인터넷이 필요하다.
// dist/에 만들었으면 보고서 목록(dist/index.html)도 다시 만든다 (tools/make_index.py). 건너뛰려면 --no-index.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { ROOT, readTemplate, loadEngine, loadSpec, inlineNumberLists, publication, round100, isBrief } = require('./lib');

const noIndex = process.argv.includes('--no-index');
const args = process.argv.slice(2).filter(a => a !== '--no-index');
const oi = args.indexOf('-o');
const outArg = oi >= 0 ? args[oi + 1] : null;
const file = args.find((a, i) => !a.startsWith('-') && (oi < 0 || i !== oi + 1));
if (!file || (oi >= 0 && !outArg)) {
  console.error('사용법: node tools/build.js <report.yaml> [-o dist/이름.html] [--no-index]');
  process.exit(2);
}

const { VE } = loadEngine();
const loaded = loadSpec(file);
const brief = !loaded.error && isBrief(loaded.spec);
const res = publication(VE, file, loaded);
const out = path.resolve(outArg || path.join(ROOT, 'dist', path.basename(file).replace(/\.ya?ml$/, '') + '.html'));
res.warnings.forEach(x => console.log('경고: ' + x));
if (res.errors.length) {
  console.error('발행 차단 (BLOCK) · 오류 ' + res.errors.length + '건');
  res.issues.filter(x => x.severity === 'BLOCK').forEach(x => console.error('  [' + x.rule + '] ' + x.path + ' · ' + x.message));
  if (fs.existsSync(out)) console.error('기존 HTML은 이전 결과입니다. ' + path.relative(process.cwd(), out));
  process.exit(1);
}

const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const m = loaded.spec.meta;
// 제목은 회사 이름과 보고서 종류로 정한다. meta.title은 쓰지 않는다 (템플릿의 h1과 같은 글).
const title = m.company + (brief ? ' 간이 기업분석 보고서' : ' 기업분석 및 가치평가 보고서');
let html = readTemplate();
const sub = (re, fn, what) => {
  if (!re.test(html)) throw new Error('템플릿에서 ' + what + '을(를) 찾지 못했습니다.');
  html = html.replace(re, fn);
};
sub(/<title>[^<]*<\/title>/, () => '<title>' + esc(title) + '</title>', '<title>');
sub(/(<meta name="kvalue-publication" content=")"/, (_, open) => open + VE.VER + ':' + res.status + '"', '발행 검사 표시');
// 숫자만 든 여러 줄 배열은 한 줄 배열로 바꿔 넣는다. 여는 경로의 개인정보 가림이 전화번호로 읽어 지운 일이 있다.
const embed = inlineNumberLists(loaded.text);
if (embed.error) console.log('알림: 여러 줄로 적은 숫자 배열을 한 줄로 바꾸지 못해 원문대로 넣었습니다. ' + embed.error);
// textarea는 첫 줄바꿈 하나를 버리므로 줄바꿈을 하나 넣어 글을 그대로 지킨다.
sub(/(<textarea id="ya"[^>]*>)<\/textarea>/, (_, open) => open + '\n' + esc(embed.text) + '</textarea>', 'YAML 입력칸');

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log('만들었습니다: ' + path.relative(process.cwd(), out) + ' (' + (Buffer.byteLength(html) / 1024).toFixed(1) + 'KB)');
if (embed.changed) console.log('여러 줄로 적은 숫자 배열 ' + embed.changed + '개를 한 줄 배열로 바꿔 넣었습니다 (값은 같음).');
console.log('발행 검사 ' + VE.VER + ' · ' + res.scope + ' · ' + (res.status === 'LEGACY' ? '구버전·신규 검증 미적용' : res.status));
if (brief) console.log('간이 보고서입니다 (stage: brief). 계산기와 주당가치가 없습니다.');
else console.log('입력 기본값 ' + VE.W(round100(res.base)) + ', ' + res.scenarios.map(x => x.name + ' ' + VE.W(x.value)).join(', '));

// 보고서 목록. 목록을 만들지 못해도 보고서 빌드는 성공으로 둔다.
if (!noIndex && path.dirname(out) === path.join(ROOT, 'dist')) {
  const py = path.join(ROOT, '.venv', 'bin', 'python');
  if (!fs.existsSync(py)) {
    console.log('알림: .venv가 없어 보고서 목록(dist/index.html)을 고치지 않았습니다. `npm run venv` 뒤에 `npm run index`를 실행하세요.');
  } else {
    const r = spawnSync(py, ['-I', path.join('tools', 'make_index.py'), 'dist'], { cwd: ROOT, encoding: 'utf8' });
    const text = ((r.stdout || '') + (r.stderr || '')).trim();
    if (r.error || r.status !== 0) console.log('알림: 보고서 목록을 만들지 못했습니다. `npm run index`로 다시 실행해 보세요.' + (r.error ? ' ' + r.error.message : '') + (text ? '\n' + text : ''));
    else if (text) console.log('목록: ' + text.split('\n').join('\n      '));
  }
}
