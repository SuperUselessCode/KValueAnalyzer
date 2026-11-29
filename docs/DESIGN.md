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
input,textarea{width:100%;height:32px;padding:4px 8px;font:inherit;font-size:14px;color:var(--text-primary);
  background:var(--surface-2);border:0.5px solid var(--border);border-radius:6px;outline:none}
textarea{height:auto}
input:focus,textarea:focus{border-color:var(--border-accent)}
button{padding:8px 16px;font:inherit;font-size:14px;color:var(--text-primary);background:transparent;
  border:0.5px solid var(--border-strong);border-radius:var(--radius);cursor:pointer}
button:hover{background:var(--bg-neutral)}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);border:0}
```

## 3. 보고서 스타일

보고서 전체는 `.rp` 안에 그린다.

```css
.rp{font-size:15px;line-height:1.7;color:var(--text-primary);padding:1rem 0}
.rp p{margin:0 0 .75rem}
.rp h2{font-size:22.5px;font-weight:700;margin:2.25rem 0 .75rem;padding-top:1.25rem;border-top:0.5px solid var(--border)}
.rp h3{font-size:16px;font-weight:500;margin:1.25rem 0 .5rem}
.rp .cd{background:var(--surface-2);border:0.5px solid var(--border);border-radius:12px;padding:1rem 1.25rem}
.rp .gr{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.rp .g2{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:12px}
.rp .g3{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}
.rp .mc{background:var(--bg-neutral);border-radius:var(--radius);padding:.85rem 1rem}
.rp .ml{font-size:13px;color:var(--text-secondary)}
.rp .mv{font-size:22px;font-weight:500;font-variant-numeric:tabular-nums}
.rp .sm{font-size:13px;color:var(--text-secondary);line-height:1.6}
.rp .tw{overflow-x:auto}
.rp table.t{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}
.rp table.t th,.rp table.t td{padding:6px 8px;border-bottom:0.5px solid var(--border);text-align:right;vertical-align:top}
.rp table.t th{color:var(--text-secondary);font-weight:500}
.rp table.t td:first-child,.rp table.t th:first-child,.rp table.l td,.rp table.l th{text-align:left}
.rp .ir{display:grid;grid-template-columns:minmax(0,1fr) 96px 30px;gap:8px;align-items:center;font-size:13px;color:var(--text-secondary);margin:6px 0}
.rp .ir input{text-align:right}
.rp .ir em{font-style:normal;font-size:12px;color:var(--text-muted)}
.rp .tag{display:inline-block;font-size:12px;padding:2px 8px;border-radius:var(--radius);background:var(--bg-accent);color:var(--text-accent)}
.rp .lg{display:flex;flex-wrap:wrap;gap:16px;font-size:12px;color:var(--text-secondary);margin:4px 0 8px}
.rp .lg span{display:flex;align-items:center;gap:6px}
.rp .sw{width:10px;height:10px;border-radius:2px;display:inline-block}
.rp ul.b{margin:.25rem 0;padding-left:1.1rem;font-size:14px;line-height:1.65}
.rp ul.b li{margin:.25rem 0}
.rp .er{font-size:13px;color:var(--text-danger);margin:.5rem 0 0}
.rp .up{color:var(--text-success)}
.rp .dn{color:var(--text-danger)}
```

## 4. 구성 요소

| 요소 | 클래스 | 규칙 |
|---|---|---|
| 표지 태그 | `.tag` | 종목코드, 기준일, 단위. 한 줄에 나열 |
| 제목 | `h1` 27.5px, `h2` 22.5px, `h3` 16px | 보고서 제목 `h1`과 장 제목 `h2`는 굵기 700, 소제목 `h3`은 500. `h1`과 `h2`는 처음 값(22px, 18px)의 1.25배다 (2026-11-23). `h2` 위에 구분선 |
| 카드 | `.cd` | 흰 면, 0.5px 테두리, 모서리 12px. 표·입력 묶음·설명 상자를 담는다 |
| 지표 카드 | `.mc` 안에 `.ml`, `.mv`, `.sm` | 이름 13px, 값 22px, 보조 설명 13px. `.gr` 격자에 놓는다 |
| 격자 | `.gr`, `.g2`, `.g3` | 지표 카드, 2열 카드, 3단 구성 |
| 표 | `table.t` | 첫 열 왼쪽, 나머지 오른쪽 정렬. 글 위주의 표는 `.l`을 더해 전부 왼쪽. 넓으면 `.tw`로 감싸 가로 스크롤 |
| 간이 보고서의 지표 | `h3` "해자 판단과 가격 점검" 아래 `.gr` 격자의 지표 카드 여섯 개 | 간이 보고서(`stage: brief`)의 핵심 요약 뒤에 놓는다. 해자 판단, 세 지표, 가격 점검의 두 숫자. 표지 태그 맨 앞에 "간이 보고서"를 붙인다 |
| 연결표 | `h3` "가치평가와의 연결" 아래 `table.t.l` | 서술 장 끝에 놓는다 (`sections`의 `link`). 열은 확인한 것, 영향받는 입력값·촉매, 방향이다. 입력값은 key가 아니라 이름으로 보여 주고 촉매는 ID로 보여 준다 |
| 장 머리 한 줄 | 강조 상자와 같은 모양. 굵은 글씨 "이 장에서 볼 것"으로 시작 | 촉매, 가치평가, 민감도, 안전마진 장의 맨 위. YAML의 `lead`를 적었을 때만 |
| 입력 행 | `.ir` | 이름, 입력칸(96px), 단위의 3열. 근거는 묶음 아래 `.sm`으로 |
| 강조 상자 | `.cd`에 `border-left:2px solid var(--border-accent); border-radius:0` | 한쪽 테두리에는 둥근 모서리를 쓰지 않는다 |
| 강조 카드 | `.cd`에 `border:2px solid var(--border-accent)` | 3단 구성의 가운데 칸 |
| 큰 숫자 | `font-family:var(--font-voice); font-size:48px; font-weight:500` | 주당 내재가치 한 곳에만 |
| 범례 | `.lg` 안에 `.sw` | 차트 위에 놓는다. 차트 자체 범례는 끈다 |
| 오류, 경고 | `.er`, `color:var(--text-warning)` | 해당 입력 묶음 바로 아래 |
| 아이콘 | `<i class="ti ti-이름" aria-hidden="true">` | Tabler 외곽선 아이콘. 장식용으로만 |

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

## 8. 외부 자원

| 자원 | 주소 |
|---|---|
| Chart.js 4.4.1 | `https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.js` |
| js-yaml 4.1.0 | `https://cdnjs.cloudflare.com/ajax/libs/js-yaml/4.1.0/js-yaml.min.js` |
| Tabler 아이콘 글꼴 | `https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.42.0/dist/tabler-icons.min.css` |

라이브러리 스크립트는 템플릿 스크립트보다 앞에 둔다.

`dist/`에 빌드한 HTML도 이 외부 자원을 사용하므로 라이브러리와 아이콘 글꼴을 불러오려면 인터넷이 필요하다. `npm run render`는 화면 코드와 글자를 점검하지만 실제 브라우저의 모양과 차트는 확인하지 않는다.

## 9. 템플릿을 고칠 때

- 새 기능은 선택 항목으로 더한다. 그 항목을 쓰지 않는 YAML의 결과는 바뀌면 안 된다.
- 회사에 특수한 문장은 템플릿에 넣지 않는다. YAML에서 받는다.
- 화면의 모든 숫자는 입력값에서 계산한다. 결과를 코드에 적어 두지 않는다.
- 고친 뒤 검증용 YAML을 모두 다시 돌린다. 삼성전자는 원본 코드와 18개 항목이 일치해야 한다.
- `SCHEMA.md`의 해당 절과 변경 기록, `template_version`을 함께 고친다.
