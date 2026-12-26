// The apply agent's PAGE VIEW and in-page ACTIONS (docs/apply-agent.md, sections 3 and 6).
// Injected into the desktop shell's browser pane next to autofill_core.js, and into every
// cross-origin frame through shell-electron/frames.js. The model never sees the page itself:
// it reads the text this file builds, one numbered line per interactive element, and sends
// back "click 7" / "type 3 {{email}}" / "select 9 Yes". The numbers resolve to elements kept
// IN THE PAGE (window.__tailorAgentRefs), so nothing but text ever leaves the pane.
//
// Two hard lines, independent of whatever the model says:
//   1. No personal VALUE is ever in the view: a filled text box reads value="(filled)", a
//      password never shows its contents, a typed text is never echoed in a note.
//   2. act() never clicks Submit. The shell owns Submit (section 6); the in-page guard here
//      refuses the click outright and reports "submit-guard".
// Self-contained on purpose (a frame's isolated world may not have the engine yet); when
// window.TailorAutofill is present its label, value-setting and widget logic are reused so
// the view and the fill agree on what a field is called.
(function () {
  "use strict";
  // one agent per page and world: only its own object counts (an element named TailorAgent shows
  // through as window.TailorAgent but is never an own property of window)
  { const own = Object.getOwnPropertyDescriptor(window, "TailorAgent"); if (own && own.value) return; }

  const T = () => window.TailorAutofill || null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  const cleanText = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const tagOf = (el) => String((el && el.tagName) || "").toUpperCase();
  const attrOf = (el, name) => (el && el.getAttribute ? el.getAttribute(name) : null);

  const MAX_CHARS = 12000;            // the whole view, so a long Workday page does not swamp the prompt
  const MAX_BLOCK_WORDS = 60;         // one block of ordinary page text
  const MAX_LABEL = 80;
  const INDEX_BASE = 1;
  // The shell owns Submit (section 6). Match the element's own text only, never a label near it,
  // so "Submit" on a nested span inside a Next button does not trip the guard by accident.
  const SUBMIT_RE = /^(submit( application)?|send( application)?|review and submit|complete application)$/i;
  // The click guard reads further than SUBMIT_RE: submit, finish or send anywhere in the control's
  // own words (a request for a code or a link aside), and a form's own submit control unless its
  // words are a step through the form (finalSubmit).
  const SUBMIT_WORDS_RE = /\b(submit|finish|send)\b|\bcomplete (my |your |the )?application\b/i;
  const CODE_REQUEST_RE = /\b(code|link|passcode|otp|pin|verification)\b/i;
  const FORM_STEP_RE = /^(next|continue|save (and|&) (continue|next)|proceed|back|previous|go back|search)\b/i;
  const CAPTCHA_RE = /recaptcha|hcaptcha|\bcaptcha\b|turnstile|arkoselabs|funcaptcha|challenges\.cloudflare/i;
  const CLICK_ROLES = /^(button|link|option|menuitem|menuitemradio|menuitemcheckbox|tab|switch)$/;
  const APPLY_CONTROL_RE = /^(apply( now| manually| online| for this (job|position|role))?|i'?m interested|start (your |my )?application|easy apply|apply with e-?mail)$/i;
  // The same custom-dropdown shapes the engine drives (its COMBO_SEL), so "select" lands on
  // Workday's listbox buttons and prompt boxes too, not only on role=combobox.
  const COMBO_SEL = "[role='combobox'], button[aria-haspopup='listbox'], [data-uxi-widget-type='selectinput']";
  const OPTION_SEL = "[role='option'], [id*='-option-'], [data-automation-id='promptOption'], [data-automation-id='promptLeafNode']";
  // A dropdown's prompt entry ("Select...", "-- Choose one --", "Please select"), never a choice.
  // Only a pure prompt: "Choose not to disclose" (a decline) and "Search engine" are real choices.
  // The same rule as autoapply/asks.py, autofill_core.js and the shell's orderOptions.
  const DECLINE_RE = /decline|prefer not|do not wish|don['’]?t wish|not wish to|(?:do not|don['’]?t) want to (?:answer|disclose|say|self[- ]?identify|provide)|choose not|rather not|not to (?:say|answer|disclose)|not declared/i;
  const PROMPT_RE = /^[\s\-_*.\u2013\u2014]*(?:(?:please )?(?:select|choose)\b|please (?:enter|type|pick)\b|make a selection\b)|^-{2,}|^(?:none selected|no selection|nothing selected)\W*$|^(?:search|start typing|type to search)(?:\W*$|\s*(?:\.{3}|\u2026)|\s+(?:for|by|here)\b)/i;
  const isPlaceholder = (t) => { const s = norm(t); return !!s && PROMPT_RE.test(s) && !DECLINE_RE.test(s); };
  // A voluntary self-identification question (the planner's _EEO; autoapply/brain.py _SELF_ID).
  // (2026-11-26, owner decision) Its chosen option shows like any other choice: the agent reads the
  // person's saved self-identification answers to answer these questions on any wording.
  const SELF_ID_RE = /gender|\bsex\b|\brac(e|ial)\b|ethnic|hispanic|latin[oax]|veteran|disab|sexual orientation|transgender|lgbt|queer|pronoun|self[- ]?identif|first[- ]generation (professional|college|student)/i;
  const TEXT_TYPES = new Set(["text", "email", "tel", "url", "search", "password", "number", "date", "datetime-local",
                              "month", "week", "time", "color", "range", ""]);
  const BUTTON_TYPES = new Set(["submit", "button", "reset", "image"]);
  const NO_TEXT_TAGS = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|SELECT|OPTION|TEXTAREA|LABEL|HEAD|TITLE|META|LINK)$/;

  // ------------------------------------------------------------------ deep DOM
  // The walk below crosses open shadow roots and same-origin frames in DOCUMENT ORDER, which
  // is what a reader expects of the numbering. A cross-origin frame cannot be entered from here;
  // the shell injects this same file there and offsets its indices (opts.indexBase).
  function viewOf(el) {
    try { return (el && el.ownerDocument && el.ownerDocument.defaultView) || window; } catch (e) { return window; }
  }
  function styleOf(el) {
    try { return viewOf(el).getComputedStyle(el); } catch (e) { return null; }
  }
  function rootOf(el) {
    try { const r = el && el.getRootNode && el.getRootNode(); if (r && r.querySelector) return r; } catch (e) { /* old DOM */ }
    return document;
  }
  function byId(el, id) {
    if (!id) return null;
    const r = rootOf(el);
    try { if (r.getElementById) { const n = r.getElementById(id); if (n) return n; } } catch (e) { /* fragment */ }
    try { return document.getElementById(id); } catch (e) { return null; }
  }
  function frameDoc(f) {
    let d = null;
    try { d = f.contentDocument; } catch (e) { d = null; }      // cross-origin: null or throws
    return d && d.documentElement ? d : null;
  }
  function captchaFrame(f) {
    return CAPTCHA_RE.test(String(attrOf(f, "src") || "") + " " + String(attrOf(f, "title") || ""));
  }
  // An ancestor test that crosses shadow boundaries (host -> shadow root -> child).
  // (2026-12-24, Mirantis on SmartRecruiters: Next is a button inside <spl-button>'s shadow root and
  // its words a light-DOM <span> slotted into it; the span the press hits is drawn INSIDE the button,
  // never over it, and "covered by span" held the run on Next to the cost cap) the flat tree: a slotted
  // node belongs to the slot it is drawn in
  function slottedInside(outer, inner) {
    for (let n = inner, i = 0; n && i < 40; i++) {
      if (n === outer) return true;
      n = n.assignedSlot || n.parentNode || null;
      if (n && n.nodeType === 11 && n.host) n = n.host;
    }
    return false;
  }
  function composedContains(outer, inner) {
    for (let n = inner; n; ) {
      if (n === outer) return true;
      n = n.parentNode || (n.host ? n.host : null);
      if (n && n.nodeType === 11 && n.host) n = n.host;         // a shadow root: continue at its host
    }
    return false;
  }

  // ------------------------------------------------------------------ visibility
  // "Hidden" for the view is what a person cannot see: display none, visibility hidden,
  // aria-hidden, the hidden attribute, an empty box, or parked off the left of the page. A
  // file input is the one exception, checked by the caller: upload buttons are built from a
  // file input at opacity 0 (or width 0) under a styled label, and the upload lands on the
  // input through CDP, so it stays listed however it is drawn.
  function selfHidden(el) {
    if (el.hidden || attrOf(el, "aria-hidden") === "true") return true;
    const cs = styleOf(el);
    if (cs && (cs.display === "none" || cs.visibility === "hidden")) return true;
    return false;
  }
  // A checkbox or radio is often the same trick: the real input sits at opacity 0 inside a
  // styled box the person sees (Workday's "I consent" box, 2026-10-28). It keeps its own
  // size, so it stays listed when it has a box, opacity or not; the click lands on the input.
  function boxShown(el, ignoreOpacity) {
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (!r || (!r.width && !r.height)) return false;
    const v = viewOf(el);
    if (r.right + Number(v.scrollX || 0) <= 0) return false;    // parked at left:-9999px
    const cs = styleOf(el);
    if (!ignoreOpacity && cs && cs.opacity === "0") return false;
    return true;
  }
  function inlineDisplay(el) {
    const cs = styleOf(el);
    const d = cs ? cs.display : "inline";
    return d === "inline" || d === "inline-block" || d === "inline-flex" || d === "inline-grid" || d === "contents";
  }

  // ------------------------------------------------------------------ what an element is
  function isFileInput(el) { return tagOf(el) === "INPUT" && String(el.type || "").toLowerCase() === "file"; }
  function isToggleInput(el) { return tagOf(el) === "INPUT" && /^(checkbox|radio)$/.test(String(el.type || "").toLowerCase()); }
  function isContentEditable(el) {
    const ce = attrOf(el, "contenteditable");
    return ce !== null && ce !== "false" && tagOf(el) !== "INPUT" && tagOf(el) !== "TEXTAREA";
  }
  function inCombobox(el) {
    for (let n = el.parentElement, i = 0; n && i < 3; n = n.parentElement, i++) {
      if (attrOf(n, "role") === "combobox") return true;
    }
    return false;
  }
  // The kind the view prints for an element, or null when it is not interactive. The role of
  // an ARIA widget wins over its tag (a div role=checkbox is a checkbox), except for a
  // role=combobox WRAPPER around a real input (ARIA 1.1), which the walk descends into instead.
  function customApply(el) {
    if (tagOf(el) !== "DIV") return false;
    const action = attrOf(el, "jsaction") || "";
    if (!/(?:^|;)\s*click\s*:/i.test(action) || !APPLY_CONTROL_RE.test(textOf(el))) return false;
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (/(?:^|;)\s*click\s*:/i.test(attrOf(p, "jsaction") || "") && APPLY_CONTROL_RE.test(textOf(p))) return false;
    }
    return true;
  }
  function kindOf(el) {
    const tag = tagOf(el);
    const role = norm(attrOf(el, "role"));
    if (tag === "INPUT") {
      const t = String(el.type || "text").toLowerCase();
      if (t === "hidden") return null;
      if (t === "file") return "file";
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (BUTTON_TYPES.has(t)) return "button";
      if (role === "combobox" || el.hasAttribute("aria-autocomplete") || inCombobox(el)
          || attrOf(el, "data-uxi-widget-type") === "selectinput") return "combobox";
      if (TEXT_TYPES.has(t)) return "input";
      return "input";
    }
    if (tag === "TEXTAREA") return "textarea";
    if (tag === "SELECT") return "select";
    if (tag === "BUTTON") return (attrOf(el, "aria-haspopup") === "listbox") ? "combobox" : "button";
    if (role === "combobox") {
      // A wrapper holding the real text input: list the input, not the box around it.
      const inner = Array.from(el.querySelectorAll("input")).some((i) => String(i.type || "text") !== "hidden");
      return inner ? null : "combobox";
    }
    if (role === "listbox" && attrOf(el, "tabindex") !== null && !el.querySelector(OPTION_SEL)) return "combobox";
    if (role === "checkbox" || role === "switch") return "checkbox";
    if (role === "radio") return "radio";
    if (role === "textbox" || isContentEditable(el)) return "textarea";
    if (role === "button") return "button";
    if (role === "link") return "a";
    if (CLICK_ROLES.test(role)) return role;
    if (tag === "A") return (el.hasAttribute("href") || role) ? "a" : null;
    if (tag === "SUMMARY") return "button";
    if (customApply(el)) return "button";
    return null;
  }

  // ------------------------------------------------------------------ labels
  // The engine's rawLabel when it is here (label[for], aria-labelledby, wrapping label, the
  // fieldset legend, the nearest label-ish text), else a compact copy of the same order.
  function labelledByText(el) {
    const al = attrOf(el, "aria-labelledby");
    if (!al) return "";
    return cleanText(al.split(/\s+/).map((id) => { const n = byId(el, id); return n ? n.textContent : ""; }).join(" "));
  }
  function labelFor(el) {
    if (!el || !el.id) return null;
    try { return rootOf(el).querySelector(`label[for="${CSS.escape(el.id)}"]`) || null; } catch (e) { return null; }
  }
  // The question as the page words it, without the control's own furniture: a prompt or mark
  // that stands alone ("(Required)", "(Select one)"), or ends or starts the text (Workday's
  // "Gender Select One Required", "Required: Gender"). Words inside the question stay: Greenhouse's
  // "How would you describe your gender identity (please select one)?" lost "select one" and read
  // "(please )?" (Gusto, 2026-11-16), and "Is a visa required to work here?" lost "required".
  function cleanLabel(t) {
    let s = String(t || "").replace(/\s+/g, " ").trim();
    s = s.replace(/\(\s*(?:select one|required)\s*\)/ig, " ");
    for (let i = 0; i < 4; i++) {
      const n = s.replace(/(?:^|\s+|(?<=[*✱]))(?:select one|required)[\s*✱.:]*$/i, "");
      if (n === s) break;
      s = n;
    }
    s = s.replace(/^(?:required)\b[\s:*✱-]*/i, "");
    return s.replace(/[*✱]+/g, "").replace(/\s+/g, " ").trim();
  }
  function ownLabel(el) {
    let out = "";
    const l = labelFor(el);
    if (l) out = cleanText(l.textContent);
    if (!out) out = labelledByText(el);
    if (!out) { const p = el.closest && el.closest("label"); if (p) out = cleanText(p.textContent); }
    return out;
  }
  function legendOf(el) {
    const fs = el.closest && el.closest("fieldset");
    const lg = fs && fs.querySelector("legend");
    return lg ? cleanText(lg.textContent) : "";
  }
  function fallbackLabel(el) {
    let out = ownLabel(el);
    if (!out) out = legendOf(el);
    if (!out) {
      const grp = el.closest && el.closest("div,li,section,fieldset");
      const l = grp && grp.querySelector("label, legend, .label, [class*='question']");
      if (l && !l.contains(el)) out = cleanText(l.textContent);
    }
    if (!out) out = cleanText(attrOf(el, "aria-label") || attrOf(el, "placeholder") || attrOf(el, "title") || "");
    return out;
  }
  function labelOf(el) {
    let t = "";
    const E = T();
    if (E && typeof E.rawLabel === "function") { try { t = E.rawLabel(el); } catch (e) { t = ""; } }
    if (!t) t = fallbackLabel(el);
    return cleanLabel(t).slice(0, MAX_LABEL);
  }
  // A radio or checkbox: its GROUP question (legend, radiogroup label) and its OWN option text.
  // The question is rarely a legend on real boards (Lever: a div.application-label above a list
  // of wrapped options), so after the legend and the group's ARIA name this climbs the box the
  // way the engine's groupQuestionText does: up to six ancestors, stopping at one that holds a
  // different control, taking the first label-ish text that is not an option's own label.
  const QUESTION_LABEL = "legend, label:not([for]), .label, .q, [class*='question'], [class*='label'], [class*='title'], [class*='prompt']";
  function groupLabel(el) {
    let t = legendOf(el);
    const g = el.closest && el.closest("[role='radiogroup'], [role='group']");
    if (!t && g) t = labelledByText(g) || cleanText(attrOf(g, "aria-label") || "");
    if (!t) {
      const type = tagOf(el) === "INPUT" ? String(el.type || "").toLowerCase() : "";
      const name = type && el.name ? el.name : null;
      let node = el.parentElement;
      for (let depth = 0; node && depth < 6 && !t; depth++, node = node.parentElement) {
        const tag = tagOf(node);
        if (tag === "FORM" || tag === "BODY" || tag === "HTML") break;
        const others = Array.from(node.querySelectorAll("input, select, textarea, [role='combobox'], [role='radiogroup'], [role='checkbox']"))
          .filter((o) => o !== el && !el.contains(o) && !o.contains(el) && String(o.type || "").toLowerCase() !== "hidden"
                      && !(name && String(o.type || "").toLowerCase() === type && o.name === name)
                      && !(g && g.contains(o)));
        if (others.length) break;                       // past this question's box
        for (const lab of Array.from(node.querySelectorAll(QUESTION_LABEL))) {
          if (lab.contains(el) || el.contains(lab) || lab.querySelector("input, select, textarea, [role='radio'], [role='checkbox']")) continue;
          const txt = cleanText(lab.textContent);
          if (txt) { t = txt; break; }
        }
        if (!t) { const aria = attrOf(node, "aria-label"); if (aria) t = cleanText(aria); }
      }
    }
    return cleanLabel(t).slice(0, MAX_LABEL);
  }
  function optionLabel(el) {
    if (tagOf(el) === "INPUT") {
      const t = ownLabel(el) || cleanText(attrOf(el, "aria-label") || "") || cleanText(el.value);
      return cleanLabel(t).slice(0, MAX_LABEL);
    }
    return cleanLabel(cleanText(el.textContent) || labelledByText(el) || attrOf(el, "aria-label") || "").slice(0, MAX_LABEL);
  }
  // The visible text of a button or link: its own text, else its aria-label / title / image alt.
  // (2026-12-24, Mirantis on SmartRecruiters: Submit is a <button> in <spl-button>'s shadow root whose
  // words are a light-DOM span slotted into it; the view showed "[6]<button></button>", so the ready
  // gate saw no Submit, the run looped on empty steps and its ladder reloaded the filled form) the
  // words drawn in a control's slots are its words
  function slotText(el) {
    try {
      const slots = el && el.querySelectorAll ? Array.from(el.querySelectorAll("slot")) : [];
      if (el && tagOf(el) === "SLOT") slots.unshift(el);
      return cleanText(slots.map((sl) => (sl.assignedNodes ? sl.assignedNodes({ flatten: true }) : [])
        .map((n) => (n.nodeType === 1 ? (n.innerText != null ? n.innerText : n.textContent) : n.textContent) || "").join(" ")).join(" "));
    } catch (e) { return ""; }
  }
  function textOf(el) {
    let t = "";
    if (tagOf(el) === "INPUT") t = cleanText(el.value || attrOf(el, "aria-label") || attrOf(el, "alt") || "");
    else t = cleanText(el.innerText != null ? el.innerText : el.textContent);
    if (!t) t = slotText(el);
    if (!t) t = cleanText(attrOf(el, "aria-label") || attrOf(el, "title") || labelledByText(el));
    if (!t) { const img = el.querySelector && el.querySelector("img[alt], svg[aria-label]"); if (img) t = cleanText(attrOf(img, "alt") || attrOf(img, "aria-label")); }
    return t.slice(0, MAX_LABEL);
  }
  const q = (s) => '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';

  // ------------------------------------------------------------------ values
  // Text-like controls print "" or "(filled)" and nothing else. A chosen option's label is
  // fine (it is the site's word, not the person's). A combobox INPUT whose "value" is just what
  // was typed into it (an address typeahead) is treated as text: "(filled)".
  function selectValue(el) {
    const o = el.options && el.options[el.selectedIndex];
    if (!o) return "";
    if (!o.value && (el.selectedIndex === 0 || isPlaceholder(o.textContent))) return "";
    return cleanText(o.textContent).slice(0, MAX_LABEL);
  }
  function comboValue(el) {
    const E = T();
    let v = "";
    if (E && typeof E.comboValue === "function") { try { v = E.comboValue(el) || ""; } catch (e) { v = ""; } }
    // the choice in the site's own words when the engine can say it ("No", not "no")
    if (v && E && typeof E.fieldValue === "function") {
      try { const fv = E.fieldValue(el); if (fv && fv.value && norm(fv.value) === v) v = fv.value; } catch (e) { /* keep v */ }
    }
    else if (tagOf(el) === "INPUT") v = norm(el.value);
    else {
      const t = norm(el.textContent || attrOf(el, "aria-label"));
      v = isPlaceholder(t) ? "" : t;
    }
    if (!v) return "";
    if (tagOf(el) === "INPUT" && norm(el.value) === v) return "(filled)";
    return cleanText(v).slice(0, MAX_LABEL);
  }
  function isSiteSearch(el) {
    const E = T();
    if (E && typeof E.siteSearch === "function") { try { return !!E.siteSearch(el); } catch (e) { /* fall through */ } }
    if (!el.closest) return false;
    if (el.closest("[role='search'], search, header, nav")) return true;
    const form = el.form || el.closest("form");
    if (form && /search/i.test([form.getAttribute("action"), form.getAttribute("role"), form.id, String(form.className || "")].filter(Boolean).join(" "))) return true;
    return /search (for )?jobs|job search|keyword|search by (title|keyword)/i.test(
      [el.name, el.id, attrOf(el, "placeholder"), attrOf(el, "aria-label")].filter(Boolean).join(" "));
  }
  // A radio or checkbox group often carries "required" on its container (a fieldset or role=
  // radiogroup / group with aria-required), not on each box.
  function groupOf(el) {
    return (el && el.closest) ? el.closest("fieldset, [role='radiogroup'], [role='group']") : null;
  }
  function isRequired(el) {
    if (el.required || attrOf(el, "aria-required") === "true") return true;
    const toggle = isToggleInput(el) || /^(radio|checkbox)$/.test(norm(attrOf(el, "role")));
    const g = toggle ? groupOf(el) : null;
    if (g && (attrOf(g, "aria-required") === "true" || g.hasAttribute("required"))) return true;
    // Marked only in the question's own words: Lever ends a custom question with "✱", Workday
    // a label with "*" (2026-11-16, CrossCountry: two required dropdowns read as optional).
    if (toggle) return false;
    let raw = "";
    const E = T();
    if (E && typeof E.rawLabel === "function") { try { raw = E.rawLabel(el) || ""; } catch (e) { raw = ""; } }
    return /[*\u2731]\s*$/.test(String(raw));
  }
  function isDisabled(el) {
    return !!(el.disabled || attrOf(el, "aria-disabled") === "true");
  }

  // Is any radio of this radio's group chosen? (the group by its name, else its radiogroup)
  function groupAnswered(el) {
    try {
      if (tagOf(el) === "INPUT" && el.name) {
        const scope = el.form || rootOf(el);
        return Array.from(scope.querySelectorAll("input[type=radio]")).some((o) => o.name === el.name && o.checked);
      }
      const g = el.closest && el.closest("[role='radiogroup']");
      if (g) return !!g.querySelector("[role='radio'][aria-checked='true'], input[type=radio]:checked");
    } catch (e) { /* fall through to the box itself */ }
    return tagOf(el) === "INPUT" ? !!el.checked : attrOf(el, "aria-checked") === "true";
  }
  // Is any box of this checkbox's group ticked? null when the box has no group of two or more
  // (then "answered" would say which choice it holds).
  function boxGroupAnswered(el) {
    try {
      const isOn = (o) => (tagOf(o) === "INPUT" ? !!o.checked : attrOf(o, "aria-checked") === "true");
      let boxes = [];
      if (tagOf(el) === "INPUT" && el.name) {
        const scope = el.form || rootOf(el);
        boxes = Array.from(scope.querySelectorAll("input[type=checkbox]")).filter((o) => o.name === el.name);
      }
      if (boxes.length < 2) {
        const g = el.closest && el.closest("fieldset, [role='group']");
        if (g) boxes = Array.from(g.querySelectorAll("input[type=checkbox], [role='checkbox']"));
      }
      return boxes.length >= 2 ? boxes.some(isOn) : null;
    } catch (e) { return null; }
  }

  // (2026-12-24, PayPal on Eightfold: the stop line named each race box, "Asian; Black or African
  // American; ...", as a question of its own) the question a choice's GROUP asks, the way the
  // page's check names it: its legend or labelling element, the group's ARIA name, else the
  // question above the choices. "" for a lone checkbox (its own words are its question).
  function choiceGroupQuestion(el, kind) {
    if (kind === "checkbox" && !boxChoiceGroup(el)) return "";
    const g = groupOf(el);
    const lg = g && (g.querySelector("legend") || (attrOf(g, "aria-labelledby") ? byId(g, attrOf(g, "aria-labelledby")) : null));
    // its words, a line break read as a space ("Race/Ethnicity:<br>Please select...")
    let words = "";
    if (lg) { try { const c = lg.cloneNode(true); for (const br of c.querySelectorAll("br")) br.replaceWith(" "); words = c.textContent; } catch (e) { words = lg.textContent; } }
    return cleanLabel(words || (g && attrOf(g, "aria-label")) || groupLabel(el) || "");
  }
  // (2026-12-24, PayPal on Eightfold: the job-board choices under "How did you hear about us?" were
  // named "Application questions", the heading of the whole section) a choice group whose name is
  // only the legend of a section holding other questions follows the question above it: named by
  // that one. "" when the name is the group's own.
  function sectionFollowUp(el, name) {
    try {
      const fs = el.closest && el.closest("fieldset");
      const lg = fs && fs.querySelector("legend");
      if (!lg || norm(cleanText(lg.textContent)) !== norm(name)) return "";
      const all = Array.from(fs.querySelectorAll("input:not([type=hidden]), select, textarea, [role='combobox']"));
      const mine = (o) => o === el || (tagOf(o) === "INPUT" && o.type === el.type && el.name && o.name === el.name);
      if (all.every(mine)) return "";
      for (let i = all.findIndex(mine) - 1; i >= 0; i--) {
        const t = cleanLabel(labelOf(all[i]));
        if (t && norm(t) !== norm(name)) return t;
      }
    } catch (e) { /* as it is */ }
    return "";
  }
  // Is this checkbox one choice of a question of several boxes? Two or more boxes of its name, or
  // a fieldset / role=group of unnamed boxes. Boxes of different names side by side (PayPal's
  // privacy box and its NDA box in one "Application questions" section) are questions of their own.
  function boxChoiceGroup(el) {
    try {
      if (tagOf(el) === "INPUT" && el.name) {
        const scope = el.form || rootOf(el);
        if (Array.from(scope.querySelectorAll("input[type=checkbox]")).filter((o) => o.name === el.name).length >= 2) return true;
      }
      const g = el.closest && el.closest("fieldset, [role='group']");
      if (!g) return false;
      const boxes = Array.from(g.querySelectorAll("input[type=checkbox], [role='checkbox']"));
      if (boxes.length < 2) return false;
      const names = new Set(boxes.map((b) => (tagOf(b) === "INPUT" ? b.name || "" : "")));
      return names.size === 1;
    } catch (e) { return false; }
  }
  // A label cut to the view's length at a word, never mid-word ("...a related fi"). The cut keeps
  // at least 70 characters, so the shell still knows it for a cut of the whole question (sameLabel).
  function clip(t, n) {
    const s = String(t || "");
    if (s.length <= n) return s;
    const c = s.slice(0, n + 1);
    const at = c.lastIndexOf(" ");
    return (at >= Math.min(70, n) ? c.slice(0, at) : s.slice(0, n)).replace(/[\s,;:]+$/, "");
  }

  // One line of the view for an interactive element (without the index).
  function describe(el, kind) {
    const flags = [];
    if (isRequired(el)) flags.push("required");
    if (isDisabled(el)) flags.push("disabled");
    { const w = widgetOf(el, true); if (w) flags.push("widget=" + w); }
    const tail = flags.length ? " " + flags.join(" ") : "";
    if (kind === "button" || kind === "a" || CLICK_ROLES.test(kind)) {
      const text = textOf(el);
      const extra = (kind === "option" && attrOf(el, "aria-selected") === "true") ? " selected=true" : "";
      if (kind === "button" && tagOf(el) !== "BUTTON" && tagOf(el) !== "INPUT" && tagOf(el) !== "SUMMARY") return `<button role=button${extra}${tail}>${text}</button>`;
      return `<${kind}${extra}${tail}>${text}</${kind}>`;
    }
    if (kind === "input") {
      const type = String(el.type || "text").toLowerCase() || "text";
      const filled = String(el.value || "") !== "" ? "(filled)" : "";
      const search = isSiteSearch(el) ? " search=true" : "";
      return `<input type=${type} label=${q(labelOf(el))} value=${q(filled)}${search}${tail}>`;
    }
    if (kind === "textarea") {
      const ce = tagOf(el) !== "TEXTAREA";
      const text = ce ? cleanText(el.textContent) : String(el.value || "");
      return `<textarea${ce ? " contenteditable" : ""} label=${q(labelOf(el))} value=${q(text ? "(filled)" : "")}${tail}>`;
    }
    if (kind === "select") {
      const opts = Array.from(el.options || []);
      const first = opts.slice(0, 4).map((o) => cleanText(o.textContent).slice(0, 40)).join("|");
      const label = labelOf(el), v = selectValue(el);
      return `<select label=${q(label)} value=${q(v)} options=${opts.length} first=${q(first)}${tail}>`;
    }
    if (kind === "combobox") {
      const expanded = attrOf(el, "aria-expanded") === "true";
      const search = isSiteSearch(el) ? " search=true" : "";
      const label = labelOf(el), v = comboValue(el);
      return `<combobox label=${q(label)} value=${q(v)} expanded=${expanded}${search}${tail}>`;
    }
    if (kind === "checkbox") {
      const on = tagOf(el) === "INPUT" ? !!el.checked : attrOf(el, "aria-checked") === "true";
      const label = cleanLabel((tagOf(el) === "INPUT" ? ownLabel(el) : "") || labelOf(el)).slice(0, MAX_LABEL);
      // a box of a group of two or more: its group's question beside its own words, so a question
      // is named once, by what it asks, never box by box
      const gq = choiceGroupQuestion(el, kind);
      const group = gq && norm(gq) !== norm(label) ? ` group=${q(clip(gq, MAX_LABEL))}` : "";
      return `<checkbox label=${q(label)}${group} checked=${on}${tail}>`;
    }
    if (kind === "radio") {
      const on = tagOf(el) === "INPUT" ? !!el.checked : attrOf(el, "aria-checked") === "true";
      const group = groupLabel(el);
      return `<radio label=${q(group)} option=${q(optionLabel(el))} checked=${on}${tail}>`;
    }
    if (kind === "file") {
      const chosen = el.files && el.files.length ? "chosen" : "none";
      const accept = attrOf(el, "accept") ? ` accept=${q(String(attrOf(el, "accept")).slice(0, 40))}` : "";
      return `<file label=${q(labelOf(el))} file=${chosen}${accept}${tail}>`;
    }
    return `<${kind}${tail}>${textOf(el)}</${kind}>`;
  }

  // ------------------------------------------------------------------ errors
  // Visible validation errors tell the model WHY Next did nothing. Three shapes cover the
  // ATSs: role=alert, aria-invalid controls with aria-describedby / aria-errormessage text, and
  // a block whose class or id says "error" and that has text.
  // A field a person cannot see or must not fill: the engine's honeypot rule (a label that says
  // it is for robots: Barclays' Workday "Enter website. This input is for robots only, do not
  // enter if you're human."), or a text box parked off the canvas. Never in the view, so the
  // model can never type into it (the fill engine skips the same fields).
  const ROBOT_RE = /robots? only|for robots|if you('|\u2019| a)re (a )?human|not (a )?human|leave (this|it)( field)? (blank|empty)|honey ?pot/i;
  function honeypotField(el) {
    const tag = tagOf(el);
    if (tag !== "INPUT" && tag !== "TEXTAREA") return false;
    const type = tag === "INPUT" ? String(el.type || "text").toLowerCase() : "textarea";
    if (/^(checkbox|radio|file|hidden|submit|button|image|reset)$/.test(type)) return false;
    const E = T();
    try { if (E && typeof E.honeypot === "function" && E.honeypot(el)) return true; } catch (e) { /* fall through */ }
    const words = [labelOf(el), attrOf(el, "name"), attrOf(el, "placeholder"), attrOf(el, "aria-label")].filter(Boolean).join(" ");
    if (ROBOT_RE.test(words)) return true;
    try {
      const r = el.getBoundingClientRect();
      if (E && typeof E.parkedOffCanvas === "function") { if (E.parkedOffCanvas(el, r)) return true; }
      else {
        const w = viewOf(el);
        if (r.right + Number(w.scrollX || 0) <= 0 || r.bottom + Number(w.scrollY || 0) <= 0) return true;
      }
    } catch (e) { /* no box */ }
    return !!(el.closest && el.closest("[aria-hidden='true']"));
  }

  // A live-region announcement is not an error: Workday's aria-live announcer reads "Research
  // Analyst page is loaded" on every job page, which the view printed as an Error line.
  const ANNOUNCE_RE = /\bpage (is |has )?(loaded|finished loading)\b|^(loading|loaded|done loading|loading complete)\.?$|^\d+ (results?|jobs?) (found|available|loaded)\b|\bresults? (are )?(loaded|updated)\b/i;
  function announcement(el) {
    const t = cleanText(el.textContent).slice(0, 200);
    if (t && ANNOUNCE_RE.test(t)) return true;
    const role = attrOf(el, "role"), live = attrOf(el, "aria-live");
    const idc = String(el.id || "") + " " + String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || "");
    return (role === "status" || role === "log" || live === "polite" || live === "off") && role !== "alert" && !/error|invalid/i.test(idc);
  }

  function errorBlock(el) {
    if (announcement(el)) return false;
    if (attrOf(el, "role") === "alert") return true;
    const idc = String(el.id || "") + " " + String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || "");
    return /error|invalid/i.test(idc) && !/no-?error|error-?free/i.test(idc);
  }
  function describedErrors(el) {
    const ids = [attrOf(el, "aria-describedby"), attrOf(el, "aria-errormessage")].filter(Boolean).join(" ");
    const out = [];
    for (const id of ids.split(/\s+/).filter(Boolean)) {
      const n = byId(el, id);
      if (n && !selfHidden(n)) { const t = cleanText(n.textContent); if (t) out.push(n); }
    }
    return out;
  }
  function capWords(t, n) {
    const w = cleanText(t).split(" ");
    return w.length > n ? w.slice(0, n).join(" ") + " ..." : w.join(" ");
  }
  // Widget furniture is not page text: a dropdown's "Select..." placeholder, its "v" caret,
  // a lone glyph. The model has the control's line already.
  function noiseText(s) {
    if (!/[\p{L}\p{N}]{2}/u.test(s)) return true;
    return isPlaceholder(s) && s.length <= 24;
  }
  // Ids named by any aria-labelledby on the page: their text is already a control's label.
  function labelIds(root, out, depth) {
    if (!root || depth > 8) return out;
    let els = [];
    try { els = Array.from(root.querySelectorAll("[aria-labelledby]")); } catch (e) { els = []; }
    for (const el of els) for (const id of String(attrOf(el, "aria-labelledby")).split(/\s+/)) if (id) out.add(id);
    let hosts = [];
    try { hosts = Array.from(root.querySelectorAll("*")).filter((e) => e.shadowRoot); } catch (e) { hosts = []; }
    for (const h of hosts) labelIds(h.shadowRoot, out, depth + 1);
    let frames = [];
    try { frames = Array.from(root.querySelectorAll("iframe, frame")); } catch (e) { frames = []; }
    for (const f of frames) { const d = frameDoc(f); if (d) labelIds(d, out, depth + 1); }
    return out;
  }

  // ------------------------------------------------------------------ the view
  let _seen = new WeakSet();          // elements listed in the previous view, for the `*` mark
  let _everViewed = false;
  let _base = INDEX_BASE;             // the index base of the last view, so element() can undo it
  let _lastLines = [];                // every line of the last view, past the cap too (the read-only tools)
  window.__tailorAgentRefs = window.__tailorAgentRefs || [];

  function scrollInfo() {
    const d = document.documentElement || document.body;
    const h = Math.max((d && d.scrollHeight) || 0, (document.body && document.body.scrollHeight) || 0);
    const vh = window.innerHeight || 1;
    const y = window.scrollY || window.pageYOffset || 0;
    const below = Math.max(0, (h - vh - y) / vh), above = Math.max(0, y / vh);
    const bits = [];
    if (above > 0.05) bits.push(above.toFixed(1) + " pages above");
    if (below > 0.05) bits.push(below.toFixed(1) + " pages below");
    return bits.length ? " (" + bits.join(", ") + ")" : "";
  }

  function view(opts) {
    opts = opts || {};
    const base = Number.isFinite(Number(opts.indexBase)) ? Number(opts.indexBase) : INDEX_BASE;
    const refs = [];
    const lines = [];                   // {kind:"el"|"text", s, el?}
    const errorsDone = new Set();
    const seenNow = new WeakSet();
    const named = labelIds(document, new Set(), 0);
    let words = [];                     // the text block being gathered
    let lastText = "";

    const flush = () => {
      if (!words.length) return;
      const s = capWords(words.join(" "), MAX_BLOCK_WORDS);
      words = [];
      if (s && s !== lastText && !noiseText(s)) { lines.push({ kind: "text", s }); lastText = s; }
    };
    const pushLine = (s) => { flush(); if (s !== lastText) { lines.push({ kind: "text", s }); lastText = s; } };
    const pushError = (node, text) => {
      if (errorsDone.has(node)) return;
      errorsDone.add(node);
      const t = capWords(text, 40);
      if (t) pushLine("Error: " + q(t));
    };
    const pushEl = (el, kind) => {
      flush();
      const idx = base + refs.length;
      refs.push(el);
      seenNow.add(el);
      const star = _everViewed && !_seen.has(el) ? "*" : "";
      lines.push({ kind: "el", s: `${star}[${idx}]${describe(el, kind)}`, el });
      if (attrOf(el, "aria-invalid") === "true") {
        for (const n of describedErrors(el)) pushError(n, n.textContent);
      }
    };

    const walk = (node, depth, quiet) => {
      if (!node || depth > 60) return;
      if (node.nodeType === 3) {                        // a text node
        if (!quiet) { const t = cleanText(node.nodeValue); if (t) words.push(t); }
        return;
      }
      if (node.nodeType === 11) {                       // a shadow root / document fragment
        for (const c of Array.from(node.childNodes)) walk(c, depth + 1, quiet);
        return;
      }
      if (node.nodeType === 9) { walk(node.body || node.documentElement, depth + 1, quiet); return; }
      if (node.nodeType !== 1) return;
      const el = node;
      const tag = tagOf(el);
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|TITLE|META|LINK)$/.test(tag)) return;
      if (tag === "IFRAME" || tag === "FRAME") {
        if (captchaFrame(el) || selfHidden(el)) return;       // never enter a captcha widget
        const d = frameDoc(el);
        if (d) { flush(); walk(d, depth + 1, quiet); flush(); }
        return;
      }
      const file = isFileInput(el);
      if (isToggleInput(el) && (selfHidden(el) || !boxShown(el, true))) {
        // A card-style choice: the real radio or checkbox is hidden (display none, no box) inside
        // or beside the card the person clicks. List the input with its checked state, so the
        // question does not vanish from the view; a click on it lands on the card (doClick).
        // (Adapted from vercel-labs/agent-browser snapshot.rs promote_hidden_inputs, Apache-2.0.)
        if (toggleCard(el) && !honeypotField(el)) pushEl(el, kindOf(el));
        return;
      }
      if (!file && selfHidden(el)) return;
      const kind = kindOf(el);
      if (kind && honeypotField(el)) return;            // a honeypot: never listed, never filled
      if (kind) {
        // (2026-11-27, InStride on Greenhouse) a react-select hides its search box at opacity 0 once
        // a choice is made (the choice shows beside it): the question stayed in the view only while
        // it was empty, so the guided ask lost it the moment the person picked, and never moved on
        if (file || boxShown(el, isToggleInput(el) || kind === "combobox")) { pushEl(el, kind); return; }
        if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "BUTTON") return;
        // An empty-box role element (a wrapper that only sizes its children): walk on.
      }
      if (tag === "LABEL" || tag === "SELECT" || tag === "OPTION" || tag === "TEXTAREA" || tag === "SVG"
          || (el.id && named.has(el.id))) {
        // A label's text (or an aria-labelledby target's) is already on its control's line.
        for (const c of Array.from(el.childNodes)) if (c.nodeType === 1) walk(c, depth + 1, true);
        return;
      }
      if (/^H[1-4]$/.test(tag) || tag === "LEGEND") {
        const t = cleanText(el.innerText != null ? el.innerText : el.textContent);
        if (t) pushLine(capWords(t, MAX_BLOCK_WORDS));
        for (const c of Array.from(el.childNodes)) if (c.nodeType === 1) walk(c, depth + 1, true);
        return;
      }
      let q2 = quiet;
      if (!quiet && errorBlock(el) && !errorsDone.has(el)) {
        const t = cleanText(el.innerText != null ? el.innerText : el.textContent);
        if (t && t.length < 600) { pushError(el, t); q2 = true; }
      }
      const block = !inlineDisplay(el);
      if (block) flush();
      if (el.shadowRoot) walk(el.shadowRoot, depth + 1, q2);
      for (const c of Array.from(el.childNodes)) walk(c, depth + 1, q2);
      if (block) flush();
    };

    walk(document, 0, false);
    flush();

    // Assemble under the cap. Element lines are what the model acts on, so the tail says
    // exactly how many of THOSE were cut (text after the cut is just dropped).
    let url = "";
    try { url = String(location.href || ""); } catch (e) { url = ""; }
    const head = `URL: ${url}\nTitle: ${cleanText(document.title).slice(0, 120)}\n[Start of page]\n`;
    // The view walks the WHOLE page, scrolled or not, so "N pages below" next to "End of page"
    // only ever contradicted itself (2026-11-02: "(4.9 pages below)" on every site). What can
    // be missing is what the character cap cut, and that is said in elements, with the
    // read_page offset that shows it.
    const foot = "[End of page]";
    const out = [head];
    let size = head.length + foot.length + 40;
    let shownEls = 0, truncated = false;
    let cutAt = -1;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (size + ln.s.length + 1 > MAX_CHARS) { truncated = true; cutAt = i; break; }
      out.push(ln.s + "\n");
      size += ln.s.length + 1;
      if (ln.kind === "el") shownEls++;
    }
    if (truncated) {
      const next = lines.slice(cutAt).find((l) => l.kind === "el");
      const at = next ? (/^\*?\[(\d+)\]/.exec(next.s) || [])[1] : "";
      out.push(`(${refs.length - shownEls} more elements below${at ? "; read_page offset " + at + " shows them" : ""})\n`);
      // The form's own Submit past the cut is named anyway: the ready gate (shell notReady,
      // brain.not_ready) looks for it in the view, and a long job description above a one-page
      // Greenhouse form put it out of sight (Gusto, 2026-11-16: "no Submit control" every step).
      const sub = lines.slice(cutAt).filter((l) => l.kind === "el" && l.el && submitLike(l.el)).slice(0, 2);
      if (sub.length) out.push("The page's submit, further down:\n" + sub.map((l) => l.s + "\n").join(""));
      out.push("[End of view]");
    } else out.push(foot);

    window.__tailorAgentRefs = refs;
    _seen = seenNow;
    _everViewed = true;
    _base = base;
    _lastLines = lines;
    return { text: out.join(""), count: refs.length, truncated, indexBase: base };
  }

  function element(index) {
    const refs = window.__tailorAgentRefs || [];
    const i = Number(index) - _base;
    return (Number.isInteger(i) && i >= 0 && i < refs.length) ? refs[i] : null;
  }

  // ------------------------------------------------------------------ actions
  function fire(el, type, init) {
    const v = viewOf(el);
    const C = /^(mouse|click|pointer)/.test(type) ? (v.MouseEvent || MouseEvent)
            : /^key/.test(type) ? (v.KeyboardEvent || KeyboardEvent) : (v.Event || Event);
    try {
      el.dispatchEvent(new C(type, Object.assign({ bubbles: true, cancelable: true, composed: true }, init || {})));
    } catch (e) { /* a detached node */ }
  }
  function centre(el) {
    const r = el.getBoundingClientRect();
    const v = viewOf(el);
    const x = Math.min(Math.max(r.left + r.width / 2, 0), (v.innerWidth || 1) - 1);
    const y = Math.min(Math.max(r.top + r.height / 2, 0), (v.innerHeight || 1) - 1);
    return { x, y };
  }
  // The visible card a hidden radio or checkbox belongs to: its own label (wrapping or for=),
  // else the nearest ancestor (three levels up) that is shown, has words, and holds only this
  // one choice. null when there is none (the input is really hidden).
  function toggleCard(el) {
    const shown = (n) => n && !selfHidden(n) && boxShown(n);
    try {
      for (const lab of Array.from(el.labels || [])) if (shown(lab)) return lab;
    } catch (e) { /* no labels list */ }
    const wrap = el.closest && el.closest("label");
    if (shown(wrap)) return wrap;
    let n = el.parentElement;
    for (let up = 0; n && up < 3; up++, n = n.parentElement) {
      if (n === document.body) break;
      if (n.querySelectorAll("input[type=radio], input[type=checkbox]").length !== 1) break;
      if (shown(n) && cleanText(n.innerText || n.textContent || "")) return n;
    }
    return null;
  }
  function controlOfLabel(lab) {
    if (lab.control) return lab.control;
    const id = attrOf(lab, "for");
    if (id) { const n = byId(lab, id); if (n) return n; }
    return lab.querySelector("input, select, textarea, button, [role='checkbox'], [role='radio']");
  }
  function ownText(el) {
    return cleanText(tagOf(el) === "INPUT" ? (el.value || attrOf(el, "aria-label") || "")
                                           : (el.innerText != null ? el.innerText : el.textContent))
        || (tagOf(el) === "INPUT" ? "" : slotText(el))
        || cleanText(attrOf(el, "aria-label") || "");
  }
  function submitLike(el) {
    return SUBMIT_RE.test(ownText(el));
  }
  function submitWords(text) {
    const t = cleanText(text || "");
    return SUBMIT_RE.test(t) || (SUBMIT_WORDS_RE.test(t) && !CODE_REQUEST_RE.test(t));
  }
  // A button or input of type submit (a <button> with no type is one) that is the last such
  // control of a form holding visible fields: the form's own Submit, whatever it says.
  function formSubmitControl(el) {
    const tag = tagOf(el), type = String((el && el.type) || "").toLowerCase();
    const isSubmitType = (tag === "BUTTON" && (type || "submit") === "submit") || (tag === "INPUT" && (type === "submit" || type === "image"));
    if (!isSubmitType) return false;
    const form = el.form || (el.closest && el.closest("form"));
    if (!form) return false;
    if (/search/i.test([form.getAttribute("action"), form.getAttribute("role"), form.id, String(form.className || "")].filter(Boolean).join(" "))) return false;
    const fields = Array.from(form.querySelectorAll("input, select, textarea")).filter((f) => !/^(hidden|submit|button|image|reset)$/.test(String(f.type || "").toLowerCase()));
    if (!fields.length) return false;
    const subs = Array.from(form.querySelectorAll("button, input[type='submit'], input[type='image']")).filter((b) => {
      const t = String(b.type || "").toLowerCase();
      return tagOf(b) === "BUTTON" ? (t || "submit") === "submit" : true;
    });
    return subs[subs.length - 1] === el;
  }
  function finalSubmit(el, held) {
    if (!el || authSubmit(el)) return false;
    const words = ownText(el) || cleanText(attrOf(el, "aria-label") || "");
    if (submitWords(words)) return true;
    if (formSubmitControl(el) && !FORM_STEP_RE.test(cleanText(words))) return true;
    return sendsHeldForm(el, held);
  }
  // ---- (2026-12-25) Once the form holds an answer, a button that would send or leave it is the
  // person's, whatever it says and whatever it is built of, unless it is clearly a step inside the
  // form (Next, Save and continue, Add another) or a part of the page (a list, a choice, a menu,
  // the site's header, a cookie notice). Decided by where the button stands: after the last field
  // or before the first, or the form's own submit control. A button between two fields belongs to
  // the question beside it. Words that send (in any language below) win over words that step.
  // Before anything is filled nothing here applies: a job page's Apply opens the form.
  const fold = (t) => cleanText(t).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\u00df/g, "ss");
  const SENDS_RE = new RegExp("\\b(" + [
    "apply|confirm|complete|submit|send|finish|finali[sz]e",
    "envoyer|envoi|soumettre|postuler|candidater|confirmer|valider|terminer|finaliser|transmettre|deposer",
    "enviar|envia|postular(me|se)?|aplicar|solicitar|presentar|inscribir(me|se)?|confirmar|finalizar|terminar|completar",
    "submeter|candidatar(-?se)?|candidate-se|concluir",
    "absenden|abschicken|senden|einreichen|bewerben|bestatigen|abschliessen|fertigstellen|ubermitteln|verschicken",
    "invia|inviare|candidati|conferma|completa|termina|concludi|verzenden|versturen|indienen|solliciteren|bevestigen|voltooien|afronden",
  ].join("|") + ")\\b");
  // a step or a part of the form, anywhere in the words
  const STEPS_RE = new RegExp("\\b(" + [
    "next|continue", "suivante?|continuer|poursuivre", "siguiente|continuar|avanzar", "proxim[oa]|avancar|prosseguir",
    "weiter|nachste[nrsm]?|fortfahren|fortsetzen", "avanti|continua|prosegui|volgende|doorgaan",
  ].join("|") + ")\\b");
  // the same, as the first or the last word ("Add education", "Berufserfahrung hinzuf\u00fcgen")
  const PART_WORDS = new Set(("proceed back previous prev return review preview save skip add another upload attach browse choose select change edit "
    + "replace remove delete clear cancel close dismiss skip show view see hide more less read open expand collapse search find autofill parse "
    + "download enter use copy paste pick record help verify resend register login accept agree acknowledge decline reject deny allow manage "
    + "retour precedent revoir enregistrer sauvegarder ignorer ajouter importer telecharger joindre parcourir choisir selectionner modifier supprimer annuler fermer afficher voir rechercher "
    + "volver atras anterior regresar revisar guardar omitir anadir agregar subir adjuntar examinar elegir seleccionar editar cambiar eliminar quitar borrar cancelar cerrar mostrar ver buscar "
    + "voltar salvar pular adicionar carregar anexar procurar escolher selecionar alterar remover excluir apagar fechar "
    + "zuruck uberprufen vorschau speichern uberspringen hinzufugen hochladen anhangen durchsuchen auswahlen andern bearbeiten entfernen loschen abbrechen schliessen anzeigen suchen "
    + "indietro salva aggiungi carica modifica rimuovi annulla chiudi terug opslaan toevoegen uploaden wijzigen verwijderen annuleren sluiten").split(" "));
  const ACCOUNT_RE = /^(sign ?(in|up|out)|log ?(in|on|out)|create (an |your |my )?account|forgot|reset (my |your )?password|se connecter|creer un compte|iniciar sesion|crear (una )?cuenta|entrar|criar (uma )?conta|anmelden|registrieren|konto erstellen)\b/;
  const CHOICE_RE = /^(yes|no|oui|non|si|sim|nao|ja|nein|nee)$/;
  const CODE_ASK_RE = /\b(code|passcode|otp|pin|verification|codigo|verifizierung)\b/;
  function stepWords(t) {
    if (STEPS_RE.test(t) || ACCOUNT_RE.test(t)) return true;
    const w = t.split(/[^a-z0-9]+/).filter(Boolean);
    if (/^i (agree|accept|acknowledge)\b|^(got it|no thanks|not now)$/.test(w.join(" "))) return true;
    return !!w.length && (PART_WORDS.has(w[0]) || PART_WORDS.has(w[w.length - 1]));
  }
  // A control that is pressed: a button, a styled one, or a link that opens no page of its own.
  function pressKind(el) {
    const tag = tagOf(el), role = norm(attrOf(el, "role")), type = String((el && el.type) || "").toLowerCase();
    if (tag === "BUTTON" || customApply(el)) return "button";
    if (tag === "INPUT") return /^(submit|button|image)$/.test(type) ? "button" : "";
    if (role === "button") return "button";
    if (tag === "A" || role === "link") return /^\s*(https?:|\/|\.|\?|[\w-]+(\/|\.|$))/i.test(attrOf(el, "href") || "") ? "link" : "button";
    return "";
  }
  // The application's own fields on the page: never a password or code box, the site's search, a
  // sign-in form's, a chat's or a sign-up's.
  function formFields() {
    const E = T() || {};
    const ask = (fn, el) => { try { return typeof E[fn] === "function" && !!E[fn](el); } catch (e) { return false; } };
    try { if (typeof E.jobPageOnly === "function" && E.jobPageOnly()) return []; } catch (e) { /* not one */ }
    return deepAll("input, select, textarea, [contenteditable='true'], [role='combobox'], [role='textbox'], [role='radio'], [role='checkbox']").filter((f) => {
      const t = tagOf(f) === "INPUT" ? String(f.type || "text").toLowerCase() : "";
      if (/^(hidden|password|search|submit|button|image|reset)$/.test(t)) return false;
      if (t !== "file" && t !== "radio" && t !== "checkbox" && !onScreen(f)) return false;
      if (isSiteSearch(f) || (f.closest && f.closest("header, nav, footer, [role='search']"))) return false;
      return !(ask("siteSearch", f) || ask("codeBox", f) || ask("notApplication", f) || authSubmit(f));
    });
  }
  function holdsAnswer(f) {
    if (isFileInput(f)) return !!(f.files && f.files.length);
    if (isToggleInput(f)) return f.checked && !f.defaultChecked;
    if (tagOf(f) === "SELECT") { const o = f.options[f.selectedIndex]; return !!o && !!o.value && f.selectedIndex > 0 && !o.defaultSelected; }
    if (/^(radio|checkbox)$/.test(norm(attrOf(f, "role")))) return attrOf(f, "aria-checked") === "true";
    if ("value" in f) return !!String(f.value || "").trim();
    return tagOf(f) !== "BUTTON" && norm(attrOf(f, "role")) !== "combobox" && !!cleanText(f.textContent);
  }
  // A box the page came with an answer in that asks nothing of the person (a job page's "Location").
  const servedOnly = (f) => tagOf(f) === "INPUT" && !isToggleInput(f) && !isFileInput(f) && f.value === f.defaultValue
    && !/^(email|tel)$/i.test(f.type || "") && !/name|e-?mail|phone/i.test([f.name, f.id, labelOf(f)].join(" "));
  function sendsHeldForm(el, held) {
    const kind = pressKind(el);
    if (!kind) return false;
    const seen = fold(ownText(el)), said = fold([attrOf(el, "aria-label"), attrOf(el, "title")].filter(Boolean).join(" "));
    // a step whose own name says it sends ("Continue", named "Submit application") sends
    const sends = SENDS_RE.test(seen) || (SENDS_RE.test(said) && (!seen || !stepWords(seen) || STEPS_RE.test(seen) || SENDS_RE.test(said.split(" ")[0])));
    if (!sends && (kind === "link" || stepWords(seen || said))) return false;
    if (CODE_ASK_RE.test(seen)) return false;
    const fields = formFields();
    if (!held && !fields.some((f) => holdsAnswer(f) && !servedOnly(f))) return false;
    if (sends) return true;
    // a part of the page by its build: a list, a menu, a switch, a tab, a choice between two
    if (["aria-haspopup", "aria-expanded", "aria-pressed", "aria-checked", "aria-selected"].some((a) => attrOf(el, a) !== null) || attrOf(el, "data-uxi-widget-type")) return false;
    const inside = (sel) => !!(el.closest && el.closest(sel));
    const dialog = el.closest && el.closest("dialog, [role='dialog'], [role='alertdialog'], [aria-modal='true']");
    if (CHOICE_RE.test(seen) && (!dialog || /^(no|non|nao|nein|nee)$/.test(seen))) return false;
    if (inside("header, nav, [role='banner'], [role='navigation'], [role='radiogroup'], [role='listbox'], [role='menu']")) return false;
    // a window for one piece of the form ("Add work experience"), the form itself behind it
    if (dialog && fields.some((f) => dialog.contains(f)) && fields.some((f) => !dialog.contains(f))) return false;
    if (inside("[id*='cookie' i], [class*='cookie' i], [id*='onetrust' i], [id*='consent-banner' i], [class*='consent-banner' i]")) return false;
    const submits = (tagOf(el) === "BUTTON" && String(el.type || "submit").toLowerCase() === "submit") || (tagOf(el) === "INPUT" && /^(submit|image)$/i.test(el.type || ""));
    if (submits && (el.form || inside("form"))) return true;
    const at = fields.map((f) => { try { return el.compareDocumentPosition(f); } catch (e) { return 0; } });
    return !(at.some((p) => p & 2) && at.some((p) => p & 4));      // between two fields: that question's own
  }
  // The button of a sign-in or create-account form that happens to be called "Submit" (a
  // Workday tenant, 2026-11-18): its form holds a password box and no application field (no
  // file box, text area or dropdown, at most five other boxes). Only that; the application's
  // Submit is never this.
  function authSubmit(el) {
    const PW = "input[type='password']";
    let box = el.closest ? el.closest("form") : null;
    if (!box || !box.querySelector(PW)) {
      box = el.parentElement;
      while (box && !box.querySelector(PW)) box = box.parentElement;
    }
    if (!box) return false;
    const shown = (n) => !selfHidden(n) && boxShown(n);
    if (!Array.from(box.querySelectorAll(PW)).some(shown)) return false;
    if (Array.from(box.querySelectorAll("input[type='file'], textarea, select, [role='combobox'], [role='listbox'], [role='radio'], input[type='radio'], [contenteditable='true']")).some((n) => isFileInput(n) || shown(n))) return false;
    const other = Array.from(box.querySelectorAll("input")).filter((n) => {
      const t = String(n.type || "text").toLowerCase();
      return !/^(password|hidden|checkbox|submit|button|search)$/.test(t) && shown(n);
    });
    return other.length <= 5;
  }
  // A link to a privacy notice, terms or a poster opens a document or a "Data Privacy Agreement"
  // dialog, never the next step (Lam Research, 2026-10-30): the agent does not follow one. A
  // required box that names the notice is ticked instead, with the person's consent (termsItems).
  const POLICY_LINK_RE = /privacy (notice|policy|statement|agreement)|data (privacy|protection) (notice|policy)|terms (and|&) conditions|terms of (use|service)|cookie (policy|notice)|e-?verify|right to work poster|notice at collection|(eea|ccpa|gdpr)\b.*(supplement|notice)/i;
  function policyLink(el) {
    const link = tagOf(el) === "A" || norm(attrOf(el, "role")) === "link";
    // (2026-11-19) A control that opens the notice to read and ACCEPT it (SuccessFactors' "Read
    // and accept the data privacy statement") is how the form takes the acceptance, not a link
    // away to read: it may be pressed (the accept itself stays the person's consent's).
    if (link && OPENER_RE.test(cleanText((attrOf(el, "aria-label") || "") + " " + ownText(el)))) return false;
    return link && POLICY_LINK_RE.test(ownText(el));
  }
  // Is the element at its centre point the element, one of its parts, its container, or the
  // label/control it belongs to? Otherwise an overlay (a cookie banner, a modal) covers it.
  function covered(el) {
    const { x, y } = centre(el);
    let hit = null;
    try {
      const r = rootOf(el);
      hit = (r.elementFromPoint ? r.elementFromPoint(x, y) : null) || viewOf(el).document.elementFromPoint(x, y);
    } catch (e) { hit = null; }
    if (!hit) return null;                        // off screen: not a cover, the click still lands
    if (hit === el || composedContains(el, hit) || composedContains(hit, el) || slottedInside(el, hit)) return null;
    const lab = hit.closest && hit.closest("label");
    if (lab && (controlOfLabel(lab) === el)) return null;
    const myLab = labelFor(el) || (el.closest && el.closest("label"));
    if (myLab && composedContains(myLab, hit)) return null;
    return hit;                                   // the element drawn over it
  }
  // The real link or button inside a styled box, at the box's centre (what a person's press hits),
  // or null when the box is itself the control or nothing real is there.
  function innerControl(el) {
    if (!el || /^(A|BUTTON|INPUT|SELECT|TEXTAREA|LABEL)$/.test(tagOf(el))) return null;
    const { x, y } = centre(el);
    let hit = null;
    try {
      const r = rootOf(el);
      hit = (r.elementFromPoint ? r.elementFromPoint(x, y) : null) || viewOf(el).document.elementFromPoint(x, y);
    } catch (e) { hit = null; }
    const c = hit && hit.closest ? hit.closest("a[href], button") : null;
    return c && c !== el && composedContains(el, c) ? c : null;
  }
  // A short name for an element that covers another ("dialog \"Cookie settings\"", "div.banner").
  function coverName(n) {
    const box = (n.closest && n.closest("[role=dialog],[aria-modal=true],[class*=cookie],[id*=cookie],[class*=consent],"
      + "[class*=banner],[class*=modal],[class*=overlay]")) || n;
    const role = attrOf(box, "role");
    const words = cleanText(attrOf(box, "aria-label") || (box.innerText || "")).slice(0, 40);
    const cls = String(box.className || "").split(/\s+/).filter(Boolean)[0] || "";
    return (role || tagOf(box).toLowerCase() + (box.id ? "#" + box.id : cls ? "." + cls : "")) + (words ? ' "' + words + '"' : "");
  }
  function toggleOn(el) {
    return tagOf(el) === "INPUT" ? !!el.checked : attrOf(el, "aria-checked") === "true";
  }
  // A cheap fingerprint to answer "did the page change": the URL, how many controls are
  // listed, and how much text there is. The shell's settle() is the real judge; this is the
  // hint that stops an action queue early.
  function fingerprint() {
    let url = "";
    try { url = String(location.href || ""); } catch (e) { url = ""; }
    let n = 0;
    try { n = document.querySelectorAll("input, select, textarea, button, a, [role], [jsaction]").length; } catch (e) { n = 0; }
    const t = (document.body && (document.body.innerText || document.body.textContent)) || "";
    return url + "|" + n + "|" + Math.round(t.length / 20);
  }
  function setValue(el, value) {
    const E = T();
    if (E && typeof E.setNativeValue === "function") { try { E.setNativeValue(el, value); return; } catch (e) { /* fall through */ } }
    const v = viewOf(el);
    const proto = tagOf(el) === "TEXTAREA" ? v.HTMLTextAreaElement.prototype
                : tagOf(el) === "SELECT"   ? v.HTMLSelectElement.prototype
                :                            v.HTMLInputElement.prototype;
    const d = Object.getOwnPropertyDescriptor(proto, "value");
    if (d && d.set) d.set.call(el, value); else el.value = value;
    fire(el, "input"); fire(el, "change");
  }
  function visibleOptions() {
    const out = [];
    const roots = [document];
    for (const h of Array.from(document.querySelectorAll("*")).filter((e) => e.shadowRoot)) roots.push(h.shadowRoot);
    for (const r of roots) for (const o of Array.from(r.querySelectorAll(OPTION_SEL))) {
      if (!selfHidden(o) && boxShown(o) && attrOf(o, "aria-disabled") !== "true" && cleanText(o.textContent)) out.push(o);
    }
    return out.filter((o) => !out.some((p) => p !== o && o.contains(p)));   // innermost
  }
  const optionList = (opts) => opts.slice(0, 12).map((o) => cleanText(o.textContent).slice(0, 40)).join(", ");

  // (2026-12-24, Smarsh on Lever: "Will you require visa sponsorship?" drawn as two checkboxes, Yes
  // and No; the saved answer, typed onto the box, was refused as "use click" five steps running) an
  // answer typed or picked on a choice box is the choice of its group whose own words ARE the
  // answer: that one is pressed (and read back), never a guess at a near one.
  function groupChoice(el, want) {
    try {
      if (!isToggleInput(el) || !el.name) return null;
      const w = norm(want);
      if (!w) return null;
      const scope = el.form || rootOf(el);
      const box = Array.from(scope.querySelectorAll("input[type=" + String(el.type).toLowerCase() + "]")).filter((o) => o.name === el.name);
      if (box.length < 2) return null;
      const words = (o) => {
        const lab = (o.labels && o.labels[0]) || (o.closest && o.closest("label"));
        return norm(lab ? cleanText(lab.innerText != null ? lab.innerText : lab.textContent) : "") || norm(o.value || "");
      };
      const hits = box.filter((o) => words(o) === w || norm(o.value || "") === w);
      return hits.length === 1 ? hits[0] : null;
    } catch (e) { return null; }
  }
  async function doClick(el, opts) {
    if (tagOf(el) === "LABEL") { const c = controlOfLabel(el); if (c) el = c; }
    if (tagOf(el) === "SELECT") return { ok: false, note: "use select", changed: false };
    if (isFileInput(el)) return { ok: false, note: "use upload", changed: false };
    const held = !!(opts && opts.held);
    if (finalSubmit(el, held)) return { ok: false, note: "submit-guard", changed: false };
    if (policyLink(el)) return { ok: false, note: "policy-link: tick the box instead, never open the notice", changed: false };
    if (isDisabled(el)) return { ok: false, note: "disabled", changed: false };
    const before = fingerprint();
    // A radio or checkbox: its state is read back after the click. A hidden one (a card-style
    // choice) is clicked through the card the person sees.
    const toggle = isToggleInput(el) || /^(radio|checkbox|switch)$/.test(norm(attrOf(el, "role")));
    const was = toggle ? toggleOn(el) : null;
    let target = isToggleInput(el) && (selfHidden(el) || !boxShown(el, true)) ? (toggleCard(el) || el) : el;
    try { if (target.scrollIntoView) target.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); } catch (e) { /* fine */ }
    await sleep(40);
    // (2026-11-23) ``force``: the shell's one fallback after a real pointer press landed on the
    // element drawn over this one and nothing happened (an SAP careers "Apply Now" menu item):
    // the element's own click. The Submit and policy-link guards above still apply.
    const cov = opts && opts.force ? null : covered(target);
    if (cov) return { ok: false, note: "covered by " + coverName(cov) + ": close or dismiss it first", changed: false };
    // (2026-12-06, Google Careers: the agent said "Apply click did not change the page" on an Apply
    // the person clicked fine) a styled box whose real link or button sits inside it, over its
    // centre: a person's press lands on that inner control, and a click sent to the box never
    // reaches a link inside it. The press goes where the person's would, under the same guards.
    const inner = innerControl(target);
    if (inner) {
      const words = cleanText(ownText(inner) || attrOf(inner, "aria-label") || "");
      if (finalSubmit(inner, held) || (submitWords(words) && !authSubmit(inner))) return { ok: false, note: "submit-guard", changed: false };
      if (policyLink(inner)) return { ok: false, note: "policy-link: tick the box instead, never open the notice", changed: false };
      target = inner;
    }
    const { x, y } = centre(target);
    const init = { button: 0, buttons: 1, clientX: x, clientY: y };
    // (2026-11-23) ``plain``: the element's own click alone, no pointer or mouse events first. An
    // SAP careers "Apply Now" menu closes on mousedown, so the full sequence clicks a closed menu.
    if (opts && opts.plain) {
      if (typeof target.click === "function") target.click(); else fire(target, "click", init);
      await sleep(200);
      return { ok: true, note: "", changed: fingerprint() !== before };
    }
    try { if (target.focus) target.focus({ preventScroll: true }); } catch (e) { /* fine */ }
    fire(target, "pointerdown", init); fire(target, "mousedown", init);
    fire(target, "pointerup", Object.assign({}, init, { buttons: 0 })); fire(target, "mouseup", Object.assign({}, init, { buttons: 0 }));
    if (typeof target.click === "function") target.click(); else fire(target, "click", init);
    await sleep(200);
    if (toggle) {
      const radio = String(el.type || "").toLowerCase() === "radio" || norm(attrOf(el, "role")) === "radio";
      const done = () => (radio ? toggleOn(el) : toggleOn(el) !== was);
      if (!done()) {
        // The click did not take: try the box's own label once (label.control), then say so.
        const lab = target === el ? (Array.from(el.labels || [])[0] || (el.closest && el.closest("label"))) : null;
        if (lab && typeof lab.click === "function") { lab.click(); await sleep(150); }
      }
      if (!done()) return { ok: false, note: (radio ? "the choice is still not selected" : "the box did not change") + "; inspect it", changed: fingerprint() !== before };
    }
    return { ok: true, note: "", changed: fingerprint() !== before };
  }

  // (2026-11-18) What the agent's pick on a combobox says back: what it picked, or what was there.
  // ``picked`` holds the option's own words apart from the note, so the shell can keep them out of
  // its log when the value is the person's.
  function pickResult(r, before) {
    if (r && r.ok) {
      return { ok: true, note: r.other ? "nothing matched what was typed; picked the list's own Other choice" : "picked",
               picked: String(r.value || "").slice(0, 80), changed: fingerprint() !== before };
    }
    const opts = ((r && r.options) || []).map((o) => String(o).slice(0, 40)).join(", ");
    const why = r && r.why;
    const note = why === "no-match" ? "no result for what was typed" + (opts ? "; options: " + opts : "; the list is empty for it")
      : why === "did-not-stick" ? "an option was pressed but the box does not show it" + (opts ? "; options: " + opts : "")
      : why === "over-budget" ? "the list took too long to answer" + (opts ? "; options so far: " + opts : "")
      : "no list opened for this box";
    return { ok: false, note, why: why || "no-list", changed: fingerprint() !== before };
  }
  const isCombo = (el) => kindOf(el) === "combobox" && !isSiteSearch(el);

  async function doType(el, text, opts0) {
    if (tagOf(el) === "LABEL") { const c = controlOfLabel(el); if (c) el = c; }
    text = String(text == null ? "" : text);
    const tag = tagOf(el);
    // A combobox or typeahead (a react-select, a school search): typing is a pick. The engine's
    // own machinery opens the list, types so it filters, waits for the results, presses the best
    // match, reads the value back and closes; it reports what it picked or what was there.
    const E0 = T();
    if (text && isCombo(el) && !isDisabled(el) && E0 && typeof E0.agentPick === "function" && !(opts0 && opts0.plain)) {
      const before0 = fingerprint();
      let r = null;
      try { r = await E0.agentPick(el, text, { strict: !!(opts0 && opts0.answer), other: !(opts0 && opts0.answer) }); } catch (e) { r = null; }
      if (r) return pickResult(r, before0);
    }
    const type = tag === "INPUT" ? String(el.type || "text").toLowerCase() : "";
    if (tag === "SELECT") return { ok: false, note: "use select", changed: false };
    if (type === "file") return { ok: false, note: "use upload", changed: false };
    if (type === "checkbox" || type === "radio" || /^(checkbox|radio|switch)$/.test(norm(attrOf(el, "role")))) {
      const pick = groupChoice(el, text);
      if (pick) {
        // the answer's own choice, read back: the model is told it holds, so it never "corrects" it
        const r = pick.checked ? { ok: true, changed: false } : await doClick(pick, {});
        return r && r.ok && pick.checked ? Object.assign({}, r, { note: "the choice that matches this answer is ticked; leave the group as it is" }) : r;
      }
      return { ok: false, note: "use click", changed: false };
    }
    if (isDisabled(el) || el.readOnly) return { ok: false, note: "disabled", changed: false };
    const before = fingerprint();
    try { if (el.scrollIntoView) el.scrollIntoView({ block: "center", inline: "nearest" }); } catch (e) { /* fine */ }
    try { if (el.focus) el.focus({ preventScroll: true }); } catch (e) { /* fine */ }
    if (tag !== "INPUT" && tag !== "TEXTAREA") {
      // contenteditable / role=textbox: no value property, the text IS the content.
      el.textContent = text;
      fire(el, "input");
      await sleep(60);
      const got = cleanText(el.textContent) === cleanText(text);
      return { ok: true, note: got ? "" : "value differs", changed: fingerprint() !== before };
    }
    // Every input type goes through the native setter plus input/change (date, time, color,
    // range and number take their value whole; a keystroke stream would be rejected).
    setValue(el, text);
    await sleep(60);
    const got = String(el.value) === text;
    return { ok: true, note: got ? "" : "value differs", changed: fingerprint() !== before };
  }

  // Words that add nothing to a choice ("Online job board" says what "Job board" says). An option
  // that holds the wanted words among others is picked only when the others are these: never
  // one that adds a qualifier ("College Job Board" for "Job board": Phoenix Contact on
  // Greenhouse, 2026-11-05). Mirrored in autoapply/planner.py _NEUTRAL and autofill_core.js.
  const NEUTRAL_WORDS = new Set(["a", "an", "the", "and", "or", "s", "job", "jobs", "online", "internet", "web",
    "website", "websites", "site", "sites", "posting", "postings", "general", "etc", "eg", "ie", "degree"]);
  const words = (s) => norm(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
  function holdsOnly(text, want) {
    const t = words(text), have = new Set(words(want));
    if (!have.size || ![...have].every((x) => t.includes(x))) return false;
    return t.every((x) => have.has(x) || NEUTRAL_WORDS.has(x));
  }
  function choiceFor(opts, want, textOf) {
    const w = norm(want);
    if (!w) return null;
    return opts.find((o) => norm(textOf(o)) === w || (tagOf(o) === "OPTION" && norm(o.value) === w))
        || opts.find((o) => norm(textOf(o)).startsWith(w))
        || opts.find((o) => w.length >= 3 && holdsOnly(textOf(o), want))
        || null;
  }

  // ``opts.answer``: the person's saved answer (the shell's {{answer_N}}), matched STRICTLY: this
  // is the fast path, with no model looking, so only a choice that says the same is picked. When
  // none does, the list's own choices go back to the brain, which chooses one itself under the
  // answer protocol (autoapply/protocol.py) or reports needs-answers (docs/apply-agent.md section
  // 29; until 2026-11-18 this said "do not pick one for them" and the question went to the person).
  // An option the brain names itself (no ``answer``) is applied as it asked.
  async function doSelect(el, option, opts0) {
    if (tagOf(el) === "LABEL") { const c = controlOfLabel(el); if (c) el = c; }
    const want = String(option == null ? "" : option);
    const answer = !!(opts0 && opts0.answer);
    const miss = (list) => answer
      ? "no choice on this list says the same as the saved answer; "
        + (list ? "its options: " + list : "open it with list_options to read its options")
        + ". Choose the closest one yourself under the answer protocol (source, evidence, class), or report needs-answers"
      : "no such option; options: " + list;
    const before = fingerprint();
    // A how-did-you-hear question: the fast path still picks, with no model step, the choice that
    // names no particular source ("Job board" is "Other Job Board", else "Other"), through
    // Workday's two-level list too. The rule and the pick live in the engine (autofill_core.js
    // heardChoices / pickHeard, the same as autoapply/planner.py generic_sources). It saves a
    // step; it is no longer the only way this question gets answered (the brain picks otherwise).
    const E0 = T();
    let heard = false;
    try { heard = answer && !!E0 && typeof E0.heardChoices === "function" && E0.isHeardLabel(labelOf(el)); } catch (e) { heard = false; }
    if (tagOf(el) === "SELECT") {
      const opts = Array.from(el.options || []);
      let hit = null;
      if (heard) {
        const texts = opts.map((o) => cleanText(o.textContent));
        const c = E0.heardChoices(want, texts.filter((t, i) => String(opts[i].value || "") !== ""))[0];
        hit = c ? opts[texts.indexOf(c)] : null;
      } else hit = choiceFor(opts, want, (o) => o.textContent);
      if (!hit) return { ok: false, note: miss(optionList(opts)), changed: false };
      setValue(el, hit.value);
      await sleep(40);
      const ok = el.value === hit.value;
      return { ok, note: ok ? "" : "did not stick", changed: fingerprint() !== before };
    }
    const type = tagOf(el) === "INPUT" ? String(el.type || "").toLowerCase() : "";
    if (type === "checkbox" || type === "radio" || /^(checkbox|radio|switch)$/.test(norm(attrOf(el, "role")))) {
      const pick = groupChoice(el, want);
      if (pick) {
        // the answer's own choice, read back: the model is told it holds, so it never "corrects" it
        const r = pick.checked ? { ok: true, changed: false } : await doClick(pick, {});
        return r && r.ok && pick.checked ? Object.assign({}, r, { note: "the choice that matches this answer is ticked; leave the group as it is" }) : r;
      }
      return { ok: false, note: "use click", changed: false };
    }
    const E = T();
    if (!answer && E && typeof E.agentPick === "function" && isCombo(el)) {
      // the brain's own choice: the engine's pick (open, filter, press, verify, close)
      let r = null;
      try { r = await E.agentPick(el, want, {}); } catch (e) { r = null; }
      if (r && r.ok) return pickResult(r, before);
      if (r && r.why === "no-match") return { ok: false, note: "no such option; options: " + (r.options || []).join(", "), changed: fingerprint() !== before };
    }
    if (heard && typeof E.pickHeard === "function") {
      let r = null;
      try { r = await E.pickHeard(el, { text: want, score: E.answerScorer(want) }); } catch (e) { r = null; }
      if (r && r.ok) return { ok: true, note: "", changed: fingerprint() !== before };
      if (r && r.why === "no-match") return { ok: false, note: miss(""), changed: fingerprint() !== before };
    }
    if (E && typeof E.pickCombo === "function" && typeof E.valueScorer === "function") {
      let r = null;
      // The strict scorer: a choice that holds the words plus a qualifier is never picked.
      const score = typeof E.answerScorer === "function" ? E.answerScorer(want) : E.valueScorer(want);
      try { r = await E.pickCombo(el, { text: want, score }); } catch (e) { r = null; }
      if (r && r.ok) return { ok: true, note: "", changed: fingerprint() !== before };
      // "answered" means the engine will not touch a widget that already has a value; the
      // model asked for a change, so fall through to the plain path.
    }
    // The plain path: open it, wait for the menu, click the matching option.
    try { if (el.focus) el.focus({ preventScroll: true }); } catch (e) { /* fine */ }
    if (attrOf(el, "aria-expanded") !== "true") {
      fire(el, "pointerdown", { button: 0 }); fire(el, "mousedown", { button: 0 });
      fire(el, "pointerup", { button: 0 }); fire(el, "mouseup", { button: 0 });
      if (typeof el.click === "function") el.click(); else fire(el, "click", { button: 0 });
    }
    // The box's own list (aria-controls / aria-owns), polled up to 2 s for a list that renders
    // late; another question's open list is never read as this one's (a decoy listbox).
    let opts = await waitOptions(el, 2000);
    if (!opts.length && tagOf(el) === "INPUT") {
      // A type-to-search box shows options only after typing. Type the option text (it is
      // the site's option, not the person's data), then look again.
      setValue(el, want);
      opts = await waitOptions(el, 2000);
    }
    const hit = choiceFor(opts, want, (o) => o.textContent);
    if (!hit) {
      fire(el, "keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27 });
      if (answer && tagOf(el) === "INPUT" && String(el.value || "") === want) setValue(el, "");   // no stray filter text
      return { ok: false, note: opts.length ? miss(optionList(opts)) : "no options shown", changed: false };
    }
    try { if (hit.scrollIntoView) hit.scrollIntoView({ block: "nearest" }); } catch (e) { /* fine */ }
    fire(hit, "mouseover"); fire(hit, "mousemove");
    fire(hit, "pointerdown", { button: 0 }); fire(hit, "mousedown", { button: 0 });
    fire(hit, "pointerup", { button: 0 }); fire(hit, "mouseup", { button: 0 });
    if (typeof hit.click === "function") hit.click(); else fire(hit, "click", { button: 0 });
    // Read the choice back: the box (or its control) now shows the option's words.
    const said = cleanText(hit.textContent);
    for (let i = 0; i < 10; i++) {
      await sleep(150);
      if (comboShows(el, said)) return { ok: true, note: "", changed: fingerprint() !== before };
    }
    return { ok: false, note: "picked \"" + said.slice(0, 40) + "\" but the box does not show it; options: " + optionList(opts),
             changed: fingerprint() !== before };
  }
  // (2026-11-18) A click on an option of an open list (role=option, a react-select's option):
  // pressed the way the engine's pick presses it (mouseover, then pointer and mouse down and up
  // and click on the option itself) and read back from its box. null when the option belongs to
  // no combobox the engine knows: the caller then clicks it the plain way.
  async function pickOption(el) {
    const E = T();
    if (!E || typeof E.agentClickOption !== "function") return null;
    const before = fingerprint();
    let r = null;
    try { r = await E.agentClickOption(el); } catch (e) { r = null; }
    if (!r) return null;
    if (r.ok) return { ok: true, note: "picked", picked: String(r.value || "").slice(0, 80), changed: fingerprint() !== before };
    return { ok: false, note: "the option was pressed but its box does not show it; use select with the option's words", changed: fingerprint() !== before };
  }
  // Every choice of a combobox, closed or open: the engine opens it, reads it and closes it again.
  async function listOptions(index) {
    const el = element(index);
    const E = T();
    if (!el || !isCombo(el) || !E || typeof E.agentOptions !== "function") return null;
    let r = null;
    try { r = await E.agentOptions(el); } catch (e) { r = null; }
    if (!r || !Array.isArray(r.options)) return null;
    return { options: r.options.map((o) => cleanText(o).slice(0, 120)).filter((o) => o && !isPlaceholder(o)), partial: !!r.partial };
  }
  // The options of THIS box's popup: the list its aria-controls / aria-owns names when it has
  // one, else every visible option (one popup open at a time is the usual case). Disabled
  // options are never offered (visibleOptions). Polled until some show or ``ms`` runs out.
  function ownOptions(el, anyList) {
    const all = visibleOptions();
    const ids = String(attrOf(el, "aria-controls") || attrOf(el, "aria-owns") || "").split(/\s+/).filter(Boolean);
    const lists = ids.map((id) => byId(el, id)).filter(Boolean);
    if (!ids.length || (!lists.length && anyList)) return all;
    return all.filter((o) => lists.some((l) => l === o || composedContains(l, o)));
  }
  async function waitOptions(el, ms) {
    const until = Date.now() + ms;
    let opts = ownOptions(el, false);
    while (!opts.length && Date.now() < until) { await sleep(100); opts = ownOptions(el, false); }
    // The list it names never appeared (a stale aria-controls): the options on screen, as before.
    return opts.length ? opts : ownOptions(el, true);
  }
  function comboShows(el, said) {
    const want = norm(said);
    if (!want) return true;
    const E = T();
    let v = "";
    try { v = E && typeof E.comboValue === "function" ? String(E.comboValue(el) || "") : ""; } catch (e) { v = ""; }
    if (!v) v = String(el.value || "");
    // The value, the control's own words (a Workday button shows its choice), and its field box
    // (react-select shows the choice beside the input).
    const box = (el.closest && el.closest("[class*='select'], [class*='combobox'], [class*='dropdown'], [role='combobox']"))
      || el.parentElement;
    const shown = norm(v) + " " + norm(el.innerText || el.textContent || "") + " " + norm(box ? box.innerText || "" : "");
    return shown.includes(want) || (want.length > 30 && shown.includes(want.slice(0, 30)));
  }

  function scrollableAncestor(el) {
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement || (n.parentNode && n.parentNode.host)) {
      const cs = styleOf(n);
      if (cs && /(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 4) return n;
    }
    return null;
  }
  async function doScroll(direction) {
    const sign = /^(up|top)$/i.test(String(direction || "")) ? -1 : 1;
    const step = Math.round((window.innerHeight || 800) * 0.8) * sign;
    const active = document.activeElement;
    const box = active && active !== document.body ? scrollableAncestor(active) : null;
    const y0 = box ? box.scrollTop : (window.scrollY || 0);
    if (box) box.scrollBy({ top: step, behavior: "auto" }); else window.scrollBy({ top: step, behavior: "auto" });
    await sleep(120);
    const y1 = box ? box.scrollTop : (window.scrollY || 0);
    return { ok: true, note: y0 === y1 ? "already at the " + (sign < 0 ? "top" : "bottom") : "", changed: false };
  }

  // What an element belongs to when it is not the application: "chat" | "signup" | "" (autofill_core
  // notApplication; a plain side box such as the site's search is the view's own business).
  function widgetOf(el, cheap) {
    const E = T();
    let w = "";
    // the view marks chats only (read from the elements' own names, cheap on every line); an action
    // is checked in full (a sign-up's group is read from its words)
    try { w = !E ? "" : cheap ? (E.chatWidget && E.chatWidget(el) ? "chat" : "") : E.notApplication ? String(E.notApplication(el) || "") : ""; }
    catch (e) { w = ""; }
    return w === "chat" || w === "signup" ? w : "";
  }
  const CLOSE_WORDS = /^(close|close (chat|chatbot|window|dialog)|minimi[sz]e|dismiss|hide|no,? thanks|not now|end chat|\u00d7|x)\b/i;
  function closeControl(el) {
    const words = cleanText(textOf(el) || "");
    return CLOSE_WORDS.test(words) || /\b(close|minimi[sz]e|dismiss)\b/i.test(attrOf(el, "aria-label") || "");
  }
  const WIDGET_NOTE = {
    chat: "refused: that is the site's chat or chatbot, never the application. Leave it (close it only if it covers the page) and use the page's own form; if the chat is the only way to apply, report blocked needs-person",
    signup: "refused: that is a talent community, newsletter or job alert sign-up, never the application. Leave it and use the application form",
  };
  async function act(action) {
    action = action || {};
    const op = String(action.op || "").toLowerCase();
    if (op === "scroll") return doScroll(action.direction || action.text || "down");
    if (op === "wait") {
      const before = fingerprint();
      const s = Math.min(5, Math.max(0, Number(action.seconds != null ? action.seconds : action.text) || 1));
      await sleep(s * 1000);
      return { ok: true, note: "", changed: fingerprint() !== before };
    }
    const el = element(action.index);
    if (!el) return { ok: false, note: "no such index", changed: false };
    if (!el.isConnected) return { ok: false, note: "element gone", changed: false };
    // (2026-12-24, University of Miami on Phenom: the run opened the recruiting chatbot, pressed
    // "I'm interested" and typed the person's first name there) a chat, a chatbot, a talent
    // community or newsletter sign-up is never the application: nothing in one is pressed, typed
    // into or picked, only its own Close when it covers the page
    const away = widgetOf(el);
    if (away && !(op === "click" && closeControl(el))) {
      return { ok: false, note: WIDGET_NOTE[away] || WIDGET_NOTE.chat, changed: false, widget: away };
    }
    try {
      if (op === "click") return await doClick(el, { force: !!action.force, plain: !!action.plain, held: !!action.held });
      if (op === "type") return await doType(el, action.text, { answer: !!action.answer, plain: !!action.plain });
      if (op === "pick_option") return await pickOption(el);
      if (op === "select") return await doSelect(el, action.option != null ? action.option : action.text, { answer: !!action.answer });
      if (op === "upload") return { ok: false, note: "upload is done by the shell", changed: false };
    } catch (e) {
      return { ok: false, note: "failed: " + String(e && e.message || e).slice(0, 80), changed: false };
    }
    return { ok: false, note: "unknown op", changed: false };
  }

  // ------------------------------------------------------------------ submit
  // The visible submit-like button, for the shell's Send path (section 6): a button whose
  // own text says Submit, else a type=submit inside a form that holds real fields (not the
  // site's search). Returns its index in the current refs, appending it when the last view
  // did not list it (cut by the cap, or never viewed), or null.
  function submitButton() {
    const refs = window.__tailorAgentRefs || [];
    const cands = [];
    const roots = [document];
    for (const h of Array.from(document.querySelectorAll("*")).filter((e) => e.shadowRoot)) roots.push(h.shadowRoot);
    for (const r of roots) for (const el of Array.from(r.querySelectorAll("button, input[type='submit'], input[type='button'], [role='button'], a"))) {
      if (selfHidden(el) || !boxShown(el) || isDisabled(el)) continue;
      let hiddenUp = false;
      for (let p = el.parentElement; p && !hiddenUp; p = p.parentElement) if (selfHidden(p)) hiddenUp = true;
      if (hiddenUp) continue;
      if (submitLike(el)) { cands.push({ el, score: 2 }); continue; }
      const isSubmitType = (tagOf(el) === "BUTTON" && String(el.type || "submit").toLowerCase() === "submit")
                        || (tagOf(el) === "INPUT" && String(el.type || "").toLowerCase() === "submit");
      if (!isSubmitType) continue;
      const form = el.form || (el.closest && el.closest("form"));
      if (!form) continue;
      if (/search/i.test([form.getAttribute("action"), form.getAttribute("role"), form.id, String(form.className || "")].filter(Boolean).join(" "))) continue;
      const fields = Array.from(form.querySelectorAll("input, select, textarea")).filter((f) => String(f.type || "").toLowerCase() !== "hidden");
      if (fields.length) cands.push({ el, score: 1 });
    }
    if (!cands.length) return null;
    cands.sort((a, b) => b.score - a.score);
    const el = cands[0].el;
    let i = refs.indexOf(el);
    if (i < 0) { refs.push(el); window.__tailorAgentRefs = refs; i = refs.length - 1; }
    return _base + i;
  }

  function rect(index) {
    const el = element(index);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }


  // ------------------------------------------------------------------ read-only tools
  // What the model may ask for when the view is not enough (docs/apply-agent.md section 12):
  // more of a long page, where a label is, one element's state and the error next to it, the
  // page's errors, whether something has appeared, and the page's shape (a skeleton?). Every
  // answer is text about the page, never a typed value: a filled text box reads "(filled)".
  const lineIndex = (s) => { const m = /^\*?\[(\d+)\]/.exec(String(s || "")); return m ? Number(m[1]) : 0; };
  function readPage(fromIndex, maxChars) {
    const from = Number(fromIndex) || 0;
    const cap = Math.max(1000, Math.min(8000, Number(maxChars) || 6000));
    let start = 0;
    if (from > 0) {
      start = _lastLines.findIndex((l) => l.kind === "el" && lineIndex(l.s) >= from);
      if (start < 0) return { text: "", more: 0, next: 0 };
    }
    const out = [];
    let size = 0, i = start;
    for (; i < _lastLines.length; i++) {
      const s = _lastLines[i].s;
      if (size + s.length + 1 > cap) break;
      out.push(s); size += s.length + 1;
    }
    const rest = _lastLines.slice(i);
    const more = rest.filter((l) => l.kind === "el").length;
    const nextEl = rest.find((l) => l.kind === "el");
    return { text: out.join("\n"), more, next: nextEl ? lineIndex(nextEl.s) : 0 };
  }
  function find(text) {
    const w = norm(text);
    if (!w) return { lines: [] };
    const hits = [];
    let lastEl = "";
    for (const l of _lastLines) {
      if (l.kind === "el") lastEl = l.s;
      if (norm(l.s).includes(w)) hits.push(l.kind === "el" ? l.s : l.s + (lastEl ? "  (after " + lastEl.slice(0, 60) + ")" : ""));
      if (hits.length >= 12) break;
    }
    if (!hits.length) {
      const body = cleanText(document.body ? document.body.innerText : "");
      const at = norm(body).indexOf(w);
      if (at >= 0) hits.push("text: " + body.slice(Math.max(0, at - 80), at + w.length + 80));
    }
    return { lines: hits.map((s) => s.slice(0, 300)) };
  }
  function nearText(el) {
    const at = _lastLines.findIndex((l) => l.el === el);
    if (at < 0) return { before: "", after: "", errors: [] };
    let before = "", after = "";
    const errors = [];
    for (let i = at - 1; i >= 0 && i >= at - 4; i--) { if (_lastLines[i].kind === "text") { if (/^Error: /.test(_lastLines[i].s)) errors.push(_lastLines[i].s); else if (!before) before = _lastLines[i].s; } }
    for (let i = at + 1; i < _lastLines.length && i <= at + 4; i++) { if (_lastLines[i].kind === "text") { if (/^Error: /.test(_lastLines[i].s)) errors.push(_lastLines[i].s); else if (!after) after = _lastLines[i].s; } }
    return { before: before.slice(0, 160), after: after.slice(0, 160), errors: errors.map((s) => s.slice(0, 200)) };
  }
  function inspect(index) {
    const el = element(index);
    if (!el) return null;
    const kind = kindOf(el) || tagOf(el).toLowerCase();
    const attrs = {};
    for (const a of ["type", "name", "id", "role", "aria-label", "aria-required", "aria-invalid", "aria-expanded", "aria-haspopup",
                     "aria-autocomplete", "autocomplete", "placeholder", "data-automation-id", "maxlength", "pattern", "inputmode", "href"]) {
      const v = attrOf(el, a);
      if (v != null && v !== "") attrs[a] = String(v).slice(0, 80);
    }
    const label = labelOf(el);
    const o = { index: Number(index), tag: tagOf(el).toLowerCase(), kind, label, attrs,
                required: isRequired(el), disabled: isDisabled(el) || !!el.readOnly,
                visible: !selfHidden(el) && boxShown(el, isToggleInput(el)), covered: !!covered(el), connected: !!el.isConnected };
    if (tagOf(el) === "SELECT") { o.value = selectValue(el); o.options = Array.from(el.options || []).length; }
    else if (kind === "combobox") o.value = comboValue(el) ? "(filled)" : "";
    else if (isToggleInput(el) || /^(checkbox|radio|switch)$/.test(norm(attrOf(el, "role")))) o.checked = tagOf(el) === "INPUT" ? !!el.checked : attrOf(el, "aria-checked") === "true";
    else if (isFileInput(el)) o.file = el.files && el.files.length ? "chosen" : "none";
    else if ("value" in el && tagOf(el) !== "BUTTON") o.value = String(el.value || "") !== "" ? "(filled)" : "";
    else o.text = textOf(el).slice(0, 120);
    const near = nearText(el);
    o.errors = describedErrors(el).map((n) => cleanText(n.textContent).slice(0, 160)).concat(near.errors);
    o.before = near.before; o.after = near.after;
    return o;
  }
  function readErrors() {
    const out = [];
    const add = (t) => { t = cleanText(t).slice(0, 240); if (t && !out.includes(t)) out.push(t); };
    for (const l of _lastLines) if (l.kind === "text" && /^Error: /.test(l.s)) add(l.s.replace(/^Error: "?|"$/g, ""));
    for (const el of deepAll("[role='alert'], [aria-invalid='true'], [class*='error' i], [id*='error' i]")) {
      if (selfHidden(el) || !boxShown(el, true)) continue;
      if (attrOf(el, "aria-invalid") === "true") { for (const n of describedErrors(el)) if (!announcement(n)) add(n.textContent); continue; }
      if (!errorBlock(el)) continue;
      const t = cleanText(el.innerText != null ? el.innerText : el.textContent);
      if (t && t.length < 400) add(t);
      if (out.length >= 15) break;
    }
    return out.slice(0, 15);
  }
  // A file box whose own area already lists an attached file (Workday and others empty the
  // input once the upload lands and show the file as a row with a Delete / Remove button). The
  // box is then answered: holding Next for it kept a finished page from moving on (2026-11-17,
  // a Workday "My Experience" page with the resume from an earlier run still attached).
  function fileShownAttached(el) {
    let box = el.parentElement;
    for (let i = 0; box && i < 6; i++, box = box.parentElement) {
      let inputs = 0;
      try { inputs = box.querySelectorAll("input[type='file']").length; } catch (e) { return false; }
      if (inputs > 1) return false;                       // grew past this box into its neighbours
      let rows = [];
      try { rows = Array.from(box.querySelectorAll("[data-automation-id^='file-upload-item'], [data-automation-id='file-upload-successful'], button, [role='button']")); }
      catch (e) { return false; }
      for (const r of rows) {
        const id = attrOf(r, "data-automation-id") || "";
        if (/^file-upload-(item|successful)/.test(id)) return true;
        const t = norm(attrOf(r, "aria-label") || r.textContent || "");
        if (/^(delete|remove)\b/.test(t)) return true;
      }
    }
    return false;
  }
  // Before a page-changing click: the required fields still empty and the errors shown, so the
  // shell can hold the click once and say so instead of letting the site refuse it.
  function pageCheck() {
    const empty = [];
    const seen = new Set();
    for (const l of _lastLines) {
      const el = l.kind === "el" ? l.el : null;
      if (!el || !el.isConnected) continue;
      const kind = kindOf(el);
      if (kind === "radio" || kind === "checkbox") {
        // A required choice group (or a single required box): empty while nothing in it is on.
        if (isDisabled(el) || !isRequired(el) || honeypotField(el)) continue;
        const on = kind === "radio" ? groupAnswered(el) : (boxGroupAnswered(el) ?? toggleOn(el));
        if (on) continue;
        // (2026-12-24, Smarsh: the stop line read "answer 'Yes'") a group with no legend is named by
        // its question above the choices (groupLabel), never by one choice's own word
        // (2026-12-24, PayPal) a box beside boxes of other names is a question of its own: its own
        // words, unless its group holds it alone (a legend asking about that one box)
        const g = groupOf(el);
        const own = kind === "checkbox" && !boxChoiceGroup(el) && g && g.querySelectorAll("input:not([type=hidden]), select, textarea, [role='checkbox'], [role='combobox']").length > 1;
        let gq = own ? "" : choiceGroupQuestion(el, "radio");
        if (gq) gq = sectionFollowUp(el, gq) || gq;
        const lab = clip((own ? cleanLabel(tagOf(el) === "INPUT" ? ownLabel(el) : "") : gq) || cleanLabel(labelOf(el)), 80) || kind;
        if (!seen.has(lab)) { seen.add(lab); empty.push(lab); }
        continue;
      }
      if (!kind || !/^(input|textarea|select|combobox|file)$/.test(kind)) continue;
      if (kind === "input" && !TEXT_TYPES.has(String(el.type || "text").toLowerCase())) continue;
      if (isDisabled(el) || !isRequired(el) || isSiteSearch(el) || honeypotField(el)) continue;
      if (selfHidden(el) && !isFileInput(el)) continue;
      let filled;
      if (kind === "select") { const v = selectValue(el); filled = !!v && !isPlaceholder(v); }
      else if (kind === "combobox") filled = !!comboValue(el);
      else if (kind === "file") filled = !!(el.files && el.files.length) || fileShownAttached(el);
      else filled = String(el.value != null ? el.value : el.textContent || "") !== "";
      if (filled) continue;
      const lab = clip(cleanLabel(labelOf(el)), 80) || kind;
      if (!seen.has(lab)) { seen.add(lab); empty.push(lab); }
    }
    return { required_empty: empty.slice(0, 12), errors: readErrors().slice(0, 6) };
  }
  // Has a text or a selector appeared (visible)? The shell polls this for wait_for.
  function has(what) {
    what = what || {};
    if (what.selector) {
      try { for (const r of deepRoots()) { const el = r.querySelector(what.selector); if (el && !selfHidden(el) && boxShown(el, true)) return true; } }
      catch (e) { /* not a selector */ }
    }
    if (what.text) {
      const w = norm(what.text);
      if (w && norm(document.body ? document.body.innerText : "").includes(w)) return true;
    }
    return false;
  }
  // The page's shape for the shell's hang detection: how many fields and buttons are on
  // screen, whether a loading skeleton is showing, and how many words there are.
  function pageShape() {
    let fields = 0, buttons = 0;
    for (const el of deepAll("input, select, textarea, [role='combobox'], button, a[href], [role='button'], [role='link']")) {
      if (selfHidden(el) || !boxShown(el, isToggleInput(el)) || honeypotField(el)) continue;
      const k = kindOf(el);
      if (/^(input|textarea|select|combobox|checkbox|radio|file)$/.test(k || "")) {
        if (!isSiteSearch(el) && !(k === "input" && /^(hidden|submit|button|image|reset)$/.test(String(el.type || "").toLowerCase()))) fields++;
      } else if (k) buttons++;
    }
    let skeleton = false;
    try {
      skeleton = !!document.querySelector("[aria-busy='true'], [class*='skeleton' i], [data-automation-id='loadingIndicator'], [role='progressbar'], [class*='placeholder-glow' i]");
    } catch (e) { skeleton = false; }
    const text = cleanText(document.body ? document.body.innerText : "");
    if (!skeleton && /(^|\s)loading(\.{3}|…)?(\s|$)/i.test(text.slice(0, 400)) && fields === 0) skeleton = true;
    return { fields, buttons, skeleton, words: text ? text.split(/\s+/).length : 0 };
  }

  // ------------------------------------------------------------------ choices for an ask
  // When the agent asks the person a question, it offers the page's own choices. A native
  // <select> has them all in the element (selectOptions; the view prints only four). A custom
  // dropdown shows them only while open, so the shell marks what is already on screen
  // (markPopups), opens the control with a real click, reads the popup THAT click opened
  // (popupOptions), and closes it again (popupOpen / closePopup), sending Escape only while it
  // is really open: an Escape that reaches a closed control can close the dialog holding the form.
  const NOT_AN_OPTION = /^(no options|no results|no matches|nothing found|loading|searching|type to search|start typing)/;
  const NOT_OPTION_ROLES = /^(alert|status|presentation|none|group|separator|heading)$/;
  const BOX_SEL = "[role='listbox'], [role='menu'], ul, [class*='menu'], [class*='listbox'], [class*='dropdown'], [class*='options']";
  const MAX_CHOICES = 60;
  let _mark = null;                    // { index, seen }: what was on screen before the shell's click
  let _lastPopup = null;               // { index, box }: the popup popupOptions last read

  // The document, every open shadow root and same-origin frame under it, nested.
  function deepRoots() {
    const out = [], seen = new Set();
    const visit = (root, depth) => {
      if (!root || seen.has(root) || depth > 8) return;
      seen.add(root); out.push(root);
      let all = [];
      try { all = Array.from(root.querySelectorAll("*")); } catch (e) { all = []; }
      for (const h of all) {
        if (h.shadowRoot) visit(h.shadowRoot, depth + 1);
        if ((tagOf(h) === "IFRAME" || tagOf(h) === "FRAME") && !captchaFrame(h)) { const d = frameDoc(h); if (d) visit(d, depth + 1); }
      }
    };
    visit(document, 0);
    return out;
  }
  function deepAll(sel) {
    const out = [];
    for (const r of deepRoots()) { try { out.push(...Array.from(r.querySelectorAll(sel))); } catch (e) { /* a bad root */ } }
    return out;
  }
  // Really on screen: its own box, and no ancestor hidden, invisible or faded out (a closed list
  // is often kept in the page with visibility hidden or opacity 0).
  function onScreen(el) {
    if (!el || !el.isConnected || selfHidden(el) || !boxShown(el)) return false;
    for (let n = el.parentNode, i = 0; n && i < 40; i++) {
      if (n.nodeType === 11) { n = n.host; continue; }      // a shadow root: on to its host
      if (n.nodeType !== 1) break;
      if (n.hidden || attrOf(n, "aria-hidden") === "true") return false;
      const cs = styleOf(n);
      if (cs && (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0")) return false;
      if (cs && /hidden|clip/.test(cs.overflowX + " " + cs.overflowY)) {   // a list collapsed to 0 high
        const r = n.getBoundingClientRect();
        if (r.height < 1 || r.width < 1) return false;
      }
      n = n.parentNode;
    }
    return true;
  }
  const choiceText = (o) => cleanText(o.textContent || attrOf(o, "aria-label") || "").slice(0, 120);
  // A real choice: on screen, enabled, not a status row ("No results found", "Loading...") or a
  // group header, and not the "Select..." prompt.
  function isChoice(o) {
    if (!onScreen(o) || attrOf(o, "aria-disabled") === "true") return false;
    if (NOT_OPTION_ROLES.test(norm(attrOf(o, "role")))) return false;
    const t = choiceText(o);
    return !!t && !NOT_AN_OPTION.test(norm(t)) && !isPlaceholder(t);
  }
  function innermost(list) { return list.filter((o) => !list.some((p) => p !== o && o.contains(p))); }
  function choicesIn(box) {
    let opts = [];
    try { opts = Array.from(box.querySelectorAll(OPTION_SEL)); } catch (e) { opts = []; }
    if (!opts.length) { try { opts = Array.from(box.querySelectorAll("li")); } catch (e) { opts = []; } }
    return innermost(opts).filter(isChoice);
  }
  function busyBox(box) {
    if (!box) return false;
    if (attrOf(box, "aria-busy") === "true" || /^(loading|searching)/.test(norm(box.textContent))) return true;
    let marks = [];
    try { marks = Array.from(box.querySelectorAll("[aria-busy='true'], [class*='loading']")); } catch (e) { marks = []; }
    return marks.some(onScreen);
  }
  function otherControl(node, el) {
    let found = [];
    try { found = Array.from(node.querySelectorAll(COMBO_SEL + ", select")); } catch (e) { found = []; }
    return found.some((o) => o !== el && !o.contains(el) && !el.contains(o));
  }
  const popupRole = (b) => /^(listbox|menu)$/.test(norm(attrOf(b, "role")));
  // Did this box appear with the shell's click? Without a mark (a direct call), only a box that
  // says it is a list (role=listbox/menu, or real option elements) counts.
  function appeared(b, index) {
    if (_mark && _mark.index === index) return !_mark.seen.has(b);
    try { return popupRole(b) || !!b.querySelector(OPTION_SEL); } catch (e) { return false; }
  }

  // The popup of THIS control, never another one's, an inline list elsewhere, or the site's nav:
  // 1. the list the control names (aria-controls / aria-owns, on it or on an input inside it);
  // 2. a list in the control's own field box, one that came up with the click (react-select's
  //    menu sits beside the control; a hand-rolled list is a sibling shown on click);
  // 3. a list that came up with the click anywhere (a portal at the end of <body>: Workday),
  //    the newest. Nothing else: no page-wide scan.
  // The ids a control names as its popup (aria-controls / aria-owns, on it or an input inside it).
  function namedIds(c) {
    const out = [];
    const named = [c].concat(c.querySelectorAll ? Array.from(c.querySelectorAll("[aria-controls], [aria-owns]")) : []);
    for (const n of named) for (const a of ["aria-controls", "aria-owns"]) {
      for (const id of String(attrOf(n, a) || "").split(/\s+/)) if (id) out.push(id);
    }
    return out;
  }
  // A list ANOTHER control names is that control's, never this one's. Phenom (careers.
  // lamresearch.com) keeps a dropdown open through Escape and blur, so the next control's read
  // once took the open Gender list as Ethnicity's choices (2026-10-30).
  function ownedByOther(box, el) {
    const ids = new Set();
    for (let n = box, i = 0; n && n.nodeType === 1 && i < 4; n = n.parentElement, i++) if (n.id) ids.add(n.id);
    if (!ids.size) return false;
    for (const o of deepAll(COMBO_SEL)) {
      if (o === el || composedContains(o, el) || composedContains(el, o)) continue;
      if (namedIds(o).some((id) => ids.has(id))) return true;
    }
    return false;
  }
  function popupBox(el, index) {
    const named = [el].concat(el.querySelectorAll ? Array.from(el.querySelectorAll("[aria-controls], [aria-owns]")) : []);
    for (const n of named) {
      for (const a of ["aria-controls", "aria-owns"]) {
        for (const id of String(attrOf(n, a) || "").split(/\s+/).filter(Boolean)) {
          const box = byId(n, id);
          if (box && box !== el && choicesIn(box).length) return box;
        }
      }
    }
    let node = el;
    for (let i = 0; i < 6 && node.parentElement; i++) {
      node = node.parentElement;
      if (otherControl(node, el)) break;
      let boxes = [];
      try { boxes = Array.from(node.querySelectorAll(BOX_SEL)); } catch (e) { boxes = []; }
      boxes = boxes.filter((b) => b !== el && !b.contains(el) && (!el.contains(b) || popupRole(b))
                                  && !errorBlock(b) && appeared(b, index) && choicesIn(b).length && !ownedByOther(b, el));
      if (boxes.length) {
        // The list itself, not a wrapper around it: the innermost box holding the same choices.
        const n0 = (b) => choicesIn(b).length;
        const inner = boxes.filter((b) => !boxes.some((c) => c !== b && b.contains(c) && n0(c) === n0(b)));
        return inner[0] || boxes[0];
      }
    }
    // (2026-12-02, U.S. Bank's Workday) a prompt's list is the popup tied to ITS OWN widget
    // (data-associated-widget = its multiselect's id); never another field's (the phone's country
    // code prompt, or a field's list of chosen pills)
    {
      const ms = el.closest && el.closest("[data-uxi-widget-type='multiselect'], [data-automation-id='multiSelectContainer']");
      const id = ms && ms.id;
      if (id) {
        const own = deepAll("[data-associated-widget]").filter((w) => attrOf(w, "data-associated-widget") === id && onScreen(w));
        for (const w of own) { const lb = w.querySelector("[role='listbox']") || w; if (choicesIn(lb).length) return lb; }
      }
    }
    if (!_mark || _mark.index !== index) return null;
    const seen = _mark.seen;
    const fieldOf = (n) => (n && n.closest ? n.closest("[data-automation-id^='formField']") : null);
    const otherField = (b) => { const a = fieldOf(b), mine = fieldOf(el); return !!(a && mine && a !== mine)
      || !!(b && b.closest && b.closest("[data-automation-id='selectedItemList']")); };
    const listOf = (o) => (o.closest && o.closest("[role='listbox'], [role='menu'], [role='tree'], ul, [data-automation-id='popup']")) || o.parentElement;
    const fresh = innermost(deepAll(OPTION_SEL).filter((o) => !seen.has(o) && !el.contains(o) && isChoice(o)))
      .filter((o) => { const lb = listOf(o); return !(lb && (seen.has(lb) || ownedByOther(lb, el) || otherField(lb))); });
    if (fresh.length) return listOf(fresh[fresh.length - 1]);
    const lbs = deepAll("[role='listbox'], [role='menu']").filter((b) => !seen.has(b) && !b.contains(el) && choicesIn(b).length
                                                                       && !ownedByOther(b, el) && !otherField(b));
    return lbs.length ? lbs[lbs.length - 1] : null;
  }

  // A popup of this control that is still loading its choices ("Loading...", aria-busy).
  function busyPopup(el, index) {
    const named = [el].concat(el.querySelectorAll ? Array.from(el.querySelectorAll("[aria-controls], [aria-owns]")) : []);
    for (const n of named) {
      for (const a of ["aria-controls", "aria-owns"]) {
        for (const id of String(attrOf(n, a) || "").split(/\s+/).filter(Boolean)) {
          const box = byId(n, id);
          if (box && onScreen(box) && busyBox(box)) return true;
        }
      }
    }
    if (!_mark || _mark.index !== index) return false;
    return deepAll("[role='listbox'], [role='menu']").some((b) => !_mark.seen.has(b) && onScreen(b) && busyBox(b));
  }

  // Before the shell's click: what is on screen now, so the popup the click opens is told apart.
  // markPopups(index, false) clears it (the control was open already and is not clicked).
  function markPopups(index, on) {
    if (on === false) { _mark = null; return true; }
    _mark = { index: Number(index), seen: new WeakSet(deepAll(OPTION_SEL + ", " + BOX_SEL).filter(onScreen)) };
    return true;
  }
  // {options, partial, open, busy}: the choices the control's open popup shows (the site's own
  // words, at most 60), partial when there are more than that or the list renders only a window
  // of a longer one (aria-setsize), busy while it says Loading.
  function popupOptions(index) {
    const res = { options: [], partial: false, open: false, busy: false };
    const el = element(index);
    if (!el || !el.isConnected) return res;
    const box = popupBox(el, Number(index));
    if (!box) {
      res.open = attrOf(el, "aria-expanded") === "true";
      res.busy = attrOf(el, "aria-busy") === "true" || busyPopup(el, Number(index));
      return res;
    }
    _lastPopup = { index: Number(index), box };
    res.open = true;
    const all = choicesIn(box);
    const texts = [];
    for (const o of all) { const t = choiceText(o); if (t && !texts.includes(t)) texts.push(t); }
    res.options = texts.slice(0, MAX_CHOICES);
    const size = Math.max(0, ...all.map((o) => Number(attrOf(o, "aria-setsize")) || 0));
    res.partial = texts.length > res.options.length || size > texts.length;
    res.busy = !res.options.length && busyBox(box);
    return res;
  }
  // Is the control's popup open now (it says so, or the popup last read is still showing)?
  function popupOpen(index) {
    const el = element(index);
    if (!el || !el.isConnected) return false;
    if (attrOf(el, "aria-expanded") === "true") return true;
    try { if (el.querySelector && el.querySelector("[aria-expanded='true']")) return true; } catch (e) { /* fine */ }
    const last = _lastPopup && _lastPopup.index === Number(index) ? _lastPopup.box : null;
    return !!(last && last.isConnected && choicesIn(last).length);
  }
  // Close a popup that is still open. how "escape": ONE Escape, to the focused part of the
  // control or the control itself, never to both (used when the shell could not press a real
  // one). Otherwise the widget ignored a real Escape: a toggle button closes on a second click,
  // anything else on blur, never more Escapes. Nothing at all when it is closed already.
  // Returns whether it is closed now.
  function closePopup(index, how) {
    const el = element(index);
    if (!el || !el.isConnected || !popupOpen(index)) return true;
    const doc = el.ownerDocument || document;
    const active = doc.activeElement;
    if (how === "escape") {
      const t = active && (active === el || composedContains(el, active)) ? active : el;
      fire(t, "keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27 });
      fire(t, "keyup", { key: "Escape", code: "Escape", keyCode: 27, which: 27 });
    } else if (how === "outside") {
      pressOutside(el, Number(index));
    } else if (tagOf(el) === "BUTTON" || (attrOf(el, "aria-haspopup") && tagOf(el) !== "INPUT")) {
      try { el.click(); } catch (e) { /* fine */ }
    } else {
      try { if (active && active !== doc.body && active.blur) active.blur(); if (el.blur) el.blur(); } catch (e) { /* fine */ }
    }
    return !popupOpen(index);
  }
  // A press just outside the dropdown, the way a person clicks away: a widget that ignores Escape
  // and blur (Phenom's select stays open through both, and its open list covers the next field)
  // closes on a mousedown outside itself. The press lands on the parent of the smallest box that
  // holds the control and its list, so it stays inside the form (and inside a dialog holding the
  // form), never on the page itself; for a list portalled away, three levels above the control.
  // Plain mouse events, no click: nothing there acts on them.
  function outsideTarget(el, box) {
    const doc = el.ownerDocument || document;
    const top = (n) => !n || n === doc.body || n === doc.documentElement;
    let r = null;
    if (box && box.isConnected) { r = el; while (r && !composedContains(r, box)) r = r.parentElement; }
    if (r && !top(r) && !top(r.parentElement)) return r.parentElement;
    let t = el;
    for (let i = 0; i < 3 && !top(t.parentElement); i++) t = t.parentElement;
    return t === el ? null : t;
  }
  function pressOutside(el, index) {
    let box = null;
    try { box = popupBox(el, index); } catch (e) { box = null; }
    if (!box && _lastPopup && _lastPopup.index === index) box = _lastPopup.box;
    const t = outsideTarget(el, box);
    if (!t) return false;
    for (const ty of ["pointerdown", "mousedown", "pointerup", "mouseup"]) fire(t, ty, { button: 0 });
    return true;
  }
  // Before the shell opens one dropdown: close any OTHER that is still open (it says
  // aria-expanded=true), so its list neither covers this control nor passes for its popup.
  // Returns how many it pressed shut.
  function closeOthers(index) {
    const el = element(index);
    if (!el) return 0;
    let n = 0;
    for (const o of deepAll(COMBO_SEL)) {
      if (o === el || composedContains(o, el) || composedContains(el, o)) continue;
      if (attrOf(o, "aria-expanded") !== "true" || !onScreen(o)) continue;
      const box = namedIds(o).map((id) => byId(o, id)).find((b) => b && onScreen(b)) || null;
      const t = outsideTarget(o, box);
      if (t && !composedContains(t, el)) {
        for (const ty of ["pointerdown", "mousedown", "pointerup", "mouseup"]) fire(t, ty, { button: 0 });
        n++;
      }
    }
    return n;
  }

  // ------------------------------------------------------------------ the shell's own pick
  // A saved self-identification answer goes on the page by the SHELL, never the model
  // (shell-electron/agent.js pickSaved): the shell opens the control with a real click, asks here
  // for the index of the open popup's option with exactly those words, clicks it for real, and
  // asks whether the control now holds it. The words go shell -> page only; nothing here hands
  // them back, and the view goes on printing such a control as (filled).
  function refIndex(el) {
    const refs = window.__tailorAgentRefs || [];
    let i = refs.indexOf(el);
    if (i < 0) { refs.push(el); window.__tailorAgentRefs = refs; i = refs.length - 1; }
    return _base + i;
  }
  function optionIndex(index, text) {
    const el = element(index);
    if (!el || !el.isConnected) return null;
    const box = popupBox(el, Number(index));
    if (!box) return null;
    const want = cleanText(text).slice(0, 120);
    const hits = choicesIn(box).filter((o) => choiceText(o) === want);
    return hits.length === 1 ? refIndex(hits[0]) : null;
  }
  // Does the control now show exactly this choice? (a native select's chosen option, a custom
  // dropdown's shown value, a radio group's checked option)
  function chosenIs(index, text) {
    const el = element(index);
    if (!el || !el.isConnected) return false;
    const want = norm(text);
    if (!want) return false;
    if (tagOf(el) === "SELECT") {
      const o = el.options && el.options[el.selectedIndex];
      return !!o && norm(o.textContent) === want;
    }
    if (isToggleInput(el) || /^(radio|checkbox)$/.test(norm(attrOf(el, "role")))) {
      return (el.checked || attrOf(el, "aria-checked") === "true") && norm(optionLabel(el)) === want;
    }
    const E = T();
    let v = "";
    if (E && typeof E.comboValue === "function") { try { v = E.comboValue(el) || ""; } catch (e) { v = ""; } }
    // the choice in the site's own words when the engine can say it ("No", not "no")
    if (v && E && typeof E.fieldValue === "function") {
      try { const fv = E.fieldValue(el); if (fv && fv.value && norm(fv.value) === v) v = fv.value; } catch (e) { /* keep v */ }
    }
    if (!v) v = tagOf(el) === "INPUT" ? el.value : (el.textContent || "");
    return norm(v) === want;
  }

  // ------------------------------------------------------------------ terms a site requires
  // A notice the site needs the person to accept before it takes the application: a "Data
  // Privacy Agreement" dialog with "I Acknowledge" (Phenom at Lam Research opens one when the
  // resume is attached), a required "I have read and agree to the privacy notice / terms" box, a
  // consent to process the application data, an E-Verify acknowledgement. The shell asks the
  // person (or uses their standing "always" choice), records the acceptance, then clicks the
  // accept button or ticks the box with a real click. Never a marketing opt-in (job alerts, a
  // talent community, texts), never an optional box, never a cookie banner.
  const TERMS_RE = /privacy (notice|policy|statement|agreement)|data (privacy|protection)|terms (and|&) conditions|terms of (use|service)|(agree|accept|consent)\w*\b[^.]{0,40}\bterms\b|consent to (the )?(collect|process|use|stor|transfer|shar)|process(ing)? (of )?(my )?(personal |application )?(data|information)|e-?verify|right to work poster|candidate (privacy|data)|applicant (privacy|data)|\bgdpr\b|\bccpa\b/i;
  const MARKETING_RE = /newsletter|marketing|promotion|special offers?|job alerts?|talent (community|network|pool)|join our|(receive|send me|get|sign me up for) (emails?|e-?mails|texts?|sms|updates|communications|news|alerts)|text messages?|\bsms\b|recruiters? (can|may) contact|contact me (about|for|regarding)|future (job )?opportunit|similar (jobs|roles|positions)|subscribe|profile visible/i;
  const COOKIE_RE = /cookie/i;
  const JOB_RE = /appl(y|ying|ication|icant)|candida|employment|recruit|hiring|e-?verify/i;
  // A control that opens the notice to read and accept it (never the accept itself).
  const OPENER_RE = /\b(read and accept|read & accept|open (the )?(data )?privacy|view and accept|review and accept|accept the (data )?privacy (statement|agreement|policy|notice))\b/i;
  const ACCEPT_RE = /^(yes,? )?(i )?(acknowledge|agree|accept|consent)( (to )?(it|this|the (terms|notice|agreement|policy)))?( (and|&) (continue|proceed))?[.!]?$/i;
  function titleOf(box) {
    const ids = String(attrOf(box, "aria-labelledby") || "").split(/\s+/).filter(Boolean);
    let t = ids.map((id) => { const n = byId(box, id); return n ? cleanText(n.textContent) : ""; }).join(" ").trim();
    if (!t) t = cleanText(attrOf(box, "aria-label") || "");
    if (!t) {
      const h = box.querySelector && box.querySelector("[role='heading'], h1, h2, h3, h4, legend");
      if (h) t = cleanText(h.textContent);
    }
    return t.slice(0, 80);
  }
  // A short name for a notice named inside a box's label: "the privacy notice", "the terms".
  function termsName(text) {
    const s = cleanText(text);
    const m = /((?:job application |candidate |applicant |global )?(?:data )?privacy (?:notice|policy|statement|agreement))|(terms (?:and|&) conditions|terms of (?:use|service))|(e-?verify[^.,;]{0,40}?(?:poster|notice|acknowledg\w*))|((?:data protection|personal data) (?:notice|policy|statement|consent))/i.exec(s);
    if (m) {
      const w = m[0].replace(/\s+/g, " ").trim();
      return w.charAt(0).toUpperCase() + w.slice(1);
    }
    if (/consent to (the )?(collect|process|use|stor|transfer|share)|process(ing)? (of )?(my )?(personal |application )?(data|information)/i.test(s)) return "Consent to process your application data";
    if (/e-?verify/i.test(s)) return "E-Verify acknowledgement";
    return "Terms";
  }
  function buttonsIn(box) {
    let all = [];
    try { all = Array.from(box.querySelectorAll("button, [role='button'], input[type='button'], input[type='submit'], a")); } catch (e) { all = []; }
    return all.filter((b) => onScreen(b) && !isDisabled(b));
  }
  // loose: also a box not marked required, for when the page refused to go on without it (the
  // brain reported needs-consent). A marketing box never counts, loose or not.
  function termsItems(loose) {
    const out = [];
    const seenBoxes = new Set();
    // 1. a dialog that blocks the page until the notice is accepted
    for (const d of deepAll("[role='dialog'], [role='alertdialog'], dialog[open], [aria-modal='true'], [id$=':container']")) {
      if (seenBoxes.has(d) || !onScreen(d)) continue;
      if (Array.from(seenBoxes).some((s) => composedContains(s, d) || composedContains(d, s))) continue;
      const title = titleOf(d);
      const body = cleanText(d.innerText != null ? d.innerText : d.textContent).slice(0, 2000);
      // A cookie banner (even one titled "Privacy Notice") is rule 1's popup, not the application's terms.
      if (COOKIE_RE.test(title + " " + body.slice(0, 600)) && !JOB_RE.test(title + " " + body)) continue;
      if (MARKETING_RE.test(title) || !TERMS_RE.test(title + " " + body)) continue;
      const accept = buttonsIn(d).filter((b) => ACCEPT_RE.test(ownText(b)) && !submitLike(b));
      if (accept.length !== 1) continue;
      seenBoxes.add(d);
      out.push({ kind: "modal", title: title || termsName(body), index: refIndex(accept[0]),
                 button: ownText(accept[0]).slice(0, 40) });
    }
    // 2. a REQUIRED box that accepts a notice (unticked)
    for (const c of deepAll("input[type='checkbox'], [role='checkbox']")) {
      if (c.checked || attrOf(c, "aria-checked") === "true" || isDisabled(c)) continue;
      if (selfHidden(c) || !boxShown(c, true)) continue;
      if (Array.from(seenBoxes).some((s) => composedContains(s, c))) continue;
      const own = cleanText(ownLabel(c) || attrOf(c, "aria-label") || "");
      const raw = (labelFor(c) && labelFor(c).textContent) || (c.closest && c.closest("label") && c.closest("label").textContent) || own;
      const required = isRequired(c) || /[*✱]|\(required\)|\brequired\b/i.test(String(raw || ""));
      if (!own || (!required && !loose)) continue;
      if (MARKETING_RE.test(own) || !TERMS_RE.test(own)) continue;
      out.push({ kind: "checkbox", title: termsName(own), index: refIndex(c), button: "" });
    }
    // 3. (2026-11-19, SAP SuccessFactors at Gainwell) a REQUIRED button or link that OPENS the
    // notice ("Terms of Use: Read and accept the data privacy statement. Required"): the form is
    // refused until its dialog's own Accept is pressed. The shell opens it and presses that
    // Accept under the same consent as a required box. Never a marketing one, never optional
    // (unless loose), never one inside a dialog (that is kind 1).
    if (!out.some((x) => x.kind === "modal")) {
      for (const b of deepAll("button, [role='button'], a")) {
        if (isDisabled(b) || !onScreen(b)) continue;
        if (b.closest && b.closest("[role='dialog'], [role='alertdialog'], dialog, [aria-modal='true']")) continue;
        const words = cleanText((attrOf(b, "aria-label") || "") + " " + (b.textContent || "")).slice(0, 300);
        if (!OPENER_RE.test(words) || !TERMS_RE.test(words) || MARKETING_RE.test(words) || submitLike(b)) continue;
        const required = isRequired(b) || /[*\u2731]|\(required\)|\brequired\b/i.test(words);
        if (!required && !loose) continue;
        if (noticeAccepted(refIndex(b)) === true) continue;       // the form already holds it
        const named = termsName(ownText(b));
        out.push({ kind: "opener", title: named !== "Terms" ? named : termsName(words), index: refIndex(b), button: ownText(b).slice(0, 40) });
        break;
      }
    }
    // 4. (2026-12-14, Walmart's AI-use terms page) loose only, nothing else left: the page's terms
    // box is ticked already and its one page-level Agree / Accept is all that stands between it and
    // the next step. The brain's own press on it is held (accepting is the person's), so the shell
    // presses it under the same consent that ticked the box; without this the run said it "could
    // not find where" the terms were while the ticked box sat on screen.
    if (loose && !out.length) {
      let ticked = "";
      for (const c of deepAll("input[type='checkbox'], [role='checkbox']")) {
        if (!(c.checked || attrOf(c, "aria-checked") === "true") || selfHidden(c) || !boxShown(c, true)) continue;
        const own = cleanText(ownLabel(c) || attrOf(c, "aria-label") || "");
        if (own && TERMS_RE.test(own) && !MARKETING_RE.test(own)) { ticked = own; break; }
      }
      if (ticked) {
        const accept = deepAll("button, [role='button'], input[type='button'], input[type='submit']").filter((b) =>
          onScreen(b) && !isDisabled(b) && ACCEPT_RE.test(ownText(b)) && !submitLike(b)
          && !(b.closest && b.closest("[role='dialog'], [role='alertdialog'], dialog, [aria-modal='true']")));
        if (accept.length === 1) {
          out.push({ kind: "accept", title: termsName(ticked), index: refIndex(accept[0]), button: ownText(accept[0]).slice(0, 40) });
        }
      }
    }
    return out.slice(0, 4);
  }

  // ---- a notice behind a button, the parts the shell needs (2026-11-19, SuccessFactors) -------
  // The notice's dialog once its opener was pressed: an open dialog (role=dialog, aria-modal,
  // dialog[open]), SAP UI's "<id>:container" box, or a large fixed or absolute box around an
  // Accept button, about a notice, with exactly ONE accept button (and, for a box that does not
  // call itself a dialog, a Decline beside it). {index, title, button} or null.
  const NOTICE_DECLINE_RE = /^(i )?(decline|do not (accept|agree)|don'?t (accept|agree)|disagree|reject|no,? thanks?)[.!]?$/i;
  function noticeDialog() {
    const boxes = deepAll("[role='dialog'], [role='alertdialog'], dialog[open], [aria-modal='true'], [id$=':container']").filter(onScreen);
    for (const b of deepAll("button, [role='button'], input[type='button']")) {
      if (!onScreen(b) || !ACCEPT_RE.test(ownText(b))) continue;
      for (let n = b.parentElement, i = 0; n && i < 12; n = n.parentElement, i++) {
        const cs = styleOf(n);
        const r = n.getBoundingClientRect ? n.getBoundingClientRect() : { width: 0, height: 0 };
        if (cs && /fixed|absolute/.test(cs.position) && r.width > 200 && r.height > 80) { if (!boxes.includes(n)) boxes.push(n); break; }
      }
    }
    for (const d of boxes) {
      const text = cleanText(d.innerText != null ? d.innerText : d.textContent).slice(0, 3000);
      if (MARKETING_RE.test(titleOf(d)) || !TERMS_RE.test(text)) continue;
      const btns = buttonsIn(d);
      const acc = btns.filter((x) => ACCEPT_RE.test(ownText(x)) && !submitLike(x));
      if (acc.length !== 1) continue;
      const named = /^(dialog|alertdialog)$/.test(norm(attrOf(d, "role"))) || attrOf(d, "aria-modal") === "true" || tagOf(d) === "DIALOG";
      if (!named && !btns.some((x) => NOTICE_DECLINE_RE.test(ownText(x)))) continue;
      return { index: refIndex(acc[0]), title: (titleOf(d) || termsName(text)).slice(0, 80), button: ownText(acc[0]).slice(0, 40) };
    }
    return null;
  }
  // The opener's own form: the required boxes still empty (labels), the empty required country
  // or region list among them (its index: the shell fills it from the profile), and whether the
  // focus sits in an empty required box (the site's own way of saying "this first").
  function openerForm(index) {
    const el = element(index);
    if (!el || !el.isConnected) return null;
    const form = (el.closest && (el.closest("form") || el.closest("[role='form'], fieldset"))) || document.body;
    const pending = [];
    let country = null, focused = "";
    const empty = (f) => (tagOf(f) === "SELECT" ? !String(f.value || "").trim() : !String(f.value || "").trim());
    for (const f of Array.from(form.querySelectorAll("input, select, textarea"))) {
      if (f === el || f.disabled || /^(hidden|submit|button|image|reset|file|checkbox|radio)$/i.test(f.type || "")) continue;
      if (!onScreen(f) || !isRequired(f) || !empty(f)) continue;
      const label = cleanText(labelOf(f) || attrOf(f, "aria-label") || f.name || f.id || "").slice(0, 80);
      if (tagOf(f) === "SELECT" && RESIDENCE_LIST_RE.test(label) && !NOT_RESIDENCE_RE.test(label) && country === null) country = refIndex(f);
      pending.push(label || "a required field");
      if (document.activeElement === f) focused = label || "a required field";
    }
    return { pending, country, focused };
  }
  const RESIDENCE_LIST_RE = /\bcountry\b/i;
  const NOT_RESIDENCE_RE = /citizen|nationalit|birth|origin|passport|visa|work authori/i;
  // Every empty required country or region list of residence on the page (a create-account form,
  // where the fill engine stands back): their indices, for the shell to set from the profile.
  function residenceLists() {
    const out = [];
    for (const f of deepAll("select")) {
      if (f.disabled || !onScreen(f) || !isRequired(f) || String(f.value || "").trim()) continue;
      const label = cleanText(labelOf(f) || attrOf(f, "aria-label") || "");
      if (RESIDENCE_LIST_RE.test(label) && !NOT_RESIDENCE_RE.test(label)) out.push(refIndex(f));
    }
    return out.slice(0, 2);
  }
  // A country list set to the person's country (the list's own option by name or code), through
  // the native setter with input and change, as a person's pick fires them. True when it holds.
  const COUNTRY_ALIASES = { "united states": ["united states of america", "usa", "us", "u s", "u s a"], "united kingdom": ["uk", "great britain", "gb"] };
  function setCountry(index, name) {
    const el = element(index);
    if (!el || tagOf(el) !== "SELECT") return false;
    const want = norm(String(name || "").replace(/[^\p{L}\p{N} ]+/gu, " "));
    if (!want) return false;
    const alts = [want].concat(COUNTRY_ALIASES[want] || []);
    const opts = Array.from(el.options || []).filter((o) => !o.disabled && o.value);
    const hit = opts.find((o) => alts.includes(norm(String(o.textContent || "").replace(/[^\p{L}\p{N} ]+/gu, " "))))
      || opts.find((o) => alts.includes(norm(o.value)));
    if (!hit) return false;
    const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
    try { el.focus(); } catch (e) { /* fine */ }
    set.call(el, hit.value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    try { el.blur(); } catch (e) { /* fine */ }
    return el.value === hit.value;
  }
  // Did the form take the acceptance? A hidden box of the form that holds it (SuccessFactors'
  // fbclc_dpcsId: empty until accepted) now has a value. null when the form has no such box.
  function noticeAccepted(index) {
    const el = element(index);
    const form = (el && el.closest && (el.closest("form") || el.closest("[role='form'], fieldset"))) || document;
    const keep = Array.from(form.querySelectorAll("input[type='hidden']"))
      .filter((h) => /dpcs|privacy|consent|terms|gdpr|dataprotect/i.test((h.id || "") + " " + (h.name || "")));
    if (!keep.length) return null;
    return keep.some((h) => String(h.value || "").trim() !== "");
  }

  // {options, partial}: every choice of a native <select> (the view prints only four), from the
  // element itself; the leading empty-value prompt, "Select..." entries and disabled headers
  // left out.
  function selectOptions(index) {
    const el = element(index);
    if (!el || tagOf(el) !== "SELECT") return { options: [], partial: false };
    const out = [];
    let total = 0;
    Array.from(el.options || []).forEach((o, i) => {
      const t = cleanText(o.textContent || o.label || "").slice(0, 120);
      if (!t || o.disabled || (i === 0 && !o.value) || isPlaceholder(t) || out.includes(t)) return;
      total++;
      if (out.length < MAX_CHOICES) out.push(t);
    });
    return { options: out, partial: total > out.length };
  }

  window.TailorAgent = {
    view, element, act, submitButton, rect, markPopups, popupOptions, popupOpen, closePopup, selectOptions, listOptions,
    closeOthers, optionIndex, chosenIs, termsItems, noticeDialog, openerForm, setCountry, noticeAccepted, residenceLists,
    readPage, find, inspect, readErrors, pageCheck, has, pageShape, honeypotField, announcement,
    refs: () => window.__tailorAgentRefs || [],
    finalSubmit: (index, opts) => { const el = element(index); return !!el && finalSubmit(el, !!(opts && opts.held)); },
    submitWords,
    SUBMIT_RE,
  };
})();
