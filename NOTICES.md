# Third-Party Notices & License Inventory

This project embeds a set of **local CV extraction + OCR** libraries, plus the
packages they require. Every package below is permissively licensed; this file is
the pinned inventory for commercial-use review.

**Scope.** Runtime base install of: `python-docx`, `pypdf`, `python-pptx`,
`pypdfium2`, `rapidocr-onnxruntime` (CV upload/extraction/OCR) and their
transitive closure. No optional extras. Enumerated statically from the resolved
dependency graph. 26 packages total.

MemPalace and ChromaDB were removed on 2026-10-30 (the applicant brain, Phase 2,
docs/applicant-brain.md section 12): the chat diary is now the app's own
standard-library code, so they and the 65 packages only they pulled into this
inventory (grpc, OpenTelemetry, the Kubernetes client, tokenizers, Hugging Face Hub
and others) are gone from it. A few of those (pydantic, anyio, click, idna, h11) are
still installed by Flask and the model SDKs, which this inventory does not cover.

## License summary

- **All 21 packages are permissively licensed**: MIT, BSD, Apache-2.0, PSF,
  HPND/MIT-CMU, or public-domain equivalents.
- **No strong copyleft** (no GPL / LGPL / AGPL) anywhere.
- **Weak copyleft (MPL-2.0, file-level only):** `tqdm`. It obliges sharing
  modifications *to that package's own files* only; **no obligation on this
  application's code**. Standard for commercial use; flagged for completeness.

## OCR engine and models (Apache-2.0, bundled, offline)

