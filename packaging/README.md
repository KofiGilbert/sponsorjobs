# Packaging SponsorJobs as an installed app

Turns the repo into `SponsorJobsSetup.exe`: a normal Windows install with a Start-menu entry, a
desktop icon, and no terminal window.

## Build it

```
pip install pyinstaller
python packaging/bundle_sponsor_db.py      # vet + stage the visa-data snapshot (55MB)
pyinstaller packaging/tailor.spec          # -> dist/SponsorJobs/SponsorJobs.exe
python packaging/install_tinytex.py dist/SponsorJobs/tinytex   # the bundled LaTeX
"%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" packaging\tailor.iss
                                           # -> dist/installer/SponsorJobsSetup.exe
```

Roughly: app folder 254MB, installer 81MB, build about a minute.

## Build it on macOS

Build on the Mac architecture you are targeting. PyInstaller only produces binaries for the
machine it runs on, so an Apple Silicon Mac makes an `arm64` build and an Intel Mac an `x64`
one. The dmg target leaves the architecture to the machine (or to `--arm64` / `--x64`, as
`release.yml` passes); never build one architecture's dmg around the other's engine.

```
pip install pyinstaller
python packaging/bundle_sponsor_db.py
pyinstaller packaging/tailor.spec --noconfirm        # -> dist/SponsorJobs/SponsorJobs
python packaging/install_tinytex.py dist/SponsorJobs/tinytex   # the bundled LaTeX
cd shell-electron
npm install
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:mac -- \
    -c.electronDist=node_modules/electron/dist        # -> release/SponsorJobs-<version>-arm64.dmg
```

`electronDist` reuses the Electron that `npm install` already downloaded instead of
fetching a second 100MB copy.

The build is **not signed or notarized**. macOS will refuse to open it on first launch. The
person opens **System Settings > Privacy & Security** and clicks **Open Anyway**, once.
Signing needs an Apple Developer account ($99 a year); add it before a wide launch.

The LaTeX ships inside the app (next section), so nothing else needs installing on macOS
either.

## The decisions, and why

**The resume templates are untouched.** We render with the same pdflatex, at the same
settings, so an installed resume is the resume the dev run makes. Tectonic (a 20MB self-
contained LaTeX) was measured as a way to shrink the download, and it would have forced
`microtype` font expansion off. That was rejected: the download size is not worth any
change to the output.

**LaTeX ships inside the installer (decided 2026-11-06).** Until then LaTeX was a
prerequisite: the person installed MacTeX or MiKTeX (a ~600MB toolchain with its own
installer) before the app could make a single PDF, and `tailor.iss` warned when it was
missing. Now both installers carry a pinned **TinyTeX** in `resources/engine/tinytex`.

Why TinyTeX: it is not another engine, it is a minimal, relocatable TeX Live. Its pdflatex
is TeX Live's pdflatex (pdfTeX 1.40.29, TeX Live 2026, the same as a MacTeX or Homebrew
install), so the templates, `microtype` expansion included, run unchanged. We add only the
packages the templates load (`texlive-packages.txt`, measured from the files pdflatex
actually opens) and strip docs, sources, tlmgr and the other engines.

- `install_tinytex.py <dir>` downloads the pinned release (`TINYTEX_VERSION`, SHA-256
  checked), installs the package list with tlmgr, strips it, and writes
  `tinytex-manifest.txt` (release, checksum, every package with revision and licence).
  tlmgr runs with `--verify-repo=all` and a GnuPG home holding only TeX Live's key
  (`texlive-signing-key.asc`, fingerprint `C78B 82D8 C795 12F7 9CC0 D7C8 0D5E 5D91 06BA B6BC`).
  A run counts only when tlmgr reports the package list it used as verified and every package
  is installed afterwards; each package is checked against that list's checksum. Without
  GnuPG the script stops; on macOS install it with `brew install gnupg`, and the Windows
  runner uses the one that comes with Git. The key's signing subkey expires on 2027-07-13:
  after TeX Live extends it, replace the file with https://tug.org/texlive/files/texlive.asc.
- The release's Python packages come from `requirements-release.lock` (exact versions and
  SHA-256 hashes, wheels only, compiled from `pyproject.toml` and `release-tools.in`). After
  changing a dependency, re-run the `uv pip compile` command at the top of the lock and commit
  it; `tests/test_release_supply_chain.py` fails until the lock covers every dependency.
- `release.yml` runs it on the macOS arm64, macOS x64 (Intel), Windows x64 and Linux x64
  jobs (cached), copies it to
  `dist/SponsorJobs/tinytex` after PyInstaller, and compiles every template with it before
  building the installer.
