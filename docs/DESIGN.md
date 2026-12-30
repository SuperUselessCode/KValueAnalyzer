# DESIGN.md — template.html 디자인 기준

> 용도: `template.html`을 수정할 때만 읽는다. 보고서(`report.yaml`)를 쓸 때는 필요 없다.

## 1. 원칙

- 평평하게 그린다. 그라데이션, 그림자, 흐림 효과를 쓰지 않는다.
- 글자 굵기는 400과 500 두 가지만 쓴다. 보고서 제목(`h1`)과 장 제목(`h2`)만 700이다.
- 색만으로 정보를 구분하지 않는다. 기호(▲·▼), 채움과 테두리, 실선과 점선, 글자를 함께 쓴다.
- 밝은 화면과 어두운 화면에서 모두 읽혀야 한다. 색은 변수로만 쓴다.
- 바깥 배경은 페이지 색을 따른다. 카드만 한 단계 밝은 면을 쓴다.

## 2. 색상과 글꼴 변수

Claude 안에서 위젯으로 그릴 때는 호스트가 이 변수를 준다. 단독 파일로 쓸 때는 아래를 `<style>` 맨 위에 넣는다.

```css
:root{
  color-scheme:light dark;
  --font-sans:ui-sans-serif,system-ui,-apple-system,"Segoe UI","Apple SD Gothic Neo","Malgun Gothic",sans-serif;
  --font-voice:ui-serif,Georgia,"Times New Roman",serif;
  --font-mono:ui-monospace,Menlo,Consolas,monospace;
  --radius:8px;
  --fs-body:15px; --fs-list:14px; --fs-sm:13px; --fs-label:13px; --fs-tbl:13px; --fs-xs:12px;
  --fs-h1:27.5px; --fs-h2:22.5px; --fs-h3:16px; --fs-mv:22px; --fs-big:48px; --fs-in:14px; --fs-code:12px;
  --text-primary:#0b0b0b; --text-secondary:#52514e; --text-muted:#898781;
  --text-accent:#184f95; --text-danger:#8e2626; --text-success:#006300; --text-warning:#734500;
  --surface-1:#fcfcfb; --surface-2:#ffffff;
  --bg-neutral:rgba(11,11,11,0.05); --bg-accent:#cde2fb;
  --border:rgba(11,11,11,0.10); --border-strong:rgba(11,11,11,0.20); --border-accent:#86b6ef;
}
@media (prefers-color-scheme:dark){:root{
  --text-primary:#f0efec; --text-secondary:#c3c2b7; --text-muted:#898781;
  --text-accent:#6da7ec; --text-danger:#ec7e7e; --text-success:#0ca30c; --text-warning:#db9300;
  --surface-1:#151515; --surface-2:#1a1a19;
  --bg-neutral:rgba(255,255,255,0.05); --bg-accent:#032042;
  --border:rgba(255,255,255,0.10); --border-strong:rgba(255,255,255,0.20); --border-accent:#0d366b;
}}
*,*::before,*::after{box-sizing:border-box}
body{margin:0;padding:16px;background:var(--surface-1);font-family:var(--font-sans)}
body>.rp{max-width:880px;margin:0 auto}
```

`box-sizing`은 입력칸이 96px 칸을 넘치지 않게 하려고 넣는다. 위젯에서는 호스트가 준다. 본문 폭 880px은 채팅 화면의 위젯 폭에 맞춘 값이다.

글자 크기는 `--fs-*` 변수로만 준다. 스타일과 화면 코드에 px 값을 직접 적지 않는다. 위의 값은 넓은 화면의 값이고, 좁은 화면에서는 변수의 값만 바꾼다 (10장).

| 변수 | 쓰는 곳 |
|---|---|
| `--text-primary` | 본문, 숫자 |
| `--text-secondary` | 보조 설명, 표 머리글, 입력 이름 |
| `--text-muted` | 단위, 차트 눈금 |
| `--text-accent`, `--bg-accent` | 표지 태그 |
| `--text-success`, `--text-danger` | 민감도 표의 현재가 이상·미만, 오류 문구 |
| `--text-warning` | 경고 문구 |
| `--surface-2` | 카드 면 |
| `--bg-neutral` | 지표 카드 면 |
| `--border`, `--border-accent` | 구분선, 강조 테두리 |