- **OCR:** `rapidocr-onnxruntime` (Apache-2.0) running the **PP-OCR models (Apache-2.0)**
  that ship inside its wheel: no separate binary, no download. Runs on `onnxruntime`
  (MIT). Scanned PDFs are rasterized with **`pypdfium2`** (BSD-3-Clause / Apache-2.0;
  bundles Google's **PDFium**, BSD-3-Clause).
- **No embedding model** is used or downloaded.
- **No non-commercial licenses on any engine or model.**

## Speech to text for the practice interview (the `[interview]` extra, shipped in the installers)

- **Engine:** `faster-whisper` (MIT) on `ctranslate2` (MIT), `tokenizers` (Apache-2.0),
  `huggingface-hub` (Apache-2.0, used only for the one-time model download) and `onnxruntime`
  (MIT, its voice-activity filter). Runs on the person's computer.
- **Audio decoding:** `av` (PyAV, BSD-3-Clause). Its wheels bundle **FFmpeg as shared libraries
  under LGPL-3.0-or-later** (built with `--enable-version3`, no GPL parts). This is weak copyleft:
  the libraries ship unmodified and dynamically linked, so they can be replaced, and the app's own
  license (AGPL-3.0) is compatible. To do before a public release: put the LGPL-3.0 text in the
  installer (the PyAV wheel carries no copy of it).
- **Model:** OpenAI Whisper `base` converted by Systran (`Systran/faster-whisper-base`, MIT),
  about 140 MB. Not in the installer: downloaded once on first use, pinned to one revision.

## Full runtime closure

| Package | Version | License |
|---|---|---|
| certifi | 2026.7.22 | Mozilla Public License 2.0 (MPL 2.0) |
| charset-normalizer | 3.5.2 | MIT License |
| colorama | 0.4.6 | BSD License |
| flatbuffers | 25.12.19 | Apache Software License |
| idna | 3.20 | BSD-3-Clause |
| lxml | 6.1.1 | BSD-3-Clause |
| numpy | 2.5.1 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 |
| onnxruntime | 1.27.0 | MIT License |
| opencv-python | 5.0.0.93 | Apache Software License |
| packaging | 26.2 | Apache-2.0 OR BSD-2-Clause |
| pillow | 12.3.0 | HPND (MIT-CMU) |
| protobuf | 7.35.1 | BSD-3-Clause |
| pyclipper | 1.4.0 | MIT |
| pypdf | 6.14.2 | BSD-3-Clause |
| pypdfium2 | 5.11.0 | BSD-3-Clause / Apache-2.0 (PDFium BSD-3) |
| python-docx | 1.2.0 | MIT License |
| python-pptx | 1.0.2 | MIT License |
| PyYAML | 6.0.3 | MIT License |
| rapidocr-onnxruntime | 1.4.4 | Apache-2.0 |
| requests | 2.34.2 | Apache-2.0 |
| shapely | 2.1.2 | BSD License |
| six | 1.17.0 | MIT License |
| tqdm | 4.68.4 | MPL-2.0 AND MIT (weak, file-level) |
| typing_extensions | 4.16.0 | PSF-2.0 |
| urllib3 | 2.8.0 | MIT License |
| xlsxwriter | 3.2.9 | BSD License |

## Excluded (intentionally not installed)

| Extra / package | Pulls | License | Why excluded |
|---|---|---|---|
| `mempalace`, `chromadb` (removed 2026-10-30) | grpc, OpenTelemetry, tokenizers, and 60+ more | permissive | the chat diary is our own code now |
| `reportlab` (test-only) | — | BSD | generates sample PDFs in tests; **not a runtime dependency** |

## Adapted open-source code (attribution)

Small pieces of this application's own code were adapted, and rewritten in our shape,
from two MIT-licensed projects. Both licenses permit this with attribution; the notices
below satisfy that. No stealth, anti-detection, proxy, or LinkedIn-automation code was
taken from either project (CLAUDE.md §7).

- **career-ops** — Copyright (c) 2026 Santiago Fernández de Valderrama Aparicio. MIT.
  Ideas and logic adapted: the numeric fact gate (`tailoring/fact_gate.py`, after
  `verify-cv-facts.mjs`), posting-URL and company/role dedup keys (`sourcing/dedup.py`,
  after `url-key.mjs` and the dedup helpers in `scan.mjs`), and the knock-out screening
  question list (`drafting/drafter.py`, after `modes/apply.md`).
- **AIHawk** v0.68.0 (post 2 September 2026 MIT relicense; nothing from earlier AGPL
  releases was used) — Copyright (c) 2024-2026 AIHawk contributors. MIT. Logic adapted:
  the visible-control predicate used by the assisted-apply filler
  (`extension/autofill_core.js`, after the snapshot visibility rule in `mcp/actions.py`)
  and the covered-button diagnosis in the desktop shell's submit step
  (`shell-electron/main.js`).

OpenCATS (MPL-2.0 / CATS Public License) and PeelJobs (MIT) were reviewed; no code was
copied from either. OpenCATS's candidate status vocabulary informed the inbox
classifier's wording list only.

AienTech/dossier (AGPL-3.0) was studied for product ideas only; no code, text or assets were
copied, and everything that came of it is our own Python and JavaScript. The ideas: a fact gate
that also checks names, tools and credentials (`tailoring/fact_gate.py`), a "What changed" summary
computed from the resume rather than written by a model (`tailoring/changes.py`), trims that can
be put back (`tailoring/assembler.py`), refine actions made from coverage gaps, and showing a
company's brand apart from its legal name (`sourcing/brands.py`).

## Job data sources (attribution)

- **remoteintech/remote-jobs** (https://github.com/remoteintech/remote-jobs), ISC License,
  Copyright (c) remoteintech contributors. Used 2026-10-30 as a list of company names and careers
  URLs to find public ATS boards; 42 verified boards were added to `seed/watchlist_seed.csv`
  (marked `source=remoteintech` in `seed/watchlist_evidence.csv`). Only those facts were used; no
  text from the project was copied. Used again 2026-11-25, company names only, for boards of
  employers with no sponsorship record: 33 more verified boards (21 of them listed in
  `seed/watchlist_general.csv`).
- **Hacker News "Ask HN: Who is hiring?"** (https://news.ycombinator.com), read through the HN
  search API (https://hn.algolia.com/api). **Off by default**: the adapter
  (`sourcing/hackernews.py`) runs only with `HN_WHOISHIRING=1`, because Y Combinator's site terms
  (https://www.ycombinator.com/legal/) restrict commercial use of HN content. When switched on,
  rows carry only facts from each post's first line and link back to the post; the posts' text
  is not copied, and the rows are credited "via Hacker News" (docs/feed.md). While it is off, no
  HN data is fetched, stored, published or credited.

## Bundled ZIP-to-county table (public domain)

- **US Census Bureau, 2020 ZCTA to County Relationship File** (https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt),
  a work of the US government, public domain. `seed/zip_county.tsv.gz` keeps, for each ZIP code
  area, its state and the county holding at least 90% of its land area (ZIPs split more evenly
  are left out). Autofill reads it to fill a form's County box from the person's own ZIP code.

## Bundled brand icons (CC0)

- **Simple Icons** 16.33.0 (simpleicons.org, npm `simple-icons`) — **CC0 1.0 Universal**
  (public domain dedication). 67 technology logos (SVG path plus official brand hex) are vendored
  in `ui/static/vendor/techlogos.js` and shown on the Projects cards to name an idea's main
  technology. Nothing is fetched at runtime. The marks remain trademarks of their owners and are
  used only to identify the technology, which CC0 does not change.

## Bundled syntax highlighter (BSD-3-Clause)

- **highlight.js** 11.11.1 (highlightjs.org, cdnjs `highlight.js/11.11.1`), **BSD 3-Clause**,
  Copyright (c) 2006, Ivan Sagalaev. The common bundle (`ui/static/vendor/highlight-11.11.1.min.js`,
  which carries python, javascript, typescript, json, yaml, bash, go, java, sql, ini/toml, markdown,
  css and xml/html) plus the `dockerfile` grammar (`ui/static/vendor/highlight-dockerfile-11.11.1.min.js`)
  colour the code excerpts in Projects, Learn it and Defend it. No highlight.js theme CSS is shipped;
  the colours are our own tokens in `styles.css`. Nothing is fetched at runtime. Full license text:
  `ui/static/vendor/highlight-LICENSE.txt`.

## Bundled LaTeX (TinyTeX, a minimal TeX Live)

The desktop installers carry their own LaTeX so resumes typeset with no separate install:
**TinyTeX v2026.11** (https://github.com/rstudio/tinytex-releases), a minimal build of
**TeX Live 2026** (https://tug.org/texlive/), with only the TeX Live packages the resume
templates load (`packaging/texlive-packages.txt`). It is installed by
`packaging/install_tinytex.py` into `resources/engine/tinytex` and runs as separate programs
(pdflatex, kpsewhich) that the app starts; none of it is linked into the app's own code.

- **TinyTeX** (Yihui Xie and Posit), **GPL-2**. The bundle is TinyTeX's TeX Live tree; its
  helper scripts are stripped out.
- **TeX Live** is a collection of separately licensed free software. Each package keeps its
  own licence; the bundle ships TeX Live's `LICENSE.TL` and `LICENSE.CTAN` and a
  `tinytex-manifest.txt` naming every installed package with its revision and licence.
  The main ones:
  - **pdfTeX** (the pdflatex program) and **fontname**, GPL-2; **kpathsea** (file lookup
    library), LGPL-2.1.
  - **LaTeX** kernel and most macro packages (amsmath, amscls, geometry, graphics,
    hyperref, listings, microtype, mylatexformat, tools, xcolor, etoolbox, the Oberdiek
    utilities and others), **LaTeX Project Public License 1.3c** or earlier 1.x; **enumitem** and
    **hyph-utf8**, MIT; **graphics-cfg** and **tex-ini-files**, public domain.
  - Fonts: **Computer Modern** (cm, Knuth's licence), **AMS fonts** (SIL Open Font
    License 1.1), **EC fonts** (free, see the package), **CM-Super** Type 1 fonts (GPL, which
    permits embedding the fonts in documents such as the resumes the app makes).
  - **mptopdf** (ConTeXt), GPL.
- Source code for every program in the bundle is TeX Live 2026's, published at
  https://tug.org/texlive/ (and https://ctan.org/tex-archive/systems/texlive/Source); the
  exact package revisions are listed in `tinytex-manifest.txt` inside the install.