- `tailoring/compiler.py` looks for the bundle FIRST in an installed app, beside the engine
  executable (`.../SponsorJobs.app/Contents/Resources/engine/tinytex/bin/universal-darwin/`
  on macOS, `<install dir>\resources\engine\tinytex\bin\windows\` on Windows,
  `/opt/SponsorJobs/resources/engine/tinytex/bin/x86_64-linux/` from the .deb on Linux), then
  falls back to a system TeX as before. No PATH involved. `PDFLATEX` still overrides both.
- `latex_check.py --pdflatex <bundle> --reference <system pdflatex>` builds all 16 templates
  with both and compares page count, text, a pixel diff and the PDF streams. Against
  Homebrew's TeX Live 2026 on 2026-11-06: identical on all 16 (0 differing pixels, same
  text, same page content and font subsets). The one difference is invisible: TinyTeX's
  newer LaTeX kernel (2026-06-01 vs 2025-11-01) adds a copy-and-paste Unicode mapping for
  one unused math glyph. `tests/test_bundled_latex.py` runs the comparison when a local
  TinyTeX exists. `.github/workflows/latex-bundle.yml` compiles every template with the
  bundle on macOS and Windows for every change to packaging or the templates.
- Size: about 120MB on disk, about 80MB more in each download (the Type 1 fonts, mostly
  cm-super, are most of it and barely compress).
- To move to a newer TinyTeX: change `TINYTEX_VERSION` and the four `PINS`, rebuild, and
  re-run the comparison. The bundle is read-only at run time: nothing writes into it, which
  matters on macOS where it sits inside the signed app.

**Template previews ship pre-rendered (2026-12-18).** After the LaTeX is in place,
`release.yml` runs the frozen engine with `--prerender-previews`: it compiles every template's
John Doe preview and writes the PDF and its 440px picture (about 4MB for 16) into the bundle's
`dist-data/template-previews`, then `--prerender-previews --check` confirms each template finds
its file. The file names carry the same key as the app's cache (the template's .tex, its
manifest sections and the page builder), so the installed app copies them into the person's
cache on first view instead of compiling, and a template changed after the build is simply
compiled as before. Without this a new account's Resumes page showed blank template cards for
about 11 seconds. To try it in a dev checkout: `python packaging/launcher.py --prerender-previews`.

**One folder, not one file.** A `--onefile` exe unpacks ~60MB to a temp dir on every
launch: a visible pause each time, and the toolchain lands somewhere different on each run.
The installer hides the folder anyway.

**`console=False`.** No black terminal behind the window. That is the whole difference
between "I run a Python command" and "I installed an app". It also means a crash would
vanish silently, so `launcher.py` shows a message box instead.

**Per-user install (`PrivilegesRequired=lowest`).** No admin prompt. A UAC dialog on first
run is where a nervous first-time user quits.

**The person's data is NOT in the install folder.** Profile, CVs and API key live in
`%LOCALAPPDATA%\SponsorJobs` (see `launcher.py`). Under Program Files that folder would not be
writable, and uninstalling or updating would delete everything they own. The uninstaller
deliberately leaves it alone.

**No UPX.** UPX-packed executables are a classic antivirus false positive, and an AV
warning on a CV app that holds your API key is not a trade worth making.

## The visa data ships inside the installer

A fresh install used to have ZERO sponsor data: H-1B arrived only via the Update button and
PERM/E-Verify only by manual file import, so a buyer's first LinkedIn session showed "No
sponsor record" on every job. The founder's dev machine had 582,145 employers; the packaged
app's own data dir had 0.

`bundle_sponsor_db.py` builds a vetted snapshot (public U.S. government data, public
domain, redistributable) from the committed seed `seed/sponsors_seed.csv.gz` plus the
E-Verify bundle in `config/`, so it works on a fresh checkout with no `data/` directory. A
local `data/sponsors.db` is used instead only when it holds MORE H-1B employers than the seed
(the first version copied the dev DB blindly, and that DB had zero H-1B rows, so the installer
shipped without the headline badge). The spec bundles it, and first run copies it into the
person's data dir. How the H-1B data is kept fresh now that USCIS publishes no yearly file:
`docs/h1b-data.md`. An EMPTY existing database is replaced (the packaged app had already created one);
a populated one is never touched, so the person's own newer imports always win. The Update
button stays for freshness.

At scale this also moves the download load onto OUR installer instead of a million fresh
installs each pulling files from a government website.

## The job list is not bundled

The installer ships no job list. A fresh install downloads the live feed (`JOBS_FEED_URL`) on first
open and shows a "connecting" state meanwhile; only when the feed is absent, or has failed for 30
minutes with nothing cached, does it run a small, polite first-open crawl. Details: `docs/feed.md`,
"What a fresh install sees".

## The browser extension

The installer ships `extension/` beside the app, and the Start-menu group has a shortcut to
the folder. On LinkedIn and Indeed, which forbid bots (§7), the extension is the ONLY way
we help, so an app installed without it is silent on the two sites people actually search.

**Chrome cannot be made to install an unpacked extension from an installer.** That is
Chrome's own security rule, not a gap here. So today the person clicks "Load unpacked"
once, and the app tells them how: `/api/extension/status` reports whether the extension has
called us, and the Jobs page shows the three steps and the exact folder path until it has.
The app never asks "did you install it?", because that is a question the software should
answer itself.

**The real fix is a Chrome Web Store listing at launch.** $5 one-time, a review of a few
days, then one-click install and auto-updates. It must be FREE: Google shut down Chrome Web
Store payments on 1 Feb 2021, so paid extensions no longer exist. Every competitor's
extension is free for the same reason (Teal, Huntr, Simplify, Careerflow, FrogHire), and
the paywall lives in the app. FrogHire has ~40,000 users on a free listing: the store is
distribution, not a checkout.

## Not done yet

- **Code signing.** Unsigned, SmartScreen will warn on first run. Needs a real certificate.
- **Notarisation.** macOS (Apple Silicon and Intel) ships ad-hoc signed, not notarised.
- **Linux.** `release.yml` builds an AppImage and a .deb on Ubuntu 22.04 (glibc 2.35 or newer).
  Neither is signed. The AppImage needs FUSE 2 (`libfuse2`) to start, and on Ubuntu 24.04 or
  newer AppArmor blocks the Chromium sandbox an AppImage relies on, so the .deb (whose install
  script sets up the sandbox and an AppArmor profile) is the one to recommend on Ubuntu/Debian.
- **Updates.** No updater. Today a new version means running the new installer.