단독 파일에서는 입력칸과 버튼의 기본 모양도 필요하다. 위젯에서는 호스트가 준다.

```css
input,textarea{width:100%;height:32px;padding:4px 8px;font:inherit;font-size:var(--fs-in);color:var(--text-primary);
  background:var(--surface-2);border:0.5px solid var(--border);border-radius:6px;outline:none}
textarea{height:auto}
input:focus,textarea:focus{border-color:var(--border-accent)}
button{padding:8px 16px;font:inherit;font-size:var(--fs-in);color:var(--text-primary);background:transparent;
  border:0.5px solid var(--border-strong);border-radius:var(--radius);cursor:pointer}
button:hover{background:var(--bg-neutral)}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);border:0}
```

## 3. 보고서 스타일

보고서 전체는 `.rp` 안에 그린다.

```css
.rp{font-size:var(--fs-body);line-height:1.7;color:var(--text-primary);padding:1rem 0}
.rp p{margin:0 0 .75rem}
.rp h2{font-size:var(--fs-h2);font-weight:700;margin:2.25rem 0 .75rem;padding-top:1.25rem;border-top:0.5px solid var(--border)}
.rp h3{font-size:var(--fs-h3);font-weight:500;margin:1.25rem 0 .5rem}
.rp .cd{background:var(--surface-2);border:0.5px solid var(--border);border-radius:12px;padding:1rem 1.25rem}
.rp .gr{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.rp .g2{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:12px}
.rp .g3{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}
.rp .mc{background:var(--bg-neutral);border-radius:var(--radius);padding:.85rem 1rem}
.rp .ml{font-size:var(--fs-label);color:var(--text-secondary)}
.rp .mv{font-size:var(--fs-mv);font-weight:500;font-variant-numeric:tabular-nums}
.rp .sm{font-size:var(--fs-sm);color:var(--text-secondary);line-height:1.6}
.rp .tw{overflow-x:auto}
.rp table.t{width:100%;border-collapse:collapse;font-size:var(--fs-tbl);font-variant-numeric:tabular-nums}
.rp table.t th,.rp table.t td{padding:6px 8px;border-bottom:0.5px solid var(--border);text-align:right;vertical-align:top}
.rp table.t th{color:var(--text-secondary);font-weight:500}
.rp table.t td:first-child,.rp table.t th:first-child,.rp table.l td,.rp table.l th{text-align:left}
.rp .ir{display:grid;grid-template-columns:minmax(0,1fr) 96px 30px;gap:8px;align-items:center;font-size:var(--fs-label);color:var(--text-secondary);margin:6px 0}
.rp .ir input{text-align:right}
.rp .ir em{font-style:normal;font-size:var(--fs-xs);color:var(--text-muted)}
.rp .tag{display:inline-block;font-size:var(--fs-xs);padding:2px 8px;border-radius:var(--radius);background:var(--bg-accent);color:var(--text-accent)}
.rp .lg{display:flex;flex-wrap:wrap;gap:16px;font-size:var(--fs-xs);color:var(--text-secondary);margin:4px 0 8px}
.rp .lg span{display:flex;align-items:center;gap:6px}
.rp .sw{width:10px;height:10px;border-radius:2px;display:inline-block}
.rp ul.b{margin:.25rem 0;padding-left:1.1rem;font-size:var(--fs-list);line-height:1.65}
.rp ul.b li{margin:.25rem 0}
.rp .er{font-size:var(--fs-sm);color:var(--text-danger);margin:.5rem 0 0}
.rp .up{color:var(--text-success)}
.rp .dn{color:var(--text-danger)}
```

## 4. 구성 요소

