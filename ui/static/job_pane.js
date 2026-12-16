// The job detail pane on the Jobs page (2026-12-15, the approved "At a glance" design).
//
// The ad reads first under three plain headings (What you'll do, What you need, Nice to have), with
// a Key parts / Full ad switch; its facts sit in fixed seats in one quiet column beside it (visa,
// pay, place, type, level, experience, education, then skills and benefits); the visa record and
// past pay wait, closed, at the very bottom. Under 760px of pane the column folds: three facts stay
// above the ad, and an "At a glance" tab on the pane's outer right edge, like a drawer handle,
// slides the whole column in as a sheet from that edge (2026-12-16). The words of the ad are never
// changed, only sorted and spaced.
//
// The pure parts (parseJd, the place tidy, the job object) run under node in
// tests/js/test_job_pane.js; app.js fetches the data, builds the job with JobPane.build and wires
// the actions (Tailor & apply, save, Not interested, the gaps plan, Add your resume) and hands in
// the edge tab (#glanceTab, which lives outside the pane so it can stick out past its edge).
(function (root) {
  "use strict";

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const PL = root.SJPlaces || require("./places.js");   // a job's places, shared with the cards (places.js)

  /* ================= 1. The ad's text -> sections with a kind (do / need / nice / ...) ================= */

  const KIND = [
    ["legal", /^(application (deadline|instructions|process|window|note)|apply now|e-?verify|employment eligibility|work authori[sz]ation|americans with disabilities act.*|(our )?commitment to (diversity|inclusion).*|we welcome all|information for applicants|(guidance on|use of) ai.*|interview integrity|no search firms|search firm.*|the fine print|disclaimers?|california residents|posting statement|notice to .*|conditions of employment|accessibility support|other employment statements|our goals for diversity.*)$/i],
    ["nice", /^(what (sets you|will set you|makes you stand) apart|it would be nice (for you )?to have|you might also have|extra points)$/i],
    ["benefits", /^(what you( will)? get|what we (can )?offer( you)?|health insurance|health & wellbeing|program highlights|position highlights)$/i],
    ["need", /^(you (bring|are|have).*|candidate profile|your expertise|what we need( from you)?|who we look for|licen[sc]es?\/certifications?|certificates?, licen[sc]es?.*|certifications? ?\/ ?licen[sc]\w+|academic credentials|essential|attributes|technical|preferences|expectations)$/i],
    ["do", /^(how you( will|['’]ll) (contribute|do it|make an impact)|what you( will|['’]ll) own|the impact you['’]?(ll| will) (make|have)|role|this role in summary|key deliverables|your daily impact.*|success metrics|nature and scope|principal accountabilities|opportunity|impact|purpose)$/i],
    ["about", /^(our (commitment|culture|core values)|how we work( together)?|what we (do|believe)|leadership principles|your team|department summary|why choose.*)$/i],
    ["benefits", /^(what you['’]?ll (get|receive|love|enjoy)|what['’]?s in it for you|what you can expect from us|why you['’]?ll love.*|the perks)$/i],
    ["need", /^(about you|you|who we['’]?re looking for|what we look for|what we value|certifications?|licen[sc]es?( (and|&|\/) certifications?)?|minimum|must have|you (might|may) be a fit if|travel requirements?)$/i],
    ["do", /^(about this (role|job|position|opportunity)|summary|description|the (opportunity|position|job|challenge)|essential (job )?functions?.*|you will|what success looks like|how you['’]?ll make an impact|a day in the life.*|why this role matters|key functions|primary duties|accountabilities|key accountabilities|your day|scope)$/i],
    ["legal", /\b(equal (employment )?opportunit\w+|eeo|accommodations?|privacy|disclaimer|legal|background check|scam|fraud|conflict of interest|pre-?employment|screening|how to apply|questions)\b/i],
    ["nice", /\b(prefer(red)?|nice[- ]to[- ]haves?|bonus (points|qualifications|skills)|bonus|pluses|a plus|desired|desirable|even better|extra credit|stand out)\b/i],
    ["benefits", /\b(benefits?|perks|what we offer|we offer|total rewards|compensation|pay range|pay|base salary|salary|hourly range|rewards|time off|wellness|retirement|family|personal|work[- ]life)\b/i],
    ["need", /\b(qualifications?|requirements?|required|what you['’]?(ll| will)? (need|bring)|what you should have|who you are|you have|what we['’]?(re| are) looking for|must[- ]haves?|ideal candidate|your (background|skills|experience|profile)|you['’]?(ll| will) (need|bring)|skills|experience|education|knowledge|competenc\w+)\b/i],
    ["do", /\b(what you['’]?(ll| will)? (do|be doing|work on)|responsibilit(y|ies)|duties|day[- ]to[- ]day|your (role|impact|mission)|in this role|the role|about the (role|job|position|opportunity)|(position|job|role) (summary|description|purpose|overview)|the work|success in this role)\b/i],
    ["about", /\b(about|who we are|our (story|mission|opportunity|values|company|team)|introduction|company|why (join|us)|life at|overview|the team)\b/i],
  ];
  const kindOf = (h) => { for (const [k, rx] of KIND) if (rx.test(h)) return k; return "other"; };
  const BUL = /^\s*[•*\-·▪‣]\s+/, LONE = /^\s*[•*\-·▪‣]\s*$/, MONEY_LINE = /\$\s?\d/;
  const bul = (l) => BUL.test(l || ""), bare = (l) => l.replace(BUL, "").trim();
  const words = (s) => s.trim().split(/\s+/).length;
  // a wall of text reads better cut at a sentence end every ~360 characters; no word changes
  function chunks(t) {
    if (t.length < 620) return [t];
    const sents = t.split(/(?<=[.!?][)"”’]?)\s+(?=[A-Z0-9(“"•])/).map((x) => x + " ");
    const out = []; let cur = "";
    for (const x of sents) { if (cur && (cur + x).length > 400) { out.push(cur.trim()); cur = ""; } cur += x; }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  // a list squeezed onto one line ("Essential Functions • Assists ...• Provides ...") gets its lines back
  function explode(ln) {
    const t = ln.trim(); if (t.length < 80) return [ln];
    const n = (rx) => (t.match(rx) || []).length;
    if (n(/\S\s*[•●▪]\s*(?=\S)/g) >= 2 || (/^[•●▪]/.test(t) && n(/\S\s*[•●▪]\s*(?=\S)/g) >= 1)) return t.split(/\s*[•●▪]\s*/).filter(Boolean).map((x, i) => (i === 0 && !/^[•●▪]/.test(t) ? x : "• " + x));
    for (const [rx, at] of [[/(?:[.;:a-z)])\s*[*+]\s+(?=[A-Z])/g, /\s*[*+]\s+(?=[A-Z])/], [/[.;:]\s+-\s+(?=[A-Z])/g, /(?<=[.;:])\s+-\s+(?=[A-Z])/]]) {
      if (n(rx) >= 3) { const a = t.replace(/^[*+\-•]\s+/, "").split(at).filter(Boolean); return a.map((x, i) => (i === 0 && !/^[*+\-•]\s/.test(t) ? x : "• " + x.replace(/;$/, ""))); }
    }
    if (t.length > 620 && n(/[a-z)]\.(?=[A-Z][a-z])/g) >= 2) return t.split(/(?<=[a-z)]\.)(?=[A-Z][a-z])/);          // "company.Key Responsibilities"
    return [ln];
  }
  // "## Job Summary The Digital Architecture Specialist supports ..." -> the heading, then its text
  function mdHead(ln) {
    const m = ln.match(/^#{1,6}\s+(.*)$/); if (!m) return [ln];
    const t = m[1].trim(), H = (h) => "\u0001" + h.replace(/\s*:$/, "");
    const c = t.match(/^([A-Z][^:.!?]{2,50}):\s+(\S.*)$/); if (c) return ["", H(c[1]), "", c[2]];
    const w = t.split(" ");
    if (w.length > 4) {
      for (const start of [/^(The|We|You|Our|As|In|This|A|An|To|At|Join|Are|Is|Under|Reporting|[•*\-\d].*)$/, /^(?!(Qualifications?|Skills?|Requirements?|Experience|Summary|Description|Responsibilit\w+|Duties|Information|Overview|Functions?|And|Of|Education)$)[A-Z]/]) {
        for (let n = 1; n <= Math.min(7, w.length - 2); n++) { const h = w.slice(0, n).join(" "); if (kindOf(h) !== "other" && start.test(w[n])) return ["", H(h), "", w.slice(n).join(" ")]; }
      }
    }
    return t.length <= 64 && !/[.!?]$/.test(t) ? ["", H(t), ""] : ["", t];
  }
  function parseJd(text) {
    // 1. join a lone bullet mark with the text under it
    const src = String(text || "").replace(/\r/g, "").replace(/\[([^\]\n]{1,200})\]\((?:https?:|mailto:|\/)[^)\s]*\)/g, "$1").replace(/\*\*([^*\n]{1,200})\*\*/g, "$1")
      .replace(/(^|\s)#LI-?\w*/g, "$1").replace(/(^|\s)(#{2,6}) +(?=\S)/g, (m, a, h) => "\n\n" + h + " ").split("\n").flatMap(mdHead).flatMap(explode), L = [];
    for (let i = 0; i < src.length; i++) { let ln = src[i]; if (LONE.test(ln)) { let k = i + 1; while (k < src.length && !src[k].trim()) k++; if (k < src.length) { ln = "• " + src[k].trim(); i = k; } } L.push(ln.replace(/\s+/g, " ").trimEnd()); }
    const next = (i) => { for (let k = i + 1; k < L.length; k++) if (L[k].trim()) return L[k].trim(); return ""; };
    const blankBefore = (i) => i === 0 || !L[i - 1].trim();
    // 2. which lines are headings
    const isHead = (i) => {
      const t = L[i].trim(); if (t.startsWith("\u0001")) return true;
      if (!t || bul(t) || t.length < 3 || t.length > 64 || !/[A-Za-z]/.test(t) || MONEY_LINE.test(t) || /[.!?,;]$/.test(t) || t.startsWith("#")) return false;
      const nx = next(i); if (!nx) return false;
      // a requirement written without a bullet is not a heading: "Strong SQL skills", "10+ years of experience"
      if (/^\d/.test(t) || /^(strong|proven|previous|prior|excellent|solid|good|great|ability|able|familiar\w*|demonstrated|working knowledge|knowledge of|experience (in|with|working|as|using|of)|understanding|must (have|be|possess)|minimum of|at least|bachelor|master|proficien\w+|willing\w*|comfortable|basic (computer|math|knowledge|understanding)|valid|current|high school|computer skills)\b/i.test(t)) return false;
      if (/\b(preferred|required|desired|a plus|a must|preferably)\s*:?$/i.test(t) && words(t) >= 4 && !/^(minimum|basic|skills?|qualifications?|experience|education|knowledge|requirements?|additional|technical|key|core|job|position|competenc)/i.test(t)) return false;
      const colon = t.endsWith(":"), name = t.replace(/\s*:$/, ""), known = kindOf(name) !== "other";
      if (/:\s+\S/.test(t)) return false;                                   // "Label: value"
      if (words(name) > 8) return false;
      if (bul(nx)) return known || /^[A-Z]/.test(t);                        // a short line right above a list names it
      if (/^(location|scheduled hours|grade|department|schedule|shift|job family|business unit|work hours)$/i.test(name)) return false;
      if (colon) return known && nx.length > 60;                            // "Education:" above "Bachelor's degree" is a label
      if (/\b(bachelor|master|degree|diploma|not applicable|\d+ years?)\b/i.test(name) && !/qualif|require/i.test(name)) return false;
      return (known && (blankBefore(i) || bul(L[i - 1]) || nx.length > 60)) || (blankBefore(i) && /^[A-Z]/.test(t) && nx.length > 80);
    };
    const out = []; let cur = { head: "", kind: "intro", blocks: [] };
    const push = () => {
      if (cur.blocks.length) { out.push(cur); return; }
      if (cur.head && (kindOf(cur.head) === "other" || words(cur.head) > 5)) { const prev = out[out.length - 1]; (prev ? prev.blocks : (out.push({ head: "", kind: "intro", blocks: [] }), out[out.length - 1].blocks)).push({ t: "p", text: cur.head }); }
    };
    const add = (b) => {
      const last = cur.blocks[cur.blocks.length - 1];
      if (b.t === "li") { if (last && last.t === "ul") last.items.push(b.text); else cur.blocks.push({ t: "ul", items: [b.text] }); }
      else if (b.t === "rate") { if (last && last.t === "rates") { if (!last.rows.some((r) => r[0] === b.k && r[1] === b.v)) last.rows.push([b.k, b.v]); } else cur.blocks.push({ t: "rates", rows: [[b.k, b.v]] }); }
      else cur.blocks.push(b);
    };
    for (let i = 0; i < L.length; i++) {
      const t = L[i].trim(); if (!t) continue;
      if (bul(t)) { const b = bare(t); if (b) add({ t: "li", text: b }); continue; }
      if (/^(salary range (min|max)|not applicable)$/i.test(t)) continue;
      if (isHead(i)) { push(); const head = t.replace(/^\u0001/, "").replace(/\s*:$/, ""); cur = { head, kind: kindOf(head), blocks: [] }; continue; }
      const rate = t.match(/^([A-Za-z][A-Za-z .,&'()]{1,44}?)\s*[-\u2013:]\s*(\$\s?[\d,.]+(?:\s*\/?\s*(?:hr|hour|yr|year))?)$/i);
      if (rate) { add({ t: "rate", k: rate[1].trim(), v: rate[2].replace(/\s/g, "") }); continue; }
      const kv = t.match(/^([A-Z][A-Za-z0-9 &\/()\-.'’]{1,44}?)\s*:\s*(.*)$/);
      if (kv && words(kv[1]) <= 6) {
        if (kv[2]) { if (kv[2].length <= 140) add({ t: "kv", k: kv[1].trim(), v: kv[2] }); else { const ps = chunks(kv[2]); add({ t: "p", lead: kv[1].trim(), text: ps[0] }); ps.slice(1).forEach((x) => add({ t: "p", text: x })); } continue; }
        const nx = next(i);
        if (nx && !bul(nx) && nx.length <= 60 && !/:$/.test(nx) && !isHead(L.findIndex((l, k) => k > i && l.trim() === nx))) { add({ t: "kv", k: kv[1].trim(), v: nx }); while (!L[i + 1].trim()) i++; i++; continue; }
        continue;                                                           // a label with nothing under it
      }
      const nx = next(i);                                                   // "Scheduled Hours" / "40"
      if (/^[A-Z]/.test(t) && words(t) <= 3 && !/[.!?]$/.test(t) && nx && nx.length <= 32 && !bul(nx) && blankBefore(i) && (L[i + 1] || "").trim() && !isHead(i + 1)) { add({ t: "kv", k: t, v: nx }); i++; continue; }
      for (const part of chunks(t)) add({ t: "p", text: part });
    }
    push();
    // a run of "place - $rate" lines is its own small table
    return out.flatMap((s) => {
      const i = s.blocks.findIndex((b) => b.t === "rates" && b.rows.length >= 3); if (i < 0) return [s];
      const parts = [{ ...s, blocks: s.blocks.slice(0, i) }, { head: "Pay by location", kind: "benefits", blocks: [s.blocks[i]] }, { head: "", kind: "benefits", blocks: s.blocks.slice(i + 1) }];
      return parts.filter((x) => x.blocks.length);
    });
  }

  /* ================= 2. The job object the pane draws, from the app's own payloads ================= */

  const ST = { Alabama: "AL", Alaska: "AK", Arizona: "AZ", Arkansas: "AR", California: "CA", Colorado: "CO", Connecticut: "CT", Delaware: "DE", Florida: "FL", Georgia: "GA", Hawaii: "HI", Idaho: "ID", Illinois: "IL", Indiana: "IN", Iowa: "IA", Kansas: "KS", Kentucky: "KY", Louisiana: "LA", Maine: "ME", Maryland: "MD", Massachusetts: "MA", Michigan: "MI", Minnesota: "MN", Mississippi: "MS", Missouri: "MO", Montana: "MT", Nebraska: "NE", Nevada: "NV", "New Hampshire": "NH", "New Jersey": "NJ", "New Mexico": "NM", "New York": "NY", "North Carolina": "NC", "North Dakota": "ND", Ohio: "OH", Oklahoma: "OK", Oregon: "OR", Pennsylvania: "PA", "Rhode Island": "RI", "South Carolina": "SC", "South Dakota": "SD", Tennessee: "TN", Texas: "TX", Utah: "UT", Vermont: "VT", Virginia: "VA", Washington: "WA", "West Virginia": "WV", Wisconsin: "WI", Wyoming: "WY", "District of Columbia (DC)": "DC", "District of Columbia": "DC" };
  // "PITTSBURGH, Pennsylvania" -> "Pittsburgh, PA"
  const tidyPlace = (p) => {
    const t = String(p || "").replace(/,\s*([A-Za-z ]+(?: \(DC\))?)$/, (m, st) => (ST[st.trim()] ? ", " + ST[st.trim()] : m));
    return t.replace(/^[A-Z][A-Z .]{3,}(?=,)/, (c) => c.toLowerCase().replace(/\b[a-z]/g, (x) => x.toUpperCase()));
  };
  // the one-place line (job.place), as before; the list of many places comes from places.js
  function placesOf(location, usLocation) {
    const raw = String(location || "").split(";").map((p) => usLocation(p)).filter((p) => p && p !== "Not listed");
    return [...new Set(raw)];
  }
  function placeLine(ps) {
    if (ps.length > 1 && ps.every((p) => /work (at|from) home|remote/i.test(p))) return "Remote in " + ps.length + " states";
    return ps[0] ? tidyPlace(ps[0]) : "";
  }
  const VERDICT = { weak: "Weak fit", moderate: "Moderate fit", good: "Good fit", strong: "Strong fit" };
  const k$ = (n) => "$" + Math.round(Number(n || 0) / 1000) + "k";

  // row: the list row; det: /api/jobs/detail; hist / wages: the employer's record, when loaded;
  // ui: what only app.js knows (company name, place reader, type, category, posted words, buttons).
  function build(row, det, hist, wages, ui) {
    const d = det || {}, j = Object.assign({}, row || {}, d.job || {}), g = d.glance || {}, u = ui || {};
    const sp = j.sponsor || (row || {}).sponsor || null, h = hist && hist.matched ? hist : null, w = wages && wages.found ? wages.wages : null;
    const codes = (j.visa || []).map((v) => v.code);
    const ps = placesOf(j.location, u.usLocation || ((x) => x));
    const pl = PL.order(PL.list(j.location), { city: u.myCity, filter: u.locFilter });
    const exp = g.experience || null, ed = g.education || null, sk = g.skills || null;
    const type = String(u.type || "");
    return {
      id: j.source_id, sid: j.source_id, title: j.title || "", company: u.company || j.company || "", about: (sp && sp.industry) || "",
      logoHtml: u.logoHtml || "", url: j.url || "", category: u.category || "", posted: u.posted || "",
      type: type.startsWith("Internship") ? "Internship" : type, place: placeLine(ps) || (u.usLocation ? u.usLocation(j.location) : j.location || ""),
      places: pl.places.length > 1 ? pl.places : [], placeMine: pl.how === "city",
      pay: String(j.salary || "").trim(), workplace: g.workplace != null ? g.workplace : (u.workplace || ""),
      level: g.level || "", experience: exp ? exp.text : "", experiencePreferred: !!(exp && exp.preferred),
      education: ed && { text: ed.text, preferred: !!ed.preferred, orExperience: !!ed.orExperience },
      benefits: g.benefits || [],
      skills: sk ? Object.assign({}, sk, { fit: VERDICT[((d.match || {}).verdict)] || "" }) : {},
      ad: j.ad_stance ? { stance: j.ad_stance, sentence: j.ad_sentence || "" } : null,
      visa: { h1b: codes.includes("H-1B"), greenCard: codes.includes("GREEN-CARD"), stemOpt: codes.includes("STEM-OPT"), capExempt: codes.includes("CAP-EXEMPT"),
        eVerify: !!(sp && sp.e_verify), byNationality: (j.nationality_visas || []).map((v) => v.code), record: !!sp },
      employer: sp ? employer(sp, h) : null,
      paid: w ? { title: w.title_label === "all titles" ? "" : w.title_label, low: k$(w.wage_min), high: k$(w.wage_max), median: k$(w.wage_median), filings: w.n } : null,
      sections: det ? parseJd(d.jd || "") : [], loading: !det, saved: !!(row || {}).saved,
      mainBtn: u.mainBtn || "", metaExtra: u.metaExtra || "", showPosting: u.showPosting !== false, note: u.note || "",
    };
  }
  // The visa record's numbers, each over one stated window (sourcing/sponsors.py _record_window):
  // H-1B approved and turned down over the record's own span; green cards from the per-year
  // certifications; the bars show only the full fiscal years (a year the data holds only part of
  // is left out of the bars, never drawn as a drop).
  function employer(sp, h) {
    const span = (s) => String(s || "").replace(/FY/g, "");
    const win = h && h.h1b_window ? h.h1b_window : sp.fy_range;
    return {
      name: sp.matched_name, industry: sp.industry, state: sp.state, h1bApproved: sp.h1b_approvals, span: span(win),
      greenCards: h ? h.perm_years_total || 0 : null, greenSpan: h ? span(h.perm_window) : "",
      denialPct: h && h.denial_rate_window != null && (sp.h1b_approvals || 0) > 0 ? +(h.denial_rate_window * 100).toFixed(1) : null,
      years: h ? (h.years || []).filter((y) => (y.approvals || y.denials) && !y.partial).map((y) => ({ year: y.fy, approved: y.approvals, denied: y.denials })) : [],
      loaded: !!h,
    };
  }

  /* ================= 3. The pane ================= */

  const ic = (d, w = 16, s = 1.5) => `<svg class="pz-ic" viewBox="0 0 16 16" width="${w}" height="${w}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="${s}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const I = {
    check: (w = 14) => ic('<path d="M3.2 8.6l3.1 3.1 6.5-7.2"/>', w, 1.7),
    mark: () => ic('<path d="M4.5 2.5h7v11L8 10.8l-3.5 2.7z"/>', 18, 1.3),
    dots: () => `<svg class="pz-ic" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" fill="currentColor"><circle cx="3.4" cy="8" r="1.15"/><circle cx="8" cy="8" r="1.15"/><circle cx="12.6" cy="8" r="1.15"/></svg>`,
    out: () => ic('<path d="M5.5 10.5l5-5M6.2 5.3h4.5v4.5"/>', 14, 1.4),
    down: (w = 16) => ic('<path d="M4.2 6.2L8 10l3.8-3.8"/>', w, w < 14 ? 1.8 : 1.4),
    next: () => ic('<path d="M6.2 4.2L10 8l-3.8 3.8"/>', 12, 1.8),
    x: () => ic('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>', 16, 1.5),
  };
  const rx = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const n = (x) => Number(x || 0).toLocaleString("en-US");

  /* ---------- Tidy the ad's own text (spacing only, never the words) ---------- */
  const tidy = (s) => String(s || "").replace(/\s+/g, " ").replace(/\s+([,.;:!?])(?=\s|$)/g, "$1").replace(/,(?=[A-Za-z])/g, ", ").trim();
  /* The ad's headings in sentence case, without a trailing colon ("What You Will Be Doing:" -> "What you will be doing"). */
  let keepWords = new Set();
  const sentence = (h) => {
    h = tidy(h).replace(/\s*[:：]\s*$/, ""); const w = h.split(" ");
    const caps = w.filter((x) => /^[A-Z]/.test(x)).length; if (w.length < 2 || caps < Math.ceil(w.length * 0.6)) return h;
    return w.map((x, i) => i === 0 || keepWords.has(x.replace(/[^\w]/g, "")) ? x : x.replace(/(^|[\/(-])([A-Z])([a-z’']+)(?=$|[\/),.?!-])/g, (m, p, a, b) => p + a.toLowerCase() + b)).join(" ");
  };
  const ABBR = /(?:\b(?:e\.g|i\.e|etc|vs|inc|llc|ltd|sr|jr|dr|mr|ms|no|st|approx|u\.s|u\.k|ph\.d|b\.s|m\.s|b\.a|m\.a)|\b[A-Z])\.$/i;
  const sentences = (t) => {
    const out = []; let cur = "";
    for (const part of t.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/)) { cur = cur ? cur + " " + part : part; if (!ABBR.test(cur)) { out.push(cur); cur = ""; } }
    if (cur) out.push(cur); return out;
  };
  const halve = (t) => {
    if (t.length < 420) return [t]; const s = sentences(t); if (s.length < 2) return [t];
    let best = 1, d = 1e9, run = 0;
    s.forEach((x, i) => { run += x.length + 1; if (i < s.length - 1 && Math.abs(run - t.length / 2) < d) { d = Math.abs(run - t.length / 2); best = i + 1; } });
    return [...halve(s.slice(0, best).join(" ")), ...halve(s.slice(best).join(" "))];
  };

  /* ---------- Sort the ad into do, need, nice; everything else stays in the full ad ---------- */
  const MONEY = /\b(base (salary|pay)|salary|salaries|pay (range|rate|will|is)|hourly (range|rate|pay)|starting pay|total rewards|compensation|individual pay)\b|[$]\s?\d[\d,.]*\s*(-|\u2013|\u2014|to|\/)/i;
  const PERKS = /\b(insurance|401\s?\(?k|403\s?\(?b|paid time off|unlimited pto|parental leave|paid holidays|benefits? (package|plan|include)|stock purchase|equity grant|flexible spending)\b/i;
  const LEGAL = /\b(equal (opportunity|employment)|without regard to|regardless of race|accommodation|privacy (policy|notice)|unsolicited|protected (characteristic|veteran)|arrest|conviction|service members|staffing (partners|agencies)|pre-employment|application window)\b/i;
  const EMPTY = /^(not applicable|n\/a|none)\.?$|\b(is|are) not required\b|^no (additional|specific|prior)\b.*\b(required|posting|position)\b/i;
  const NEED = /^(minimum|must\b|need\b|proven|strong|excellent|exceptional|solid|good|deep|demonstrated|ability|able to|experience|experienced|familiarity|knowledge|understanding|working (knowledge|proficiency)|proficien|fluen|bachelor|master|degree|prior|previous|hands-on|comfortable|track record|a track record|communication skills|one or more|big-?4|certif|cpa\b|pmp\b|c\+\+)|\b\d+\s?\+?(\s?(-|\u2013|to)\s?\d+)?\+? years?\b|\b(degree in|strongly preferred|is preferred|skills and the ability)\b/i;
  const OFFER = /^(base salary|salary|competitive|opportunity for|opportunities|global exposure|career growth|remote work|flexible|generous|health|medical|dental|401|paid|unlimited|equity|stock|bonus|free|wellness|perks|tuition)/i;
  const DO = /^(act|administer|advise|analy[sz]e|apply|architect|assist|assess|automate|build|champion|coach|code|collaborate|communicate|complete|conduct|contribute|coordinate|create|define|deliver|deploy|design|develop|document|draft|drive|enable|engage|ensure|establish|evaluate|execute|facilitate|guide|help|identify|implement|improve|integrate|investigate|launch|lead|liaise|maintain|manage|mentor|monitor|operate|optimi[sz]e|organi[sz]e|oversee|own|participate|partner|perform|plan|prepare|present|process|produce|provide|recommend|report|research|resolve|review|run|scale|serve|ship|support|take|test|track|train|translate|troubleshoot|understand|update|use|validate|work|write)\b|\b(you will|you'll|you’ll|in this role|this (role|position) (is|will)|responsible for)\b/i;
  const HEADS = { do: "What you'll do", need: "What you need", nice: "Nice to have", job: "About the job" };
  const dump = (t) => t.length > 160 && (t.match(/[.;:!?](\s|$)/g) || []).length <= 1 && (/^[^.]{160,}$/.test(t) && ((t.match(/\b[A-Z]/g) || []).length / t.split(" ").length > 0.55));
  const stray = (t) => /^[a-z]\W{1,3}/.test(t) || /^\d+$/.test(t);
  const nest = (items) => {
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (/:$/.test(it) && it.length < 80) {
        const kids = []; const short = items[i + 1] && items[i + 1].length < 40 && !/:$/.test(items[i + 1]) && !/[.]$/.test(items[i + 1]);
        while (items[i + 1] && !/:$/.test(items[i + 1]) && (short ? items[i + 1].length < 40 && !/[.]$/.test(items[i + 1]) : /^[\w &/-]{2,24}:\s/.test(items[i + 1]))) kids.push(items[++i]);
        out.push(kids.length ? { text: it, kids } : { text: it, label: it.length < 40 });
      } else out.push({ text: it });
    }
    return out;
  };
  function cuts(items) {
    const lab = items.map((t) => OFFER.test(t) || MONEY.test(t) ? "offer" : NEED.test(t) ? "need" : "do"), N = items.length; let best = [N, N], top = -1e9;
    const pt = { do: { do: 1, need: -1, offer: -1 }, need: { need: 1, do: -0.6, offer: -0.6 }, offer: { offer: 1, do: -0.6, need: -1 } };
    for (let i = 0; i <= N; i++) for (let j = i; j <= N; j++) {
      if ((j > i && j - i < 2) || (N > j && N - j < 2)) continue;
      let s = 0; for (let k = 0; k < N; k++) s += pt[k < i ? "do" : k < j ? "need" : "offer"][lab[k]];
      if (s > top) { top = s; best = [i, j]; }
    }
    return best;
  }
  const cleanBlock = (b) => b.t === "p" ? { t: "p", text: tidy(b.text), lead: b.lead } : b.t === "ul" ? { t: "ul", items: b.items.map(tidy).filter(Boolean) } : b.t === "kv" ? { t: "kv", k: tidy(b.k), v: tidy(b.v) } : b;
  function organise(job) {
    const main = { do: [], need: [], nice: [], job: [] }; let cut = false;
    const keep = (k, b) => main[k].push(b), over = () => { cut = true; };
    const secs = (job.sections || []).map((s) => ({ kind: s.kind, blocks: s.blocks.map(cleanBlock) }));
    const sorted = secs.some((s) => s.kind === "do" || s.kind === "need");
    const side = (t) => MONEY.test(t) || PERKS.test(t) || LEGAL.test(t) || EMPTY.test(t) || stray(t) || dump(t);
    for (const s of secs) {
      if (sorted && /^(do|need|nice)$/.test(s.kind)) {
        let out = false, list = false;
        for (const b of s.blocks) {
          let off;
          if (b.t === "p") off = side(b.text) || (list && s.kind !== "do" && !NEED.test(b.text));
          else if (b.t === "kv") off = side(b.k + " " + b.v) || /^grade$/i.test(b.k) || EMPTY.test(b.v);
          else if (b.t === "ul") off = b.items.filter(side).length > b.items.length / 2; else off = true;
          if (b.t === "ul" && !off && b.items.length > 2) { out = false; list = true; }
          if (b.t !== "kv" && b.t !== "ul" && out) off = true; if (off && b.t !== "kv") out = true;
          off ? over() : keep(s.kind, b);
        }
      } else if (sorted || /^(benefits|legal|about)$/.test(s.kind)) over();
      else {
        const noLists = !secs.some((x) => x.blocks.some((b) => b.t === "ul"));
        for (const b of s.blocks) {
          if (b.t === "ul" && b.items.length > 9) {
            const [i, j] = cuts(b.items);
            [["do", 0, i], ["need", i, j]].forEach(([k, a, z]) => { if (z > a) keep(k, { t: "ul", items: b.items.slice(a, z) }); });
            if (j < b.items.length) over();
          } else if (b.t === "ul") keep("do", b);
          else if (b.t === "p" && noLists) { /* a wall of text: one sentence per bullet, the same words in the same order */
            if (dump(b.text) || /^(?:[Aa]t|[Aa]bout) [A-Z]/.test(b.text) || new RegExp("^(as|with|since)\\b.*\\b" + rx(job.company), "i").test(b.text)) { over(); continue; }
            const ls = b.text.split(/(?<=[a-z)])\s+(?=(?:Need an?|Must have|Design and|Develop and|Experience (?:with|in)|Ability to|Responsible for)\b)/).flatMap(sentences); let last = "";
            for (const l of ls) {
              if (stray(l) || l.length < 12) { over(); continue; }
              const k = NEED.test(l) ? "need" : DO.test(l) ? "do" : last || "job"; last = k; const Lb = main[k][main[k].length - 1];
              if (k === "job") { Lb && Lb.t === "p" ? Lb.text += " " + l : keep(k, { t: "p", text: l }); } else Lb && Lb.t === "ul" ? Lb.items.push(l) : keep(k, { t: "ul", items: [l] });
            }
          } else if (b.t === "p") DO.test(b.text) && !new RegExp("\\b" + rx(job.company) + "\\b.*\\b(since|founded|mission)\\b", "i").test(b.text) && !/\bsince \d{4}\b/.test(b.text) ? keep("do", b) : over();
          else over();
        }
      }
    }
    /* Key parts is bullets when the ad has them: a part's own paragraphs stay in Full ad */
    for (const k of ["do", "need", "nice"]) if (main[k].some((b) => b.t === "ul" && b.items.length >= 3) && main[k].some((b) => b.t === "p")) { main[k] = main[k].filter((b) => b.t !== "p"); cut = true; }
    const out = ["job", "do", "need", "nice"].filter((k) => main[k].length).map((k) => ({ head: HEADS[k], blocks: main[k] }));
    return { main: out, cut: cut && out.length > 0 && !(out.length === 1 && out[0].head === HEADS.job) };
  }

  /* ---------- Set the text ---------- */
  function marker(job) { /* words already on the person's resume: one faint ink underline, no colour */
    const names = (job.skills && !job.skills.noResume ? job.skills.have || [] : []).slice().sort((a, b) => b.length - a.length); if (!names.length) return (t) => esc(t);
    const re = new RegExp("(?<![A-Za-z0-9])(" + names.map((x) => rx(x).replace(/s$/i, "s?") + (/[A-Za-z]$/.test(x) && !/s$/i.test(x) ? "s?" : "")).join("|") + ")(?![A-Za-z0-9+#])", "gi");
    return (t) => {
      let o = "", i = 0;
      for (const m of t.matchAll(re)) {
        const k = names.find((x) => x.toLowerCase().replace(/s$/, "") === m[0].toLowerCase().replace(/s$/, ""));
        if (k && k.length <= 3 && m[0].replace(/s$/, "") !== k.replace(/s$/, "")) continue;
        o += esc(t.slice(i, m.index)) + `<u class="pz-u">${esc(m[0])}</u>`; i = m.index + m[0].length;
      }
      return o + esc(t.slice(i));
    };
  }
  const lead = (t, mk) => { const m = t.match(/^([A-Z][^.:;!?]{1,38}):\s+(?=\S)(.+)$/); return m && m[1].split(" ").length <= 5 ? `<b>${esc(m[1])}:</b> ${mk(m[2])}` : mk(t); };
  const rates = (rows) => `<dl class="pz-rates">${rows.map(([a, b]) => `<div><dt>${esc(tidy(a))}</dt><dd>${esc(tidy(b))}</dd></div>`).join("")}</dl>`;
  function blocks(list, mk) {
    let o = "", kv = [];
    const flush = () => { if (kv.length) { o += `<ul class="pz-ul">${kv.map((b) => `<li><b>${esc(b.k)}:</b> ${mk(b.v)}</li>`).join("")}</ul>`; kv = []; } };
    for (const b of list) {
      if (b.t === "kv") { if (!EMPTY.test(b.v)) kv.push(b); continue; }
      flush();
      if (b.t === "p") o += /^[A-Z][^.]{2,40}\?$/.test(b.text) ? `<h4 class="pz-adh">${esc(b.text)}</h4>` : halve(b.text).map((x, i) => `<p>${!i && b.lead ? `<b>${esc(b.lead)}:</b> ` : ""}${mk(x)}</p>`).join("");
      else if (b.t === "ul") o += `<ul class="pz-ul">${nest(b.items).map((x) => {
        if (x.kids && x.kids.every((y) => y.length <= 34)) return `<li><b>${esc(x.text)}</b> ${x.kids.map(mk).join(", ")}</li>`; /* "Deep expertise in:" + a run of short words: one bullet */
        if (x.kids) return `<li class="pz-li-label">${esc(sentence(x.text))}</li>` + x.kids.map((y) => `<li>${lead(y, mk)}</li>`).join("");
        return x.label ? `<li class="pz-li-label">${esc(sentence(x.text))}</li>` : `<li>${lead(x.text, mk)}</li>`;
      }).join("")}</ul>`;
      else if (b.t === "rates") o += rates(b.rows);
    }
    flush(); return o;
  }
  const full = (job, mk) => (job.sections || []).map((s, i) => {
    const h = sentence(s.head || ""); const body = blocks(s.blocks.map(cleanBlock), mk); if (!body) return "";
    return `<section class="pz-sec${s.kind === "legal" ? " is-legal" : ""}">${h || !i ? `<h3 class="pz-h" data-ad>${esc(h || "About the job")}</h3>` : ""}<div data-ad>${body}</div></section>`;
  }).join("");

  /* ---------- The facts beside it ---------- */
  const money = (p) => esc(p).replace(/\/yr$/, " a year").replace(/\/hr$/, " an hour");
  const visaAnswer = (job) => {
    const v = job.visa || {}, ad = job.ad && job.ad.stance;
    if (ad === "not_offered") return { tone: "flag", text: "Ad says no sponsorship" };
    if (ad === "restricted") return { tone: "flag", text: "Needs citizenship or clearance" };
    if (ad === "offered") return { tone: "good", text: "Sponsors this role" };
    if (v.h1b) return { tone: "good", text: "Has sponsored H-1B" };
    if (v.greenCard) return { tone: "good", text: "Has filed green cards" };
    return { tone: "none", text: v.record ? "No H-1B record" : "No visa record" };
  };
  const visaHtml = (job) => {
    const v = visaAnswer(job), V = job.visa || {};
    const also = v.tone === "good" ? [V.h1b && V.greenCard && "Green card", V.stemOpt && "STEM OPT"].filter(Boolean) : [];
    const said = job.ad && job.ad.sentence ? ` title="${esc("The ad says: “" + job.ad.sentence + "”")}"` : "";
    return `<span class="pz-visa is-${v.tone}"${said}>${v.tone === "good" ? I.check() : ""}<b>${esc(v.text)}</b></span>` + (v.tone === "good" && V.capExempt ? `<span class="pz-also">No H-1B lottery</span>` : "")
      + (also.length ? `<span class="pz-also">${also.join(", ")}</span>` : "");
  };
  const row = (k, v, cls) => v ? `<div class="pz-row ${cls || ""}"><dt>${k}</dt><dd>${v}</dd></div>` : "";
  /* Place: one line per place, your city first. Four or more read as "Locations" at the bottom of
     the list: three lines, then "Show all N locations" opens the rest in place (2026-12-16). */
  const MANY = 4, placeShort = (job) => `${esc(job.places[0])} ${esc(PL.t("jobs.morePlaces", "+{n} more").replace("{n}", job.places.length - 1))}`;
  const placeAll = (n, open) => `<span>${esc(open ? PL.t("jobs.showFewer", "Show fewer") : PL.t("jobs.showAllLocations", "Show all {n} locations").replace("{n}", n))}</span>${I.down(12)}`;
  const places = (job) => {
    const all = job.places || []; if (all.length < 2) return esc(job.place);
    const line = (x, i) => `<span class="pz-line"${i >= 3 ? " hidden data-px" : ""}>${esc(x)}${i === 0 && job.placeMine && all.length >= MANY ? ` <span class="pz-mine">${esc(PL.t("jobs.yourCity", "your city"))}</span>` : ""}</span>`;
    if (all.length < MANY) return all.map(line).join("");
    return all.map(line).join("") + `<button class="pz-link pz-all" type="button" data-act="places" aria-expanded="false" data-n="${all.length}">${placeAll(all.length, false)}</button>`;
  };
  const togglePlaces = (b) => {
    const open = b.getAttribute("aria-expanded") !== "true";
    b.closest("dd").querySelectorAll("[data-px]").forEach((x) => { x.hidden = !open; });
    b.setAttribute("aria-expanded", String(open)); b.innerHTML = placeAll(b.dataset.n, open);
  };
  const same = (a, b) => a && b && a.toLowerCase() === b.toLowerCase();
  const facts = (job) => {
    const wp = job.workplace || "", ed = job.education;
    const type = [job.type, wp && !(/remote/i.test(wp) && /remote/i.test(job.place)) ? wp : ""].filter(Boolean).join(", ");
    const level = same(job.level, job.type) ? "" : job.level, exp = same(job.experience, job.level) || same(job.experience, job.type) ? "" : job.experience;
    const many = (job.places || []).length >= MANY;
    return [["Visa", visaHtml(job)], ["Pay", money(job.pay)], ["Place", many ? "" : places(job)], ["Type", esc(type)], ["Level", esc(level)],
      ["Experience", exp ? esc(exp) + (job.experiencePreferred ? `<span class="pz-also">preferred</span>` : "") : ""],
      ["Education", ed ? esc(ed.text) + (ed.orExperience ? `<span class="pz-also">or experience</span>` : ed.preferred ? `<span class="pz-also">preferred</span>` : "") : ""],
      [esc(PL.t("jobs.locations", "Locations")), many ? places(job) : ""]].filter((x) => x[1]);
  };
  const glance = (job) => `<section class="pz-sec"><h3 class="pz-h">At a glance</h3><dl class="pz-spec">${facts(job).map(([k, v]) => row(k, v)).join("")}</dl></section>`;
  /* Narrow panes: one compact row of three facts above the ad; the whole column waits in the sheet. */
  const BRIEF = ["Visa", "Pay", "Experience", "Level", "Type", "Place"];
  const briefKeys = (job) => { const f = new Map(facts(job)); return BRIEF.filter((k) => f.has(k) && !(k === "Place" && (job.places || []).length > 3)).slice(0, 3); };
  const brief = (job) => { const f = new Map(facts(job)); return `<dl class="pz-spec pz-brief">${briefKeys(job).map((k) => row(k, k === "Place" && (job.places || []).length > 1 ? placeShort(job) : f.get(k))).join("")}</dl>`; };

  const chip = (x, on) => `<span class="pz-sk${on ? " is-have" : ""}" data-ad>${on ? I.check(12) : ""}${esc(x)}</span>`;
  const group = (label, list, on) => list.length ? `<div class="pz-grp">${label ? `<div class="pz-gl">${label}</div>` : ""}<div class="pz-chips2" data-pack>${list.map((x) => chip(x, on)).join("")}</div></div>` : "";
  const skills = (job) => {
    const s = job.skills || {}, have = s.have || [], miss = [...(s.must || []), ...(s.nice || [])];
    if (s.noResume) {
      const all = s.all || []; if (!all.length) return "";
      return `<section class="pz-sec pz-skills"><h3 class="pz-h">Skills</h3>${group("", all, false)}<button class="pz-link pz-go2" type="button" data-act="add-resume">Add your resume${I.next()}</button></section>`;
    }
    if (!have.length && !miss.length) return "";
    return `<section class="pz-sec pz-skills"><h3 class="pz-h">Skills<span class="pz-n">${have.length} of ${have.length + miss.length} on your resume</span></h3>${group("You have", have, true)}${group("Missing", miss, false)}${miss.length ? `<button class="pz-link pz-go2" type="button" data-act="gaps">How do I close these gaps?${I.next()}</button><div class="pz-plan" data-plan></div>` : ""}</section>`;
  };
  const capped = (len, cap) => len > cap + 2 ? cap : len;
  const benefits = (job) => {
    const b = job.benefits || []; if (!b.length) return ""; const vis = capped(b.length, 6);
    return `<section class="pz-sec"><h3 class="pz-h">Benefits</h3><ul class="pz-ben">${b.map((x, i) => `<li${i >= vis ? " hidden data-x" : ""}>${I.check()}<span data-ad>${esc(x)}</span></li>`).join("")}</ul>${vis < b.length ? `<button class="pz-link pz-more2" type="button" data-more="in">Show ${b.length - vis} more${I.down(12)}</button>` : ""}</section>`;
  };

  /* ---------- Closed until asked, at the very bottom ---------- */
  const NAT = { "E-3": "Australia", TN: "Canada, Mexico", "H-1B1": "Chile, Singapore" };
  const table = (rows) => `<dl class="pz-tbl">${rows.filter(Boolean).map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join("")}</dl>`;
  const foldRow = (id, title, hint, body, open) => `<section class="pz-fold" data-fold="${id}"><button type="button" class="pz-fold-b" aria-expanded="${open ? "true" : "false"}" data-row="${id}"><span data-h>${title}</span><span class="pz-hint">${hint ? `<span>${hint}</span>` : ""}${I.down()}</span></button><div class="pz-fold-in"${open ? "" : " hidden"}>${body}</div></section>`;
  const dim = (s) => s ? `<span class="pz-dim">, ${esc(s)}</span>` : "";
  const record = (job, open) => {
    const e = job.employer, v = job.visa || {}; if (!e) return "";
    const span = String(e.span || "").match(/(\d{4}) to (\d{4})/);
    const yrs = (e.years || []).filter((y) => (y.approved || y.denied) && (!span || (y.year >= +span[1] && y.year <= +span[2]))).sort((a, b) => a.year - b.year), top = Math.max(1, ...yrs.map((y) => y.approved));
    const nat = Object.keys(NAT).filter((k) => (v.byNationality || []).includes(k));
    const rows = [e.h1bApproved && ["H-1B approved", `${n(e.h1bApproved)}${dim(e.span)}`], e.denialPct != null && ["H-1B turned down", `${e.denialPct}%${dim(e.span)}`],
      e.greenCards && ["Green cards filed", `${n(e.greenCards)}${dim(e.greenSpan)}`], v.capExempt && ["H-1B lottery", "Not needed here"], (v.stemOpt || v.eVerify) && ["STEM OPT", v.eVerify ? "Uses E-Verify" : "Eligible"],
      nat.length && ["Other visas", nat.map((k) => `<span class="pz-line">${k} <span class="pz-dim">${NAT[k]}</span></span>`).join("")]];
    const bars = yrs.length > 1 ? `<h4 class="pz-h4">Approved by year</h4><div class="pz-years">${yrs.map((y) => `<div><span>${y.year}</span><i><b style="width:${Math.max(0.8, (y.approved / top) * 100).toFixed(1)}%"></b></i><span>${n(y.approved)}</span></div>`).join("")}</div>` : "";
    return foldRow("visa", "Visa record", e.h1bApproved ? `${n(e.h1bApproved)} H-1B approved` : "", table(rows) + bars + `<p class="pz-src">From public government records.</p>`, open);
  };
  const paid = (job, open) => {
    const p = job.paid; if (!p) return "";
    return foldRow("paid", "Past pay", `${esc(p.median)} typical`, table([["Typical pay", esc(p.median)], ["Lowest to highest", `${esc(p.low)} to ${esc(p.high)}`], ["Role", p.title ? `<span data-ad>${esc(p.title)}</span>` : "All roles"], p.filings && ["Filings", n(p.filings)]]) + `<p class="pz-src">What <span data-ad>${esc(job.company)}</span> paid visa workers. From public government records.</p>`, open);
  };
  const footHtml = (job, open) => { const f = record(job, open && open.visa) + paid(job, open && open.paid); return f ? `<div class="pz-foot">${f}</div>` : ""; };

  function render(el, job, hooks) {
    keepWords = new Set(String(job.company || "").split(/\s+/).map((x) => x.replace(/[^\w]/g, "")).concat(["I", "US", "AI", "API", "SQL"]));
    const meta = [job.category && `<span data-ad>${esc(job.category)}</span>`, job.posted && "Posted " + esc(job.posted)].filter(Boolean).map((x) => `<span>${x}</span>`).join("")
      + (job.showPosting && job.url ? `<a href="${esc(job.url)}" target="_blank" rel="noopener">View posting${I.out()}</a>` : "") + (job.metaExtra || "");
    glanceShut(el, true);   // a new job: the sheet of the last one goes with it, without the slide
    el.innerHTML = `<div class="pz">
      <div class="pz-dock"><div class="pz-dock-in">
        <div class="pz-scrim" data-act="glance-close" hidden></div>
        <aside class="pz-sheet" id="pzGlance" role="dialog" aria-modal="true" aria-label="At a glance" tabindex="-1" hidden>
          <button class="pz-icb pz-sheet-x" type="button" data-act="glance-close" aria-label="Close">${I.x()}</button>
          <div class="pz-sheet-body"></div>
        </aside></div></div>
      <header class="pz-bar">
        ${job.logoHtml}
        <div class="pz-id"><div class="pz-id-a"><div class="pz-co" data-ad>${esc(job.company)}</div><div class="pz-ind" data-ad${job.about ? "" : " hidden"}>${esc(job.about)}</div></div>
          <div class="pz-id-b" aria-hidden="true"><div class="pz-co" data-ad>${esc(job.title)}</div><div class="pz-ind" data-ad>${esc(job.company)}</div></div></div>
        <div class="pz-acts">
          <div class="pz-menu"><button class="pz-icb" type="button" data-act="menu" aria-label="More" aria-expanded="false">${I.dots()}</button><div class="pz-pop" hidden><button type="button" data-act="dismiss">Not interested</button></div></div>
          <button class="pz-icb pz-save${job.saved ? " is-saved" : ""}" type="button" data-act="save" aria-label="Save" aria-pressed="${job.saved ? "true" : "false"}">${I.mark()}</button>
          ${job.mainBtn}</div>
      </header>
      <div class="pz-top"><h1 class="pz-title" data-title data-ad>${esc(job.title)}</h1>
        <p class="pz-meta">${meta}</p>
      </div>
      <div class="pz-cols"></div></div>`;
    el._seat = null;
    if (hooks && hooks.tab) el._tab = hooks.tab;
    fill(el, job);
    wire(el, job, hooks || {});
  }
  // The body under the header: drawn again when the description arrives, so the header (and its
  // logo) never blinks.
  function fill(el, job, open) {
    const mk = marker(job), A = organise(job), hasShort = A.main.length > 0 && A.cut;
    const s = A.main.map((x) => `<section class="pz-sec"><h3 class="pz-h">${x.head}</h3><div data-ad>${blocks(x.blocks, mk)}</div></section>`).join("");
    const g = glance(job), sb = skills(job) + benefits(job);
    const sw = hasShort ? `<div class="pz-sw" role="tablist"><button type="button" role="tab" aria-selected="true" data-view="short">Key parts</button><button type="button" role="tab" aria-selected="false" data-view="full">Full ad</button></div>` : "";
    const note = job.loading ? `<p class="pz-note">Loading the description…</p>` : job.note ? `<p class="pz-note">${job.note}</p>` : "";
    const ind = el.querySelector(".pz-id-a .pz-ind"); if (ind) { ind.textContent = job.about || ""; ind.hidden = !job.about; }
    el.querySelector(".pz-cols").innerHTML = `
        <div class="pz-text">
          <div class="pz-nar pz-nar-top">${brief(job)}</div>
          <div class="pz-read">${sw}
          ${hasShort ? `<div class="pz-view" data-v="short">${s}</div>` : ""}<div class="pz-view" data-v="full"${hasShort ? " hidden" : ""}>${full(job, mk)}</div>${note}</div>
          <div class="pz-foot-slot">${footHtml(job, open)}</div>
        </div>
        <aside class="pz-side"><div class="pz-side-in">${g}${sb}</div></aside>`;
    glanceKeep(el);
    if (el._seat) el._seat();
  }

  /* ---------- The At a glance sheet (2026-12-16): folded panes only ----------
     The side column itself moves into the sheet while it is open and back once it has slid out, so
     the facts, skills, gaps plan and benefits exist once (an opened plan or Show more stays open).
     The sheet lives in a sticky, zero-height dock at the top of the pane's scroll, sized to the
     pane's visible height, so it covers what the person sees wherever they have scrolled to; the
     dock clips it, so the sheet waiting off the right edge never widens the pane. The slide itself
     is ui/static/slide_sheet.js, shared with the Tracker panel.
     The way in is an edge tab, like a drawer handle (#glanceTab, Kofi's pick of 2026-12-16): it sits
     on the pane's outer right edge and sticks out into the gutter, centred on the visible part of
     the pane. It lives in the Jobs view, outside the list-and-pane box (whose rounded clip would cut
     it), and is placed here from the pane's measured edges. While the sheet is open it rides on the
     sheet's left edge (it takes .is-in in the same frame as the sheet, so the same 340ms slide moves
     it), flipped to face the other way, and a click on it closes the sheet. */
  const gParts = (el) => ({ sheet: el.querySelector(".pz-sheet"), scrim: el.querySelector(".pz-scrim"), body: el.querySelector(".pz-sheet-body"), tab: el._tab || null, dock: el.querySelector(".pz-dock-in") });
  const gOpen = (el) => { const s = el.querySelector(".pz-sheet"); return !!(s && root.SJSlide && root.SJSlide.isOpen(s)); };
  const folded = (el) => { const b = el.querySelector(".pz-nar-top"); return !!b && b.getClientRects().length > 0; };   // the fact row above the ad shows only in the folded layout (CSS)
  const gSize = (el) => { const d = el.querySelector(".pz-dock-in"); if (d) d.style.height = Math.max(0, Math.min(el.clientHeight, root.innerHeight || el.clientHeight)) + "px"; };
  const MAUD = 96;   // Maud's default seat: a 72px ball 16px in from the window's bottom right corner, plus a gap
  /** Where the edge tab goes. Pure, so tests/js/test_job_pane.js pins it.
   *  m.feed: the list-and-pane box, m.dock: the pane's inner box (the sheet's frame), m.view: the
   *  Jobs view (its box, scroll and clientWidth), all in window px; m.tab: {w, h}; m.sheetW: the
   *  sheet's width; m.win: {w, h}. Returns left and top in the view's scrolled coordinates, and dx,
   *  how far the tab moves to ride on the open sheet's left edge. */
  function tabPlace(m) {
    const v = m.view, f = m.feed, w = m.tab.w, h = m.tab.h, gap = 12;
    // over the box's own 1px border, sticking out; never past the view's right edge (its scrollbar, the rail)
    const x = Math.min(f.right - 1, v.left + v.clientWidth - w);
    const top = Math.max(f.top, v.top), bottom = Math.min(f.bottom, v.bottom, m.win.h);
    let low = bottom - gap;
    if (x + w > m.win.w - MAUD) low = Math.min(low, m.win.h - MAUD);   // clear of Maud
    const y = Math.max(top + gap, Math.min((top + bottom) / 2 - h / 2, low - h));
    // open: its right edge on the sheet's left border, never past the pane's left edge (the list)
    const ox = Math.max(m.dock.left, m.dock.right - m.sheetW - w + 1);
    return { left: Math.round(x - v.left + v.scrollLeft), top: Math.round(y - v.top + v.scrollTop), dx: Math.round(ox - x) };
  }
  // Show the tab only on a folded pane with a job in it, and put it in its place.
  function tabSync(el) {
    const t = el._tab; if (!t) return;
    const show = !!el.querySelector(".pz") && folded(el);
    if (t.hidden === show) t.hidden = !show;
    if (!show) return;
    const view = t.offsetParent, feed = el.parentElement, dock = el.querySelector(".pz-dock-in"), sheet = el.querySelector(".pz-sheet");
    if (!view || !feed || !dock) return;
    const V = view.getBoundingClientRect(), d = dock.getBoundingClientRect();
    const p = tabPlace({ feed: feed.getBoundingClientRect(), dock: d, tab: { w: t.offsetWidth, h: t.offsetHeight },
      view: { left: V.left, top: V.top, bottom: V.bottom, clientWidth: view.clientWidth, scrollLeft: view.scrollLeft, scrollTop: view.scrollTop },
      sheetW: sheet && !sheet.hidden ? sheet.offsetWidth : Math.min(320, 0.9 * d.width), win: { w: root.innerWidth, h: root.innerHeight } });
    t.style.left = p.left + "px"; t.style.top = p.top + "px"; t.style.setProperty("--gx", p.dx + "px");
  }
  function tabWire(el) {
    const t = el._tab; if (!t) return;
    t.setAttribute("aria-controls", "pzGlance");
    t.onclick = () => { if (gOpen(el)) glanceShut(el); else glanceOpen(el); };
    if (el._tabWired) return;
    el._tabWired = true;
    const run = () => { el._tabRaf = 0; tabSync(el); };
    const again = () => { if (!el._tabRaf) el._tabRaf = root.requestAnimationFrame ? root.requestAnimationFrame(run) : setTimeout(run, 16); };
    const view = el.closest(".view"); if (view) view.addEventListener("scroll", again, { passive: true });
    root.addEventListener("resize", again);
    // the app empties the pane (no results): the tab goes with the job, an open sheet's keys too
    if (root.MutationObserver) new MutationObserver(() => {
      if (!el.querySelector(".pz") && el._gKey) { document.removeEventListener("keydown", el._gKey, true); el._gKey = null; }
      if (!el.querySelector(".pz") && el._gOut) { document.removeEventListener("pointerdown", el._gOut, true); el._gOut = null; }
      again();
    }).observe(el, { childList: true });
  }
  function glanceOpen(el) {
    const p = gParts(el), slide = root.SJSlide; if (!p.sheet || !slide || !folded(el)) return;
    const s = el.querySelector(".pz-side-in");
    if (s && s.parentElement !== p.body) { p.body.replaceChildren(s); p.body.scrollTop = 0; }
    gSize(el);
    if (p.tab) p.tab.setAttribute("aria-expanded", "true");
    if (!el._gKey) {
      el._gKey = (e) => {
        if (!gOpen(el)) return;
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); glanceShut(el); return; }
        if (e.key !== "Tab") return;
        const f = [...p.sheet.querySelectorAll("button:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])")].filter((x) => x && x.getClientRects().length && !x.closest("[hidden]"));
        if (!f.length) return;
        const i = f.indexOf(document.activeElement), n = f.length;
        e.preventDefault();
        f[i < 0 ? (e.shiftKey ? n - 1 : 0) : (i + (e.shiftKey ? n - 1 : 1)) % n].focus();
      };
      document.addEventListener("keydown", el._gKey, true);
    }
    // a press anywhere outside the sheet closes it (the tab is hidden while it is open)
    if (!el._gOut) {
      el._gOut = (e) => { if (gOpen(el) && !p.sheet.contains(e.target)) glanceShut(el); };
      document.addEventListener("pointerdown", el._gOut, true);
    }
    slide.slide(p.sheet, p.scrim, true, { ride: [p.tab] });
    tabSync(el);   // the sheet is unhidden now: its real width sets how far the tab travels
    el.querySelector(".pz-sheet-x").focus({ preventScroll: true });
  }
  // now: no slide (a new job, or the pane grew past the fold and the side column is back).
  function glanceShut(el, now) {
    if (el._gKey) { document.removeEventListener("keydown", el._gKey, true); el._gKey = null; }
    if (el._gOut) { document.removeEventListener("pointerdown", el._gOut, true); el._gOut = null; }
    const p = gParts(el); if (!p.sheet || !root.SJSlide) return;
    const was = gOpen(el);
    if (p.tab) p.tab.setAttribute("aria-expanded", "false");
    if (now && p.tab) p.tab.style.transition = "none";   // a new job: the tab is home at once, like the sheet
    root.SJSlide.slide(p.sheet, p.scrim, false, { now, ms: 460, ride: [p.tab], onHidden: () => glanceHome(el) });
    if (now && p.tab) { void p.tab.offsetWidth; p.tab.style.transition = ""; }
    if (was && !now && p.tab && !p.tab.hidden) p.tab.focus({ preventScroll: true });
  }
  // the column goes back beside the ad (or, when the body was drawn again meanwhile, the old copy goes)
  function glanceHome(el) {
    const p = gParts(el), s = p.body && p.body.querySelector(".pz-side-in"), aside = el.querySelector(".pz-side");
    if (!s) return;
    if (aside && !aside.querySelector(".pz-side-in")) { aside.append(s); s.style.top = ""; if (el._seat) el._seat(); }
    else s.remove();
  }
  // the body was drawn again (the description arrived) while the sheet is open: the new column goes in
  function glanceKeep(el) {
    const p = gParts(el); if (!p.body) return;
    if (gOpen(el)) { const s = el.querySelector(".pz-side .pz-side-in"); if (s) p.body.replaceChildren(s); }
    else if (p.sheet && p.sheet.hidden) p.body.replaceChildren();
  }
  // The visa record and past pay, once the employer's record has loaded (open rows stay open).
  function foot(el, job) {
    const slot = el.querySelector(".pz-foot-slot"); if (!slot) return;
    const open = {}; slot.querySelectorAll("[data-row]").forEach((b) => { open[b.dataset.row] = b.getAttribute("aria-expanded") === "true"; });
    slot.innerHTML = footHtml(job, open);
  }

  function wire(el, job, hooks) {
    const $ = (q) => el.querySelector(q), bar = $(".pz-bar");
    const side = () => $(".pz-side-in");
    const onScroll = () => { const t = $(".pz-title").getBoundingClientRect(), b = bar.getBoundingClientRect(); bar.classList.toggle("is-stuck", t.bottom < b.bottom - 4); };
    /* pack chips so rows do not end ragged: longest first fit, inside each group */
    const pack = () => el.querySelectorAll("[data-pack]").forEach((box) => {
      const gap = parseFloat(getComputedStyle(box).columnGap) || 0, W = box.clientWidth; if (!W || box._w === W) return; box._w = W;
      if (!box._kids) box._kids = [...box.children]; const rows = [];
      for (const c of box._kids) { const w = c.getBoundingClientRect().width; let r = rows.find((x) => x.w + gap + w <= W + 0.5); if (!r) rows.push(r = { w: -gap, c: [] }); r.w += gap + w; r.c.push(c); }
      box.append(...rows.flatMap((r) => r.c));
    });
    const seat = () => {
      if (gOpen(el)) { if (!folded(el)) glanceShut(el, true); else gSize(el); }   // grown past the fold: the column is back beside the ad
      tabSync(el);
      const s = side(); if (!s) return; pack(); const pin = bar.offsetHeight + 12, room = el.clientHeight - s.offsetHeight - 28; s.style.top = Math.min(pin, room) + "px";
    };
    el._seat = () => { seat(); if (el._ro && side()) el._ro.observe(side()); };
    tabWire(el);
    el.onscroll = onScroll; seat(); onScroll();
    if (el._ro) el._ro.disconnect();
    if (root.ResizeObserver) { el._ro = new ResizeObserver(seat); el._ro.observe(el); if (side()) el._ro.observe(side()); }
    /* the page itself never moves: every jump happens inside the pane */
    const hold = (fn) => { const S = [document.scrollingElement, ...(function* () { for (let x = el.parentElement; x; x = x.parentElement) yield x; })()].filter(Boolean).map((x) => [x, x.scrollTop]); fn(); S.forEach(([x, t]) => { if (x.scrollTop !== t) x.scrollTop = t; }); };
    el.onmousedown = (e) => { if (e.target.closest("[data-row],[data-view]")) e.preventDefault(); };
    /* the scrim is not a scroll handle: the ad under it stays where it was */
    const scrim = $(".pz-scrim"); if (scrim) scrim.addEventListener("wheel", (e) => e.preventDefault(), { passive: false });
    el.onclick = (e) => {
      if (e.target.closest(".pz-scrim")) { glanceShut(el); return; }
      const b = e.target.closest("button"); const pop = $(".pz-pop"), dots = $('[data-act="menu"]');
      if (!b || b.dataset.act !== "menu") { pop.hidden = true; dots.setAttribute("aria-expanded", "false"); }
      if (!b) return;
      if (b.dataset.view) { const v = b.dataset.view; el.querySelectorAll("[data-view]").forEach((x) => x.setAttribute("aria-selected", String(x === b))); el.querySelectorAll(".pz-view").forEach((x) => { x.hidden = x.dataset.v !== v; }); }
      else if (b.dataset.row) hold(() => {
        const open = b.getAttribute("aria-expanded") !== "true"; b.setAttribute("aria-expanded", String(open)); b.nextElementSibling.hidden = !open;
        if (open) { const y = b.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - bar.offsetHeight - 8; el.scrollTo({ top: Math.max(0, y), behavior: "smooth" }); }
      });
      else if (b.dataset.more === "in") { const sec = b.closest(".pz-sec"); sec.querySelectorAll("[data-x]").forEach((x) => { x.hidden = false; }); b.remove(); seat(); }
      else if (b.dataset.act === "menu") { pop.hidden = !pop.hidden; b.setAttribute("aria-expanded", String(!pop.hidden)); }
      else if (b.dataset.act === "places") { togglePlaces(b); seat(); }
      else if (b.dataset.act === "glance-close") glanceShut(el);
      else if (b.dataset.act && hooks.onAct) hooks.onAct(b.dataset.act, b, e);
    };
  }

  const api = { parseJd, kindOf, build, render, fill, foot, tidyPlace, placeLine, organise, tabPlace };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.JobPane = api;
})(typeof window !== "undefined" ? window : globalThis);
