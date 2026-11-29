// 명령줄 도구가 함께 쓰는 부분.
// 엔진과 YAML 검사는 template/template.html의 <script id="engine"> 블록을 그대로 읽어 실행한다.
// 계산 코드를 이 폴더에 복사해 두지 않는다.
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..');
const TEMPLATE = path.join(ROOT, 'template', 'template.html');

function readTemplate(file = TEMPLATE) {
  return fs.readFileSync(file, 'utf8');
}

function loadEngine(file = TEMPLATE) {
  const m = readTemplate(file).match(/<script id="engine">([\s\S]*?)<\/script>/);
  if (!m) throw new Error(path.relative(ROOT, file) + '에서 <script id="engine"> 블록을 찾지 못했습니다.');
  return new Function(m[1] + '\nreturn {VE, REF};')();
}

// YAML 파일을 읽어 { text, spec } 또는 { text, error }를 돌려준다.
function loadSpec(file) {
  const text = fs.readFileSync(file, 'utf8');
  try {
    return { text, spec: yaml.load(text) };
  } catch (e) {
    return { text, error: 'YAML 문법 오류: ' + e.message };
  }
}

// 검사와 계산을 한 번에 한다. 화면의 계산기가 처음 열렸을 때와 같은 값이다.
function evaluate(VE, spec) {
  const check = VE.validate(spec);
  const out = { errors: check.e, warnings: check.w };
  if (check.e.length) return out;
  const p = VE.flat(spec);
  const r = VE.engine(spec, p);
  if (!r) {
    out.errors = ['입력 기본값으로 계산할 수 없습니다. 안정기 자본비용이 영구성장률보다 큰지, s2c·roc·sc·px가 0보다 큰지, days가 0 이상인지 확인하세요.'];
    return out;
  }
  const sv = VE.scen(spec, p);
  const pr = {};
  spec.scenarios.forEach(x => { pr[x.id] = x.prob; });
  out.p = p;
  out.r = r;
  out.base = r.vc;
  out.scenarios = spec.scenarios.map(x => ({ id: x.id, name: x.name, prob: x.prob, value: sv[x.id] }));
  out.weighted = VE.wavg(spec, sv, pr);
  out.weightedFloor = VE.wfloor(spec, sv, pr);
  out.noProb = VE.noProb(spec);
  out.impliedAlt = VE.arr(spec.analysis.reverse_dcf.alt).map(a => Object.assign({ label: a.label }, VE.impliedX(spec, p, a)));
  out.implied = VE.implied(spec, p);
  out.calcWarnings = VE.warnings(spec, p, r);
  return out;
}

const round100 = v => Math.round(v / 100) * 100;

// 간이 보고서 (가이드라인 3.4절, SCHEMA.md 11장): 해자 판단이 "없음"이어서 1~5장과 결론에서 멈춘 YAML.
// 검사와 화면은 템플릿에 있다 (엔진의 validateBrief, 화면 코드의 renderBrief). 여기서는 엔진의 검사를 부르기만 한다.
const isBrief = spec => !!spec && spec.stage === 'brief';
const isNum = v => typeof v === 'number' && isFinite(v);
let engineOnce = null;
function validateBrief(spec) {
  engineOnce = engineOnce || loadEngine().VE;
  const c = engineOnce.validateBrief(spec);
  return { errors: c.e, warnings: c.w };
}

// 해자 지표 셋이 한쪽으로 모였을 때의 기본 판정 (가이드라인 4.7절). 지표가 없거나 엇갈리면 null.
function moatDefault(mo) {
  if (!mo || !isNum(mo.margin_avg) || !isNum(mo.roic_years) || !isNum(mo.loss_years)) return null;
  const yrs = isNum(mo.years) ? mo.years : 10, ref = isNum(mo.industry) ? mo.industry : mo.peer;
  if (!isNum(ref)) return null;
  if (mo.roic_years <= yrs / 2 && mo.margin_avg < ref && mo.loss_years >= 2) return 'none';
  if (mo.roic_years >= yrs * 0.8 && mo.margin_avg >= ref && mo.loss_years === 0) return 'has';
  return null;
}

module.exports = { ROOT, TEMPLATE, readTemplate, loadEngine, loadSpec, evaluate, round100, isBrief, validateBrief, moatDefault };