| 요소 | 클래스 | 규칙 |
|---|---|---|
| 표지 태그 | `.tag` | 종목코드, 기준일, 단위. 한 줄에 나열 |
| 제목 | `h1` 27.5px, `h2` 22.5px, `h3` 16px (넓은 화면. 좁은 화면의 값은 10장) | 보고서 제목 `h1`과 장 제목 `h2`는 굵기 700, 소제목 `h3`은 500. `h1`과 `h2`는 처음 값(22px, 18px)의 1.25배다 (2026-11-23). `h2` 위에 구분선 |
| 카드 | `.cd` | 흰 면, 0.5px 테두리, 모서리 12px. 표·입력 묶음·설명 상자를 담는다 |
| 지표 카드 | `.mc` 안에 `.ml`, `.mv`, `.sm` | 이름 13px, 값 22px, 보조 설명 13px. `.gr` 격자에 놓는다 |
| 격자 | `.gr`, `.g2`, `.g3` | 지표 카드, 2열 카드, 3단 구성 |
| 표 | `table.t` | 첫 열 왼쪽, 나머지 오른쪽 정렬. 글 위주의 표는 `.l`을 더해 전부 왼쪽. 넓으면 `.tw`로 감싸 가로 스크롤. 좁은 화면에서는 숫자 표와 글 위주의 표를 다르게 그린다 (10장) |
| 간이 보고서의 지표 | `h3` "해자 판단과 가격 점검" 아래 `.gr` 격자의 지표 카드 여섯 개 | 간이 보고서(`stage: brief`)의 핵심 요약 뒤에 놓는다. 해자 판단, 세 지표, 가격 점검의 두 숫자. 표지 태그 맨 앞에 "간이 보고서"를 붙인다 |
| 연결표 | `h3` "가치평가와의 연결" 아래 `table.t.l` | 서술 장 끝에 놓는다 (`sections`의 `link`). 열은 확인한 것, 영향받는 입력값·촉매, 방향이다. 입력값은 key가 아니라 이름으로 보여 주고 촉매는 ID로 보여 준다 |
| 장 머리 한 줄 | 강조 상자와 같은 모양. 굵은 글씨 "이 장에서 볼 것"으로 시작 | 촉매, 가치평가, 민감도, 안전마진 장의 맨 위. YAML의 `lead`를 적었을 때만 |
| 입력 행 | `.ir` | 이름, 입력칸(96px), 단위의 3열. 근거는 묶음 아래 `.sm`으로 |
| 강조 상자 | `.cd`에 `border-left:2px solid var(--border-accent); border-radius:0` | 한쪽 테두리에는 둥근 모서리를 쓰지 않는다 |
| 접는 상자 | `details.fd` 안에 `summary`와 `.fc` | 본문 블록 `fold`와 계산기의 "발행 가정의 영향", 그 안의 "지분가치로 보기"에 쓴다 (2026-12-25, 영향 상자는 2026-12-30). 위아래 0.5px 구분선만 긋고 면과 그림자는 쓰지 않는다. 상자가 바로 이어지면 사이의 선은 하나만 긋는다. 제목은 `--fs-sm`, `--text-secondary`이고 펼치면 `--text-primary`, 굵기 500이다. 처음에는 닫혀 있다. 인쇄할 때는 화면 코드가 모두 펼쳤다가 되돌린다(`beforeprint`, `afterprint`). 차트는 닫힌 상자 안에서 크기를 잡지 못하므로 넣지 않는다 |
| 강조 카드 | `.cd`에 `border:2px solid var(--border-accent)` | 3단 구성의 가운데 칸 |
| 계산기 | 시나리오 버튼, 주당 내재가치 카드, `.g2` 입력 격자 | 시나리오 버튼 다음에 주당 내재가치를 놓는다. 매출·세금·자본비용 등 입력 묶음과 자본 브릿지는 그 아래에 둔다. 입력 중 위쪽 결과를 즉시 갱신한다. |
| 큰 숫자 | `font-family:var(--font-voice); font-size:48px; font-weight:500` | 주당 내재가치 한 곳에만 |
| 범례 | `.lg` 안에 `.sw` | 차트 위에 놓는다. 차트 자체 범례는 끈다 |
| 오류, 경고 | `.er`, `color:var(--text-warning)` | 해당 입력 묶음 바로 아래 |
| 아이콘 | `<i class="ti ti-이름" aria-hidden="true">` | Tabler 외곽선 아이콘. 장식용으로만 |
| 이동 버튼 | `nav.fb` 안의 `button`과 목차 상자 `.tc` | 화면 오른쪽 아래에 떠 있는 버튼 셋: 목차, 맨 위로, 맨 아래로 (11장) |
| 자체 점검 결과 | `#chk` 안의 `.cd` | 원본 계산 코드와 어긋난 항목이 있거나 점검을 실행하지 못했을 때만 보인다. 모두 일치하면 아무것도 그리지 않는다 |

