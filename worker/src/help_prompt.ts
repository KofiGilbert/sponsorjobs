// Maud's help answers' system prompt, held on the server (security batch 2, 2026-12-22): the app's
// help prompt (orb/help_prompt.md with every article in orb/kb/, as orb/help.py builds it), so the
// free help route answers from the help articles whatever system prompt a client sends.
//
// The website prompt (src/site_kb.generated.ts, built by scripts/build_site_kb.py) is exactly this
// prompt followed by its WEBSITE section, so it is cut there instead of keeping a second 65k copy.
// tests/test_site_kb_generated.py checks that the cut gives the app's prompt byte for byte.

import { SITE_SYSTEM_PROMPT } from "./site_kb.generated";

export const WEBSITE_MARK = "\n\nWEBSITE (this section comes last";
const at = SITE_SYSTEM_PROMPT.indexOf(WEBSITE_MARK);

/** The app's help prompt. Were the marker ever missing, the whole website prompt (still the help
 * articles, with rules that decline anything else) rather than nothing. */
export const HELP_SYSTEM_PROMPT: string = at > 0 ? SITE_SYSTEM_PROMPT.slice(0, at) : SITE_SYSTEM_PROMPT;
