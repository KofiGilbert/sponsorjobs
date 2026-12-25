// Maud on the website (site/maud-chat.js) end to end in headless Chromium, against the local fake of
// the /site/* API (tests/js/site_maud_fake.js). The site is served with its real _headers, CSP
// included; requests to https://api.sponsorjobs.ai are answered by the fake and the Turnstile
// script is a stub. Run by tests/test_site_maud_chat.py. SJ_SHOTS=<dir> also saves screenshots.
"use strict";
const path = require("path"), fs = require("fs");
const ROOT = path.join(__dirname, "..", "..");
const SITE = path.join(ROOT, "site");
const { createFake, serveSite, TEAM_PHOTO, PHOTO_PATH, teammate } = require("./site_maud_fake.js");
const API = "https://api.sponsorjobs.ai";
const GREET_SITE = "Hi! I'm Maud, your SponsorJobs assistant. How can I help you today?";
const GREET_PRICING = GREET_SITE;   // one greeting on every page
const CHIPS = ["How do I start using SponsorJobs?", "How do I find jobs that sponsor visas?", "What does the free trial include?"];
// user agents for the device checks (site/maud-chat.js deviceKind); the desktop run is a Mac
const UA = {
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  mobile: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
};
const DOWNLOAD = { mac: "Download for Mac", windows: "Download for Windows", linux: "Download for Linux" };
const CHIPS_PRICING = ["Which plan is right for me?", "What do I get with Pro?", "Is there a student plan?"];
const AMA = teammate(API, "a1b2c3d4e5f6a7b8c9d0e1f2", "Ama");
const SAM = teammate(API, "f0e1d2c3b4a5968778695a4b", "Sam", false);
const assert = (c, m) => { if (!c) throw new Error(m); };
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found (shell-electron devDependency)");
}
const SHOTS = process.env.SJ_SHOTS || "";
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + ".png") });
}

const TURNSTILE_STUB = `window.turnstile = { _w: {}, _n: 0,
  render(el, o) { const id = "w" + (++this._n); this._w[id] = o; window.__tsRenders = (window.__tsRenders || 0) + 1;
    setTimeout(() => o.callback("tok-" + id + "-" + Date.now()), 30); return id; },
  reset(id) { window.__tsResets = (window.__tsResets || 0) + 1; const o = this._w[id]; setTimeout(() => o.callback("tok-reset-" + Date.now()), 30); },
  remove() {} };`;

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };

async function wire(ctx, fake, seen) {
  // the site's own live data (job counts, release links) is not part of this test
  await ctx.route(/^https:\/\/(feed\.sponsorjobs\.ai|api\.github\.com|static\.cloudflareinsights\.com)\//, (route) => route.abort());
  await ctx.route("https://challenges.cloudflare.com/**", (route) => {
    seen.turnstile = (seen.turnstile || 0) + 1;
    route.fulfill({ status: 200, contentType: "text/javascript", body: TURNSTILE_STUB });
  });
  await ctx.route("https://api.sponsorjobs.ai/**", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    if (PHOTO_PATH.test(new URL(req.url()).pathname)) {
      seen.photos = (seen.photos || 0) + 1;
      return route.fulfill({ status: 200, headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=31536000, immutable" }, body: TEAM_PHOTO });
    }
    let body = {};
    try { body = req.postData() ? JSON.parse(req.postData()) : {}; } catch (e) { body = {}; }
    const [status, json] = fake.handle(req.method(), req.url(), body);
    if (req.url().includes("/site/chat")) await new Promise((r) => setTimeout(r, 250));
    route.fulfill({ status, headers: { ...CORS, "Content-Type": "application/json" }, body: JSON.stringify(json) });
  });
  await ctx.addInitScript(() => {
    window.__maudPeekMs = -1;   // the pop-out questions stay off unless a test turns them on
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective + " " + e.blockedURI));
  });
}
const chats = (fake) => fake.log.filter((l) => l.path === "/site/chat");
const lastMsg = (page) => page.locator(".mc-list > .mc-msg:not(.is-typing)").last();
async function sendText(page, text) {
  await page.fill("#mc-in", text);
  await page.press("#mc-in", "Enter");
  await page.waitForFunction(() => !document.querySelector(".mc-list .is-typing"));
}

