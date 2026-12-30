// 고정 목록을 고르는 규칙 (tools/pins.js, docs/고정목록.md)
const test = require('node:test');
const assert = require('node:assert/strict');
const { bridgeItems, harshUp, readGrades, choose } = require('../tools/pins');

const c = (company, harsh, source = 'confirmed', grade = '주의', more = {}) =>
  ({ company, html: company + '.html', weighted: 1.5, bear: 0.2, harsh, source, grade, ...more });
const names = xs => xs.map(x => x.company);

test('묶음과 순서: 후보이면서 주의인 회사는 뒤로 간다', () => {
  const r = choose([c('가1', .2), c('나1', .9, 'candidate'), c('가2', .5, 'candidate', '좋음'), c('가3', .3), c('가4', .1), c('가5', .05)]);
  assert.deepEqual(names(r.picks), ['가2', '가3', '가1', '가4']);
  assert.equal(r.reserve.company, '가5');
  assert.deepEqual(names(choose([c('가1', .2), c('나1', .9, 'candidate')]).picks), ['가1', '나1']);
});

test('자격, 가혹한 조건, 나쁨에서 빠진다', () => {
  const r = choose([c('통과', .2), c('가중미달', .9, 'confirmed', '좋음', { weighted: .99 }), c('비관미달', .9, 'confirmed', '좋음', { bear: -.01 }),
    c('가혹영', 0), c('나쁨', .9, 'confirmed', '나쁨')]);
  assert.deepEqual(names(r.picks), ['통과']);
  assert.deepEqual(r.rows.slice(1).map(x => [x.company, x.why]), [['가혹영', '제외 (2단계)'], ['나쁨', '제외 (3단계)']]);
});

test('등급이 없으면 고르지 않고 알린다. 2단계에서 빠지면 등급을 묻지 않는다', () => {
  const r = choose([c('통과', .2), c('새회사', .5, 'confirmed', undefined), c('빠짐', -.1, 'confirmed', undefined)].map((x, i) => i ? { ...x, grade: undefined } : x));
  assert.deepEqual(names(r.missing), ['새회사']);
  assert.deepEqual(names(r.picks), ['통과']);
});

test('차이가 10%p 이내면 지금 고정된 회사를 둔다', () => {
  const rows = d => [c('a', .9), c('b', .8), c('c', .7), c('새', .5), c('옛', .5 - d)];
  assert.deepEqual(names(choose(rows(.09), ['옛.html']).picks), ['a', 'b', 'c', '옛']);
  assert.deepEqual(names(choose(rows(.11), ['옛.html']).picks), ['a', 'b', 'c', '새']);
  assert.deepEqual(names(choose(rows(.09), ['옛.html', '새.html']).picks), ['a', 'b', 'c', '새']);
});

test('등급 표 읽기', () => {
  const doc = '### 3단계 등급의 근거\n\n| 회사 | 등급 | 근거 |\n|---|---|---|\n| 가 | 좋음 | 소각 |\n| 나 | 나쁨 ②③ | 배당 |\n\n## 다음\n\n| 다 | 주의 | 밖 |\n';
  assert.deepEqual(readGrades(doc), { 가: '좋음', 나: '나쁨' });
  assert.throws(() => readGrades('없음'));
});

test('가혹한 조건: 더하는 항목만 0, 베타는 1 이상', () => {
  const spec = { bridge: { items: [['cash', '현금', 50, 1], ['debt', '차입금', 20, -1]] } };
  assert.equal(bridgeItems(spec.bridge).length, 2);
  let seen;
  const VE = { flat: () => ({ px: 100, cash: 50, debt: 20, beta: .6, betaT: 1.2 }), engine: (s, p) => { seen = p; return { vc: 150 }; } };
  assert.equal(harshUp(VE, spec), .5);
  assert.deepEqual(seen, { px: 100, cash: 0, debt: 20, beta: 1, betaT: 1.2 });
});
