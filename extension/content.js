// Runs on a job posting you're viewing (LinkedIn, Indeed, Glassdoor, Handshake, Dice, Google
// Jobs, ZipRecruiter, and the ATS pages). It reads the COMPANY NAME already on the page, asks
// the sponsor index (or your local SponsorJobs app) whether that employer sponsors visas, and
// shows small badges. It only READS the page you opened: no auto-scrolling, no auto-apply, no
// submitting. Just you, browsing, with extra info.
//
// Everything board-specific (which elements are the cards, where the company is, where our chip
// row goes, where the JD text is) lives in boards_core.js, one adapter per board; this file is
// the same for every board.

(function () {
  const HOST = location.hostname;
  const B = globalThis.TailorBoards;
  const BOARD = B ? B.detect(location) : null;    // this page's adapter, or null on an ATS page
  if (B) B.setEnv({ getComputedStyle: (el) => getComputedStyle(el) });
  const APP_URL = "http://127.0.0.1:57000/";                                 // the local app
  const INSTALL_URL = "https://github.com/KofiGilbert/sponsorjobs#install";  // the free app
  // Our mark (icons/icon.svg), inlined. It used to be loaded with chrome.runtime.getURL, which
  // needs the file listed under web_accessible_resources, and a page can probe that list to
  // fingerprint which extensions a visitor runs. Inlined, nothing is exposed and nothing is
  // fetched from the extension by the page.
  const LOGO_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">' +
    '<rect width="1024" height="1024" rx="230" fill="#1E5BFF"/>' +
    '<rect x="6" y="6" width="1012" height="1012" rx="226" fill="none" stroke="#fff" stroke-opacity=".1" stroke-width="12"/>' +
    '<path fill="#fff" fill-rule="evenodd" d="M252,150L712,150L812,250L812,834A40,40 0 0 1 772,874L252,874A40,40 0 0 1 212,834L212,190A40,40 0 0 1 252,150ZM364.3,658.2Q380.9,681 421.4,694.1Q463.7,707.8 510.8,704.5Q556,701.3 581.7,684.2Q591.8,677.5 596.1,669.9Q599.5,664.1 599.6,656.6Q599.7,651.6 596.9,647.5Q595.7,645.8 594,644Q588.6,638.3 578.1,631.7Q564.9,623.4 543,613.9Q528.9,607.8 497.7,595.8Q462.8,582.4 445.9,575Q415.8,561.8 395.5,548.6Q333.2,508 331.3,448.2Q329.9,399.6 356.8,365Q380,335.1 422.5,318.6Q455.3,305.9 501.8,300.6Q524.1,298.1 551.1,297.1Q557.4,296.9 561.7,292.4Q566,287.9 566,281.6L566,257.8Q566,252.5 569.8,248.7Q573.6,244.9 578.9,244.9Q582.5,244.9 585.5,246.7L723.1,328.4Q727.7,331.1 729,336.3Q730.4,341.5 727.6,346.1Q726,348.9 723.1,350.6L585.5,432.3Q580.9,435 575.8,433.7Q570.6,432.4 567.8,427.8Q566,424.7 566,421.2L566,398.7Q566,395.7 564.9,392.8Q563.7,390 561.5,387.8Q559.3,385.6 556.5,384.4Q553.6,383.3 550.6,383.3Q550.2,383.3 549.9,383.3Q486.6,386 453.5,398.8Q433.3,406.6 424.8,417.7Q416.7,428 417.2,445.5Q417.5,453 423.8,460.7Q430.1,468.5 442.4,476.5Q456.8,485.9 480.4,496.2Q495.5,502.8 528.6,515.5Q561.4,528.2 577.2,535Q605.1,547.1 623.9,558.9Q682.7,595.9 685.5,650.6Q687,684.4 670.7,712.7Q656.2,737.9 629.3,755.8Q584.7,785.5 516.8,790.2Q453.1,794.7 395,775.9Q327.8,754.2 294.8,708.8Q289.7,701.9 287.7,693.6Q285.7,685.2 287.1,676.8Q288.4,668.3 292.9,661Q297.3,653.7 304.2,648.7Q311.2,643.7 319.5,641.7Q327.8,639.7 336.2,641Q344.7,642.4 352,646.8Q359.3,651.3 364.3,658.2Z"/>' +
    '<path fill="#C9D8FF" d="M712,150L712,228Q712,250 734,250L812,250Z"/>' +
    '</svg>';
  const LOGO = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(LOGO_SVG);

  const clean = (s) => (s || "").replace(/\s+/g, " ").trim().replace(/\s*·.*$/, "");
  const esc = (s) => String(s).replace(/[&<>"]/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const titleize = (s) => (s || "").replace(/[-_]+/g, " ").replace(/\b\w/g, c => c.toUpperCase()).trim();

  function atsCompanyFromUrl() {
    const seg = location.pathname.split("/").filter(Boolean)[0];
    if (!seg) return null;
    if (HOST.includes("greenhouse.io") || HOST.includes("lever.co") || HOST.includes("ashbyhq.com"))
      return titleize(seg);
    return null;
  }

  // The employer, from the page's own STRUCTURED data rather than its CSS.
  //
  // This exists because the extension silently did nothing on LinkedIn. It looked for class
  // names like ".job-details-jobs-unified-top-card__company-name", which are LinkedIn's
  // internal CSS and change whenever they redeploy. When none matched, pickTarget() returned
  // {} and no badge ever appeared: no error, no log, just silence, on the single most
  // important site we support. Written once, quietly dead ever since.
  //
  // schema.org JobPosting is the same data the page shows a search engine. It survives a
  // redesign, because the redesign is the CSS. Tried FIRST for that reason, with the class
  // names kept below only as a fallback.
  function companyFromJsonLd() {
    for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
      let data;
      try { data = JSON.parse(el.textContent || "{}"); } catch { continue; }
      // A page may ship one object, an array, or an @graph of them.
      const nodes = [].concat(data, data && data["@graph"] ? data["@graph"] : []).filter(Boolean);
      for (const n of nodes) {
        const t = n && n["@type"];
        const isJob = t === "JobPosting" || (Array.isArray(t) && t.includes("JobPosting"));
        if (!isJob) continue;
        const org = n.hiringOrganization;
        const name = typeof org === "string" ? org : (org && org.name);
        if (name) return { company: clean(name), location: locFromJsonLd(n) };
      }
    }
    return null;
  }

  // The role's location from the same structured data. It gates the visa badge (a US-only
  // instrument says nothing about a job in London), so it has to be as reliable as the name.
  function locFromJsonLd(job) {
    const l = job.jobLocation;
    const first = Array.isArray(l) ? l[0] : l;
    const a = first && first.address;
    if (!a) return "";
    const parts = [a.addressLocality, a.addressRegion, a.addressCountry]
      .map(x => (typeof x === "string" ? x : (x && x.name) || ""))
      .filter(Boolean);
    return parts.join(", ");
  }

  // The ROLE's location, which gates the badge. Sponsor data is per employer, so without
  // this a Spotify listing in London was badged "H-1B sponsor": true of Spotify, useless
  // for that job, and an invitation to spend an application on an impossibility. When we
  // cannot read a location the app withholds the badge rather than guess.
  function pickLocation() {
    // The board's own hooks; on an ATS page a couple of generic ones. ATS boards vary too much
    // for a reliable selector; the app's own feed already has the location for these, and a
    // wrong guess here costs more than a missing badge.
    const sels = (BOARD && BOARD.locationSelectors) || ['[class*="location"]', '[data-ui="job-location"]'];
    for (const s of sels) {
      const el = document.querySelector(s);
      const text = el && clean(el.textContent);
      if (text && text.length < 80) return text;
    }
    return "";
  }

  // Return {el, name, location}: the OPEN job's employer, read the board's own way.
  //
  // The board adapter's posting() reads its pane's hooks (Indeed's inlineHeader-companyName,
  // Dice's job-detail-header-card). Where a board has no such hook, or it is missing, the
  // employer comes from the board's own URL SHAPE, not its CSS: on LinkedIn's
  // /jobs/search-results/ (where people actually browse) there is no structured data, and the
  // class names we relied on had changed, so the extension found nothing and did nothing. A
  // URL is a far more stable contract than a class name: LinkedIn cannot stop linking a company
  // to /company/<slug> without breaking their own product, whereas
  // ".job-details-jobs-unified-top-card__company-name" changes on a whim. The company link
  // CLOSEST to the job title wins (boards_core.companyNearTitle), because the page is full of
  // other employer links: the "people you can reach out to" cards, the hiring team, ads.
  function postingCompany() {
    if (!BOARD) return null;
    let p = null;
    try { p = BOARD.posting && BOARD.posting(document); } catch { p = null; }
    if (p && p.company && p.anchor)
      return { el: p.anchor, name: clean(p.company), location: p.location || locationNear(p.anchor) };
    if (!BOARD.companyHref) return null;
    const best = B.companyNearTitle(document, BOARD.companyHref);
    if (!best) return null;
    return { el: best, name: clean(best.textContent), location: locationNear(best) };
  }

  // The role's location, from the same card as the employer.
  //
  // Without this the LinkedIn path sent an EMPTY location, and empty read as "not in the
  // US", so a Dallas job was badged "Sponsors in the US, not this role". Reading it matters
  // as much as reading the name: the location is what decides whether the visa applies.
  //
  // LinkedIn writes it as plain text near the title ("Dallas, TX · Reposted 2 weeks ago"),
  // so we look for a "City, ST" shape in the job card rather than for a class name, which is
  // the thing that keeps changing.
  function locationNear(companyEl) {
    // Search up from the TITLE first, then from the company link.
    //
    // The first attempt only climbed from the company link, and on the real page the
    // location is a sibling of the <h1> ("Portfolio Manager" / "Dallas, TX · Reposted 2
    // weeks ago"), not of the company name. So it kept coming back empty and every badge
    // read "location unclear" on jobs whose location is in plain sight.
    //
    // Climbing from each in turn, smallest scope first, means we read the meta line of THIS
    // job rather than the first "City, ST" anywhere in a list of twenty other jobs.
    const h1 = document.querySelector("h1");
    for (const start of [h1, companyEl]) {
      const hit = locationInAncestors(start);
      if (hit) return hit;
    }
    return "";
  }

  // The host page's own text in `node`, without anything we injected. Our badges and the
  // sponsorship box sit right beside the company name; counted as page text they pushed the
  // card past the 400-character "this is still one job" limit before the climb reached
  // "Chicago, IL", and the badge said "location unclear" on a job that plainly says Chicago
  // (2026-10-10). The extension was tripping over its own words.
  function pageText(node) {
    let text = node.textContent || "";
    node.querySelectorAll && node.querySelectorAll(
      ".tailor-badges, .tailor-sponsor-profile, .tailor-match-wrap, .tailor-corner, [class^='tailor-'], [class*=' tailor-']"
    ).forEach(e => { const t = e.textContent; if (t) text = text.split(t).join(" "); });
    return text;
  }

  function locationInAncestors(startEl) {
    if (!startEl) return "";
    // The element we started from is the title, and textContent has no separators, so the
    // parent reads "Portfolio ManagerDallas, TX · Reposted...". Subtracting the title's own
    // text first is what turns "Manager Dallas, TX" into "Dallas, TX".
    const own = (startEl.textContent || "").trim();
    // Widen one level at a time and stop at the first match: the nearest enclosing box that
    // contains a location is this job's card, not the whole results list of other cities.
    let node = startEl;
    for (let i = 0; i < 6 && node; i++) {
      let text = pageText(node);
      // STOP once we have climbed out of this job's card. A card's meta line is short; a
      // thousand characters means we are reading the whole results list, and then the first
      // "City, ST" we find belongs to SOMEBODY ELSE'S job. Caught in testing: a role with no
      // location was handed "Fort Worth, TX" from a different listing further up the page.
      // That is the same crime as the Dallas lie, just better disguised: confidently wrong.
      if (text.length > 400) break;
      if (node !== startEl && own) text = text.split(own).join(" ");
      const hit = locationInText(text);
      if (hit) return hit;
      node = node.parentElement;
    }
    return "";
  }

  // A "City, ST" shape in a run of text (shared with the card readers in boards_core.js). A city
  // is at most a few capitalised words, so it is bounded: an unbounded match swallowed the
  // sentence in front of it ("Bank Portfolio Manager Dallas, TX"); "Remote - US" has no city to
  // trim; "London, England" is read too, so we can say NOT-US with confidence rather than shrug.
  const locationInText = (text) => (B ? B.locationInText(text) : "");

  function pickTarget() {
    const sels = (BOARD && BOARD.companySelectors) || [];
    // The board's own reader FIRST: the pane's hooks, or the employer link nearest the title.
    // Pass the location through. Dropping it here is what produced the lie: an empty location
    // read as "not in the US" and badged a Dallas job as out of reach.
    const near = postingCompany();
    if (near) return { company: near.name, anchor: near.el, location: near.location || "" };
    // 1. The page's own structured data. Survives a redesign; the class names below don't.
    const ld = companyFromJsonLd();
    if (ld && ld.company) {
      const anchor = sels.map(s => document.querySelector(s)).find(Boolean)
        || document.querySelector("h1")
        || document.body.firstElementChild;
      if (anchor) return { company: ld.company, anchor, location: ld.location || "" };
    }
    // 2. The site's CSS classes. Kept because they put the badge in exactly the right place
    //    when they DO match, but never trusted as the only way to read a company name.
    for (const s of sels) {
      const el = document.querySelector(s);
      const name = el && clean(el.textContent);
      if (name) return { company: name, anchor: el };
    }
    // 3. The URL, for ATS boards whose company IS the path (/lever.co/spotify).
    const ats = atsCompanyFromUrl();
    if (ats) return { company: ats, anchor: document.querySelector("h1, h2") || document.body.firstElementChild };
    return {};
  }

  // The names a person reads on a chip. The app shows the same three (H-1B, Green Card, STEM OPT);
  // here E-Verify is named outright, as the job screeners students compare us with do, with the
  // STEM-OPT meaning in the tooltip.
  const CHIP = { "H-1B": "H-1B", "GREEN-CARD": "Green Card", "STEM-OPT": "E-Verify", "CAP-EXEMPT": "Cap-exempt" };
  const CHIP_TIP = {
    "H-1B": "This employer has had H-1B petitions approved (public USCIS data).",
    "GREEN-CARD": "This employer has sponsored green cards (certified PERM cases, public DOL data).",
    "STEM-OPT": "Enrolled in E-Verify: STEM OPT extension possible here",
    "CAP-EXEMPT": "Likely cap-exempt: H-1B without the lottery (university, nonprofit research, or hospital employer)",
  };
  // The employer's record as chip codes. `visa` is only filled when the role is known to be in
  // the US; when the location could not be read, the record still exists, so read it from the
  // profile and say so in the tooltip rather than hiding it behind a grey "location unclear" chip.
  function employerCodes(data) {
    if (data.visa && data.visa.length) return data.visa.map(v => v.code);
    const p = data.profile || {};
    const codes = [];
    if (p.h1b_approvals > 0) codes.push("H-1B");
    if (p.perm_certs > 0) codes.push("GREEN-CARD");
    if (p.e_verify) codes.push("STEM-OPT");
    if (p.cap_exempt) codes.push("CAP-EXEMPT");
    return codes;
  }
  function chipHTML(code, extraTip) {
    const tip = (CHIP_TIP[code] || code) + (extraTip ? " " + extraTip : "");
    return `<span class="tailor-badge tb-${esc(code)}" title="${esc(tip)}">${esc(CHIP[code] || code)}</span>`;
  }

  function badgesHTML(data) {
    if (!data || data.ok === false) {
      if (data && data.error === "cant_reach_app")
        return `<span class="tailor-badge tb-off" title="The sponsor data couldn't be downloaded. Check your connection, or open the SponsorJobs app, which has its own copy.">Visa data offline</span>`;
      return "";
    }
    if (!data.matched)
      return `<span class="tailor-badge tb-none" title="No H-1B or green-card (PERM) sponsorship history found for this employer in USCIS/DOL data">No sponsor record</span>`;
    // The employer sponsors and we KNOW this role is elsewhere: the visas say nothing about it.
    // Only when role_in_us is exactly false; never on a location we merely failed to read.
    if (data.sponsor_employer && data.role_in_us === false)
      return `<span class="tailor-badge tb-none" title="This employer sponsors US visas, but this role is not in the US, so H-1B and PERM do not apply to it">Sponsors in the US, not this role</span>`;
    const unread = data.role_in_us == null;
    const chips = employerCodes(data).map(c => chipHTML(c,
      unread ? "We could not read this role's location; this is the employer's US record." : "")).join("");
    // The badges come from the extension's own index now; tailoring still needs the app. With
    // no app answering, the link offers the free install instead of a dead localhost page.
    const tailor = data.app === false
      ? `<a class="tailor-badge tb-tailor" href="${INSTALL_URL}" target="_blank" rel="noopener" title="Install the free SponsorJobs app to tailor your CV to this job">Tailor my CV ↗</a>`
      : `<a class="tailor-badge tb-tailor" href="${APP_URL}" target="_blank" rel="noopener" title="Tailor your CV to this job in the SponsorJobs app">Tailor my CV ↗</a>`;
    return chips + tailor;
  }

  // The rich sponsorship PROFILE for the open posting: H-1B volume + how recent, green-card (PERM)
  // volume, E-Verify, cap-exempt. This is the depth that beats a yes/no checker, drawn entirely from
  // the public USCIS/DOL data the app already holds. Employer-level, with the honest caveat inline.
  function sponsorProfileHTML(data) {
    const p = data && data.profile;
    if (!p || !data.matched) return "";
    const rows = [];
    if (p.h1b_approvals > 0)
      rows.push(`<div class="tailor-sp-row"><span class="tailor-sp-k">H-1B</span> ${Number(p.h1b_approvals).toLocaleString()} approved petitions${p.fy_range ? " · " + esc(p.fy_range) : ""}</div>`);
    if (p.perm_certs > 0)
      rows.push(`<div class="tailor-sp-row"><span class="tailor-sp-k">Green card</span> ${Number(p.perm_certs).toLocaleString()} certified PERM cases</div>`);
    if (p.e_verify)
      rows.push(`<div class="tailor-sp-row"><span class="tailor-sp-k">E-Verify</span> enrolled (STEM OPT extension possible here)</div>`);
    if (p.cap_exempt)
      rows.push(`<div class="tailor-sp-row"><span class="tailor-sp-k">Cap-exempt</span> likely: H-1B without the lottery (university, nonprofit research, or hospital)</div>`);
    if (!rows.length) return "";
    return `<div class="tailor-sponsor-profile"><div class="tailor-sp-hd">Sponsorship profile${data.matched_name ? " · " + esc(data.matched_name) : ""}</div>${rows.join("")}<div class="tailor-sp-foot">Historical public USCIS/DOL data, not a promise this role sponsors.</div></div>`;
  }

  // Where our block goes: the row the board adapter's header() names (on LinkedIn's job pane,
  // the first row of the stacked header column, found from the Apply button up; on Dice, the
  // header card's company row), so it sits under the title and cannot squeeze anything.
  // Elsewhere: after the nearest block-level ancestor of the anchor.
  function blockSlot(anchor) {
    let el = anchor;
    for (let i = 0; i < 10 && el.parentElement && el.parentElement !== document.body; i++) {
      const cs = getComputedStyle(el.parentElement);
      const rowish = cs.display === "contents" || cs.display.startsWith("inline") ||
        ((cs.display === "flex" || cs.display === "inline-flex") && !cs.flexDirection.startsWith("column")) ||
        (cs.display === "grid" && cs.gridTemplateColumns.split(" ").length > 1);
      if (!rowish) return el;
      el = el.parentElement;
    }
    return el;
  }
  function placeBlocks(anchor, blocks) {
    let head = null;
    try { head = BOARD && BOARD.header ? BOARD.header(document) : null; } catch { head = null; }
    let at = (head && head.parentElement) ? head : blockSlot(anchor);
    for (const b of blocks) { at.insertAdjacentElement("afterend", b); at = b; }
  }

  function render(anchor, data) {
    document.querySelectorAll(".tailor-badges, .tailor-sponsor-profile").forEach(e => e.remove());
    const html = badgesHTML(data);
    if (!html) return;
    const wrap = document.createElement("div");
    wrap.className = "tailor-badges";
    wrap.innerHTML = html;
    const blocks = [wrap];
    const prof = sponsorProfileHTML(data);          // posting-level detail; cards keep the compact badge
    if (prof) {
      const holder = document.createElement("div");
      holder.innerHTML = prof;
      blocks.push(holder.firstElementChild);
    }
    placeBlocks(anchor, blocks);
    LAST = { data, company: (data && data.matched_name) || "", stance: LAST.stance };
    paintCorner();
  }

  // ---- What THIS ad says about sponsorship (the role's own words outrank the employer's record) --
  // The badges above are the employer's public history. The ad can still say "This position is not
  // eligible for visa sponsorship" (U.S. Bank, 2026-10-10), and that sentence decides the role. Read
  // the whole description with the app's own reader (adstance_core.js) and put the answer FIRST in
  // the row, with the sentence on hover. Idempotent, so it catches a description that loads late.
  const JD_SELS = ['[class*="jobs-description"]', '[class*="job-details"] [class*="description"]',
                   '[class*="posting-description"]', '[data-testid="jobDescriptionText"]',
                   '#jobDescriptionText', '[class*="job-description"]', 'article', 'main', '#content'];
  function readFullJD() {
    // The board's own description block first; the generic ATS selectors otherwise.
    try { const t = BOARD && BOARD.description ? BOARD.description(document) : ""; if (t) return t; } catch {}
    const sels = JD_SELS;
    for (const s of sels) {
      const el = document.querySelector(s);
      const t = el && el.innerText;
      if (t && t.replace(/\s+/g, " ").trim().length > 200) return t.slice(0, 40000);
    }
    return "";
  }
  let lastStanceKey = "";
  function mountStance() {
    const row = document.querySelector(".tailor-badges");
    const A = globalThis.TailorAdStance;
    if (!row || !A) return;
    const jd = readFullJD();
    const r = jd ? A.adStance(jd) : { stance: A.UNKNOWN, sentence: "" };
    const key = r.stance + "|" + r.sentence;
    if (key === lastStanceKey && row.querySelector(".tb-stance")) return;
    lastStanceKey = key;
    row.querySelectorAll(".tb-stance, .tailor-ad-quote").forEach(e => e.remove());
    // "restricted" (US citizenship / green card / clearance required) closes the role exactly
    // like a "no": the employer's history badges after it describe other roles, so they dim.
    const closed = r.stance === A.NOT_OFFERED || r.stance === A.RESTRICTED;
    row.classList.toggle("tailor-role-no", closed);
    LAST.stance = r;
    paintCorner();
    const c = A.stanceChip(r);                    // label, class, tooltip, shortened quote
    if (!c) return;                               // the ad says nothing: the employer badges stand alone
    // The role's own answer is the one that matters: a grey employer-level chip ("No sponsor
    // record", "location unclear") next to it only muddles it. Visa badges stay, dimmed.
    if (closed) row.querySelectorAll(".tb-none").forEach(e => e.remove());
    const chip = document.createElement("span");
    chip.className = `tailor-badge tb-stance ${c.cls}`;
    chip.textContent = c.label;
    chip.title = c.title;
    row.insertAdjacentElement("afterbegin", chip);
    // The ad's own sentence in the open, as a small grey line under the chips, so the proof is
    // on the page and not only on hover (what the job screeners students compare us with do).
    if (c.quote) {
      const q = document.createElement("div");
      q.className = "tailor-ad-quote";
      q.textContent = `The ad says: \u201c${c.quote}\u201d`;
      row.appendChild(q);
    }
  }

  // ============================ P6: match score + skills + in-list + filters ============
  const P = () => window.TailorParity;   // pure decision logic (parity_core.js), loaded first
  const send = (msg) => new Promise((res) => {
    try { chrome.runtime.sendMessage(msg, (r) => { if (chrome.runtime.lastError) return res(null); res(r); }); }
    catch { res(null); }
  });

  // The JD text on the OPEN posting, for the profile-vs-JD match. Read from the description block;
  // bounded, and only when it's a real description (not a nav blurb).
  function readJD() {
    const full = readFullJD();
    if (full) return full.replace(/\s+/g, " ").trim().slice(0, 6000);
    const sels = JD_SELS;
    for (const s of sels) {
      const el = document.querySelector(s);
      const t = el && el.textContent.replace(/\s+/g, " ").trim();
      if (t && t.length > 200) return t.slice(0, 6000);
    }
    return "";
  }

  function matchPillHTML(m) {
    if (!m) return "";
    if (m.needApp)
      return `<a class="tailor-badge tb-off" href="${INSTALL_URL}" target="_blank" rel="noopener" title="The match score and skills check run in the free SponsorJobs app on your computer">${esc(m.text)}</a>`;
    if (m.needProfile)
      return `<a class="tailor-badge tb-off" href="http://127.0.0.1:57000/" target="_blank" rel="noopener" title="Open SponsorJobs and build your CV once, then your match shows here">${esc(m.text)}</a>`;
    return `<span class="tailor-match-pill tm-${esc(m.cls)}" title="${esc(m.note)} (${esc(m.skills)})">${esc(m.text)}</span>`;
  }

  function skillsPanelHTML(plan) {
    if (!plan) return "";
    const chip = (s, covered) =>
      `<span class="tailor-skill ${covered ? "sk-have" : "sk-miss"}" title="${covered ? "in your profile" : "not in your profile"}">${esc(s.term)}</span>`;
    const group = (label, items) => items.length
      ? `<div class="tailor-skills-row"><span class="tailor-skills-lab">${label}</span>${items.map(s => chip(s, s.covered)).join("")}</div>` : "";
    const req = group("Required", plan.required), opt = group("Optional", plan.optional);
    if (!req && !opt) return "";
    return `<div class="tailor-skills"><div class="tailor-skills-hd">JD skills, covered vs missing (keyword estimate)</div>${req}${opt}</div>`;
  }

  // Add the match pill + skills panel to the badge row on the open posting.
  async function enhancePosting() {
    const jd = readJD();
    if (!jd) return;
    const cov = await send({ type: "match", jd });
    if (!cov || !P()) return;
    const row = document.querySelector(".tailor-badges");
    if (!row) return;
    document.querySelectorAll(".tailor-match-wrap").forEach(e => e.remove());
    const m = P().matchBadge(cov);
    const plan = P().highlightTerms(cov);
    const html = matchPillHTML(m) + skillsPanelHTML(plan);
    if (!html) return;
    // Drawn inside a CLOSED shadow root: the person sees it, the page's own scripts cannot read
    // which of the posting's terms are in their profile (the page's styles do not reach it
    // either, so its look comes along: MATCH_CSS, the same rules as content.css).
    const wrap = document.createElement("div");
    wrap.className = "tailor-match-wrap";
    const root = wrap.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>${MATCH_CSS}</style><div class="tailor-match-in">${html}</div>`;
    row.insertAdjacentElement("afterend", wrap);
  }
  const MATCH_CSS = `
.tailor-match-in { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; width: 100%;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
.tailor-badge { display: inline-flex; align-items: center; font-size: 11px; font-weight: 700; letter-spacing: 0.02em;
  line-height: 1.6; padding: 2px 9px; border-radius: 999px; border: 1px solid transparent; white-space: nowrap; cursor: help; }
.tailor-badge.tb-off { color: #b54708; background: #fffaeb; border-color: #fedf89; font-weight: 600; text-decoration: none; cursor: pointer; }
.tailor-match-pill { display: inline-flex; align-items: center; font-size: 11.5px; font-weight: 800;
  padding: 2px 10px; border-radius: 999px; border: 1px solid transparent; cursor: help; }
.tailor-match-pill.tm-high { color: #067647; background: #ecfdf3; border-color: #abefc6; }
.tailor-match-pill.tm-mid  { color: #b54708; background: #fffaeb; border-color: #fedf89; }
.tailor-match-pill.tm-low  { color: #b42318; background: #fef3f2; border-color: #fecdca; }
.tailor-skills { flex-basis: 100%; margin-top: 2px; padding: 8px 10px; background: #f9fafb; border: 1px solid #e4e7ec;
  border-radius: 10px; font-size: 11.5px; }
.tailor-skills-hd { color: #667085; font-weight: 600; margin-bottom: 6px; }
.tailor-skills-row { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; margin-top: 4px; }
.tailor-skills-lab { font-size: 10.5px; font-weight: 700; color: #475467; text-transform: uppercase; margin-right: 4px; }
.tailor-skill { display: inline-flex; font-size: 11px; font-weight: 600; padding: 1px 8px; border-radius: 999px; cursor: help; }
.tailor-skill.sk-have { color: #067647; background: #ecfdf3; border: 1px solid #abefc6; }
.tailor-skill.sk-miss { color: #98a2b3; background: #f2f4f7; border: 1px dashed #d0d5dd; }`;

  // ---- In-list: badge each card in a results list (every board adapter has cards) ----------
  const isList = () => !!BOARD;
  function cardEls() {
    if (!BOARD) return [];
    try { return BOARD.cards(document) || []; } catch { return []; }
  }
  function cardInfo(card) {
    // The board's own reader (LinkedIn by line position, Dice by data-testid, ...); the generic
    // hooks below only when it cannot read the card, e.g. an older LinkedIn card with a link.
    try { const bi = BOARD && BOARD.cardInfo(card); if (bi && bi.company) return bi; } catch {}
    // a[href*="/co/"] is ZipRecruiter's company link; /company/ is LinkedIn's. querySelector
    // with a list returns the first match in DOM order, so an unrelated board ignores the ones
    // that don't apply.
    const compEl = card.querySelector('[class*="company"] , a[href*="/company/"], a[href*="/co/"], [data-testid*="company"], [class*="companyName"]');
    const company = compEl && clean(compEl.textContent);
    const locEl = card.querySelector('[class*="location"], [class*="metadata"], [data-testid*="location"], [class*="companyLocation"], a[href*="location="]');
    const location = locEl ? clean(locEl.textContent) : "";
    const snipEl = card.querySelector('[class*="snippet"], [class*="job-snippet"], [class*="description"], ul');
    const jd = snipEl ? (snipEl.textContent || "").replace(/\s+/g, " ").trim().slice(0, 3000) : "";
    const anchor = card.querySelector('a[class*="title"], a[href*="/jobs/view"], a[href*="/job/"], a[data-jk], [class*="jobTitle"] a, h2') || compEl;
    return { company, location, jd, anchor: anchor || card };
  }
  async function badgeCard(card, info) {
    const data = await send({ type: "lookup", company: info.company, location: info.location });
    if (!P()) return;
    const b = P().sponsorBadge(data || { ok: false });
    // Per-card match only when the card carries a real snippet (a title-only "0%" would mislead).
    let m = null, pct = null;
    if (info.jd && info.jd.length > 120) {
      const cov = await send({ type: "match", jd: info.jd });
      m = cov && P().matchBadge(cov);
      if (m && typeof m.pct === "number") pct = m.pct;
    }
    // Remember the card's signals for the filter bar and the "Sponsored only" toggle. `record`
    // is null until the lookup has actually answered, and a null is never hidden.
    card._tailor = { codes: b.codes || [], role_in_us: data && data.role_in_us, matchPct: pct,
                     record: P().hasSponsorRecord(data) };
    const parts = [];
    const codes = data && data.matched && data.role_in_us !== false ? employerCodes(data) : [];
    if (codes.length) parts.push(...codes.map(c => chipHTML(c)));
    else if (b.text && b.kind !== "off") parts.push(`<span class="tailor-badge tb-none">${esc(b.text)}</span>`);
    if (m && !m.needProfile && !m.needApp) parts.push(`<span class="tailor-match-pill tm-${esc(m.cls)}" title="${esc(m.note)}">${esc(m.text)}</span>`);
    if (!parts.length) return;
    card.querySelectorAll(".tailor-card-badges").forEach(e => e.remove());
    const wrap = document.createElement("div");
    wrap.className = "tailor-badges tailor-card-badges";
    wrap.innerHTML = parts.join("");
    (info.slot || info.anchor.closest("li, div, td, article") || card).appendChild(wrap);
  }
  async function scanList() {
    if (!isList()) return;
    // A card is re-read when its text changes (LinkedIn recycles card elements as you scroll).
    const key = (c) => (c.innerText || "").replace(/\s+/g, " ").slice(0, 60);
    const cards = cardEls().filter(c => c.dataset.tailorScanned !== key(c)).slice(0, 40);
    for (const card of cards) {
      card.dataset.tailorScanned = key(card);
      // A recycled element now shows a DIFFERENT job: forget the old job's signals and show the
      // card until this one's lookup answers, so the toggle never hides a job on stale data.
      card._tailor = null;
      card.style.display = "";
      const info = cardInfo(card);
      if (info.company) { try { await badgeCard(card, info); } catch {} }
      // Applied as each card's lookup lands, not after the whole scan: a card still waiting
      // must never hold up the ones already answered.
      applyFilter();
    }
    if (cardEls().length) ensureFilterBar();
    // Re-applied on every pass (not only on a toggle): LinkedIn re-renders cards as you scroll
    // and a freshly rendered card must obey the toggle too. Styling only: display:none on our
    // side, nothing clicked, nothing scrolled, nothing asked of the site.
    applyFilter();
  }

  // ---- Filter bar: sponsorship chips + match-rate slider (client-side, honest gating) ----
  // Plus "Sponsored only" (the corner panel): hide cards whose employer has NO sponsorship
  // record (no H-1B, no green card, no E-Verify). Cards whose lookup has not answered stay
  // visible. The choice persists in chrome.storage.local.
  const FILTER = { chips: [], minMatch: 0, sponsoredOnly: false, summary: null };
  const SPONSORED_ONLY_KEY = "sj_sponsored_only";
  function applyFilter() {
    if (!P()) return;
    const cards = cardEls();
    for (const card of cards) {
      const c = card._tailor;
      if (!c) continue;                                   // not scored yet, never hide it
      card.style.display = P().cardPasses(c, FILTER) ? "" : "none";
    }
    FILTER.summary = cards.length ? P().listSummary(cards.map(c => c._tailor), FILTER) : null;
    paintCorner();                                         // the "Hiding N of M" count
  }
  function setSponsoredOnly(on) {
    FILTER.sponsoredOnly = !!on;
    try { chrome.storage.local.set({ [SPONSORED_ONLY_KEY]: FILTER.sponsoredOnly }); } catch {}
    applyFilter();
  }
  function loadSponsoredOnly() {
    try {
      chrome.storage.local.get(SPONSORED_ONLY_KEY, (r) => {
        if (chrome.runtime.lastError || !r) return;
        FILTER.sponsoredOnly = !!r[SPONSORED_ONLY_KEY];
        applyFilter();
      });
    } catch {}
  }
  function ensureFilterBar() {
    if (document.querySelector(".tailor-filterbar")) return;
    const bar = document.createElement("div");
    bar.className = "tailor-filterbar";
    bar.innerHTML =
      `<span class="tailor-fb-lab">SponsorJobs filters</span>` +
      ["H-1B", "E-VERIFY", "PERM"].map(c =>
        `<button class="tailor-fb-chip" data-chip="${c}" type="button">${c}</button>`).join("") +
      `<label class="tailor-fb-slider">Match &ge; <b class="tailor-fb-val">0%</b>` +
      `<input type="range" min="0" max="100" step="10" value="0" class="tailor-fb-range"></label>`;
    document.body.appendChild(bar);
    bar.querySelectorAll(".tailor-fb-chip").forEach(btn => btn.addEventListener("click", () => {
      const c = btn.dataset.chip, i = FILTER.chips.indexOf(c);
      if (i >= 0) { FILTER.chips.splice(i, 1); btn.classList.remove("on"); }
      else { FILTER.chips.push(c); btn.classList.add("on"); }
      applyFilter();
    }));
    const range = bar.querySelector(".tailor-fb-range"), val = bar.querySelector(".tailor-fb-val");
    range.addEventListener("input", () => { FILTER.minMatch = +range.value; val.textContent = range.value + "%"; applyFilter(); });
  }

  // ---- Our mark in the corner. A fixed button that never touches the page's layout; clicking
  // it opens a small panel with this job's sponsorship facts and a link to the app. ----
  let LAST = { data: null, stance: null, company: "" };
  function cornerPanelHTML() {
    const d = LAST.data, st = LAST.stance, A = globalThis.TailorAdStance;
    const rows = [];
    const sc = st && A && A.stanceChip(st);
    if (sc) {
      const yes = sc.stance === A.OFFERED;
      rows.push(`<div class="tailor-cp-row ${yes ? "cp-yes" : "cp-no"}"><b>${esc(sc.label)}</b><div class="tailor-cp-q">\u201c${esc(st.sentence)}\u201d</div></div>`);
    }
    if (d && d.matched) {
      const p = d.profile || {};
      const facts = [];
      if (p.h1b_approvals > 0) facts.push(`<b>H-1B</b> ${Number(p.h1b_approvals).toLocaleString()} approved${p.fy_range ? ", " + esc(p.fy_range) : ""}`);
      if (p.perm_certs > 0) facts.push(`<b>Green card</b> ${Number(p.perm_certs).toLocaleString()} PERM cases`);
      if (p.e_verify) facts.push(`<b>E-Verify</b> enrolled (STEM OPT extension possible here)`);
      if (p.cap_exempt) facts.push(`<b>Cap-exempt</b> likely: H-1B without the lottery`);
      rows.push(`<div class="tailor-cp-row"><div class="tailor-cp-co">${esc(d.matched_name || LAST.company)}</div>${facts.map(f => `<div>${f}</div>`).join("")}<div class="tailor-cp-foot">Public USCIS/DOL records, not a promise this role sponsors.</div></div>`);
    } else if (d && d.ok !== false) {
      rows.push(`<div class="tailor-cp-row">No H-1B or green-card record for this employer.</div>`);
    } else if (d && d.error === "cant_reach_app") {
      rows.push(`<div class="tailor-cp-row">Couldn't load the sponsor data. Check your connection, or open the SponsorJobs app.</div>`);
    }
    if (GRANTED === false)
      rows.length = 0, rows.push(`<div class="tailor-cp-row">SponsorJobs is not enabled on ${esc(BOARD.name)} yet. Click the SponsorJobs icon in the toolbar and press <b>Enable on ${esc(BOARD.name)}</b>; nothing on this page is read until then.</div>`);
    else if (!rows.length) rows.push(`<div class="tailor-cp-row">Open a job to see its sponsorship facts.</div>`);
    // On a results list: the "Sponsored only" toggle and what it is hiding right now.
    if (isList() && GRANTED) {
      const s = FILTER.summary;
      const count = FILTER.sponsoredOnly && s ? `Hiding ${s.hidden} of ${s.total}` : "";
      rows.push(`<label class="tailor-cp-row tailor-cp-toggle" title="Hide results whose employer has no sponsorship record (no H-1B, no green card, no E-Verify). Results still being looked up stay visible.">` +
        `<input type="checkbox" class="tailor-cp-sponsored"${FILTER.sponsoredOnly ? " checked" : ""}> Sponsored only` +
        `<span class="tailor-cp-count">${esc(count)}</span></label>`);
    }
    const open = d && d.app === false
      ? `<a class="tailor-cp-open" href="${INSTALL_URL}" target="_blank" rel="noopener">Get the free SponsorJobs app ↗</a>`
      : `<a class="tailor-cp-open" href="${APP_URL}" target="_blank" rel="noopener">Open SponsorJobs ↗</a>`;
    return `<div class="tailor-cp-hd"><img src="${LOGO}" alt=""> SponsorJobs</div>${rows.join("")}
      ${open}`;
  }
  function paintCorner() {
    if (!document.body || !chrome.runtime || !chrome.runtime.id) return;   // extension context gone
    let c = document.querySelector(".tailor-corner");
    if (!c) {
      c = document.createElement("div");
      c.className = "tailor-corner";
      c.innerHTML = `<button class="tailor-corner-btn" type="button" title="SponsorJobs: visa sponsorship facts for this job"><img src="${LOGO}" alt="SponsorJobs"></button><span class="tailor-corner-note" hidden></span><div class="tailor-corner-panel" hidden></div>`;
      document.body.appendChild(c);
      c.querySelector(".tailor-corner-btn").addEventListener("click", () => {
        const p = c.querySelector(".tailor-corner-panel");
        p.hidden = !p.hidden;
        if (!p.hidden) p.innerHTML = cornerPanelHTML();
      });
      // The panel is re-rendered from HTML on every paint, so the toggle is handled here, once,
      // by delegation, rather than wired to an element that is about to be replaced.
      c.querySelector(".tailor-corner-panel").addEventListener("change", (e) => {
        const t = e && e.target;
        if (t && t.classList && t.classList.contains("tailor-cp-sponsored")) setSponsoredOnly(t.checked);
      });
    }
    const p = c.querySelector(".tailor-corner-panel");
    if (p && !p.hidden) p.innerHTML = cornerPanelHTML();
    // A small count beside the mark while the toggle is on, so a shorter list is never a mystery.
    const note = c.querySelector(".tailor-corner-note"), s = FILTER.summary;
    if (note) {
      const show = FILTER.sponsoredOnly && isList() && !!s;
      note.hidden = !show && GRANTED !== false;
      note.textContent = GRANTED === false ? `Enable on ${BOARD.name} from the SponsorJobs icon`
        : show ? `Sponsored only: hiding ${s.hidden} of ${s.total}` : "";
    }
    const A = globalThis.TailorAdStance, st = LAST.stance && A ? LAST.stance.stance : null;
    c.classList.toggle("is-no", st === A.NOT_OFFERED || st === A.RESTRICTED);
    c.classList.toggle("is-yes", st === A.OFFERED);
  }

  // ---- Per-board grant. The boards beyond LinkedIn are optional_host_permissions: the person
  // enables each one from the popup ("Enable on Indeed"). Until the background says this board
  // is granted, nothing on the page is read; the corner mark only says where to enable it.
  // GRANTED is true outright on LinkedIn and on the ATS pages (not optional), null while asking.
  let GRANTED = !(BOARD && BOARD.optional) ? true : null;
  async function checkGrant() {
    const r = await send({ type: "board_grant", board: BOARD.id });
    GRANTED = !!(r && r.ok && r.granted);
    if (GRANTED) { run(); return; }
    send({ type: "board_pending", board: BOARD.id });   // so the popup offers THIS board first
    paintCorner();
  }
  try {
    if (chrome.runtime.onMessage) chrome.runtime.onMessage.addListener((m) => {
      if (m && m.type === "board_granted" && BOARD && (!m.board || m.board === BOARD.id)) { GRANTED = true; run(); }
    });
  } catch {}

  let last = null;
  function run() {
    if (!GRANTED) { paintCorner(); return; }
    paintCorner();
    const { company, anchor, location: ldLoc } = pickTarget();
    if (company && anchor) {
      // Prefer the location from structured data (same source as the company, same
      // reliability); fall back to scraping the page for it.
      const location = ldLoc || pickLocation();
      const key = company + "|" + location;   // a new role at the same employer must re-ask
      if (!(key === last && document.querySelector(".tailor-badges"))) {
        last = key;
        try {
          chrome.runtime.sendMessage({ type: "lookup", company, location }, (data) => {
            if (chrome.runtime.lastError) return;   // worker asleep; next mutation retries
            render(anchor, data || { ok: false });
            lastStanceKey = ""; mountStance();
            // Match pill + skills first, then hang the referral action off that row.
            enhancePosting();
          });
        } catch (_) { /* extension context invalidated on reload */ }
      }
    }
    mountStance();                                   // the ad's own stance, as soon as its text is on the page
    scanList().catch(() => {});                      // P6: in-list badges + filter bar
  }

  let t = null;
  const debounced = () => { clearTimeout(t); t = setTimeout(run, 500); };
  // Re-read on mutation only: a React board (Handshake, Dice, Google) renders late and as the
  // person scrolls, and that is the one and only trigger. Nothing is ever asked of the page.
  new MutationObserver(debounced).observe(document.body, { childList: true, subtree: true });
  if (isList()) loadSponsoredOnly();                // the saved "Sponsored only" choice
  if (GRANTED === null) checkGrant(); else run();
})();