## 5. 차트

Chart.js로 그린다. 캔버스는 CSS 변수를 못 읽으므로 색을 직접 준다.

| 용도 | 밝은 화면 | 어두운 화면 |
|---|---|---|
| 주 계열 (채움) | `#2a78d6` | `#3987e5` |
| 보조 계열 (테두리), 기준선 | `#eb6834` | `#d95926` |
| 보조 계열의 옅은 채움 | `rgba(235,104,52,0.12)` | 같음 |
| 중립 막대 | `#B4B2A9` | `#5F5E5A` |
| 격자선 | `#e1e0d9` | `#2c2c2a` |
| 눈금 글자 | `--text-muted` 값 | 같음 |

- 두 계열은 채움과 테두리로 구분한다. 기준선은 점선으로 그린다.
- 세로 격자선은 끄고, 애니메이션도 끈다. 막대 모서리는 4px이다.
- 높이는 240px을 기본으로 한다.
- 모든 캔버스에 `role="img"`와 `aria-label`을 주고, 캔버스 안에 수치를 적은 대체 텍스트를 넣는다.
- 다시 그릴 때는 기존 차트를 없앤 뒤 새로 만든다.

## 6. 숫자 표기

- 화면에 나가는 숫자는 모두 반올림한다.
- 주당가치는 100원 단위, 민감도 표는 1,000원 단위로 적는다. 현재가가 2만원 미만이면 민감도 표도 100원 단위다.
- 금액은 조원이면 소수 첫째 자리, 억원이면 정수로 적는다.
- 비율은 소수 첫째 자리, 자본비용은 둘째 자리로 적는다.
- 음수는 `-0.8`처럼 적는다. 안전마진이 음수면 음수 그대로 보여 준다.
- 가치가 0 이하이면 그 값은 음수 그대로 적고, 그 값을 분모로 하는 비율(가격 ÷ 가치, 안전마진, 기대 연수익률)은 "해당 없음"으로 적는다.
- 숫자 열에는 `font-variant-numeric:tabular-nums`를 준다.

## 7. 문구

- 제목과 이름은 문장형으로 쓴다. 느낌표를 쓰지 않는다.
- 자동으로 만드는 해석 문장은 판정어 대신 비율로 쓴다 ("현재 가격은 이 가정에서 계산한 가치의 x% 수준입니다").
- 가이드라인 14.3절의 금지 표현을 템플릿의 고정 문장에도 쓰지 않는다.
- 오류 문구는 무엇이 틀렸고 어떻게 고치는지를 한 문장으로 적는다.