(async () => {
  const { chromium } = findPlaywright();
  const srv = await serveSite(SITE, 0);
  const BASE = "http://127.0.0.1:" + srv.address().port;
  const browser = await chromium.launch();
  const errors = [];
  try {
    // ---- desktop -----------------------------------------------------------------------------------
    const fake = createFake(), seen = {};
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, userAgent: UA.mac });
    await wire(ctx, fake, seen);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error" && !/favicon|ERR_|Failed to load resource|feed\.sponsorjobs\.ai|api\.github\.com/.test(m.text())) errors.push(m.text()); });
    await page.goto(BASE + "/index.html");
    await page.waitForSelector(".mc-bubble");
    assert(await page.isVisible(".mc-bubble"), "the bubble shows");
    assert(await page.isHidden("#maud-chat"), "the panel never opens by itself");
    assert(!seen.turnstile, "Turnstile is not loaded with the page");
    const bb = await page.locator(".mc-bubble").boundingBox();
    assert(bb.x + bb.width <= 1440 - 16 && bb.y + bb.height <= 900 - 16, "bubble sits bottom-right inside the window");
    await page.waitForTimeout(400);
    await shot(page, "01-desktop-bubble");

    await page.click(".mc-bubble");
    await page.waitForSelector("#maud-chat:not([hidden])");
    assert(await page.evaluate(() => document.activeElement.id) === "mc-in", "focus goes to the input");
    const greet = await page.textContent(".mc-list .mc-msg.is-maud");
    assert(greet.trim() === GREET_SITE, "greeting: " + greet);
    assert(JSON.stringify(await page.locator(".mc-chip").allTextContents()) === JSON.stringify(CHIPS), "the home page chips");
    assert((await page.textContent(".mc-name")) === "Maud", "header name");
    assert((await page.textContent(".mc-sub")) === "AI assistant", "header line");
    assert(await page.locator(".mc-head .mc-av img[src='/img/maud-look-c.webp']").count() === 1, "Maud's face in the header");
    assert(await page.locator(".mc-list .mc-by").count() === 0, "no by-lines while only Maud is here");
    // AI first: nothing in the panel offers a person before Maud has answered
    assert(!(await page.textContent("#maud-chat")).includes("Talk to a person"), "no person offered up front");
    assert(await page.locator(".mc-foot").count() === 0, "no footer link");
    await page.waitForFunction(() => window.__tsRenders === 1);
    assert(seen.turnstile === 1, "Turnstile loads once, when the panel opens");
    assert(fake.log.filter((l) => l.path === "/site/event" && l.body.type === "open").length === 1, "one open event");
    await page.waitForTimeout(300);
    await shot(page, "02-panel-greeting-chips");

    // a chip: the first message carries the bot check token, the language and the page
    await page.click(".mc-chip >> text=What does the free trial include?");
    await page.waitForSelector(".mc-cta");
    const c1 = chats(fake)[0].body;
    assert(c1.message === "What does the free trial include?" && /^tok-/.test(c1.turnstile || "") && c1.page === "/index.html" && c1.lang, "first chat body: " + JSON.stringify(c1));
    assert(c1.device === "mac", "the device goes with the question: " + c1.device);
    assert(/^[A-Za-z0-9_-]{22,}$/.test(c1.session), "session id shape");
    assert(await page.isHidden(".mc-chips"), "chips go after the first question");
    const ans = lastMsg(page);
    assert(await ans.locator("ul li").count() === 3, "bullets render as a list");
    assert(await ans.locator('a.mc-link[href="https://sponsorjobs.ai/pricing.html"]').count() === 1, "a site link renders as a link");
    assert((await ans.locator(".mc-cta").textContent()) === "Download for Mac", "the download button names the visitor's computer");
    assert((await ans.locator(".mc-cta").getAttribute("href")) === "/download.html", "trial goes to the download page");
    await page.waitForTimeout(250);
    await shot(page, "03-answer-trial");

    // server words never become markup, and unsafe links stay words
    await sendText(page, "show me markup");
    assert(!chats(fake)[1].body.turnstile, "only the first message carries the bot check token");
    const mk = lastMsg(page);
    assert(await mk.locator("b, img").count() === 0, "no markup from the server");
    assert((await mk.textContent()).includes("<b>bold</b>"), "markup shows as words");
    assert(await mk.locator("a").count() === 1 && (await mk.locator("a").getAttribute("href")) === "/pricing.html", "only the site link is a link");
    assert(!(await page.evaluate(() => window.__pwned)), "nothing ran");

    // Shift+Enter is a new line, Enter sends
    await page.fill("#mc-in", "");
    await page.type("#mc-in", "line one");
    await page.keyboard.press("Shift+Enter");
    await page.type("#mc-in", "line two");
    assert((await page.inputValue("#mc-in")) === "line one\nline two", "Shift+Enter adds a line");
    await page.fill("#mc-in", "");
    assert(await page.getAttribute("#mc-in", "maxlength") === "1000", "1000 characters at most");

    // 403 bot check: the check runs again and the message is sent once more
    const before = chats(fake).length;
    await sendText(page, "botcheck please");
    assert(chats(fake).length === before + 2, "retried once after bot_check");
    assert(/^tok-reset-/.test(chats(fake)[before + 1].body.turnstile || ""), "the retry carries a fresh token");
    assert(await page.evaluate(() => window.__tsResets) === 1, "Turnstile was reset");
    assert(!(await lastMsg(page).textContent()).includes("couldn't"), "the retry got an answer");

    // 503: the error line and a Talk to a person button
    await sendText(page, "is it down");
    assert((await lastMsg(page).textContent()).includes("I couldn't answer just now. Try again in a moment."), "503 line");
    assert(await lastMsg(page).locator(".mc-pill").count() === 0, "the widget never adds a person by itself");

    // 429: only the server's words
    await sendText(page, "spam spam");
    assert((await lastMsg(page).textContent()).trim() === "Thanks, our team has your messages and will reply soon.", "429 shows the server's reply");

    // the hand-off form, prefilled with the last question
    await sendText(page, "Can I talk to a person?");
    assert(await page.locator(".mc-pill").count() === 0, "the first ask gets Maud's help, not a person");
    assert((await lastMsg(page).textContent()).includes("What do you need help with?"), "Maud asks what they need");
    await sendText(page, "Can I talk to a person?");
    assert(await lastMsg(page).locator(".mc-pill").count() === 1, "asking again offers the team (server action)");
    await lastMsg(page).locator(".mc-pill").click();
    await page.waitForSelector(".mc-card");
    assert(await page.evaluate(() => document.activeElement.type) === "email", "focus moves to the email box");
    assert((await page.inputValue(".mc-card textarea")) === "Can I talk to a person?", "message prefilled with the last question");
    await page.fill(".mc-card input[type=email]", "priya.n@example.com");
    await page.waitForTimeout(150);
    await shot(page, "04-handoff-form");
    await page.fill(".mc-card input[type=email]", "priya@invalid.test");
    await page.click(".mc-card .mc-go");
    await page.waitForSelector(".mc-err:not([hidden])");
    assert((await page.textContent(".mc-err")) === "Check the email address.", "400 shows a plain line");
    await page.fill(".mc-card input[type=email]", "priya.n@example.com");
    await page.click(".mc-card .mc-go");
    await page.waitForSelector(".mc-ref");
    const thanks = await lastMsg(page).textContent();
    assert(thanks.includes("Thanks. Someone from our team will reply here and by email, usually within a day.") && /Reference SJ-\d+/.test(thanks), "thanks line: " + thanks);
    assert(await page.locator(".mc-card").count() === 0, "the form closes");
    const ho = fake.log.find((l) => l.path === "/site/handoff" && l.body.email === "priya.n@example.com").body;
    assert(ho.message === "Can I talk to a person?" && ho.session === c1.session, "handoff body");
    await page.waitForTimeout(150);
    await shot(page, "05-handoff-thanks");

    // the focus trap, then Esc closes and focus returns to the bubble
    for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
    assert(await page.evaluate(() => !!document.activeElement.closest("#maud-chat")), "Tab stays in the panel");
    for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+Tab");
    assert(await page.evaluate(() => !!document.activeElement.closest("#maud-chat")), "Shift+Tab stays in the panel");
    await page.keyboard.press("Escape");
    assert(await page.isHidden("#maud-chat"), "Esc closes");
    await page.waitForTimeout(250);
    assert(await page.evaluate(() => document.activeElement.classList.contains("mc-bubble")), "focus returns to the bubble");

    // the trial button counts a click and goes to the download page; the chat comes along
    await page.click(".mc-bubble");
    await Promise.all([page.waitForURL(/download/), page.locator(".mc-cta").first().click()]);
    await page.waitForTimeout(200);
    assert(fake.log.some((l) => l.path === "/site/event" && l.body.type === "trial_click"), "trial_click event");
    // the download page is short: its footer Maud may already be on screen, and then the bubble steps aside
    await page.waitForSelector(".mc-bubble:not(.is-away), .foot-maud.is-chat");
    assert(await page.isHidden("#maud-chat"), "a new page does not open the chat");
    await page.click((await page.$(".mc-bubble:not(.is-away)")) ? ".mc-bubble" : ".foot-maud");
    assert(await page.locator(".mc-list .mc-msg.is-user").count() >= 5, "the chat is drawn again on the next page");
    assert(await page.isHidden(".mc-chips"), "chips stay gone");
    await page.keyboard.press("Escape");

    // the footer's Maud: the bubble steps aside while it shows, and it opens the chat
    await page.goto(BASE + "/index.html");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForFunction(() => document.querySelector(".mc-bubble").classList.contains("is-away"));
    await page.waitForTimeout(300);
    assert(await page.evaluate(() => getComputedStyle(document.querySelector(".mc-bubble")).visibility) === "hidden", "bubble hidden near the footer's Maud");
    await shot(page, "08-footer-maud");
    await page.click(".foot-maud");
    await page.waitForSelector("#maud-chat:not([hidden])");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
    assert(await page.evaluate(() => document.activeElement.classList.contains("foot-maud")), "focus returns to the footer's Maud");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(() => !document.querySelector(".mc-bubble").classList.contains("is-away"));

    const csp = await page.evaluate(() => window.__csp);
    assert(!csp.length, "CSP violations: " + csp.join(", "));
    await ctx.close();

    // ---- our team takes over (mode "human") ------------------------------------------------------------
    const fake2 = createFake(), seen2 = {};
    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await wire(ctx2, fake2, seen2);
    const p2 = await ctx2.newPage();
    p2.on("pageerror", (e) => errors.push(String(e)));
    await p2.goto(BASE + "/pricing.html");
    await p2.click(".mc-bubble");
    assert((await p2.textContent(".mc-list .mc-msg.is-maud")).trim() === GREET_PRICING, "the pricing page's greeting");
    assert(JSON.stringify(await p2.locator(".mc-chip").allTextContents()) === JSON.stringify(CHIPS_PRICING), "the pricing page's own chips");
    await shot(p2, "09-pricing-greeting");
    await sendText(p2, "I need the team for this");
    assert((await p2.textContent(".mc-sub")) === "Waiting for a teammate", "header line while no teammate has replied");
    assert((await p2.textContent(".mc-name")) === "Maud", "still Maud's name while waiting");
    assert((await p2.getAttribute("#mc-in", "placeholder")) === "Write to our team", "placeholder in team mode");
    await p2.waitForSelector(".mc-card");
    assert((await p2.textContent(".mc-card-t")) === "What's the best email to reach you?", "email prompt");
    assert(await p2.locator(".mc-card textarea").count() === 0, "email only: the message is already sent");
    await p2.fill(".mc-card input[type=email]", "sam@example.com");
    await p2.click(".mc-card .mc-go");
    await p2.waitForSelector(".mc-ref");
    assert((await lastMsg(p2).textContent()).includes("Thanks. Someone from our team will reply here and by email, usually within a day."), "team thanks");
    await sendText(p2, "Also, do you cover Canada?");
    const note = await lastMsg(p2).textContent();
    assert(note.trim() === "Got it. Our team will reply here and by email.", "a later message gets the short receipt: " + note);
    assert(await p2.locator(".mc-card").count() === 0, "no second email form");
    const sess = await p2.evaluate(() => sessionStorage.getItem("sj_maud_session"));
    await shot(p2, "10-waiting-for-teammate");
    fake2.teamSays(sess, "Hi, this is Ama from SponsorJobs. We cover US jobs only for now, but the trial is a good way to see the roles.", AMA);
    await p2.keyboard.press("Escape");
    await p2.click(".mc-bubble");                                  // opening polls straight away
    await p2.waitForSelector(".mc-msg.is-team");
    assert(fake2.log.some((l) => l.path === "/site/case"), "polled /site/case");
    // "Ama joined the chat" just before her first reply; her name and photo on the reply and in the header
    const joinedLines = () => p2.locator(".mc-msg.is-joined").allTextContents();
    assert(JSON.stringify(await joinedLines()) === JSON.stringify(["Ama joined the chat"]), "joined line: " + (await joinedLines()));
    assert(await p2.evaluate(() => document.querySelector(".mc-msg.is-team").previousElementSibling.classList.contains("is-joined")), "joined line right before the reply");
    assert((await p2.textContent(".mc-msg.is-team .mc-by-name")) === "Ama", "team reply by-line names the teammate");
    assert((await p2.getAttribute(".mc-msg.is-team .mc-by-av img", "src")) === AMA.photo, "photo on the reply");
    assert((await p2.textContent(".mc-name")) === "Ama" && (await p2.textContent(".mc-sub")) === "SponsorJobs team", "header switches to the teammate");
    assert((await p2.getAttribute(".mc-head .mc-av img", "src")) === AMA.photo, "teammate's photo in the header");
    await p2.waitForFunction(() => { const i = document.querySelector(".mc-head .mc-av img"); return i && i.complete && i.naturalWidth > 0; });
    // Maud's messages now carry a by-line, the greeting included; the visitor's never do
    const maudMsgs = await p2.locator(".mc-msg.is-maud").count();
    assert(maudMsgs >= 2 && (await p2.locator(".mc-msg.is-maud > .mc-by").count()) === maudMsgs, "every Maud message labelled");
    assert((await p2.locator(".mc-msg.is-maud > .mc-by").first().textContent()) === "Maud, AI assistant", "Maud by-line words");
    assert(await p2.locator(".mc-msg.is-user .mc-by").count() === 0, "no by-line on the visitor's messages");
    await p2.waitForTimeout(250);
    await shot(p2, "07-team-mode");
    // the poll does not draw the same team message twice
    await p2.keyboard.press("Escape");
    await p2.click(".mc-bubble");
    await p2.waitForTimeout(400);
    assert(await p2.locator(".mc-msg.is-team").count() === 1, "team message drawn once");

    // ---- a team reply while the chat is closed: a count on the button, a card, "(1)" in the tab title
    await p2.keyboard.press("Escape");
    await ctx2.addInitScript(() => { window.__maudPollMs = 700; });
    await p2.goto(BASE + "/index.html");                           // another page of the site: the case carries on
    const title0 = await p2.title();
    assert(await p2.isHidden(".mc-badge") && await p2.isHidden(".mc-toast"), "nothing new: no count, no card");
    fake2.teamSays(sess, "Good news: we added Canada last week.\nMore details in the app.", AMA);
    await p2.waitForSelector(".mc-toast:not([hidden])", { timeout: 8000 });
    assert((await p2.textContent(".mc-toast-by")) === "Ama", "card names the teammate");
    assert((await p2.textContent(".mc-toast-text")) === "Good news: we added Canada last week.", "card shows the first line");
    assert((await p2.textContent(".mc-bubble .mc-badge")) === "1", "count on the button");
    assert((await p2.getAttribute(".mc-bubble", "aria-label")) === "Chat with Maud, 1 new message", "button label says it");
    assert((await p2.title()) === "(1) " + title0, "tab title: " + (await p2.title()));
    assert((await p2.textContent(".mc-live")) === "Ama: Good news: we added Canada last week.", "a screen reader hears it, with the name");
    await p2.waitForTimeout(200);
    await shot(p2, "08-team-reply-closed");
    // X dismisses the card; the count stays, and the card never comes back for the same reply
    await p2.click(".mc-toast-x");
    assert(await p2.isHidden(".mc-toast") && await p2.isVisible(".mc-bubble .mc-badge"), "X: card gone, count stays");
    await p2.goto(BASE + "/pricing.html");
    await p2.waitForTimeout(1600);
    assert(await p2.isHidden(".mc-toast"), "the same reply never pops up twice");
    assert((await p2.textContent(".mc-bubble .mc-badge")) === "1" && (await p2.title()).startsWith("(1) "), "count survives a page change");
    // a second teammate with no photo: card again (with their name), count 2; a click on the card
    // opens the chat at it and clears everything
    fake2.teamSays(sess, "Sam here, I can help with the Canada question too.", SAM);
    await p2.waitForFunction(() => document.querySelector(".mc-bubble .mc-badge").textContent === "2", null, { timeout: 8000 });
    assert((await p2.textContent(".mc-toast-by")) === "Sam", "card names the second teammate");
    await p2.click(".mc-toast-open");
    await p2.waitForSelector("#maud-chat:not([hidden])");
    assert(await p2.locator(".mc-msg.is-team").count() === 3, "all three team replies in the chat");
    assert(await p2.isHidden(".mc-bubble .mc-badge") && !(await p2.title()).startsWith("("), "opening clears the count and the title");
    assert(JSON.stringify(await joinedLines()) === JSON.stringify(["Ama joined the chat", "Sam joined the chat"]), "one joined line per teammate, drawn again after a page change");
    assert((await p2.textContent(".mc-name")) === "Sam" && (await p2.textContent(".mc-sub")) === "SponsorJobs team", "header shows the latest teammate");
    assert(await p2.locator(".mc-head .mc-av img").count() === 0 && await p2.locator(".mc-head .mc-av.is-person svg").count() === 1, "no photo: the person placeholder, never initials");
    assert((await p2.textContent(".mc-head .mc-av")).trim() === "", "no letters in the avatar");
    assert(await p2.locator(".mc-msg.is-team").last().locator(".mc-by-av svg").count() === 1, "placeholder on Sam's reply");
    await p2.waitForTimeout(250);
    await shot(p2, "11-teammate-no-photo");
    await p2.keyboard.press("Escape");
    // Ama writes again: no second joined line, and the header is Ama's again
    fake2.teamSays(sess, "Also, Ama here again.", AMA);
    await p2.waitForFunction(() => document.querySelector(".mc-bubble .mc-badge").textContent === "1", null, { timeout: 8000 });
    await p2.click(".mc-bubble");
    assert(JSON.stringify(await joinedLines()) === JSON.stringify(["Ama joined the chat", "Sam joined the chat"]), "no second joined line for Ama");
    assert((await p2.textContent(".mc-name")) === "Ama", "header back to Ama");
    // a reload draws the same chat and header
    await p2.reload();
    await p2.click(".mc-bubble");
    assert(JSON.stringify(await joinedLines()) === JSON.stringify(["Ama joined the chat", "Sam joined the chat"]), "joined lines after a reload");
    assert((await p2.textContent(".mc-name")) === "Ama" && (await p2.getAttribute(".mc-head .mc-av img", "src")) === AMA.photo, "header after a reload");
    assert(await p2.locator(".mc-msg.is-team").count() === 4, "four team replies, each once");
    assert((await p2.locator(".mc-msg.is-maud > .mc-by").count()) === (await p2.locator(".mc-msg.is-maud").count()), "Maud by-lines after a reload");
    await p2.keyboard.press("Escape");
    // our team closes the case: the closed chat stops asking
    fake2.teamCloses(sess);
    await p2.click(".mc-bubble"); await p2.waitForTimeout(900); await p2.keyboard.press("Escape");
    const n0 = fake2.log.filter((l) => l.path === "/site/case").length;
    await p2.waitForTimeout(2200);
    assert(fake2.log.filter((l) => l.path === "/site/case").length === n0, "a closed case is not polled while the chat is closed");
    await ctx2.close();

    // ---- an older team reply with no author: "SponsorJobs team", no joined line, no Maud by-line
    const fakeF = createFake();
    const ctxF = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await wire(ctxF, fakeF, {});
    const pF = await ctxF.newPage();
    pF.on("pageerror", (e) => errors.push(String(e)));
    await pF.goto(BASE + "/index.html");
    await pF.click(".mc-bubble");
    await sendText(pF, "I need the team for this");
    await pF.fill(".mc-card input[type=email]", "lee@example.com");
    await pF.click(".mc-card .mc-go");
    await pF.waitForSelector(".mc-ref");
    fakeF.teamSays(await pF.evaluate(() => sessionStorage.getItem("sj_maud_session")), "Thanks, we will look into it.");
    await pF.keyboard.press("Escape");
    await pF.click(".mc-bubble");
    // the poll here is the real 30 s one: opening the chat must look for replies at once
    await pF.waitForSelector(".mc-msg.is-team", { timeout: 5000 });
    assert((await pF.textContent(".mc-msg.is-team .mc-by")) === "SponsorJobs team", "no author: the team label");
    assert(await pF.locator(".mc-msg.is-team .mc-by-av").count() === 0, "no author: no face on the reply");
    assert(await pF.locator(".mc-msg.is-joined").count() === 0, "no author: no joined line");
    assert(await pF.locator(".mc-msg.is-maud > .mc-by").count() === 0, "no author: no Maud by-line");
    assert((await pF.textContent(".mc-name")) === "SponsorJobs team" && await pF.isHidden(".mc-sub"), "no author: the header says the team");
    assert(await pF.locator(".mc-head .mc-av.is-person svg").count() === 1, "no author: the person placeholder");
    await pF.waitForTimeout(200);
    await shot(pF, "12-team-no-author");
    await ctxF.close();

    // ---- a visitor who never reached our team never polls
    const fakeN = createFake();
    const ctxN = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await wire(ctxN, fakeN, {});
    await ctxN.addInitScript(() => { window.__maudPollMs = 500; });
    const pN = await ctxN.newPage();
    await pN.goto(BASE + "/index.html");
    await pN.waitForTimeout(2500);
    assert(!fakeN.log.some((l) => l.path === "/site/case"), "no case, no polling");
    await ctxN.close();

    // ---- a 400 px phone -------------------------------------------------------------------------------------
    const fake3 = createFake(), seen3 = {};
    const ctx3 = await browser.newContext({ viewport: { width: 400, height: 820 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await wire(ctx3, fake3, seen3);
    const p3 = await ctx3.newPage();
    p3.on("pageerror", (e) => errors.push(String(e)));
    for (const name of ["index.html", "pricing.html", "help.html", "privacy.html", "download.html", "404.html"]) {
      await p3.goto(BASE + "/" + name);
      await p3.waitForSelector(".mc-bubble");
      const w = await p3.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      assert(w[0] <= w[1], name + ": horizontal scroll at 400px " + w);
    }
    await p3.goto(BASE + "/index.html");
    await p3.waitForTimeout(300);
    await shot(p3, "06a-mobile-bubble");
    await p3.click(".mc-bubble");
    await p3.waitForSelector("#maud-chat:not([hidden])");
    await p3.waitForTimeout(400);                                 // the open animation ends
    const pb = await p3.locator("#maud-chat").boundingBox();
    assert(pb.x >= 0 && pb.x + pb.width <= 400 && pb.y >= 0 && pb.y + pb.height <= 820, "panel fits the phone: " + JSON.stringify(pb));
    const w2 = await p3.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    assert(w2[0] <= w2[1], "no horizontal scroll with the panel open");
    await p3.waitForTimeout(300);
    await shot(p3, "06-mobile-panel");
    await p3.click(".mc-chip >> text=What does the free trial include?");
    await p3.waitForSelector(".mc-cta");
    await p3.waitForTimeout(250);
    await shot(p3, "06b-mobile-answer");
    const csp3 = await p3.evaluate(() => window.__csp);
    assert(!csp3.length, "CSP violations on the phone: " + csp3.join(", "));
    await ctx3.close();

    // ---- each computer: the Home questions pop out, the steps are a real numbered list, and the
    // download button names the computer (none on a phone) -------------------------------------------
    for (const dev of ["mac", "windows", "linux", "mobile"]) {
      const fakeD = createFake(), seenD = {};
      const phone = dev === "mobile";
      const ctxD = await browser.newContext(phone
        ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA.mobile }
        : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, userAgent: UA[dev] });
      await wire(ctxD, fakeD, seenD);
      await ctxD.addInitScript(() => { window.__maudPeekMs = 200; });
      const pd = await ctxD.newPage();
      pd.on("pageerror", (e) => errors.push(String(e)));
      await pd.goto(BASE + "/index.html");
      await pd.waitForSelector(".mc-peek:not([hidden])", { timeout: 4000 });
      assert(JSON.stringify(await pd.locator(".mc-pq").allTextContents()) === JSON.stringify(CHIPS), dev + ": the Home questions pop out");
      await pd.waitForTimeout(400);
      await shot(pd, `10-${dev}-peek`);
      const qs = dev === "mac" ? ["How do I start using SponsorJobs?", "How do I find jobs that sponsor visas?", "How do I tailor my resume to a job?", "Which plan is right for me?"]
        : ["How do I start using SponsorJobs?"];
      for (const [n, q] of qs.entries()) {
        // a phone's pop-out is the card alone (no room for the questions): it opens the chat, whose chips ask
        if (n === 0 && phone) { await pd.click(".mc-peek-card"); await pd.click(`.mc-chip >> text=${q}`); }
        else if (n === 0) await pd.click(`.mc-pq >> text=${q}`);
        else { await pd.fill("#mc-in", q); await pd.press("#mc-in", "Enter"); }
        await pd.waitForFunction((k) => document.querySelectorAll(".mc-list .mc-msg.is-maud:not(.is-typing)").length >= k + 2, n);
        const body = chats(fakeD)[n].body;
        assert(body.device === dev, `${dev}: device sent as ${body.device}`);
        const a = lastMsg(pd);
        const plan = /plan/.test(q);
        assert(await a.locator("ol li").count() === (plan ? 0 : /sponsor/.test(q) ? 8 : /tailor/.test(q) ? 7 : 6), `${dev} ${q}: numbered steps`);
        if (plan) assert(await a.locator("ul li").count() === 3, "a plan answer is a short list, not steps");
        const first = plan ? "" : await a.locator("ol li").first().textContent();
        if (!plan) assert(phone ? /On your computer/.test(first) : first.includes(dev === "linux" ? "for Linux" : dev === "windows" ? "Windows PC" : "your Mac"), `${dev}: step 1 is ${first}`);
        if (phone) assert((await a.locator(".mc-text p").first().textContent()).startsWith("SponsorJobs is an app for your computer."), "the phone line first");
        if (!plan) {
          const sixth = await a.locator("ol li").nth(5).textContent();
          assert(/tailor/.test(q) ? sixth.startsWith("Paste a job description") : sixth === "Click Jobs on the left.", `${dev} ${q}: step 6 carries on from Home: ${sixth}`);
          assert((await a.locator("ol li").nth(4).textContent()) === "Follow the short tour. It ends on Home.", "step 5 ends on Home");
        }
        if (phone) assert(await a.locator(".mc-cta").count() === 0, "no download button on a phone");
        else {
          assert((await a.locator(".mc-cta").textContent()) === DOWNLOAD[dev], `${dev}: button words`);
          assert((await a.locator(".mc-cta").getAttribute("href")) === "/download.html", "the button goes to the download page");
        }
        await pd.evaluate(() => { const l = document.querySelector(".mc-list"); const m = [...l.querySelectorAll(".mc-msg.is-user")].pop(); l.scrollTop = m.offsetTop - 8; });
        await pd.waitForTimeout(250);
        await shot(pd, `11-${dev}-answer-${n + 1}`);
      }
      const cspD = await pd.evaluate(() => window.__csp);
      assert(!cspD.length, dev + ": CSP violations " + cspD.join(", "));
      await ctxD.close();
    }

    // ---- the page's questions pop out above the button (Kofi 12-23, after Intercom) --------------------
    const ctxP = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const fakeP = createFake();
    await wire(ctxP, fakeP, {});
    await ctxP.addInitScript(() => { window.__maudPeekMs = 300; });
    const pp = await ctxP.newPage();
    await pp.goto(BASE + "/pricing.html");
    await pp.waitForSelector(".mc-peek:not([hidden])", { timeout: 4000 });
    assert(JSON.stringify(await pp.locator(".mc-pq").allTextContents()) === JSON.stringify(CHIPS_PRICING), "the pricing questions pop out");
    assert((await pp.textContent(".mc-peek-card")).includes("How can I help you today?"), "the greeting card");
    const pbox = await pp.evaluate(() => { const r = document.querySelector(".mc-peek").getBoundingClientRect(), b = document.querySelector(".mc-bubble").getBoundingClientRect(); return [r.left >= 0, r.right <= innerWidth, r.top >= 0, r.bottom <= b.top]; });
    assert(pbox.every(Boolean), "on screen, above the button: " + pbox);
    await pp.waitForTimeout(400);
    await shot(pp, "07-peek-pricing");
    await pp.goto(BASE + "/index.html");
    await pp.waitForSelector(".mc-peek:not([hidden])", { timeout: 4000 });
    assert(JSON.stringify(await pp.locator(".mc-pq").allTextContents()) === JSON.stringify(CHIPS), "the next page has its own questions");
    // the footer's Maud on screen: the questions step aside with the button, and come back
    await pp.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await pp.waitForFunction(() => document.querySelector(".mc-peek").classList.contains("is-away"));
    assert(await pp.isHidden(".mc-peek"), "hidden while the footer's Maud shows");
    await pp.evaluate(() => window.scrollTo(0, 0));
    await pp.waitForSelector(".mc-peek:not(.is-away)", { state: "visible" });
    await pp.click(".mc-pq >> text=What does the free trial include?");
    await pp.waitForSelector("#maud-chat:not([hidden])");
    await pp.waitForFunction(() => document.querySelectorAll(".mc-msg.is-user").length === 1 && !document.querySelector(".mc-list .is-typing"));
    assert(await pp.isHidden(".mc-peek"), "the questions go when the chat opens");
    assert(chats(fakeP).length === 1 && chats(fakeP)[0].body.message === "What does the free trial include?", "the tapped question is asked");
    await pp.keyboard.press("Escape");
    await pp.goto(BASE + "/pricing.html");
    await pp.waitForTimeout(900);
    assert(await pp.isHidden(".mc-peek"), "once something is asked they stay away");
    await ctxP.close();
    // the cross puts them away for the rest of the visit; the card opens the chat
    const ctxQ = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await wire(ctxQ, createFake(), {});
    await ctxQ.addInitScript(() => { window.__maudPeekMs = 200; });
    const pq = await ctxQ.newPage();
    await pq.goto(BASE + "/download.html");
    await pq.waitForSelector(".mc-peek:not([hidden])", { timeout: 4000 });
    await pq.click(".mc-peek-card");
    await pq.waitForSelector("#maud-chat:not([hidden])");
    assert(await pq.isHidden(".mc-peek"), "the card opens the chat");
    await pq.keyboard.press("Escape");
    await pq.goto(BASE + "/index.html");
    await pq.waitForSelector(".mc-peek:not([hidden])", { timeout: 4000 });
    await pq.click(".mc-peek-x");
    assert(await pq.isHidden(".mc-peek"), "the cross hides them");
    await pq.goto(BASE + "/pricing.html");
    await pq.waitForTimeout(700);
    assert(await pq.isHidden(".mc-peek"), "and they stay away on the next page");
    await ctxQ.close();
    // a phone: they fit the screen
    const ctxR = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await wire(ctxR, createFake(), {});
    await ctxR.addInitScript(() => { window.__maudPeekMs = 200; });
    const pr = await ctxR.newPage();
    await pr.goto(BASE + "/index.html");
    await pr.waitForSelector(".mc-peek:not([hidden])", { timeout: 4000 });
    await pr.waitForTimeout(400);
    const rbox = await pr.evaluate(() => { const r = document.querySelector(".mc-peek").getBoundingClientRect(); return [r.left >= 0, r.right <= innerWidth, r.top >= 0, document.documentElement.scrollWidth <= innerWidth]; });
    assert(rbox.every(Boolean), "fits a 360 px phone: " + rbox);
    await shot(pr, "08-peek-phone");
    await ctxR.close();

    // ---- reduced motion: the panel shows with no animation ----------------------------------------------
    const ctx4 = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
    await wire(ctx4, createFake(), {});
    const p4 = await ctx4.newPage();
    await p4.goto(BASE + "/index.html");
    await p4.click(".mc-bubble");
    assert(!(await p4.evaluate(() => document.getElementById("maud-chat").classList.contains("is-in"))), "no open animation with reduced motion");
    await ctx4.close();

    assert(!errors.length, "page errors: " + errors.join(" | "));
    console.log("ok");
  } finally {
    await browser.close();
    srv.close();
  }
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
