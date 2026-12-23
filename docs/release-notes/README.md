# Release notes

One file per tag, named exactly like the tag (for example `v0.2.0.md`). The release workflow
attaches it to the GitHub release; without a file, the release gets one plain line pointing at
the download page. Write it for the people who install the app: what they can do now that
they could not before, in a few lines. No pull-request titles.

## Before you tag a release

- Maud's how-to check must pass: `python3 scripts/maud_eval.py` (about 50 questions on the real
  help model, about $0.10 to $1 a run; it reads the Anthropic key from `config/credentials.env`, or
  pass `--cred-file`). It exits non-zero on any wrong answer; fix the prompt, the app map
  (`python3 scripts/build_app_map.py`) or a help article, then run it again. It is not in CI, which
  has no model key.
- When `orb/help_prompt.md`, `orb/kb/` or the app map changed, deploy the broker too: it answers the
  app's help questions with its own copy of the prompt (`worker/src/site_kb.generated.ts`).