- 표지에 검증 범위를 구분해 표시한다 (SCHEMA 8장). 보고서 목록(`dist/index.html`)에는 검증 범위를 적지 않고 작성 모델만 적는다 (2026-12-15, 사용자 결정). 표지에서 범위 영향을 계산한 입력 수와 계산기의 영향 표 링크를 한 줄로 보여 준다. 1.9의 조건부 사유(중요한 미확인, 범위 안에서 결론이 달라지는 입력)는 검사 경고 줄에 입력 이름으로 적는다. 판단 유보이면 유보 사유 아래에 해자 대상 사업을 검토한 범위와 결과를 한 줄로 적는다. 해자 지표 표 아래에는 지표를 구한 사업·회계 범위(`evidence.group`의 `scope`)를 한 줄로 적는다. 연결이 아닌 범위로 검증한 지표를 연결 값으로 읽지 않게 하기 위해서다. 간이의 판단 유보와 미산출 가격 점검에는 N/A와 사유를 적는다. 1.9 전체 보고서의 표지에 확률가중 주당가치를 표시한다. 확률이 없는 기존 보고서는 표지에 미산출과 사유 링크를 표시한다. 안전마진 기준을 산출할 수 없으면 실제로 계산된 마진과 미산출 사유를 표시한다.
- 10년 확인을 설립 이후 전체 연도로 대신한 보고서는 해자 지표 표 아래에 "10년 확인 대신 설립 이후 전체 · …" 한 줄을 적는다. 외부 충격으로 뺀 해가 있으면 "n개 가운데 외부 충격으로 뺀 해를 제외한 m개로"라고 적고, 표에 "외부 충격 포함 설립 이후 전체" 행을 더한다. 설립 뒤 실적이 5년을 넘으면 표에 "설립 이후 전체" 행을 더한다.
- 1.9의 시뮬레이션 칸은 설명 문단 아래에 "움직인 입력 · 경로 중심에서의 폭 · 범위의 근거" 표를 둔다. 과거 평균의 오차는 기간·표본 수·표준편차와 계산식을 검사기 값으로 적고, 관측값 사이의 차이는 설명과 관측값을 적는다. 표 아래에 모양과 상관은 관례라는 한 줄을 둔다. 경로 안 변동 없이 시나리오 값만 뽑은 보고서는 분포 차트와 "다른 시드로 다시 실행" 단추를 숨기고 사유와 찾아본 자료를 적는다. 세 값뿐인 막대 차트는 시나리오 표와 같은 내용이어서 그리지 않는다. 이때 안전마진 문장에 하방 폭이 좁게 잡혔다는 한계를 붙인다.
- 1.9의 직접 추정 확률은 확률가중 가치 칸 바로 아래에 과거 빈도 대조를 보인다. 빈도가 있으면 "상태 · 과거 빈도(횟수/표본 수) · 채택 확률 · 빈도와 다르게 본 이유" 표와 표본 범위 한 줄("과거 빈도 · 범위 설명 · 표본 n개를 여기 적은 기준으로 나눠 센 횟수입니다")을, 없으면 "과거 빈도와 대조하지 않은 작성자 판단"과 사유, 찾아본 자료를 한 줄로 적는다. 표의 채택 확률은 YAML 값이며 독자가 확률 칸을 바꿔도 따라 바뀌지 않는다는 점을 함께 적는다.
- 1.8·1.9 보고서의 표지에는 평가 시점을 늘 적는다. 주가 기준일이 평가 시점을 지났으면 계산기 카드에 "N일 할인 전" 대신 "지난 N일만큼 늘리기 전"이라고 적는다(2026-12-30).
- 최근 12개월 방식(`valuation_basis: ltm`)의 표지에는 "평가 시점은 주가 기준일 · 출발 실적 최근 12개월(시작\~끝)"을 적는다. 연도별 표의 첫 열은 "1년차 (2026.10\~2027.9)", 차트의 축과 지표 카드는 "1년차"로 쓴다. 값이 같아지는 "평가 시점 기준 가치" 카드는 보이지 않는다(2026-12-30).
- 확률을 바꾼 값은 사용자 가정으로 표시한다. 무효 입력의 영향을 받는 가치·가중값·차트는 N/A로 바꾸거나 숨긴다.
- 하방 지표는 "모형 기반 안전마진 기준", "시나리오 기반 안전마진 기준 (분포 미산출)", "기본 경로 조건부 분포"로 쓴다. 기준과 현재 마진의 비교에는 같은 분모를 쓴다. 투자 성공 색상이나 안전 판정을 붙이지 않는다. 차트 옆의 가치 초과 비율은 모형의 표본 비율임을 명시한다. 시나리오 값만 추출할 때는 그 추출 방식과 횟수를 적는다. 중요한 하방 위험이 빠진 분포는 시뮬레이션에서 조건부로 표시한다. 1.9는 안전마진 칸에 "조건부 모형 기반 안전마진 기준" 또는 "조건부 시나리오 기반 안전마진 기준 (분포 미산출)"을 "빠진 위험 제외"라는 작은 글과 함께 보이고, 바로 옆에 "전체 위험 기준 · 미산출" 칸을 둔다. 판정 문장에는 빠진 위험의 원문과 "그 위험이 일어나지 않는 경우에 한정"이라는 조건을 적는다. 1.8은 기준과 비교를 미산출로 둔다 (가이드라인 11.3·12.3절).
- 안전마진과 현재가 대비는 분모가 달라 같은 차이도 숫자가 다르다(2026-12-25). 지표 카드의 보조 줄에 식을 적는다: 안전마진 카드는 "1 − 현재가 ÷ 가치", 계산기의 현재가 대비 카드는 "가치 ÷ 현재가 − 1". 안전마진 해석 문장 아래에 `#mosN`으로 두 비율의 차이와 안전마진 기준의 뜻(모형 기반은 `1 − 아래 절반의 평균 ÷ 중앙값`, 시나리오 기반은 `1 − 비관 가치 ÷ 기본 가치`)을 고정 문구로 적는다. 판정어는 붙이지 않는다.
- "발행 가정의 영향"은 설명과 표를 모두 접는 상자에 넣어 시나리오 버튼 앞에 제목 한 줄만 보인다(2026-12-30). 카드(`.cd`)로 감싸지 않는다. 보고서 위쪽의 "입력별 영향 보기" 링크를 누르면 상자가 펼쳐진다. 안쪽 "지분가치로 보기"의 아래 선은 긋지 않고 바깥 상자의 선 하나만 둔다. 이 표는 한 칸에 값 하나와 그 결과만 적는다(2026-12-25). 열은 입력, 상태, 채택값, 하한 입력 → 주당가치, 상한 입력 → 주당가치, 근거와 한계다. 입력값에는 단위를 붙인다. 주당가치 뒤 괄호는 채택값일 때의 주당가치와 견준 변화율이고, 채택값의 가치가 0 이하면 적지 않는다. 범위의 끝이 채택값과 같으면 "채택값과 같음"이라고 적는다. 넓은 화면에서 칸이 좁아 낱말 가운데가 끊기지 않게 이 표에는 `word-break:keep-all`을 주고, 숫자와 단위, 입력값과 주당가치 사이는 줄이 바뀌지 않는 공백으로 잇는다(줄은 괄호 앞에서만 바뀐다). 표 위에 변화율의 절댓값이 큰 입력 셋을 한 문장으로 적는다. 지분가치는 표 아래 접는 상자에 정수 단위로 둔다.

