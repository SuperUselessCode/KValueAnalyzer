#!/usr/bin/env python3
"""공시 원문과 PDF를 텍스트로 바꿔 sources/<회사>/extract/에 둔다. 한 번 바꾼 것은 다시 바꾸지 않는다.

저장소의 가상환경(.venv/)에 있는 파이썬으로만 실행한다. 시스템 파이썬이나 다른 프로젝트의 환경으로 실행하지 않는다.
가상환경이 없으면 저장소 폴더에서 `npm run venv`로 만든다.

  .venv/bin/python -I tools/extract.py <회사> <접수번호 | zip | pdf> [...]
  .venv/bin/python -I tools/extract.py <회사> <pdf> --pages 5,7-9   # 그 쪽만 그림으로도
  .venv/bin/python -I tools/extract.py <회사> --list                # 이미 있는 것
  (npm run extract -- <회사> ... 도 같다)

- 접수번호(14자리)를 적으면 옆 폴더의 수집기(../kvalue-collector, 환경변수 KVC_DIR로 바꿀 수 있다)의
  data/raw/dart 아래에서 원문 zip을 찾는다. 없으면 먼저 수집기 폴더에서 `uv run kvc collect document <접수번호>`로 받는다.
- 공시는 <접수번호>.txt, PDF는 <파일 이름>.txt로 쓴다. 표의 한 행이 한 줄이고 칸은 " | "로 나뉜다.
  PDF는 쪽마다 "##### PAGE n" 줄이 붙는다.
- 그림으로 된 표는 --pages로 그 쪽만 JPG(<파일 이름>_pNN.jpg)로 뽑아 본다. 모든 쪽을 그림으로 뽑지 않는다.
- --force를 붙이면 이미 있어도 다시 만든다.
"""
import glob
import html
import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KVC = os.environ.get("KVC_DIR") or os.path.join(os.path.dirname(ROOT), "kvalue-collector")


def in_repo_venv():
    return os.path.realpath(sys.prefix) == os.path.realpath(os.path.join(ROOT, ".venv"))


def dart_text(zip_path):
    z = zipfile.ZipFile(zip_path)
    parts = []

    def row(m):
        r = re.sub(r"\s+", " ", m.group(0))
        r = re.sub(r"(?is)<(TD|TH|TU|TE)[^>]*>", " | ", r)
        r = re.sub(r"(?s)<[^>]+>", "", r)
        cells = [c.strip() for c in r.split("|")]
        if all(c in ("", "-") for c in cells):
            return "\n"
        return "\n" + " | ".join(cells).strip(" |") + "\n"

    for n in z.namelist():
        raw = z.read(n)
        t = None
        for enc in ("utf-8", "euc-kr", "cp949"):
            try:
                t = raw.decode(enc)
                break
            except Exception:
                pass
        if t is None:
            t = raw.decode("utf-8", "replace")
        t = re.sub(r"(?is)<TR[^>]*>.*?</TR>", row, t)
        t = re.sub(r"(?is)<(P|TITLE|TABLE|BR|SECTION-\d|PGBRK|LIBRARY|COVER-TITLE)[^>]*>", "\n", t)
        t = re.sub(r"(?s)<[^>]+>", "", t)
        t = html.unescape(t)
        t = re.sub(r"[ \t\xa0]+", " ", t)
        t = re.sub(r"\n\s*\n+", "\n", t)
        parts.append(f"##### FILE {n}\n{t}")
    return "\n".join(parts)


def pdf_text(pdf_path):
    import pdfplumber
    out = []
    with pdfplumber.open(pdf_path) as pdf:
        for i, p in enumerate(pdf.pages, 1):
            out.append(f"\n##### PAGE {i}\n{p.extract_text() or ''}")
    return "\n".join(out)


def pdf_pages(pdf_path, pages, outdir, stem):
    import pypdfium2 as pdfium
    doc = pdfium.PdfDocument(pdf_path)
    made = []
    for n in pages:
        if 1 <= n <= len(doc):
            dst = os.path.join(outdir, f"{stem}_p{n:02d}.jpg")
            doc[n - 1].render(scale=1.6).to_pil().convert("RGB").save(dst, quality=80)
            made.append(dst)
    return made


def parse_pages(s):
    pages = []
    for part in s.split(","):
        if "-" in part:
            a, b = part.split("-")
            pages += list(range(int(a), int(b) + 1))
        elif part.strip():
            pages.append(int(part))
    return pages


def find_zip(no):
    hits = glob.glob(os.path.join(KVC, "data", "raw", "dart", "**", f"*{no}*.zip"), recursive=True)
    return sorted(hits)[-1] if hits else None


def main(argv):
    if not in_repo_venv():
        print("저장소의 가상환경으로 실행합니다: .venv/bin/python -I tools/extract.py ... (없으면 npm run venv)", file=sys.stderr)
        return 2
    args = [a for a in argv if not a.startswith("--")]
    force = "--force" in argv
    pages = []
    if "--pages" in argv:
        i = argv.index("--pages")
        pages = parse_pages(argv[i + 1])
        args = [a for a in args if a != argv[i + 1]]
    if not args:
        print(__doc__)
        return 2
    company, items = args[0], args[1:]
    outdir = os.path.join(ROOT, "sources", company, "extract")
    os.makedirs(outdir, exist_ok=True)
    if "--list" in argv or not items:
        for f in sorted(os.listdir(outdir)):
            print(f"{os.path.getsize(os.path.join(outdir, f)):>10,}  {f}")
        return 0
    code = 0
    for it in items:
        if re.fullmatch(r"\d{14}", it):
            src, stem, kind = find_zip(it), it, "dart"
            if not src:
                print(f"[없음] {it}: 수집기에 원문이 없습니다. 수집기 폴더에서 `uv run kvc collect document {it}`로 먼저 받습니다.")
                code = 1
                continue
        elif it.lower().endswith(".zip"):
            m = re.search(r"(\d{14})", os.path.basename(it))
            src, stem, kind = it, (m.group(1) if m else os.path.splitext(os.path.basename(it))[0]), "dart"
        elif it.lower().endswith(".pdf"):
            src, stem, kind = it, os.path.splitext(os.path.basename(it))[0], "pdf"
        else:
            print(f"[모름] {it}: 접수번호 14자리, zip, pdf 가운데 하나를 적습니다.")
            code = 2
            continue
        dst = os.path.join(outdir, stem + ".txt")
        if os.path.exists(dst) and not force:
            print(f"[있음] {dst} ({os.path.getsize(dst):,}바이트). 다시 만들지 않았습니다.")
        else:
            text = dart_text(src) if kind == "dart" else pdf_text(src)
            with open(dst, "w", encoding="utf-8") as f:
                f.write(text)
            print(f"[만듦] {dst} ({len(text):,}자, {text.count(chr(10)) + 1:,}줄)")
        if kind == "pdf" and pages:
            for p in pdf_pages(src, pages, outdir, stem):
                print(f"[그림] {p}")
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
