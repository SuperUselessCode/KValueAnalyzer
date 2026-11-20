#!/usr/bin/env bash
# 다모다란 보고서 프로젝트 초기 설정.
# 작업 파일이 있는 폴더에 이 스크립트와 AGENTS.md를 두고 실행한다: bash setup.sh
# 여러 번 실행해도 된다. 이미 있는 파일은 덮어쓰지 않는다.
# npm 설치를 건너뛰려면: bash setup.sh --no-npm

set -euo pipefail
cd "$(dirname "$0")"
shopt -s nullglob

NO_NPM=0
[ "${1:-}" = "--no-npm" ] && NO_NPM=1

say()  { printf '%s\n' "$*"; }
ok()   { printf '  [완료] %s\n' "$*"; }
skip() { printf '  [건너뜀] %s\n' "$*"; }
warn() { printf '  [확인 필요] %s\n' "$*"; }

# 파일이 있고 대상이 없을 때만 옮긴다.
move_to() {
  local src="$1" dst="$2"
  if [ ! -e "$src" ]; then return 0; fi
  if [ -e "$dst" ]; then skip "$dst 이(가) 이미 있어 $src 을(를) 옮기지 않았습니다"; return 0; fi
  mkdir -p "$(dirname "$dst")"
  mv "$src" "$dst"
  ok "$src -> $dst"
}

say "1. 폴더 만들기"
mkdir -p docs template reports sources tests/fixtures archive dist
ok "docs template reports sources tests/fixtures archive dist"

say "2. 작업 파일 정리"
move_to "가이드라인.md" "docs/가이드라인.md"
move_to "다모다란 방식 기업 가치평가 보고서 작성 가이드라인.md" "docs/가이드라인.md"
move_to "SCHEMA.md" "docs/SCHEMA.md"
move_to "DESIGN.md" "docs/DESIGN.md"

for f in damodaran_report_template_v1_1*.html; do
  move_to "$f" "template/$f"
done
# 그 밖의 저장본(검증 화면, 1.0 템플릿, 원본 삼성전자 보고서)은 보관한다.
for f in damodaran_*.html samsung_electronics_damodaran_valuation_report*.html; do
  move_to "$f" "archive/$f"
done

if [ -f report.yaml ]; then
  if grep -q '파마리서치' report.yaml; then
    move_to "report.yaml" "reports/pharmaresearch_2026Q3.yaml"
  else
    move_to "report.yaml" "reports/report.yaml"
    warn "reports/report.yaml 의 이름을 <회사>_<기준분기>.yaml 로 바꿔 주세요"
  fi
fi
for f in *.yaml *.yml; do
  move_to "$f" "reports/$f"
done
for f in *.pdf; do
  move_to "$f" "sources/_미분류/$f"
done

if [ -f reports/pharmaresearch_2026Q3.yaml ] && [ ! -f tests/fixtures/pharmaresearch_2026Q3.yaml ]; then
  cp reports/pharmaresearch_2026Q3.yaml tests/fixtures/pharmaresearch_2026Q3.yaml
  ok "tests/fixtures/pharmaresearch_2026Q3.yaml (검증용 사본)"
fi

say "3. 설정 파일"
if [ ! -f CLAUDE.md ]; then
  printf '@AGENTS.md\n' > CLAUDE.md
  ok "CLAUDE.md (AGENTS.md를 가져옴)"
else
  skip "CLAUDE.md 가 이미 있습니다"
  grep -q '@AGENTS.md' CLAUDE.md || warn "CLAUDE.md 에 @AGENTS.md 줄이 없습니다"
fi

if [ ! -f .gitignore ]; then
  cat > .gitignore <<'EOF'
# 공시 원문은 용량이 커서 올리지 않는다. 올리려면 이 줄을 지운다.
sources/
dist/
node_modules/
.env
CLAUDE.local.md
.DS_Store
EOF
  ok ".gitignore"
else
  skip ".gitignore 가 이미 있습니다"
fi

if [ ! -f .env.example ]; then
  cat > .env.example <<'EOF'
# OpenDART(https://opendart.fss.or.kr)에서 받은 인증키. 쓰려면 .env 로 복사해 채운다.
DART_API_KEY=
EOF
  ok ".env.example"