## 8. 외부 자원

| 자원 | 주소 |
|---|---|
| Chart.js 4.4.1 | `https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.js` |
| js-yaml 4.1.0 | `https://cdnjs.cloudflare.com/ajax/libs/js-yaml/4.1.0/js-yaml.min.js` |
| Tabler 아이콘 글꼴 | `https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.42.0/dist/tabler-icons.min.css` |

라이브러리 스크립트는 템플릿 스크립트보다 앞에 둔다.

보고서 HTML을 Nextcloud로 공유할 때 서버가 쓰는 콘텐츠 보안 정책(CSP) 값을 `deploy/nextcloud_csp`에 둔다. 위 표의 주소(`cdnjs.cloudflare.com`, `cdn.jsdelivr.net`)와 템플릿의 인라인 스크립트·스타일을 허용하는 값이다. 외부 자원의 주소를 바꾸거나 더하면 그 파일도 함께 고친다.

`dist/`에 빌드한 HTML도 이 외부 자원을 사용하므로 라이브러리와 아이콘 글꼴을 불러오려면 인터넷이 필요하다. `npm run render`는 화면 코드와 글자를 점검하지만 실제 브라우저의 모양과 차트는 확인하지 않는다.

## 9. 템플릿을 고칠 때

- 새 기능은 선택 항목으로 더한다. 그 항목을 쓰지 않는 YAML의 결과는 바뀌면 안 된다.
- 회사에 특수한 문장은 템플릿에 넣지 않는다. YAML에서 받는다.
- 화면의 모든 숫자는 입력값에서 계산한다. 결과를 코드에 적어 두지 않는다.
- 고친 뒤 검증용 YAML을 모두 다시 돌린다. 삼성전자는 원본 코드와 18개 항목이 일치해야 한다.
- `SCHEMA.md`의 해당 절과 변경 기록, `template_version`을 함께 고친다.

## 10. 좁은 화면 (모바일)

폭 640px 이하의 화면에는 `<style>` 끝의 `@media (max-width:640px)` 구획이 적용된다. 넓은 화면의 모양은 이 구획으로 바뀌지 않는다. 고칠 때는 이 구획과 `--fs-*` 변수의 값만 고친다.

**글자 크기.** 변수의 값만 바꾼다. 본문의 대부분을 차지하는 보조 글(`.sm`)과 목록, 표를 15px 안팎으로 키우는 것이 목적이다.

| 변수 | 쓰는 곳 | 넓은 화면 | 좁은 화면 |
|---|---|---|---|
| `--fs-body` | 본문 문단 | 15px | 17px |
| `--fs-list` | 핵심 요약 목록(`ul.b`), 안전마진 해석 문장 | 14px | 16px |
| `--fs-sm` | 보조 설명(`.sm`), 카드 안의 목록, 오류와 경고, 쌓아 그린 표의 값 | 13px | 15px |
| `--fs-label` | 지표 카드의 이름(`.ml`), 입력 행의 이름(`.ir`) | 13px | 14px |
| `--fs-tbl` | 숫자 표 | 13px | 14px |
| `--fs-xs` | 표지 태그, 범례, 입력 단위, 쌓아 그린 표의 머리글 | 12px | 13px |
| `--fs-h1`, `--fs-h2`, `--fs-h3` | 제목 | 27.5px, 22.5px, 16px | 25px, 21px, 18px |
| `--fs-mv` | 지표 카드의 값 | 22px | 21px |
| `--fs-big` | 주당 내재가치 | 48px | 42px |
| `--fs-in` | 입력칸, 버튼 | 14px | 16px |
| `--fs-code` | YAML 원문 칸 | 12px | 16px |

입력칸과 YAML 원문 칸을 16px로 두는 것은 iOS 사파리가 16px보다 작은 입력칸을 누르면 화면을 확대하기 때문이다.

**줄바꿈과 여백.**

- `.rp`에 `word-break:keep-all`과 `overflow-wrap:break-word`를 준다. 한글이 낱말 가운데서 끊기지 않고, 주소처럼 긴 문자열만 중간에서 끊긴다. `overflow-wrap:anywhere`는 표의 칸을 다시 한 글자 폭으로 줄이므로 쓰지 않는다.
- 바깥 여백은 12px, 카드 안쪽 여백은 `.875rem 1rem`, 지표 카드는 `.75rem .875rem`이다.
- 지표 카드 격자(`.gr`)는 2열로 고정하고, 2열 카드(`.g2`)와 3단 구성(`.g3`)은 1열로 쌓는다. 폭 320px에서도 가로로 넘치지 않는다.
- 입력칸은 높이 40px, 폭 104px이고 버튼의 안쪽 여백은 `10px 14px`이다.

**숫자 표 (`table.t`, `.l`이 없는 표).** 칸을 줄이지 않고 `.tw` 안에서 가로로 민다.

- 첫 열을 뺀 칸은 한 줄로 둔다(`white-space:nowrap`). 17자 이상인 칸은 화면 코드의 `tbl`이 `td.w`로 표시하며, 이 칸은 줄을 바꾸고 최소 폭 11em을 갖는다. 머리글과 첫 열은 낱말 단위로 줄을 바꾼다.
- 첫 열은 `position:sticky`로 제자리에 두고 폭은 화면의 42%를 넘지 않는다. 배경은 표가 놓인 면의 색이다(`--tb`. 카드 안이면 `--surface-2`, 밖이면 `--surface-1`). 밀려 들어온 칸이 카드 안쪽 여백에 비치지 않게 첫 열 왼쪽을 같은 색으로 1rem 덮는다(`box-shadow:-1rem 0 0`. 흐림이 없는 단색 면이며 그림자 효과가 아니다).
- 고정한 칸의 아래 선이 사라지지 않게 `border-collapse:separate`로 그린다.