fi

if [ ! -f tests/baseline.json ]; then
  cat > tests/baseline.json <<'EOF'
{
  "note": "주당가치는 100원 단위로 반올림한 값. 템플릿 1.1 기준. 값이 null이면 아직 확인되지 않은 것이다.",
  "cases": [
    {
      "name": "삼성전자 2026년 3분기",
      "fixture": "samsung_2026Q3.yaml",
      "base": 295200,
      "bear": null,
      "status": "확인됨. 템플릿 자체 점검이 원본 계산 코드와 18개 지표를 대조한다"
    },
    {
      "name": "파마리서치 2026년 3분기",
      "fixture": "pharmaresearch_2026Q3.yaml",
      "base": 415200,
      "bear": 222000,
      "status": "확인됨"
    },
    {
      "name": "가상기업 A",
      "fixture": "company_a.yaml",
      "base_unrounded": 57485,
      "tolerance_pct": 0.5,
      "status": "확인됨. 수기 계산과 대조"
    },
    {
      "name": "고려아연 모양",
      "fixture": "koreazinc_shape.yaml",
      "base": null,
      "bear": null,
      "status": "미확인. 구조 점검용이며 입력값 다수가 가정"
    }
  ]
}
EOF
  ok "tests/baseline.json"
else
  skip "tests/baseline.json 이 이미 있습니다"
fi

say "4. Node 준비"
if [ "$NO_NPM" -eq 1 ]; then
  skip "--no-npm 으로 실행해 npm 설치를 건너뛰었습니다"
elif command -v npm >/dev/null 2>&1; then
  [ -f package.json ] || { npm init -y >/dev/null 2>&1 && ok "package.json"; }
  if [ -d node_modules/js-yaml ]; then
    skip "js-yaml 이 이미 설치되어 있습니다"
  elif npm install --save-dev js-yaml@4.1.0 >/dev/null 2>&1; then
    ok "js-yaml 4.1.0 (템플릿과 같은 버전)"
  else
    warn "js-yaml 설치에 실패했습니다. 네트워크를 확인한 뒤 npm install --save-dev js-yaml@4.1.0 을 실행해 주세요"
  fi
else
  warn "npm 이 없습니다. 명령줄 검사를 만들려면 Node.js 가 필요합니다"
fi

say "5. git"
if command -v git >/dev/null 2>&1; then
  if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    skip "이미 git 저장소입니다"
  else
    git init -q && ok "git 저장소를 만들었습니다 (커밋은 하지 않았습니다)"
  fi
else
  warn "git 이 없습니다"
fi

say ""
say "점검 결과"
check() { if [ -e "$1" ]; then ok "$1"; else warn "$1 이(가) 없습니다. $2"; fi; }
check "AGENTS.md" "이 스크립트와 같은 폴더에 두세요"
check "docs/가이드라인.md" ""
check "docs/SCHEMA.md" ""
check "docs/DESIGN.md" ""
ls template/*.html >/dev/null 2>&1 && ok "template/ 에 템플릿이 있습니다" || warn "template/ 에 템플릿 HTML 이 없습니다"
ls reports/*.yaml >/dev/null 2>&1 && ok "reports/ 에 보고서 YAML 이 있습니다" || warn "reports/ 에 YAML 이 없습니다"

if [ -f docs/가이드라인.md ]; then
  grep -q '0\.5 문서 구성과 산출물' docs/가이드라인.md \
    && ok "가이드라인에 개정안이 반영되어 있습니다" \
    || warn "가이드라인에 개정안 12건이 반영되지 않은 것으로 보입니다"
fi
if [ -f docs/SCHEMA.md ]; then
  grep -q '{{case}}' docs/SCHEMA.md \
    && ok "SCHEMA.md 에 1.1 추가분이 반영되어 있습니다" \
    || warn "SCHEMA.md 에 1.1 추가분이 반영되지 않은 것으로 보입니다"
fi

say ""
say "다음 순서"
say "  1. 위의 [확인 필요] 항목을 처리합니다."
say "  2. 이 폴더에서 Claude Code 를 실행합니다."
say "  3. 첫 요청으로 'AGENTS.md 의 남은 일 1번부터 진행해' 라고 하면 됩니다."