**글 위주의 표 (`table.l`).** 가로로 밀지 않고 행마다 칸을 위아래로 쌓는다.

- 머리글 행(`tr.hd`)은 감춘다. 행의 첫 칸은 그 행의 제목으로 굵기 500이다.
- 열이 셋 이상이면 둘째 칸부터 칸 위에 머리글을 작은 글씨로 붙인다. 화면 코드의 `tbl`이 칸의 `data-l`에 머리글을 넣고 CSS가 `::before`로 그린다. 열이 둘인 표는 머리글을 붙이지 않는다(제목과 내용으로 읽힌다).
- 빈 칸은 감춘다. 행 사이에 구분선을 긋는다.

**확인하는 법.** jsdom 화면 점검은 모양을 보지 않는다. 좁은 화면은 실제 브라우저를 폭 320px과 360px로 두고 다음을 본다: 문서의 `scrollWidth`가 화면 폭과 같은가, `.tw` 밖으로 나간 요소가 없는가, 숫자 표가 가로로 밀리고 첫 열이 남는가, 글 위주의 표가 쌓이는가. 넓은 화면(폭 700px, 1000px)에서는 고치기 전과 문서 높이가 같아야 한다.

## 11. 떠 있는 이동 버튼

화면 오른쪽 아래에 버튼 셋을 세로로 띄운다(`nav.fb`. `position:fixed`, 오른쪽과 아래에서 16px, 좁은 화면에서는 12px). 위에서부터 목차, 맨 위로, 맨 아래로다. 전체 보고서와 간이 보고서에 똑같이 나온다.

- 버튼은 40px 정사각형(좁은 화면 44px)이고 면은 `--surface-2`, 테두리는 `0.5px solid var(--border-strong)`, 모서리는 `--radius`다. 본문 위에 뜨므로 면을 불투명하게 둔다. 포인터를 올리거나 목차가 열려 있으면 글자색을 `--text-primary`로, 테두리를 `--border-accent`로 바꾼다. 그림자는 쓰지 않는다.
- 아이콘은 Tabler 외곽선 아이콘(list, arrow-up, arrow-down)의 경로를 인라인 SVG로 넣는다. 아이콘 글꼴을 불러오지 못해도 버튼이 비지 않게 하려는 것이다. 크기는 글자 크기(`--fs-h3`)의 1.25배다.
- 버튼에는 글자를 넣지 않고 `aria-label`과 `data-tooltip`에 이름을 적는다. 포인터가 있는 기기(`@media (hover:hover)`)에서는 버튼 왼쪽에 이름을 말풍선으로 보여 준다(면 `--text-primary`, 글자 `--surface-1`, `--fs-xs`).
- 목차 버튼을 누르면 버튼 왼쪽에 목차 상자(`.tc`)가 열린다. 그 순간 `#rep` 안의 장 제목(`h2`)을 읽어 목록을 만들므로 YAML을 다시 그려도 맞는다. 항목을 누르면 상자를 닫고 그 장으로 부드럽게 스크롤한다(`behavior:'smooth'`). 움직임을 줄이도록 설정한 기기(`prefers-reduced-motion: reduce`)에서는 바로 옮긴다. 주소의 `#` 뒤는 바꾸지 않는다. 다시 누르거나, 바깥을 누르거나, Esc를 누르면 닫힌다. 그린 보고서가 없으면 안내 한 줄을 보여 준다.
- 목차 상자는 폭 300px(화면 폭에서 80px을 뺀 값을 넘지 않는다), 높이는 화면의 70%와 560px 가운데 작은 값까지이고 넘치면 안에서 세로로 민다.
- 맨 위로와 맨 아래로는 문서의 처음과 끝으로 바로 옮긴다. 여기에는 부드러운 스크롤을 쓰지 않는다(문서가 길다).
- 인쇄할 때는 감춘다(`@media print`).
- 버튼과 목차 상자는 `#rep` 밖에 있어 `npm run render -- --text`의 화면 글자에 들어가지 않는다. 버튼의 동작 코드는 라이브러리(js-yaml, Chart.js)를 불러오지 못했을 때도 돌도록 화면 코드의 시작 구획과 따로 둔다.
