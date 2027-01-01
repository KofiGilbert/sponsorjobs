// The assisted-apply FILL ENGINE, shared by two carriers:
//   1. the browser extension (autofill.js adds the panel UI and talks to the app
//      through the background worker), loaded before autofill.js by the manifest;
//   2. the desktop shell (shell-electron injects this into its in-app browser pane
//      and calls TailorAutofill.fill(payload) directly).
// It only ever PRE-FILLS: empty fields, saved Yes/No screening answers, and the
// neutral EEO "decline" the person opted into. It never clicks submit, never
// uploads a file, never guesses free text (CLAUDE.md §7, assisted apply).
(function () {
  "use strict";
  // (2026-12-08, Zillow on Workday: "How Did You Hear About Us?" has ~60 sources; the first 40,
  // A to M, held no "Job Board" or "Other", so the plan left it) a list is read whole, up to this
  const MAX_CHOICES = 200;
  // One engine per page and world. Only the engine's own object counts: a page element named
  // "TailorAutofill" shows through as window.TailorAutofill (named access) but is never an own
  // property of window.
  { const own = Object.getOwnPropertyDescriptor(window, "TailorAutofill"); if (own && (own.value || own.get || own.set)) return; }

  // The shell's console lines (learn, snapshot, needs) carry the key the shell gives the engine
  // (setChannel, once). Without a key nothing is said: a line is only ever the shell's to read.
  let _channel = "";
  function setChannel(k) {
    if (!_channel && typeof k === "string" && /^[0-9a-f]{16,64}$/.test(k)) _channel = k;
    return !!_channel;
  }
  function tellShell(kind, d) {
    if (!_channel) return;
    try { console.debug("__sj_" + kind + "__" + _channel + JSON.stringify(d)); } catch (e) { /* fine */ }
  }

  // ------------------------------------------------------------------ fill recipes
  // Each application system is DATA (autoapply/recipes.json, served by the app at
  // GET /api/autofill/recipes): URL patterns, ordered selectors per profile key, the
  // continue/next and submit buttons, and the "application received" markers. The copy
  // below is the OFFLINE FALLBACK, regenerated from recipes.json by scripts/embed_recipes.py
  // (a test keeps them identical). The order of play on a page is: the recipe for the
  // current URL, then the label-pattern categories below, then (shell only) the model plan
  // for whatever is still empty. A recipe only ever PRE-FILLS and HIGHLIGHTS: continue is a
  // hint, submit is outlined for the person, and nothing is clicked (CLAUDE.md section 7).
  const RECIPES_FALLBACK = /*RECIPES_JSON_START*/{"version":1,"updated":"2026-10-11","about":"Fill recipes for assisted apply (CLAUDE.md section 7). Each system is DATA: URL patterns, ordered CSS selectors per profile key, the continue/next buttons (shown as a hint, never clicked), the submit buttons (HIGHLIGHTED for the person, never clicked), the application-received markers, and notes. Served at GET /api/autofill/recipes and embedded in extension/autofill_core.js as the offline fallback copy (scripts/embed_recipes.py keeps them in sync). Verified by fetching each system's live public page with curl on the date in each entry's 'verified' block; where a system renders its form only with JavaScript the raw HTML is recorded as seen and selectors come from the vendor's own shipped bundle or documented attributes, never guessed.","profile_keys":["first_name","last_name","name","email","phone","address","street","city","state","zip","country","location","linkedin","github","website","resume"],"question_patterns":{"work_auth_us":{"label_re":"authoriz(ed|ation) to work|legally (able|authorized|permitted|eligible) to work|eligible to work|right to work|work authoriz|lawfully (able|authorized)","answer_from":"work_auth_us","answers":["Yes","No"]},"needs_sponsorship":{"label_re":"sponsor|require.*visa|visa.*(status|sponsor|support)|employment visa|immigration (support|sponsor)","future_re":"now or in the future|in the future|will you (ever|at any time)|future","answer_from":"needs_sponsorship","answers":["Yes","No","Future"]},"eeo_decline":{"label_re":"gender|\\brace\\b|ethnic|veteran|disab|sexual orientation|pronoun","option_re":"decline|prefer not|not to (answer|identify|disclose|say)|don'?t (wish|want)|do not (wish|want)|not declared","answer_from":"eeo_decline"}},"systems":[{"id":"greenhouse","name":"Greenhouse","url_patterns":["https://job-boards.greenhouse.io/*","https://boards.greenhouse.io/*","https://job-boards.eu.greenhouse.io/*","https://boards.eu.greenhouse.io/*"],"js_rendered":false,"verified":{"date":"2026-10-11","method":"curl raw HTML","urls":["https://job-boards.greenhouse.io/anthropic/jobs/5183044008","https://boards.greenhouse.io/embed/job_app?for=anthropic&token=5183044008"]},"form":"form#application-form","fields":{"first_name":["#first_name","input[autocomplete='given-name']"],"last_name":["#last_name","input[autocomplete='family-name']"],"email":["#email","input[autocomplete='email']"],"phone":["#phone","input[type='tel']"],"country":["#country"],"location":["#candidate-location","#job_application_location","#auto_complete_input"],"linkedin":["input[aria-label*='LinkedIn' i]"],"website":["input[aria-label*='Website' i]","input[aria-label*='Portfolio' i]"],"resume":["#resume","input[type='file'][accept*='.pdf']"]},"continue_buttons":[],"submit_buttons":["form#application-form button[type='submit']","#submit_app","input[type='submit'][value*='Submit' i]"],"success_markers":[{"text":"Thank you for applying"},{"selector":"#application_confirmation"},{"text":"Your application has been submitted"},{"url_re":"^https://(job-boards|boards)(\\.eu)?\\.greenhouse\\.io/[^?#]*/confirmation/?([?#]|$)"},{"text":"Track your application"}],"multipage":false,"notes":"boards.greenhouse.io now redirects to job-boards.greenhouse.io; both serve the same server-rendered form (#application-form with #first_name, #last_name, #email, #phone, #country react-select combobox, #resume file input, custom questions as #question_<id>). Submit is 'Submit application' (button[type=submit]). Custom and EEO questions are react-select comboboxes keyed by question id, so they fall through to the label matcher. Captcha-free on the pages read; some boards add reCAPTCHA at submit, which is the person's to solve. Re-read 2026-10-11: #first_name, #last_name, #email, #phone (type=tel), #resume (file), #country (react-select input) and the single button[type=submit] are present; this board has no LinkedIn/website input, where a board asks for them they are custom questions (#question_<id>) the label matcher reads from their <label for>. Re-read 2026-11-16 (Gusto): after Submit the board lands on <board>/jobs/<id>/confirmation with a \"Track your application\" card; that URL and text are the success markers."},{"id":"lever","name":"Lever","url_patterns":["https://jobs.lever.co/*","https://jobs.eu.lever.co/*"],"js_rendered":false,"verified":{"date":"2026-10-11","method":"curl raw HTML","urls":["https://jobs.lever.co/abovelending/0adfabd0-e18b-495e-add5-52a2521043dd/apply"]},"form":"form#application-form","fields":{"name":["input[name='name']","input[data-qa='name-input']"],"email":["input[name='email']","input[data-qa='email-input']"],"phone":["input[name='phone']","input[data-qa='phone-input']"],"location":["#location-input","input[name='location']","input[data-qa='location-input']"],"linkedin":["input[name='urls[LinkedIn]']"],"github":["input[name='urls[GitHub]']"],"website":["input[name='urls[Website]']","input[name='urls[Portfolio]']"],"resume":["#resume-upload-input","input[data-qa='input-resume']","input[name='resume']"]},"continue_buttons":[],"submit_buttons":["#btn-submit","button[data-qa='btn-submit']"],"success_markers":[{"url_re":"/thanks(\\?|$)"},{"text":"Application submitted"},{"text":"Thank you for your interest"}],"multipage":false,"notes":"Server-rendered single form (form#application-form). Fields carry data-qa hooks (name-input, email-input, phone-input, location-input, org-input, input-resume, btn-submit). Current company is input[name='org']. Custom questions are cards[<uuid>][field<n>] radios/selects, answered by the label matcher. hCaptcha is on the form (#hcaptchaSubmitBtn, hcaptchaResponse): the submit click is always the person's. After submit Lever navigates to .../thanks."},{"id":"ashby","name":"Ashby","url_patterns":["https://jobs.ashbyhq.com/*"],"js_rendered":true,"verified":{"date":"2026-10-11","method":"curl raw HTML (JS shell only: <div id='root'>, Vite bundle); field paths from Ashby's Posting API application-form schema (_systemfield_*)","urls":["https://jobs.ashbyhq.com/assured-health/f373ebcc-def6-47e3-94cc-882e48bf7d2c/application"]},"form":"form","fields":{"name":["#_systemfield_name","input[name='_systemfield_name']"],"email":["#_systemfield_email","input[name='_systemfield_email']"],"phone":["#_systemfield_phone","input[name='_systemfield_phone']"],"location":["#_systemfield_location","input[name='_systemfield_location']"],"linkedin":["input[name*='linkedin' i]","input[id*='linkedin' i]"],"resume":["#_systemfield_resume","input[name='_systemfield_resume']","input[type='file']"]},"continue_buttons":[],"submit_buttons":["button[type='submit']"],"success_markers":[{"text":"Thank you for applying"},{"text":"Application submitted"},{"text":"Your application has been received"}],"multipage":false,"notes":"The raw HTML is an empty React root; the application form renders from the Posting API's application-form definition, whose system fields are keyed _systemfield_name, _systemfield_email, _systemfield_phone, _systemfield_location, _systemfield_resume. The DOM attribute placement (id/name) is not visible to curl, so every field also falls through to the label matcher. The 'Submit application' button is the only type=submit button on the page."},{"id":"workable","name":"Workable","url_patterns":["https://apply.workable.com/*","https://*.workable.com/*"],"js_rendered":true,"verified":{"date":"2026-10-11","method":"curl raw HTML (JS shell, rspack bundle) + the live candidate bundle's form configuration (ids firstname, lastname, email, phone, headline, summary, resume, cover_letter, address, photo) and data-ui hooks","urls":["https://apply.workable.com/tiger-analytics/j/39D0D71D6D/apply","https://dcvxs6ggqztsa.cloudfront.net/candidate/releases/careers.9bfb2ee0b8c70361.js"]},"form":"form","fields":{"first_name":["input[name='firstname']","#firstname","[data-ui='firstname'] input"],"last_name":["input[name='lastname']","#lastname","[data-ui='lastname'] input"],"email":["input[name='email']","#email","[data-ui='email'] input"],"phone":["input[name='phone']","#phone","[data-ui='phone'] input"],"address":["input[name='address']","#address","[data-ui='address'] input"],"resume":["[data-ui='resume'] input[type='file']","input[name='resume']","input[type='file']"]},"continue_buttons":[],"submit_buttons":["button[data-ui='submit-application']","button[data-ui='submit-eeoc']","button[type='submit']"],"success_markers":[{"text":"Thank you"},{"text":"application has been submitted"},{"selector":"[data-ui='eeoc-form']"}],"multipage":false,"notes":"The page is a JS shell (window.careers config, rspack bundle; recaptcha and turnstile toggles in config). The bundle's form definition names the standard fields firstname, lastname, email, phone, headline, summary, resume, cover_letter, address, photo; the EEOC survey after submission is [data-ui='eeoc-form'] with submit-eeoc / skip-eeoc buttons, so its appearance also marks the application as received. The exact submit button data-ui was not visible in the raw bundle; type=submit is the fallback."},{"id":"smartrecruiters","name":"SmartRecruiters","url_patterns":["https://jobs.smartrecruiters.com/*","https://careers.smartrecruiters.com/*"],"js_rendered":true,"verified":{"date":"2026-10-11","method":"curl raw HTML of the job page (server-rendered; apply link a.js-oneclick to /oneclick-ui/company/<co>/publication/<uuid>); the oneclick-ui apply page returned 403 to curl","urls":["https://jobs.smartrecruiters.com/abbvie/3743990016045386"]},"form":"form","fields":{"first_name":["input[name='firstName']","#first-name","input[autocomplete='given-name']"],"last_name":["input[name='lastName']","#last-name","input[autocomplete='family-name']"],"email":["input[name='email']","#email","input[type='email']"],"phone":["input[name='phoneNumber']","#phone-number","input[type='tel']"],"resume":["input[type='file']"]},"continue_buttons":["button[type='button'].next","button[aria-label='Next' i]"],"submit_buttons":["button[type='submit']"],"success_markers":[{"text":"Thank you for applying"},{"text":"application was submitted"},{"text":"Your application has been received"}],"multipage":true,"notes":"The job page is server-rendered; Apply (a.js-oneclick, #st-apply) opens the oneclick-ui application, a JS app the curl fetch could not read (403). Field selectors beyond the autocomplete/type attributes are therefore fallbacks that defer to the label matcher. The apply flow is multi-step (contact, resume, questions, review)."},{"id":"recruitee","name":"Recruitee","url_patterns":["https://*.recruitee.com/o/*","https://jobs.*/o/*/c/new","https://*/o/*/c/new"],"js_rendered":false,"verified":{"date":"2026-10-11","method":"curl raw HTML (server-rendered form#offer-application-form)","urls":["https://jobs.channable.com/o/talent-acquisition-partner/c/new"]},"form":"form#offer-application-form","fields":{"name":["input[name='candidate.name']","input[autocomplete='name']"],"email":["input[name='candidate.email']","input[autocomplete='email']"],"phone":["input[name='candidate.phone']","input[autocomplete='tel']"],"resume":["input[name='candidate.cv']","input[type='file'][data-cy='fileInputField']"]},"continue_buttons":["button[data-cy='apply-button']"],"submit_buttons":["button[data-testid='submit-application-form-button']","form#offer-application-form button[type='submit']"],"success_markers":[{"text":"Thank you"},{"text":"application has been sent"},{"text":"We have received your application"}],"multipage":false,"notes":"Hosted on the company's own careers domain (jobs.<company>.com/o/<slug>/c/new) as well as <company>.recruitee.com. Server-rendered: candidate.name, candidate.email, candidate.phone, candidate.cv (file), candidate.coverLetterFile, custom questions as candidate.openQuestionAnswers.<id>.content (text/radio), consent checkbox candidate.agreements.0.consent. Submit is 'Send' (data-testid=submit-application-form-button). The job page's Apply button (data-cy=apply-button) switches to the application tab, it does not submit."},{"id":"workday","name":"Workday","url_patterns":["https://*.myworkdayjobs.com/*","https://*.myworkdaysite.com/*"],"js_rendered":true,"verified":{"date":"2026-10-11","method":"curl raw HTML (JS shell only: <div id='root'>); selectors are Workday's data-automation-id attributes, the stable hooks Workday ships on every candidate-home form","urls":["https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite"]},"form":"form","fields":{"first_name":["[data-automation-id='legalNameSection_firstName']"],"last_name":["[data-automation-id='legalNameSection_lastName']"],"email":["[data-automation-id='email']"],"phone":["[data-automation-id='phone-number']"],"street":["[data-automation-id='addressSection_addressLine1']"],"city":["[data-automation-id='addressSection_city']"],"state":["[data-automation-id='addressSection_countryRegion']"],"zip":["[data-automation-id='addressSection_postalCode']"],"country":["[data-automation-id='countryDropdown']","[data-automation-id='addressSection_country']"],"linkedin":["[data-automation-id='linkedinQuestion'] input","input[data-automation-id*='linkedin' i]"],"resume":["[data-automation-id='file-upload-input-ref']","input[type='file']"]},"continue_buttons":["[data-automation-id='bottom-navigation-next-button']","button[data-automation-id='pageFooterNextButton']"],"submit_buttons":["[data-automation-id='bottom-navigation-next-button'][aria-label*='Submit' i]","button[data-automation-id='pageFooterNextButton'][aria-label*='Submit' i]"],"success_markers":[{"text":"You have successfully submitted"},{"text":"application has been submitted"},{"text":"Thank you for applying"},{"url_re":"^https://[^/?#]*\\.(myworkdayjobs|myworkdaysite)\\.com/[^?#]*/jobTasks/completed/application"},{"dialog_text":"Application Submitted"}],"multipage":true,"notes":"Workday renders everything client-side behind a candidate account; the application is a multi-page wizard (My Information, My Experience, Application Questions, Voluntary Disclosures, Self Identify, Review). The last page's Next button reads 'Submit', so submit_buttons match the same navigation button only when its label says Submit. Phone device type and country code are data-automation-id='phone-device-type' / 'country-phone-code' dropdowns the person picks. Sign-in and account creation are the person's (an auth wall aborts the fill). Candidate Home (userHome) lists past applications with status labels such as 'Thank You For Applying', so its words never count as a confirmation there: only the completed-application URL or the 'Application Submitted' dialog does (2026-12-01)."},{"id":"icims","name":"iCIMS","url_patterns":["https://*.icims.com/*"],"js_rendered":true,"verified":{"date":"2026-10-11","method":"curl raw HTML of the job page and the apply/login step inside the iCIMS content iframe (in_iframe=1)","urls":["https://careers-lw.icims.com/jobs/6713/financial-programmer/job?in_iframe=1","https://fdcnmcareers-ulta.icims.com/jobs/login?in_iframe=1"]},"frame":"iframe#icims_content_iframe","form":"form","fields":{"email":["form#enterEmailForm #email","#email","input[type='email']"],"phone":["#phoneNumber","input[name='phoneNumber']"],"first_name":["#firstname","input[name='firstname']","input[autocomplete='given-name']"],"last_name":["#lastname","input[name='lastname']","input[autocomplete='family-name']"],"resume":["input[type='file']"]},"continue_buttons":["#enterEmailSubmitButton","input.iCIMS_PrimaryButton[type='submit'][value='Next']","a.iCIMS_ApplyOnlineButton"],"submit_buttons":["input[type='submit'][value*='Submit' i]","button[type='submit'][class*='Submit' i]"],"success_markers":[{"text":"Thank you for applying"},{"text":"application has been received"},{"text":"successfully submitted"}],"multipage":true,"notes":"The career portal lives inside iframe#icims_content_iframe on the employer's page; the fill engine runs in the frame's own document. Apply starts with an email step (form#enterEmailForm: #email, #countryCode, #phoneNumber, submit #enterEmailSubmitButton 'Next') followed by a login or account-creation wall that is the person's. The later profile pages were not reachable without an account, so their fields fall through to the label matcher."},{"id":"bamboohr","name":"BambooHR","url_patterns":["https://*.bamboohr.com/careers/*","https://*.bamboohr.com/jobs/*"],"js_rendered":true,"verified":{"date":"2026-10-11","method":"curl raw HTML (JS shell: <div id='poRoot'>, staticfe.bamboohr.com bundles; the application form chunk is lazy-loaded and not in the raw bundle)","urls":["https://fleetio.bamboohr.com/careers","https://staticfe.bamboohr.com/fe-main/prod/js/po.5d4a075d.dist.js"]},"form":"form","fields":{"first_name":["input[name='firstName']","#firstName","input[autocomplete='given-name']"],"last_name":["input[name='lastName']","#lastName","input[autocomplete='family-name']"],"email":["input[name='email']","#email","input[type='email']"],"phone":["input[name='phone']","#phone","input[type='tel']"],"resume":["input[type='file']"]},"continue_buttons":[],"submit_buttons":["button[type='submit']"],"success_markers":[{"text":"Thank you"},{"text":"application has been submitted"},{"text":"We have received your application"}],"multipage":false,"notes":"Careers pages are a React app (#poRoot) on <company>.bamboohr.com/careers/<id>; the application form itself is a lazy chunk the curl fetch could not read, so the field selectors are attribute fallbacks that defer to the label matcher."},{"id":"jobvite","name":"Jobvite","url_patterns":["https://jobs.jobvite.com/*","https://*.jobvite.com/*"],"js_rendered":false,"verified":{"date":"2026-10-11","method":"curl raw HTML of Jobvite's own careers site (jv-page markup, no open posting) and of customer slugs, which redirect to jobvite.com/support/job-seeker-support/?invalid=1 when the slug is not a live site; no apply form was reachable, so the fields are attribute fallbacks","urls":["https://jobs.jobvite.com/careers/jobvite","https://jobs.jobvite.com/jobvite/jobs"]},"form":"form","fields":{"first_name":["input[autocomplete='given-name']","input[name*='first' i]"],"last_name":["input[autocomplete='family-name']","input[name*='last' i]"],"email":["input[type='email']","input[name*='email' i]"],"phone":["input[type='tel']","input[name*='phone' i]"],"resume":["input[type='file']"]},"continue_buttons":["button.jv-button-primary[type='button']"],"submit_buttons":["button[type='submit']","input[type='submit']"],"success_markers":[{"text":"Thank you"},{"text":"application has been submitted"},{"text":"received your application"}],"multipage":true,"notes":"Career sites are jobs.jobvite.com/<company>/job/<id> with the application at .../apply (jv-* markup). Only the site shell could be read live (no open posting), so the fields are attribute fallbacks that defer to the label matcher."},{"id":"taleo","name":"Oracle Taleo","url_patterns":["https://*.taleo.net/careersection/*","https://*.tbe.taleo.net/*"],"js_rendered":true,"verified":{"date":"2026-10-11","method":"not readable: hilton.taleo.net/careersection/ answered 'Career Section Unavailable' and chp.tbe.taleo.net answered 'Come Back Soon' (HTTP 500); other *.taleo.net hosts did not resolve or redirected to the employer's new career site. The host families are real, no form was reachable, so no selector here is verified","urls":["https://hilton.taleo.net/careersection/hilton_external/jobsearch.ftl","https://chp.tbe.taleo.net/chp03/ats/careers/v2/searchResults?org=TEALIUM&cws=37"]},"form":"form","fields":{"first_name":["input[autocomplete='given-name']","input[name*='firstName' i]","input[id*='firstName' i]"],"last_name":["input[autocomplete='family-name']","input[name*='lastName' i]","input[id*='lastName' i]"],"email":["input[type='email']","input[name*='email' i]","input[id*='email' i]"],"phone":["input[type='tel']","input[name*='phone' i]"],"resume":["input[type='file']"]},"continue_buttons":["input[type='submit'][value*='Continue' i]","button[type='submit'][title*='Continue' i]","a[id*='next' i]"],"submit_buttons":["input[type='submit'][value*='Submit' i]","button[type='submit'][title*='Submit' i]"],"success_markers":[{"text":"Thank you"},{"text":"submission has been received"},{"text":"application has been submitted"}],"multipage":true,"notes":"No live Taleo career section could be fetched for this version, so there are no verified selectors: the entry carries URL patterns, generic attribute fallbacks and the multi-step wizard hint, and every field defers to the label matcher. Taleo career sections sit behind a candidate sign-in (the person's)."},{"id":"successfactors","name":"SAP SuccessFactors","url_patterns":["https://*.successfactors.com/*","https://*.successfactors.eu/*","https://*/talentcommunity/apply/*","https://*/job/*/apply/*"],"js_rendered":true,"verified":{"date":"2026-10-11","method":"curl raw HTML of a SuccessFactors career site (rmk markup): job page with a.dialogApplyBtn[href*='/talentcommunity/apply/']; the apply URL redirected to the site home (sign-in required)","urls":["https://jobs.adidas-group.com/job/Barcelona-Sales-Associate-Catalunya/1395009233/","https://jobs.adidas-group.com/talentcommunity/apply/1395009233/?locale=en_US"]},"form":"form","fields":{"first_name":["input[autocomplete='given-name']","input[name*='firstName' i]","input[id*='firstName' i]"],"last_name":["input[autocomplete='family-name']","input[name*='lastName' i]","input[id*='lastName' i]"],"email":["input[type='email']","input[name*='email' i]"],"phone":["input[type='tel']","input[name*='phone' i]"],"resume":["input[type='file']"]},"continue_buttons":["a.dialogApplyBtn","button[type='submit'][title*='Next' i]","input[type='submit'][value*='Next' i]"],"submit_buttons":["button[title*='Apply' i][type='submit']","input[type='submit'][value*='Apply' i]","button[type='submit'][title*='Submit' i]"],"success_markers":[{"text":"Thank you"},{"text":"application has been submitted"},{"text":"successfully applied"}],"multipage":true,"notes":"Career sites run on the employer's own domain (jobs.<company>.com) with the SuccessFactors Recruiting Marketing markup; the application (talentcommunity/apply) sits behind the candidate profile sign-in, which the person completes. Beyond the apply link, no form fields were readable, so the fields defer to the label matcher."},{"id":"oracle_recruiting","name":"Oracle Cloud Recruiting","url_patterns":["https://*.oraclecloud.com/hcmUI/CandidateExperience/*"],"js_rendered":true,"verified":{"date":"2026-10-11","method":"curl raw HTML (Knockout JS shell) + the live oj-hcm-ce bundle's apply-flow templates (section-personal-information, section-thank-you, apply-flow-pagination buttons)","urls":["https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_45001/job/337010","https://static.oracle.com/cdn/fa/oj-hcm-ce/2607.26.262300322/js/main-minimal.js"]},"form":"form","fields":{"email":["input[type='email']","input[autocomplete='email']"],"phone":["input[type='tel']"],"first_name":["input[autocomplete='given-name']"],"last_name":["input[autocomplete='family-name']"],"resume":["input[type='file']"]},"continue_buttons":[".apply-flow-pagination__button:not(.apply-flow-pagination__submit-button)","button[class*='apply-flow-pagination__button']"],"submit_buttons":[".apply-flow-pagination__submit-button","button.submit-button[class*='apply-flow']"],"success_markers":[{"selector":".apply-flow-post-summary-thank-you"},{"selector":"[class*='section-thank-you']"},{"text":"Thank you for applying"},{"text":"application has been submitted"}],"multipage":true,"notes":"The apply flow starts with an email (then a verification code the person types), then the personal-information, experience, more-about-you and confirm sections, each a page of the wizard (apply-flow-pagination buttons). Field inputs are rendered from the employer's configuration with no stable ids, so they defer to the label matcher; the pagination and thank-you class names come from the live bundle's templates."},{"id":"eightfold","name":"Eightfold","url_patterns":["https://*.eightfold.ai/*"],"js_rendered":true,"verified":{"date":"2026-10-11","method":"curl raw HTML (pcsx shell) + the live pcsxPwa bundle (#apply-form-container, data-test-id stepper hooks)","urls":["https://micron.eightfold.ai/careers","https://micron.eightfold.ai/gen/js/pcsxPwa.fa5d073d8912644a.js"]},"form":"#apply-form-container form","fields":{"first_name":["#apply-form-container input[autocomplete='given-name']","#apply-form-container input[name*='first' i]"],"last_name":["#apply-form-container input[autocomplete='family-name']","#apply-form-container input[name*='last' i]"],"email":["#apply-form-container input[type='email']","#apply-form-container input[name*='email' i]"],"phone":["#apply-form-container input[type='tel']","#apply-form-container input[name*='phone' i]"],"resume":["#apply-form-container input[type='file']","input[type='file']"]},"continue_buttons":["#apply-form-container button[type='button'][class*='next' i]","[data-test-id^='step-'] button[type='button']"],"submit_buttons":["#apply-form-container button[type='submit']"],"success_markers":[{"text":"Thank you for applying"},{"text":"application has been submitted"},{"text":"successfully submitted"}],"multipage":true,"notes":"Career sites are <company>.eightfold.ai/careers; the Smart Apply drawer renders inside #apply-form-container as a stepper (data-test-id='step-<n>'). Its inputs carry no stable ids in the shipped bundle, so the fields are attribute fallbacks scoped to the drawer that defer to the label matcher."},{"id":"phenom","name":"Phenom (careers.<company>.com)","url_patterns":["https://careers.*/*","https://jobs.*/*","https://*.phenompeople.com/*"],"detect_markers":["script[src*='phenompeople']","script[src*='phenom']","[data-ph-at-id]","#phApp"],"js_rendered":true,"verified":{"date":"2026-10-11","method":"curl raw HTML of two Phenom career sites (phenompeople / phenomtrack markers); Phenom hands the application to the employer's ATS","urls":["https://www.pepsicojobs.com/main/jobs","https://jobs.cvshealth.com/us/en/home"]},"handoff":true,"form":"form","fields":{"first_name":["input[autocomplete='given-name']","input[name*='first' i]"],"last_name":["input[autocomplete='family-name']","input[name*='last' i]"],"email":["input[type='email']","input[name*='email' i]"],"phone":["input[type='tel']","input[name*='phone' i]"],"resume":["input[type='file']"]},"continue_buttons":["a[data-ph-at-id='apply-link']","a.btn[href*='apply' i]","button[data-ph-at-id*='apply' i]"],"submit_buttons":["button[type='submit']"],"success_markers":[{"text":"Thank you for applying"},{"text":"application has been submitted"}],"multipage":true,"notes":"Phenom is the career-site layer on the employer's own domain (careers.<company>.com, jobs.<company>.com); it is recognised by its DOM markers rather than the host. 'Apply' hands off to the employer's ATS (Workday, SuccessFactors, iCIMS...), where that system's recipe takes over, so this entry mainly shows the apply hand-off hint and defers any on-site form to the label matcher."},{"id":"avature","name":"Avature","url_patterns":["https://*.avature.net/*","https://*/careers/Register*","https://*/careers/Login*","https://*/careers/JobDetail/*","https://*/careers/ApplicationMethods*"],"detect_markers":["meta[name='avature.portal.id']","input.WizardFieldInput","form.tpt_wizard"],"js_rendered":false,"verified":{"date":"2026-10-11","method":"curl raw HTML (server-rendered wizard form.tpt_wizard on a custom-domain Avature portal)","urls":["https://jobs.lenovo.com/en_US/careers/JobDetail/82554","https://jobs.lenovo.com/en_US/careers/Register?jobId=82554"]},"form":"form.tpt_wizard","fields":{"first_name":["form.tpt_wizard input[autocomplete='given-name']"],"last_name":["form.tpt_wizard input[autocomplete='family-name']"],"phone":["form.tpt_wizard input[type='tel'][autocomplete='tel']"],"email":["form.tpt_wizard input.EmailField","form.tpt_wizard input[autocomplete='email']"],"street":["form.tpt_wizard input.StreetField","form.tpt_wizard input[autocomplete='street-address']"],"city":["form.tpt_wizard input.CityField","form.tpt_wizard input[autocomplete='address-level2']"],"state":["form.tpt_wizard select[autocomplete='address-level1']"],"zip":["form.tpt_wizard input.PostalCodeField","form.tpt_wizard input[autocomplete='postal-code']"],"country":["form.tpt_wizard select.countryFieldSelect"],"resume":["form.tpt_wizard input[type='file']"]},"continue_buttons":["button.nextButton","button[name='next']"],"submit_buttons":["button[name='submit']","button.WizardButtonPrimary[type='submit'][name='finish']"],"success_markers":[{"text":"Thank you"},{"text":"application has been submitted"},{"text":"successfully submitted"}],"multipage":true,"notes":"Avature portals run on the employer's domain (jobs.<company>.com/en_US/careers/...) and are recognised by their meta avature.portal.* tags and the WizardField markup. Inputs have numeric ids (e.g. #353) that differ per portal, so the stable hooks are the autocomplete attributes and the field classes (TextField, EmailField, PostalCodeField, StreetField, CityField, countryFieldSelect). The wizard's Continue is button.nextButton[name=next]."},{"id":"adp","name":"ADP (Workforce Now / myjobs)","url_patterns":["https://workforcenow.adp.com/mascsr/default/mdf/recruitment/*","https://myjobs.adp.com/*","https://*.adp.com/*"],"js_rendered":true,"verified":{"date":"2026-10-11","method":"curl raw HTML (JS shells only: #recruitment_root on Workforce Now, <cx-root> on myjobs.adp.com)","urls":["https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html","https://myjobs.adp.com/"]},"form":"form","fields":{"first_name":["input[autocomplete='given-name']","input[name*='first' i]","input[id*='first' i]"],"last_name":["input[autocomplete='family-name']","input[name*='last' i]","input[id*='last' i]"],"email":["input[type='email']","input[name*='email' i]"],"phone":["input[type='tel']","input[name*='phone' i]"],"resume":["input[type='file']"]},"continue_buttons":["button[type='button'][class*='next' i]","button[aria-label='Next' i]"],"submit_buttons":["button[type='submit']"],"success_markers":[{"text":"Thank you"},{"text":"application has been submitted"},{"text":"successfully submitted"}],"multipage":true,"notes":"Both ADP candidate experiences are JS applications whose forms were not readable by curl, so the fields are attribute fallbacks that defer to the label matcher. Workforce Now career centres need a cid parameter per employer."}]}/*RECIPES_JSON_END*/;
  let RECIPES = RECIPES_FALLBACK;

  function setRecipes(json) {
    if (json && Array.isArray(json.systems)) RECIPES = json;
    return RECIPES;
  }

  // "https://*.icims.com/*" -> a regex. '*' spans anything, every other char is literal.
  function globToRe(pattern) {
    const esc = String(pattern).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return new RegExp("^" + esc + "$", "i");
  }

  // Whether node a comes before node b in the document. compareDocumentPosition where the DOM has it;
// the lightweight test DOMs (tests/js/*_harness.js) may not, so fall back to a walk of the tree.
function precedes(a, b) {
  if (a && typeof a.compareDocumentPosition === "function") {
    return !!(a.compareDocumentPosition(b) & 4);           // Node.DOCUMENT_POSITION_FOLLOWING
  }
  const order = [];
  const walk = (n) => { if (!n) return; order.push(n); for (const c of n.children || n.childNodes || []) walk(c); };
  let root = a; while (root && root.parentElement) root = root.parentElement;
  walk(root);
  const ia = order.indexOf(a), ib = order.indexOf(b);
  return ia >= 0 && ib >= 0 && ia < ib;
}

function qsaSafe(sel, root) {
    try { return Array.from((root || document).querySelectorAll(sel)); } catch (e) { return []; }
  }

  // ------------------------------------------------------ deep DOM: shadow roots + frames
  // Modern application forms do not keep every control in the top document. Some render
  // inside OPEN shadow roots (web components), and some (iCIMS, a few career sites) inside an
  // iframe. Every lookup below goes through searchRoots(): the document, every open shadow
  // root under it, and every SAME-ORIGIN frame's document, recursively. A CROSS-origin frame
  // cannot be reached from here at all (the browser forbids it); the desktop shell runs this
  // same engine inside such a frame through CDP instead (shell-electron/frames.js).
  // Closed shadow roots stay closed: they are invisible to script by design.
  let _rootsMemo = null;               // set for the length of one synchronous pass
  function shadowHosts(root) {
    return qsaSafe("*", root).filter((e) => e && e.shadowRoot);
  }
  function frameDocs(root) {
    const out = [];
    for (const f of qsaSafe("iframe, frame", root)) {
      let d = null;
      try { d = f.contentDocument; } catch (e) { d = null; }    // cross-origin: null or throws
      if (d && d.documentElement) out.push(d);
    }
    return out;
  }
  function searchRoots() {
    if (_rootsMemo) return _rootsMemo;
    const out = [];
    const seen = new Set();
    const visit = (root, depth) => {
      if (!root || seen.has(root) || depth > 8) return;
      seen.add(root);
      out.push(root);
      for (const h of shadowHosts(root)) visit(h.shadowRoot, depth + 1);
      for (const d of frameDocs(root)) visit(d, depth + 1);
    };
    visit(document, 0);
    return out;
  }
  function withRoots(fn) {
    if (_rootsMemo) return fn();
    _rootsMemo = null;
    _rootsMemo = searchRoots();
    try { return fn(); } finally { _rootsMemo = null; }
  }
  function qsaDeep(sel) {
    const out = [];
    for (const r of searchRoots()) for (const el of qsaSafe(sel, r)) out.push(el);
    return out;
  }
  // The document or shadow root an element lives in: its labels and aria ids live there too.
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
  function labelFor(el) {
    if (!el || !el.id) return null;
    const sel = `label[for="${CSS.escape(el.id)}"]`;
    try { return rootOf(el).querySelector(sel) || null; } catch (e) { return null; }
  }
  function ariaLabelledText(el) {
    const al = el && el.getAttribute && el.getAttribute("aria-labelledby");
    if (!al) return "";
    return al.split(/\s+/).map((id) => { const n = byId(el, id); return n ? brText(n) : ""; })
      .filter(Boolean).join(" ").trim();
  }
  // (2026-12-24, PayPal: "Race/Ethnicity:<br>Please select...") a node's words with a line break
  // read as a space, never two words run together
  function brText(n) {
    try {
      if (!n.querySelector || !n.querySelector("br")) return n.textContent;
      const c = n.cloneNode(true);
      for (const br of c.querySelectorAll("br")) br.replaceWith(" ");
      return c.textContent;
    } catch (e) { return n.textContent; }
  }
  function rootText(r) {
    try { return String((r.body ? r.body.textContent : r.textContent) || ""); } catch (e) { return ""; }
  }
  // (2026-12-24, LiveRamp on Ashby) The words a person can SEE in a root: never a script's text (Ashby
  // ships its "Your application has been received" message inside the job page's own data script,
  // and textContent read it as the page saying so), a style, a template or a hidden element.
  function shownText(r) {
    try {
      const host = r && r.body ? r.body : r;
      if (!host) return "";
      if (host.innerText != null && host.nodeType === 1) return String(host.innerText || "");
      const parts = [];
      for (const c of Array.from(host.children || [])) {
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(c.tagName || "")) continue;
        parts.push(c.innerText != null ? c.innerText : c.textContent);
      }
      // a host with no element children to read (a bare text body): its own text
      if (!parts.length && host.children == null) return String(host.textContent || "");
      return parts.join(" ");
    } catch (e) { return ""; }
  }
  // Visible iframes this engine CANNOT enter (cross-origin), not counting captcha widgets.
  function crossOriginFrames() {
    let n = 0;
    for (const r of searchRoots()) {
      for (const f of qsaSafe("iframe, frame", r)) {
        let d = null;
        try { d = f.contentDocument; } catch (e) { d = null; }
        if (d) continue;
        const src = norm(f.getAttribute && f.getAttribute("src"));
        if (/recaptcha|hcaptcha|captcha|turnstile|arkoselabs|challenges\.cloudflare/.test(src)) continue;
        if (sidePanel(f)) continue;                      // a chat widget's frame, pinned beside the page
        const rect = f.getBoundingClientRect ? f.getBoundingClientRect() : {};
        if (rect.width > 40 && rect.height > 40) n++;
      }
    }
    return n;
  }
  // Fill refs must be unique across frames: the shell gives each frame's engine a prefix.
  let _refPrefix = "";
  function setRefPrefix(p) { _refPrefix = String(p || ""); return _refPrefix; }

  function hereUrl(url) {
    if (url) return String(url);
    try { return String((typeof location !== "undefined" && location.href) || ""); } catch (e) { return ""; }
  }

  // The recipe for this page: the first system whose URL pattern matches and, when the
  // entry also lists detect_markers (career sites on the employer's own domain, whose URL
  // says nothing), at least one marker is on the page.
  function recipeFor(url, doc) {
    const here = hereUrl(url);
    if (!here || !RECIPES || !Array.isArray(RECIPES.systems)) return null;
    for (const sys of RECIPES.systems) {
      if (!(sys.url_patterns || []).some((p) => globToRe(p).test(here))) continue;
      if (Array.isArray(sys.detect_markers) && sys.detect_markers.length) {
        if (!sys.detect_markers.some((m) => qsaSafe(m, doc).length)) continue;
      }
      return sys;
    }
    return null;
  }

  const CONTROL_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
  function recipeTarget(sel, taken) {
    for (const el of qsaDeep(sel)) {
      if (!el || !CONTROL_TAGS.has(String(el.tagName || "").toUpperCase())) continue;
      if (taken.has(el)) continue;
      const t = String(el.tagName).toUpperCase() === "INPUT" ? String(el.type || "text").toLowerCase() : "";
      if (t === "file" || t === "hidden" || t === "checkbox" || t === "radio" || t === "password") continue;
      // A dropdown's search box (Greenhouse's #candidate-location is a react-select): typed text
      // is not a choice, so the widget layer picks the option instead of the recipe typing.
      if (isWidgetInput(el)) continue;
      if (!shown(el) || honeypot(el) || codeBox(el)) continue;
      return el;
    }
    return null;
  }

  // Values a recipe may ask for that the payload spells differently: a one-line
  // "City, ST" location, the street line as the address, the full name from its parts.
  function derivedFields(fields) {
    const f = Object.assign({}, fields || {});
    if (!f.location) {
      const bits = [f.city, f.state].filter(Boolean);
      f.location = bits.length ? bits.join(", ") : (f.address || "");
    }
    if (!f.street && f.address && !/,/.test(f.address)) f.street = f.address;
    if (!f.name && (f.first_name || f.last_name)) f.name = [f.first_name, f.last_name].filter(Boolean).join(" ");
    return f;
  }

  // Pass 1: the recipe's selectors, most specific first, one control per profile key.
  function planFromRecipe(recipe, fields, taken) {
    const plan = [];
    if (!recipe || !recipe.fields) return plan;
    const f = derivedFields(fields);
    for (const key of Object.keys(recipe.fields)) {
      if (key === "resume") continue;                    // a file input is never set from script
      const value = f[key];
      if (!value) continue;
      for (const sel of recipe.fields[key] || []) {
        const el = recipeTarget(sel, taken);
        if (!el) continue;
        taken.add(el);
        plan.push({ el, key, value, via: "recipe" });
        break;
      }
    }
    return plan;
  }

  function firstShown(selectors) {
    for (const sel of selectors || []) {
      for (const el of qsaDeep(sel)) if (el && shown(el)) return el;
    }
    return null;
  }

  // Outline the submit button so the person sees where THEIR click goes. Never clicks it.
  function highlightSubmit(recipe) {
    const btn = firstShown(recipe && recipe.submit_buttons);
    if (!btn) return false;
    injectStyle();
    try { btn.classList.add("tailor-submit-hint"); } catch (e) { /* non-element */ }
    return true;
  }

  // Is there a "Continue / Next" the person must press before more fields appear?
  function continueButton(recipe) {
    if (!recipe) return null;
    return firstShown(recipe.continue_buttons);
  }

  // Has the site said "application received"? Markers are text on the page, a selector, or
  // a URL pattern (Lever's /thanks). Checked after the PERSON submits; we never submit.
  function detectSuccess(recipe, url) {
    const r = recipe || recipeFor(url);
    const here = hereUrl(url);
    const body = norm(searchRoots().map(shownText).join(" ")).slice(0, 20000);
    const markers = (r && r.success_markers) || [];
    // A "thank you" PHRASE only counts once the form is gone: while the recipe's submit button
    // (or, with no recipe, a file upload) is still on the page, the person has not submitted,
    // whatever the page says elsewhere. A selector or URL marker is specific enough on its own.
    // (2026-12-24, BioMarin on Jobvite: "Thank you for considering a career at BioMarin" above the
    // first page of the form, read as the thank-you page; the Tracker marked it Applied) the form
    // is open too while the page has its Next / Continue, or three or more boxes to fill: a
    // confirmation page keeps at most a search box or a small sign-up beside it.
    const formOpen = (r ? !!firstShown(r.submit_buttons) || !!continueButton(r) : qsaDeep("input[type='file']").some(shown))
      || openFormBoxes() >= 3;
    // (2026-12-01, a real Workday tenant) Candidate Home lists the person's PAST applications with
    // their status labels ("Inactive (1) ... Declined. Thank You For Applying"). The form is gone
    // there too, so an old application's label read as a new confirmation. Page-wide words never
    // count on a candidate account page, nor when every place they appear is an entry in a list;
    // there only the strong signals do: the site's URL, a selector, or words in an open dialog.
    const account = accountPage(here, body);
    const pageSays = (words) => {
      const want = norm(words);
      return !!want && !formOpen && !account && body.includes(want) && !onlyInLists(want);
    };
    for (const m of markers) {
      if (m.selector && qsaDeep(m.selector).length) return true;
      if (m.text && pageSays(m.text)) return true;
      if (m.url_re) { try { if (new RegExp(m.url_re, "i").test(here)) return true; } catch (e) { /* bad re */ } }
      // Words inside an open dialog only (Workday's "Application Submitted" modal over Candidate
      // Home, 2026-11-19): a dialog saying so is the site's own answer to a submit.
      if (m.dialog_text && successDialog(m.dialog_text)) return true;
    }
    if (!r && !formOpen && !account) {       // no recipe: the generic wording most systems use
      const hit = body.match(SUCCESS_WORDS);
      if (hit && !onlyInLists(hit[0])) return true;
    }
    // (2026-11-26, Lam Research's own careers site: "Thank you for your application, Kofi!" in a
    // window over the profile page) the same words inside an open dialog are the site's answer to
    // a submit, form or no form
    return SUCCESS_WORDS_DIALOG.some((w) => successDialog(w));
  }
  // A candidate account page: a dashboard of the person's applications (Workday's Candidate Home,
  // and the same shape elsewhere: "My Applications" beside "My Tasks", a welcome, or the Active /
  // Inactive counts), or its address. Words are matched without word edges: textContent runs
  // neighbouring elements together ("Welcome, DanaMy Tasks").
  const ACCOUNT_PATH_RE = /\/(userhome|candidatehome|candidate-home|myapplications|my-applications)(\/|$)/i;
  function accountPage(url, body) {
    let path = "";
    try { path = new URL(url).pathname; } catch (e) { path = ""; }
    if (ACCOUNT_PATH_RE.test(path)) return true;
    return /my applications/.test(body) && /candidate home|my tasks|welcome|(in)?active \(\d+\)/.test(body);
  }
  // True when every place the (normalized) words appear is inside an entry of a list or a table
  // row: a status label in a list of applications, not the page's own message.
  const LIST_ITEM_SEL = "li, [role='listitem'], [role='row'], tr";
  function onlyInLists(want) {
    const count = (s) => { let n = 0, i = -1; while ((i = s.indexOf(want, i + 1)) !== -1) n++; return n; };
    const total = searchRoots().reduce((n, r) => n + count(norm(shownText(r))), 0);
    if (!total) return false;
    const items = qsaDeep(LIST_ITEM_SEL).filter((el) => { try { return norm(el.textContent).includes(want); } catch (e) { return false; } });
    // the innermost entries only, so a nested list is not counted twice
    const inside = (el, o) => { try { return o !== el && !!el.contains && el.contains(o); } catch (e) { return false; } };
    const inner = items.filter((el) => !items.some((o) => inside(el, o)));
    const listed = inner.reduce((n, el) => n + count(norm(el.textContent)), 0);
    return listed >= total;
  }
  // Boxes a person could still fill on the page (never the site's search, a honeypot, a chat or
  // a job alert beside the page): a confirmation page has none worth the name.
  function openFormBoxes() {
    let n = 0;
    for (const el of qsaDeep("input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='reset']):not([type='image']), textarea, select")) {
      if (!boxShown(el) || el.disabled) continue;
      try { if (siteSearch(el) || honeypot(el) || sideWidget(el)) continue; } catch (e) { /* counted */ }
      if (++n >= 3) break;
    }
    return n;
  }
  const SUCCESS_WORDS = /thank you for applying|thank you for your application|application (has been|was) (submitted|received)|we('| ha)?ve received your application/;
  const SUCCESS_WORDS_DIALOG = ["thank you for applying", "thank you for your application", "application has been submitted",
    "application was submitted", "application has been received", "we have received your application", "we've received your application"];
  function successDialog(words) {
    const want = norm(words);
    if (!want) return false;
    const sel = "[role='dialog'], [role='alertdialog'], dialog[open], [aria-modal='true']";
    // Not drawn when its style hides it; its box is not asked for (a pane out of sight lays out
    // at no size, and the dialog is still the site's answer).
    const open = (d) => {
      const v = (d.ownerDocument && d.ownerDocument.defaultView) || window;
      const g = v && typeof v.getComputedStyle === "function" ? v.getComputedStyle(d) : null;
      return !(g && (g.display === "none" || g.visibility === "hidden")) && d.getAttribute("aria-hidden") !== "true";
    };
    return qsaDeep(sel).some((d) => { try { return open(d) && norm(d.textContent).includes(want); } catch (e) { return false; } });
  }

  let _successTimer = null;
  function stopSuccessWatch() {
    if (_successTimer && typeof clearInterval === "function") clearInterval(_successTimer);
    _successTimer = null;
  }
  // Poll for the success marker after the fill (the person submits in their own time) and
  // report ONCE to the carrier, which tells the app to mark the job applied.
  function watchSuccess(cb, opts) {
    const recipe = (opts && opts.recipe) || recipeFor();
    const started = Date.now();
    const ttl = (opts && opts.ttl_ms) || 30 * 60 * 1000;
    stopSuccessWatch();
    const tick = () => {
      if (Date.now() - started > ttl) { stopSuccessWatch(); return; }
      let hit = false;
      try { hit = detectSuccess(recipe); } catch (e) { hit = false; }
      if (hit) {
        stopSuccessWatch();
        try { cb({ applied: true, url: hereUrl(), system: recipe ? recipe.id : "" }); } catch (e) { /* carrier */ }
      }
    };
    if (typeof setInterval === "function") _successTimer = setInterval(tick, 2000);
    return stopSuccessWatch;
  }

  // ---- learn from corrections: what the engine filled vs what the person then typed ----
  const _filledBy = new Map();        // el -> {key, value}
  const _corrections = new Map();     // key -> value the person changed it to
  let _correctionsCb = null;
  function noteFilled(el, key, value) {
    if (!el || !key) return;
    _filledBy.set(el, { key, value: String(value) });
  }
  // A correction is the PERSON's: a real (trusted) change on a filled field, after a real key,
  // press or paste of theirs on it. A value the page's own script puts there is never one.
  const CORRECTION_INPUT = ["keydown", "input", "paste", "pointerdown"];
  function onCorrectionInput(ev) {
    if (!ev || !ev.isTrusted) return;
    const rec = ev.target && _filledBy.get(ev.target);
    if (rec) rec.typed = true;
  }
  function onPossibleCorrection(ev) {
    if (!ev || !ev.isTrusted) return;
    const el = ev.target;
    const rec = el && _filledBy.get(el);
    if (!rec || !rec.typed) return;
    const now = String(el.value || "").trim();
    if (!now || now === rec.value) { _corrections.delete(rec.key); return; }
    _corrections.set(rec.key, now);
    if (_correctionsCb) { try { _correctionsCb({ key: rec.key, value: now, was: rec.value }); } catch (e) { /* carrier */ } }
  }
  function watchCorrections(cb) {
    _correctionsCb = cb || null;
    if (document && typeof document.addEventListener === "function" && !watchCorrections._armed) {
      document.addEventListener("change", onPossibleCorrection, true);
      for (const t of CORRECTION_INPUT) document.addEventListener(t, onCorrectionInput, true);
      watchCorrections._armed = true;
    }
    // "change" does not cross a shadow-root or frame boundary: listen in each of those too.
    for (const r of searchRoots()) {
      if (r === document || _armedRoots.has(r) || typeof r.addEventListener !== "function") continue;
      r.addEventListener("change", onPossibleCorrection, true);
      for (const t of CORRECTION_INPUT) r.addEventListener(t, onCorrectionInput, true);
      _armedRoots.add(r);
    }
  }
  const _armedRoots = new WeakSet();
  // Corrections so far, as {key: value}; the carrier offers to save them to the profile.
  function takeCorrections() {
    const out = {};
    for (const [k, v] of _corrections) out[k] = v;
    _corrections.clear();
    return out;
  }

  let _styled = false;
  function injectStyle() {
    if (_styled || !document || typeof document.createElement !== "function" || !document.head) return;
    const st = document.createElement("style");
    st.textContent = ".tailor-submit-hint{outline:3px solid #f79009 !important;outline-offset:3px !important;"
                   + "box-shadow:0 0 0 6px rgba(247,144,9,.25) !important;}";
    document.head.appendChild(st);
    _styled = true;
  }

  // --- field categories -> where each maps in the /api/profile/autofill payload ----
  // Ordered most-specific first; the first category whose signal matches wins.
  const CATEGORIES = [
    { key: "email",      ac: ["email"],                 re: /e-?mail/ },
    { key: "phone",      ac: ["tel", "tel-national"],   re: /phone|mobile|\btel\b|telephone/ },
    { key: "first_name", ac: ["given-name"],            re: /first.?name|given.?name|\bfname\b|forename/ },
    { key: "last_name",  ac: ["family-name"],           re: /last.?name|family.?name|surname|\blname\b/ },
    { key: "linkedin",   ac: [],                        re: /linkedin/ },
    { key: "github",     ac: [],                        re: /github/ },
    { key: "website",    ac: ["url"],                   re: /portfolio|personal.?(web)?site|\bwebsite\b|\bblog\b|personal.?url/ },
    { key: "country",    ac: ["country", "country-name"], re: /\bcountry\b/ },
    // (2026-12-24, AutoZone) the county of the person's ZIP code (the payload's, from the Census table)
    { key: "county",     ac: [],                        re: /\bcounty\b/ },
    { key: "city",       ac: ["address-level2"],        re: /\bcity\b|\btown\b/ },
    { key: "state",      ac: ["address-level1"],        re: /\bstate\b|province|\bregion\b/ },
    { key: "zip",        ac: ["postal-code"],           re: /\bzip\b|postal|post.?code/ },
    { key: "street",     ac: ["street-address", "address-line1"], re: /street|address.?line|\baddress\b|\baddr\b/ },
    // full name last: only wins if a field says "name" but isn't first/last/user/company.
    { key: "name",       ac: ["name"],                  re: /full.?name|your.?name|legal.?name|\bname\b/ },
  ];
  // Fields we must never treat as a "name" (avoids filling username / company / referral).
  const NAME_VETO = /user|company|employer|referr|friend|contact.?name|emergency|search|coupon|reason/;
  // (2026-11-19, Sidley and Home Depot on Workday) The candidate account's name came out "Kofi
  // Kofi Gilbert Gilbert": Workday's Middle Name box (id name--legalName--middleName) said
  // "name" and took the full name between First and Last. And Address Line 2 took the street
  // again. The person's first, last and full name go only in boxes that ask for exactly those,
  // the street only in the first line; the rest stay empty. "I have a preferred name" is never
  // ticked: the profile keeps no preferred name. Mirrored in shell-electron/agent.js boxRefusal
  // and autoapply/planner.py contact_key.
  const NAME_PART_RE = /middle|preferred|nick ?name|maiden|former|previous|prior|alias|suffix|prefix|other (first |last |given )?names?|birth ?name|pronunciation|phonetic/;
  const STREET_EXTRA_RE = /line.?[2-9]\b|address.?[2-9]\b|\bapt\b|apartment|\bsuite\b/;
  const PREFERRED_BOX_RE = /preferred name|nick ?name|different name|other name|go(es)? by|known as|preferredname|preferredcheck/i;
  const NAME_KEYS = new Set(["first_name", "last_name", "name"]);
  const vetoed = (key, sig) => (key === "name" && NAME_VETO.test(sig)) || (NAME_KEYS.has(key) && NAME_PART_RE.test(sig))
    || (key === "street" && STREET_EXTRA_RE.test(sig) && !/street|address-line1|addressline1|line.?1\b/.test(sig));

  const norm = (s) => (s || "").toLowerCase().replace(/\s+/g, " ").trim();

  // Everything textual that hints what an input is for.
  function signature(el) {
    const bits = [el.name, el.id, el.placeholder, el.getAttribute("aria-label")];
    const al = el.getAttribute("aria-labelledby");
    if (al) al.split(/\s+/).forEach((id) => {
      const n = byId(el, id); if (n) bits.push(n.textContent);
    });
    if (el.id) {
      const lab = labelFor(el);
      if (lab) bits.push(lab.textContent);
    }
    let p = el.closest("label");                       // wrapping <label>
    if (p) bits.push(p.textContent);
    // Nearest preceding label-ish text in the same field group (Greenhouse/Ashby markup).
    const grp = el.closest("div,fieldset,li,section");
    if (grp) {
      const lab = grp.querySelector("label, .label, legend");
      if (lab) bits.push(lab.textContent);
    }
    return norm(bits.filter(Boolean).join(" · "));
  }

  // (2026-12-24, Bluesight on Lever: "Please enter your address (Street Address, City, State, Zip
  // Code)" got only "60615") one box that asks for the whole address: it names an address and two
  // or more of its parts, or says full / complete / mailing address. Mirrored in
  // autoapply/planner.py full_address.
  const FULL_ADDR_PARTS = [/\bstreet\b/, /\bcity\b|\btown\b/, /\bstate\b|\bprovince\b/, /\bzip\b|postal|post ?code/, /\bcountry\b/];
  const FULL_ADDR_RE = /\b(full|complete|whole|entire)( (home|mailing|postal|residential|street))? address\b/;
  function fullAddress(el, sig) {
    if (!el || el.tagName === "SELECT") return false;
    const own = norm([el.getAttribute("aria-label"), el.placeholder, (() => { try { const l = el.id ? labelFor(el) : null; return l ? l.textContent : ""; } catch (e) { return ""; } })(),
                      (el.closest && el.closest("label") ? el.closest("label").textContent : "")].filter(Boolean).join(" "));
    const text = own || sig || "";
    if (!/\baddress\b/.test(text) || STREET_EXTRA_RE.test(text)) return false;
    if (FULL_ADDR_RE.test(text)) return true;
    return FULL_ADDR_PARTS.filter((re) => re.test(text)).length >= 2;
  }
  function categorize(el, sig) {
    const ac = norm(el.getAttribute("autocomplete"));
    if (fullAddress(el, sig)) return "address";
    // A middle, preferred or other name, or an address's second line: none of ours, even when
    // the page's autocomplete hint says otherwise.
    if (NAME_PART_RE.test(sig) && /name/.test(sig)) return null;
    if (STREET_EXTRA_RE.test(sig) && /address|street|addr/.test(sig) && !/street|address-line1|addressline1|line.?1\b/.test(sig)) return null;
    for (const c of CATEGORIES) {
      if (ac && c.ac.includes(ac)) {
        if (vetoed(c.key, sig)) continue;
        return c.key;
      }
    }
    for (const c of CATEGORIES) {
      if (c.re.test(sig)) {
        if (vetoed(c.key, sig)) continue;
        // (2026-11-18) "Phone Device Type" asks which KIND of phone, never the number: the
        // number was offered to that list as its answer (autoapply/commonsense.py answers it).
        if (c.key === "phone" && (PHONE_KIND_RE.test(sig) || PHONE_EXT_RE.test(sig))) continue;
        return c.key;
      }
    }
    return null;
  }
  const PHONE_KIND_RE = /(phone|telephone|number|device)[\s_-]*(device[\s_-]*)?type\b|type of (phone|telephone|device|number)/;

  // "Phone Extension" asks for an extension, never the number (a Workday form, 2026-11-19: the
  // whole number sat in it, left by earlier fills).
  const PHONE_EXT_RE = /(phone|telephone|\btel|mobile)[\s_-]*ext(ension|n)?\b|\bext(ension|n)?\b[\s_.#-]*(number|no|num)?\s*$|\bextension\b/;

  const FILLABLE_TYPES = new Set(["text", "email", "tel", "url", "search", ""]);

  // Is this control one a PERSON could see and type into? Anything else is left alone,
  // and not only because filling it is pointless: an input with no size, parked off the
  // canvas, or drawn at opacity 0 is the classic anti-spam honeypot, and a value in it
  // gets the whole application binned as a bot submission. So the rule is strict on
  // purpose. (Visibility predicate adapted from AIHawk's snapshot code, MIT; see NOTICES.md.)
  function shown(el) {
    if (el.disabled || el.readOnly) return false;
    const rect = el.getBoundingClientRect() || {};
    if (!rect.width && !rect.height) return false;                        // no box at all
    if (parkedOffCanvas(el, rect)) return false;                         // parked off-canvas
    // An element inside a same-origin frame is styled by ITS window.
    let view = window;
    try { if (el.ownerDocument && el.ownerDocument.defaultView) view = el.ownerDocument.defaultView; } catch (e) { view = window; }
    const gcs = (view && typeof view.getComputedStyle === "function") ? view.getComputedStyle(el) : null;
    if (gcs && (gcs.display === "none" || gcs.visibility === "hidden" ||
                gcs.opacity === "0")) return false;
    return true;
  }

  // An anti-spam trap that says so in its label (Workday: "Enter website. This input is for
  // robots only, do not enter if you're human."). A value in it marks the application as a bot's.
  const HONEYPOT_RE = /robots? only|for robots|if you('|\u2019| a)re (a )?human|not (a )?human|leave (this|it)( field)? (blank|empty)|honey[ _-]?pot/i;
  function honeypot(el) {
    // (2026-12-24, AutoZone on Oracle) the trap is often named only by its name or id ("honey-pot")
    const bits = [el.getAttribute("aria-label"), el.placeholder, el.name, el.id];
    if (el.id) { const l = labelFor(el); if (l) bits.push(l.textContent); }
    const p = el.closest && el.closest("label"); if (p) bits.push(p.textContent);
    bits.push(ariaLabelledText(el));
    return HONEYPOT_RE.test(bits.filter(Boolean).join(" ")) || (typedBox(el) && outOfSight(seenFace(el)));
  }
  // (2026-12-31, Capital One on Workday: every From and To was skipped as out of sight, and the page
  // was called done) a date's Month / Year box is bare: the site draws "MM" / "YYYY" over it, and
  // that drawn date is what the person sees and types on. It is judged by the date around it.
  const seenFace = (el) => (isDateSeg(el) ? segGroupOf(el) : el);

  // ---- (2026-12-25) A box the person cannot see is not theirs to have filled, however it is kept
  // out of sight: by its own style or by anything around it (see-through, cut to nothing, shrunk,
  // parked beside the page, words with no colour). Judged from styles and places alone, so a box
  // that is only further down, or in a panel that scrolls, counts as seen; ``now`` is the look just
  // before a box is filled, when it has been scrolled to: it must be on screen, with nothing solid
  // in front of it. What the page does not tell counts as seen.
  const UNSEEN_OPACITY = 0.1, UNSEEN_PX = 6, UNSEEN_ASIDE = 400;
  function typedBox(el) {
    const tag = String(el.tagName || "").toUpperCase();
    if (tag === "TEXTAREA") return true;
    if (tag === "SELECT") return !widgetBeside(el);
    return tag === "INPUT" && FILLABLE_TYPES.has(String(el.type || "").toLowerCase()) && !isWidgetInput(el);
  }
  // A list the site draws itself keeps the browser's own beside it, out of sight (Select2): the
  // drawn one is what the person sees.
  function widgetBeside(sel) {
    const p = sel.parentElement;
    return !!p && qsaSafe("[role='combobox'], [aria-haspopup], button, [class*='select' i]", p).some((x) => {
      if (x === sel || x.contains(sel) || sel.contains(x)) return false;
      const r = x.getBoundingClientRect() || {};
      return r.width > 20 && r.height > 10 && !outOfSight(x);
    });
  }
  const alphaOf = (c) => {
    if (c === "transparent") return 0;
    const m = /^rgba?\(([^)]+)\)$/.exec(String(c || ""));
    const a = m ? m[1].split(/[\s,/]+/).filter(Boolean)[3] : undefined;
    return a === undefined ? 1 : /%$/.test(a) ? parseFloat(a) / 100 : parseFloat(a);
  };
  // clip-path or clip that leaves nothing of the element
  function cutAway(cs) {
    const path = String(cs.clipPath || cs.webkitClipPath || ""), clip = String(cs.clip || "");
    const inset = /^inset\(([^)]*)/.exec(path);
    if (inset) {
      const v = inset[1].split(/\bround\b/)[0].trim().split(/\s+/).map((x) => (/%$/.test(x) ? parseFloat(x) : 0));
      const t = v[0] || 0, r = v[1] === undefined ? t : v[1], b = v[2] === undefined ? t : v[2], l = v[3] === undefined ? r : v[3];
      if (t + b >= 95 || l + r >= 95) return true;
    }
    if (/^(circle|ellipse)\(\s*0(px|%)?[\s)]/.test(path)) return true;
    const poly = /^polygon\((?:\w+,\s*)?([^)]*)\)/.exec(path);
    if (poly && new Set(poly[1].split(",").map((x) => x.trim())).size < 3) return true;
    if (/^rect\(/.test(clip) && !/auto/.test(clip) && /absolute|fixed/.test(cs.position || "")) {
      const c = (clip.match(/-?[\d.]+/g) || []).map(Number);
      if (c.length === 4 && (c[2] - c[0] < UNSEEN_PX || c[1] - c[3] < UNSEEN_PX)) return true;
    }
    return false;
  }
  function outOfSight(el, o) {
    try { return unseenWhy(el, o) !== ""; } catch (e) { return false; }
  }
  function unseenWhy(el, o) {
    const now = !!(o && o.now);
    const r0 = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (!r0 || r0.left === undefined || r0.top === undefined || (!r0.width && !r0.height)) return "";
    let view = viewOf(el), see = 1, pos = "", aside = true;
    const b = { l: r0.left, t: r0.top, r: r0.left + r0.width, b: r0.top + r0.height };
    const cutTo = (q) => { b.l = Math.max(b.l, q.left); b.t = Math.max(b.t, q.top); b.r = Math.min(b.r, q.left + q.width); b.b = Math.min(b.b, q.top + q.height); };
    const small = () => b.r - b.l < UNSEEN_PX || b.b - b.t < UNSEEN_PX;
    if (small()) return "small";
    if (!now && parkedOffCanvas(el, r0)) return "parked";
    for (let p = el, i = 0; p && i < 200; i++) {
      const cs = view.getComputedStyle(p);
      if (!cs) return "";
      const op = parseFloat(cs.opacity);
      if (!(o && o.ownOpacity === false && p === el)) see *= Number.isFinite(op) ? op : 1;
      if (see < UNSEEN_OPACITY) return "see-through";
      if (p === el) {
        if (cs.visibility === "hidden" || cs.visibility === "collapse") return "hidden";
        if (/^(INPUT|TEXTAREA)$/.test(String(el.tagName).toUpperCase()) && (alphaOf(cs.webkitTextFillColor || cs.color) < UNSEEN_OPACITY || parseFloat(cs.fontSize) < 3)) return "no words";
      }
      if (cutAway(cs)) return "cut away";
      const doc = p.ownerDocument, root = p === doc.documentElement || p === doc.body;
      if (p !== el && !root) {
        // a box placed on its own is cut only by what it is placed in
        const holds = cs.position !== "static" || (cs.transform && cs.transform !== "none");
        if (!((pos === "absolute" || pos === "fixed") && !holds) && !(pos === "fixed" && (!cs.transform || cs.transform === "none"))) {
          const q = p.getBoundingClientRect(), ox = cs.overflowX || "visible", oy = cs.overflowY || "visible";
          const cuts = (v) => v !== "visible" && v !== "";
          if (cuts(ox) || cuts(oy)) {
            if (now) cutTo({ left: cuts(ox) ? q.left : b.l, width: cuts(ox) ? q.width : b.r - b.l, top: cuts(oy) ? q.top : b.t, height: cuts(oy) ? q.height : b.b - b.t });
            else {
              // it may scroll to the box, within its own size, never to the left of or above its start
              if ((cuts(ox) && b.r <= q.left - (p.scrollLeft || 0)) || (cuts(oy) && b.b <= q.top - (p.scrollTop || 0))) return "parked";
              if (cuts(ox)) { const w = Math.min(b.r - b.l, q.width); b.l = Math.max(q.left, Math.min(b.l, q.left + q.width - w)); b.r = b.l + w; aside = false; }
              if (cuts(oy)) { const h = Math.min(b.b - b.t, q.height); b.t = Math.max(q.top, Math.min(b.t, q.top + q.height - h)); b.b = b.t + h; }
            }
            if (small()) return "cut";
          }
          pos = cs.position;
        }
      }
      if (p === el) pos = cs.position;
      let up = p.assignedSlot || p.parentElement;
      if (!up) { const g = p.getRootNode && p.getRootNode(); up = g && g.host ? g.host : null; }
      if (!up) {
        // out of a frame this page can read: its own element, where it stands on the page around it
        let f = null; try { f = view.frameElement; } catch (e) { f = null; }
        if (now) cutTo({ left: 0, top: 0, width: view.innerWidth, height: view.innerHeight });
        if (now && small()) return "off screen";
        if (!f) break;
        const q = f.getBoundingClientRect(), w = Math.min(b.r - b.l, q.width), h = Math.min(b.b - b.t, q.height);
        b.l = q.left + Math.max(0, Math.min(b.l, q.width - w)); b.r = b.l + w; b.t = q.top + Math.max(0, Math.min(b.t, q.height - h)); b.b = b.t + h;
        if (small()) return "cut";
        view = viewOf(f); pos = view.getComputedStyle(f).position; aside = true;
        up = f;
      }
      p = up;
    }
    if (aside && !now && b.l + Number(view.scrollX || 0) > Math.max(view.innerWidth || 0, 600) + UNSEEN_ASIDE) return "beside the page";
    return now && behindOf(el) ? "behind" : "";
  }
  // Is the whole box behind something solid? Everything drawn above it at three places, top to
  // bottom: its own label, or anything see-through, does not hide it.
  function behindOf(el) {
    const root = el.getRootNode && el.getRootNode(), view = viewOf(el), r = el.getBoundingClientRect();
    if (!root || !root.elementsFromPoint || view.getComputedStyle(el).pointerEvents === "none") return false;
    const solid = (h) => {
      const cs = view.getComputedStyle(h);
      return alphaOf(cs.backgroundColor) > 0.9 || (cs.backgroundImage && cs.backgroundImage !== "none") || /^(IMG|CANVAS|VIDEO|IFRAME|FRAME|OBJECT|EMBED)$/.test(h.tagName);
    };
    const own = (h) => { const l = h.closest && h.closest("label"); return !!l && Array.from(el.labels || []).includes(l); };
    let looked = 0;
    for (const at of [0.25, 0.5, 0.75]) {
      const x = r.left + r.width * at, y = r.top + r.height / 2;
      if (x < 0 || y < 0 || x > view.innerWidth || y > view.innerHeight) continue;
      const pile = root.elementsFromPoint(x, y), k = pile.findIndex((h) => h === el || el.contains(h));
      if (k < 0 || !pile.slice(0, k).some((h) => solid(h) && !own(h))) return false;
      looked++;
    }
    return looked > 0;
  }
  // A choice is seen by its words or the box drawn for it: the browser's own circle or tick is
  // often out of sight behind it.
  function toggleUnseen(el) {
    const face = (el.id && labelFor(el)) || (el.closest && el.closest("label")) || el.parentElement;
    return outOfSight(el) && (!face || outOfSight(face));
  }
  // A drawn list is seen by the box around its own (often see-through) input.
  const listUnseen = (el) => outOfSight(visibleBox(el), { ownOpacity: false });
  /** Is the frame the shell tagged ``prefix`` out of the person's sight here? null: not on this page. */
  function frameUnseen(prefix) {
    const f = qsaDeep("iframe[data-sj-frame], frame[data-sj-frame]").find((x) => x.getAttribute("data-sj-frame") === String(prefix));
    return f ? (() => { const r = f.getBoundingClientRect(); return (!r.width && !r.height) || outOfSight(f); })() : null;
  }
  /** Just before it is filled, scrolled to: is the field on screen? */
  function unseenNow(el) {
    const typed = typedBox(el), t = String(el.type || "").toLowerCase();
    if (t === "file") return false;
    if (t === "radio" || t === "checkbox") return toggleUnseen(el);
    return typed ? outOfSight(seenFace(el), { now: true }) : false;
  }

  // (2026-12-11, Walmart) A one-time code box: the code the site sent to the person's email or
  // phone. Only the person has it, so no fill, plan or walk ever touches one (the walk typed into
  // Walmart's six "Digit N of 6" boxes while the person was typing the code). Read from the box's
  // own signals: autocomplete="one-time-code", its words, or a row of 4+ single-character boxes.
  const CODE_WORDS_RE = /\b(otp|one[- ]?time (pass)?code|one[- ]?time password|pass ?code|verification code|security code|confirmation code|access code|digit \d+ of \d+|enter (the|your) code)\b/i;
  function codeBox(el) {
    if (!el || String(el.tagName || "").toUpperCase() !== "INPUT") return false;
    const t = String(el.type || "text").toLowerCase();
    if (!/^(text|tel|number|password)$/.test(t)) return false;
    const bits = [el.getAttribute("aria-label"), el.placeholder, el.name, el.id];
    if (el.id) { const l = labelFor(el); if (l) bits.push(l.textContent); }
    const p = el.closest && el.closest("label"); if (p) bits.push(p.textContent);
    bits.push(ariaLabelledText(el));
    const said = bits.filter(Boolean).join(" ");
    // (2026-12-24, PayPal on Eightfold) the site marks its Phone box autocomplete="one-time-code" to
    // keep browsers from filling it: a box that names itself a phone, a zip or a country code is
    // never a code box, whatever its hint says
    if (CODE_NOT_RE.test(said) && !CODE_WORDS_RE.test(said)) return false;
    if (/one-time-code/i.test(el.getAttribute("autocomplete") || "")) return true;
    if (CODE_WORDS_RE.test(said)) return true;
    // a row of 4+ one-character boxes in a container that holds nothing else to type in (a middle
    // initial beside other fields, or three initials, is not a code)
    if (el.maxLength === 1) {
      let box = el.parentElement;
      for (let i = 0; i < 3 && box; i++, box = box.parentElement) {
        const typed = Array.from(box.querySelectorAll("input, textarea, select")).filter((x) => !/^(hidden|submit|button|reset|image|checkbox|radio)$/i.test(x.type || ""));
        if (typed.some((x) => x.maxLength !== 1)) break;
        if (typed.length >= 4) return true;
      }
    }
    return false;
  }
  // The page's code step: shown code boxes, as {ref (the first empty one), boxes, filled}, or null
  const CODE_NOT_RE = /\b(phone|mobile|cell|telephone|zip|postal|post ?code|country|dial|calling|area)\b/i;
  function codeStep() {
    const boxes = qsaDeep("input").filter((e) => boxShown(e) && !e.disabled && codeBox(e));
    if (!boxes.length) return null;
    // (2026-12-24, PayPal on Eightfold) a code step is a page that asks for the code: its code
    // boxes and little else. A whole application form with one odd box is not one.
    const others = qsaDeep("input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='reset']):not([type='image']):not([type='checkbox']):not([type='radio']), select, textarea")
      .filter((e) => boxShown(e) && !e.disabled && !boxes.includes(e) && !honeypot(e) && !siteSearch(e) && !sideWidget(e));
    if (others.length > 2) return null;
    const empty = boxes.find((e) => !String(e.value || "").trim());
    return { ref: fieldRef(empty || boxes[0]), boxes: boxes.length, filled: !empty };
  }

  // Off the PAGE (left:-9999px), not merely scrolled out of view. The rect is relative to the
  // viewport, so a field the person scrolled past has a negative bottom too: add the scroll back
  // (a real page filled after scrolling to the bottom skipped every field above the fold).
  function parkedOffCanvas(el, rect) {
    if (rect.right === undefined || rect.bottom === undefined) return false;
    let v = window;
    try { v = (el.ownerDocument && el.ownerDocument.defaultView) || window; } catch (e) { v = window; }
    const sx = Number(v.scrollX || v.pageXOffset || 0), sy = Number(v.scrollY || v.pageYOffset || 0);
    if (rect.right + sx <= 0) return true;
    if (rect.bottom + sy > 0) return false;
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (p.scrollTop > 0) return false;                  // scrolled past inside a scrolling panel
    }
    return true;
  }

  // The SITE's own search box (a careers page's "Search jobs" and "City, state" pair), not a
  // question on an application. On a job description page these are often the only inputs, and
  // a fill once typed the person's city into Amazon's job search. Never filled, never planned.
  const SITE_SEARCH_RE = /search (for )?jobs|job search|keyword|search by (title|keyword)|find (your next )?jobs?\b/i;
  // ---- (2026-12-02, Chewy's job page) What is not the application: the site's widgets beside it --
  // Kofi pressed Autofill on a job description page: it ended on "1 needs you: Enter Email
  // address" (the "Get notified for similar jobs" box) and the pointer read the site's chat
  // widget. Decided by the page's structure, never by a site's wording:
  //   * a box inside the page's footer / aside landmarks, in a small group (a few boxes, no file);
  //   * a box inside a panel pinned over the page that does not block it (not modal, off the
  //     page's centre: a chat widget), holding one or two boxes and no file;
  //   * on a job page (an Apply-to-start button outside any form, and only a few boxes on the
  //     whole page, none a file): a small form (one or two boxes) with its OWN button that is not
  //     an apply button (a job alert's Submit, a "Get Started").
  // Such a box is never offered to the plan, never filled, never counted as needing the person.
  const APPLY_START_RE = /^(apply|apply now|apply for (this )?(job|role|position)|apply online|start (your )?application|i'?m interested)$/i;
  const SIDE_BTN_SEL = "button, input[type='submit'], input[type='button'], [role='button']";
  const SIDE_FIELD_SEL = "input, textarea, select, [role='combobox'], [contenteditable='true']";
  function sideWords(b) { return String((b && (b.innerText || b.value || b.getAttribute("aria-label"))) || "").replace(/\s+/g, " ").trim(); }
  function sideBoxes(root) {
    return qsaSafe(SIDE_FIELD_SEL, root).filter((el) => {
      const t = String(el.getAttribute("type") || "").toLowerCase();
      if (/^(hidden|submit|button|reset|image)$/.test(t)) return false;
      if (t === "file") return true;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
  }
  const smallGroup = (root, most) => { const b = sideBoxes(root); return b.length <= most && !b.some((x) => /^file$/i.test(x.getAttribute("type") || "")); };
  // the landmark or pinned panel ``el`` sits in, when it is beside the page (not the application)
  function sidePanel(el) {
    if (!el || !el.closest) return null;
    // (2026-12-12, Thermo Fisher on Phenom) a chat's own frame (same origin) is pinned in a panel of
    // the page: from the top of a frame's document the climb goes on from the frame that holds it
    for (let cur = el, hop = 0; cur && cur.closest && hop < 4; hop++) {
      const lm = cur.closest("footer, aside, [role='contentinfo'], [role='complementary']");
      if (lm) return lm;
      const doc = cur.ownerDocument || document, win = doc.defaultView || window;
      const vw = win.innerWidth || 1200, vh = win.innerHeight || 800;
      const inFrame = win !== window;
      let found = null, stop = false;
      for (let n = cur, i = 0; n && n.nodeType === 1 && i < 40; i++) {
        if (n === doc.body || n === doc.documentElement) break;
        let pos = "";
        try { pos = win.getComputedStyle(n).position; } catch (e) { pos = ""; }
        if (pos === "fixed") {
          if (n.getAttribute("aria-modal") === "true") { stop = true; break; }
          try { if (n.tagName === "DIALOG" && n.matches(":modal")) { stop = true; break; } } catch (e) { /* old engine */ }
          const r = n.getBoundingClientRect();
          const centre = r.left <= vw / 2 && r.right >= vw / 2 && r.top <= vh / 2 && r.bottom >= vh / 2;
          // inside a frame a bar over the frame says nothing of the page: the frame's place decides
          if (!centre) { found = n; break; }
          if (!inFrame) { stop = true; break; }
          break;
        }
        n = n.parentElement || (n.getRootNode && n.getRootNode() && n.getRootNode().host) || null;
      }
      if (found) return found;
      if (stop) return null;
      let fe = null;
      try { fe = win.frameElement; } catch (e) { fe = null; }     // another site's frame: no way out
      cur = fe;
    }
    return null;
  }
  // the page's Apply-to-start button outside any form, and whether the page has only a few boxes
  // (memoised for a moment: extractForm asks once per box)
  let _jobSig = null;
  function jobSignals() {
    const now = Date.now();
    if (_jobSig && now - _jobSig.at < 300) return _jobSig;
    let start = null;
    for (const b of qsaDeep("a, " + SIDE_BTN_SEL)) {
      // the page's own Apply, in its content: never one inside a form, a menu or the footer
      if (!APPLY_START_RE.test(sideWords(b)) || (b.closest && b.closest("form, header, nav, footer"))) continue;
      const r = b.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) { start = b; break; }
    }
    let few = false;
    if (start) {
      const boxes = [];
      // (2026-12-12, Thermo Fisher) the site's job search bar is not the application's either
      for (const r of searchRoots()) for (const el of sideBoxes(r)) if (!el.closest("[role='search'], search, header, nav") && !siteSearch(el) && !sidePanel(el)) boxes.push(el);
      few = boxes.length <= 3 && !boxes.some((x) => /^file$/i.test(x.getAttribute("type") || ""));
    }
    _jobSig = { at: now, start, few };
    return _jobSig;
  }
  // the small group a box belongs to: its form, else the nearest wrapper that holds a button
  function boxGroup(el) {
    const f = el.form || (el.closest && el.closest("form"));
    if (f) return f;
    for (let n = el.parentElement, i = 0; n && i < 6; n = n.parentElement, i++) {
      if (qsaSafe(SIDE_BTN_SEL, n).some((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; })) return n;
    }
    return null;
  }
  function sideForm(el) {
    const sig = jobSignals();
    if (!sig.start || !sig.few) return false;
    const g = boxGroup(el);
    if (!g || g.contains(sig.start) || !smallGroup(g, 2)) return false;
    const btns = qsaSafe(SIDE_BTN_SEL, g).filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    // its own button moves an application on (Apply, Next, Continue): then it is a step of one
    return btns.length > 0 && !btns.some((b) => /\bappl(y|ication)\b|^(next|continue)\b/i.test(sideWords(b)));
  }
  // (2026-12-12, Thermo Fisher: "Add To Cart" beside "Apply Now") a tick box outside any form in the
  // small bar that holds the page's own Apply: a job action (save, compare), not the application
  function jobAction(el) {
    if (!el || String(el.type || "").toLowerCase() !== "checkbox" || el.form || (el.closest && el.closest("form"))) return false;
    const start = jobSignals().start;
    if (!start) return false;
    for (let n = el.parentElement, i = 0; n && i < 4; n = n.parentElement, i++) {
      if (n.contains(start)) return sideBoxes(n).length === 1;
    }
    return false;
  }
  // ---- (2026-12-24) What is never the application, whatever the page draws: a chat or chatbot
  // (University of Miami on Phenom: the agent opened the recruiting chatbot, pressed "I'm interested"
  // and typed the person's first name; Pella on Oracle: the resume went into the "Ask Me Something"
  // chat's attachment), and a talent-community, newsletter or job-alert sign-up. Read from the
  // structure the widget is built of (its elements' own names: a "chatbot-window", a <phenom-chatbot>,
  // an "oda-chat-footer", a role=log), and for a sign-up from the small group's own heading; never a
  // site's wording list. Nothing inside one is ever filled, pressed, typed into or uploaded to (only
  // its own Close, when it covers the page).
  const CHAT_TOKEN_RE = /^(chat|chats|chatbot|chatbots|chatbox|chatwidget|livechat|messenger|bot|bots|webchat)$/i;
  function nameTokens(n) {
    const raw = [n.tagName || "", n.id || "", typeof n.className === "string" ? n.className : (n.getAttribute && n.getAttribute("class")) || "",
                 (n.getAttribute && (n.getAttribute("aria-label") || "")) || "", (n.getAttribute && (n.getAttribute("data-testid") || "")) || ""].join(" ");
    return raw.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[^A-Za-z]+/).filter(Boolean);
  }
  function chatWidget(el) {
    let n = el, hops = 0;
    for (let i = 0; n && i < 24; i++) {
      if (n.nodeType === 11) { n = n.host; if (++hops > 3) break; continue; }      // out of a shadow root
      if (n.nodeType !== 1) break;
      const tag = String(n.tagName || "").toUpperCase();
      if (tag === "BODY" || tag === "HTML" || tag === "FORM" || tag === "MAIN") break;
      if (n.getAttribute && n.getAttribute("role") === "log") return true;
      if (nameTokens(n).some((t) => CHAT_TOKEN_RE.test(t))) return true;
      n = n.parentNode;
    }
    return false;
  }
  const SIGNUP_RE = /\b(talent (community|network|pool|portal)|join (our|the) (talent|community|network|mailing list)|newsletter|job alerts?|get (job )?(alerts|notified)|sign up for (alerts|updates|job)|subscribe|stay (in touch|connected|informed)|keep me (posted|updated|informed))\b/i;
  function signupWidget(el) {
    for (let n = el && el.parentElement, i = 0; n && i < 7; n = n.parentElement, i++) {
      const tag = String(n.tagName || "").toUpperCase();
      if (tag === "BODY" || tag === "HTML") break;
      const boxes = sideBoxes(n);
      if (boxes.length > 3 || boxes.some((x) => /^file$/i.test(x.getAttribute("type") || ""))) break;   // the application's own area
      let t = "";
      try { t = String(n.innerText != null ? n.innerText : n.textContent || "").slice(0, 600); } catch (e) { t = ""; }
      if (SIGNUP_RE.test(t)) return true;
    }
    return false;
  }
  /** "" when ``el`` may be part of the application; else what it is ("chat" | "signup" | "side"). */
  function notApplication(el) {
    if (!el) return "";
    try { if (chatWidget(el)) return "chat"; } catch (e) { /* plain */ }
    try { if (signupWidget(el)) return "signup"; } catch (e) { /* plain */ }
    try { if (sideWidget(el)) return "side"; } catch (e) { /* plain */ }
    return "";
  }
  // ---- (2026-12-24) The resume goes only into the application's resume box: Mirantis on
  // SmartRecruiters put it in "Upload profile image", Pella in a chat's attachment, PayPal in
  // Eightfold's "Use AI to find out how well you match". A file box is the resume's when its own
  // words (or the words of its small area) say resume or CV, or when it is the form's only document
  // box; never a box that takes only pictures or names a photo, a chat's or a sign-up's box, a
  // site's match-scoring upload, or any box on a job page before the application opens.
  const PHOTO_BOX_RE = /\b(photo|photograph|picture|image|avatar|headshot|selfie)\b/i;
  const IMAGE_ONLY_RE = /^(image\/[\w.+*-]+|\.(png|jpe?g|gif|webp|heic|heif|svg|bmp|tiff?|avif))$/i;
  const MATCH_BOX_RE = /\b(how well (you|your (resume|profile|skills)) (match|fit)|find (out )?(your )?(best |job )?match|match(ing)? (score|percentage|jobs)|see (how|if) (you|your resume) (match|fit)|jobs? (that )?(match|fit) (you|your)|recommend(ed)? jobs|similar jobs)\b/i;
  function fileArea(f) {
    let near = "";
    for (let n = f.parentElement, i = 0; n && i < 5; n = n.parentElement, i++) {
      if (qsaSafe("input, textarea, select", n).some((x) => x !== f && x.type !== "hidden" && x.type !== "file")) break;
      try { near = String(n.innerText != null ? n.innerText : n.textContent || "").slice(0, 400); } catch (e) { near = ""; }
    }
    return near;
  }
  function resumeBoxNo(f, opts) {
    if (!f) return "none";
    const accept = String(f.getAttribute("accept") || "").split(",").map((x) => x.trim()).filter(Boolean);
    if (accept.length && accept.every((a) => IMAGE_ONLY_RE.test(a))) return "photo";
    const own = fileBoxWords(f);
    const area = fileArea(f);
    if (PHOTO_BOX_RE.test(own + " " + area) && !RESUME_BOX_RE.test(own)) return "photo";
    const w = notApplication(f);
    if (w === "chat" || w === "signup") return w;
    if (MATCH_BOX_RE.test(own + " " + area)) return "match";
    if (!(opts && opts.noJobPage)) { try { if (jobPageOnly()) return "job-page"; } catch (e) { /* not one */ } }
    return "";
  }
  function resumeBoxOk(f) { return !resumeBoxNo(f); }
  // Read back: does a file box of the page hold this file (by name)?
  function holdsFileNamed(ref, name) {
    const n = String(name || "").toLowerCase();
    if (!n) return false;
    const el = ref ? elByRef(ref) : null;
    const boxes = el ? [el] : qsaDeep('input[type="file"]');
    return boxes.some((f) => [...(f.files || [])].some((x) => String(x.name).toLowerCase() === n));
  }
  /** A box that belongs to a site widget beside the application, never to the application. */
  function sideWidget(el) {
    if (!el) return false;
    try { if (chatWidget(el)) return true; } catch (e) { /* plain */ }      // (2026-12-24) a chat is never the form
    if (jobAction(el)) return true;
    const p = sidePanel(el);
    if (p && smallGroup(p, p.matches && p.matches("footer, aside, [role='contentinfo'], [role='complementary']") ? 3 : 2)) return true;
    return sideForm(el);
  }
  /** A button of such a widget (its Submit, its Send): never the page's Submit or Next. */
  function sideButton(b) {
    if (!b || !b.closest || APPLY_START_RE.test(sideWords(b))) return false;    // the page's own Apply
    let g = b.form || b.closest("form");
    if (!g) {
      for (let n = b.parentElement, i = 0; n && i < 4; n = n.parentElement, i++) {
        const k = sideBoxes(n).length;
        if (k) { if (k <= 2) g = n; break; }                 // its own small group, never the whole page
      }
    }
    if (!g) return !!sidePanel(b);
    const boxes = sideBoxes(g);
    return boxes.length > 0 && boxes.every(sideWidget);
  }
  /** A frame (by the shell's data-sj-frame tag) pinned beside the page or in its footer: a chat
   * widget's frame, never walked or counted as the application's. */
  function sideFrame(prefix) {
    const f = qsaDeep("iframe[data-sj-frame], frame[data-sj-frame]").find((x) => x.getAttribute("data-sj-frame") === String(prefix));
    return !!(f && sidePanel(f));
  }

  function siteSearch(el) {
    if (!el || !el.closest) return false;
    if (el.closest('[role="search"], search, header, nav')) return true;
    const form = el.form || el.closest("form");
    if (form) {
      const bits = [form.getAttribute("action"), form.getAttribute("role"), form.getAttribute("name"),
                    form.getAttribute("aria-label"), form.id, String(form.className || "")];
      if (/search/i.test(bits.filter(Boolean).join(" "))) return true;
    }
    const own = [el.getAttribute("name"), el.id, el.getAttribute("placeholder"), el.getAttribute("aria-label")];
    return SITE_SEARCH_RE.test(own.filter(Boolean).join(" "));
  }

  // Is the page open an application form, or a job page whose only boxes are the site's own
  // search? A form asks for the person (an email or phone, a name, a resume upload) or asks
  // questions (radios, dropdowns, an essay box), or the page is a known application system. A page with none of those is not filled at all; the
  // person is told to press the site's Apply button first.
  const PERSON_FIELD_RE = /e-?mail|phone|mobile|first name|last name|full name|legal name|\bname\b|resume|\bcv\b/i;
  function applicationForm() {
    return withRoots(() => {
      // (2026-12-02, Chewy) a job page: its Apply button outside any form and no box of the
      // application on it (only a job alert's, a chat's): not a form, whatever system runs the site
      if (jobPageOnly()) return false;
      if (recipeFor()) return true;
      if (hasResumeUpload()) return true;
      // The page footer (a "get job alerts" email box, the site's language picker) is not an
      // application. Amazon's footer is a div, so match the footer by role, id and class too.
      const fields = extractForm({}).filter((f) => {
        const el = elByRef(f.ref);
        if (el && el.closest && el.closest('footer, [role="contentinfo"], [id*="footer" i], [class*="footer" i]')) return false;
        return !/alert|newsletter|subscribe|^\s*(language|english)\s*$/i.test(f.label || "");
      });
      if (fields.some((f) => f.type === "email" || f.type === "tel" || PERSON_FIELD_RE.test(f.label || ""))) return true;
      // A page of screening questions (radios, dropdowns, an essay box) is a form too.
      if (fields.some((f) => ["radio", "select", "textarea", "file"].includes(f.type))) return true;
      return fields.filter((f) => f.type !== "checkbox").length >= 2;
    });
  }
  function jobPageOnly() {
    if (!jobSignals().start) return false;
    for (const r of searchRoots()) {
      for (const el of sideBoxes(r)) {
        if (el.closest("[role='search'], search, header, nav") || siteSearch(el)) continue;
        if (/^file$/i.test(el.getAttribute("type") || "")) {
          // (2026-12-24, PayPal on Eightfold) a match-scoring, chat or photo upload on the job page
          // is not the application's
          if (resumeBoxNo(el, { noJobPage: true })) continue;
          return false;
        }
        if (!sideWidget(el)) return false;
      }
    }
    return true;
  }
  // The site's own button to start the application, for the "press Apply first" message.
  function applyButtonLabel() {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const el = [...document.querySelectorAll('a, button, [role="button"], input[type="submit"]')]
      .find((e) => vis(e) && /^(apply|apply now|apply for (this )?job|apply online|start (your )?application|i'?m interested)$/i
        .test(String(e.innerText || e.value || "").replace(/\s+/g, " ").trim()));
    return el ? String(el.innerText || el.value).replace(/\s+/g, " ").trim().slice(0, 40) : "";
  }

  function candidates() {
    const out = [];
    qsaDeep("input, textarea, select").forEach((el) => {
      if (!shown(el) || honeypot(el) || codeBox(el) || siteSearch(el)) return;
      const tag = el.tagName.toLowerCase();
      if (tag === "input") {
        const t = (el.type || "text").toLowerCase();
        if (!FILLABLE_TYPES.has(t)) return;                // skip file/checkbox/radio/password/submit
        if (isWidgetInput(el)) return;                     // a custom dropdown's search box: fillWidgets
      }
      out.push(el);
    });
    return out;
  }

  // React/Vue-safe value set: use the native setter, then fire input+change so the
  // framework's state updates (a plain el.value = x is ignored by controlled inputs).
  function setNativeValue(el, value) {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype
                : el.tagName === "SELECT"   ? HTMLSelectElement.prototype
                :                              HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function fillSelect(el, value) {
    const want = norm(value);
    const opts = [...el.options].filter((opt) => !opt.disabled);
    const exact = opts.find((opt) => norm(opt.value) === want || norm(opt.textContent) === want);
    const prefix = opts.filter((opt) => norm(opt.textContent).startsWith(want));
    const opt = exact || (prefix.length === 1 ? prefix[0] : null);
    if (!opt) return false;
    setNativeValue(el, opt.value);
    return true;
  }

  // (2026-11-26) The visible pointer (extension/pointer_overlay.js), while the desktop shell
  // asks for it: each field this fill sets, named beside the drawn pointer.
  let _pointerOn = false;
  let _pacing = false;                   // the paced pass moves the pointer itself
  // (2026-11-26) The whole fast fill's pointer time is capped: a 30-field form adds about 6 s.
  const PACE_TOTAL_MS = 6000, PACE_MIN_MS = 60, PACE_MAX_MS = 200;
  function pointTo(el, verb, now) {
    if (!_pointerOn || !el || (_pacing && !now)) return;
    try {
      const P = window.TailorPointer;
      if (!P) return;
      const lab = cleanLabel(rawLabel(el) || el.getAttribute("aria-label") || "").replace(/\s*\*\s*$/, "").slice(0, 40);
      P.at(el, (verb || "Filling") + (lab ? ": " + lab : ""), now ? { now: true } : undefined);
    } catch (e) { /* only a picture */ }
  }
  function markFilled(el, from) {
    _gen++; tick(1);                         // the form changed; one more field done
    learnNoteApp(el);                        // (2026-12-02) the app's own value: never learned
    pointTo(el);
    el.classList.add("tailor-filled");
    setTimeout(() => el.classList.remove("tailor-filled"), 2500);
    logFill(el, from);
  }

  // ---- what this fill set, for the "Review answers" list at Ready to send (desktop shell) ----
  // Only the shell's runs log (fillAsync and applyOpsAsync turn it on). Each control a pass marks
  // is kept with where its value came from: ``_from``, set by the pass that runs ("profile",
  // "library", "workauth", "eeo_decline", "history", "today"), or the plan op's own origin.
  // takeFillLog() reads each control's question and what it shows now, then empties the log.
  // Read only by the shell's local list; never sent to a model or the broker.
  let _logOn = false;
  let _from = "";
  let _section = "";
  let _fillLog = [];
  // ``evidence``: a fill the agent decided by common sense, not from the person's own material
  // (Review answers flags it as one to check, with this reason).
  function logFill(el, from, value, label, evidence) {
    if (!_logOn || !el || _fillLog.length >= 300) return;
    const f = from || _from;
    if (!f) return;
    _fillLog.push({ el, from: f, value: value == null ? null : String(value), label: label || "", section: _section, evidence: evidence || "" });
  }

  // Plan the fill without applying it, used both to decide whether to offer the panel
  // and to run it. Returns [{el, key, value}].
  function planFill(fields, opts) {
    const recipe = (opts && "recipe" in opts) ? opts.recipe : recipeFor();
    const taken = new Set();
    const plan = planFromRecipe(recipe, fields, taken);     // 1. the recipe for this site
    // A key the recipe placed is DONE: the recipe knows the form, so the label pass must not
    // pour the same phone into "Home phone" too, or the same name into a reference's name.
    const placed = new Set(plan.map((p) => p.key));
    for (const el of candidates()) {                         // 2. the label patterns
      if (taken.has(el)) continue;
      const sig = signature(el);
      if (!sig) continue;
      const key = categorize(el, sig);
      if (!key || placed.has(key)) continue;
      const value = fields[key];
      if (!value) continue;
      if (!labelFits(el, key)) continue;
      taken.add(el);
      plan.push({ el, key, value, via: "label" });
    }
    return plan;
  }

  // A contact field's label is short ("Address", "Phone"). A long question that merely mentions
  // a keyword ("...what challenges did you face and how did you ADDRESS them?", a Workable essay)
  // is not one, and an essay box only ever takes a street address. The browser's autocomplete
  // hint, when the page gives one, is trusted over the label.
  function labelFits(el, key) {
    const ac = norm(el.getAttribute("autocomplete"));
    if (ac && CATEGORIES.some((c) => c.ac.includes(ac))) return true;
    // (2026-12-24, Bluesight) one box for the whole address says so at length
    if (key === "address" && fullAddress(el, "")) return true;
    const lab = cleanLabel(rawLabel(el));
    if (lab.length > 60) return false;
    if (tagOf(el) === "TEXTAREA" && key !== "street") return false;
    return true;
  }

  // A phone box the engine must not fill (extension, device type) that holds the person's own
  // phone number was filled by mistake by an earlier pass: emptied again (the native setter with
  // "", an input event of type deleteContentBackward, change). Anything else in it is left.
  function clearMisplacedPhone(fields) {
    const digits = String((fields && fields.phone) || "").replace(/\D/g, "");
    if (digits.length < 7) return 0;
    let n = 0;
    for (const el of qsaDeep("input")) {
      if (!FILLABLE_TYPES.has(String(el.type || "").toLowerCase()) || el.disabled || el.readOnly) continue;
      const have = String(el.value || "").replace(/\D/g, "");
      if (have.length < 7 || !(have === digits || have.endsWith(digits) || digits.endsWith(have))) continue;
      const sig = norm(cleanLabel(rawLabel(el) || el.getAttribute("aria-label") || "") + " " + (el.name || "") + " " + (el.id || ""));
      if (!PHONE_EXT_RE.test(sig) && !PHONE_KIND_RE.test(sig)) continue;
      const view = viewOf(el);
      Object.getOwnPropertyDescriptor((view.HTMLInputElement || HTMLInputElement).prototype, "value").set.call(el, "");
      try { el.dispatchEvent(new (view.InputEvent || InputEvent)("input", { bubbles: true, inputType: "deleteContentBackward" })); }
      catch (e) { el.dispatchEvent(new (view.Event || Event)("input", { bubbles: true })); }
      el.dispatchEvent(new (view.Event || Event)("change", { bubbles: true }));
      n++;
    }
    return n;
  }

  // (2026-11-19) The same for a name or a street an earlier fill put where it does not belong
  // (Workday's Middle Name holding the full name, Address Line 2 holding the street again):
  // emptied when it holds exactly the person's own full name or street. Anything else there is
  // the person's, and stays; a preferred-name box is theirs too and is never touched.
  function clearMisplacedName(fields) {
    const f = fields || {};
    const n = (v) => norm(String(v || "")).replace(/[^\p{L}\p{N} ]+/gu, "");
    const names = new Set([f.name, [f.first_name, f.last_name].filter(Boolean).join(" ")].map(n).filter((x) => x && x.includes(" ")));
    const street = n(f.street);
    if (!names.size && !street) return 0;
    let count = 0;
    for (const el of qsaDeep("input")) {
      if (!FILLABLE_TYPES.has(String(el.type || "").toLowerCase()) || el.disabled || el.readOnly) continue;
      const have = n(el.value);
      if (!have) continue;
      const sig = norm(cleanLabel(rawLabel(el) || el.getAttribute("aria-label") || "") + " " + (el.name || "") + " " + (el.id || ""));
      const nameBox = /middle|maiden|suffix|prefix/.test(sig) && /name/.test(sig) && !NAME_VETO.test(sig) && !PREFERRED_BOX_RE.test(sig);
      const lineTwo = STREET_EXTRA_RE.test(sig) && /address|street|addr/.test(sig) && !/street|address-line1|addressline1|line.?1\b/.test(sig);
      if (!((nameBox && names.has(have)) || (lineTwo && street && have === street))) continue;
      const view = viewOf(el);
      Object.getOwnPropertyDescriptor((view.HTMLInputElement || HTMLInputElement).prototype, "value").set.call(el, "");
      try { el.dispatchEvent(new (view.InputEvent || InputEvent)("input", { bubbles: true, inputType: "deleteContentBackward" })); }
      catch (e) { el.dispatchEvent(new (view.Event || Event)("input", { bubbles: true })); }
      el.dispatchEvent(new (view.Event || Event)("change", { bubbles: true }));
      count++;
    }
    return count;
  }

  // ---- (2026-11-26) Contact boxes the SITE filled: its own resume parse (Ashby, Workday's
  // "Autofill with Resume") or a saved draft put the email printed on the resume, a phone with its
  // country code, or the street in County. The application's own values win in these boxes:
  //   * every email box holds the application email (the address the app applies with), read back;
  //   * a phone box holds the profile's digits, without a country code when the page has its own
  //     country code control (Workday: "Enter a valid format for Phone Number", the retype loop);
  //   * an address box that holds ANOTHER part of the profile's address (County holding the
  //     street) gets its own part, or is emptied when the profile has none for it.
  // A box someone else's email belongs in (a referrer, a reference, a manager) is never touched.
  const EMAIL_OTHER_RE = /referr|reference|recruiter|manager|supervisor|friend|emergency|employer|hiring|alternate|alternative|secondary|backup|colleague|contact person|parent|guardian|spouse|partner|invite|sponsor|\b(work|business|corporate|employee|office|former|previous|old) e-?mail|@[a-z0-9-]+\.[a-z]/;
  const PHONE_CODE_RE = /country\s*(phone|calling|dial(l)?ing)?\s*code|countryphonecode|phone\s*(country\s*)?code|phonecode|dial(l)?ing code|calling code/;
  // Most specific first, read from the box's own label before its name and id: Workday's ids all
  // start "address--" (address--postalCode, address--regionSubdivision1), so an id alone would
  // call every one of them the street (measured at Uline, 2026-11-26).
  const ADDR_PARTS = [
    { key: "county", re: /\bcounty\b|regionsubdivision1/ },
    { key: "zip", re: /\bzip\b|postal|post.?code/ },
    { key: "city", re: /\bcity\b|\btown\b/ },
    { key: "street", re: /street|address.?line.?1|addressline1|\baddress\b/ },
  ];
  const STREETISH_RE = /^\s*\d+[a-z]?\s+\S+.*\S/i;
  function boxSig(el) {
    return norm(cleanLabel(rawLabel(el) || el.getAttribute("aria-label") || "") + " " + (el.name || "") + " " + (el.id || "")
      + " " + (el.getAttribute("data-automation-id") || ""));
  }
  function textBoxes() {
    return qsaDeep("input").filter((el) => FILLABLE_TYPES.has(String(el.type || "").toLowerCase()) && !el.disabled && !el.readOnly
      && !honeypot(el) && boxShown(el));
  }
  function emailBox(el) {
    const sig = signature(el) + " " + boxSig(el);
    if (EMAIL_OTHER_RE.test(sig)) return false;
    if (String(el.type || "").toLowerCase() === "email") return true;
    return categorize(el, signature(el)) === "email" && labelFits(el, "email");
  }
  function phoneCodeOnPage() {
    return qsaDeep("input, select, button, [role='combobox'], [role='button'], [data-automation-id]").some((el) => {
      const sig = norm([cleanLabel(rawLabel(el) || ""), el.getAttribute("aria-label"), el.getAttribute("data-automation-id"),
        el.name, el.id].filter(Boolean).join(" "));
      return PHONE_CODE_RE.test(sig);
    });
  }
  function setBox(el, value) {
    setNativeValue(el, value);
    try { el.dispatchEvent(new (viewOf(el).Event || Event)("blur", { bubbles: false })); } catch (e) { /* fine */ }
  }
  function enforceContact(fields) {
    const f = fields || {};
    const out = { email: 0, email_wrong: 0, phone: 0, address: 0, labels: [] };
    const label = (el) => cleanLabel(rawLabel(el) || el.getAttribute("aria-label") || el.name || "").slice(0, 60);
    const want = String(f.email || "").trim();
    const boxes = textBoxes();
    if (want) {
      for (const el of boxes) {
        const have = String(el.value || "").trim();
        if (!have || have.toLowerCase() === want.toLowerCase() || !emailBox(el)) continue;
        setBox(el, want);
        const back = String(el.value || "").trim().toLowerCase();
        if (back === want.toLowerCase()) { out.email++; markFilled(el, "profile"); noteFilled(el, "email", want); out.labels.push(label(el) || "Email"); }
        else out.email_wrong++;
      }
    }
    // The phone keeps the person's own saved form ("555-100-2000") wherever the page takes it. It
    // is rewritten only where it is wrong: another number than the profile's (the resume's), or
    // the same number carrying its own "+1" next to the page's own country code control, or a box
    // the page marks invalid (Workday's "Enter a valid format": then plain digits, which every ATS
    // takes). A box holding only a country code ("+31", put there by the site) is never touched.
    const raw = String(f.phone || "").trim();
    const digits = raw.replace(/\D/g, "");
    if (digits.length >= 7) {
      const coded = phoneCodeOnPage();
      for (const el of boxes) {
        const have = String(el.value || "").trim();
        if (!have || have === raw) continue;
        const sig = signature(el);
        if (categorize(el, sig) !== "phone" || !labelFits(el, "phone")) continue;
        const hd = have.replace(/\D/g, "");
        if (hd.length < 7) continue;                                    // a country code alone: the site's
        const invalid = String(el.getAttribute("aria-invalid") || "") === "true";
        const same = hd === digits || hd.endsWith(digits);
        if (same && !invalid && !(coded && /^\s*\+/.test(have))) continue;   // the same number, as it stands
        const want = same || coded ? digits : raw;
        if (have === want) continue;
        setBox(el, want);
        if (String(el.value || "").replace(/\D/g, "") === want.replace(/\D/g, "")) { out.phone++; markFilled(el, "profile"); out.labels.push(label(el) || "Phone"); }
      }
    }
    const nv = (v) => norm(String(v || "")).replace(/[^\p{L}\p{N} ]+/gu, "");
    for (const el of boxes) {
      const have = nv(el.value);
      if (!have) continue;
      const sig = boxSig(el);
      if (STREET_EXTRA_RE.test(sig) && !/address.?line.?1|addressline1/.test(sig)) continue;   // line 2 is theirs
      const lab = norm(cleanLabel(rawLabel(el) || el.getAttribute("aria-label") || ""));
      const own = (lab && ADDR_PARTS.find((p) => p.re.test(lab))) || ADDR_PARTS.find((p) => p.re.test(sig));
      if (own && own.key === "street" && /email|e-mail/.test(sig)) continue;
      if (!own) continue;
      const mine = nv(f[own.key]);
      if (mine && have === mine) continue;
      if (fullAddress(el, sig)) continue;                       // one box for the whole address
      // what it holds is another part of the person's address, or (in County) a street address
      const other = ADDR_PARTS.some((p) => p.key !== own.key && nv(f[p.key]) && nv(f[p.key]) === have);
      const streetInCounty = own.key === "county" && (STREETISH_RE.test(String(el.value || "")) || (nv(f.street) && have === nv(f.street)));
      // (2026-12-24, AutoZone: the site's own lookup left County "DuPage" for Chicago 60615) a
      // county other than the one the person's ZIP code lies in ("Cook County" says the same as "Cook")
      const wrongCounty = own.key === "county" && !!mine && have.replace(/\b(county|parish|borough)\b/g, "").trim() !== mine;
      if (!other && !streetInCounty && !wrongCounty) continue;
      setBox(el, String(f[own.key] || ""));
      out.address++; out.labels.push(label(el) || own.key);
    }
    return out;
  }

  // (2026-11-26) The page still says the phone's format is wrong after a fill (Workday kept
  // "Enter a valid format for Phone Number" while the box showed the digits): the box is emptied
  // and handed to the shell to type with real keys, once per box. [{ref, text}] (the digits).
  const _phoneRetyped = new WeakSet();
  function phoneRetype(fields) {
    const digits = String((fields && fields.phone) || "").replace(/\D/g, "");
    if (digits.length < 7) return [];
    const out = [];
    for (const el of textBoxes()) {
      if (_phoneRetyped.has(el)) continue;
      if (categorize(el, signature(el)) !== "phone" || !labelFits(el, "phone")) continue;
      _phoneRetyped.add(el);
      setNativeValue(el, "");
      out.push({ ref: fieldRef(el), text: digits });
    }
    return out.slice(0, 2);
  }

  // A site that parses the resume AFTER it is attached (Ashby, Lam's portal) fills the contact
  // boxes a few seconds later, over ours. For ``ms`` after an upload the boxes are checked twice a
  // second and put right again; the fill does not wait for it. Returns how many were put right
  // so far ({ fixed }, read with guardContact.count()).
  let _guard = null;
  function guardContact(fields, ms) {
    if (_guard) clearInterval(_guard.timer);
    const g = _guard = { fixed: 0, until: Date.now() + Math.max(1000, Math.min(30000, Number(ms) || 12000)), timer: null };
    g.timer = setInterval(() => {
      if (Date.now() > g.until) { clearInterval(g.timer); if (_guard === g) _guard = null; return; }
      try { const c = enforceContact(fields); g.fixed += c.email + c.phone + c.address; } catch (e) { /* next tick */ }
    }, 500);
    return { armed: true };
  }
  guardContact.count = () => (_guard ? _guard.fixed : 0);

  // ---- (2026-11-26) Work history and schools the SITE filled (Workday's "Autofill with Resume"
  // or a saved draft): each section is checked against the profile's own jobs and schools.
  //   * a job section whose company is none of the profile's employers (a project the parser read
  //     as a job) is removed with its own Delete;
  //   * a job the profile has, with the wrong title or From / To month, gets the profile's;
  //   * a school none of the profile's is removed.
  // Never with an empty profile (nothing to check against). ``fix`` false: only the list of what
  // is wrong, for the final check before Ready to send. Returns { fixed, issues: [plain words] }.
  const DEL_RE = /^(?:delete|remove)\b/i;
  const orgWords = (s) => canon(s).split(" ").filter((w) => w.length > 1 && !/^(inc|llc|ltd|co|corp|corporation|company|the|group|plc|gmbh|of|and|university|college|school)$/.test(w));
  function sameOrg(a, b) {
    const x = canon(a), y = canon(b);
    if (!x || !y) return false;
    if (x === y || x.includes(y) || y.includes(x)) return true;
    const wa = orgWords(a), wb = new Set(orgWords(b));
    return wa.length > 0 && wa.filter((w) => wb.has(w)).length >= Math.max(1, Math.ceil(Math.min(wa.length, wb.size) / 2));
  }
  function sectionBoxes(sec, re) {
    return qsaSafe("input, textarea", sec.box).filter((el) => !/^(hidden|file|radio|checkbox|submit|button)$/i.test(el.type || "")
      && el.getAttribute("role") !== "spinbutton" && re.test(boxLabel(el)));
  }
  function sectionValue(sec, re) {
    const el = sectionBoxes(sec, re)[0];
    if (!el) return { el: null, value: "" };
    const pills = isWidgetInput(el) || isPromptInput(el) ? chosenPills(el) : [];
    return { el, value: pills.length ? pills.join(" ") : String(el.value || "").trim() };
  }
  function dateRead(group) {
    if (!group) return null;
    const spins = qsaSafe(SPIN_SEL, group);
    if (!spins.length) return null;
    const out = {};
    for (const sp of spins) { const p = spinPart(sp); if (p) out[p] = Number(spinDigits(sp)) || 0; }
    return out;
  }
  function deleteButton(sec) {
    return qsaSafe("button, [role='button']", sec.box).find((b) => DEL_RE.test(cleanText(b.textContent || b.getAttribute("aria-label") || ""))
      && boxShown(b) && !b.disabled) || null;
  }
  async function checkHistory(payload, fix) {
    const out = { fixed: 0, issues: [] };
    const jobs = (payload && payload.history) || [], schools = (payload && payload.education) || [];
    for (const kind of ["work", "edu"]) {
      const list = kind === "work" ? jobs : schools;
      if (!list.length) continue;
      for (let round = 0; round < 8; round++) {
        let removed = false;
        const secs = sectionsOf(kind);
        for (const sec of secs) {
          if (sec.card) continue;                                          // the card walk's
          const head = cleanText(sec.heading.textContent);
          if (kind === "edu") {
            const school = sectionValue(sec, HIST_LABELS.school).value;
            if (!school) {
              const del = fix && secs.length > Math.min(list.length, 3) && sec === secs[secs.length - 1] ? deleteButton(sec) : null;
              if (del) { press(del); out.fixed++; trace(null, "history-removed-empty-" + kind); await sleep(STEP_MS * 6); removed = true; break; }
              continue;
            }
            if (list.some((s) => sameOrg(s.school, school))) continue;
            const del = fix ? deleteButton(sec) : null;
            if (del) { press(del); out.fixed++; trace(null, "history-removed-" + kind); await sleep(STEP_MS * 6); removed = true; break; }
            out.issues.push(head + " is a school that is not in your profile");
            continue;
          }
          const company = sectionValue(sec, HIST_LABELS.company);
          const title = sectionValue(sec, HIST_LABELS.title);
          if (!company.value && !title.value) {
            // an empty section past the profile's jobs (left by an earlier fill or a draft): its
            // required boxes would hold Save and Continue, so it goes with its own Delete
            const del = fix && secs.length > Math.min(list.length, 5) && sec === secs[secs.length - 1] ? deleteButton(sec) : null;
            if (del) { press(del); out.fixed++; trace(null, "history-removed-empty-" + kind); await sleep(STEP_MS * 6); removed = true; break; }
            continue;                                                     // an empty section: fillHistory's
          }
          const item = list.find((j) => company.value && sameOrg(j.company, company.value))
            || (!company.value && list.find((j) => canon(j.title) === canon(title.value)));
          if (!item) {
            const del = fix ? deleteButton(sec) : null;
            if (del) { press(del); out.fixed++; trace(null, "history-removed-" + kind); await sleep(STEP_MS * 6); removed = true; break; }
            out.issues.push(head + " is not a job in your profile");
            continue;
          }
          if (item.title && title.el && canon(title.value) !== canon(item.title) && !isWidgetInput(title.el)) {
            if (fix) { setBox(title.el, item.title); markFilled(title.el, "history"); out.fixed++; }
            else out.issues.push(head + " has a job title that is not your profile's");
          }
          for (const [re, when] of [[HIST_LABELS.from, item.start], [HIST_LABELS.to, item.current ? null : item.end]]) {
            if (!when || !when.y) continue;
            const g = dateGroup(sec.box, re);
            const got = dateRead(g);
            if (!got || (!got.y && !got.m)) continue;                         // empty: fillHistory's
            if (got.y === Number(when.y) && (!when.m || !("m" in got) || got.m === Number(when.m))) continue;
            if (!fix) { out.issues.push(head + " has dates that are not your profile's"); continue; }
            const parts = qsaSafe(SPIN_SEL, g).map((sp) => ({ el: sp, text: spinPart(sp) === "m" ? String(when.m || "") : spinPart(sp) === "y" ? String(when.y) : "" }))
              .filter((p) => p.text);
            await commitSpins(parts);
            out.fixed++;
          }
        }
        if (!removed) break;
      }
    }
    return out;
  }
  // The final check before Ready to send (the shell's ready gate): what the page still shows wrong
  // against the profile, in plain words (labels only, never a value). Works on a form page (its
  // boxes) and on a review page (its text: an email that is not the application's).
  async function prefillIssues(payload) {
    const f = (payload && payload.fields) || {};
    const issues = [];
    const want = String(f.email || "").trim().toLowerCase();
    if (want) {
      for (const el of textBoxes()) {
        const have = String(el.value || "").trim().toLowerCase();
        if (have && have !== want && emailBox(el)) { issues.push((cleanLabel(rawLabel(el) || "") || "Email") + " is not your application email"); break; }
      }
      if (!issues.length) {
        // a review page: the person's OTHER addresses (the profile's own one when the app applies
        // with its alias, the one printed on the resume) shown where the application email belongs
        const text = String((document.body && document.body.innerText) || "").toLowerCase();
        const others = (Array.isArray(payload && payload.other_emails) ? payload.other_emails : []).map((x) => String(x || "").trim().toLowerCase())
          .filter((x) => x && x !== want && x.includes("@"));
        if (others.some((x) => text.includes(x))) issues.push("The page shows an email that is not your application email");
      }
    }
    try {
      const nv = (v) => norm(String(v || "")).replace(/[^\p{L}\p{N} ]+/gu, "");
      for (const el of textBoxes()) {
        const have = nv(el.value);
        if (!have) continue;
        const lab = norm(cleanLabel(rawLabel(el) || el.getAttribute("aria-label") || ""));
        const own = (lab && ADDR_PARTS.find((p) => p.re.test(lab))) || null;
        if (!own || (nv(f[own.key]) && have === nv(f[own.key]))) continue;
        const other = ADDR_PARTS.find((p) => p.key !== own.key && nv(f[p.key]) && nv(f[p.key]) === have);
        if (other || (own.key === "county" && STREETISH_RE.test(String(el.value || "")))) {
          issues.push((cleanLabel(rawLabel(el) || "") || own.key) + " holds another part of your address");
        }
      }
    } catch (e) { /* the rest stands */ }
    try { issues.push(...(await checkHistory(payload, false)).issues); } catch (e) { /* the rest stands */ }
    return issues.slice(0, 6);
  }

  function applyFill(plan) {
    let filled = 0;
    for (const { el, key, value } of plan) {
      if (String(el.value || "").trim()) continue;      // never overwrite what you typed
      const ok = el.tagName === "SELECT" ? fillSelect(el, value)
                                         : (setNativeValue(el, value), true);
      if (ok) { markFilled(el, ANSWER_KEYS.has(key) ? "library" : "profile"); noteFilled(el, key, value); filled++; }
    }
    return filled;
  }

  // Which saved text answer (if any) a field's question label asks for. Pure + exported so
  // the matching is unit-testable without a DOM.
  function answerKeyForLabel(label) {
    const q = norm(label || "");
    if (!q) return null;
    for (const a of TEXT_ANSWERS) if (a.re.test(q)) return a.key;
    return null;
  }

  // Fill saved short text answers (years of experience, desired salary, earliest start)
  // into a matching EMPTY text/number field. Never a radio/select/textarea, never a value
  // you already typed, never a free-text essay we don't have an exact answer for.
  function fillTextAnswers(answers) {
    if (!answers) return 0;
    let filled = 0;
    for (const el of candidates()) {
      const tag = el.tagName.toLowerCase();
      if (tag !== "input") continue;
      const t = (el.type || "text").toLowerCase();
      if (!["text", "number", "tel"].includes(t)) continue;
      if (String(el.value || "").trim()) continue;          // never overwrite what you typed
      const key = answerKeyForLabel(rawLabel(el) || groupQuestion(el));
      if (!key) continue;
      const value = answers[key];
      if (!value) continue;
      setNativeValue(el, value);
      markFilled(el);
      filled++;
    }
    return filled;
  }

  // ---------------------------------------------------------- screening & EEO
  // Radio-group / dropdown questions with KNOWN answers you saved once (work
  // authorization, sponsorship need) or a neutral EEO "decline" choice. We only ever
  // pick Yes/No or a decline option, never a free-text guess, never a demographic value
  // you didn't choose.
  const SCREEN = [
    { key: "needs_sponsorship", re: /sponsor|require.*visa|visa.*(status|sponsor|support)|employment visa|immigration (support|sponsor)/ },
    { key: "work_authorized",   re: /authoriz(ed|ation) to work|legally.*(authoriz|work)|eligible to work|right to work|work authoriz|lawfully (able|authorized)/ },
    { key: "willing_to_relocate", re: /relocat|willing to move|open to relocat/ },
    { key: "over_18", re: /\b18\s*(years)?\s*(or older|and over|of age|\+)|at least 18|are you 18|18 years of age|over 18/ },
  ];
  // "Will you NOW OR IN THE FUTURE require sponsorship?" vs "Do you require sponsorship?"
  const FUTURE_RE = /now or in the future|in the future|will you (ever|at any time)|future/;

  // The question patterns are DATA too (recipes.json "question_patterns": work_auth_us,
  // needs_sponsorship, eeo_decline). When the table carries them they drive the routing below;
  // the built-ins above and EEO_TOPICS/DECLINE_RE are the fallback for an older table.
  const QP_KEY = { work_authorized: "work_auth_us", needs_sponsorship: "needs_sponsorship" };
  function dataRe(src, field, fallback) {
    if (!src || !src[field]) return fallback;
    try { return new RegExp(src[field], "i"); } catch (e) { return fallback; }
  }
  function screenRules() {
    const qp = RECIPES && RECIPES.question_patterns;
    if (!qp) return SCREEN;
    return SCREEN.map((s) => (QP_KEY[s.key] ? { key: s.key, re: dataRe(qp[QP_KEY[s.key]], "label_re", s.re) } : s));
  }
  function futureRe() {
    const qp = RECIPES && RECIPES.question_patterns;
    return dataRe(qp && qp.needs_sponsorship, "future_re", FUTURE_RE);
  }
  function eeoRes() {
    const qp = RECIPES && RECIPES.question_patterns;
    return { topics: dataRe(qp && qp.eeo_decline, "label_re", EEO_TOPICS),
             decline: dataRe(qp && qp.eeo_decline, "option_re", DECLINE_RE) };
  }

  // The saved answer for a screening question, as Yes/No, or null to leave it to the person.
  // work_auth_us is the profile's name for work_authorized (both are honoured). Sponsorship has
  // three honest answers: Yes (now), No, Future (not now, e.g. on OPT, but later). "Future"
  // answers YES to a now-or-future question and is left blank on a present-tense one, since
  // either Yes or No would be wrong.
  function screeningAnswer(screening, key, question) {
    if (!screening) return null;
    let v = screening[key];
    if (key === "work_authorized" && !v) v = screening.work_auth_us;
    v = String(v || "");
    if (v === "Yes" || v === "No") return v;
    if (key === "needs_sponsorship" && v === "Future") return futureRe().test(question) ? "Yes" : null;
    return null;
  }

  // Short free-text answers saved once (years of experience, desired salary, earliest
  // start) matched to a text/number field by its question text. Same conservative rule as
  // everything else: only ever fill an EMPTY field, never overwrite what the person typed.
  const TEXT_ANSWERS = [
    { key: "years_experience", re: /years?\s*(of)?\s*(work|professional|relevant)?\s*experience|experience.*years|how many years/ },
    { key: "desired_salary",   re: /salary|compensation|desired pay|expected pay|pay expectation/ },
    { key: "earliest_start",   re: /start date|available to start|when can you (start|begin)|earliest start|notice period|availability/ },
    { key: "hear_about_us",    re: /how did you hear|where did you hear|hear about (us|this|the (job|role|position|opening))|referral source|how.*find (us|this|out about)/ },
  ];
  const ANSWER_KEYS = new Set(TEXT_ANSWERS.map((a) => a.key));
  const EEO_TOPICS = /gender|\brace\b|ethnic|veteran|disab/;
  const DECLINE_RE = /decline|prefer not|not to (answer|identify|disclose)|don'?t (wish|want)|do not (wish|want)|not declared/;
  const YES_RE = /^\W*(yes|y|i am\b|i do\b|true)/;
  const NO_RE  = /^\W*(no|n|i am not|i do not|i'?m not|false)/;

  function radioOptionText(r) {
    if (r.id) { const l = labelFor(r); if (l) return norm(l.textContent); }
    const p = r.closest("label"); if (p) return norm(p.textContent);
    if (r.nextElementSibling) return norm(r.nextElementSibling.textContent);
    return norm(r.value);
  }

  // The QUESTION text for a control (legend / group label), distinct from an option's
  // own label. Used to route a group to a screening/EEO category. Walks up from the control
  // to the question's own box: the smallest ancestor that holds a label-ish element which is
  // not the option's own wrapping label, and no OTHER question's controls (so a radio in
  // Lever's div.application-question > ul > li > label markup still finds its question, and
  // the walk never reaches up to another question's text).
  const QUESTION_LABEL = "legend, label:not([for]), .label, [class*='question'], [class*='label'], [class*='title'], [class*='prompt']";
  // A <label for=...> that names a radio or checkbox OPTION (Ashby: "I currently reside within
  // commuting distance"), never the question above the options.
  function isOptionLabel(lab) {
    if (tagOf(lab) !== "LABEL" || !lab.htmlFor) return false;
    const t = byId(lab, lab.htmlFor);
    return !!(t && /^(radio|checkbox)$/i.test(String(t.type || "")));
  }
  function groupQuestion(control) { return norm(groupQuestionText(control)); }
  // The question in its own case (what the plan and the "left for you" list show).
  // The legend of the nearest fieldset that has one: Workday's CC-305 wraps its three boxes in an
  // inner fieldset with no legend, inside the one whose legend is the question ("Please check one
  // of the boxes below:"); reading only the inner one named each box its own question and the
  // agent asked about "I do not want to answer" (Uline, 2026-11-16).
  function legendOf(control) {
    const inner = control.closest("fieldset");
    for (let fs = inner, i = 0; fs && i < 4; fs = fs.parentElement && fs.parentElement.closest("fieldset"), i++) {
      // an outer fieldset's legend asks THIS question only when the outer one holds nothing else
      if (fs !== inner && qsaSafe("input:not([type=hidden]), select, textarea", fs).some((c) => !inner.contains(c))) break;
      const lg = [...fs.children].find((c) => c.tagName === "LEGEND") || (fs === inner ? fs.querySelector("legend") : null);
      if (lg && cleanText(lg.textContent) && !lg.contains(control)) return cleanText(brText(lg));
    }
    return "";
  }
  // The other boxes of this control's own option set: a radio's or checkbox's by its name, and for
  // boxes with no name (Thermo Fisher's questionnaire on Phenom) the nearest wrapper that holds only
  // boxes of its type.
  function optionSetOf(control) {
    const ctype = String(control.type || "").toLowerCase();
    if (ctype !== "radio" && ctype !== "checkbox") return null;
    if (control.name) return (o) => String(o.type || "").toLowerCase() === ctype && o.name === control.name;
    for (let n = control.parentElement, i = 0; n && i < 4; n = n.parentElement, i++) {
      const ctl = qsaSafe("input:not([type=hidden]), select, textarea", n);
      if (ctl.length < 2) continue;
      if (!ctl.every((o) => String(o.type || "").toLowerCase() === ctype)) return null;
      return (o) => n.contains(o) && String(o.type || "").toLowerCase() === ctype;
    }
    return null;
  }
  // The question's own words, from the control up to (never past) ``stop``.
  function walkQuestion(control, stop) {
    const same = optionSetOf(control);
    let node = control.parentElement;
    for (let depth = 0; node && depth < 6 && node !== stop; depth++, node = node.parentElement) {
      const tag = String(node.tagName || "").toUpperCase();
      if (tag === "FORM" || tag === "BODY" || tag === "HTML") break;
      const others = qsaSafe("input, select, textarea, [role='combobox'], [role='radiogroup'], [role='checkbox']", node).filter((o) =>
        o !== control && !control.contains(o) && !o.contains(control) && String(o.type || "").toLowerCase() !== "hidden" &&
        !(same && same(o)));
      if (others.length) break;                       // past this question's box
      for (const lab of qsaSafe(QUESTION_LABEL, node)) {
        // An option's label wraps its control (this one's or a sibling's), or points at one with
        // for=; the question's does neither.
        if (lab.contains(control) || control.contains(lab) || qsaSafe("input, select, textarea", lab).length) continue;
        if (isOptionLabel(lab)) continue;
        const t = cleanText(lab.textContent);
        if (t) return t;
      }
      const aria = node.getAttribute && node.getAttribute("aria-label"); if (aria) return cleanText(aria);
    }
    return "";
  }
  function groupQuestionText(control) {
    const lg = legendOf(control);
    if (lg) {
      // (2026-12-12, Thermo Fisher) a fieldset around a whole questionnaire ("REC_..._Questionnaire"):
      // its legend names the form, not this group; the group's own row has the question
      const fs = control.closest("fieldset"), same = optionSetOf(control);
      if (fs && same && qsaSafe("input:not([type=hidden]), select, textarea", fs).some((o) => o !== control && !same(o))) {
        // (2026-12-24, PayPal on Eightfold: a race group, a role=group named by its own legend, sits
        // in a fieldset round the whole section, and the walk up found only the first box's own
        // words) the group's own ARIA name first, and never a choice's own words for its question
        const own = ariaGroupName(control) || walkQuestion(control, fs);
        if (own && cleanText(own) !== cleanText(rawLabel(control) || "")) return own;
      }
      return lg;
    }
    return ariaGroupName(control) || walkQuestion(control, null) || cleanText(control.getAttribute("aria-label") || "");
  }
  // (2026-12-13, Walmart) a role="radiogroup" (or role="group") names its question the ARIA way, with
  // aria-labelledby or aria-label. Walmart nests each option seven boxes deep, past walkQuestion's
  // reach, so "Have you ever worked for Walmart?" and the language question had no words and were
  // dropped from the plan. The group's name counts only when the group holds this option set alone.
  function ariaGroupName(control) {
    const g = control.closest && control.closest("[role='radiogroup'], [role='group']");
    if (!g) return "";
    const same = optionSetOf(control);
    if (qsaSafe("input:not([type=hidden]), select, textarea", g).some((o) => o !== control && !(same && same(o)))) return "";
    return cleanText(ariaLabelledText(g) || g.getAttribute("aria-label") || "");
  }
  const cleanText = (t) => String(t || "").replace(/\s+/g, " ").trim();

  // A control inside an open dropdown's option list is a CHOICE of that dropdown, never a
  // question of the form: Workday's Field of Study and Skills lists draw a radio or checkbox in
  // every option row, and a list left open once flooded the plan with about 100 "Accounting not
  // checked" fields, so the model call ran past the fill's time cap (Uline, 2026-11-16).
  const POPUP_LIST_SEL = "[role='option'], [data-automation-id='activeListContainer'], [data-automation-id='promptOption']";
  function inPopupList(el) {
    try { return !!(el && el.closest && el.closest(POPUP_LIST_SEL)); } catch (e) { return false; }
  }

  function radioGroups() {
    const groups = new Map();
    let n = 0;
    qsaDeep('input[type="radio"]').forEach((r) => {
      if (r.disabled || inPopupList(r)) return;
      const key = r.name || ("__anon" + (n++));
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    });
    return [...groups.values()];
  }

  // Set a radio via the native `checked` setter (bypassing React/Vue's value tracker,
  // which ignores a plain `r.checked = true`), then fire the events the framework binds.
  function setChecked(r) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "checked").set;
    setter.call(r, true);
    r.dispatchEvent(new Event("click", { bubbles: true }));
    r.dispatchEvent(new Event("input", { bubbles: true }));
    r.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // "I have a preferred name" (Workday: name--preferredCheck), by its label or its own id.
  function preferredBox(el, label) {
    let lab = String(label || "");
    try { if (!lab) lab = rawLabel(el) || el.getAttribute("aria-label") || ""; } catch (e) { lab = lab || ""; }
    const ids = [el.id, el.name, el.getAttribute && el.getAttribute("data-automation-id")].filter(Boolean).join(" ");
    return PREFERRED_BOX_RE.test(lab) || PREFERRED_BOX_RE.test(ids);
  }

  function pickRadio(radios, matchFn) {
    if (radios.some((r) => r.checked)) return false;      // already answered, leave it
    for (const r of radios) {
      if (matchFn(radioOptionText(r))) {
        setChecked(r);
        markFilled(r.closest("label") || r.parentElement || r);
        return true;
      }
    }
    return false;
  }

  function pickSelectOption(sel, matchFn) {
    const cur = norm(sel.value);
    if (cur && !/^(select|choose|--|please)/.test(cur)) return false;   // already chosen
    for (const opt of sel.options) {
      if (!opt.value && !norm(opt.textContent)) continue;
      if (matchFn(norm(opt.textContent)) || matchFn(norm(opt.value))) {
        setNativeValue(sel, opt.value);
        markFilled(sel);
        return true;
      }
    }
    return false;
  }

  // Fill saved Yes/No screening answers into whichever radio group or select asks them.
  function fillScreening(screening) {
    if (!screening) return 0;
    let count = 0;
    const rules = screenRules();
    const routeAndFill = (control, radiosOrNull) => {
      const q = groupQuestion(control) || signature(control);
      // A combined question ("authorized to work WITHOUT sponsorship?") matches both the
      // work-authorization AND sponsorship patterns, with OPPOSITE polarity, we can't
      // answer it safely, so leave it for the person rather than fill an inverted answer.
      if (rules.filter((s) => s.re.test(q)).length > 1) return;
      for (const s of rules) {
        if (!s.re.test(q)) continue;
        const answer = screeningAnswer(screening, s.key, q);
        if (!answer) return;
        const want = answer === "Yes" ? YES_RE : NO_RE;
        const ok = radiosOrNull ? pickRadio(radiosOrNull, (t) => want.test(t))
                                : pickSelectOption(control, (t) => want.test(t));
        if (ok) count++;
        return;
      }
    };
    for (const radios of radioGroups()) routeAndFill(radios[0], radios);
    qsaDeep("select").forEach((sel) => routeAndFill(sel, null));
    return count;
  }

  // Set EEO / demographic self-ID questions to the neutral "decline" option. Never
  // fills a gender/race/veteran/disability VALUE, only the decline choice you opted into.
  function fillEeo() {
    let count = 0;
    const { topics, decline } = eeoRes();
    for (const radios of radioGroups()) {
      if (topics.test(groupQuestion(radios[0])) && pickRadio(radios, (t) => decline.test(t))) count++;
    }
    qsaDeep("select").forEach((sel) => {
      const q = groupQuestion(sel) || signature(sel);
      if (topics.test(q) && pickSelectOption(sel, (t) => decline.test(t))) count++;
    });
    return count;
  }

  // A résumé/CV file input we can SEE but cannot fill (browsers block setting file inputs
  // from script). Surface it so the person attaches their tailored PDF themselves.
  // The resume's own file box, still empty: one whose label says resume or CV, else the only empty
  // box that is not a cover letter's. Never a cover letter box: on Greenhouse the filled resume
  // box goes away, and "the first file input" was then the Cover Letter's (Gusto, 2026-11-16).
  const LETTER_BOX_RE = /cover.?letter|letter of (interest|motivation)|motivation(al)? letter/i;
  const RESUME_BOX_RE = /r[eé]sum[eé]|\bcv\b|curriculum/i;
  function fileBoxWords(f) {
    let own = "";
    try { own = rawLabel(f) || ""; } catch (e) { own = ""; }
    return own + " " + (f.name || "") + " " + (f.id || "") + " " + (f.getAttribute("aria-label") || "");
  }
  function isLetterBox(f) { return !!f && LETTER_BOX_RE.test(fileBoxWords(f)); }
  // (2026-11-26, the owner) The site's own "Autofill from resume" box (Ashby's, at the top of its
  // form): a file there makes the SITE fill the form out of sight from its parse. The resume goes
  // into the form's plain Resume / CV field, at its own place in the walk, never into this box.
  const PARSE_BOX_RE = /\bauto-?fill\b|\bauto-?populate|\bpre-?fill (?:the |your )?(?:form|application)|\bparse (?:your )?r[eé]sum/i;
  function siteParseBox(f) {
    try {
      if (PARSE_BOX_RE.test(fileBoxWords(f))) return true;
      let n = f.parentElement;
      for (let i = 0; n && i < 6; i++, n = n.parentElement) {
        if (qsaSafe("input, textarea, select", n).some((x) => x !== f && x.type !== "hidden")) return false;   // the form's own area
        if (PARSE_BOX_RE.test(String(n.textContent || "").slice(0, 400))) return true;
      }
    } catch (e) { /* plain box */ }
    return false;
  }
  function resumeInput() {
    const boxes = qsaDeep('input[type="file"]').filter((f) => !f.disabled && !(f.files && f.files.length) && !siteParseBox(f) && !resumeBoxNo(f));
    const named = boxes.find((f) => !isLetterBox(f) && RESUME_BOX_RE.test(fileBoxWords(f)));
    if (named) return named;
    const rest = boxes.filter((f) => !isLetterBox(f));
    return rest.length === 1 ? rest[0] : null;
  }
  function resumeInputOpen() { return !!resumeInput(); }
  // (2026-11-19, iCIMS) The upload control of a box that has no file input of its own until it is
  // pressed: a button or link worded as an upload, in the area of the question's words (or of the
  // resume's). Its centre in viewport pixels, for the shell's upload through the page's own file
  // chooser (shell-electron/chooser.js); null when there is none. Never a cover letter's.
  const UPLOAD_BTN_RE = /^my computer\b.{0,30}$|^(?:upload|browse|attach)\b.{0,30}$|^(?:choose|select|add) (?:a |your )?(?:file|files|r[eé]sum[eé]|cv|document)\b|\b(?:upload|attach) (?:a |your |new )?(?:file|r[eé]sum[eé]|cv|document)\b/i;
  // (2026-12-03, Intuit on Avature: "SELECT YOUR RESUME": "Already registered? Login" beside "First
  // time here? Without Resume / Copy & Paste / My Computer") a page that offers a way in WITHOUT an
  // account beside its sign-in. -> {upload: a resume can go in (a file box, or a button like "My
  // Computer" / "Upload CV file" outside the sign-in form), button: its words} or null
  // (2026-12-12, Chewy on Phenom: "press Browse Categories") an upload control is part of the form: never
  // the page's own chrome (footer, menu, banner). (A link may be one: Avature's "My Computer" is.)
  function pageChrome(el) {
    try { return !!(el.closest && el.closest("footer, nav, header, [role='navigation'], [role='contentinfo'], [role='banner']")); } catch (e) { return false; }
  }
  function formUploadControl(el) { return !pageChrome(el); }
  const GUEST_WORDS = /\b(first time here|new (user|candidate|applicant)s?|apply without (an )?(account|registering|logging in)|continue (as|without) (a )?(guest|account)|without (an )?account|don'?t have an account|not registered)\b/i;
  function guestPath() {
    const words = (el) => cleanText(String(el.innerText || el.textContent || el.value || el.getAttribute("aria-label") || ""));
    const pw = qsaDeep("input[type='password']").filter(boxShown);
    // the sign-in box: the largest box around the password that says nothing of the other way in
    let login = null;
    if (pw.length) {
      for (let n = pw[0].parentElement, i = 0; n && n !== document.body && i < 8; n = n.parentElement, i++) {
        const t = cleanText(String(n.innerText || n.textContent || ""));
        if (GUEST_WORDS.test(t) || qsaSafe("button, a, [role='button'], label", n).some((b) => formUploadControl(b) && UPLOAD_BTN_RE.test(words(b)))) break;
        login = n;
      }
    }
    const outside = (el) => !(login && login.contains(el));
    const btns = qsaDeep("button, a, [role='button'], label, input[type='button']").filter((b) => boxShown(b) && outside(b));
    // the way that takes a file now (never "Without Resume / Upload CV later" or "Copy & Paste")
    const up = btns.find((b) => { const w = words(b); return w.length <= 60 && formUploadControl(b) && UPLOAD_BTN_RE.test(w) && !LETTER_BOX_RE.test(w) && !/\bwithout\b|\blater\b|\bpaste\b/i.test(w); });
    const files = qsaDeep("input[type='file']").filter((f) => !f.disabled && outside(f) && !isLetterBox(f));
    const said = GUEST_WORDS.test(cleanText(document.body ? (document.body.innerText || document.body.textContent || "") : "").slice(0, 8000));
    if (!said && !up) return null;
    // the application's own questions on the page (outside the sign-in box): a chooser page has none
    const fields = qsaDeep("input, select, textarea").filter((el) => {
      const t = String(el.type || "").toLowerCase();
      return boxShown(el) && outside(el) && !/^(hidden|submit|button|reset|image|search|password|file|checkbox|radio)$/.test(t)
        && !(el.closest && el.closest("header, nav, [role='search']"));
    }).length;
    // a file box that already holds a file (the chooser gave it one)
    const held = qsaDeep("input[type='file']").some((f) => f.files && f.files.length > 0);
    // (2026-12-14, Turo's Workday "My Experience": "First time here: press Upload a file (5MB max)*" on
    // an application step) a page with no sign-in and no first-time words is a way-in chooser only
    // when it also offers a way that takes no file now (Avature's "Without Resume", "Copy & Paste"):
    // an application's own file box (its label, its "Select files") never is
    const other = btns.some((b) => { const w = words(b); return w.length <= 60 && /\bwithout\b|\bpaste\b|\blater\b/i.test(w); });
    return { upload: !!(up || files.length), button: up ? words(up).slice(0, 60) : "", files: files.length, offers: said,
             login: !!login, fields, held, choice: !!up && (!!login || (fields < 2 && (said || other))) };
  }
  function uploadButtonPoint(label) {
    const want = canon(label || "").slice(0, 40);
    const words = (b) => cleanText(b.getAttribute("aria-label") || b.textContent || b.value || "");
    const scored = [];
    for (const b of qsaSafe("button, [role='button'], a, label, input[type='button']", document)) {
      if (!boxShown(b) || b.disabled || !formUploadControl(b)) continue;
      const w = words(b);
      if (!w || w.length > 60 || !UPLOAD_BTN_RE.test(w) || LETTER_BOX_RE.test(w)) continue;
      // (2026-12-03, Avature) never the way that takes no file now ("Without Resume / Upload CV later")
      if (/\bwithout\b|\blater\b|\bpaste\b/i.test(w)) continue;
      let box = b.parentElement, near = "";
      for (let i = 0; box && i < 4; i++, box = box.parentElement) {
        near = cleanText(box.textContent || "").slice(0, 400);
        if (near.length > w.length + 10) break;
      }
      if (LETTER_BOX_RE.test(near) && !RESUME_BOX_RE.test(near)) continue;
      // (2026-12-24, Mirantis on SmartRecruiters: "Upload profile image" got the resume through its
      // file chooser) never a photo's button, nor one whose own file box is not the document's
      if (/\b(photo|image|picture|avatar|headshot|selfie|logo)\b/i.test(w) && !RESUME_BOX_RE.test(w)) continue;
      const fbox = (b.control && String(b.control.type || "").toLowerCase() === "file") ? b.control
        : (box && box.querySelector ? box.querySelector("input[type='file']") : null);
      if (fbox && resumeBoxNo(fbox)) continue;
      let sc = 1;
      if (want && canon(near).includes(want)) sc += 5;
      if (want && canon(w).includes(want)) sc += 6;           // the button named by its own words
      if (RESUME_BOX_RE.test(near) || RESUME_BOX_RE.test(w)) sc += 3;
      scored.push({ b, sc });
    }
    if (!scored.length) return null;
    scored.sort((a, b) => b.sc - a.sc);
    const el = scored[0].b;
    try { el.scrollIntoView({ block: "center" }); } catch (e) { /* fine */ }
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), text: words(el).slice(0, 40) };
  }

  // ---- a file the box already holds: never upload it twice, never skip the right one
  // Workday keeps a draft application across visits and clears its file input after each upload,
  // so every visit to My Experience attached the resume again (three copies, Uline 2026-11-16).
  // But every tailored resume has the same employer-facing name ("<Name> Resume.pdf",
  // tests/test_outgoing_filenames.py), so a draft that kept an EARLIER application's resume lists
  // a file of the same name too. A listed file is "already this one" only when its row shows a
  // size and that size matches ours within the rounding the page shows ("106.26 KB" is within
  // 5 bytes, in 1000 or 1024 units). A row with no size is NOT verified: the shell decides
  // (shell-electron/uploads.js).
  function uploadArea(f) {
    let box = f.parentElement, best = null;
    for (let i = 0; box && i < 7; box = box.parentElement, i++) {
      if (qsaSafe('input[type="file"]', box).some((x) => x !== f)) break;      // another box's area
      best = box;
      if (qsaSafe("h1, h2, h3, h4, h5, h6, [role='heading'], legend", box).length) break;
    }
    return best;
  }
  // The sizes a text shows, each as the byte ranges it can stand for: half the last digit shown,
  // in 1000 and 1024 units. A limit ("5MB max", "up to 5 MB") is not a file's size.
  function sizeReadings(text) {
    const out = [];
    const t = String(text || "");
    const re = /(\d+(?:[.,]\d+)?)\s*(bytes|b|kb|mb)\b/gi;
    let m;
    while ((m = re.exec(t))) {
      const before = t.slice(Math.max(0, m.index - 16), m.index).toLowerCase();
      const after = t.slice(m.index + m[0].length, m.index + m[0].length + 8).toLowerCase();
      if (/(max(imum)?|up to|limit|less than|under|no more than)\W*$/.test(before) || /^\W*(max|limit)/.test(after)) continue;
      const num = m[1].replace(",", "."), n = parseFloat(num), u = m[2].toLowerCase();
      const dec = num.includes(".") ? num.split(".")[1].length : 0;
      const half = 0.5 * Math.pow(10, -dec);
      const bases = u === "mb" ? [1048576, 1000000] : u === "kb" ? [1024, 1000] : [1];
      out.push(bases.map((b) => [(n - half) * b - 1, (n + half) * b + 1]));
    }
    return out;
  }
  function sizeMatches(readings, size) {
    if (!size) return false;
    return (readings || []).some((r) => r.some(([lo, hi]) => size >= lo && size <= hi));
  }
  const DELETE_RE = /^(delete|remove)\b/;
  function deleteButtons(area) {
    return qsaSafe("button, [role='button']", area).filter((b) => {
      const t = cleanText(b.getAttribute("aria-label") || b.textContent || "").toLowerCase();
      return DELETE_RE.test(t);
    });
  }
  // Each file of this name the box's area lists: { kind: "same" | "unsized" | "other", del }.
  // Rows come from the area's own Delete / Remove buttons (one per file); without any, from the
  // name's mentions with the area's sizes.
  function fileEntries(f, name, size) {
    const area = f && uploadArea(f);
    if (!area || !name) return [];
    const want = cleanText(name).toLowerCase();
    const text = (el) => cleanText(el.innerText || el.textContent || "");
    const kindOf = (readings) => (!readings.length ? "unsized" : sizeMatches(readings, size) ? "same" : "other");
    const dels = deleteButtons(area);
    if (dels.length) {
      const out = [];
      for (const b of dels) {
        // the row: the highest box under the area that holds this one Delete button only
        let row = b;
        while (row.parentElement && row.parentElement !== area && area.contains(row.parentElement)
               && dels.filter((x) => row.parentElement.contains(x)).length === 1) row = row.parentElement;
        const words = (text(row) + " " + cleanText(b.getAttribute("aria-label") || "")).toLowerCase();
        if (!words.includes(want)) continue;
        out.push({ kind: kindOf(sizeReadings(text(row))), del: b });
      }
      return out;
    }
    const all = text(area).toLowerCase();
    let n = all.split(want).length - 1;
    if (n > 1 && /successfully uploaded|uploaded/i.test(all)) n = Math.ceil(n / 2);
    const readings = sizeReadings(text(area));
    const out = [];
    for (let i = 0; i < n; i++) {
      const own = readings.length === n ? [readings[i]] : readings;           // one size per file, in order
      out.push({ kind: kindOf(own), del: null });
    }
    return out;
  }
  // (2026-12-03, Kofi: "if the resume uploaded was already there when we logged in and it is not the
  // tailored resume then you can replace it with what we created") the files the area lists under
  // ANOTHER name (the site's profile kept "Resume_2024.pdf"): rows with their own Delete / Remove
  const FILE_WORD = /[A-Za-z0-9_()-][A-Za-z0-9_ ().-]*\.(pdf|docx?|rtf|txt|odt|pages)\b/i;
  function foreignFiles(f, name) {
    const area = f && uploadArea(f);
    if (!area) return [];
    const want = cleanText(name || "").toLowerCase();
    const dels = deleteButtons(area);
    const out = [];
    for (const b of dels) {
      let row = b;
      while (row.parentElement && row.parentElement !== area && area.contains(row.parentElement)
             && dels.filter((x) => row.parentElement.contains(x)).length === 1) row = row.parentElement;
      const words = cleanText((row.innerText || row.textContent || "") + " " + (b.getAttribute("aria-label") || ""));
      if (want && words.toLowerCase().includes(want)) continue;
      if (!FILE_WORD.test(words)) continue;
      out.push({ del: b, name: (words.match(FILE_WORD) || [""])[0] });
    }
    return out;
  }
  // What the area lists under this name: { copies, same, unsized, other, foreign }.
  function fileListing(f, name, size) {
    const e = fileEntries(f, name, size);
    const c = (k) => e.filter((x) => x.kind === k).length;
    return { copies: e.length, same: c("same"), unsized: c("unsized"), other: c("other"), foreign: foreignFiles(f, name).length };
  }
  // Remove what the site kept from before so this application's file replaces it: every file listed
  // under another name, and under this name the copies that are not verified to be ours (another
  // size, or none shown). Through the area's own Delete buttons only. Returns how many it removed.
  function dropEarlierFiles(ref, name, size) {
    const f = boxOf(ref);
    const olds = foreignFiles(f, name).map((x) => x.del)
      .concat(fileEntries(f, name, size).filter((x) => (x.kind === "other" || x.kind === "unsized") && x.del).map((x) => x.del));
    let n = 0;
    for (const d of olds.reverse()) { press(d); n++; }
    return n;
  }
  // How many listed copies are verified to be this file (the same name AND size).
  function fileCopies(f, name, size) {
    return fileListing(f, name, size).same;
  }
  function boxOf(ref) { return ref ? elByRef(ref) : resumeInputAny(); }
  function fileListed(ref, name, size) {
    return fileCopies(boxOf(ref), name, size) > 0;
  }
  function fileListingAt(ref, name, size) {
    return fileListing(boxOf(ref), name, size);
  }
  // Remove the extra verified copies of one file (the same name and size; the first is kept),
  // through the area's own Delete buttons. Never a copy that is not verified to be ours.
  // Returns how many it removed.
  function dropDuplicateFiles(ref, name, size) {
    const same = fileEntries(boxOf(ref), name, size).filter((x) => x.kind === "same" && x.del);
    let n = 0;
    for (const x of same.slice(1).reverse()) { press(x.del); n++; }
    return n;
  }
  // Remove the last unverified copy (no size shown) of a file of this name: only ever called for
  // a copy this run itself uploaded (shell-electron/uploads.js decides). Returns 1 or 0.
  function dropUnsizedCopy(ref, name, size) {
    const un = fileEntries(boxOf(ref), name, size).filter((x) => x.kind === "unsized" && x.del);
    if (!un.length) return 0;
    press(un[un.length - 1].del);
    return 1;
  }
  // The resume's box even when it already holds a file (for the listing checks above).
  function resumeInputAny() {
    const boxes = qsaDeep('input[type="file"]').filter((f) => !f.disabled && !siteParseBox(f) && !resumeBoxNo(f));
    return boxes.find((f) => !isLetterBox(f) && RESUME_BOX_RE.test(fileBoxWords(f)))
      || (boxes.filter((f) => !isLetterBox(f)).length === 1 ? boxes.find((f) => !isLetterBox(f)) : null);
  }

  function hasResumeUpload() {
    for (const f of qsaDeep('input[type="file"]')) {
      if (f.disabled) continue;
      const sig = signature(f) + " " + norm(f.getAttribute("accept") || "");
      if (/resume|résumé|\bcv\b|cover.?letter|upload|attach|\.pdf|\.docx?/.test(sig)) return true;
      if (f.getBoundingClientRect().width > 0) return true;   // a visible file input on an apply form
    }
    return false;
  }

  // ---------------------------------------------------------- essay questions
  // The QUESTION prompt for a control, in its original case (for sending to the model
  // and displaying), unlike signature()/groupQuestion(), which lowercase for matching.
  //
  // Order: a radio/checkbox takes its group's <legend>; any other control its OWN label first
  // (label[for], aria-labelledby, a wrapping label), and only then the fieldset's legend: on
  // Greenhouse's new boards the phone number's country picker sits in <fieldset><legend>Phone
  // but is labelled "Country" itself.
  function rawLabel(el) {
    const type = String(el.type || "").toLowerCase();
    const legend = () => legendOf(el);
    let out = (type === "radio" || type === "checkbox") ? legend() : "";
    if (!out && el.id) { const l = labelFor(el); if (l) out = labelText(l, el); }
    if (!out) out = cleanText(ariaLabelledText(el));
    if (!out) { const p = el.closest("label"); if (p) out = labelText(p, el); }
    if (!out) out = legend();
    if (!out) {
      const grp = el.closest("div,li,section,fieldset");
      const l = grp && grp.querySelector("label, legend, .label, [class*='question']");
      if (l) out = labelText(l, el);
    }
    if (!out) {
      // The question written ABOVE the control in the box that holds only this control: Lever's
      // custom questions put it in a sibling <div class="application-label"> with no <label>
      // (CrossCountry, 2026-11-16: the location and hybrid dropdowns had no question at all).
      const mine = (c) => c === el || (type === "radio" && c.type === "radio" && c.name && c.name === el.name);
      for (let grp = el.parentElement, i = 0; grp && i < 4 && !out; grp = grp.parentElement, i++) {
        const ctrls = qsaSafe("input:not([type=hidden]), select, textarea", grp);
        if (ctrls.some((c) => !mine(c))) break;                 // the box holds another question
        const cands = qsaSafe("label, legend, [class*='label'], [class*='question'], [class*='prompt']", grp)
          .filter((x) => !x.contains(el) && !qsaSafe("input, select, textarea", x).length
                         && precedes(x, el));
        // (2026-12-25, OpenArt on Ashby) the question's own <label>, never the help line under it
        // ("ashby-application-form-question-description": "If you do not provide the city ...")
        const real = cands.filter((x) => /^(LABEL|LEGEND)$/.test(tagOf(x)) && !HELP_CLASS.test(String(x.className || "")));
        const plain = cands.filter((x) => !HELP_CLASS.test(String(x.className || "")));
        const l = real[real.length - 1] || plain[plain.length - 1] || cands[cands.length - 1];
        if (l) out = labelText(l, el);
      }
    }
    if (!out) out = cleanText(el.getAttribute("aria-label") || el.placeholder || "");
    // A file input's own label is often just its button ("Attach", "Upload"): the question is
    // the group's ("Resume/CV").
    if (type === "file" && (!out || GENERIC_FILE_RE.test(out))) out = fileGroupLabel(el) || out;
    return out;
  }
  const GENERIC_FILE_RE = /^(attach|upload|browse|choose|select|add|drop|drag)\b[\w\s]{0,12}$/i;
  const HELP_CLASS = /description|hint|help|instruction|sub-?text|caption/i;
  // The text a person SEES in a label: its label-ish heading when it wraps the control (Lever:
  // <label><div class="application-label">Full name</div><div><input></div></label>), else its
  // visible text without a wrapped <select>'s options or hidden status messages.
  const LABELISH = "[class*='label'], [class*='question'], [class*='title'], [class*='prompt'], legend";
  function labelText(lab, el) {
    if (el && lab.contains(el)) {
      for (const h of qsaSafe(LABELISH, lab)) {
        if (h.contains(el) || qsaSafe("input, select, textarea", h).length) continue;
        const t = visibleText(h);
        if (t) return t;
      }
    }
    return visibleText(lab);
  }
  function visibleText(node) {
    const out = [];
    const doc = node.ownerDocument || document;
    let w = null;
    try { w = doc.createTreeWalker(node, 4 /* NodeFilter.SHOW_TEXT */); } catch (e) { return cleanText(node.textContent); }
    const okEl = new Map();
    const visible = (p) => {
      if (okEl.has(p)) return okEl.get(p);
      let ok = true;
      for (let e = p; e; e = e.parentElement) {
        if (/^(SELECT|OPTION|TEXTAREA|SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG)$/.test(tagOf(e))) { ok = false; break; }
        if (e !== node && (e.hidden || (e.getAttribute && e.getAttribute("aria-hidden") === "true"))) { ok = false; break; }
        try {
          const cs = viewOf(e).getComputedStyle(e);
          if (cs && (cs.display === "none" || cs.visibility === "hidden")) { ok = false; break; }
        } catch (err) { /* no styles */ }
        if (e === node) break;
      }
      okEl.set(p, ok);
      return ok;
    };
    // (2026-12-24, SmartRecruiters' screening page) a label whose words are SLOTTED in: its own
    // text is only a <slot name="label-content"> and an aria-hidden "*", and the question is a
    // light-DOM <span slot="label-content"> of the component around it, sometimes forwarded through
    // a second slot. The words a person sees are the slot's assigned nodes (flattened), so they are
    // read in place of the slot's fallback. A label with no slot reads exactly as before.
    if (qsaSafe("slot", node).length) {
      const walk = (n, depth) => {
        for (const c of Array.from(n.childNodes || [])) {
          if (c.nodeType === 3) { if (c.parentElement && visible(c.parentElement)) out.push(c.nodeValue); continue; }
          if (c.nodeType !== 1) continue;
          if (tagOf(c) === "SLOT" && depth < 6) {
            let got = [];
            try { got = c.assignedNodes({ flatten: true }) || []; } catch (e) { got = []; }
            if (got.length) {
              if (!visible(c)) continue;
              for (const a of got) {
                if (a.nodeType === 3) out.push(a.nodeValue);
                else if (a.nodeType === 1) out.push(visibleText(a));
              }
              continue;
            }
          }
          walk(c, depth + 1);
        }
      };
      walk(node, 0);
      return cleanText(out.join(" "));
    }
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      if (t.parentElement && visible(t.parentElement)) out.push(t.nodeValue);
    }
    return cleanText(out.join(" "));
  }
  // The question of a file input: the labelled group around it, or the nearest heading-like
  // text in its box that is not another button word.
  function fileGroupLabel(el) {
    const boxes = [];
    for (let node = el.parentElement, i = 0; node && i < 6; i++, node = node.parentElement) {
      if (/^(FORM|BODY)$/.test(tagOf(node))) break;
      if (qsaSafe("input[type='file']", node).length > 1) break;      // reached another upload's box
      boxes.push(node);
    }
    for (const node of boxes) {                         // Greenhouse: <div role=group aria-labelledby>
      const al = cleanText(ariaLabelledText(node));
      if (al && !GENERIC_FILE_RE.test(al)) return al;
    }
    for (const node of boxes) {
      for (const h of qsaSafe("label, legend, " + LABELISH, node)) {
        if (h.contains(el)) continue;
        if (tagOf(h) === "LABEL" && h.htmlFor && h.htmlFor !== el.id) continue;   // another control's label
        const t = visibleText(h);
        if (t && !GENERIC_FILE_RE.test(t) && t.length < 120) return t;
      }
    }
    return "";
  }
  // (2026-12-14, Turo on Workday: the heading "Resume/CV", the line "If you would like, please upload
  // a cover letter along with your resume", then ONE required box labelled only "Upload a file (5MB
  // max)") what a file box's own section says around it, top to bottom, one part per line: the
  // group's name (aria-labelledby) and the headings and short lines above the box, up to the
  // question before it. The plan reads it to tell which document the box takes
  // (autoapply/planner.py file_kind); never sent to the model.
  function fileContext(el) {
    const own = cleanText(rawLabel(el) || "").replace(/[*\u2731]\s*$/, "").trim().toLowerCase();
    const levels = [];
    let node = el;
    for (let up = 0; node && up < 7; up++) {
      const par = node.parentElement;
      if (!par || /^(FORM|BODY|HTML)$/.test(tagOf(par))) break;
      const above = [];
      let stop = false;
      for (let p = node.previousElementSibling, k = 0; p && k < 6; p = p.previousElementSibling, k++) {
        if (qsaSafe("input:not([type=hidden]), select, textarea", p).length) { stop = true; break; }   // the question before
        if (!boxShown(p) || tagOf(p) === "BUTTON" || p.getAttribute("role") === "button") continue;
        const t = cleanText(p.innerText || p.textContent || "");
        if (!t || GENERIC_FILE_RE.test(t) || /^(drop|drag)\b/i.test(t)) continue;     // the drop zone's own words
        if (t.length <= 200) above.unshift(t);
      }
      const named = cleanText(ariaLabelledText(par) || "");
      levels.unshift(named ? [named].concat(above) : above);
      if (stop) break;
      node = par;
    }
    const parts = [];
    for (const lvl of levels) {
      for (const t of lvl) {
        const k = t.replace(/[*\u2731]\s*$/, "").trim();
        if (!k || k.toLowerCase() === own || parts.includes(k)) continue;
        parts.push(k);
      }
    }
    return parts.slice(-4).join("\n").slice(0, 400);
  }
  // Which document a file box takes, by its own words, then by its section's, top to bottom (kept the
  // same as autoapply/planner.py file_kind): "letter", "resume", "other" (a transcript, a portfolio,
  // references, an ID...) or "" (it says nothing: "Upload a file", "Attachments").
  const OTHER_DOC_RE = /transcript|portfolio|writing sample|work sample|sample of (your )?work|code sample|design sample|case stud|\breferences?\b|recommendation|\bphoto(graph)?s?\b|headshot|passport|driver'?s? licen[cs]e|\bid\b|identification|identity document|certificat|diploma|licen[cs]e|\bvisa\b|work permit|\bi-?9\b|\bw-?2\b|dd-?214|publication|thesis|dissertation|research statement|teaching statement|statement of purpose|personal statement|proof of|\bessay\b|\bvideo\b/i;
  function docKindOf(text, ownLabel) {
    const t = String(text || "");
    if (ownLabel) {
      if (LETTER_BOX_RE.test(t)) return "letter";
      if (RESUME_BOX_RE.test(t)) return "resume";
    } else {
      if (RESUME_BOX_RE.test(t)) return "resume";
      if (LETTER_BOX_RE.test(t)) return "letter";
    }
    return OTHER_DOC_RE.test(t) ? "other" : "";
  }
  function fileKindOf(el) {
    let own = "";
    try { own = rawLabel(el) || ""; } catch (e) { own = ""; }
    const k = docKindOf(own + " " + (el.name || "") + " " + (el.getAttribute("aria-label") || ""), true);
    if (k) return k;
    for (const part of fileContext(el).split("\n")) {
      const c = docKindOf(part, false);
      if (c) return c;
    }
    return "";
  }
  // a file box that shows a file now: its input holds one, or its area lists one (Workday empties its
  // input after each upload and lists the file with a Delete button)
  function fileHeld(el) {
    try { return !!el && holdsAnswer(el, null); } catch (e) { return false; }
  }
  // how many OTHER boxes on the page that may take the resume (not a cover letter's or another
  // document's) already show a file: the resume is never attached twice
  function resumeHeldElsewhere(el) {
    return qsaDeep('input[type="file"]').filter((x) => x !== el && !x.disabled && !siteParseBox(x)
      && !/^(letter|other)$/.test(fileKindOf(x)) && fileHeld(x)).length;
  }
  function fileHeldRef(ref) { return fileHeld(elByRef(ref)); }

  function answerableTextareas() {
    const out = [];
    qsaDeep("textarea").forEach((t) => {
      if (t.disabled || t.readOnly) return;
      if (t.getBoundingClientRect().width === 0) return;
      const q = rawLabel(t).replace(/\s+/g, " ").replace(/\*+$/, "").trim();
      if (!q || q.length < 5) return;                 // needs a real question to answer
      out.push({ el: t, question: q, cover: /cover.?letter/i.test(q) });
    });
    return out;
  }

  // Lightweight job context from the page (title + any description block) so drafted
  // answers reflect THIS role. The profile does the grounding; this just adds relevance.
  function pageJobContext() {
    const titleEl = document.querySelector(
      'h1, [class*="posting-headline"], [class*="job-title"], [data-testid*="title"]');
    const title = (titleEl ? titleEl.textContent : document.title || "").replace(/\s+/g, " ").trim();
    let desc = "";
    for (const s of ['[class*="job-description"]', '[class*="posting-description"]',
                     '[class*="opening"]', '[class*="description"]', "main", "#content"]) {
      const el = document.querySelector(s);
      if (el && el.textContent.trim().length > 200) { desc = el.textContent.replace(/\s+/g, " ").trim(); break; }
    }
    return (title + "\n\n" + desc).trim().slice(0, 4000);
  }

  // ---------------------------------------------------------- anti-bot wall
  // A captcha or auth/login wall means the site wants a HUMAN here. We NEVER try to get past it
  // (no evasion, no stealth, per CLAUDE.md §7): we detect it and drop the whole fill to the person.
  // Only a captcha the person can SEE is a wall. Invisible reCAPTCHA v3 / Turnstile score checks
  // load a zero-size, hidden frame on many career sites (Lam Research) and never ask anything:
  // stopping on them sent people looking for a captcha that was not there.
  // The reCAPTCHA v3 / Enterprise BADGE ("protected by reCAPTCHA", bottom right) is a visible
  // 256x60 frame but asks nothing: the score check runs by itself, usually at submit. Treating
  // it as a wall parked a real run before a single field was filled (Octane Lending, Greenhouse
  // embed, 2026-11-17). Only a challenge the person must act on (the "I'm not a robot" box, an
  // image puzzle) is a wall; a real challenge that appears at submit is still caught there.
  function badgeFrame(f) {
    try {
      const src = norm(f.getAttribute && f.getAttribute("src"));
      if (/[?&]size=invisible\b/.test(src)) return true;
      return !!(f.closest && f.closest(".grecaptcha-badge, .grecaptcha-logo"));
    } catch (e) { return false; }
  }
  function shownFrame(f) {
    if (badgeFrame(f)) return false;
    try {
      const r = f.getBoundingClientRect();
      if (r.width < 20 || r.height < 20) return false;
      const cs = getComputedStyle(f);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
      return !(f.closest && f.closest('[aria-hidden="true"]'));
    } catch (e) { return true; }
  }
  // The application's own questions beside the account boxes: more than a name, an email and a
  // phone (Avature's Register: country, city, schools, employer, title, dates, a resume box)
  const ACCOUNT_WORDS = /\b(e-?mail|user ?name|user id|login|password|confirm|first name|last name|preferred (first )?name|name)\b/i;
  function registerAndApply() {
    let other = 0;
    for (const el of qsaDeep("input, select, textarea")) {
      const t = String(el.type || "").toLowerCase();
      if (/^(hidden|submit|button|reset|image|search|password|checkbox|radio)$/.test(t) || !boxShown(el)) continue;
      if (el.closest && el.closest("header, nav, [role='search']")) continue;
      if (t === "file") { other += 2; continue; }
      const lab = cleanLabel(rawLabel(el) || el.getAttribute("aria-label") || el.name || "");
      if (ACCOUNT_WORDS.test(lab) && !/\b(city|country|state|employer|school|position|title|degree)\b/i.test(lab)) continue;
      other++;
    }
    return other >= 4;
  }
  // (2026-12-03) the page's first empty password box (an account to make on an application page):
  // {ref, label} for the needs line, or null
  function passwordStep() {
    const pw = qsaDeep("input[type='password']").filter((x) => boxShown(x) && !String(x.value || ""));
    if (!pw.length || !registerAndApply()) return null;
    try { const P = window.TailorPointer; if (P && P.at) P.at(pw[0], "Choose a password", { now: true, stay: true }); } catch (e) { /* fine */ }
    return { ref: fieldRef(pw[0]), label: cleanLabel(rawLabel(pw[0]) || "Password") };
  }
  function pageBlocker() {
    for (const f of qsaDeep("iframe")) {
      const src = norm(f.getAttribute && f.getAttribute("src"));
      // (2026-12-24, PayPal on Eightfold: "This form has a captcha" on a plain form) an INVISIBLE
      // reCAPTCHA's badge (size=invisible, in the corner) is no challenge: the person meets one only
      // when its challenge window opens (the bframe, a real frame of its own)
      if (/size=invisible/.test(src) || (f.closest && f.closest(".grecaptcha-badge"))) continue;
      if (/recaptcha|hcaptcha|\bcaptcha\b|turnstile|arkoselabs|funcaptcha|challenges\.cloudflare/.test(src) && shownFrame(f))
        return "captcha";
    }
    // Words alone never make a captcha: only the words a person sees (never a script's), and only
    // on a page that is the check itself (no application form under it).
    const body = norm(shownText(document)).slice(0, 5000);
    if (/are you (a )?human|verify (that )?you.?re (a )?human|verify you are human|i'?m not a robot|complete the captcha|press (and|&) hold|unusual traffic|checking your browser before|checking if the site connection is secure|performing security verification/.test(body)
        && openFormBoxes() < 3)
      return "captcha";
    // (2026-12-03, Capital One on Workday) Cloudflare's "Security Check" page and Turnstile's own markers
    // (its widget sits in a closed shadow root: no frame to see)
    if (qsaDeep(".cf-turnstile, #challenge-stage, #challenge-form, [id^='cf-chl-widget']").some(boxShown)
        || (/security check/.test(body) && /human|ray id|support id|cloudflare/.test(body) && openFormBoxes() < 3) || /^(just a moment|attention required)/i.test(String(document.title || "")))
      return "captcha";
    const pw = qsaDeep('input[type="password"]').find((x) => !x.getBoundingClientRect || x.getBoundingClientRect().width > 0);
    // (2026-12-03, Intuit on Avature: Register is a register-AND-apply form: names, phone, address,
    // schools, the current job, the resume, then Password and its confirmation) a page with password
    // boxes is a wall only when it is a pure sign-in or account step; one that asks the application's
    // own questions is filled, its password boxes left to the person
    if (pw && registerAndApply()) return "";
    if (pw) return "auth";
    if (/(please )?(sign in|log ?in) to (apply|continue|view this)|you must (sign in|log ?in|be logged in)|create an account to apply|sign in to your account to continue/.test(body))
      return "auth";
    return "";
  }

  // (2026-11-26, audit case 9) Upload boxes that take ONLY a dropped file (no file input in the
  // page that could hold the resume). Found by asking each box what a dropped file would do: the
  // HTML drag-and-drop contract says a drop target cancels "dragover". A page that cancels it
  // everywhere (to stop the browser opening a stray file) tells nothing, so then nothing is found
  // and the resume stays the person's. The resume's box (its words say resume or CV, or the only
  // box that is no cover letter's). [{ref, label}] in page order; the shell drops the file in
  // sight (shell-electron/drop_upload.js, CDP Input.dispatchDragEvent with the file).
  function dropZones() {
    if (qsaDeep('input[type="file"]').some((f) => !f.disabled && !siteParseBox(f) && !isLetterBox(f))) return [];
    let probe = null;
    try { probe = new File(["%PDF-1.4\n"], "probe.pdf", { type: "application/pdf" }); } catch (e) { return []; }
    const accepts = (el) => {
      try {
        const dt = new DataTransfer();
        dt.items.add(probe);
        const r = el.getBoundingClientRect();
        const o = { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
        el.dispatchEvent(new DragEvent("dragenter", o));
        const over = new DragEvent("dragover", o);
        el.dispatchEvent(over);
        el.dispatchEvent(new DragEvent("dragleave", o));
        return over.defaultPrevented;
      } catch (e) { return false; }
    };
    if (document.body && accepts(document.body)) return [];        // the whole page takes drops: no telling
    const cands = [];
    for (const el of qsaSafe("div, section, label, span, p, li, [role='button'], [tabindex]", document)) {
      if (cands.length >= 400) break;
      if (!boxShown(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 100 || r.height < 30 || r.width > 1400 || r.height > 600) continue;
      if (el.querySelector("input:not([type='hidden']):not([type='file']), select, textarea")) continue;
      const t = cleanText(el.textContent || "");
      if (t.length > 300) continue;
      cands.push(el);
    }
    const yes = cands.filter(accepts);
    // the outermost box that takes the drop (its children take it too, by bubbling)
    const zones = yes.filter((el) => !yes.some((o) => o !== el && o.contains(el)));
    const words = (el) => {
      let box = el, near = "";
      for (let i = 0; box && i < 4; i++, box = box.parentElement) {
        near = cleanText(box.textContent || "").slice(0, 400);
        if (near.length > cleanText(el.textContent || "").length + 10) break;
      }
      return near + " " + (el.getAttribute("aria-label") || "") + " " + (el.id || "");
    };
    const out = zones.filter((el) => !(LETTER_BOX_RE.test(words(el)) && !RESUME_BOX_RE.test(words(el))));
    const named = out.filter((el) => RESUME_BOX_RE.test(words(el)));
    const pick = named.length ? named : out.length === 1 ? out : [];
    return pick.map((el) => ({ ref: fieldRef(el), label: cleanText(words(el)).slice(0, 80) }));
  }
  // Did the box take the dropped file? Its words now name the file, or a file input in the page
  // holds it.
  function dropTook(ref, name) {
    const el = elByRef(ref);
    const n = String(name || "").toLowerCase();
    if (!n) return false;
    if (qsaDeep('input[type="file"]').some((f) => [...(f.files || [])].some((x) => String(x.name).toLowerCase() === n))) return true;
    let box = el;
    for (let i = 0; box && i < 4; i++, box = box.parentElement) if (cleanText(box.textContent || "").toLowerCase().includes(n)) return true;
    return cleanText((document.body && document.body.textContent) || "").toLowerCase().includes(n);
  }

  // (2026-11-26, owner decision; audit case 7) A page that only asks for an email before the
  // application (iCIMS and others: "enter your email to continue", then a code or a profile):
  // read from its shape, never its words: one visible email box (by type, autocomplete or name),
  // no password box, no other text box, list or file box (tick boxes and buttons may be there).
  // {ref, captcha} or null. The app types the email only when the person said so for this site,
  // and never presses Next or touches the check box.
  const TERMS_TICK = /\b(terms|conditions|privacy|policy|agree|accept|consent|acknowledg)/i;
  const STEP_FORWARD = /^(next|continue|get started|start|sign up|create (an )?account|create profile|proceed|go)\b/i;
  function emailStep() {
    if (/(^|\.)linkedin\.com$/i.test(location.hostname)) return null;
    // (2026-12-02, Chewy live) a job page whose only email box is a job alert's: not the step
    if (jobPageOnly()) return null;
    const shown = (e) => boxShown(e) && !sideWidget(e);           // a job alert's or a chat's box is never the step
    if (qsaDeep('input[type="password"]').some(shown)) return null;
    // the site's own search box (a careers header's "q") is never part of the step (live check,
    // Cotiviti on iCIMS 2026-11-27: the email box sits in a frame under a header search)
    const boxes = qsaDeep("input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='reset']):not([type='image']):not([type='checkbox']):not([type='radio']):not([type='search']), select, textarea")
      .filter((e) => shown(e) && !siteSearch(e) && e.getAttribute("role") !== "searchbox" && !honeypot(e)
        && !/^(q|query|s|search|keywords?)$/i.test(e.getAttribute("name") || "") && !/^search\b/i.test(e.getAttribute("placeholder") || ""));
    if (boxes.length !== 1) return null;
    const b = boxes[0];
    const isEmail = (b.type || "").toLowerCase() === "email" || /email/i.test(b.getAttribute("autocomplete") || "")
      || /e-?mail|login_?name|username/i.test((b.name || "") + " " + (b.id || ""));
    if (!isEmail || b.tagName === "SELECT" || b.tagName === "TEXTAREA") return null;
    // (2026-12-12, Walmart) a terms box the site does not mark required is still one to tick
    const termsBox = (c) => TERMS_TICK.test(String(rawLabel(c) || c.getAttribute("aria-label") || (c.closest("label") || {}).textContent || ""));
    const tick = qsaDeep("input[type='checkbox']").some((c) => shown(c) && !c.checked && (c.required || c.getAttribute("aria-required") === "true" || termsBox(c)))
      || qsaDeep("[role='checkbox']").some((c) => shown(c) && c.getAttribute("aria-checked") !== "true");
    // the step's own forward button, by its words ("Continue" on Walmart, "Next" elsewhere)
    const fwd = qsaDeep("button, [role='button'], input[type='submit']").find((x) => shown(x)
      && STEP_FORWARD.test(String(x.innerText || x.value || x.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()));
    const button = fwd ? String(fwd.innerText || fwd.value || fwd.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 24) : "";
    return { ref: fieldRef(b), filled: !!String(b.value || "").trim(), captcha: pageBlocker() === "captcha", tick, button };
  }

  // One-call orchestrator for the desktop shell: fill everything the payload supports and report
  // "filled X of Y" so the person knows exactly what to review. Never clicks submit.
  function fill(payload) { return withRoots(() => fillPass(payload)); }
  function fillPass(payload) {
    // Assisted apply must NEVER run on LinkedIn, browse-by-hand only (CLAUDE.md §7).
    if (/(^|\.)linkedin\.com$/i.test(location.hostname)) {
      return { ok: false, reason: "linkedin" };
    }
    // An AUTH wall means the form isn't reachable yet -- there is nothing to fill behind a
    // login, so stop and say so.
    const blocker = pageBlocker();
    if (blocker === "auth") {
      return { ok: false, reason: "blocked", blocker,
               message: "This page needs you to sign in first. Sign in, then click fill again "
                        + "and I'll take it from there." };
    }
    // A CAPTCHA is different, and treating it like an auth wall was a mistake. The captcha
    // gates SUBMISSION, not the form: typing a name into a text box is not getting past a
    // challenge, and the challenge still stands afterwards for the person to solve. Refusing
    // to fill left them re-typing 66 fields by hand on exactly the pages where the help is
    // worth most -- all of the effort, none of the evasion. So fill, and report the captcha
    // so the caller knows the submit click is unavoidably theirs (CLAUDE.md §7: we never
    // intercept, solve or bypass it).
    if (payload && payload.recipes) setRecipes(payload.recipes);   // fresh table from the app
    const recipe = recipeFor();
    const fields = (payload && payload.fields) || {};
    let cleared = 0;
    try { cleared = clearMisplacedPhone(fields); } catch (e) { cleared = 0; }
    try { cleared += clearMisplacedName(fields); } catch (e) { /* nothing cleared */ }
    const plan = planFill(fields, { recipe });
    const filled = applyFill(plan);
    // what the site itself put in the contact boxes (its resume parse, a saved draft)
    let contact = { email: 0, email_wrong: 0, phone: 0, address: 0, labels: [] };
    try { contact = enforceContact(fields); } catch (e) { /* the fill stands */ }
    const was = _from;
    _from = "workauth";
    const screening = fillScreening(payload && payload.screening);
    _from = "library";
    const answers = fillTextAnswers(payload && payload.answers);
    _from = "eeo_decline";
    const eeo = (payload && payload.eeo && payload.eeo.decline) ? fillEeo() : 0;
    _from = was;
    const resume_upload = hasResumeUpload();
    // Y in "filled X of Y": the fields SponsorJobs RECOGNIZED it could help with (profile fields with a
    // saved value + the screening/text/EEO answers it set + a résumé upload it saw). X = what it set
    // now (a field you'd already typed counts toward Y but not X, so "X of Y" reads honestly).
    const total = plan.length + screening + answers + eeo + (resume_upload ? 1 : 0);
    // The recipe's extras: outline the submit button (the click stays the person's), say when the
    // form continues on another page, and count what is still empty for the model-plan fallback.
    const submit_highlighted = highlightSubmit(recipe);
    const cont = continueButton(recipe);
    const next_page = !!(recipe && recipe.multipage && cont);
    const remaining = extractForm({ onlyEmpty: true }).length;
    return { ok: true, cleared, filled: filled + answers, total, screening, answers, eeo, resume_upload, contact,
             via_recipe: plan.filter((p) => p.via === "recipe").length,
             system: recipe ? recipe.id : "", system_name: recipe ? recipe.name : "",
             submit_highlighted, next_page,
             continue_hint: next_page ? "Continue to the next page, then press Fill again." : "",
             handoff: !!(recipe && recipe.handoff), remaining,
             // Present => the site requires a human to clear a challenge before submitting,
             // so the caller must hand the page back rather than click submit itself.
             captcha: blocker === "captcha" };
  }

  // ---------------------------------------------------------- AI-planned fill (autoapply)
  // The autonomous-applier upgrade over the keyword engine above: the desktop shell extracts the
  // form's STRUCTURE with extractForm(), the Python brain plans the fill (the person's real data
  // NEVER reaching the model), and applyOps() executes the returned plan here. Same conservative
  // rules: only EMPTY fields, highlight each, NEVER click submit, drop on the same captcha/auth
  // walls, and a file upload is handed back to the shell (script cannot set a file input; the shell
  // fulfils it via CDP). Reuses every helper above, so there is no second DOM engine.
  let _refN = 0;
  function fieldRef(el) {
    let r = el.getAttribute("data-tailor-ref");
    if (!r) {
      r = _refPrefix + "t" + (_refN++);
      if (typeof el.setAttribute === "function") el.setAttribute("data-tailor-ref", r);
    }
    rememberRef(r, el);
    return r;
  }
  // (2026-12-02, Tyson Foods on Workday: every text box was "handed over" although it held the
  // right text and Workday took it) A framework may draw a box anew once it is typed into or left;
  // the new one does not carry our ref. What identifies the box is kept, so the ref finds it again.
  const _refDesc = new Map();                      // ref -> {tag, id, name, aid, type}
  function rememberRef(r, el) {
    if (_refDesc.has(r) || !el || !el.getAttribute) return;
    // (2026-12-03, Gartner's Postal Code: "the box is gone (drawn anew, not found again)" though it
    // held "60615") the field's own container too: its data-automation-id, the section around it,
    // and the box's place among its kind there
    let box = null, sect = null, idx = -1;
    try {
      box = el.closest && el.closest("[data-automation-id^='formField']");
      sect = el.closest && el.closest("[data-automation-id^='workExperience-'], [data-automation-id^='education-'], [data-automation-id^='language-'], [data-automation-id^='websites-'], [data-automation-id^='certification-']");
      if (box) idx = qsaSafe(tagOf(el).toLowerCase(), box).filter((x) => String(x.type || "") === String(el.type || "")).indexOf(el);
    } catch (e) { box = null; }
    _refDesc.set(r, { tag: tagOf(el), id: el.id || "", name: el.getAttribute("name") || "",
                      aid: el.getAttribute("data-automation-id") || "", type: String(el.type || ""),
                      box: box ? box.getAttribute("data-automation-id") || "" : "", sect: sect ? sect.getAttribute("data-automation-id") || "" : "", idx });
  }
  function refAgain(ref) {
    const d = _refDesc.get(ref);
    if (!d || !d.tag) return null;
    const free = (x) => x.tagName && tagOf(x) === d.tag && (!x.getAttribute("data-tailor-ref") || x.getAttribute("data-tailor-ref") === ref)
      && String(x.type || "") === d.type;
    let hits = [];
    if (d.id) hits = qsaDeep("#" + CSS.escape(d.id)).filter(free);
    if (!hits.length && d.name) hits = qsaDeep(d.tag.toLowerCase() + "[name='" + CSS.escape(d.name) + "']").filter(free);
    if (!hits.length && d.aid && !d.id && !d.name) hits = qsaDeep("[data-automation-id='" + CSS.escape(d.aid) + "']").filter(free);
    // the field's own container (one only, inside its section when it had one): the box at the same place
    if (!hits.length && d.box && d.idx >= 0) {
      let boxes = qsaDeep("[data-automation-id='" + CSS.escape(d.box) + "']");
      if (d.sect) boxes = boxes.filter((b) => { const s2 = b.closest("[data-automation-id='" + CSS.escape(d.sect) + "']"); return !!s2; });
      if (boxes.length === 1) {
        const same = qsaSafe(d.tag.toLowerCase(), boxes[0]).filter((x) => String(x.type || "") === d.type);
        const hit = same[d.idx];
        if (hit && free(hit)) hits = [hit];
      }
    }
    if (hits.length !== 1) return null;            // only a box that is surely the same one
    try { hits[0].setAttribute("data-tailor-ref", ref); } catch (e) { /* read-only node */ }
    return hits[0];
  }
  function fieldType(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === "textarea") return "textarea";
    if (tag === "select") return "select";
    const t = (el.type || "text").toLowerCase();
    if (t === "file") return "file";
    if (t === "checkbox") return "checkbox";
    if (t === "radio") return "radio";          // a native radio group: the plan's answer picks an option
    return ["email", "tel", "url", "date", "number"].includes(t) ? t : "text";
  }

  // The interactable fields on the form, STRUCTURE ONLY (labels/types/options, never any value),
  // each with a stable ref the executor targets. This is exactly what goes to the brain.
  // With {onlyEmpty: true} it lists just what is still blank after the recipe + label passes,
  // which is all the model-plan fallback should be asked about.
  function yesNoMirror(el, rect) {
    if (rect && rect.width > 0 && rect.height > 0 && shown(el)) return false;
    const p = el.parentElement;
    return !!p && qsaSafe(":scope > button[aria-pressed], :scope > [role='radio']", p).length >= 2;
  }
  function extractForm(opts) {
    const onlyEmpty = !!(opts && opts.onlyEmpty);
    const fields = [];
    qsaDeep("input, textarea, select").forEach((el) => {
      if (el.disabled || el.readOnly) return;
      if (inPopupList(el)) return;                                           // a dropdown's own choice
      const raw = el.tagName.toLowerCase() === "input" ? (el.type || "text").toLowerCase() : el.tagName.toLowerCase();
      if (["radio", "hidden", "submit", "button", "reset", "password", "image"].includes(raw)) return;
      if (isWidgetInput(el)) return;                                         // listed below as a widget
      if (siteSearch(el)) return;                                            // the site's job search
      if (sideWidget(el)) return;                                            // a job alert box, a chat widget
      if (raw === "file" && siteParseBox(el)) return;                        // the site's own "Autofill from resume"
      if (onlyEmpty && raw !== "file" && raw !== "checkbox" && String(el.value || "").trim()
          && !/^(select|choose|--|please)/i.test(String(el.value))) return;
      const rect = el.getBoundingClientRect();
      // truly hidden (files can be styled away; a styled checkbox draws its box next to a 0x0
      // input, Workday's CC-305 boxes, so it counts when its label or wrapper is on screen)
      if (rect.width === 0 && rect.height === 0 && raw !== "file" && !(raw === "checkbox" && toggleShown(el))) return;
      // A box a person cannot see or reach: react-select's hidden "required" mirror input
      // (aria-hidden, opacity 0), and the classic honeypot. Never offered to the plan.
      if (raw !== "file" && raw !== "checkbox" && (el.getAttribute("aria-hidden") === "true" || !shown(el))) return;
      // (2026-12-25, WHOOP / OpenAI on Ashby) a Yes/No question drawn as two pressed buttons keeps a
      // hidden checkbox beside them: the buttons are the field (listed below as a widget), never the mirror
      if (raw === "checkbox" && yesNoMirror(el, rect)) return;
      if (raw === "checkbox" && toggleUnseen(el)) return;
      if (honeypot(el) || codeBox(el)) return;                              // a one-time code: the person's
      let label = rawLabel(el);
      if (!label && raw !== "file") return;                                  // need a question to answer
      if (raw === "checkbox") label = checkboxLabel(el, label);
      if (raw === "checkbox" && !el.checked && preferredBox(el, label)) return;   // never ticked
      const f = { ref: fieldRef(el), label: (label || "Résumé / CV").slice(0, 200),
                  type: fieldType(el), required: isRequired(el, label) || (isDateSeg(el) && dateRequired(el)) };
      if (el.tagName.toLowerCase() === "select") {
        f.options = [...el.options].map((o) => (o.textContent || o.value).trim())
          .filter((t) => t && !isPlaceholderText(t)).slice(0, MAX_CHOICES);              // keeps "Choose not to disclose"
      }
      // (2026-12-14, Turo on Workday) a file box: what its section says around it, whether it shows
      // a file, and whether another box on the page already shows the resume (the plan's choice)
      if (raw === "file") {
        const near = fileContext(el);
        if (near) f.context = near;
        if (fileHeld(el)) f.held = true;
        const elsewhere = resumeHeldElsewhere(el);
        if (elsewhere) f.held_elsewhere = elsewhere;
      }
      fields.push(f);
    });
    for (const radios of radioGroups()) {                                    // one field per radio group
      // The QUESTION, never the first option's own label (Lever and Ashby label each option).
      const q = groupQuestionText(radios[0]);
      if (!q || radios.every(toggleUnseen)) continue;
      if (onlyEmpty && radios.some((r) => r.checked)) continue;
      const ref = fieldRef(radios[0]);
      radios.forEach((r) => r.setAttribute("data-tailor-group", ref));
      fields.push({ ref, label: q.slice(0, 200), type: "radio",
                    options: radios.map((r) => radioOptionText(r)).filter(Boolean).slice(0, MAX_CHOICES),
                    required: radios.some((r) => isRequired(r, "")) || REQUIRED_MARK.test(q) });
    }
    for (const f of widgetFields(onlyEmpty)) fields.push(f);                // custom dropdowns, ARIA radios/checkboxes
    // (2026-12-03, Gartner step 4: the disability list was labelled only "Please select one of the
    // following options", the plan never knew what it asked) a field whose own words say nothing
    // takes its question from the text just above it in its section
    for (const f of fields) {
      if (!GENERIC_Q.test(f.label || "")) continue;
      const el = elByRef(f.ref);
      const ctx = el ? textAbove(el) : "";
      if (ctx) f.label = (ctx + ": " + f.label).slice(0, 200);
    }
    placeSpecifyBoxes(fields);
    return fields;
  }
  // (2026-12-24, Allegis on SmartRecruiters) custom lists and radio groups are listed after the
  // plain boxes, so a "please specify" box read before its own question: it is moved to sit right
  // after the field just above it on the page, where the plan looks for it (planner._SPECIFY)
  const SPECIFY_LABEL = /^\W*(please |if (other|yes|so)\W*(please )?)?(specify|explain|describe|tell us)\b|\bplease specify\W*$|^\W*other\W*(please specify|specify)?\W*$|^\W*if you (selected|chose|picked|answered|checked)\W+other\b/i;
  function treePath(node) {
    const p = [];
    for (let n = node; n; n = n.parentNode || n.host || null) p.unshift(n);
    return p;
  }
  // true when ``a`` comes before ``b`` on the page, across shadow roots
  function pageBefore(a, b) {
    const pa = treePath(a), pb = treePath(b);
    let i = 0;
    while (i < pa.length && i < pb.length && pa[i] === pb[i]) i++;
    if (i >= pa.length || i >= pb.length) return pa.length < pb.length;   // one holds the other
    const x = pa[i], y = pb[i];
    if (x.nodeType === 11) return true;                                    // a shadow root comes first
    if (y.nodeType === 11) return false;
    return !!(x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING);
  }
  function placeSpecifyBoxes(fields) {
    const boxes = fields.filter((f) => (f.type === "text" || f.type === "textarea") && SPECIFY_LABEL.test(f.label || ""));
    if (!boxes.length || boxes.length === fields.length) return;
    const els = new Map(fields.map((f) => [f, elByRef(f.ref)]));
    for (const box of boxes) {
      const el = els.get(box);
      if (!el) continue;
      let above = null;
      for (const f of fields) {
        if (f === box || boxes.includes(f)) continue;
        const e = els.get(f);
        if (e && pageBefore(e, el) && (!above || pageBefore(els.get(above), e))) above = f;
      }
      if (!above) continue;
      const at = fields.indexOf(box);
      fields.splice(at, 1);
      fields.splice(fields.indexOf(above) + 1, 0, box);
    }
  }
  const GENERIC_Q = /^\W*(please\s+)?(select|choose|pick|check|mark)(\s+(one|an? (option|answer|choice)|one of the (following|boxes|options)( options| below)?|all that apply|the box(es)? below|one of the boxes below))?\W*$/i;
  // The nearest text above a field in its section (a heading, a paragraph): its first words.
  function textAbove(el) {
    const ok = (n) => n && n.nodeType === 1 && !qsaSafe("input, select, textarea, button", n).length && boxShown(n);
    let node = el.closest("[data-automation-id^='formField']") || el;
    for (let up = 0; node && up < 6; up++, node = node.parentElement) {
      for (let p = node.previousElementSibling, k = 0; p && k < 8; p = p.previousElementSibling, k++) {
        if (!ok(p)) { if (qsaSafe("input, select, textarea, button", p).length) return ""; continue; }
        const t = cleanText(p.innerText || p.textContent || "");
        if (t.length >= 12) {
          const cut = t.length > 160 ? t.slice(0, 160).replace(/\s+\S*$/, "") : t;
          return cut.replace(/[:\s]+$/, "");
        }
      }
    }
    return "";
  }

  function toggleShown(el) {
    const lab = (el.id && labelFor(el)) || el.closest("label") || el.parentElement;
    if (!lab || !lab.getBoundingClientRect) return false;
    const r = lab.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  const REQUIRED_MARK = /[*\u2731]\s*$/;
  // Required the way the page says it: the attribute, aria-required, or a "*" / "✱" at the end of
  // the question (Lever marks its custom questions with a "✱" only, 2026-11-16).
  const REQUIRED_CLASS = /(^|\s)(required|is-required|required-field|field-required|mandatory)(\s|$)/i;
  function isRequired(el, label) {
    if (el.required || el.getAttribute("aria-required") === "true" || REQUIRED_MARK.test(label || "")) return true;
    // a class says it (Ashby: <label class="heading required">; Lever: .application-field.required-field)
    const own = el.id && labelFor(el);
    if (own && REQUIRED_CLASS.test(String(own.className || ""))) return true;
    for (let n = el.parentElement, i = 0; n && i < 4; n = n.parentElement, i++) {
      const ctrls = qsaSafe("input:not([type=hidden]), select, textarea", n);
      if (ctrls.some((c) => c !== el && !(c.type === "radio" && el.type === "radio" && c.name === el.name))) break;
      if (REQUIRED_CLASS.test(String(n.className || ""))) return true;
      if ([...n.children].some((c) => /^(LABEL|LEGEND)$/.test(c.tagName) && REQUIRED_CLASS.test(String(c.className || "")))) return true;
    }
    return false;
  }
  // (2026-12-25) Required the way a WIDGET's page says it, where the attribute is not on the
  // control itself: Ashby's Yes/No buttons and its city autocomplete (the question's <label> carries
  // a CSS-module class "_required_f7cvd_91"), Workable's dropdowns (a "*" in its own span before the
  // question, and the value kept in a hidden <input required> beside the box), "(MANDATORY)" at the
  // end of the question. Only within the box that holds this one question (no other shown control).
  const REQUIRED_CLASS_ANY = /(^|\s)_?(required|is-required|required-field|field-required|mandatory)(_[A-Za-z0-9_-]+)?(\s|$)/i;
  const REQUIRED_WORDS = /\((required|mandatory)\)\s*[*\u2731]?\s*$/i;
  function widgetRequired(el, label) {
    try {
      if (el.getAttribute("aria-required") === "true" || REQUIRED_MARK.test(label || "") || REQUIRED_WORDS.test(label || "")) return true;
      const companion = (c) => c.getAttribute("aria-hidden") === "true" || c.getAttribute("tabindex") === "-1" || !boxShown(c);
      for (let n = el, i = 0; n && n.nodeType === 1 && i < 5; n = n.parentElement, i++) {
        if (n !== el) {
          const other = qsaSafe("input:not([type=hidden]), select, textarea, [role='combobox'], [role='radiogroup'], [role='group']", n)
            .some((c) => c !== el && !el.contains(c) && !c.contains(el) && !companion(c));
          if (other) break;
        }
        if (n !== el && n.getAttribute("aria-required") === "true") return true;
        if (REQUIRED_CLASS_ANY.test(String(n.className || ""))) return true;
        for (const c of n.children) {
          if (/^(LABEL|LEGEND)$/.test(c.tagName) && REQUIRED_CLASS_ANY.test(String(c.className || ""))) return true;
          if (/^(LABEL|LEGEND)$/.test(c.tagName) && (REQUIRED_MARK.test(cleanText(c.textContent)) || REQUIRED_WORDS.test(cleanText(c.textContent)))) return true;
        }
        if (n !== el && qsaSafe("input[required]", n).some((c) => c !== el && companion(c))) return true;
        if (n !== el && qsaSafe("span, strong, abbr, sup, b", n).some((x) => !x.children.length && /^\s*[*\u2731]\s*$/.test(x.textContent || ""))) return true;
      }
    } catch (e) { /* not required then */ }
    return false;
  }
  // The other checkboxes answering the same question (same name, or the same fieldset).
  function checkboxGroup(el) {
    const root = rootOf(el);
    let peers = [];
    if (el.name) peers = qsaSafe('input[type="checkbox"]', root).filter((c) => c.name === el.name);
    if (peers.length < 2) {
      const fs = el.closest("fieldset");
      peers = fs ? qsaSafe('input[type="checkbox"]', fs) : [el];
    }
    return peers;
  }
  // One box of a multi-choice question ("How did you hear about us?": LinkedIn / Referral / ...)
  // is labelled "Question: Option", so the plan and the person see what it answers.
  function checkboxLabel(el, label) {
    if (checkboxGroup(el).length < 2) return label;
    const q = groupQuestionText(el);
    let opt = "";
    if (el.id) { const l = labelFor(el); if (l) opt = labelText(l, el); }
    if (!opt) { const p = el.closest("label"); if (p) opt = labelText(p, el); }
    if (!opt) opt = cleanText(el.getAttribute("aria-label") || el.value || "");
    if (!q || canon(q) === canon(opt)) return opt || label;
    if (!opt || canon(opt) === canon(q)) return q;
    return q + ": " + opt;
  }

  const elByRef = (ref) => qsaDeep(`[data-tailor-ref="${CSS.escape(ref)}"]`)[0] || refAgain(ref) || null;

  // Execute the brain's resolved ops. Returns {filled, uploads:[refs], skipped}. Upload ops are
  // returned for the shell to fulfil via CDP (a file input can't be set from script). Never submits,
  // never overwrites what the person already typed.
  function applyOps(ops) {
    let filled = 0, skipped = 0;
    const uploads = [];
    for (const op of (ops || [])) {
      const el = elByRef(op.ref);
      if (!el) { skipped++; continue; }
      if (op.op === "upload") { uploads.push(op.ref); continue; }
      if (el.getAttribute && el.getAttribute("data-tailor-widget")) { skipped++; continue; }   // applyOpsAsync
      const type = fieldType(el);
      const text = String(op.text == null ? "" : op.text);
      _from = op.from || "ai";
      try {
        if (type === "radio") {
          const radios = qsaDeep(`[data-tailor-group="${CSS.escape(op.ref)}"]`);
          if (pickRadio(radios, (t) => norm(t) === norm(text) || norm(t).startsWith(norm(text)))) filled++; else skipped++;
        } else if (type === "select") {
          const cur = norm(el.value);
          if (cur && !/^(select|choose|--|please)/.test(cur)) { skipped++; continue; }
          if (fillSelect(el, text)) { markFilled(el); filled++; } else skipped++;
        } else if (type === "checkbox") {
          if (!el.checked && /^(yes|true|1|checked|on)$/i.test(text) && !preferredBox(el, "")) { setChecked(el); markFilled(el); filled++; } else skipped++;
        } else {
          if (String(el.value || "").trim()) { skipped++; continue; }        // never overwrite typed text
          // (2026-12-03, Intuit on Avature: Start / End date are <input type=month>) a month or date box
          // takes only its own form ("2026-03", "2026-03-01"): any date the plan says is put that way
          const asDate = /^(month|date)$/i.test(String(el.type || "")) ? dateForBox(el.type, text) : null;
          if (asDate === "") { skipped++; continue; }
          setNativeValue(el, asDate || text); markFilled(el); filled++;
        }
      } catch (e) { skipped++; }
    }
    _from = "";
    return { filled, uploads, skipped };
  }

  // ---------------------------------------------------------- custom widgets
  // Most current ATS forms draw their own dropdowns, radio groups and checkboxes instead of
  // using <select>/<input type=radio>: react-select on Greenhouse's new boards, Workday's
  // listbox and prompt widgets (data-automation-id), Ashby/Lever custom selects, and plain ARIA
  // role=combobox / role=radio / role=checkbox. The native passes above never see them. This
  // layer drives them the way a keyboard-and-mouse user does: open the menu, type to filter,
  // pick the best matching option, then CHECK that the choice stuck (a click a widget ignored is
  // reported as left for the person, never counted as filled).
  // Waits are fixed polling steps while a menu renders, never randomized: nothing here imitates
  // a human or hides from bot detection (CLAUDE.md section 7). Submit / Next are never touched.
  // A widget's prompt text ("Select One", "-- Choose --", "Search..."), never a chosen value. Only
  // a pure prompt: a chosen "Choose not to disclose" (a decline) or "Search Engine (Google, Bing)"
  // is an answer. The same rule as agent_view.js and autoapply/asks.py.
  const DECLINE_TEXT_RE = /decline|prefer not|do not wish|don['’]?t wish|not wish to|(?:do not|don['’]?t) want to (?:answer|disclose|say|self[- ]?identify|provide)|choose not|rather not|not to (?:say|answer|disclose)/i;
  const PROMPT_TEXT_RE = /^[\s\-_*.\u2013\u2014]*(?:(?:please )?(?:select|choose)\b|please (?:enter|type|pick)\b|make a selection\b)|^-{2,}|^(?:none selected|no selection|nothing selected)\W*$|^(?:search|start typing|type to search)(?:\W*$|\s*(?:\.{3}|\u2026)|\s+(?:for|by|here)\b)/i;
  function isPlaceholderText(t) {
    const s = norm(t);
    return !!s && PROMPT_TEXT_RE.test(s) && !DECLINE_TEXT_RE.test(s);
  }
  const COMBO_SEL = "[role='combobox'], button[aria-haspopup='listbox'], [data-uxi-widget-type='selectinput']";
  const OPTION_SEL = "[role='option'], [id*='-option-'], [data-automation-id='promptOption'], [data-automation-id='promptLeafNode']";
  const VALUE_SEL = "[class*='singleValue'], [class*='single-value'], [class*='multiValue__label'], "
                  + "[class*='multi-value__label'], [data-automation-id='selectedItem']";
  const VALUE_BOX_SEL = "[class*='value-container'], [class*='ValueContainer']";
  const LOADING_MAX_MS = 6000;
  const NOT_AN_OPTION = /^(no options|no results|no items|loading|searching|no matches|type to search|start typing)/;
  const WIDGET_WAIT_MS = 2500;
  // A list that is open, unchanged and not loading has settled: with no choice for the wanted
  // value there is nothing more to wait for (2026-11-18: a miss waited the whole 2.5 s on every
  // dropdown and every pass, and real fills ran 15 to 20 s). ``SETTLE_MS`` for a list that shows
  // options or its own "No options" line, ``TYPED_SETTLE_MS`` after typing a search (results may
  // still be on their way), ``EMPTY_SETTLE_MS`` when nothing has appeared at all.
  const SETTLE_MS = 350;
  const TYPED_SETTLE_MS = 700;
  const EMPTY_SETTLE_MS = 1200;

  // ---- the cost of a fill (shell-electron/main.js reads these between and during its phases)
  // ``_deadline``: the running phase's own time limit; past it the engine starts nothing new and
  // returns what it has (``timed_out``), so a slow page keeps its finished work. ``_beat``: the
  // heartbeat (the last time the engine started or finished something, and how many fields are
  // done), so the shell can tell a slow fill from a page that stopped answering.
  let _deadline = 0, _timedOut = false;
  const _beat = { at: 0, done: 0, skipped: 0, opens: 0, phase: "" };
  const tick = (done) => { _beat.at = Date.now(); if (done) _beat.done += done; };
  function over() {
    if (_deadline && Date.now() > _deadline) { _timedOut = true; return true; }
    return false;
  }
  function startBudget(phase, ms) {
    _beat.phase = phase; _beat.at = Date.now(); _timedOut = false;
    _deadline = Number(ms) > 0 ? Date.now() + Number(ms) : 0;
    return { done: _beat.done, skipped: _beat.skipped, opens: _beat.opens };
  }
  function endBudget(base) {
    const out = { timed_out: _timedOut, done: _beat.done - base.done, skipped: _beat.skipped - base.skipped,
                  opens: _beat.opens - base.opens };
    _deadline = 0; _beat.phase = ""; _beat.at = Date.now();
    return out;
  }
  // {at, age, done, skipped, opens, phase}: read by the shell while a phase runs.
  function fillProgress() {
    return { at: _beat.at, age: _beat.at ? Date.now() - _beat.at : -1, done: _beat.done, skipped: _beat.skipped,
             opens: _beat.opens, phase: _beat.phase };
  }
  // ---- what a dropdown already told us, for the life of the page
  // A pick that found no choice for a wanted value is remembered per control AND wanted value,
  // and skipped on the later passes (the agent fills again after every step). A miss on a list
  // that showed its choices stands; one on a list that showed nothing (it may load after another
  // answer, a State list after the Country) is tried again once the form has changed
  // (``_gen``: a field was filled, or the person or the agent typed), and stands after two.
  // A new control (a new page of the form), or a different wanted value, is always tried.
  let _gen = 0;
  const _pickMiss = new WeakMap();           // control -> Map(key -> {n, durable, gen})
  const _opened = new WeakMap();             // control -> times its list was opened (tests, the log)
  const memoKey = (want) => (want && (want.memo || (want.text ? "t:" + canon(want.text) : ""))) || "";
  function missedBefore(el, want) {
    const k = memoKey(want), m = k && _pickMiss.get(el), r = m && m.get(k);
    return !!r && (r.durable || r.gen === _gen);
  }
  function noteMiss(el, want, sawList) {
    const k = memoKey(want);
    if (!k) return;
    let m = _pickMiss.get(el);
    if (!m) { m = new Map(); _pickMiss.set(el, m); }
    const r = m.get(k) || { n: 0, durable: false, gen: 0 };
    r.n++; r.gen = _gen; r.durable = r.durable || !!sawList || r.n >= 2;
    m.set(k, r);
  }
  try {
    // the person's (or the agent's real) typing changes the form: an empty list may have filled
    document.addEventListener("change", (e) => { if (e && e.isTrusted) _gen++; }, true);
  } catch (e) { /* no document events (a test DOM) */ }
  // (2026-12-03, Mass General Brigham: the person went Back from Review to correct a field and the
  // finishing agent pressed Save and Continue while they typed) the person's own keys and presses
  // in the pane, newest last. The shell's real input (CDP) is trusted too, so the shell passes the
  // times of its own input and personActive keeps only the presses that are not the app's.
  const _personEvs = [];
  try {
    for (const ty of ["keydown", "pointerdown"]) {
      document.addEventListener(ty, (e) => {
        if (!e || !e.isTrusted) return;
        _personEvs.push({ t: Date.now(), el: e.target || null, k: ty });
        if (_personEvs.length > 40) _personEvs.shift();
      }, true);
    }
  } catch (e) { /* no document events (a test DOM) */ }
  function editableBox(a) {
    if (!a || a === document.body) return false;
    const tag = tagOf(a);
    if (tag === "TEXTAREA" || a.isContentEditable) return !a.disabled && !a.readOnly;
    if (tag !== "INPUT") return false;
    const ty = String(a.type || "text").toLowerCase();
    return !/^(button|submit|reset|checkbox|radio|file|image|hidden|range|color)$/.test(ty) && !a.disabled && !a.readOnly;
  }
  // {active, why}: the person pressed a key or the mouse in the pane in the last `recentMs`, or the
  // caret is in a box they put it in themselves (within `focusMs`). `appTimes` are the shell's own
  // input times; a page event within `slackMs` of one is the app's, never the person's.
  function personActive(appTimes, opts) {
    const o = opts || {};
    const now = Date.now(), recentMs = o.recentMs || 5000, focusMs = o.focusMs || 120000, slackMs = o.slackMs || 600;
    const app = (Array.isArray(appTimes) ? appTimes : []).map(Number).filter((x) => x > 0);
    const theirs = _personEvs.filter((ev) => !app.some((t) => Math.abs(ev.t - t) <= slackMs));
    if (!theirs.length) return { active: false, why: "" };
    const last = theirs[theirs.length - 1];
    if (now - last.t <= recentMs) return { active: true, why: last.k === "keydown" ? "typing" : "pressing" };
    const a = deepActive();
    if (editableBox(a)) {
      const mine = theirs.filter((ev) => ev.el && (ev.el === a || (ev.el.contains && ev.el.contains(a)) || (a.contains && a.contains(ev.el))));
      if (mine.length && now - mine[mine.length - 1].t <= focusMs) return { active: true, why: "in-box" };
    }
    return { active: false, why: "" };
  }
  function openCount(el) { return _opened.get(el) || 0; }
  function openCounts() {
    return comboboxes().map((el) => ({ label: widgetLabel(el), n: openCount(el) }));
  }
  const STEP_MS = 50;
  // A wait. While a popup of ours is over the page it does not rest on the page's timers alone:
  // on a real Workday page (2026-11-18) every page call that waited on a timer while a prompt's
  // popup was open never came back (the form read ran to its cap, the search's focus call never
  // answered), which reads as timers not firing there. So with a popup up, a message loop
  // watches the clock as well; whichever comes first ends the wait.
  // (also for a moment after the engine opens any list: the popup is not known as ours yet)
  let _robustUntil = 0;
  const plainSleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function sleep(ms) {
    if (Date.now() > _robustUntil && !ourPopupShowing()) return plainSleep(ms);
    return new Promise((resolve) => {
      let done = false;
      const fin = () => { if (!done) { done = true; resolve(); } };
      setTimeout(fin, ms);
      const until = Date.now() + ms + 40;
      let ch = null;
      try { ch = new MessageChannel(); } catch (e) { return; }
      ch.port1.onmessage = () => {
        if (done) { try { ch.port1.close(); } catch (e) { /* fine */ } return; }
        if (Date.now() >= until) { fin(); try { ch.port1.close(); } catch (e) { /* fine */ } }
        else ch.port2.postMessage(0);
      };
      ch.port2.postMessage(0);
    });
  }

  function viewOf(el) {
    try { return (el.ownerDocument && el.ownerDocument.defaultView) || window; } catch (e) { return window; }
  }
  // Dispatch a plain DOM event of the element's own realm (frames have their own constructors).
  function fire(el, type, init) {
    const v = viewOf(el);
    const C = /^(mouse|click|pointer)/.test(type) ? (v.MouseEvent || MouseEvent)
            : /^key/.test(type) ? (v.KeyboardEvent || KeyboardEvent) : (v.Event || Event);
    try {
      el.dispatchEvent(new C(type, Object.assign({ bubbles: true, cancelable: true, composed: true }, init || {})));
    } catch (e) { /* a detached node */ }
  }
  function press(el) {
    for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) fire(el, t, { button: 0 });
  }
  // The engine's only native click: a list's own choice or a search box, never a button, a link
  // or anything that could send the form (CLAUDE.md section 7; tests/test_fill_recipes.py pins it).
  const CHOICE_ROLE = /^(option|menuitem|menuitemradio|menuitemcheckbox|treeitem|combobox|searchbox|textbox)$/;
  function choiceClick(el) {
    if (!el || typeof el.click !== "function") return false;
    const tag = tagOf(el), type = String(el.type || "").toLowerCase();
    const role = String((el.getAttribute && el.getAttribute("role")) || "").toLowerCase();
    const aid = String((el.getAttribute && el.getAttribute("data-automation-id")) || "");
    if (tag === "BUTTON" || tag === "A" || tag === "FORM" || /^(submit|button|image|reset)$/.test(type)) return false;
    if (el.closest && el.closest("button, a[href], [type='submit']")) return false;
    const ok = (tag === "INPUT" && /^(text|search|)$/.test(type)) || CHOICE_ROLE.test(role)
      || /^(promptOption|menuItem|promptLeafNode)$/.test(aid);
    if (!ok) return false;
    el.click();
    return true;
  }
  function boxShown(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect() || {};
    if (!r.width && !r.height) return false;
    try {
      const cs = viewOf(el).getComputedStyle(el);
      if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false;
    } catch (e) { /* no styles */ }
    return true;
  }
  const tagOf = (el) => String((el && el.tagName) || "").toUpperCase();
  const canon = (s) => String(s || "").toLowerCase().replace(/\./g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  function otherCombo(node, el) {
    return qsaSafe(COMBO_SEL, node).some((o) => o !== el && !o.contains(el) && !el.contains(o));
  }
  // The visible control a person clicks (react-select's control box, else the element itself).
  function controlOf(el) {
    let node = el;
    for (let i = 0; i < 4 && node && node.parentElement; i++) {
      node = node.parentElement;
      if (/control/i.test(String(node.className || ""))) return node;
    }
    return el;
  }

  function comboboxes() {
    const out = [];
    for (const el of qsaDeep(COMBO_SEL)) {
      const tag = tagOf(el);
      if (tag === "SELECT" || out.includes(el)) continue;
      if (el.getAttribute("aria-disabled") === "true" || el.disabled) continue;
      if (siteSearch(el)) continue;                        // a typeahead job search, not a question
      // (2026-12-06, Google Careers) the footer's "Select language" list is the site's, never the
      // application's: the same side-widget rule as every native box (extractForm)
      if (sideWidget(el)) continue;
      // ARIA 1.1: a wrapper says role=combobox and holds the real text input. Use the input.
      if (tag !== "INPUT" && tag !== "BUTTON" && qsaSafe("input", el).some((i) => String(i.type || "text") !== "hidden")) continue;
      if (!boxShown(el) && !boxShown(controlOf(el))) continue;
      out.push(el);
    }
    return out;
  }

  // What the widget shows as chosen now ("" = nothing chosen yet).
  function comboValue(el) {
    if (tagOf(el) !== "INPUT") {
      const t = norm(el.textContent);
      return isPlaceholderText(t) ? "" : t;
    }
    let node = el;
    for (let i = 0; i < 5 && node.parentElement; i++) {
      node = node.parentElement;
      if (otherCombo(node, el)) break;
      const v = qsaSafe(VALUE_SEL, node).find((x) => norm(x.textContent));
      if (v) return norm(v.textContent);
      // A select-style box with no chosen value: its search text is NOT an answer (react-select
      // hides the placeholder while you type and drops the text on blur).
      if (qsaSafe("[class*='placeholder'], " + VALUE_BOX_SEL, node).length) return "";
    }
    return el.getAttribute("aria-expanded") === "true" ? "" : norm(el.value);
  }

  // Does this input sit in a select-style control that shows a chosen value (react-select)?
  function hasValueBox(el) {
    let node = el;
    for (let i = 0; i < 5 && node.parentElement; i++) {
      node = node.parentElement;
      if (otherCombo(node, el)) break;
      if (qsaSafe(VALUE_SEL + ", [class*='placeholder'], " + VALUE_BOX_SEL, node).length) return true;
    }
    return false;
  }
  // Workday's prompt box: the text input of a search prompt (School, Field of Study, Skills).
  function isPromptInput(el) {
    return !!(el && tagOf(el) === "INPUT" && el.getAttribute("data-uxi-widget-type") === "selectinput");
  }
  function isWidgetInput(el) {
    return !!(el && el.getAttribute && (el.getAttribute("role") === "combobox"
      || el.getAttribute("data-uxi-widget-type") === "selectinput"));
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
      const n = s.replace(/(?:^|\s+|(?<=[*\u2731]))(?:select one|required)[\s*\u2731.:]*$/i, "");
      if (n === s) break;
      s = n;
    }
    s = s.replace(/^(?:required)\b[\s:*\u2731-]*/i, "");
    return s.replace(/[*\u2731]+/g, "").replace(/\s+/g, " ").trim();
  }
  function widgetLabel(el) {
    // (2026-12-25) a group of Yes/No buttons is named by its question ("this field" in the walk before)
    if (el.getAttribute("data-tailor-widget") === "radio" && !rawLabel(el)) { try { const q = widgetQuestion(el); if (q) return q; } catch (e) { /* no question */ } }
    return cleanLabel(rawLabel(el) || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "");
  }

  // A list ANOTHER combobox names (aria-controls / aria-owns) is that one's, never this one's.
  // Phenom (careers.lamresearch.com) keeps a dropdown open through Escape and blur, so the
  // engine once read the still-open Ethnicity list as Disability's choices (2026-10-30).
  function namedIdsOf(c) {
    const out = [];
    for (const n of [c].concat(qsaSafe("[aria-controls], [aria-owns]", c))) {
      for (const a of ["aria-controls", "aria-owns"]) {
        for (const id of String(n.getAttribute(a) || "").split(/\s+/)) if (id) out.push(id);
      }
    }
    return out;
  }
  function ownedByOther(box, el) {
    const ids = new Set();
    for (let n = box, i = 0; n && n.nodeType === 1 && i < 4; n = n.parentElement, i++) if (n.id) ids.add(n.id);
    if (!ids.size) return false;
    return qsaDeep(COMBO_SEL).some((o) => o !== el && !o.contains(el) && !el.contains(o)
                                         && namedIdsOf(o).some((id) => ids.has(id)));
  }
  // ---- picker popups: a prompt whose list opens in a dialog OVER the page
  // Workday draws some multiselect prompts (Field of Study, Skills) as a modal popup: a title,
  // its own Search box, the list ("Options Expanded") and a Done button. The popup is not inside
  // the control and the control never says aria-expanded, so the engine once opened one, saw no
  // list of its own, reported the dropdown closed and left the dialog over the form; the page
  // view then showed only the dialog, and the modal's focus trap kept the shell from typing the
  // dates (a real Workday form, 2026-11-18: twelve minutes, then parked).
  //
  // The rules, after the first version of this ran on the real page and made the fill hang
  // (it took every dialog-like box on the page for a popup of its own and tried to close each
  // one, on every field and every pass):
  //   * a popup is OURS only when it APPEARED right after the engine's own open of one control
  //     (or the shell's click for that control's search), and it is anchored to that control.
  //     A dialog that was already on the page is never touched, whatever it holds;
  //   * a close is ONE cycle (Done, Escape, a press outside), each step checked and bounded.
  //     A popup that is still there is "stuck": noted in the miss memory for its control,
  //     reported (``left_open``), and never tried again, in this pass or a later one;
  //   * nothing here moves the heartbeat: a close is not progress.
  // A picker popup: a visible dialog (role=dialog, aria-modal, or a popup with a Done button)
  // that holds a list or a search box and at most one box to type in. A dialog holding a form
  // (several boxes, a textarea, a file) is never one, nor is a dropdown's plain list box.
  const POPUP_SEL = "[role='dialog'], [aria-modal='true'], [data-automation-id='popup']";
  const POPUP_PART_SEL = "[role='listbox'], [role='option'], [data-automation-id='promptOption'], "
    + "[data-automation-id='promptLeafNode'], input[data-uxi-widget-type='selectinput'], [data-automation-id='searchBox']";
  const _popupOf = new WeakMap();            // control -> the popup its open brought up
  const _stuck = new WeakSet();              // popups that would not close: never tried again
  let _stuckList = [];                       // the same, to count the ones still showing (at most 8)
  let _passOurs = new Map();                 // popup -> control, claimed during this pass
  let _passCombos = new Set();               // the dropdowns this pass opened
  const STUCK_MEMO = { memo: "popup-stuck" };
  const DONE_RE = /^done$/i;
  const buttonName = (b) => cleanText(b.textContent || b.getAttribute("aria-label") || "");
  function popupButtons(d) {
    return qsaSafe("button, [role='button']", d).filter((b) => boxShown(b) && !b.disabled && !inPopupList(b));
  }
  function isPickerPopup(d) {
    if (!d || !d.isConnected || !boxShown(d)) return false;
    if (!qsaSafe(POPUP_PART_SEL, d).length) return false;
    if (d.getAttribute("role") !== "dialog" && d.getAttribute("aria-modal") !== "true"
        && !popupButtons(d).some((b) => DONE_RE.test(buttonName(b)))) return false;
    if (qsaSafe("textarea, select, input[type='file'], input[type='password']", d).length) return false;
    const typed = qsaSafe("input", d).filter((i) => !/^(hidden|checkbox|radio|button|submit)$/i.test(i.type || "") && !inPopupList(i));
    return typed.length <= 1;
  }
  function pickerPopups() {
    const all = qsaDeep(POPUP_SEL).filter(isPickerPopup);
    return all.filter((d) => !all.some((o) => o !== d && o.contains(d)));      // outermost
  }
  // Claim the popup that appeared since ``before`` (the picker popups showing just before the
  // open) for this control. Exactly one new popup is claimed; none or several is no claim.
  // ``pre``: what was showing just before the open ({pick: picker popups, shown: popup-like
  // containers}). New since then, and not around the control: a picker popup, or a popup-like
  // container holding BOTH a search box and a list (a prompt's popup that is neither role=dialog
  // nor aria-modal). A plain dropdown list box is never claimed here.
  const POPUP_BOX_SEL = POPUP_SEL + ", [data-automation-id='popupContent'], [data-automation-id='promptSearchPopup'], [data-automation-id='wd-popup']";
  const BOX_SEARCH_SEL = "input[data-uxi-widget-type='selectinput'], [data-automation-id='searchBox'], "
    + "[data-automation-id='monikerSearchBox'], input[type='search'], input[placeholder^='Search' i]";
  const BOX_LIST_SEL = "[role='listbox'], [role='option'], [data-automation-id='promptOption'], [data-automation-id='promptLeafNode']";
  function snapshotPopups() {
    return { pick: new Set(pickerPopups()), shown: new Set(qsaDeep(POPUP_BOX_SEL).filter(boxShown)) };
  }
  function claimPopup(el, pre) {
    if (_popupOf.get(el) && !popupGone(_popupOf.get(el))) return _popupOf.get(el);
    const ok = (p) => !p.contains(el) && !_stuck.has(p) && !_passOurs.has(p);
    let fresh = pickerPopups().filter((p) => !pre.pick.has(p) && ok(p));
    if (!fresh.length) {
      fresh = qsaDeep(POPUP_BOX_SEL).filter((p) => boxShown(p) && !pre.shown.has(p) && ok(p)
        && qsaSafe(BOX_SEARCH_SEL, p).some(boxShown) && qsaSafe(BOX_LIST_SEL, p).length > 0
        && !qsaSafe("textarea, select, input[type='file'], input[type='password']", p).length);
      fresh = fresh.filter((d) => !fresh.some((o) => o !== d && o.contains(d)));
    }
    if (fresh.length !== 1) return null;
    _popupOf.set(el, fresh[0]);
    _passOurs.set(fresh[0], el);
    trace(el, "popup-claimed");
    return fresh[0];
  }
  // This control's own popup, while it shows (a stuck one included: its list is still its list).
  // A popup may render late: for LATE_CLAIM_MS after the engine opened the control, one that has
  // appeared since is still claimed for it.
  const LATE_CLAIM_MS = 3000;
  const _openedAt = new WeakMap();
  function ourPopupFor(el) {
    const p = el && _popupOf.get(el);
    if (p) {
      if (!popupGone(p)) return p;
      _popupOf.delete(el);
      return null;                                         // it was closed: nothing new is looked for
    }
    const at = el && _openedAt.get(el);
    if (!at || Date.now() - at > LATE_CLAIM_MS) return null;
    const pre = _preOpen.get(el);
    return pre && pre.pick ? claimPopup(el, pre) : null;
  }
  const popupGone = (p) => !p || !p.isConnected || !boxShown(p);
  // Wait for a popup to go, at most ``ms`` and never past the phase's budget.
  async function waitGone(p, ms) {
    const until = Date.now() + ms;
    while (!popupGone(p) && Date.now() < until && !(_deadline && Date.now() > _deadline)) await sleep(STEP_MS);
    return popupGone(p);
  }
  // The popup's own search box (the one a person types in while it is open).
  function popupSearchBox(pop) {
    const ins = qsaSafe("input", pop).filter((i) => !/^(hidden|checkbox|radio|button|submit)$/i.test(i.type || "") && !inPopupList(i) && boxShown(i));
    return ins[0] || null;
  }
  // Close a picker popup of ours the way a person does, ONE cycle: its Done button, else Escape,
  // else a press on the backdrop outside it; each is checked, and the next is tried only if the
  // popup is still there (at most about 0.9 s in all). Done keeps what was ticked, so it comes
  // first. A popup that stays is marked stuck, noted for its control, and never tried again.
  const POPUP_CLOSE_MS = { done: 400, escape: 250, outside: 250 };
  async function closePopup(pop, el) {
    if (popupGone(pop)) return true;
    if (_stuck.has(pop)) return false;
    const t0 = Date.now();
    const doc = pop.ownerDocument || document;
    const btns = popupButtons(pop);
    const done = btns.find((b) => DONE_RE.test(buttonName(b)))
      || btns.find((b) => /^(?:ok|okay|close)$/i.test(buttonName(b)) || /^close\b/i.test(b.getAttribute("aria-label") || "")
                          || /^close(?:Button)?$/i.test(b.getAttribute("data-automation-id") || ""));
    let how = "";
    if (done) { press(done); if (await waitGone(pop, POPUP_CLOSE_MS.done)) how = "done"; }
    if (!how) {
      const esc = { key: "Escape", code: "Escape", keyCode: 27, which: 27 };
      const at = doc.activeElement && pop.contains(doc.activeElement) ? doc.activeElement : (popupSearchBox(pop) || pop);
      fire(at, "keydown", esc); fire(at, "keyup", esc);
      if (await waitGone(pop, POPUP_CLOSE_MS.escape)) how = "escape";
    }
    if (!how) {
      // the backdrop: the nearest box around the popup that is bigger than it, else the page body
      let back = pop.parentElement;
      const pr = pop.getBoundingClientRect();
      for (let i = 0; back && back !== doc.body && i < 4; i++, back = back.parentElement) {
        const r = back.getBoundingClientRect();
        if (r.width > pr.width + 8 || r.height > pr.height + 8) break;
      }
      press(back || doc.body);
      if (await waitGone(pop, POPUP_CLOSE_MS.outside)) how = "outside";
    }
    trace(el, "popup-" + (how || "still-there"), Date.now() - t0);
    return !!how;
  }
  // The popup stayed through its one close: stuck. Never tried again, and its control is not
  // opened again on this page (the miss memory).
  function giveUpPopup(pop, el) {
    if (_stuck.has(pop)) return;
    _stuck.add(pop);
    if (_stuckList.length < 8) _stuckList.push(pop);
    if (el) noteMiss(el, STUCK_MEMO, true);
    trace(el, "popup-stuck");
  }
  const popupStuckFor = (el) => missedBefore(el, STUCK_MEMO);
  function ourPopupShowing() {
    for (const [p] of _passOurs) if (!popupGone(p)) return true;
    return _stuckList.some((p) => !popupGone(p));
  }
  // A popup of ours that would not close is still over the form: nothing under a modal answers,
  // so no other list is opened (or searched) while it shows.
  const stuckShowing = () => _stuckList.some((p) => !popupGone(p));
  // The picker popups that were showing before this control was last opened: a list inside one
  // of them belongs to that dialog, never to this control.
  const _preOpen = new WeakMap();
  function inEarlierPopup(x, el) {
    const pre = _preOpen.get(el);
    if (!pre) return false;
    for (const p of (pre.pick || pre)) if (p.contains(x) && !p.contains(el) && !popupGone(p)) return true;
    return false;
  }
  // The start of a pass: only bookkeeping. Nothing on the page is touched, and no dialog that is
  // already open is looked at (it is the page's or the person's).
  function passStart() {
    _passOurs = new Map();
    _passCombos = new Set();
  }
  // The end of a pass: nothing the engine opened stays open. Every dropdown this pass opened is
  // closed if it still shows a list, and every popup claimed in this pass gets its one close.
  // Bounded (SWEEP_MS in all). Returns how many popups of ours are still showing: the stuck ones.
  const SWEEP_MS = 1500;
  async function closeOpened() {
    const until = Date.now() + SWEEP_MS;
    for (const el of _passCombos) {
      if (Date.now() > until) break;
      if (!el.isConnected) continue;
      if (el.getAttribute("aria-expanded") === "true" || optionsFor(el).length > 0) {
        try { await closeCombo(el); } catch (e) { /* the sweep below still runs */ }
      }
    }
    for (const el of _passCombos) { if (el.isConnected) ourPopupFor(el); }   // one that rendered late is claimed now
    for (const [p, el] of _passOurs) {
      if (Date.now() > until) break;
      if (popupGone(p) || _stuck.has(p)) continue;
      let ok = false;
      try { ok = await closePopup(p, el); } catch (e) { ok = false; }
      if (!ok && !popupGone(p)) giveUpPopup(p, el);
    }
    _stuckList = _stuckList.filter((p) => !popupGone(p));
    let open = _stuckList.length;
    for (const [p] of _passOurs) if (!popupGone(p) && !_stuck.has(p)) open++;   // the sweep ran out of time
    _passOurs = new Map();
    _passCombos = new Set();
    if (open) trace(null, "left-open-" + open);
    return open;
  }

  // ---- the trace: one line per sub-step, for the shell's SJ_AGENT_DEBUG log. A field is named
  // by its ref (a number the engine gave it), never by its label or value.
  let _traceOn = false;
  let _trace = [];
  function trace(el, step, ms) {
    if (!_traceOn || _trace.length >= 200) return;
    let ref = "";
    try { ref = el ? (el.getAttribute("data-tailor-ref") || "") : ""; } catch (e) { ref = ""; }
    _trace.push((ref ? "field " + ref + " " : "") + step + (ms == null ? "" : " " + Math.round(ms) + "ms"));
  }
  function takeTrace() { const t = _trace; _trace = []; return t; }
  function setTrace(on) { _traceOn = !!on; if (!on) _trace = []; return _traceOn; }

  function listboxFor(el) {
    const near = listboxNear(el);
    if (near && qsaSafe(OPTION_SEL, near).length) return near;
    // the list inside this control's popup dialog (never a list of chosen pills)
    const pop = ourPopupFor(el);
    if (pop) {
      const chosenList = (x) => /\bitems? selected\b/i.test(x.getAttribute("aria-label") || "")
        || !!(x.closest && x.closest("[data-automation-id='selectedItemList']"));
      const lbs = qsaSafe("[role='listbox']", pop).filter((x) => boxShown(x) && !chosenList(x));
      const full = lbs.filter((x) => qsaSafe(OPTION_SEL, x).length);
      if (full.length) return full[full.length - 1];
      if (!near && lbs.length) return lbs[lbs.length - 1];
      if (!near && qsaSafe(OPTION_SEL, pop).length) return pop;     // a popup whose rows have no listbox around them
    }
    return near;
  }
  function listboxNear(el) {
    for (const attr of ["aria-controls", "aria-owns"]) {
      for (const id of String(el.getAttribute(attr) || "").split(/\s+/).filter(Boolean)) {
        const n = byId(el, id); if (n) return n;
      }
    }
    let node = el, near = null;
    // A list of the CHOSEN values (Workday's "items selected" pills) is never an open menu.
    const chosenList = (x) => /\bitems? selected\b/i.test(x.getAttribute("aria-label") || "")
      || !!(x.closest && x.closest("[data-automation-id='selectedItemList'], [data-automation-id='promptSelectionLabel']"));
    const hasOptions = (x) => qsaSafe(OPTION_SEL, x).length > 0;
    for (let i = 0; i < 6 && node.parentElement; i++) {     // react-select: the menu sits beside the control
      node = node.parentElement;
      if (otherCombo(node, el)) break;
      const m = qsaSafe("[role='listbox'], [class*='menu']", node).find((x) => !x.contains(el) && boxShown(x) && !ownedByOther(x, el) && !chosenList(x));
      if (m && hasOptions(m)) return m;
      // Workday's multiselect keeps its chosen pills in a listbox of its own ("items selected");
      // its open list is portalled to <body>, so keep looking (2026-11-16, Uline).
      if (m && !near) near = m;
    }
    // A menu portalled to the end of <body> (Workday, react-select menuPortalTarget): the
    // visible listbox, newest last, never one another control names.
    const lbs = qsaDeep("[role='listbox']").filter((x) => boxShown(x) && !x.contains(el) && !ownedByOther(x, el) && !chosenList(x)
                                                           && !inEarlierPopup(x, el));
    const full = lbs.filter(hasOptions);
    return full.length ? full[full.length - 1] : (near || (lbs.length ? lbs[lbs.length - 1] : null));
  }
  // A press just outside the dropdown, the way a person clicks away (plain mouse events on the
  // parent of the smallest box holding the control and its list, so it stays inside the form and
  // any dialog holding it; no click). For a widget that ignores Escape and blur (Phenom).
  function pressOutside(el) {
    const doc = el.ownerDocument || document;
    const top = (n) => !n || n === doc.body || n === doc.documentElement;
    const lb = listboxFor(el);
    let r = null;
    if (lb) { r = el; while (r && !r.contains(lb)) r = r.parentElement; }
    let t = r && !top(r) && !top(r.parentElement) ? r.parentElement : null;
    if (!t) {
      t = el;
      for (let i = 0; i < 3 && !top(t.parentElement); i++) t = t.parentElement;
      if (t === el) return;
    }
    for (const ty of ["pointerdown", "mousedown", "pointerup", "mouseup"]) fire(t, ty, { button: 0 });
  }
  // A press on a neutral spot away from the widget AND its list: the nearest heading above the
  // control (else the page body), plain mouse events, no click. Workday's multiselect prompts
  // (Field of Study, Skills) draw their list at the end of <body> and ignore Escape and blur;
  // pressOutside's spot is still inside their own box, so the list stayed open (Uline,
  // 2026-11-16). A heading takes no input and opens nothing.
  function pressAway(el) {
    const doc = el.ownerDocument || document;
    const lb = listboxFor(el);
    const mine = (n) => !n || n.contains(el) || el.contains(n) || (lb && (lb.contains(n) || n.contains(lb)))
      || !!(n.closest && n.closest("label, button, a, [role='button'], [role='option'], [role='listbox'], [role='dialog'] [role='combobox']"));
    let spot = null;
    for (const hd of qsaSafe("h1, h2, h3, h4, h5, h6, [role='heading']", doc)) {
      if (mine(hd) || !boxShown(hd)) continue;
      if (precedes(hd, el)) spot = hd;   // above the control
    }
    const dlg = el.closest && el.closest("[role='dialog'], [aria-modal='true']");
    if (dlg && spot && !dlg.contains(spot)) spot = null;          // never press outside a dialog holding the form
    if (!spot) spot = dlg || doc.body;
    if (!spot) return;
    for (const ty of ["pointerdown", "mousedown", "pointerup", "mouseup"]) fire(spot, ty, { button: 0 });
  }
  function optionText(o) { return norm(o.textContent || o.getAttribute("aria-label") || ""); }
  function optionsFor(el) {
    const lb = listboxFor(el);
    if (!lb) return [];
    let opts = qsaSafe(OPTION_SEL, lb).filter(boxShown);
    if (!opts.length) opts = qsaSafe("[class*='option']", lb).filter(boxShown);
    opts = opts.filter((o) => !opts.some((p) => p !== o && o.contains(p)));   // innermost: its click bubbles up
    return opts.filter((o) => o.getAttribute("aria-disabled") !== "true" && optionText(o)
                              && !NOT_AN_OPTION.test(optionText(o)));
  }
  function menuOpen(el) {
    return el.getAttribute("aria-expanded") === "true" || optionsFor(el).length > 0 || ourPopupFor(el) !== null;
  }
  async function openCombo(el) {
    if (popupStuckFor(el) || stuckShowing()) return false;   // a popup would not close before: left alone
    const before = snapshotPopups();
    _preOpen.set(el, before);
    try { if (el.focus) el.focus(); } catch (e) { /* fine */ }
    if (menuOpen(el)) return true;
    const t0 = Date.now();
    _passCombos.add(el);
    const popped = () => !!claimPopup(el, before);
    try { return await openComboSteps(el, popped); }
    finally { trace(el, "open", Date.now() - t0); }
  }
  async function openComboSteps(el, popped) {
    _beat.opens++; _opened.set(el, (_opened.get(el) || 0) + 1); tick();
    _robustUntil = Date.now() + 1500;
    _openedAt.set(el, Date.now());
    fire(el, "pointerdown", { button: 0 }); fire(el, "mousedown", { button: 0 });
    await sleep(STEP_MS);
    if (popped() || menuOpen(el)) return true;
    fire(el, "mouseup", { button: 0 }); fire(el, "click", { button: 0 });
    await sleep(STEP_MS);
    if (popped() || menuOpen(el)) return true;
    fire(el, "keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, which: 40 });
    await sleep(STEP_MS);
    if (popped() || menuOpen(el)) return true;
    // (2026-12-02, U.S. Bank's Workday) a prompt whose list opens only from its OWN search button
    // (promptSearchButton beside monikerSearchBox): looked for inside this field's own box only, never
    // another prompt's on the page (the phone's country code is one too)
    const own = el.closest && el.closest("[data-automation-id^='formField'], [data-automation-id='multiSelectContainer']");
    const btn = own ? ["promptSearchButton", "promptIcon"].map((id) => qsaSafe(`[data-automation-id='${id}']`, own).find((b) => b !== el && boxShown(b))).find(Boolean) : null;
    if (btn) { press(btn); await sleep(STEP_MS * 2); }
    return popped() || menuOpen(el);
  }
  async function closeCombo(el) {
    const open = () => el.getAttribute("aria-expanded") === "true" || optionsFor(el).length > 0;
    // a list that opened as a popup dialog: its Done button (else Escape, else a press outside),
    // first, because nothing under a modal answers a key or a press
    const pop = ourPopupFor(el);
    if (pop) await closePopup(pop, el);                    // one cycle; the control's own ways follow
    if (open()) {
      fire(el, "keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27 });
      await sleep(STEP_MS);
    }
    try { if (el.blur) el.blur(); } catch (e) { /* fine */ }
    if (open()) {                       // ignored Escape and blur: click away, once
      await sleep(STEP_MS);
      if (open()) { pressOutside(el); await sleep(STEP_MS * 2); }
      if (open()) { pressAway(el); await sleep(STEP_MS * 2); }
    }
    if (pop && !popupGone(pop)) { giveUpPopup(pop, el); return false; }   // stuck: reported, never tried again
    if (pop) _openedAt.delete(el);                         // closed: no later popup is looked for
    return !open();
  }

  // ---- matching an option to the value we want
  const SYNONYMS = [
    ["united states", "united states of america", "usa", "us", "america", "u s a", "u s"],
    ["united kingdom", "uk", "great britain", "gb", "england"],
    ["united arab emirates", "uae"],
    ["south korea", "republic of korea", "korea republic of", "korea"],
  ];
  const US_STATES = {al:"alabama",ak:"alaska",az:"arizona",ar:"arkansas",ca:"california",co:"colorado",
    ct:"connecticut",de:"delaware",dc:"district of columbia",fl:"florida",ga:"georgia",hi:"hawaii",id:"idaho",
    il:"illinois",in:"indiana",ia:"iowa",ks:"kansas",ky:"kentucky",la:"louisiana",me:"maine",md:"maryland",
    ma:"massachusetts",mi:"michigan",mn:"minnesota",ms:"mississippi",mo:"missouri",mt:"montana",ne:"nebraska",
    nv:"nevada",nh:"new hampshire",nj:"new jersey",nm:"new mexico",ny:"new york",nc:"north carolina",
    nd:"north dakota",oh:"ohio",ok:"oklahoma",or:"oregon",pa:"pennsylvania",ri:"rhode island",
    sc:"south carolina",sd:"south dakota",tn:"tennessee",tx:"texas",ut:"utah",vt:"vermont",va:"virginia",
    wa:"washington",wv:"west virginia",wi:"wisconsin",wy:"wyoming"};
  function variants(value) {
    const c = canon(value);
    const out = new Set(c ? [c] : []);
    for (const g of SYNONYMS) if (g.includes(c)) g.forEach((x) => out.add(x));
    if (US_STATES[c]) out.add(US_STATES[c]);
    for (const k of Object.keys(US_STATES)) if (US_STATES[k] === c) out.add(k);
    return [...out];
  }
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Words that add nothing to a choice ("Online job board" says what "Job board" says). Any other
  // word an option has beyond the answer's is a qualifier the answer did not give ("College" in
  // "College Job Board"). Mirrored in autoapply/planner.py _NEUTRAL and extension/agent_view.js.
  const NEUTRAL_WORDS = new Set(["a", "an", "the", "and", "or", "s", "job", "jobs", "online", "internet", "web",
    "website", "websites", "site", "sites", "posting", "postings", "general", "etc", "eg", "ie", "degree"]);
  function addsQualifier(value, text) {
    const have = new Set(canon(value).split(" "));
    return canon(text).split(" ").some((w) => w && !have.has(w) && !NEUTRAL_WORDS.has(w));
  }
  // ---- "How did you hear about us?": the choice for a saved answer no choice says the same as.
  // The same rule as autoapply/planner.py (match_option strict, then generic_sources), kept in
  // step by tests/fixtures/heard_about_cases.json: a choice that says the same and adds no
  // qualifier; else, for an answer that is itself a job board or the web, a generic board or
  // "Internet" choice ("Job board", "Job Sites"), the list's catch-all board ("Other Job Board"),
  // "Other", then a general board the list names by its exact name; for any other answer "Other"
  // only. Never a choice that adds a source the person did not give ("College Job Board").
  const gn = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9+#$ ]+/g, " ").replace(/\s+/g, " ").trim();
  const BOARDISH = new Set("job jobs board boards online internet web website websites site sites posting postings search engine".split(" "));
  const GENERIC_BOARD_RE = /^((online|internet|web) )?job (board|site|website|posting)s?( (site|website))?$|^(online|internet|web) (job )?(board|site|posting|search)s?$|^(the )?(internet|online|web|websites?)$/;
  const OTHER_BOARD_RE = /^other ((online|internet|web) )?job (board|site|website|posting)s?$|^((online|internet|web) )?job (board|site|website|posting)s? other$/;
  const GENERIC_OTHER_RE = /^other( source| sources| please specify)?$/;
  const NAMED_BOARDS = ["indeed", "glassdoor", "ziprecruiter", "monster", "careerbuilder", "simplyhired", "dice",
    "handshake", "wellfound", "angellist", "built in", "linkedin", "linkedin jobs"];
  function gnAdds(answer, option) {
    const have = new Set(gn(answer).split(" "));
    return gn(option).split(" ").some((w) => w && !have.has(w) && !NEUTRAL_WORDS.has(w));
  }
  function genericSources(answer, options) {
    const opts = (options || []).map((o) => String(o)).filter((o) => o.trim());
    const words = gn(answer).split(" ").filter(Boolean);
    const boardish = words.length > 0 && words.every((w) => BOARDISH.has(w));
    let out = [];
    if (boardish) {
      out = out.concat(opts.filter((o) => GENERIC_BOARD_RE.test(gn(o))));
      out = out.concat(opts.filter((o) => OTHER_BOARD_RE.test(gn(o))));
    }
    out = out.concat(opts.filter((o) => GENERIC_OTHER_RE.test(gn(o))));
    if (boardish) for (const b of NAMED_BOARDS) out = out.concat(opts.filter((o) => gn(o) === b));
    return [...new Set(out)];
  }
  // The one choice that says the same as the answer (planner.match_option, strict), else null.
  function sameSource(answer, options) {
    const opts = (options || []).map((o) => String(o)).filter((o) => o.trim());
    const a = gn(answer);
    if (!opts.length || !a) return null;
    const eq = opts.find((o) => gn(o) === a);
    if (eq) return eq;
    const pre = opts.filter((o) => gn(o) && (gn(o).startsWith(a) || a.startsWith(gn(o))) && !gnAdds(a, o));
    if (pre.length === 1) return pre[0];
    if (pre.length) return null;
    const aw = a.split(" ");
    const same = opts.filter((o) => { const ow = gn(o).split(" "); return aw.every((w) => ow.includes(w)) && !gnAdds(a, o); });
    return same.length === 1 ? same[0] : null;
  }
  // The choices to try for a how-did-you-hear answer, best first ([] = none: the person is asked).
  function heardChoices(answer, options) {
    if (!gn(answer)) return [];                // (2026-12-11) nothing saved: no choice is anyone's guess
    if (HEARD_OTHER_RE.test(answer)) return otherSources(options);
    const same = sameSource(answer, options);
    if (same) return [same];
    // (2026-12-12, the owner) the SponsorJobs answer (planner.heard_other): no list names
    // SponsorJobs, so "Other", else the job-board or online choice (a category opens its own list)
    return genericSources(answer, options);
  }
  const HEARD_OTHER_RE = /^\W*(others?\b|sponsor ?jobs\b)/i;
  // (2026-12-14) a list's own "Other" row, however it is worded: "Other", "Others", "Other Job
  // Board", "Other (please specify)", and a category's "Job Board - Other" / "Job Board: Other"
  const OTHER_ROW_RE = /^\W*others?\b|[-\u2013\u2014:/(]\s*others?\W*$/i;
  const otherRows = (options) => (options || []).filter((o) => gn(o) && OTHER_ROW_RE.test(String(o)));
  // (2026-12-24, the owner) the choice that says SponsorJobs first; then "Other"; then a job board or
  // online choice; a site-kind choice never names a site, a person or the employer (planner._NAMED_SOURCE)
  const NAMED_SOURCE_RE = /indeed|linked ?in|glassdoor|zip ?recruiter|monster|handshake|\bdice\b|careerbuilder|simply ?hired|\bbuilt ?in\b|wellfound|angel ?list|google|facebook|twitter|instagram|tiktok|refer|recruiter|employee|friend|company|career (site|page)/i;
  const GENERIC_SOURCE_WORDS = new Set(["online", "internet", "web", "website", "websites", "job", "jobs", "board", "boards", "posting",
    "postings", "post", "listing", "listings", "site", "sites", "search", "searches", "engine", "engines", "ad", "ads", "advert",
    "advertisement", "general", "a", "an", "the", "or", "and", "on"]);
  function generalSource(o) {
    const words = String(o || "").toLowerCase().match(/[a-z]+/g) || [];
    return words.length > 0 && !NAMED_SOURCE_RE.test(String(o)) && words.every((w) => GENERIC_SOURCE_WORDS.has(w));
  }
  function otherSources(options) {
    const opts = (options || []).filter((o) => gn(o));
    const sj = opts.filter((o) => /\bsponsor ?jobs\b/i.test(String(o)));
    const other = otherRows(opts).filter((o) => !sj.includes(o));
    const rest = opts.filter((o) => !sj.includes(o) && !other.includes(o));
    const online = rest.filter((o) => /\bjob ?boards?\b|\binternet\b|\bonline\b|\bweb\b/i.test(String(o)));
    const kind = rest.filter((o) => !online.includes(o) && generalSource(o) &&
      /\bjob (sites?|postings?|listings?|search(es)?|ads?|advert)|\bwebsites?\b|\bsearch engines?\b/i.test(String(o)));
    return sj.concat(other, online, kind);
  }
  const isHeardLabel = (label) => answerKeyForLabel(label) === "hear_about_us";

  // Score an option's text for a wanted value: exact > starts with > is a prefix of > contains
  // as whole words > shares the first part ("Chicago" of "Chicago, IL"). Shorter wins a tie.
  // ``strict`` (answerScorer: a saved ANSWER against a list of choices): "contains" counts only
  // when the option's other words add nothing ("Online job board"), never a qualifier the answer
  // did not have ("College Job Board" for "Job board": Phoenix Contact on Greenhouse,
  // 2026-11-05), and the first-part tier only for a value with a comma ("Chicago, IL").
  function valueScorer(value, strict) {
    const vs = variants(value);
    const first = canon(String(value || "").split(",")[0]);
    const rest = String(value || "").split(",").slice(1).map((x) => x.trim()).filter(Boolean);
    return (text) => {
      const t = canon(text);
      if (!t) return 0;
      let s = 0;
      // (2026-12-24, PayPal on Eightfold: "United States" picked "U. S. Virgin Islands (+1)", the
      // shorter of the choices that START with one of its names) a choice that is exactly one of
      // the answer's names beside its dial code ("United States of America (+1)") says the answer
      const td = canon(String(text).replace(/\(?\+\s?\d{1,4}\)?/g, " "));
      if (td && td !== t && vs.includes(td)) s = 95;
      for (const v of vs) {
        if (!v) continue;
        if (t === v) s = Math.max(s, 100);
        else if (new RegExp("^" + reEsc(v) + "\\b").test(t)) s = Math.max(s, 80);
        else if (t.length >= 4 && new RegExp("^" + reEsc(t) + "\\b").test(v)) s = Math.max(s, 70);
        else if (v.length >= 3 && new RegExp("\\b" + reEsc(v) + "\\b").test(t) && !(strict && addsQualifier(v, t))) s = Math.max(s, 60);
      }
      if (!s && first && first.length >= 3 && (!strict || rest.length) && new RegExp("\\b" + reEsc(first) + "\\b").test(t)) {
        s = 40;
        // "Chicago, IL": the state (or country) after the comma breaks a tie between Chicagos.
        for (const part of rest) {
          if (variants(part).some((v) => v.length >= 2 && new RegExp("\\b" + reEsc(v) + "\\b").test(t))) s += 15;
        }
      }
      return s ? s - Math.min(9, t.length / 20) : 0;
    };
  }
  const answerScorer = (value) => valueScorer(value, true);
  function regexScorer(re) {
    return (text) => (re.test(norm(text)) ? 50 - Math.min(9, norm(text).length / 20) : 0);
  }
  function bestOf(opts, score) {
    let best = null;
    for (const o of opts) {
      const s = score(optionText(o));
      if (s > 0 && (!best || s > best.score)) best = { opt: o, score: s };
    }
    return best;
  }
  // Is the widget still fetching its options (react-select's loading indicator, a "Loading..."
  // or "Searching..." notice, aria-busy)? A slow location search must not be read as "no match".
  function loading(el) {
    const lb = listboxFor(el);
    if (lb && (/^(loading|searching)/.test(norm(lb.textContent))
               || qsaSafe("[class*='loading'], [aria-busy='true']", lb).some(boxShown))) return true;
    let node = el;
    for (let i = 0; i < 5 && node.parentElement; i++) {
      node = node.parentElement;
      if (otherCombo(node, el)) break;
      if (qsaSafe("[class*='loading-indicator'], [class*='loadingIndicator'], [aria-busy='true']", node).some(boxShown)) return true;
    }
    return false;
  }
  // The list's own "No options" line (never a "Loading..." one): it has answered, with nothing.
  function emptyNotice(el) {
    const lb = listboxFor(el);
    const t = lb ? norm(lb.textContent) : "";
    return !!t && NOT_AN_OPTION.test(t) && !/^(loading|searching)/.test(t);
  }
  // The best option within ``ms``, else null. ``settle``: stop early once the list has settled
  // with no choice for the value (unchanged for that long and not loading), instead of waiting
  // out ``ms``; a list that shows nothing at all gets EMPTY_SETTLE_MS before it counts as settled.
  async function waitBest(el, score, ms, settle) {
    let until = Date.now() + ms;
    const hard = until + LOADING_MAX_MS;
    let lastN = -1, since = Date.now();
    while (Date.now() < until) {
      const opts = optionsFor(el);
      const best = bestOf(opts, score);
      const busy = loading(el);
      if (best && !busy && (best.score >= 99 || opts.length === lastN)) return best;
      if (busy) until = Math.min(hard, Math.max(until, Date.now() + 300));
      if (opts.length !== lastN || busy) since = Date.now();
      if (!best && !busy && settle && opts.length === lastN) {
        const shown = opts.length > 0 || emptyNotice(el);
        if (Date.now() - since >= (shown ? settle : Math.max(settle, EMPTY_SETTLE_MS))) return null;
      }
      if (over()) break;
      lastN = opts.length;
      await sleep(STEP_MS);
    }
    return bestOf(optionsFor(el), score);
  }
  function sameChoice(v, label) {
    const a = canon(v), b = canon(label);
    return !!a && !!b && (a === b || a.includes(b) || b.includes(a));
  }
  function typeQueries(text, place) {
    const out = [];
    const all = String(text || "").trim();
    // (2026-12-25) a place: the whole address, then street and city, then city and state; never the
    // street alone (LiveRamp's "5035 S East End Ave" brought up "East End, Cayman Islands")
    const qs = place ? [all, place.street && place.cityRaw ? place.street + ", " + place.cityRaw : "",
                        place.cityRaw ? [place.cityRaw, place.regionRaw].filter(Boolean).join(", ") : ""]
                     : [all, all.split(",")[0].trim()];
    for (const q of qs) {
      if (q && !out.includes(q)) out.push(q);
    }
    return out;
  }
  // (2026-12-25, LiveRamp on Ashby: "East End, Cayman Islands" for 5035 S East End Ave, Chicago) an
  // address or location list's choice must name the person's own city: a choice that only shares a
  // street word is another place. {street, city, region, cityRaw, regionRaw} for a place answer
  // (a street address, or a "City, State" answer in an address / location / city box), else null.
  const PLACE_LABEL = /\b(address|location|city|town|residence|reside|located|based|where (do )?you live)\b/i;
  function placeWant(el, want) {
    const text = String((want && want.text) || "").trim();
    if (!text || !want || typeof want.score !== "function") return null;
    const parts = text.split(",").map((x) => x.trim()).filter(Boolean);
    if (parts.length < 2) return null;
    const street = /^\d+[a-z]?\s+\S/i.test(parts[0]);
    if (!street) {
      let lab = "";
      try { lab = rawLabel(el) || el.getAttribute("aria-label") || el.getAttribute("placeholder") || ""; } catch (e) { lab = ""; }
      if (!PLACE_LABEL.test(lab)) return null;
    }
    const cityRaw = street ? parts[1] : parts[0];
    const regionRaw = String((street ? parts[2] : parts[1]) || "").replace(/\b\d{5}(-\d{4})?\b/, "").trim();
    if (!canon(cityRaw) || /\d/.test(cityRaw)) return null;
    return { street: street ? parts[0] : "", city: canon(cityRaw), region: canon(regionRaw), cityRaw, regionRaw };
  }
  function placeOk(optText, place) {
    const c = " " + canon(optText) + " ";
    return c.includes(" " + place.city + " ");
  }

  // Open a combobox, find the best option (typing to filter when the list is long or loads as
  // you type), click it, and verify. Returns {ok, value} or {ok:false, why}.
  async function pickCombo(el, want) {
    if (comboValue(el)) return { ok: false, why: "answered" };
    if (missedBefore(el, want)) { _beat.skipped++; return { ok: false, why: "no-match", skipped: true }; }
    if (popupStuckFor(el) || stuckShowing()) { _beat.skipped++; return { ok: false, why: "popup-stuck", skipped: true }; }
    if (over()) return { ok: false, why: "over-budget" };
    tick();
    const isInput = tagOf(el) === "INPUT";
    const place = placeWant(el, want);
    if (place) { const base = want.score; want = Object.assign({}, want, { score: (t) => (placeOk(t, place) ? base(t) : 0) }); }
    await openCombo(el);
    let best = await waitBest(el, want.score, isInput && want.text ? 400 : WIDGET_WAIT_MS, SETTLE_MS);
    // What the list showed before any typing: kept so the form read does not open it again, and
    // so a miss on a list that had its choices is not tried again.
    const first = optionsFor(el);
    let sawList = first.length > 0;
    if (sawList && !_comboOptions.has(el)) {
      _comboOptions.set(el, first.map((o) => (o.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, MAX_CHOICES));
    }
    if (!best && isInput && want.text) {
      for (const q of typeQueries(want.text, place)) {
        if (over()) break;
        const pop = ourPopupFor(el);
        setNativeValue((pop && popupSearchBox(pop)) || el, q);     // a popup has its own search box
        best = await waitBest(el, want.score, WIDGET_WAIT_MS, TYPED_SETTLE_MS);
        if (best) break;
        // the search answered (results, or its own "No options"): a miss on it stands
        if (!_timedOut && !loading(el) && (optionsFor(el).length > 0 || emptyNotice(el))) sawList = true;
      }
    }
    // (2026-12-31, JPMorgan's Education card) "MBA" in a list of levels is its "Master's Degree"
    if (!best && want.text) best = await degreeRow(el, want.text, isInput);
    // (a Workday prompt takes only a choice of its list: text typed into it is dropped on blur,
    // so it is never an answer, and was once counted as filled on every pass)
    if (!best && isInput && want.freeText && want.text && !hasValueBox(el) && !isPromptInput(el)) {
      // A plain type-ahead text box (an address autocomplete): no list to pick from, so the
      // typed value IS the answer, the way a person would leave it.
      if (canon(el.value) !== canon(want.text)) setNativeValue(el, want.text);
      await closeCombo(el);
      return { ok: canon(el.value) === canon(want.text), value: want.text };
    }
    if (!best) {
      if (isInput && el.value) setNativeValue(el, "");        // leave no stray filter text behind
      const pop = ourPopupFor(el);
      const searchable = !!(pop && popupSearchBox(pop));      // a search popup: the shell can search it for real
      const closed = await closeCombo(el);
      if (_timedOut) return { ok: false, why: "over-budget" };   // cut short: not a miss
      noteMiss(el, want, sawList);
      return { ok: false, why: "no-match", popup: searchable, closed };
    }
    const label = optionText(best.opt);
    try { if (best.opt.scrollIntoView) best.opt.scrollIntoView({ block: "nearest" }); } catch (e) { /* fine */ }
    fire(best.opt, "mouseover"); fire(best.opt, "mousemove");
    press(best.opt);
    await sleep(STEP_MS * 2);
    let v = comboValue(el);
    if (!sameChoice(v, label) && menuOpen(el) && isInput && !ourPopupFor(el)) {
      // A menu that commits on Enter (keyboard pattern). Only while the menu is open, where
      // Enter means "choose the highlighted option", never "send the form".
      fire(el, "keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
      await sleep(STEP_MS * 2);
      v = comboValue(el);
    }
    await closeCombo(el);
    v = comboValue(el);
    if (sameChoice(v, label)) { noteClicked(el, label); return { ok: true, value: label }; }
    noteMiss(el, want, false);                 // tried again once, then left
    return { ok: false, why: "did-not-stick" };
  }

  // ---- the apply agent's own hands on a combobox (2026-11-18) -------------------------------
  // The brain's `type`, `select`, `list_options` and option clicks go through the SAME machinery
  // the fill uses (open, type so the list filters, wait for the results, press the option, read
  // the value back, close), because that is what works on a react-select and a remote typeahead
  // in a pane nobody is looking at: on the first real Greenhouse run real key and pointer events
  // did nothing there ("value differs" four times, an option clicked three times, list_options
  // empty). Unlike the fill's pick this is the brain's own decision, so there is no miss memory,
  // a value already chosen may be replaced, it has its own short budget, and it always says what
  // it saw: what it picked, or the options that were there.
  const AGENT_PICK_MS = 9000;
  const OTHER_RE = /^(other|others|other \(please specify\)|not listed|none of the above|my school is not listed)\b/;
  const QUERY_STOP = new Set(["the", "of", "and", "at", "for", "in", "university", "college", "school", "institute", "state"]);
  function agentOptionTexts(el) {
    return optionsFor(el).map((o) => (o.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean);
  }
  // What to type into a search-as-you-type list: the whole value, the part before a comma, then
  // its first distinctive words (a list of thousands of schools answers "Harlow State", not the
  // full official name), then the first distinctive word alone.
  function agentQueries(text) {
    const out = typeQueries(text);
    const words = String(text || "").split(",")[0].replace(/[^\p{L}\p{N} ]+/gu, " ").split(/\s+/).filter(Boolean);
    const strong = words.filter((w) => w.length >= 3 && !QUERY_STOP.has(w.toLowerCase()));
    for (const q of [words.slice(0, 3).join(" "), words.slice(0, 2).join(" "), strong[0] || ""]) {
      if (q && q.length >= 3 && !out.some((x) => x.toLowerCase() === q.toLowerCase())) out.push(q);
    }
    return out.slice(0, 5);
  }
  async function commitOption(el, opt) {
    const label = optionText(opt);
    try { if (opt.scrollIntoView) opt.scrollIntoView({ block: "nearest" }); } catch (e) { /* fine */ }
    fire(opt, "mouseover"); fire(opt, "mousemove");
    press(opt);
    await sleep(STEP_MS * 2);
    let v = comboValue(el);
    if (!sameChoice(v, label) && menuOpen(el) && tagOf(el) === "INPUT") {
      // A menu that commits on Enter. Only while the menu is open, where Enter means "choose
      // the highlighted option", never "send the form".
      fire(el, "keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
      await sleep(STEP_MS * 2);
    }
    await closeCombo(el);
    v = comboValue(el);
    return sameChoice(v, label) ? (opt.textContent || "").replace(/\s+/g, " ").trim() : "";
  }
  // The level a degree's name says ("MBA", "Master of Science" -> "masters"), else "". Mirrors
  // autoapply/history.py degree_level.
  const DEGREE_LEVELS = [
    ["doctorate", /\b(ph\.?\s?d|doctor(ate)?|d\.?phil|ed\.?d)\b/i],
    ["masters", /\b(master'?s?|m\.?\s?s\.?c?|m\.?\s?a\.?|mba|m\.?eng|mph|mfa|m\.?ed)\b/i],
    ["bachelors", /\b(bachelor'?s?|b\.?\s?s\.?c?|b\.?\s?a\.?|b\.?eng|b\.?tech|undergraduate)\b/i],
    ["associates", /\b(associate'?s?|a\.?\s?a\.?s?)\b/i],
    ["high school", /\b(high school|secondary|ged)\b/i],
  ];
  function degreeLevel(t) {
    const s = String(t || "");
    for (const [lv, re] of DEGREE_LEVELS) if (re.test(s)) return lv;
    return "";
  }
  // The row of an open list that is this degree's (MBA: "Master of Business Administration", else the
  // list's only Master's): the whole list first, then searched by the level's own word. null: none
  async function degreeRow(el, text, isInput) {
    const lv = degreeLevel(text);
    if (!lv) return null;
    for (const q of ["", { doctorate: "Doctor", masters: "Master", bachelors: "Bachelor", associates: "Associate", "high school": "High School" }[lv]]) {
      if (over() || (q && !isInput)) break;
      if (isInput && el.value !== q) { setNativeValue(el, q); await sleep(STEP_MS * 3); if (q) await waitBest(el, () => 0, WIDGET_WAIT_MS, TYPED_SETTLE_MS); }
      const pool = optionsFor(el), of = (x) => degreeLevel(optionText(x)), said = (x) => (x.textContent || "").replace(/\s+/g, " ").trim();
      if (!q && pool.length && !pool.some(of)) return null;               // no list of degrees ("MA" the state)
      const same = pool.filter((x) => of(x) === lv);
      if (same.length === 1 && (q || new Set(pool.map(of).filter(Boolean)).size >= 3)) return { opt: same[0], score: 1 };
      const hit = same.length > 1 ? wdChoose(same.map(said), text) : "";
      if (hit) return { opt: same.find((x) => said(x) === hit), score: 1 };
    }
    return null;
  }
  // {ok:true, value, other?} | {ok:false, why: "no-match"|"no-list"|"did-not-stick"|"over-budget",
  // options: [...up to 12], typed}. ``o.strict``: the saved answer's strict scorer; ``o.other``:
  // when nothing matches, take the list's own "Other" / "Not listed" choice and say so.
  async function agentPick(el, text, o) {
    o = o || {};
    const base = startBudget("agent-pick", AGENT_PICK_MS);
    const isInput = tagOf(el) === "INPUT";
    const score = o.strict ? answerScorer(text) : valueScorer(text);
    let seen = [], typed = "", sawList = false;
    const end = Date.now() + AGENT_PICK_MS;
    const left = (ms) => Math.max(0, Math.min(ms, (_deadline || end) - Date.now(), end - Date.now()));
    try {
      await openCombo(el);
      // (2026-12-01) a "Category > Choice" path from a nested list: level by level
      const parts = splitPath(text);
      if (parts.length >= 2) {
        const r = await pathPick(el, parts, left, await settledOptions(el, left(1200)));
        await closeCombo(el);
        if (r.ok) { _gen++; return { ok: true, value: r.value }; }
        return { ok: false, why: r.why === "did-not-stick" ? "did-not-stick" : "no-match", options: r.options || [], typed };
      }
      let best = await waitBest(el, score, isInput ? 400 : WIDGET_WAIT_MS, SETTLE_MS);
      seen = agentOptionTexts(el); sawList = seen.length > 0;
      const top = optionsFor(el);
      if (best && isCategoryRow(best.opt, top)) {
        // a category is no answer: its choices go back as paths for the next pick
        const name = choiceText(best.opt);
        const leaves = (await openCategory(el, name, listKey(top), left)).map(choiceText);
        await closeCombo(el);
        if (leaves.length) return { ok: false, why: "no-match", category: name, options: leaves.map((l) => name + PATH_SEP + l).slice(0, 12), typed };
        best = null;
      }
      if (!best && categoriesIn(top).length) {
        // nothing on the first list: a choice with those words under one of its categories
        const bestText = (texts) => { let b = null; for (const t of texts) { const sc = score(t); if (sc > 0 && (!b || sc > b.sc)) b = { t, sc }; } return b ? b.t : null; };
        const r = await leafUnder(el, top, bestText, left);
        if (r && r.ok) { await closeCombo(el); _gen++; return { ok: true, value: r.value }; }
        if (r) { await closeCombo(el); return { ok: false, why: r.why, options: seen.slice(0, 12), typed }; }
      }
      if (!best && isInput) {
        for (const q of agentQueries(text)) {
          if (over()) break;
          typed = q;
          setNativeValue(el, q);
          best = await waitBest(el, score, WIDGET_WAIT_MS, TYPED_SETTLE_MS);
          const now = agentOptionTexts(el);
          if (now.length) { seen = now; sawList = true; }
          else if (emptyNotice(el)) sawList = true;
          if (best) break;
        }
      }
      // (2026-12-24, AutoZone on Oracle: "MBA" in a list of degree levels became "Other") a degree
      // named by its title picks the list's choice of the same level (MBA -> Master's), never Other
      if (!best) best = await degreeRow(el, text, isInput);
      let other = false;
      if (!best && o.other) {
        // nothing in the list says it: the list's own "Other", from the unfiltered list first
        if (isInput && el.value) { setNativeValue(el, ""); await sleep(STEP_MS * 3); }
        let pool = optionsFor(el);
        if (!pool.some((x) => OTHER_RE.test(optionText(x))) && isInput) {
          setNativeValue(el, "Other");
          await waitBest(el, () => 0, WIDGET_WAIT_MS, TYPED_SETTLE_MS);
          pool = optionsFor(el);
        }
        const hit = pool.find((x) => OTHER_RE.test(optionText(x)));
        if (hit) { best = { opt: hit, score: 1 }; other = true; }
      }
      if (!best) {
        if (isInput && el.value) setNativeValue(el, "");
        await closeCombo(el);
        if (_timedOut) return { ok: false, why: "over-budget", options: seen.slice(0, 12), typed };
        return { ok: false, why: sawList ? "no-match" : "no-list", options: seen.slice(0, 12), typed };
      }
      const got = await commitOption(el, best.opt);
      if (got) { _gen++; return other ? { ok: true, value: got, other: true } : { ok: true, value: got }; }
      return { ok: false, why: "did-not-stick", options: seen.slice(0, 12), typed };
    } finally { endBudget(base); }
  }
  // Every choice of a closed (or open) combobox: opened, read, closed again. {options, partial}.
  async function agentOptions(el) {
    const base = startBudget("agent-options", 5000);
    try {
      const was = menuOpen(el);
      await openCombo(el);
      let words = [];
      const until = Date.now() + WIDGET_WAIT_MS;
      let lastN = -1;
      while (Date.now() < until) {
        words = agentOptionTexts(el);
        if (!loading(el) && (words.length && words.length === lastN || emptyNotice(el))) break;
        lastN = words.length;
        await sleep(STEP_MS * 2);
      }
      // (2026-12-01) a nested list: every category's choices as "Category > Choice" (within this
      // read's budget), so the brain and the person can name a choice and not a category
      const top = optionsFor(el);
      if (categoriesIn(top).length) {
        const end = Date.now() + 3500;
        const cats = categoriesIn(top).length;
        const paths = await nestedPaths(el, top, (ms) => Math.max(0, Math.min(ms, end - Date.now())), cats);
        words = words.concat(paths);
      }
      if (!was) await closeCombo(el);
      return { options: words.slice(0, 60), partial: words.length > 60 };
    } finally { endBudget(base); }
  }
  // A click on one option of an open list: pressed the way the pick presses it, and read back.
  // null when the option belongs to no combobox this engine knows (the caller clicks it plainly).
  async function agentClickOption(opt) {
    const owner = comboboxes().find((c) => optionsFor(c).some((x) => x === opt || x.contains(opt) || opt.contains(x)));
    if (!owner) return null;
    const hit = optionsFor(owner).find((x) => x === opt || x.contains(opt) || opt.contains(x));
    const got = await commitOption(owner, hit);
    if (got) { _gen++; return { ok: true, value: got }; }
    return { ok: false, why: "did-not-stick" };
  }

  // A how-did-you-hear dropdown: the choice heardChoices names, through a TWO-LEVEL list too.
  // Workday's source prompt lists categories first ("Job Sites"); a click on one opens its own
  // choices ("Job Board: Indeed", ..., "Other Job Board") with a back arrow. A picked choice that
  // does not stick but changes the list is such a category: the pick is made among its choices
  // by the same rule; when they hold nothing acceptable the back arrow returns to the first
  // list for the next candidate ("Other"). Nothing fits: {ok:false, why:"no-match"}, as before
  // (a Workday form, 2026-11-18: "Job board" was refused for ten steps, then asked).
  // Cost (2026-11-18, fills ran past the shell's 40 s cap): the pick runs only for a field whose
  // own label is a how-did-you-hear question, within HEARD_BUDGET_MS in all (and never past the
  // running phase's own budget), gives up after HEARD_OPEN_MS when the list never opens, and
  // always leaves the list closed. It shares the engine's machinery with every other dropdown:
  // a field it could not answer is remembered in the per-control miss memory (missedBefore /
  // noteMiss, keyed "heard:<answer>") so the next fill pass does not open it again, the list it
  // read is kept for the form read, and it reports to the heartbeat.
  const HEARD_TRIES = 3;
  const HEARD_BUDGET_MS = 4000;
  const HEARD_OPEN_MS = 1200;
  const _heardStats = { picks: 0, skipped: 0, ms: 0 };
  const heardStats = () => Object.assign({}, _heardStats);
  const heardWant = (answer) => ({ text: answer, memo: "heard:" + gn(answer) });
  async function settledOptions(el, ms) {
    const until = Date.now() + ms;
    let opts = optionsFor(el), last = -1;
    while (Date.now() < until && (!opts.length || opts.length !== last || loading(el))) {
      if (over()) break;
      last = opts.length; await sleep(STEP_MS); opts = optionsFor(el);
    }
    return opts;
  }
  const choiceText = (o) => String(o.textContent || "").replace(/\s+/g, " ").trim();
  const listKey = (opts) => opts.map(choiceText).join("|");
  const BACK_SEL = "[data-automation-id='backButton'], [data-automation-id='promptBackButton'], "
    + "[data-automation-id='navigationBackButton'], [role='button'][aria-label^='back' i], button[aria-label^='back' i]";
  function backButtonFor(el) {
    const lb = listboxFor(el);
    const all = qsaDeep(BACK_SEL).filter((b) => boxShown(b) && !b.contains(el));
    let node = lb;
    for (let i = 0; node && i < 4; i++, node = node.parentElement) {
      const near = all.find((b) => node.contains(b));
      if (near) return near;
    }
    return all.length ? all[all.length - 1] : null;
  }
  // {ok:true, value} | {ok:false, why}: "answered" (it has a value), "no-list" (the list never
  // opened), "no-match" (no choice fits, or this field already missed this answer: skipped).
  async function pickHeard(el, want) {
    if (comboValue(el)) return { ok: false, why: "answered" };
    const answer = String((want && want.text) || "");
    const memo = heardWant(answer);
    if (missedBefore(el, memo)) { _heardStats.skipped++; _beat.skipped++; return { ok: false, why: "no-match", skipped: true }; }
    if (over()) return { ok: false, why: "over-budget" };       // the phase is out of time: not a miss
    _heardStats.picks++;
    tick();
    // its own 4 s, and never past what the running phase (fillAsync / applyOpsAsync) has left
    const t0 = Date.now(), deadline = _deadline ? Math.min(t0 + HEARD_BUDGET_MS, _deadline) : t0 + HEARD_BUDGET_MS;
    const left = (ms) => Math.max(0, Math.min(ms, deadline - Date.now()));
    let res = { ok: false, why: "no-match" };
    try {
      res = await heardPick(el, answer, left);
    } catch (e) { res = { ok: false, why: "no-match" }; }
    try { await closeCombo(el); } catch (e) { /* fine */ }
    if (!res.ok) {
      if (over()) res = { ok: false, why: "over-budget" };       // cut short by the phase: tried again with time
      else noteMiss(el, memo, res.why !== "no-list");           // a list that showed its choices: the miss stands
    }
    _heardStats.ms += Date.now() - t0;
    return res;
  }
  async function heardPick(el, answer, left) {
    await openCombo(el);
    const top = await settledOptions(el, left(HEARD_OPEN_MS));
    if (!top.length) return { ok: false, why: "no-list" };
    // the list as it opened is kept, so the form read does not open this dropdown again
    if (!_comboOptions.has(el)) _comboOptions.set(el, top.map(choiceText).filter(Boolean).slice(0, MAX_CHOICES));
    // a "Category > Choice" path the plan chose from the form read: straight to it
    const parts = splitPath(answer);
    if (parts.length >= 2) return pathPick(el, parts, left, top);
    const topKey = listKey(top);
    const hit = (o) => {
      try { if (o.scrollIntoView) o.scrollIntoView({ block: "nearest" }); } catch (e) { /* fine */ }
      fire(o, "mouseover"); fire(o, "mousemove"); press(o);
    };
    const stuck = async (o, ms) => {
      const label = optionText(o), until = Date.now() + ms;
      while (Date.now() < until) {
        if (sameChoice(comboValue(el), label)) return true;
        await sleep(STEP_MS);
      }
      return sameChoice(comboValue(el), label);
    };
    for (const c of heardChoices(answer, top.map(choiceText)).slice(0, HEARD_TRIES)) {
      if (!left(1)) break;                                   // out of time: leave it
      let opts = optionsFor(el);
      if (listKey(opts) !== topKey) { await openCombo(el); opts = await settledOptions(el, left(600)); }
      const o = opts.find((x) => choiceText(x) === c);
      if (!o || listKey(opts) !== topKey) continue;
      hit(o);
      let leaves = null;
      const label = optionText(o), until = Date.now() + left(1200);
      while (Date.now() < until) {
        await sleep(STEP_MS);
        if (sameChoice(comboValue(el), label)) return { ok: true, value: c };
        const now = optionsFor(el);
        if (now.length && listKey(now) !== topKey) { leaves = await settledOptions(el, left(400)); break; }
      }
      if (!leaves || !leaves.length) continue;
      // A category: its own choices, by the same rule.
      // (2026-12-12) none says it: the category's own "Other" (found in SponsorJobs). Only its
      // Other: the board-like rows otherSources also names are sources the person never gave
      // ("College Job Board", "Job Board: Indeed"; 2026-12-14, a category's board taken for
      // "Other"); with none, back to the first list for its "Other".
      const texts = leaves.map(choiceText);
      const pick = (HEARD_OTHER_RE.test(answer) ? sameSource(answer, texts) : heardChoices(answer, texts)[0]) || otherRows(texts)[0];
      const lo = pick ? leaves.find((x) => choiceText(x) === pick) : null;
      if (lo) {
        hit(lo);
        if (await stuck(lo, left(800)) || promptPicked(el) > 0) { _pickPath.set(el, { cat: c, leaf: pick }); return { ok: true, value: pick }; }
      }
      const back = backButtonFor(el);
      if (back) {
        press(back);
        for (let i = 0; i < 20 && left(1) && listKey(optionsFor(el)) !== topKey; i++) await sleep(STEP_MS);
      } else await closeCombo(el);
    }
    // (2026-12-01) nothing on the first list says it, and the list has categories: the choice
    // that says the same (the person's "LinkedIn") under one of them
    if (left(1) && categoriesIn(top).length) {
      const r = await leafUnder(el, top, (texts) => sameSource(answer, texts), left);
      if (r) return r;
    }
    return { ok: false, why: "no-match" };
  }

  // ---- Nested lists (2026-12-01, an NVIDIA application on Workday) ----------------------------
  // "How Did You Hear About Us?" opened on categories (Associations, Event/Conference, Job Board,
  // ...), each with a ">" chevron. A click on one replaces the list with its own choices, and only
  // one of THOSE is a value: the category alone leaves "0 items selected" and the required error.
  // The agent pressed "Job Board" again and again ("the box does not show it") and the run went
  // round in a loop. A category row is told apart from a choice by what the page shows (no
  // promptLeafNode or tick box, and a chevron, aria-haspopup, or choice rows beside it). The plan
  // sees "Category > Choice" paths (read lazily: at most two categories, the likeliest first);
  // a path, or a choice's own name, is found under its category. Every wait is bounded by the
  // caller's ``left`` (its own budget and the running phase's).
  const PATH_SEP = " > ";
  const splitPath = (t) => String(t || "").split(/\s+>\s+/).map((x) => x.trim()).filter(Boolean);
  const LEAF_SEL = "[data-automation-id='promptLeafNode'], input[type='checkbox'], input[type='radio']";
  const rowOfOption = (o) => (o.closest && o.closest("[role='option'], [data-automation-id='menuItem']")) || o;
  const isLeafRow = (o) => !!(o.closest && o.closest("[data-automation-id='promptLeafNode']")) || qsaSafe(LEAF_SEL, rowOfOption(o)).length > 0;
  function isCategoryRow(o, all) {
    if (isLeafRow(o)) return false;
    const row = rowOfOption(o);
    const hp = String(row.getAttribute("aria-haspopup") || o.getAttribute("aria-haspopup") || "").toLowerCase();
    if (hp && hp !== "false") return true;
    if (qsaSafe("[class*='chevron-right'], [data-automation-id*='chevronRight' i]", row).length) return true;
    return !!(all && all.some((x) => x !== o && isLeafRow(x)));
  }
  const categoriesIn = (opts) => opts.filter((o) => isCategoryRow(o, opts));
  const _nested = new WeakMap();             // control -> Map(category -> its choices' words)
  // (2026-12-02) the last pick under a category, per control ({cat, leaf}): the read-back knows a
  // "1 item selected, Other" pill is the answer "Job Boards" (its Other)
  const _pickPath = new WeakMap();
  // (2026-12-11, Greenhouse's phone Country at Nasdaq and Braze) The words of the option the app
  // itself clicked on a list, per control. A list may show less than the option said once chosen
  // (react-select's "United States +1" shows as a flag and "+1"): the read-back takes the shown
  // text as that pick when the clicked words hold it and say the planned answer.
  const _clicked = new WeakMap();
  function noteClicked(el, label) { if (el && label) _clicked.set(el, String(label)); }
  function shownIn(shown, clicked) {
    const a = canon(shown), b = canon(clicked);
    if (!a || !b) return false;
    if (a === b || (" " + b + " ").includes(" " + a + " ")) return true;
    const code = (t) => (/\+\s?(\d{1,4})\b/.exec(String(t)) || [])[1] || "";
    return !!code(shown) && code(shown) === code(clicked) && !canon(String(shown).replace(/\(?\+\s?\d{1,4}\)?/g, " "));
  }
  // the same choice in other words: case, marks and a plural "s" aside ("Job board" / "Job Boards")
  const sameLoose = (a, b) => {
    const k = (t) => gn(t).split(" ").map((w) => w.replace(/s$/, "")).join(" ");
    return !!gn(a) && k(a) === k(b);
  };
  function nestedSeen(el) { let m = _nested.get(el); if (!m) { m = new Map(); _nested.set(el, m); } return m; }
  // What the shell knows of the person's answers, for the form read's choice of categories to
  // read (the plan decides the answer; this only orders what is read first).
  let _hints = {};
  function setHints(h) { _hints = Object.assign({}, h || {}); return true; }
  // ``_innerClick``: the second way presses a row's own words (Workday's promptOption) instead
  let _innerClick = false;
  function clickRow(o) {
    try { if (o.scrollIntoView) o.scrollIntoView({ block: "nearest" }); } catch (e) { /* fine */ }
    const t = _innerClick ? (qsaSafe("[data-automation-id='promptOption']", o)[0] || o) : o;
    fire(t, "mouseover"); fire(t, "mousemove"); press(t);
  }
  async function stuckOn(el, o, ms) {
    const label = optionText(o), had = promptPicked(el), until = Date.now() + ms;
    const took = () => sameChoice(comboValue(el), label) || chosenPills(el).some((p) => sameChoice(p, label)) || promptPicked(el) > had;
    while (Date.now() < until) { if (took()) { noteClicked(el, label); return true; } await sleep(STEP_MS); }
    const ok = took();
    if (ok) noteClicked(el, label);
    return ok;
  }
  // The list back on its first level: the header's back control, else closed and opened again.
  async function backToTop(el, topKey, left) {
    if (listKey(optionsFor(el)) === topKey) return true;
    const back = backButtonFor(el);
    if (back) {
      press(back);
      for (let i = 0; i < 20 && left(1) && listKey(optionsFor(el)) !== topKey; i++) await sleep(STEP_MS);
      if (listKey(optionsFor(el)) === topKey) return true;
    }
    if (!left(1)) return false;
    await closeCombo(el);
    await openCombo(el);
    return listKey(await settledOptions(el, left(600))) === topKey;
  }
  // A category's own choices, clicked open and read ([] when the click opened nothing new).
  async function openCategory(el, name, topKey, left) {
    const o = optionsFor(el).find((x) => choiceText(x) === name);
    if (!o || !left(1)) return [];
    clickRow(o);
    const until = Date.now() + left(1200);
    while (Date.now() < until) {
      await sleep(STEP_MS);
      const now = optionsFor(el);
      if (now.length && listKey(now) !== topKey) {
        const leaves = await settledOptions(el, left(400));
        nestedSeen(el).set(name, leaves.map(choiceText).filter(Boolean).slice(0, MAX_CHOICES));
        return leaves;
      }
    }
    return [];
  }
  // A path ["Job Board", "LinkedIn"], level by level, on the open list ``top``. {ok, value} |
  // {ok:false, why, options}.
  async function pathPick(el, parts, left, top) {
    let opts = top && top.length ? top : await settledOptions(el, left(HEARD_OPEN_MS));
    const heard = isHeardLabel(widgetLabel(el));
    let cat = "";
    for (let i = 0; i < parts.length; i++) {
      const want = parts[i];
      // (2026-12-02) only a choice that SAYS the same (a wrong pick is never left on the form)
      let o = opts.find((x) => sameLoose(choiceText(x), want)) || null;
      if (!o && i === parts.length - 1 && heard) {
        // the board the job came from is not listed under the category: its own "Other"
        // (U.S. Bank's Job Boards -> LinkedIn, Indeed, ..., Other; SponsorJobs is never listed)
        const g = heardChoices("Job board", opts.map(choiceText))[0];
        o = g ? opts.find((x) => choiceText(x) === g) : null;
      }
      if (!o) return { ok: false, why: "no-match", options: opts.map(choiceText).slice(0, 12) };
      if (i === parts.length - 1) {
        clickRow(o);
        if (await stuckOn(el, o, left(1000))) { if (cat) _pickPath.set(el, { cat, leaf: choiceText(o) }); return { ok: true, value: choiceText(o) }; }
        return { ok: false, why: "did-not-stick", options: opts.map(choiceText).slice(0, 12) };
      }
      const before = promptPicked(el);
      const leaves = await openCategory(el, choiceText(o), listKey(opts), left);
      if (!leaves.length) {
        // no second level came up: the category itself is the answer when the field took it
        if (promptPicked(el) > before || sameLoose(comboValue(el), choiceText(o))) return { ok: true, value: choiceText(o) };
        return { ok: false, why: "no-match", options: opts.map(choiceText).slice(0, 12) };
      }
      cat = choiceText(o);
      opts = leaves;
    }
    return { ok: false, why: "no-match" };
  }
  // The choice ``match(texts)`` names, under one of the categories of the first list ``top``:
  // the categories already read that hold it first, then the others in the list's order, each
  // left by its back control. {ok, value, path} | {ok:false, why} | null (not under any).
  async function leafUnder(el, top, match, left) {
    const topKey = listKey(top);
    const cats = categoriesIn(top).map(choiceText);
    const seen = nestedSeen(el);
    const order = cats.filter((c) => seen.has(c) && match(seen.get(c))).concat(cats.filter((c) => !seen.has(c)));
    for (const c of order) {
      if (!left(1)) break;
      if (!(await backToTop(el, topKey, left))) break;
      const leaves = await openCategory(el, c, topKey, left);
      const pick = leaves.length ? match(leaves.map(choiceText)) : null;
      const lo = pick ? leaves.find((x) => choiceText(x) === pick) : null;
      if (lo) {
        clickRow(lo);
        if (await stuckOn(el, lo, left(1000))) { _pickPath.set(el, { cat: c, leaf: pick }); return { ok: true, value: pick, path: c + PATH_SEP + pick }; }
        return { ok: false, why: "did-not-stick" };
      }
    }
    await backToTop(el, topKey, left).catch(() => false);
    return null;
  }
  // The form read's choices for a nested list (the plan's options): the first list as it shows,
  // plus "Category > Choice" for at most ``max`` categories. Which ones: for a how-did-you-hear
  // question, the category its saved answer (else the plan's default, "Job board") points to and
  // the one that holds the saved answer (looked for in at most six reads); else the first ones. [] when the list has no categories.
  async function nestedPaths(el, top, left, max) {
    const cats = categoriesIn(top).map(choiceText);
    if (!cats.length) return [];
    const topKey = listKey(top);
    const heard = isHeardLabel(widgetLabel(el));
    const hint = heard ? String(_hints.hear_about_us || "").trim() : "";
    // with nothing saved, the plan's own default for this question (autoapply/commonsense.py
    // HEARD_DEFAULT) points to the category read first
    const lead = hint || (heard ? "Job board" : "");
    const order = [...new Set((lead ? heardChoices(lead, cats) : []).concat(cats))];
    const seen = nestedSeen(el);
    const plain = top.filter((x) => !isCategoryRow(x, top)).map(choiceText);
    let found = !hint || !!sameSource(hint, plain);
    let kept = [], reads = 0;
    for (const c of order) {
      if (kept.length >= max && found) break;
      let leaves = seen.get(c);
      if (!leaves) {
        if (reads >= 6 || !left(1) || !(await backToTop(el, topKey, left))) break;
        reads++;
        leaves = (await openCategory(el, c, topKey, left)).map(choiceText);
      }
      if (!leaves.length) continue;
      const holds = !!hint && !found && !!sameSource(hint, leaves);
      if (holds) { found = true; kept = [[c, leaves]].concat(kept).slice(0, max); }
      else if (kept.length < max) kept.push([c, leaves]);
    }
    await backToTop(el, topKey, left).catch(() => false);
    const out = [];
    for (const [c, leaves] of kept) for (const l of leaves) out.push(c + PATH_SEP + l);
    return out;
  }

  // ---- (2026-12-02, the owner) The second and last way to answer a list ----------------------
  // A field gets at most two tries on a page, each a DIFFERENT method, inside about 10 s, and the
  // retry is quiet (nothing is emptied, nothing flashes): then it is the person's. The first way is
  // the plan's op (applyOpsAsync: clicks through the list, a nested list level by level). This is
  // the second (shell-electron/guided.js calls it only after the first did not take):
  //   * a list with a search box (Workday's prompt): the choice's own words typed into the search
  //     and Enter, then the matching choice from the flat results it lists;
  //   * else the keyboard: the list opened, the arrow keys down to the choice, Enter; a group on
  //     the way is opened with the right arrow.
  // Whatever it typed into a search box is taken out again when the pick did not take, so nothing
  // is left behind. A box that holds an answer is never touched. {ok, how, value} | {ok:false, why}
  async function pickAnotherWay(ref, text, opts) {
    const el = elByRef(ref);
    if (!el) return { ok: false, why: "gone" };
    // (2026-12-02, U.S. Bank: the list ways opened a radio group by clicking its FIRST option, "Yes")
    // a radio group or a box: its own way, never a list's
    if (isTickBox(el) && !groupOf(ref).length) return boxAnotherWay(ref, text);
    if (groupOf(ref).length || (tagOf(el) === "INPUT" && /^(radio|checkbox)$/i.test(el.type || ""))) return radioAnotherWay(ref, text, opts);
    if (!isWidgetInput(el) && el.getAttribute("role") !== "combobox" && !el.getAttribute("data-tailor-widget")) return { ok: false, why: "not-a-list" };
    if (refHolds(ref)) return { ok: true, how: "held" };
    const words = String(text == null ? "" : text).trim();
    if (!words) return { ok: false, why: "no-answer" };
    const budget = Math.max(500, Math.min(Number((opts && opts.budgetMs) || 4000), 6000));
    const end = Date.now() + budget;
    const left = (ms) => Math.max(0, Math.min(ms, end - Date.now()));
    const parts = splitPath(words);
    const leaf = parts.length >= 2 ? parts[parts.length - 1] : words;
    let r = { ok: false, why: "no-match" };
    try {
      if (parts.length >= 2 || isHeardLabel(widgetLabel(el))) {
        // (2026-12-02, U.S. Bank) a list of categories: never its search (the words "job board"
        // matched a SECOND-level board, Career Builder): the category clicked by its own words,
        // then the choice under it
        _innerClick = true;
        try {
          await openCombo(el);
          const top = await settledOptions(el, left(1500));
          // a category alone: it, then its own choice by common sense ("" = its Other), or just it
          // when nothing opens under it
          r = top.length ? await pathPick(el, parts.length >= 2 ? parts : [words, ""], left, top) : { ok: false, why: "no-list" };
        } finally { _innerClick = false; }
      } else {
        const box = searchBoxOf(el);
        if (box) r = await searchPick(el, box, leaf, left);
        if (!r.ok && left(1) && !refHolds(ref)) r = await keyPick(el, parts.length >= 2 ? parts : [words], left);
      }
    } catch (e) { r = { ok: false, why: "error" }; }
    try { await closeCombo(el); } catch (e) { /* fine */ }
    if (r.ok || refHolds(ref)) { markFilled(controlOf(el)); return Object.assign({ how: "keys" }, r, { ok: true }); }
    return r;
  }
  // A tick box's second way: pressed the way a person's pointer presses it (its label, else the box
  // itself), then read back. Only ever ticked for a yes; never un-ticked.
  async function boxAnotherWay(ref, text) {
    const el = elByRef(ref);
    if (!el) return { ok: false, why: "gone" };
    if (!AFFIRM_RE.test(String(text || "").trim())) return { ok: readAnswer(ref) === "", how: "left" };
    if (readAnswer(ref) === "Yes") return { ok: true, how: "held" };
    if (preferredBox(el, "")) return { ok: false, why: "never-ticked" };
    const lab = tagOf(el) === "INPUT" ? ((el.id && labelFor(el)) || (el.closest && el.closest("label")) || null) : null;
    press(lab || el);
    for (let i = 0; i < 10 && readAnswer(ref) !== "Yes"; i++) await sleep(STEP_MS);
    if (readAnswer(ref) !== "Yes" && !lab) {
      try { if (el.focus) el.focus(); } catch (e) { /* fine */ }
      fire(el, "keydown", { key: " ", code: "Space", keyCode: 32, which: 32 }); fire(el, "keyup", { key: " ", code: "Space", keyCode: 32, which: 32 });
      await sleep(STEP_MS * 2);
    }
    if (readAnswer(ref) === "Yes") { markFilled(el); return { ok: true, how: "label" }; }
    return { ok: false, why: "did-not-stick" };
  }
  // A radio group's options (native ones by the form read's tag, ARIA ones too).
  function groupOf(ref) { return qsaDeep(`[data-tailor-group="${CSS.escape(String(ref))}"]`); }
  const radioWords = (r) => (tagOf(r) === "INPUT" ? radioOptionText(r) : rawText(r));
  const radioOn = (r) => (tagOf(r) === "INPUT" ? !!r.checked : isOn(r));
  // A radio group's second way: the option that SAYS the answer, by its own label (a person's
  // click on the words), then the keyboard (Space on it). Never another option.
  async function radioAnotherWay(ref, text, o) {
    const radios = groupOf(ref);
    const el = elByRef(ref);
    const all = radios.length ? radios : [el];
    const r = all.find((x) => sameLoose(radioWords(x), text));
    if (!r) return { ok: false, why: "no-match" };
    const lab = (r.id && labelFor(r)) || (r.closest && r.closest("label")) || null;
    // read back after the page has redrawn (a site that keeps the answer in its own state puts its
    // own choice back a moment later): the option meant, and no other
    const holds = async () => { await sleep(STEP_MS * 2); return radioOn(r) && !all.some((x) => x !== r && radioOn(x)); };
    if (lab) { fire(lab, "mouseover"); press(lab); }
    else press(r);
    let ok = await holds();
    if (!ok && !all.some((x) => x !== r && radioOn(x))) {
      try { if (r.focus) r.focus(); } catch (e) { /* fine */ }
      fire(r, "keydown", { key: " ", code: "Space", keyCode: 32, which: 32 });
      fire(r, "keyup", { key: " ", code: "Space", keyCode: 32, which: 32 });
      ok = await holds();
    }
    if (ok) { markFilled(r); return { ok: true, how: "label", value: radioWords(r) }; }
    return { ok: false, why: "did-not-stick" };
  }

  // ---- (2026-12-02, U.S. Bank: the walk left "Yes" on "previously worked here" while its log said
  // "took") The READ-BACK: what the field holds NOW, as the person sees it, compared with what was
  // meant. A try counts only when they say the same; a wrong answer is undone, never left.
  // The field's answer now: a radio group's chosen option, a list's chosen pill(s) or shown choice,
  // a select's chosen words, a box's text ("" when it holds none).
  // A tick box: a native checkbox, or an ARIA one (role checkbox / switch).
  function isTickBox(el) {
    if (!el) return false;
    if (tagOf(el) === "INPUT") return /^checkbox$/i.test(el.type || "");
    return /^(checkbox|switch)$/i.test(el.getAttribute("role") || "") || el.getAttribute("data-tailor-widget") === "checkbox";
  }
  const AFFIRM_RE = /^(yes|true|1|checked|on)$/i;
  function readAnswer(ref) {
    const el = elByRef(ref);
    if (!el) return "";
    const g = groupOf(ref);
    if (g.length) { const on = g.find(radioOn); return on ? radioWords(on) : ""; }
    if (tagOf(el) === "INPUT" && /^radio$/i.test(el.type || "")) return el.checked ? radioOptionText(el) : "";
    if (tagOf(el) === "INPUT" && /^checkbox$/i.test(el.type || "")) return el.checked ? "Yes" : "";
    // an ARIA tick box or switch: ticked or not (never its label's words, which read as "answered")
    if (isTickBox(el)) return el.getAttribute("aria-checked") === "true" ? "Yes" : "";
    if (tagOf(el) === "SELECT") {
      const o = el.options[el.selectedIndex];
      return o && o.value !== "" && !isPlaceholderText(o.text) ? cleanText(o.text || "") : "";
    }
    if (isWidgetInput(el) || el.getAttribute("role") === "combobox" || el.getAttribute("data-tailor-widget")) {
      const pills = chosenPills(el);
      if (pills.length) return pills.join(", ");
      return shownChoice(el) || (el.getAttribute("aria-expanded") === "true" ? "" : comboValue(el)) || "";
    }
    return String(el.value || "").trim();
  }
  // (2026-12-02, U.S. Bank: "united states of america" was called wrong for "United States", and
  // the correct phone code was cleared) The same answer in other words: case, spacing and marks
  // aside; one inside the other; a country's names (US = USA = United States of America); a dial
  // code's forms (+1 = "United States of America (+1)"); a state's name or code (IL = Illinois);
  // a phone number's formatting ((630) 205-1184 = 6302051184).
  function sameMeaning(a, b) {
    const x = canon(a), y = canon(b);
    if (!x || !y) return false;
    if (x === y || sameLoose(a, b)) return true;
    const tx = x.split(" "), ty = y.split(" ");
    const within = (p, q) => p.length && p.every((w) => q.includes(w));
    if (within(tx, ty) || within(ty, tx)) return true;
    const vx = variants(a), vy = variants(b);
    if (vx.some((v) => vy.includes(v))) return true;
    // a country beside its dial code: "United States of America (+1)" holds "United States"
    const plain = (t) => canon(String(t).replace(/\(?\+\d{1,4}\)?/g, " "));
    if (plain(a) && plain(b) && (plain(a) !== x || plain(b) !== y) && sameMeaning(plain(a), plain(b))) return true;
    // the same dial code says the same answer only where one side is the code alone: "United States
    // of America (+1)" is not "U. S. Virgin Islands (+1)" (2026-12-24, PayPal on Eightfold)
    const code = (t) => (/\+\s?(\d{1,4})\b/.exec(String(t)) || [])[1] || "";
    if (code(a) && code(a) === code(b) && (!plain(a) || !plain(b))) return true;
    const dx = String(a).replace(/\D+/g, ""), dy = String(b).replace(/\D+/g, "");
    if (dx.length >= 7 && dy.length >= 7 && (dx.endsWith(dy) || dy.endsWith(dx))) return true;
    return false;
  }
  // {ok, actual}: does the field hold the answer meant? A list's pick under a category ("Job
  // Boards" -> its "Other") is that answer; a path ("Job Boards > Other") is its last part. A box's
  // text the site formatted (a phone's dashes) is the same text.
  function answerMatches(ref, intended) {
    const el = elByRef(ref);
    const actual = readAnswer(ref);
    const want = String(intended == null ? "" : intended).trim();
    // a tick box: ticked for a yes, left unticked for anything else
    if (isTickBox(el)) return { ok: AFFIRM_RE.test(want) ? actual === "Yes" : actual === "", actual };
    if (!actual || !want) return { ok: false, actual };
    const parts = splitPath(want);
    const leaf = parts.length >= 2 ? parts[parts.length - 1] : want;
    const pills = actual.split(/,\s*/);
    const one = (a) => sameMeaning(a, want) || sameMeaning(a, leaf);
    let ok = pills.some(one) || one(actual);
    if (!ok && el && actual) {
      // (2026-12-11) the list shows less than the option the app clicked ("+1" for "United States
      // +1"): the clicked words hold what it shows and say the answer meant
      const c = _clicked.get(el);
      if (c && pills.concat([actual]).some((a) => shownIn(a, c)) && (sameMeaning(c, want) || sameMeaning(c, leaf))) ok = true;
    }
    if (!ok && el && parts.length < 2) {
      // the category alone was meant: the choice the engine picked under it is that answer
      const p = _pickPath.get(el);
      if (p && pills.some((a) => sameLoose(a, p.leaf)) && (sameLoose(p.cat, parts[0] || want) || sameLoose(p.cat, want))) ok = true;
    }
    if (!ok && el && !el.getAttribute("data-tailor-widget") && tagOf(el) !== "SELECT" && !groupOf(ref).length && !/^(radio|checkbox)$/i.test(el.type || "")) {
      const digits = (t) => String(t).replace(/\D+/g, "");
      ok = (digits(want).length >= 7 && digits(actual) === digits(want)) || gn(actual) === gn(want);
    }
    // (2026-12-25, LiveRamp) a place that is not the person's city is never their answer, whatever
    // words it shares with the street ("East End, Cayman Islands" for 5035 S East End Ave, Chicago)
    if (ok && el) {
      const pl = placeWant(el, { text: want, score: () => 0 });
      if (pl && !placeOk(actual, pl)) ok = false;
    }
    return { ok, actual };
  }
  // (2026-12-02: "63020511" passed for 6302051184) A TEXT box holds the answer only when it holds
  // ALL of it: the same text (case, spacing and marks aside), or for a number the same digits.
  function textMatches(ref, text) {
    const el = elByRef(ref);
    if (!el || !("value" in el)) return false;
    // a date segment (Workday's month / year spin box): the same number ("3" is "03")
    if (el.getAttribute("role") === "spinbutton" || /dateSection/i.test(el.getAttribute("data-automation-id") || "")) {
      const d = spinDigits(el), w = String(text == null ? "" : text).replace(/\D+/g, "");
      return !!d && !!w && Number(d) === Number(w);
    }
    const have = String(el.value || ""), want = String(text == null ? "" : text);
    if (!have.trim() || !want.trim()) return false;
    if (have.trim() === want.trim() || gn(have) === gn(want)) return true;
    const dh = have.replace(/\D+/g, ""), dw = want.replace(/\D+/g, "");
    // (2026-12-13, Walmart: ZIP "60615" showed as "6 0 6 1 5" and was cleared as wrong) a number
    // the box only spaced or punctuated is the same number: the same digits, nothing else between
    const numberOnly = (t) => /^[\d\s().+\-\/]+$/.test(t.trim());
    if (dw && dh === dw && numberOnly(have) && numberOnly(want)) return true;
    const mostly = (t, d) => d.length >= 7 && d.length >= t.replace(/\s+/g, "").length * 0.6;
    return mostly(want, dw) && (dh === dw || (dh.length > dw.length && dh.endsWith(dw) && dh.length - dw.length <= 3));
  }
  // What the read-back of a text box saw, for the walk's log: {ok, found, have, want, holds, accepted}
  // (``have`` is never a password's)
  function textCheck(ref, text, ignoreMarks) {
    const el = elByRef(ref);
    if (!el) return { ok: false, found: false, why: "the box is gone (drawn anew, not found again)" };
    const pw = tagOf(el) === "INPUT" && /^password$/i.test(el.type || "");
    const have = pw ? "(hidden)" : String(el.value != null ? el.value : "").slice(0, 80);
    const holds = textMatches(ref, text);
    const accepted = ignoreMarks ? true : siteAccepts(ref);
    let why = "";
    if (!holds) why = "it holds something else";
    else if (!accepted) why = el.getAttribute("aria-invalid") === "true" ? "the site marks it invalid" : "an error is tied to it";
    return { ok: holds && accepted, found: true, have, want: pw ? "(hidden)" : String(text == null ? "" : text).slice(0, 80), holds, accepted, why };
  }
  // The box's whole value set at once (the second way for a text box, and how a cut typing is
  // never left half done); ``text`` "" empties it.
  function setText(ref, text) {
    const el = elByRef(ref);
    if (!el || !("value" in el) || /^(SELECT)$/.test(tagOf(el))) return false;
    try { el.focus({ preventScroll: true }); } catch (e) { /* fine */ }
    try { heardSet(el, String(text == null ? "" : text), String(text == null ? "" : text)); leaveBox(el); } catch (e) { return false; }
    if (text) markFilled(el);
    return String(el.value || "") === String(text == null ? "" : text) || textMatches(ref, text);
  }
  // A wrong answer the app set is undone: the meant one picked when the page offers it, else the
  // field emptied (a list's pill removed with its own delete, a select back to its blank, a radio
  // group cleared, a box emptied). {state: "fixed" | "cleared" | "stuck", actual}
  async function undoAnswer(ref, intended) {
    const el = elByRef(ref);
    if (!el) return { state: "stuck", actual: "" };
    if (isTickBox(el)) return { state: answerMatches(ref, intended).ok ? "fixed" : "stuck", actual: readAnswer(ref) };   // never un-ticked here
    const g = groupOf(ref);
    if (g.length || (tagOf(el) === "INPUT" && /^radio$/i.test(el.type || ""))) {
      const fix = await radioAnotherWay(ref, intended);
      if (fix.ok && answerMatches(ref, intended).ok) return { state: "fixed", actual: readAnswer(ref) };
      for (const r of (g.length ? g : [el])) {
        if (!radioOn(r)) continue;
        if (tagOf(r) === "INPUT") {
          try { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "checked").set.call(r, false); } catch (e) { /* fine */ }
          r.dispatchEvent(new Event("input", { bubbles: true })); r.dispatchEvent(new Event("change", { bubbles: true }));
        } else { r.setAttribute("aria-checked", "false"); }
      }
      await sleep(STEP_MS * 2);
      const now = readAnswer(ref);
      return { state: now ? "stuck" : "cleared", actual: now };
    }
    if (tagOf(el) === "SELECT") {
      const blank = [...el.options].findIndex((o) => o.value === "" || isPlaceholderText(o.text));
      if (blank >= 0) { el.selectedIndex = blank; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }
      const now = readAnswer(ref);
      return { state: now ? "stuck" : "cleared", actual: now };
    }
    if (isWidgetInput(el) || el.getAttribute("role") === "combobox" || el.getAttribute("data-tailor-widget")) {
      // each chosen pill that is not the answer goes with its own delete control, in this field only
      const own = (el.closest && el.closest("[data-automation-id^='formField'], [data-automation-id='multiSelectContainer']")) || el.parentElement;
      for (const pill of qsaSafe("[data-automation-id='selectedItem']", own)) {
        if (answerMatches(ref, intended).ok) break;
        const del = qsaSafe("[data-automation-id='DELETE_charm'], [aria-label='Delete' i], [aria-label^='remove' i]", pill.closest("li") || pill)[0];
        if (del) { press(del); await sleep(STEP_MS * 2); }
      }
      const now = readAnswer(ref);
      return { state: answerMatches(ref, intended).ok ? "fixed" : now ? "stuck" : "cleared", actual: now };
    }
    try { setNativeValue(el, ""); } catch (e) { /* fine */ }
    const now = readAnswer(ref);
    return { state: now ? "stuck" : "cleared", actual: now };
  }

  // (2026-12-02, U.S. Bank: the work-authorization select held a wrong "Yes"; the correction was
  // announced but nothing changed: the engine's own pick leaves a list that holds a value alone)
  // A choice that holds a WRONG answer is set to the right one: the option that says it, chosen the
  // way a person changes it (a list opened and its option pressed; a select's own value; a radio's
  // option by its words), then read back. {ok, actual}
  async function correctChoice(ref, text, opts) {
    const el = elByRef(ref);
    if (!el) return { ok: false, actual: "" };
    const want = String(text == null ? "" : text).trim();
    const budget = Math.max(800, Math.min(Number((opts && opts.budgetMs) || 5000), 8000));
    const end = Date.now() + budget;
    const left = (ms) => Math.max(0, Math.min(ms, end - Date.now()));
    try {
      if (groupOf(ref).length || (tagOf(el) === "INPUT" && /^radio$/i.test(el.type || ""))) {
        await radioAnotherWay(ref, want);
      } else if (tagOf(el) === "SELECT") {
        const o = [...el.options].find((x) => sameLoose(x.text || x.value, want) || sameMeaning(x.text || "", want) && !isPlaceholderText(x.text));
        if (o) { el.value = o.value; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }
      } else {
        await openCombo(el);
        const list = await settledOptions(el, left(1500));
        const parts = splitPath(want);
        if (parts.length >= 2) await pathPick(el, parts, left, list);
        else {
          const o = list.find((x) => sameLoose(choiceText(x), want)) || null;
          if (o) { clickRow(o); await stuckOn(el, o, left(1200)); }
        }
        await closeCombo(el);
      }
    } catch (e) { /* read back below */ }
    await sleep(STEP_MS * 2);
    const m = answerMatches(ref, want);
    if (m.ok) markFilled(controlOf(el) || el);
    return m;
  }
  // The box a list searches with: the control itself when it is a text box, else one inside it.
  function searchBoxOf(el) {
    const ok = (b) => b && tagOf(b) === "INPUT" && /^(text|search|)$/i.test(b.type || "") && !b.readOnly && !b.disabled;
    if (ok(el)) return el;
    const wrap = (el.closest && el.closest("[data-automation-id='multiSelectContainer'], [data-uxi-widget-type='multiselect']")) || el;
    return qsaSafe("input", wrap).find(ok) || null;
  }
  const keyInit = (key, code, kc) => ({ key, code, keyCode: kc, which: kc });
  function pressKey(t, key, code, kc) { fire(t, "keydown", keyInit(key, code, kc)); fire(t, "keyup", keyInit(key, code, kc)); }
  async function searchPick(el, box, words, left) {
    const had = String(box.value || "");
    try { box.focus({ preventScroll: true }); } catch (e) { /* fine */ }
    setNativeValue(box, words);
    pressKey(box, "Enter", "Enter", 13);
    const opts = (await settledOptions(el, left(1500))).filter((o, i, all) => !isCategoryRow(o, all));
    // only a choice that says the same: a near one is a wrong answer (2026-12-02)
    const o = opts.find((x) => sameLoose(choiceText(x), words)) || null;
    // took: a choice the control shows as picked; the search words in the box are NOT an answer
    const label = o ? optionText(o) : "", picked0 = promptPicked(el), pills0 = chosenPills(el).length;
    const took = () => promptPicked(el) > picked0 || chosenPills(el).length > pills0
      || (shownChoice(el) && sameChoice(shownChoice(el), label) && gn(box.value) !== gn(words));
    const wait = async (ms) => { const until = Date.now() + ms; while (Date.now() < until) { if (took()) return true; await sleep(STEP_MS); } return took(); };
    let ok = false;
    if (o && left(1)) {
      clickRow(o);
      ok = await wait(left(1000));
      if (!ok && left(1)) { pressKey(o, "Enter", "Enter", 13); ok = await wait(left(600)); }
    }
    // the search words never stay behind in the box
    if (!ok && String(box.value || "") === words) { try { setNativeValue(box, had); } catch (e) { /* fine */ } }
    return ok ? { ok: true, how: "search", value: choiceText(o) } : { ok: false, why: o ? "did-not-stick" : "no-match" };
  }
  async function keyPick(el, parts, left) {
    await openCombo(el);
    let opts = await settledOptions(el, left(1200));
    for (let i = 0; i < parts.length; i++) {
      const want = parts[i];
      const k = opts.findIndex((x) => sameLoose(choiceText(x), want));
      if (k < 0 || !left(1)) return { ok: false, why: "no-match" };
      const o = opts[k];
      try { el.focus({ preventScroll: true }); } catch (e) { /* fine */ }
      for (let j = 0; j <= k; j++) { pressKey(el, "ArrowDown", "ArrowDown", 40); await sleep(20); }
      try { if (o.scrollIntoView) o.scrollIntoView({ block: "nearest" }); } catch (e) { /* fine */ }
      if (i < parts.length - 1) {
        const key = listKey(opts);
        pressKey(el, "ArrowRight", "ArrowRight", 39); pressKey(o, "ArrowRight", "ArrowRight", 39);
        const until = Date.now() + left(1200);
        while (Date.now() < until && listKey(optionsFor(el)) === key) await sleep(STEP_MS);
        if (listKey(optionsFor(el)) === key) return { ok: false, why: "no-match" };
        opts = await settledOptions(el, left(400));
        continue;
      }
      pressKey(el, "Enter", "Enter", 13);
      if (await stuckOn(el, o, left(800))) return { ok: true, how: "keys", value: choiceText(o) };
      pressKey(o, "Enter", "Enter", 13);
      if (await stuckOn(el, o, left(600))) return { ok: true, how: "keys", value: choiceText(o) };
      return { ok: false, why: "did-not-stick" };
    }
    return { ok: false, why: "no-match" };
  }

  // ---- (2026-12-02, the owner) The form's own sections, for the Orb's trail ------------------
  // "Contact details: 6 filled ✓", "Work history…": the walk says what it is doing a SECTION at a
  // time, never a field at a time. A field's section is the heading (or a fieldset's legend) that
  // comes before it on the page, at the level that groups the fields best: a heading over one
  // question only (a question set as a heading) is not a section. {ref: name}; "" when the page
  // has none (the trail then says "Page N", or the Workday step's name, pageName()).
  const SECTION_LEVELS = ["legend, h2, [role='heading'][aria-level='2']", "h3, [role='heading'][aria-level='3']", "h4, h5, [role='heading'][aria-level='4']"];
  function sectionWords(t) {
    let s = cleanText(String(t || "")).replace(/\s*\*\s*$/, "").replace(/\(optional\)/i, "").trim();
    const w = s.split(/\s+/).filter(Boolean);
    let cut = false;
    if (w.length > 5) { s = w.slice(0, 5).join(" "); cut = true; }
    if (s.length > 40) { s = s.slice(0, 40); s = s.slice(0, Math.max(10, s.lastIndexOf(" "))); cut = true; }
    return cut ? s.replace(/[\s,;:.-]+$/, "") + "\u2026" : s;
  }
  // (2026-12-02, U.S. Bank's Workday: the walk named a section after the job's title) A heading
  // that names the PAGE or the posting (the job's title in the header, the document's title) is no
  // section of the form.
  function postingHeading(h) {
    if (h.closest && h.closest("header, [role='banner'], nav, [data-automation-id*='jobPosting' i], [data-automation-id*='Header' i]:not([data-automation-id*='section' i])")) return true;
    const words = gn(h.textContent || "");
    const title = gn(document.title || "");
    return words.split(" ").length >= 3 && !!title && title.includes(words);
  }
  // the smallest box around a heading that holds the field, at most a few levels up: a section
  // heading sits WITH its fields; a page title far above them does not
  function nearField(h, e) {
    let n = h.parentElement;
    for (let i = 0; n && i < 4; i++, n = n.parentElement) if (n.contains(e)) return true;
    return false;
  }
  // (2026-12-03, Amazon: the trail said "Work EligibilityProgress will be…") a heading's own words as
  // the person sees them: its rendered text (innerText keeps the line breaks between its blocks),
  // its first line only; textContent glued a note under the heading onto its name
  function headText(h) {
    let t = "";
    try { t = typeof h.innerText === "string" && h.innerText.trim() ? h.innerText : ""; } catch (e) { t = ""; }
    if (!t) {
      // no layout (a hidden or detached node): the text of its blocks, one per line
      const parts = [];
      const walk = (n) => {
        for (const c of n.childNodes || []) {
          if (c.nodeType === 3) parts.push(c.nodeValue);
          else if (c.nodeType === 1) {
            const block = /^(DIV|P|BR|LI|UL|OL|SECTION|H[1-6]|SPAN)$/.test(tagOf(c)) && tagOf(c) !== "SPAN";
            if (block) parts.push("\n");
            walk(c);
            if (block) parts.push("\n");
          }
        }
      };
      walk(h);
      t = parts.join("");
    }
    return (String(t).split(/\n+/).map((x) => x.replace(/\s+/g, " ").trim()).find(Boolean)) || "";
  }
  function formSections(refs) {
    const els = (refs || []).map((r) => [r, elByRef(r)]).filter(([, e]) => e);
    if (!els.length) return {};
    const labels = new Map(els.map(([r, e]) => [r, gn(rawLabel(e) || widgetLabel(e) || "")]));
    let best = null;
    for (const sel of SECTION_LEVELS) {
      const heads = qsaDeep(sel).filter((h) => boxShown(h) && sectionWords(headText(h)) && !postingHeading(h));
      if (!heads.length) continue;
      const of = {};
      const count = new Map();
      for (const [r, e] of els) {
        let name = "";
        for (const h of heads) {
          if (h.contains(e)) continue;
          // a fieldset's legend covers its own fields only; a heading, what follows it
          if (tagOf(h) === "LEGEND" && !(h.parentElement && h.parentElement.contains(e))) continue;
          if ((h.compareDocumentPosition(e) & 4) && nearField(h, e)) name = sectionWords(headText(h));
        }
        // a heading that is the field's own question is not a section
        if (name && gn(name) && labels.get(r) && labels.get(r).startsWith(gn(name))) name = "";
        of[r] = name;
        if (name) count.set(name, (count.get(name) || 0) + 1);
      }
      const named = [...count.values()];
      if (!named.length) continue;
      // one heading over every field is the page's (or the posting's) name, never a section: the
      // trail then says the Workday step's name, else "Page N"
      if (named.length === 1 && !heads.some((h) => tagOf(h) === "LEGEND" && sectionWords(headText(h)) === [...count.keys()][0])) continue;
      const avg = named.reduce((a, b) => a + b, 0) / named.length;
      const score = { of, n: named.length, avg, covered: named.reduce((a, b) => a + b, 0) };
      if (avg >= 2 && named.length <= 8 && (!best || score.covered > best.covered || (score.covered === best.covered && score.n > best.n))) best = score;
    }
    return best ? best.of : {};
  }
  // A progress bar step's words without its place: Workday's "current step 1 of 5My Information"
  // (the screen-reader text runs into the name) is "My Information".
  function stepName(t) {
    return String(t || "").replace(/\s+/g, " ").trim()
      .replace(/^(current\s*step|completed\s*step|step)?\s*\d+\s*(of|\/)\s*\d+\s*/i, "")
      .replace(/^(current\s*step|completed\s*step)\s*/i, "").trim();
  }
  // The page's own name: a Workday application's step ("My Information"), else "".
  function pageName() {
    const s = qsaDeep("[data-automation-id='progressBarActiveStep'] [data-automation-id='progressBarStepLabel'], [data-automation-id='progressBarActiveStep']")
      .map((n) => sectionWords(stepName(n.textContent))).find(Boolean);
    return s || "";
  }
  // The form's step number from its progress bar ("current step 3 of 6"), else 0.
  function stepNumber() {
    for (const n of qsaDeep("[data-automation-id='progressBarActiveStep'], [aria-current='step']")) {
      const m = String(n.textContent || "").replace(/\s+/g, " ").match(/(?:current\s*)?step\s*(\d+)\s*(?:of|\/)\s*\d+/i);
      if (m) return Number(m[1]) || 0;
    }
    return 0;
  }

  // ---- (2026-12-03) Workday's prompts and select buttons, the deterministic way ------------------
  // The shell drives these with real clicks (main.js fillWorkdayPrompt); the page only reads and
  // points. Live DOM (Tyson Foods, read only): the field's input carries data-uxi-multiselect-id,
  // and every row of ITS list carries the same id (the phone code's list never mixes in). A row is
  // [role=option][data-automation-id=menuItem] > promptLeafNode > promptOption[data-automation-label].
  // A CATEGORY row says data-uxi-multiselectlistitem-hassidecharm="true" / -type="2", draws a chevron
  // and has no radio, though it is ALSO a promptLeafNode marked "not checked" like an answer (the
  // trap). A LEAF row: hassidecharm="false", type="1", input[type=radio][data-automation-id=radioBtn].
  // A long level is drawn a window at a time (aria-setsize 16, 9 rows drawn): scrolled and merged.
  function wdField(ref) {
    const el = elByRef(ref);
    if (!el) return null;
    const box = el.closest("[data-automation-id^='formField']") || el.closest("[data-automation-id='multiSelectContainer']") || el.parentElement;
    const btn = tagOf(el) === "BUTTON" && /listbox/i.test(el.getAttribute("aria-haspopup") || "") ? el
      : (box ? qsaSafe("button[aria-haspopup='listbox']", box).find(boxShown) : null) || null;
    const ms = el.closest("[data-automation-id='multiSelectContainer'], [data-uxi-widget-type='multiselect']") || (box ? qsaSafe("[data-automation-id='multiSelectContainer'], [data-uxi-widget-type='multiselect']", box)[0] : null);
    const input = (box ? qsaSafe("input[data-uxi-widget-type='selectinput'], input[data-automation-id='monikerSearchBox'], input[data-automation-id='searchBox']", box) : []).find(boxShown)
      || (tagOf(el) === "INPUT" && isWidgetInput(el) ? el : null);
    const msid = (input && input.getAttribute("data-uxi-multiselect-id")) || (el.getAttribute && el.getAttribute("data-uxi-multiselect-id")) || (ms && ms.id) || "";
    if (!msid && !btn) return null;
    const ids = new Set([msid, ms && ms.id].filter(Boolean));
    return { el, box, btn: msid ? null : btn, ms, input, msid, ids, kind: msid ? "prompt" : "button" };
  }
  // The rows of the field's own list: every element carrying its multiselect id, as its option row
  // (never the field's input or its chosen pills).
  function wdOwnRows(f) {
    const out = [];
    for (const id of f.ids) {
      for (const n of qsaDeep(`[data-uxi-multiselect-id='${CSS.escape(id)}']`)) {
        if (n === f.input || n === f.el || (f.box && f.box.contains(n))) continue;
        if (n.closest && n.closest("[data-automation-id='selectedItemList']")) continue;
        const o = n.getAttribute("role") === "option" ? n : (n.closest && n.closest("[role='option']"));
        if (o && !out.includes(o)) out.push(o);
      }
    }
    return out;
  }
  // wholly inside the window (no scroll needed to press it)
  const wdInView = (n) => { const r = n.getBoundingClientRect(); return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth && r.width > 0; };
  const wdCenter = (n) => { const r = n.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: r.width, h: r.height }; };
  // The field: is it a Workday prompt or select button, where to press to open it, and whether
  // another list is open on the page. {ok, kind, x, y, alt, others, label}
  function wdInfo(ref) {
    const f = wdField(ref);
    if (!f) return { ok: false };
    const open = f.kind === "prompt" ? (f.input || f.el) : f.btn;
    // brought into view at once (a smooth scroll would still be moving when the shell presses)
    if (!wdInView(open)) { try { open.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); } catch (e) { /* fine */ } }
    const at = wdCenter(open);
    const altEl = f.box ? ["promptSearchButton", "promptIcon"].map((id) => qsaSafe(`[data-automation-id='${id}']`, f.box).find(boxShown)).find(Boolean) : null;
    const searchEl = f.box ? qsaSafe("[data-automation-id='promptSearchButton']", f.box).find(boxShown) : null;
    const others = wdLists().filter((l) => !wdMine(f, l)).length;
    return { ok: true, kind: f.kind, x: at.x, y: at.y, alt: altEl ? wdCenter(altEl) : null, search: searchEl ? wdCenter(searchEl) : null,
             searchable: !!(f.kind === "prompt" && f.input), others, label: widgetLabel(f.el) || boxLabel(f.el) || "" };
  }
  // Every list open on the page now (Workday's popups, any listbox drawn on screen).
  // (2026-12-03, Gartner's State list, live: the pill lists of other fields, How did you hear and
  // the phone's country code, are role=listbox too, and were read as the State's choices) A field's
  // chosen pills are never a list of choices.
  function pillList(b) {
    return !!(b && ((b.closest && b.closest("[data-automation-id='selectedItemList'], [data-automation-id='multiSelectContainer']"))
      || b.getAttribute("data-automation-id") === "selectedItemList" || /\bitems? selected\b/i.test(b.getAttribute("aria-label") || "")));
  }
  function wdLists() {
    return qsaDeep("[data-automation-widget='wd-popup'], [role='listbox']").filter((b) => boxShown(b) && !pillList(b)
      && qsaSafe("[role='option']", b).some((o) => !pillList(o)) && !(b.parentElement && b.parentElement.closest("[data-automation-widget='wd-popup']")));
  }
  // A select button's OWN list: the element its aria-controls (aria-owns) names, open now, its
  // innermost list of choices. null when the button names none (then: the one list its press opened).
  function wdButtonList(f) {
    const ids = String((f.btn && (f.btn.getAttribute("aria-controls") || f.btn.getAttribute("aria-owns"))) || "").split(/\s+/).filter(Boolean);
    for (const id of ids) {
      let el = null;
      try { el = document.getElementById(id) || qsaDeep("#" + CSS.escape(id))[0] || null; } catch (e) { el = null; }
      if (!el || !boxShown(el) || pillList(el)) continue;
      const inner = el.getAttribute("role") === "listbox" ? el : qsaSafe("[role='listbox']", el).find((x) => boxShown(x) && !pillList(x));
      const lb = inner || el;
      if (qsaSafe("[role='option']", lb).length) return lb;
    }
    return null;
  }
  // Is this open list the field's own? (its rows carry the field's multiselect id, the popup says it
  // is tied to it, or the select button names it)
  function wdMine(f, list) {
    if (f.msid) {
      if (f.ids.has(list.getAttribute("data-associated-widget") || "")) return true;
      const tagged = qsaSafe("[data-uxi-multiselect-id]", list);
      if (tagged.some((o) => f.ids.has(o.getAttribute("data-uxi-multiselect-id")))) return true;
      // a list that names no field at all: the field's only when it is the one new list since
      // the shell's press on it
      const named = list.getAttribute("data-associated-widget") || tagged.length;
      return !named && !!(_wdMark && _wdMark.ref === f.ref && !_wdMark.seen.has(list));
    }
    const own = wdButtonList(f);
    if (own) return list === own || list.contains(own);
    if (String((f.btn && (f.btn.getAttribute("aria-controls") || f.btn.getAttribute("aria-owns"))) || "").trim()) return false;   // its own list is not open
    return !!(f.btn && _wdMark && _wdMark.ref === f.ref && !_wdMark.seen.has(list));
  }
  // Before the shell's click on a select button: the lists already open (the one the click opens
  // is the field's when the button names none).
  let _wdMark = null;
  function wdMark(ref) { _wdMark = { ref, seen: new WeakSet(wdLists()) }; return true; }
  // This field's open list as it is drawn now: {ok, rows: [{label, cat, pos, x, y, w, h}], setsize,
  // back, key, title}. ok false when the field's list is not open (or two lists claim it).
  // (2026-12-03, Capital One: "Cape Coast" showed "No matches found / No Items." and was read as "the
  // whole list came back") the field's list says it has nothing for the search
  const NO_ITEMS = /^(no items|no matches( found)?|no results( found)?|nothing found)\.?$/i;
  function wdNoItems(ref) {
    const f = wdField(ref);
    if (!f) return false;
    const pops = wdLists().filter((l) => wdMine(f, l));
    const scopes = pops.length ? pops.map((l) => l.closest("[data-automation-widget='wd-popup'], [data-automation-id='popup']") || l.parentElement || l) : qsaDeep("[data-automation-widget='wd-popup'], [data-automation-id='popup'], [role='listbox']");
    for (const sc of scopes) {
      if (!sc) continue;
      if (qsaSafe("[data-automation-id='noItems']", sc).some(boxShown)) return true;
      if (qsaSafe("div, span, p, li", sc).some((e) => boxShown(e) && NO_ITEMS.test(cleanText(e.textContent || "")))) return true;
    }
    return false;
  }
  function wdRows(ref) {
    const f = wdField(ref);
    if (!f) return { ok: false, why: "no field" };
    f.ref = ref;
    const mine = wdLists().filter((l) => wdMine(f, l));
    let rows;
    if (f.msid) {
      rows = wdOwnRows(f).filter(boxShown);
      if (!rows.length && mine.length === 1) rows = qsaSafe("[role='option']", mine[0]).filter(boxShown);
    } else {
      // a select button: ONLY the list its aria-controls names (else the one its press opened)
      const own = wdButtonList(f);
      if (own) rows = qsaSafe("[role='option']", own).filter(boxShown);
      else {
        if (mine.length !== 1) return { ok: false, why: mine.length ? "two lists" : "no list" };
        rows = qsaSafe("[role='option']", mine[0]).filter(boxShown);
      }
    }
    rows = rows.filter((o) => !pillList(o) && !rows.some((p) => p !== o && o.contains(p)));
    if (!rows.length) return { ok: false, why: "no list" };
    const list = mine[0] || rows[0].closest("[data-automation-id='activeListContainer'], [role='listbox']") || rows[0].parentElement;
    const out = rows.map((o) => {
      const label = wdRowLabel(o);
      const side = o.getAttribute("data-uxi-multiselectlistitem-hassidecharm"), type = o.getAttribute("data-uxi-multiselectlistitem-type");
      const tick = qsaSafe("input[type='radio'], input[type='checkbox'], [data-automation-id='radioBtn']", o).length > 0;
      const chevron = qsaSafe("[class*='chevron-right'], [data-automation-id*='chevronRight' i]", o).length > 0 || /listbox|menu|true/i.test(o.getAttribute("aria-haspopup") || "");
      const cat = side === "true" || type === "2" || (side == null && type == null && chevron && !tick);
      const c = wdCenter(o);
      return { label, cat, pos: Number(o.getAttribute("aria-posinset")) || 0, x: c.x, y: c.y, w: c.w, h: c.h };
    }).filter((r) => r.label);
    const setsize = Math.max(0, ...rows.map((o) => Number(o.getAttribute("aria-setsize")) || 0));
    const pop = rows[0].closest("[data-automation-widget='wd-popup']") || list;
    const back = pop ? qsaSafe(BACK_SEL, pop).find(boxShown) : null;
    const title = pop ? cleanText((qsaSafe("[data-automation-id='promptTitle']", pop)[0] || {}).textContent || "") : "";
    return { ok: true, rows: out, setsize, back: back ? wdCenter(back) : null, key: out.map((r) => r.label).join("|"), title };
  }
  // A row's own words: its promptOption's label, else its text.
  function wdRowLabel(o) {
    const opt = qsaSafe("[data-automation-id='promptOption']", o)[0];
    return cleanText((opt && opt.getAttribute("data-automation-label")) || (opt && opt.textContent) || o.textContent || "");
  }
  // A long list drawn a window at a time: scrolled on (``top``: back to its start).
  function wdScroll(ref, top) {
    const f = wdField(ref);
    if (!f) return { ok: false };
    f.ref = ref;
    const rows = f.msid ? wdOwnRows(f).filter(boxShown) : qsaSafe("[role='option']", wdButtonList(f) || wdLists().filter((l) => wdMine(f, l))[0] || document.createElement("i")).filter(boxShown);
    let sc = rows[0] ? rows[0].parentElement : null;
    while (sc && sc !== document.body && !(sc.scrollHeight > sc.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
    if (!sc || sc === document.body) return { ok: true, atEnd: true };
    const was = sc.scrollTop;
    sc.scrollTop = top ? 0 : sc.scrollTop + Math.max(20, sc.clientHeight * 0.8);
    try { sc.dispatchEvent(new Event("scroll", { bubbles: true })); } catch (e) { /* fine */ }
    return { ok: true, atEnd: !top && sc.scrollTop === was };
  }
  // (2026-12-14, C.H. Robinson's "How Did You Hear About Us?", live) A category's level longer than
  // the walk reads a scroll at a time (its "Job Board" held more boards than that, and its "Other"
  // sat far past the rows drawn first): read whole here in the page, a window at a time, each step
  // waiting only until the rows are drawn anew, within ``ms``; the list left back at its top.
  // {ok, rows: [{label, cat, pos}], setsize, complete}
  async function wdScanLevel(ref, ms) {
    const until = Date.now() + Math.max(300, Number(ms) || 3000);
    const first = wdRows(ref);
    if (!first || !first.ok) return { ok: false };
    const seen = new Map();
    const take = (r) => { for (const x of (r && r.ok ? r.rows : [])) if (!seen.has(x.label)) seen.set(x.label, { label: x.label, cat: x.cat, pos: x.pos }); };
    const setsize = first.setsize;
    const drawnAnew = async (before) => {
      for (let w = 0; w < 12; w++) { await plainSleep(25); const n = wdRows(ref); if (n && n.ok && n.key !== before) return n; }
      return wdRows(ref);
    };
    take(first);
    wdScroll(ref, true);
    await plainSleep(40);
    take(wdRows(ref));
    let complete = false;
    for (let k = 0; k < 400 && Date.now() < until; k++) {
      if (setsize && seen.size >= setsize) { complete = true; break; }
      const key = (wdRows(ref) || {}).key;
      const st = wdScroll(ref);
      if (!st || st.atEnd) { complete = true; break; }
      take(await drawnAnew(key));
    }
    wdScroll(ref, true);
    const rows = [...seen.values()].sort((a, b) => (a.pos || 0) - (b.pos || 0));
    return { ok: true, rows, setsize, complete: complete || (!!setsize && rows.length >= setsize) };
  }
  // A row of the field's own level not drawn now (a long level draws a window of it): the level
  // scrolled from its top until it is, within ``ms``. {ok} when it is drawn.
  async function wdReveal(ref, label, ms) {
    const until = Date.now() + Math.max(200, Number(ms) || 2000);
    const f0 = wdField(ref);
    if (!f0) return { ok: false };
    f0.ref = ref;
    const drawn = () => { const g = wdField(ref); if (!g) return null; g.ref = ref; return wdRowEl(g, label); };
    if (drawn()) return { ok: true };
    wdScroll(ref, true);
    await plainSleep(40);
    for (let k = 0; k < 400 && Date.now() < until; k++) {
      if (drawn()) return { ok: true };
      const key = (wdRows(ref) || {}).key;
      const st = wdScroll(ref);
      // drawn anew: only until the rows change (a frame or a few)
      for (let w = 0; w < 12 && !drawn(); w++) { await plainSleep(25); const n = wdRows(ref); if (n && n.ok && n.key !== key) break; }
      if (!st || st.atEnd) break;
    }
    return { ok: !!drawn() };
  }
  // The row with these exact words, brought into view: its centre and whether a press there lands
  // on it (nothing drawn over it). {ok, x, y, hit, cat}
  function wdRowAt(ref, label) {
    const f = wdField(ref);
    if (!f) return { ok: false };
    f.ref = ref;
    const all = f.msid ? wdOwnRows(f) : qsaSafe("[role='option']", wdButtonList(f) || wdLists().filter((l) => wdMine(f, l))[0] || document.createElement("i"));
    const o = all.find((x) => wdRowLabel(x) === label);
    if (!o || !boxShown(o)) return { ok: false };
    try { o.scrollIntoView({ block: "nearest", behavior: "instant" }); } catch (e) { /* fine */ }
    const c = wdCenter(o);
    let hit = false;
    try { const t = document.elementFromPoint(c.x, c.y); hit = !!t && (o === t || o.contains(t)); } catch (e) { hit = false; }
    return { ok: true, x: c.x, y: c.y, w: c.w, h: c.h, hit };
  }
  // ---- (2026-12-03, Tyson Foods' Degree list, live: "MBA" was pressed and "Certificate/ Diploma"
  // went in, on both schools: the list moved under the pointer) A press only where the thing IS:
  // centred once, then read every 120 ms until two reads agree, and the point must hit it (the
  // coordinator's hand method, which worked first time on every field).
  async function stablePoint(find, center) {
    let el = find();
    if (!el) return { ok: false, why: "not drawn" };
    if (center || !wdInView(el)) { try { el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); } catch (e) { /* fine */ } }
    let prev = "";
    for (let k = 0; k < 20; k++) {
      await sleep(120);
      el = find();
      if (!el || !boxShown(el)) return { ok: false, why: "not drawn" };
      const r = el.getBoundingClientRect();
      const now = [r.left, r.top, r.width, r.height].map((v) => Math.round(v)).join(",");
      if (now !== prev) { prev = now; continue; }
      const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
      let t = null;
      try { t = document.elementFromPoint(x, y); } catch (e) { t = null; }
      if (t && (t === el || el.contains(t))) return { ok: true, x, y };
      prev = "";                                       // covered for now: read again
    }
    return { ok: false, why: "it never stood still" };
  }
  // The row with these words in the field's own list, centred and still: where to press.
  function wdRowEl(f, label) {
    const all = f.msid ? wdOwnRows(f) : qsaSafe("[role='option']", wdButtonList(f) || wdLists().filter((l) => wdMine(f, l))[0] || document.createElement("i"));
    return all.find((x) => wdRowLabel(x) === label && boxShown(x)) || null;
  }
  async function wdRowStable(ref, label) {
    const f = wdField(ref);
    if (!f) return { ok: false, why: "no field" };
    f.ref = ref;
    return stablePoint(() => { const g = wdField(ref); if (!g) return null; g.ref = ref; return wdRowEl(g, label); }, true);
  }
  // (2026-12-14, The Home Depot's State, live: "Illinois" pressed, "American Samoa" taken) the words
  // of the field's own row under a point NOW ("" for none): a press is let go only on the answer.
  function wdRowUnder(ref, x, y) {
    const f = wdField(ref);
    if (!f) return "";
    f.ref = ref;
    let t = null;
    try { t = document.elementFromPoint(Number(x), Number(y)); } catch (e) { t = null; }
    const o = t && t.closest ? t.closest("[role='option']") : null;
    if (!o) return "";
    const all = f.msid ? wdOwnRows(f) : qsaSafe("[role='option']", wdButtonList(f) || wdLists().filter((l) => wdMine(f, l))[0] || document.createElement("i"));
    return all.includes(o) ? wdRowLabel(o) : "";
  }
  // The field's own box (its search input, or its select button), or its icon: where to press.
  async function wdOpenAt(ref, alt) {
    return stablePoint(() => {
      const f = wdField(ref);
      if (!f) return null;
      if (alt) return f.box ? ["promptSearchButton", "promptIcon"].map((id) => qsaSafe(`[data-automation-id='${id}']`, f.box).find(boxShown)).find(Boolean) || null : null;
      return f.kind === "prompt" ? (f.input || f.el) : f.btn;
    }, false);
  }
  // ---- (2026-12-03, Tyson Foods: "Ticking full-time" did not stick) A checkbox or radio pressed
  // for real where the person sees it (a hidden input is pressed through its label or its box),
  // still and under the point; and its state read back.
  function tickEl(ref) { const el = elByRef(ref); return el && tagOf(el) === "LABEL" && el.control ? el.control : el; }
  function tickOn(ref) {
    const el = tickEl(ref);
    if (!el) return null;
    if (tagOf(el) === "INPUT" && /^(checkbox|radio)$/i.test(el.type || "")) return !!el.checked;
    return el.getAttribute("aria-checked") === "true";
  }
  function tickTarget(el) {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width >= 6 && r.height >= 6 && boxShown(el)) return el;
    return (el.labels && el.labels[0]) || (el.closest && el.closest("label, [role='checkbox'], [role='radio']")) || el.parentElement;
  }
  async function tickPoint(ref) {
    const el = tickEl(ref);
    if (!el) return { ok: false, on: null };
    const on = tickOn(ref);
    const pt = await stablePoint(() => tickTarget(tickEl(ref)), false);
    return Object.assign({ on }, pt);
  }
  // ---- (2026-12-11, Lever: a 9-box "Select all that apply" ethnicity question ended with TWO boxes
  // ticked, one of them the app's own stray tick) A checkbox's question read back as a whole: the
  // boxes of its group (checkboxGroup: same name, else its fieldset) that are ticked now, as refs.
  function tickGroup(ref) {
    const el = tickEl(ref);
    return el && tagOf(el) === "INPUT" && /^checkbox$/i.test(el.type || "") ? checkboxGroup(el) : [];
  }
  function groupTicked(ref) { return tickGroup(ref).filter((b) => b.checked).map(fieldRef); }
  // The boxes the app's own press ticked that the plan never meant (ticked now, not before the
  // press, not planned): unticked again, each read back. Never a box that was ticked before (the
  // person's, or the site's own). Returns the labels unticked.
  async function untickExtra(ref, before, planned) {
    const was = new Set(before || []), meant = new Set(planned || []);
    meant.add(String(ref));
    const gone = [];
    for (const b of tickGroup(ref)) {
      const r = fieldRef(b);
      if (!b.checked || was.has(r) || meant.has(r)) continue;
      // the native setter (a framework's value tracker ignores a plain assignment), then its events
      try {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "checked").set.call(b, false);
        for (const ev of ["input", "change"]) b.dispatchEvent(new Event(ev, { bubbles: true }));
      } catch (e) { /* gone */ }
      await sleep(STEP_MS);
      if (!b.checked) gone.push(cleanText((b.labels && b.labels[0] && b.labels[0].textContent) || b.value || ""));
    }
    return gone;
  }
  // ---- (2026-12-11, Lever's "Current location": typed, then emptied the moment the box was left,
  // because only a pick from its suggestion list counts) A text box that offers a list of
  // suggestions under it as it is typed into: the suggestion that says the answer, pressed the way a
  // person presses it, and read back. Waits up to o.waitMs (3 s) for a box that says it suggests
  // (aria-autocomplete, a combobox, a list it owns, autocomplete off), a moment for any other.
  // {list: false} when no list showed; {list: true, ok, value} otherwise.
  function suggestionsNear(el) {
    const r = el.getBoundingClientRect();
    const sel = "[role='option'], .dropdown-location, .pac-item, [class*='suggestion' i] li, [class*='autocomplete' i] li, [class*='typeahead' i] li, [class*='dropdown-results' i] > *";
    const own = [el.getAttribute("aria-controls"), el.getAttribute("aria-owns")].filter(Boolean).map((id) => byId(el, id)).filter(Boolean);
    const pool = own.length ? own.flatMap((x) => qsaSafe(sel, x)) : qsaSafe(sel, rootOf(el));
    return pool.filter((o) => {
      if (!boxShown(o) || o.contains(el)) return false;
      const t = cleanText(o.textContent || "");
      if (!t || t.length > 140) return false;
      if (own.length) return true;
      const q = o.getBoundingClientRect();
      return q.top >= r.top && q.top - r.bottom < 420 && q.left < r.right && q.right > r.left;
    });
  }
  function suggestScore(opt, text) {
    const o = canon(opt), t = canon(text);
    if (!o || !t) return 0;
    if (o === t || sameLoose(opt, text)) return 4;
    // one of the answer's names beside its dial code: never a place that only starts the same
    const od = canon(String(opt).replace(/\(?\+\s?\d{1,4}\)?/g, " "));
    if (od && od !== o && variants(text).includes(od)) return 4;
    const head = (x) => canon(String(x).split(",")[0]);
    if (head(opt) && head(opt) === head(text)) return o.startsWith(t) ? 3.5 : 3;
    if (o.startsWith(t)) return 2.5;
    if (sameMeaning(opt, text)) return 2;
    return 0;
  }
  async function pickSuggestion(ref, text, o) {
    const el = elByRef(ref);
    if (!el || tagOf(el) !== "INPUT") return { list: false };
    // a box that says it suggests (its ARIA, a list it owns, a results box beside it): waited for
    const near = el.parentElement ? qsaSafe("[class]", el.parentElement).some((x) => x !== el && /dropdown|suggest|autocomplete|typeahead|results/i.test(String(x.className || ""))) : false;
    const hints = el.getAttribute("aria-autocomplete") || /combobox/i.test(el.getAttribute("role") || "")
      || el.getAttribute("aria-controls") || el.getAttribute("aria-owns") || el.getAttribute("list") || near;
    const until = Date.now() + (hints ? Math.max(0, (o && o.waitMs) || 3000) : 250);
    let opts = suggestionsNear(el);
    while (!opts.length && Date.now() < until) { await sleep(100); opts = suggestionsNear(el); }
    if (!opts.length) return { list: false, waited: hints ? "suggests" : "plain" };
    // (2026-12-24, Smarsh on Lever) a remote list first shows what an earlier key found, or a
    // "Searching" row: the one that says the answer is waited for, a moment longer, never guessed
    // (2026-12-25) a place suggestion must name the person's own city (placeWant)
    const pl = placeWant(el, { text, score: () => 0 });
    const bestOf = (list) => {
      let b = null, top = 0;
      for (const x of list) {
        const t = cleanText(x.textContent || "");
        if (pl && !placeOk(t, pl)) continue;
        const sc = suggestScore(t, text); if (sc > top) { top = sc; b = x; }
      }
      return b;
    };
    await sleep(150);                                // the list settles on the last key
    opts = suggestionsNear(el);
    let best = bestOf(opts);
    const until2 = Math.max(until, Date.now() + (hints ? 2000 : 0));
    while (!best && Date.now() < until2) { await sleep(150); opts = suggestionsNear(el); best = bestOf(opts); }
    if (!best) return { list: true, ok: false, why: "no suggestion says it", shown: opts.slice(0, 5).map((x) => cleanText(x.textContent || "").slice(0, 60)) };
    const words = cleanText(best.textContent || "");
    const fire2 = (type, Ctor) => { try { best.dispatchEvent(new (Ctor || MouseEvent)(type, { bubbles: true, cancelable: true, view: window, button: 0 })); } catch (e) { /* old DOM */ } };
    fire2("pointerdown", typeof PointerEvent === "function" ? PointerEvent : MouseEvent);
    fire2("mousedown"); fire2("pointerup", typeof PointerEvent === "function" ? PointerEvent : MouseEvent); fire2("mouseup"); fire2("click");
    await sleep(200);
    const now = String(el.value || "");
    const ok = !!now && (sameLoose(now, words) || suggestScore(now, text) > 0 || canon(now).includes(canon(String(text).split(",")[0])));
    return { list: true, ok, value: now, picked: words };
  }
  // what the last typing into a box picked from its suggestions (read by the walk after the box was
  // left): {list, ok, value, picked} or null
  const _suggested = new Map();
  async function pickThenLeave(el, ref, text) {
    let sg = null;
    // Lever's list: 0.9 to 2.3 s measured live (2026-12-12), so up to 5 s for a box that suggests
    if (text) { try { sg = await pickSuggestion(ref, text, { waitMs: 5000 }); } catch (e) { sg = null; } }
    if (sg) _suggested.set(String(ref), sg); else _suggested.delete(String(ref));          // {list: false} too: the log says no list showed
    return sg;
  }
  function suggestedFor(ref) { return _suggested.get(String(ref)) || null; }
  // The search input now (Workday draws it anew after a key, and the caret can leave it).
  function wdInputState(ref) {
    const f = wdField(ref);
    const box = f && f.input;
    if (!box) return { ok: false };
    return { ok: true, focused: deepActive() === box, value: String(box.value || "") };
  }
  // A pill the routine must take back off (not the answer meant, not one that was there before):
  // its delete control's middle. {ok, x, y, label}
  function wdPillDel(ref, keep, before) {
    const f = wdField(ref);
    if (!f || f.kind !== "prompt") return { ok: false };
    const was = new Set((before || []).map((t) => canon(t)));
    for (const pill of qsaSafe("[data-automation-id='selectedItem']", f.ms || f.box || document.body)) {
      const opt = qsaSafe("[data-automation-id='promptOption']", pill)[0];
      const label = cleanText((opt && (opt.getAttribute("data-automation-label") || opt.textContent)) || pill.getAttribute("title") || pill.textContent || "");
      if (!label || (keep && sameLoose(label, keep)) || was.has(canon(label))) continue;
      const del = qsaSafe("[data-automation-id='DELETE_charm'], [aria-label='Delete' i], [aria-label^='remove' i]", pill.closest("li") || pill).find(boxShown);
      if (!del) continue;
      const c = wdCenter(del);
      return { ok: true, x: c.x, y: c.y, label };
    }
    return { ok: false };
  }
  // What the field holds now: its pills, or a select button's own words ("" for its "Select One").
  function wdPicked(ref) {
    const f = wdField(ref);
    if (!f) return [];
    if (f.kind === "button") { const t = cleanText(f.btn.textContent || ""); return t && !isPlaceholderText(t) && !/^select\b/i.test(t) ? [t] : []; }
    // each pill's own label (its promptOption), never the words of its delete control
    const own = qsaSafe("[data-automation-id='selectedItem']", f.ms || f.box || document.body);
    if (own.length) {
      return own.map((pl) => {
        const opt = qsaSafe("[data-automation-id='promptOption']", pl)[0];
        return cleanText((opt && (opt.getAttribute("data-automation-label") || opt.textContent)) || pl.getAttribute("title") || pl.textContent || "");
      }).filter(Boolean);
    }
    return chosenPills(f.input || f.el);
  }
  // The field's search box, focused, its text selected (the shell types an exact choice's words to
  // filter the list; never Enter or Tab, which take the first row, whatever it is).
  function wdSearchBox(ref, keep) {
    const f = wdField(ref);
    const box = f && f.input;
    if (!box) return { ok: false };
    try {
      box.focus({ preventScroll: true });
      if (keep) { const n = String(box.value || "").length; if (box.setSelectionRange) box.setSelectionRange(n, n); }
      else if (box.select) box.select();
    } catch (e) { /* fine */ }
    return { ok: deepActive() === box, text: String(box.value || "") };
  }
  // Other lists open on the page are closed with a press on a neutral spot (never Escape: on
  // Workday it can leave the step).
  async function wdCloseOthers(ref) {
    const f = wdField(ref);
    if (!f) return 0;
    f.ref = ref;
    let n = 0;
    for (let i = 0; i < 2; i++) {
      const others = wdLists().filter((l) => !wdMine(f, l));
      if (!others.length) break;
      pressAway(f.el); await sleep(STEP_MS * 2); n++;
    }
    return n;
  }
  // After a correction: every pill but the chosen one goes, each with its own delete.
  async function wdKeepOnly(ref, label) {
    const f = wdField(ref);
    if (!f || f.kind !== "prompt" || !label) return 0;
    let n = 0;
    for (const pill of qsaSafe("[data-automation-id='selectedItem']", f.ms || f.box || document.body)) {
      if (sameLoose(cleanText(pill.textContent || ""), label)) continue;
      const del = qsaSafe("[data-automation-id='DELETE_charm'], [aria-label='Delete' i], [aria-label^='remove' i]", pill.closest("li") || pill)[0];
      if (del) { press(del); n++; await sleep(STEP_MS * 2); }
    }
    return n;
  }
  // A neutral spot to press to close a list (never Escape): a heading above the field that no
  // list covers, else the page's own blank margin. {ok, x, y}
  function wdNeutral(ref) {
    const f = wdField(ref);
    const el = f ? f.el : null;
    const ok = (n) => {
      if (!n || !boxShown(n)) return null;
      const r = n.getBoundingClientRect();
      const x = Math.round(r.left + Math.min(r.width / 2, 30)), y = Math.round(r.top + r.height / 2);
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
      let t = null;
      try { t = document.elementFromPoint(x, y); } catch (e) { t = null; }
      if (!t || !(t === n || n.contains(t))) return null;
      if (t.closest && t.closest("button, a, input, select, textarea, label, [role='button'], [role='option'], [role='listbox'], [data-automation-widget='wd-popup']")) return null;
      return { ok: true, x, y };
    };
    const heads = qsaDeep("h1, h2, h3, h4, h5, h6, [role='heading'], legend").filter(boxShown);
    const above = el ? heads.filter((h) => precedes(h, el)) : heads;
    for (const h of above.reverse().concat(heads)) { const p = ok(h); if (p) return p; }
    return ok(document.body) || { ok: false };
  }
  // A list's choice by meaning for the routine (no model): the label meaning the answer, by its
  // own words, a degree's level, or an "Other …" of the category. "" when none is sure.
  function wdChoose(labels, want, o) {
    const L = (labels || []).map(String);
    const w = String(want || "").trim();
    if (w) {
      const eq = L.find((x) => sameLoose(x, w)) || L.find((x) => canon(x) === canon(w));
      if (eq) return eq;
      // (2026-12-03, Mass General Brigham: State "IL" found no "Illinois") a state or province by its
      // postal code or its name
      const st = placeName(w);
      if (st) { const hit = L.filter((x) => placeName(x) === st); if (hit.length === 1) return hit[0]; }
      // (2026-12-03, Tyson Foods: "I am not a protected veteran" became "I IDENTIFY AS A VETERAN, JUST
      // NOT A PROTECTED VETERAN") self-identification by meaning, never by shared words: an answer
      // that says the person is NOT a veteran (has no disability) takes the choice that says not,
      // never one that asserts the status ("identify as a veteran"), nor the decline
      const sv = selfIdChoice(L, w);
      if (sv !== null) return sv;
      // (2026-12-03, Tyson Foods) a degree's own abbreviation when the list has it: "Bachelor of
      // Arts in Economics and Sociology" is "B.A.", before a general "Bachelor's Degree"
      const ab = degreeAbbr(w);
      if (ab) {
        const hit = L.filter((x) => x.toLowerCase().replace(/[^a-z0-9]/g, "") === ab);
        if (hit.length === 1) return hit[0];
      }
      // the answer's own opening words ("MBA - Business Analytics (STEM)": "MBA"; "Bachelor of
      // Arts in Economics": "Bachelor of Arts"), the longest such label
      const cw = canon(w) + " ";
      const pre = L.filter((x) => canon(x).length >= 2 && cw.startsWith(canon(x) + " ")).sort((a, b) => canon(b).length - canon(a).length);
      if (pre.length) return pre[0];
      // (2026-12-14, Cisco: "MBA - Business Analytics (STEM), With Distinction" was handed over with
      // "Master of Business Administration" on the list) a degree written by its abbreviation is the
      // degree row whose own words it abbreviates, read from the row (its initials, its "(PhD)"),
      // of the same level; one row only, else the steps below.
      // (2026-12-14, The Nature Conservancy: "Bachelor of Arts in Economics and Sociology" was handed
      // over with "Bachelor of Arts (B.A.)" on the list: the row's "(B.A.)" kept it from being a prefix
      // of the answer, and the bachelor's level holds B.A. and B.S.) a degree written out in full with
      // its field of study is read by its degree type's abbreviation too ("Bachelor of Arts ..." is
      // "ba"), the field ignored; a BSc / MSc is a B.S. / M.S.
      const ab2 = [...new Set([...abbrevsIn(w), degreeAbbr(w)].filter(Boolean).map(sameAbbr))];
      if (ab2.length) {
        const lvw = degreeLevelOf(w);
        const hit = L.filter((x) => degreeLevelOf(x) && (!lvw || degreeLevelOf(x) === lvw) && rowAbbrevs(x).some((a) => ab2.includes(sameAbbr(a))));
        if (hit.length === 1) return hit[0];
      }
      const lv = degreeLevelOf(w);
      if (lv) {
        const hits = L.filter((x) => degreeLevelOf(x) === lv);
        if (hits.length === 1) return hits[0];
        // (2026-12-03, Mass General Brigham: "Bachelor's Degree" and "Undergraduate Certificate" are
        // both a bachelor's level by their words) the one naming the degree itself, never a certificate
        const named = hits.filter((x) => /\b(bachelor|master|doctor|associate|ph\.?\s?d|mba|degree)/i.test(x) && !/certificate|diploma/i.test(x));
        if (named.length === 1) return named[0];
      }
      const mean = L.filter((x) => sameMeaning(x, w) && Math.min(canon(x).length, canon(w).length) >= 3);
      if (mean.length === 1) return mean[0];
      // the answer's words whole inside one label ("United States" in "United States of America (+1)")
      if (canon(w).length >= 4) {
        const inc = L.filter((x) => (" " + canon(x) + " ").includes(" " + canon(w) + " "));
        if (inc.length === 1) return inc[0];
      }
    }
    if (o && o.other) {
      const oth = L.filter((x) => /^other\b/i.test(x));
      return oth.find((x) => /job|board|online|internet|web/i.test(x)) || oth[0] || "";
    }
    return "";
  }
  // US states and territories, Canadian provinces: postal code <-> name (both read as the name)
  const PLACES = { AL: "alabama", AK: "alaska", AZ: "arizona", AR: "arkansas", CA: "california", CO: "colorado", CT: "connecticut",
    DE: "delaware", DC: "district of columbia", FL: "florida", GA: "georgia", HI: "hawaii", ID: "idaho", IL: "illinois", IN: "indiana",
    IA: "iowa", KS: "kansas", KY: "kentucky", LA: "louisiana", ME: "maine", MD: "maryland", MA: "massachusetts", MI: "michigan",
    MN: "minnesota", MS: "mississippi", MO: "missouri", MT: "montana", NE: "nebraska", NV: "nevada", NH: "new hampshire",
    NJ: "new jersey", NM: "new mexico", NY: "new york", NC: "north carolina", ND: "north dakota", OH: "ohio", OK: "oklahoma",
    OR: "oregon", PA: "pennsylvania", RI: "rhode island", SC: "south carolina", SD: "south dakota", TN: "tennessee", TX: "texas",
    UT: "utah", VT: "vermont", VA: "virginia", WA: "washington", WV: "west virginia", WI: "wisconsin", WY: "wyoming",
    PR: "puerto rico", GU: "guam", VI: "virgin islands", AS: "american samoa", MP: "northern mariana islands",
    AB: "alberta", BC: "british columbia", MB: "manitoba", NB: "new brunswick", NL: "newfoundland and labrador", NS: "nova scotia",
    NT: "northwest territories", NU: "nunavut", ON: "ontario", PE: "prince edward island", QC: "quebec", SK: "saskatchewan", YT: "yukon" };
  const PLACE_NAMES = new Set(Object.values(PLACES));
  function placeName(t) {
    const s = String(t || "").trim();
    if (/^[A-Za-z]{2}$/.test(s) && PLACES[s.toUpperCase()]) return PLACES[s.toUpperCase()];
    const c = canon(s).replace(/^us |^u s /, "");
    return PLACE_NAMES.has(c) ? c : "";
  }
  const SELF_STATUS = /\bveterans?\b|\bdisab(led|ility|ilities)\b/i;
  const SAYS_NOT = /\b(not|no|don'?t|do not|never|none|neither)\b/i;
  const DECLINES = /\b(wish|self[- ]?identify|decline|prefer not|choose not|rather not)\b|\bto answer\b|\bto disclose\b|\bto say\b/i;
  // null: not a self-identification answer this rule reads; "" : no choice safely says it
  function selfIdChoice(L, w) {
    if (!SELF_STATUS.test(w) && !L.some((x) => SELF_STATUS.test(x))) return null;
    if (DECLINES.test(w)) return null;                                  // a decline: the usual matching
    if (!SAYS_NOT.test(w) && !/^\W*no\W*$/i.test(w)) {
      // a yes: never a choice that says not (nor the decline)
      const yes = L.filter((x) => SELF_STATUS.test(x) && !SAYS_NOT.test(x) && !DECLINES.test(x));
      return yes.length === 1 && /protected|classifications?|have a disab/i.test(w + " " + yes[0]) ? yes[0] : null;
    }
    const negs = L.filter((x) => (SAYS_NOT.test(x) || /^\W*no\b/i.test(x)) && !DECLINES.test(x));
    const plain = negs.filter((x) => !/\bidentify as\b|\bi am a\b|\byes\b/i.test(x));
    if (plain.length === 1) return plain[0];
    if (plain.length > 1) {
      const strict = plain.filter((x) => !/protected/i.test(x));        // "I am not a veteran" over "not a protected veteran"
      if (strict.length === 1) return strict[0];
    }
    return "";
  }
  // A degree's usual abbreviation from its full name ("Bachelor of Arts ..." -> "ba"), letters only.
  const DEGREE_ABBR = [
    [/^bachelor of arts\b/i, "ba"], [/^bachelor of science\b/i, "bs"], [/^bachelor of business administration\b/i, "bba"],
    [/^bachelor of fine arts\b/i, "bfa"], [/^bachelor of engineering\b/i, "beng"], [/^bachelor of laws\b/i, "llb"],
    [/^master of arts\b/i, "ma"], [/^master of science\b/i, "ms"], [/^master of business administration\b/i, "mba"],
    [/^master of fine arts\b/i, "mfa"], [/^master of engineering\b/i, "meng"], [/^master of public health\b/i, "mph"],
    [/^master of laws\b/i, "llm"], [/^doctor of philosophy\b/i, "phd"], [/^juris doctor\b/i, "jd"], [/^doctor of medicine\b/i, "md"],
    [/^doctor of education\b/i, "edd"], [/^associate of arts\b/i, "aa"], [/^associate of science\b/i, "as"],
  ];
  function degreeAbbr(t) {
    const s = String(t || "").trim();
    for (const [re, ab] of DEGREE_ABBR) if (re.test(s)) return ab;
    return "";
  }
  // One spelling of a degree abbreviation: a BSc / MSc is a BS / MS.
  const sameAbbr = (a) => String(a || "").replace(/^([bm])sc$/, "$1s");
  // The abbreviations an answer is written with: its words of 2 to 6 letters with two capitals or
  // dots between letters ("MBA", "M.B.A.", "PhD", "MSc"), lower case, letters only.
  function abbrevsIn(t) {
    const out = [];
    for (const tok of String(t || "").split(/[\s,;:/()\-–—]+/)) {
      const letters = tok.replace(/[^A-Za-z]/g, "");
      if (letters.length < 2 || letters.length > 6 || /[^A-Za-z.']/.test(tok)) continue;
      if ((tok.match(/[A-Z]/g) || []).length >= 2 || /[A-Za-z]\.[A-Za-z]/.test(tok)) out.push(letters.toLowerCase());
    }
    return [...new Set(out)];
  }
  // What a list row is abbreviated as, from its own words: the initials of its words ("Master of
  // Business Administration": "mba"), an abbreviation it carries in brackets ("Doctor of Philosophy
  // (PhD)": "phd"), and its usual one (degreeAbbr).
  const ABBR_SKIP = new Set(["of", "in", "and", "the", "for", "&"]);
  function rowAbbrevs(x) {
    const s = String(x || "");
    const head = s.replace(/\(.*$/, "").trim();
    const initials = head.split(/[\s\-/]+/).map((w) => w.replace(/[^A-Za-z]/g, "")).filter((w) => w && !ABBR_SKIP.has(w.toLowerCase()))
      .map((w) => w[0].toLowerCase()).join("");
    const inner = (s.match(/\(([^()]*)\)/g) || []).map((m) => m.slice(1, -1).trim()).filter((m) => /^[A-Za-z.']{2,8}$/.test(m))
      .map((m) => m.replace(/[^A-Za-z]/g, "").toLowerCase());
    return [...new Set([initials, ...inner, degreeAbbr(s)].filter((a) => a && a.length >= 2))];
  }
  // A degree's level from its words ("MBA - Business Analytics (STEM)" is a master's).
  function degreeLevelOf(t) {
    const s = String(t || "");
    if (/\b(ph\.?\s?d|doctor(ate)?|d\.?phil|ed\.?d)\b/i.test(s)) return "doctorate";
    if (/\b(master'?s?|m\.?\s?s\.?c?|m\.?\s?a\.?|mba|m\.?eng|mph|mfa|m\.?ed)\b/i.test(s)) return "masters";
    if (/\b(bachelor'?s?|b\.?\s?s\.?c?|b\.?\s?a\.?|b\.?eng|b\.?tech|undergraduate)\b/i.test(s)) return "bachelors";
    if (/\b(associate'?s?|a\.?\s?a\.?s?)\b/i.test(s)) return "associates";
    if (/\b(high school|secondary|ged)\b/i.test(s)) return "high school";
    return "";
  }
  const refOf = (el) => (el ? fieldRef(el) : "");

  // ---- ARIA radio groups (and Yes/No button pairs with aria-pressed), ARIA checkboxes
  function ariaRadioGroups() {
    const groups = new Map();
    for (const r of qsaDeep("[role='radio'], button[aria-pressed]")) {
      if (r.getAttribute("aria-disabled") === "true" || r.disabled || !boxShown(r) || inPopupList(r)) continue;
      const box = (r.closest && r.closest("[role='radiogroup']")) || r.parentElement;
      if (!box) continue;
      if (!groups.has(box)) groups.set(box, []);
      groups.get(box).push(r);
    }
    const out = [];
    for (const [box, radios] of groups) {
      if (radios.length < 2 && box.getAttribute("role") !== "radiogroup") continue;
      out.push({ box, radios });
    }
    return out;
  }
  const isOn = (r) => r.getAttribute("aria-checked") === "true" || r.getAttribute("aria-pressed") === "true";
  // The group's question in its own case (for the plan); route with norm(widgetQuestion(box)).
  function widgetQuestion(box) {
    const t = ariaLabelledText(box) || box.getAttribute("aria-label") || "";
    if (t) return cleanLabel(t);
    return cleanLabel(groupQuestionText(box));
  }
  const rawText = (o) => String(o.textContent || o.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
  async function pickAriaRadio(radios, score) {
    if (radios.some(isOn)) return false;
    const best = bestOf(radios, score);
    if (!best) return false;
    press(best.opt);
    for (let i = 0; i < 10 && !isOn(best.opt); i++) await sleep(STEP_MS);
    if (!isOn(best.opt)) {                  // the keyboard way: Space selects a focused radio
      try { if (best.opt.focus) best.opt.focus(); } catch (e) { /* fine */ }
      fire(best.opt, "keydown", { key: " ", code: "Space", keyCode: 32, which: 32 });
      await sleep(STEP_MS * 2);
    }
    if (isOn(best.opt)) { markFilled(best.opt); return true; }
    return false;
  }
  function ariaCheckboxes() {
    return qsaDeep("[role='checkbox'], [role='switch']").filter((c) =>
      c.getAttribute("aria-disabled") !== "true" && tagOf(c) !== "INPUT" && boxShown(c) && !inPopupList(c));
  }
  async function toggleAria(el) {
    if (el.getAttribute("aria-checked") === "true") return false;
    press(el);
    for (let i = 0; i < 10 && el.getAttribute("aria-checked") !== "true"; i++) await sleep(STEP_MS);
    return el.getAttribute("aria-checked") === "true";
  }

  // The widget fields for extractForm: a combobox is a "select", an ARIA radio group a "radio",
  // an ARIA checkbox a "checkbox", in the same plan format as the native fields.
  const _comboOptions = new WeakMap();
  function widgetFields(onlyEmpty) {
    const fields = [];
    for (const el of comboboxes()) {
      const label = widgetLabel(el);
      if (!label || listUnseen(el)) continue;
      if (onlyEmpty && comboValue(el)) continue;
      const ref = fieldRef(el);
      el.setAttribute("data-tailor-widget", "combobox");
      fields.push({ ref, label: label.slice(0, 200), type: "select", widget: "combobox",
                    options: (_comboOptions.get(el) || []).slice(0, MAX_CHOICES),
                    required: widgetRequired(el, rawLabel(el)) });
    }
    for (const g of ariaRadioGroups()) {
      const q = widgetQuestion(g.box);
      if (!q || g.radios.every(toggleUnseen)) continue;
      if (onlyEmpty && g.radios.some(isOn)) continue;
      const ref = fieldRef(g.box);
      g.box.setAttribute("data-tailor-widget", "radio");
      g.radios.forEach((r) => r.setAttribute("data-tailor-group", ref));
      fields.push({ ref, label: q.slice(0, 200), type: "radio", widget: "radio",
                    options: g.radios.map(rawText).filter(Boolean).slice(0, MAX_CHOICES),
                    required: widgetRequired(g.box, q) });
    }
    for (const c of ariaCheckboxes()) {
      const label = cleanLabel(ariaLabelledText(c) || c.getAttribute("aria-label") || c.textContent || rawLabel(c));
      if (!label || toggleUnseen(c)) continue;
      if (onlyEmpty && c.getAttribute("aria-checked") === "true") continue;
      if (c.getAttribute("aria-checked") !== "true" && preferredBox(c, label)) continue;    // never ticked
      const ref = fieldRef(c);
      c.setAttribute("data-tailor-widget", "checkbox");
      fields.push({ ref, label: label.slice(0, 200), type: "checkbox", widget: "checkbox",
                    required: c.getAttribute("aria-required") === "true" });
    }
    return fields;
  }

  // extractForm, plus the option lists of custom dropdowns, which only exist in the page while
  // the menu is open: open each (at most 15), read up to 40 options, close it again.
  const EXTRACT_BUDGET_MS = 15000;
  async function extractFormAsync(opts) {
    let n = 0;
    // ``budgetMs`` (the shell's): what is left of the form read across the page and its frames.
    const cap = opts && Number(opts.budgetMs) > 0 ? Math.min(EXTRACT_BUDGET_MS, Number(opts.budgetMs)) : EXTRACT_BUDGET_MS;
    const budget = Date.now() + cap;
    const base = startBudget("extract", 0);
    passStart();
    for (const el of comboboxes()) {
      // a real cap: a dropdown is only opened while there is time to read and close it
      // (2026-11-26) up to 40: Axon's Greenhouse form has 23, and the 15 before left its Gender,
      // Hispanic and Veteran Status lists without choices, so the saved answers could not be matched
      if (n >= 40 || Date.now() + 250 > budget) { if (n < 40) _timedOut = true; break; }
      if (_comboOptions.has(el) || comboValue(el) || popupStuckFor(el) || stuckShowing()) continue;
      n++;
      tick();
      await openCombo(el);
      const until = Math.min(Date.now() + 600, budget);
      let opts2 = optionsFor(el), last = -1;
      while (Date.now() < until && (opts2.length === 0 || opts2.length !== last)) {
        last = opts2.length; await sleep(STEP_MS); opts2 = optionsFor(el);
      }
      let words = opts2.map((o) => (o.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean);
      // (2026-12-01) a nested list: its categories AND "Category > Choice" for two of them, so
      // the plan can name a choice (a category alone is no answer); at most 3 s of the read
      if (categoriesIn(opts2).length) {
        const end = Math.min(Date.now() + 3000, budget - 250);
        const paths = await nestedPaths(el, opts2, (ms) => Math.max(0, Math.min(ms, end - Date.now())), 2);
        words = words.concat(paths);
      }
      _comboOptions.set(el, words.slice(0, MAX_CHOICES));
      await closeCombo(el);
    }
    try { await closeOpened(); } catch (e) { /* the read stands */ }
    _lastExtract = endBudget(base);
    return extractForm(opts);
  }
  let _lastExtract = { timed_out: false, done: 0, skipped: 0, opens: 0 };
  const lastExtract = () => Object.assign({}, _lastExtract);

  // Screening / EEO / contact values for the custom widgets, by the same rules as the native
  // passes: saved Yes/No answers, the EEO decline the person opted into, and profile values
  // (country, state, city, location). Anything else is left for the model plan or the person.
  async function fillWidgets(payload) {
    const out = { filled: 0, fields: 0, screening: 0, eeo: 0 };
    if (!payload) return out;
    const f = derivedFields(payload.fields || {});
    const rules = screenRules();
    const { topics, decline } = eeoRes();
    const route = (q) => {
      const hits = rules.filter((s) => s.re.test(q));
      if (hits.length > 1) return null;                    // combined question: polarity unclear
      if (hits.length === 1) {
        const a = screeningAnswer(payload.screening, hits[0].key, q);
        return a ? { kind: "screening", score: regexScorer(a === "Yes" ? YES_RE : NO_RE), memo: "yn:" + a } : null;
      }
      if (topics.test(q)) {
        return (payload.eeo && payload.eeo.decline) ? { kind: "eeo", score: regexScorer(decline), memo: "eeo:decline" } : null;
      }
      return undefined;
    };
    for (const el of comboboxes()) {
      if (over()) break;
      if (comboValue(el)) continue;
      const q = norm(widgetLabel(el));
      let r = route(q);
      if (r === null) continue;
      if (r === undefined) {
        let value = "";
        let answer = false;
        let key = "";
        if (/\blocation\b/.test(q)) value = f.location;
        else {
          key = categorize(el, signature(el) || q);
          if (key) value = f[key];
          // A saved answer ("How did you hear about us?": "Job board") is matched strictly: never
          // a choice that adds a qualifier it did not have ("College Job Board").
          answer = TEXT_ANSWERS.some((a) => a.key === key);
        }
        // (2026-11-18) "How did you hear about us?" as a dropdown: the saved answer
        // (payload.answers, the one fillTextAnswers types into a text box) picked from the list
        // by pickHeard, so the page's own fill answers it with no model step.
        if (!value && isHeardLabel(q) && payload.answers && String(payload.answers.hear_about_us || "").trim()) {
          value = String(payload.answers.hear_about_us).trim();
          key = "hear_about_us"; answer = true;
        }
        if (!value) continue;
        r = { kind: "fields", text: value, score: answer ? answerScorer(value) : valueScorer(value), freeText: true, answer,
              heard: key === "hear_about_us" };
      }
      _from = widgetFrom(r);
      const res = r.heard ? await pickHeard(el, r) : await pickCombo(el, r);
      if (res.ok) { out[r.kind]++; out.filled++; markFilled(controlOf(el)); }
    }
    for (const g of ariaRadioGroups()) {
      if (over()) break;
      if (g.radios.some(isOn)) continue;
      const r = route(norm(widgetQuestion(g.box)));
      if (!r) continue;
      _from = widgetFrom(r);
      if (await pickAriaRadio(g.radios, r.score)) { out[r.kind]++; out.filled++; }
    }
    _from = "";
    return out;
  }
  // Where a widget's value came from, for the fill log.
  function widgetFrom(r) {
    return r.kind === "screening" ? "workauth" : r.kind === "eeo" ? "eeo_decline" : r.answer ? "library" : "profile";
  }

  // One op of the model plan on a custom widget. "filled" | "skipped".
  async function applyWidgetOp(el, op) {
    const kind = el.getAttribute("data-tailor-widget");
    const text = String(op.text == null ? "" : op.text);
    if (kind === "combobox") {
      if (!text) return "skipped";
      // A how-did-you-hear list: the planned choice may be a category of a two-level list. A
      // list that never opened to a click gets the plain pick (it types to load), as before;
      // a field that already missed this answer is not opened again.
      const want = { text, score: valueScorer(text) };
      let r;
      if (isHeardLabel(widgetLabel(el))) {
        r = await pickHeard(el, want);
        if (!r.ok && r.why === "no-list") r = await pickCombo(el, want);
      } else if (splitPath(text).length >= 2) {
        // (2026-12-01) a "Category > Choice" path the form read gave for a nested list
        const end = Date.now() + HEARD_BUDGET_MS;
        const left = (ms) => Math.max(0, Math.min(ms, end - Date.now(), _deadline ? _deadline - Date.now() : ms));
        await openCombo(el);
        r = await pathPick(el, splitPath(text), left, await settledOptions(el, left(HEARD_OPEN_MS)));
        await closeCombo(el);
      } else r = await pickCombo(el, want);
      if (r.ok) { markFilled(controlOf(el)); return "filled"; }
      return "skipped";
    }
    if (kind === "radio") {
      const radios = qsaDeep(`[data-tailor-group="${CSS.escape(op.ref)}"]`);
      return (await pickAriaRadio(radios, valueScorer(text))) ? "filled" : "skipped";
    }
    if (kind === "checkbox") {
      if (!/^(yes|true|1|checked|on)$/i.test(text) || preferredBox(el, "")) return "skipped";
      if (await toggleAria(el)) { markFilled(el); return "filled"; }
      return "skipped";
    }
    return "skipped";
  }

  // A date as an <input type=month|date> takes it: "03/2026", "March 2026", "2026-03" -> "2026-03"
  // (a date box: day 01 when none is said). "" when the text is no date.
  function dateForBox(type, text) {
    const t = String(text || "").trim();
    const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    let y = 0, m = 0, d = 0, mm;
    if ((mm = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(t))) { y = +mm[1]; m = +mm[2]; d = +(mm[3] || 0); }
    else if ((mm = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t))) { m = +mm[1]; d = +mm[2]; y = +mm[3]; }
    else if ((mm = /^(\d{1,2})[\/.-](\d{4})$/.exec(t))) { m = +mm[1]; y = +mm[2]; }
    else if ((mm = /^([a-z]{3})[a-z]*\.?\s+(\d{4})$/i.exec(t)) && MON[mm[1].toLowerCase()]) { m = MON[mm[1].toLowerCase()]; y = +mm[2]; }
    else if ((mm = /^(\d{4})$/.exec(t))) { y = +mm[1]; m = 1; }
    if (!y || m < 1 || m > 12) return "";
    const p2 = (x) => String(x).padStart(2, "0");
    return /^month$/i.test(type) ? y + "-" + p2(m) : y + "-" + p2(m) + "-" + p2(d || 1);
  }
  // ---- (2026-12-03, Intuit on Avature) select2 autocompletes: a combobox (.select2-selection) over a
  // hidden <select>; pressing it opens a dropdown whose search box (.select2-search__field) lists the
  // choices only after two or more letters are typed. The way a person does it: open, type the
  // answer's distinctive word, wait for the list, press the choice that says the answer, read it back.
  function select2Box(el) {
    if (!el) return null;
    const cb = el.matches && el.matches(".select2-selection") ? el : (el.closest && el.closest(".select2-selection"));
    if (cb) return cb;
    if (tagOf(el) === "SELECT" && /select2-hidden/.test(el.className || "")) {
      const near = el.parentElement && el.parentElement.querySelector(".select2-selection");
      return near || null;
    }
    return null;
  }
  function select2Shown(cb) {
    const r = cb.querySelector(".select2-selection__rendered") || cb;
    const t = cleanText(r.getAttribute("title") || r.textContent || "");
    return isPlaceholderText(t) ? "" : t;
  }
  async function select2Pick(el, want) {
    const cb = select2Box(el);
    if (!cb || !want) return false;
    if (canon(select2Shown(cb)) === canon(want)) return true;
    const words = String(want).split(/\s+/).map((w) => w.replace(/[^A-Za-z0-9&.-]/g, "")).filter((w) => w.length >= 3 && !/^(university|college|school|institute|of|the|and|state)$/i.test(w));
    const terms = [...new Set([words.slice(0, 2).join(" "), words[0], want].filter((t) => t && t.length >= 2))];
    const scope = cb.closest(".s2, .select2-container, .select2") || cb.parentElement;
    const results = () => qsaDeep(".select2-results__option[role='option'], .select2-results__option:not(.select2-results__message)").filter(boxShown);
    for (const term of terms.slice(0, 2)) {
      for (const ty of ["mousedown", "mouseup", "click"]) fire(cb, ty, { button: 0 });
      let q = null;
      for (let t = 0; t < 15 && !q; t++) { await sleep(100); q = qsaDeep(".select2-search__field").find(boxShown) || null; }
      if (!q) return false;
      try { q.focus(); } catch (e) { /* fine */ }
      setNativeValue(q, term);
      try { q.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: term.slice(-1) })); } catch (e) { /* fine */ }
      let opts = [];
      for (let t = 0; t < 30; t++) {
        await sleep(100);
        opts = results();
        if (opts.length && opts.some((o) => canon(o.textContent || "").includes(canon(words[0] || term)))) break;
        if (qsaDeep(".select2-results__message").some((m) => boxShown(m) && /no results/i.test(m.textContent || ""))) break;
      }
      const best = opts.find((o) => canon(o.textContent || "") === canon(want))
        || opts.find((o) => canon(o.textContent || "").includes(canon(want)))
        || (words.length && opts.filter((o) => words.every((w) => canon(o.textContent || "").includes(canon(w))))[0]) || null;
      if (best) {
        for (const ty of ["mouseover", "mousedown", "mouseup", "click"]) fire(best, ty, { button: 0 });
        for (let t = 0; t < 10; t++) { await sleep(80); if (canon(select2Shown(cb)) === canon(cleanText(best.textContent || ""))) return true; }
        return canon(select2Shown(cb)) === canon(cleanText(best.textContent || ""));
      }
      // nothing that says the answer for this term: closed, the next term
      fire(document.body, "mousedown", { button: 0 });
      await sleep(100);
    }
    return false;
  }
  // applyOps for the shell: native fields as before, custom widgets driven and verified.
  // ``opts.budgetMs``: past it no further widget is started; the report says ``timed_out`` and
  // how many ops were not reached (``pending``), and what was filled stands.
  async function applyOpsAsync(ops, opts) {
    stopNeedsWatch();
    const base = startBudget("ops", opts && opts.budgetMs);
    _logOn = true;
    passStart();
    const native = [], widget = [], s2 = [];
    for (const op of (ops || [])) {
      const el = elByRef(op.ref);
      if (el && op.op === "select" && select2Box(el)) { s2.push([el, op]); continue; }
      if (el && op.op !== "upload" && el.getAttribute("data-tailor-widget")) widget.push([el, op]);
      else native.push(op);
    }
    const rep = applyOps(native);
    // (2026-12-03, Intuit on Avature) a select2 autocomplete: searched in its own box, the choice pressed
    for (const [el, op] of s2) {
      if (over()) break;
      _from = op.from || "ai";
      let ok = false;
      try { ok = await select2Pick(el, String(op.text || "")); } catch (e) { ok = false; }
      if (ok) { markFilled(el); rep.filled++; } else rep.skipped++;
    }
    tick(0);
    let reached = 0;
    for (const [el, op] of widget) {
      if (over()) break;
      reached++;
      let res = "skipped";
      _from = op.from || "ai";
      try { res = await applyWidgetOp(el, op); } catch (e) { res = "skipped"; }
      if (res === "filled") rep.filled++; else rep.skipped++;
    }
    _from = "";
    try { rep.left_open = await closeOpened(); } catch (e) { rep.left_open = 0; }
    if (_traceOn) rep.trace = takeTrace();
    const cost = endBudget(base);
    rep.timed_out = cost.timed_out;
    rep.pending = widget.length - reached;
    rep.from_memory = cost.skipped;            // picks skipped: this control already missed this value
    rep.opens = cost.opens;
    return rep;
  }

  // ---- work history and education: a form's repeating sections ("Work Experience 1", "Education 1")
  // Workday's Apply Manually path asks each job's title, company, location and From / To month,
  // and each school's name, degree and field of study; the person's profile has them all
  // (payload.history / payload.education, autoapply/history.py). Filled the way the resume-parse
  // path fills them: only empty boxes, a section per entry, newest first, "Add Another" pressed
  // for the next entry while the profile has more (2026-11-16, Uline: six questions asked).
  const SECTION_RES = {
    work: /^(?:work experience|experience|employment(?: history)?|work history|previous employment)\s*#?\s*(\d{1,2})$/i,
    edu: /^(?:education|school)\s*#?\s*(\d{1,2})$/i,
  };
  const ADD_RE = /^(?:\+\s*)?add(?: another)?(?: (?:work experience|experience|education|school|position))?$/i;
  // (2026-12-03, Intuit on Avature) a repeating DATASET: its rows (.datasetField__row) under its own
  // title ("Work experience", "Education"); a row is one entry, numbered in page order
  const DATASET_TITLE = { work: /\b(work experience|employment( history)?|work history|experience|previous employment)\b/i, edu: /\b(education|schools?)\b/i };
  function datasetRows(kind) {
    const out = [];
    const seen = new Set();
    for (const row of qsaDeep(".datasetField__row")) {
      const ds = row.closest(".datasetField, [class*='datasetField ']") || row.parentElement;
      if (!ds || seen.has(ds) || !boxShown(row)) continue;
      const head = qsaSafe(".datasetField__label, h1, h2, h3, h4, h5, h6, legend, [role='heading']", ds).find((h) => !h.closest(".datasetField__row"));
      const title = cleanText(head ? (head.innerText || head.textContent) : "");
      if (!DATASET_TITLE[kind].test(title) || (kind === "work" && DATASET_TITLE.edu.test(title))) continue;
      seen.add(ds);
      const rows = qsaSafe(".datasetField__row", ds).filter(boxShown);
      rows.forEach((r, i) => out.push({ n: i + 1, box: r, heading: head || r, dataset: ds }));
    }
    return out;
  }
  function sectionsOf(kind) {
    { const ds = datasetRows(kind); if (ds.length) return ds; }
    if (_card && _card.kind === kind) { const box = cardForm(); if (box) return [{ n: 1, box, heading: cardHeading(_card.el) || box, card: _card }]; }
    const out = [];
    for (const hd of qsaDeep("h1, h2, h3, h4, h5, h6, [role='heading'], legend")) {
      const m = SECTION_RES[kind].exec(cleanText(hd.textContent));
      if (!m || !boxShown(hd)) continue;
      let box = hd.closest("[role='group'], fieldset, section") || hd.parentElement;
      // the smallest box around the heading that holds the section's own boxes
      for (let i = 0; box && i < 4 && !qsaSafe("input, textarea, select, button", box).length; i++) box = box.parentElement;
      if (box && !out.some((o) => o.box === box)) out.push({ n: Number(m[1]), box, heading: hd });
    }
    return out.sort((a, b) => a.n - b.n);
  }
  // ---- (2026-12-31, JPMorgan on Oracle) FOLDED CARDS: Oracle's Education and Experience sections
  // turn the resume into cards ("Unnamed Major, DePaul University 12/2025"). A card's boxes are not on
  // the page until its Edit is pressed, so a card missing a required box read as a page with nothing
  // left: "Ready to send", and the site refused it. Read from Oracle's own page code (oj-hcm-ce,
  // profile-item-inline): the card is [data-profile-item-tile], marked data-profile-item-invalid=
  // "true" while a box in it is wrong or missing; Edit opens its boxes in .profile-item-content (or a
  // window), one card at a time, and nothing counts until the card's own Save is pressed. The walk
  // opens each such card, fills it from the profile's matching school or job, and saves it.
  const CARD_SEL = "[data-profile-item-tile='true']";
  const CARD_FORM = ".profile-item-content, .app-dialog__container-apply-flow";
  const CARD_ADD = "button.apply-flow-profile-item-tile__new-tile";
  const CARD_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  let _card = null;                          // the card the walk has open: {el, kind, name, k}
  // kind -> how many cards the walk added to a section that came with none (-1: it came with its own).
  // Any other count means the site or the person put cards there too: nothing more is added
  const _cardAdds = {};
  const cardsAll = () => qsaDeep(CARD_SEL).filter(boxShown);
  function cardBad(el) { return el.getAttribute("data-profile-item-invalid") === "true"; }
  // the heading of the section a card (or its Add button) sits in: the nearest one above it
  function cardHeading(el) {
    for (let n = el && el.parentElement, i = 0; n && i < 14; n = n.parentElement, i++) {
      const hs = qsaSafe("h1, h2, h3, h4, h5, h6, [role='heading'], legend", n).filter((h) => boxShown(h) && !h.closest(CARD_FORM)
        && (el.compareDocumentPosition(h) & 2));
      if (hs.length) return hs[hs.length - 1];
    }
    return null;
  }
  function cardKind(el) {
    const t = cleanText((cardHeading(el) || {}).textContent || "");
    return DATASET_TITLE.edu.test(t) ? "edu" : DATASET_TITLE.work.test(t) ? "work" : "";
  }
  // the school or employer on a card, else its title (never Oracle's own "Unnamed ...")
  function cardName(el) {
    const words = (sel) => cleanText(((qsaSafe(sel, el)[0] || {}).textContent) || "");
    const org = words("[class*='summary-subtitle']").replace(/\s*\d{1,2}\/\d{4}.*$|\s*\b(19|20)\d{2}\b.*$/, "").trim();
    const title = words("[class*='summary-title']");
    return org || (/^unnamed\b/i.test(title) ? "" : title);
  }
  function cardLabel(el) {
    const head = cleanText((cardHeading(el) || {}).textContent || "").replace(/\s*\*\s*$/, ""), name = cardName(el);
    return (head && name ? head + ": " + name : head || name || "An entry on this page").slice(0, 90);
  }
  // the boxes of the card that is open now
  function cardForm() {
    return qsaDeep(CARD_FORM).find((f) => boxShown(f) && qsaSafe("input, select, textarea, [role='combobox']", f).some(boxShown)) || null;
  }
  function cardRefs() {
    const f = cardForm();
    return f ? extractForm({}).map((x) => x.ref).filter((r) => { const el = elByRef(r); return !!el && f.contains(el); }) : [];
  }
  // The next card to work on: one the site marks wrong, else (a section that came with no card at
  // all) the next of the profile's own entries. ``have``: how many jobs / schools the profile has.
  // {key, ref, label, kind, add} or null
  function nextCard(have, skip) {
    if (cardForm()) return null;                       // one is open already: the person's own
    const skipped = new Set(skip || []);
    const all = cardsAll();
    for (const el of all) {
      const ref = fieldRef(el);
      if (cardBad(el) && !skipped.has(ref)) return { key: ref, ref, label: cardLabel(el), kind: cardKind(el), add: false };
    }
    for (const b of qsaDeep(CARD_ADD)) {
      if (!boxShown(b) || b.disabled) continue;
      const kind = cardKind(b), n = Math.min(Number((have || {})[kind]) || 0, kind === "work" ? 5 : 3);
      if (!kind || !n) continue;
      const mine = all.filter((el) => cardKind(el) === kind).length;
      if (!(kind in _cardAdds)) _cardAdds[kind] = mine === 0 ? 0 : -1;
      const key = "add-" + kind + "-" + mine;
      if (_cardAdds[kind] === mine && mine < n && !skipped.has(key)) return { key, ref: fieldRef(b), label: cleanText((cardHeading(b) || {}).textContent || ""), kind, add: true, k: mine };
    }
    return null;
  }
  // Open it (its own Edit, or the section's Add) and wait for its boxes.
  async function openCard(ref, o) {
    const el = elByRef(ref);
    if (!el || cardForm()) return { ok: false, why: el ? "another card is open" : "the card is gone" };
    const add = !!(o && o.add);
    const NOT = /\b(delete|remove|view)\b/i;
    const words = (b) => [b.getAttribute("aria-label"), b.title, b.className, b.textContent].join(" ");
    const btn = add || tagOf(el) === "BUTTON" ? el
      : qsaSafe("button, [role='button']", el).filter((b) => boxShown(b) && !b.disabled && !NOT.test(words(b))).sort((a, b) => /edit|change/i.test(words(b)) - /edit|change/i.test(words(a)))[0];
    if (!btn) return { ok: false, why: "no way to open it" };
    _card = { el, kind: cardKind(el), name: add ? "" : cardName(el), k: add ? Number(o.k) || 0 : -1 };
    press(btn);
    for (let t = 0; t < 60 && !cardForm(); t++) await sleep(STEP_MS);
    if (!cardForm()) { _card = null; return { ok: false, why: "it did not open" }; }
    await sleep(STEP_MS * 4);                          // its lists are drawn just after its boxes
    return { ok: true, name: _card.name };
  }
  // Press the open card's own Save, only when none of its required boxes is empty, and wait until
  // the site folds it. {ok, why, left: [labels]}
  async function saveCard() {
    const f = cardForm(), c = _card;
    if (!f || !c) return { ok: false, why: "no card is open" };
    const left = verifyForm().needs.filter((x) => { const el = elByRef(x.ref); return !!el && f.contains(el); }).map((x) => x.label);
    if (left.length) return { ok: false, why: "a required box is empty", left };
    const whole = f.closest(".profile-item-container, [role='dialog']") || f;
    const bs = qsaSafe("button", whole).filter((b) => boxShown(b) && !b.disabled);
    const save = bs.find((b) => b.classList.contains("save-btn") || /profileItemInlineSaveButton|DialogButton$/.test(b.getAttribute("data-qa") || ""))
      || bs.find((b) => /^(save|done|update)$/i.test(cleanText(b.textContent || "")));
    if (!save) return { ok: false, why: "it has no Save" };
    press(save);
    for (let t = 0; t < 80 && cardForm(); t++) await sleep(STEP_MS);
    if (cardForm()) return { ok: false, why: "the site did not take it" };
    _card = null;
    if (c.k >= 0) _cardAdds[c.kind] = c.k + 1;
    await sleep(STEP_MS * 3);
    return { ok: !(c.el.isConnected && c.k < 0 && cardBad(c.el)), why: "" };
  }

  const HIST_LABELS = {
    title: /^(?:job |position |role )?title\b|^position$|^role$/i,
    company: /^(?:company|employer|organi[sz]ation)(?: name)?\b/i,
    location: /^(?:job |work )?(?:location|city)\b/i,
    description: /\b(?:description|responsibilit|duties|summary)\b/i,
    current: /\bcurrent(?:ly)? (?:work|employ)|\bi (?:currently )?work here\b|\bstill (?:work|employed)\b/i,
    school: /\b(?:school|university|college|institution)\b/i,
    degree: /^degree\b|\bdegree (?:type|level|earned)\b|^level of education\b/i,
    field: /\b(?:field of study|major|discipline|area of study)\b/i,
    from: /^(?:from|start(?: date)?|date from|begin)\b/i,
    to: /^(?:to|end(?: date)?|date to|until)\b/i,
  };
  function boxLabel(el) { return cleanLabel(rawLabel(el) || el.getAttribute("aria-label") || ""); }
  function emptyBox(el) { return !String(el.value || "").trim(); }
  // A date segment (Workday's dateSectionMonth-input / dateSectionYear-input spin buttons).
  const SPIN_SEL = "input[role='spinbutton'], input[aria-label='Month'], input[aria-label='Year'], input[aria-label='Day'], "
                 + "input[data-automation-id^='dateSection'][data-automation-id$='-input']";
  const spinPart = (sp) => {
    const w = [sp.getAttribute("aria-label"), sp.getAttribute("data-automation-id"), sp.id].join(" ").toLowerCase();
    return /month/.test(w) ? "m" : /year/.test(w) ? "y" : /day/.test(w) ? "d" : "";
  };
  // What a segment holds: its digits ("" while it shows its own "MM" / "YYYY"). Read from every
  // place a date control keeps it: the box's value, its aria-valuenow / aria-valuetext, and the
  // text Workday draws beside the box (dateSectionMonth-display). A segment that reads as empty
  // while it holds a date would be typed into again, so any of them counts.
  function spinDigits(sp) {
    const of = (t) => String(t == null ? "" : t).replace(/\D/g, "");
    let d = of(sp.value) || of(sp.getAttribute("aria-valuenow")) || of(sp.getAttribute("aria-valuetext"));
    if (!d && sp.parentElement) {
      const shown = qsaSafe("[data-automation-id$='-display']", sp.parentElement)[0];
      if (shown) d = of(shown.textContent);
    }
    return d;
  }
  const pageVisible = () => { try { return document.visibilityState !== "hidden"; } catch (e) { return true; } };
  // One date segment, committed in the page (measured on Workday's CC-305 date at Uline,
  // 2026-11-19): a plain input and change left Workday's own state of the segment empty while the
  // box showed the digits, so the form said "Enter today's date". What commits it, in order:
  // focus; the native setter with "" and an input event of type deleteContentBackward; the
  // native setter with the value and an input event of type insertText carrying it; change;
  // blur; a bubbling focusout. (commitSpins puts 300 ms between segments.)
  function setSpin(sp, text) {
    const view = viewOf(sp);
    const set = Object.getOwnPropertyDescriptor((view.HTMLInputElement || HTMLInputElement).prototype, "value").set;
    const input = (type, data) => {
      try { sp.dispatchEvent(new (view.InputEvent || InputEvent)("input", Object.assign({ bubbles: true, inputType: type }, data != null ? { data } : {}))); }
      catch (e) { sp.dispatchEvent(new (view.Event || Event)("input", { bubbles: true })); }
    };
    try { if (sp.focus) sp.focus(); } catch (e) { /* fine */ }
    set.call(sp, "");
    input("deleteContentBackward");
    set.call(sp, String(text));
    input("insertText", String(text));
    sp.dispatchEvent(new (view.Event || Event)("change", { bubbles: true }));
    try { if (sp.blur) sp.blur(); } catch (e) { /* fine */ }
    try { sp.dispatchEvent(new (view.FocusEvent || FocusEvent)("focusout", { bubbles: true })); }
    catch (e) { sp.dispatchEvent(new (view.Event || Event)("focusout", { bubbles: true })); }
  }
  // The segments of one date, in order, 300 ms apart (the measured pace).
  const SPIN_GAP_MS = 300;
  async function commitSpins(parts) {
    for (let i = 0; i < parts.length; i++) {
      if (i) await sleep(SPIN_GAP_MS);
      setSpin(parts[i].el, parts[i].text);
    }
  }
  // The page's own date error next to a date group ("Enter today's date", "Invalid Date"): a
  // [data-automation-id=errorMessage] or role=alert text in the group or in the boxes around it,
  // up to the first one that holds another date. "" when there is none.
  const DATE_ERR_RE = /date|invalid|required|enter|valid/i;
  function dateError(group) {
    let box = group;
    for (let i = 0; box && i < 4; i++, box = box.parentElement) {
      if (i && qsaSafe(SPIN_SEL, box).some((x) => !group.contains(x))) break;      // another date's area
      for (const e of qsaSafe("[data-automation-id='errorMessage'], [role='alert']", box)) {
        const t = cleanText(e.textContent || "");
        if (t && DATE_ERR_RE.test(t) && boxShown(e)) return t.slice(0, 120);
      }
    }
    return "";
  }
  // Groups re-committed once already (a page whose error does not go away is not tried forever).
  const _recommitted = new WeakSet();
  // Did a typed date land? The digits, in order, anywhere the group keeps them, with whatever
  // separators or padding the page uses ("3", "2026" is there in "03/2026", "current value is
  // 03/2026", "3 2026" and "032026"). Never a digit run that is part of a longer number.
  function dateLanded(group, parts) {
    const re = new RegExp("(?:^|\\D)" + parts.map((p) => "0*" + String(Number(p.text))).join("\\D*") + "(?:\\D|$)");
    const sources = [];
    const spins = qsaSafe(SPIN_SEL, group);
    sources.push(spins.map((x) => String(x.value || "")).join(" / "));
    sources.push(spins.map((x) => String(x.getAttribute("aria-valuenow") || x.getAttribute("aria-valuetext") || "")).join(" / "));
    sources.push(String(group.textContent || ""));
    if (parts.every((p) => p.el.isConnected && Number(spinDigits(p.el)) === Number(p.text) && spinDigits(p.el))) return true;
    return sources.some((t) => re.test(t));
  }
  // The date groups whose segments this pass handed to the shell to type: [{group, parts, ...}].
  // Read back by keysLanded() once the shell has typed, so a date counts as filled only when the
  // page really holds it (2026-11-18: seven date groups were counted as filled on every pass
  // while a popup kept every key from landing).
  let _keyGroups = [];
  // A month / year (/ day) date control: Workday's spinbutton trio, a native date or month input,
  // or one text box that names its format ("MM/YYYY").
  async function fillDate(group, when, label) {
    if (!when || !when.y) return false;
    const mm = when.m ? String(when.m) : "", yy = String(when.y);
    const single = tagOf(group) === "INPUT";
    const spins = single ? [] : qsaSafe(SPIN_SEL, group);
    if (spins.length) {
      // (Until 2026-11-19 these were only typed by the shell with real keys, after a script-set
      // value was seen to show but not be kept on another tenant. That earlier set did not
      // focus, fire change or blur; the recipe below was measured to hold.)
      // Set in the page (measured on a real Workday form, 2026-11-19): focus the segment, give it
      // the value through the native setter with input and change events, blur, and read it
      // back from the box and the text beside it. Real keys through the debugger do not reach a
      // page that is out of sight, so they are only the fallback, and only on a visible page.
      // A group that is complete (every segment holds digits) is the person's: left alone. In an
      // incomplete one a segment holding something else is cleared first.
      if (!boxShown(group)) return false;
      const wanted = [];
      for (const sp of spins) {
        const part = spinPart(sp);
        const v = part === "m" ? mm : part === "y" ? yy : part === "d" ? (when.d ? String(when.d) : "") : "";
        if (v) wanted.push({ el: sp, text: v, want: { memo: "keys:" + v } });
      }
      if (spins.every((sp) => spinDigits(sp))) {
        // (2026-11-19) A complete date is the person's and left alone, unless the page says the
        // date next to it is wrong while the boxes show digits ("Enter today's date": the page's
        // own state never took them). Then the digits it shows are committed once, as they are.
        const err = dateError(group);
        if (!err || _recommitted.has(group)) return false;
        _recommitted.add(group);
        await commitSpins(spins.map((sp) => ({ el: sp, text: spinDigits(sp) })));
        trace(group, "date-recommit");
        const after = dateError(group);
        if (after) return false;
        _gen++; tick(1);
        return true;
      }
      if (!wanted.length) return false;
      const todo = wanted.filter((p) => Number(spinDigits(p.el) || NaN) !== Number(p.text));
      if (!todo.length) return false;
      if (todo.every((p) => missedBefore(p.el, p.want))) { _beat.skipped += todo.length; return false; }
      await commitSpins(todo);
      const left = todo.filter((p) => Number(spinDigits(p.el) || NaN) !== Number(p.text));
      trace(group, "date-set-" + (todo.length - left.length) + "-of-" + todo.length);
      if (!left.length) { _gen++; tick(1); return true; }
      // the page did not take the value from script: real keys, where they can reach it
      if (pageVisible() && left.every((p) => !spinDigits(p.el))) {
        for (const p of left) _keyOps.push({ ref: fieldRef(p.el), text: p.text });
        _keyGroups.push({ group, parts: left, from: _from, section: _section, label: label || "", words: dateWords(when) });
        return "keys";
      }
      for (const p of left) noteMiss(p.el, p.want, false);
      return false;
    }
    const box = single ? (emptyBox(group) ? group : null)
      : qsaSafe("input", group).find((i) => !/^(hidden|checkbox|radio|button|submit)$/i.test(i.type || "") && emptyBox(i));
    if (!box) return false;
    const t = String(box.type || "").toLowerCase(), pad = (x) => String(x).padStart(2, "0");
    const m2 = pad(when.m || 1), d2 = pad(when.d || 1);
    const ph = String(box.placeholder || box.getAttribute("aria-label") || "").toUpperCase();
    let v = "";
    if (t === "month") v = yy + "-" + m2;
    else if (t === "date") v = yy + "-" + m2 + "-" + d2;
    else if (/MM\W*DD\W*YYYY/.test(ph)) v = m2 + "/" + d2 + "/" + yy;
    else if (/MM\W*YYYY/.test(ph)) v = m2 + "/" + yy;
    else if (/^YYYY$/.test(ph.trim())) v = yy;
    else return false;
    setNativeValue(box, v);
    return true;
  }
  // Workday names its date fields: formField-startDate / -endDate (month and year) for a job,
  // formField-firstYearAttended / -lastYearAttended (a year) for a school. Found by that name
  // inside the section (the numbers in Workday's ids are not positions: never built from one).
  const DATE_FIELD_IDS = { from: ["formField-startDate", "formField-firstYearAttended"], to: ["formField-endDate", "formField-lastYearAttended"] };
  function dateGroup(box, re) {
    const side = re === HIST_LABELS.from ? "from" : re === HIST_LABELS.to ? "to" : "";
    for (const id of (DATE_FIELD_IDS[side] || [])) {
      const g = qsaSafe("[data-automation-id='" + id + "']", box)[0];
      if (g && qsaSafe(SPIN_SEL, g).length) return g;
    }
    for (const g of qsaSafe("fieldset, [role='group']", box)) {
      const lg = g.querySelector("legend, [role='heading'], label");
      if (lg && re.test(cleanLabel(lg.textContent)) && g !== box) return g;
    }
    for (const el of qsaSafe("input", box)) {
      if (re.test(boxLabel(el)) && !/^(hidden|checkbox|radio)$/i.test(el.type || "")) return el.closest("fieldset, [role='group']") || el.parentElement;
    }
    return null;
  }
  // ---- (2026-12-03, Tyson Foods: every From / To month came out "02") a date is ONE answer ------
  // The walk typed each segment as a text box: in the empty Year its select-all and Backspace
  // stepped back into the Month and erased it, then the year's "2026" went into the Month ("2" is
  // no month's first digit, so Workday wrote "02" and moved on). A date's segments are now typed
  // together by the shell (wd_input.js typeDate): a real press on a segment, Backspace only while
  // that segment itself holds digits, its digits, and then the WHOLE date read back.
  function segGroupOf(sp) {
    let best = sp.parentElement || sp;
    for (let n = sp.parentElement, i = 0; n && i < 6; n = n.parentElement, i++) {
      const parts = qsaSafe(SPIN_SEL, n).map(spinPart);
      if (parts.length > 3 || new Set(parts).size !== parts.length) break;
      best = n;
      if (/^formField-/.test(n.getAttribute("data-automation-id") || "") || tagOf(n) === "FIELDSET") break;
    }
    return best;
  }
  function segOf(ref) {
    const el = elByRef(ref);
    if (!el) return null;
    if (el.matches && el.matches(SPIN_SEL)) return el;
    return qsaSafe(SPIN_SEL, el)[0] || null;
  }
  const isDateSeg = (el) => !!el && tagOf(el) === "INPUT" && !!(el.matches && el.matches(SPIN_SEL));
  function dateLabelOf(sp) {
    const box = sp.closest("[data-automation-id^='formField'], fieldset") || segGroupOf(sp);
    const lab = box ? qsaSafe("legend, label", box).find((l) => cleanLabel(l.textContent)) : null;
    return lab ? cleanLabel(lab.textContent) : boxLabel(sp);
  }
  // (2026-12-31, Capital One) is the date required? Its star (or aria-required) is on the date's own
  // label or box, never on its Month and Year boxes, so an empty one read as optional.
  function dateRequired(sp) {
    const g = segGroupOf(sp), box = sp.closest("[data-automation-id^='formField'], fieldset") || g;
    if ([sp, g, box].some((n) => n && n.getAttribute("aria-required") === "true")) return true;
    return qsaSafe("legend, label", box).some((l) => REQUIRED_MARK.test(cleanText(l.textContent || "")) || REQUIRED_CLASS.test(String(l.className || "")));
  }
  // The date a segment belongs to, brought into view: {ok, segs: [{part, ref, x, y, have,
  // focused}], label, err}
  function dateInfo(ref, o) {
    const sp = segOf(ref);
    if (!sp) return { ok: false };
    const g = segGroupOf(sp);
    if (!(o && o.still) && !wdInView(g)) { try { g.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); } catch (e) { /* fine */ } }
    const act = deepActive();
    const segs = qsaSafe(SPIN_SEL, g).filter(boxShown).map((x) => {
      const r = x.getBoundingClientRect();
      return { part: spinPart(x), ref: fieldRef(x), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), have: spinDigits(x), focused: act === x };
    });
    return { ok: segs.length > 0, segs, label: dateLabelOf(sp), err: dateError(g) };
  }
  // Which segment of the date holds the caret now ("m" / "d" / "y", "" for none).
  function dateFocus(ref) {
    const sp = segOf(ref);
    if (!sp) return "";
    const act = deepActive();
    const hit = qsaSafe(SPIN_SEL, segGroupOf(sp)).find((x) => x === act);
    return hit ? spinPart(hit) : "";
  }
  // The read-back of a whole date: every segment it was meant to hold, compared as numbers
  // ("3" is "03"). {ok, segs: [{part, have, want, ok}], err}
  function dateCheck(ref, when) {
    const sp = segOf(ref);
    if (!sp) return { ok: false, segs: [], err: "", why: "the date is gone" };
    const g = segGroupOf(sp);
    const segs = [];
    for (const x of qsaSafe(SPIN_SEL, g)) {
      const part = spinPart(x);
      const want = Number((when || {})[part]) || 0;
      if (!want) continue;
      const have = spinDigits(x);
      segs.push({ part, have, want: String(want), ok: !!have && Number(have) === want });
    }
    return { ok: segs.length > 0 && segs.every((x) => x.ok), segs, err: dateError(g) };
  }
  // For the walk: which of these refs are date segments, and the date each belongs to (its first
  // segment's ref). {ref: {part, key}}
  function dateSegs(refs) {
    const out = {};
    for (const r of refs || []) {
      const el = elByRef(r);
      if (!isDateSeg(el)) continue;
      const first = qsaSafe(SPIN_SEL, segGroupOf(el))[0] || el;
      out[r] = { part: spinPart(el), key: fieldRef(first), label: dateLabelOf(el) };
    }
    return out;
  }
  // A date set the page's own way (a frame, or the second way): the measured recipe per segment.
  async function setDate(ref, when) {
    const sp = segOf(ref);
    if (!sp) return { ok: false, segs: [] };
    if (!qsaSafe(SPIN_SEL, segGroupOf(sp)).some(boxShown)) return { ok: false, segs: [], hidden: true };   // gone from view (a current job's To)
    const parts = qsaSafe(SPIN_SEL, segGroupOf(sp)).map((x) => ({ el: x, text: String(Number((when || {})[spinPart(x)]) || "") }))
      .filter((p) => p.text && p.text !== "0").map((p) => Object.assign(p, { text: spinPart(p.el) === "y" ? p.text : p.text.padStart(2, "0") }));
    await commitSpins(parts);
    await sleep(STEP_MS);
    return dateCheck(ref, when);
  }

  // After the shell typed the queued date segments: which date groups now hold what was typed.
  // A group that does is counted and logged as filled; a segment that does not is remembered as
  // a miss (tried once more after the form changes, then left for the person or the agent).
  function keysLanded() {
    const out = { landed: 0, missed: 0 };
    for (const g of _keyGroups) {
      if (g.group.isConnected && dateLanded(g.group, g.parts)) {
        out.landed++; _gen++; tick(1);
        const was = [_from, _section];
        _from = g.from; _section = g.section;
        logFill(g.group, "", g.words, g.label);
        _from = was[0]; _section = was[1];
      } else {
        out.missed++;
        for (const p of g.parts) noteMiss(p.el, p.want, false);
      }
    }
    _keyGroups = [];
    trace(null, "keys-landed-" + out.landed + "-missed-" + out.missed);
    return out;
  }
  const SEARCH_MEMO = { memo: "search" };
  const _searchBox = new Map();              // ref -> the field's container
  // The shell's real-input search, as the fallback of the in-page one (a visible page only).
  function shellSearch(el, op) {
    if (popupStuckFor(el) || stuckShowing() || _searchOps.some((o) => o.ref === op.ref)) return false;
    _searchOps.push(op);
    const box = el.closest && el.closest("[data-automation-id='multiselectInputContainer'], [data-automation-id='multiSelectContainer'], [data-automation-id^='formField']");
    if (box) _searchBox.set(op.ref, box);
    return true;
  }
  function searchEl(ref) {
    const el = elByRef(ref);
    if (el && el.isConnected) return el;
    const box = _searchBox.get(ref);
    if (!box || !box.isConnected) return null;
    const again = qsaSafe("input[data-uxi-widget-type='selectinput'], input[type='text'], input:not([type])", box).find(boxShown);
    if (!again) return null;
    try { again.setAttribute("data-tailor-ref", ref); } catch (e) { return null; }
    return again;
  }
  // ---- Workday's prompt fields (School, Field of Study, Skills), searched IN THE PAGE.
  // Measured on a real Workday form (2026-11-19), with the pane out of sight:
  //   * the prompt is input[data-uxi-widget-type=selectinput] in multiselectInputContainer;
  //   * the search runs on Enter: the query set through the native setter, then keydown /
  //     keypress / keyup for Enter on that input. One to three seconds later the choices appear
  //     in div[role=listbox][data-automation-id=activeListContainer] (each a promptOption), or
  //     "No Items.";
  //   * a click() on the wanted promptOption picks it: the list closes, the input clears, and a
  //     selectedItem pill appears in the field;
  //   * Escape and blur do not close an open list; a press and click somewhere else does, and
  //     so does Tab on the input. The prompt's icon is never clicked;
  //   * real keys and clicks through the debugger do not reach a page that is out of sight.
  // No dialog is involved, so none is looked for here. Bounded: at most 3 queries, each waited
  // PROMPT_MS for its choices, all inside the phase budget; a list searched once on this page
  // is not searched again (the shared miss memory). Returns how many choices reached the field.
  const PROMPT_MS = { results: 5000, none: 2000, silent: 3500, took: 2500 };
  let _promptScale = 1;                       // tests shorten the waits (fillAsync opts.promptMs)
  const pms = (k) => Math.max(100, Math.round(PROMPT_MS[k] * _promptScale));
  const untilMs = (ms) => { const t = Date.now() + ms; return _deadline ? Math.min(t, _deadline) : t; };
  // The list a prompt's search shows: Workday's activeListContainer first, else the usual lookup.
  function promptListOpen(el) {
    const doc = el.ownerDocument || document;
    return qsaSafe("[data-automation-id='activeListContainer']", doc).some(boxShown) || optionsFor(el).length > 0;
  }
  function promptPicked(el) {
    const n = chosenPills(el).length;
    if (n) return n;
    // "1 item selected, <label>" beside the input
    let node = el;
    for (let i = 0; i < 4 && node.parentElement; i++) {
      node = node.parentElement;
      if (otherCombo(node, el)) break;
      const a = qsaSafe("[data-automation-id='promptAriaInstruction']", node)[0];
      if (a) { const m = /^\s*(\d+)\s+items?\s+selected/i.exec(a.textContent || ""); return m ? Number(m[1]) : 0; }
    }
    return 0;
  }
  // Close the prompt's list as a person would: a press and click on a heading above (it takes
  // no input and opens nothing), then Tab on the input. Checked after each.
  async function closePromptList(el) {
    if (!promptListOpen(el)) return true;
    const doc = el.ownerDocument || document;
    let spot = null;
    for (const hd of qsaSafe("h1, h2, h3, h4, h5, h6, [role='heading']", doc)) {
      if (!boxShown(hd) || hd.closest("[role='listbox'], [role='dialog'], button, a, label")) continue;
      if (precedes(hd, el)) spot = hd;
    }
    press(spot || doc.body);
    for (const end = untilMs(300); promptListOpen(el) && Date.now() < end;) await sleep(STEP_MS);
    if (!promptListOpen(el)) return true;
    const tab = { key: "Tab", code: "Tab", keyCode: 9, which: 9 };
    fire(el, "keydown", tab); fire(el, "keyup", tab);
    for (const end = untilMs(300); promptListOpen(el) && Date.now() < end;) await sleep(STEP_MS);
    return !promptListOpen(el);
  }
  // spec: {queries, score(text) -> number, max?, kind}. -> {picked, registered, closed}
  async function promptSearch(el, spec) {
    const out = { picked: 0, registered: false, closed: true };
    if (missedBefore(el, SEARCH_MEMO) || popupStuckFor(el) || stuckShowing()) { _beat.skipped++; out.skipped = true; return out; }
    if (over()) return out;
    noteMiss(el, SEARCH_MEMO, true);                       // searched once on this page, whatever comes of it
    const t0 = Date.now();
    const before = promptPicked(el);
    const enter = { key: "Enter", code: "Enter", keyCode: 13, which: 13 };
    const max = spec.max || 1;
    for (const q of (spec.queries || []).slice(0, spec.maxQueries || 3)) {
      if (over() || out.picked >= max) break;
      _robustUntil = Date.now() + pms("results") + 1000;   // these waits do not rest on page timers alone
      // a list still open from the query before is closed first, so this query's own list is
      // told apart from it (the same "No Items." twice looks like no answer at all)
      if (promptListOpen(el)) await closePromptList(el);
      // click and focus first; what that alone brings up (a list of first choices on some pages)
      // is not the search's answer, so the list is read after it and before the query goes in
      try { choiceClick(el); if (el.focus) el.focus(); } catch (e) { /* fine */ }
      const sig = listSig(el), wasOpen = promptListOpen(el), node0 = listboxFor(el);
      setNativeValue(el, String(q));
      fire(el, "keydown", enter); fire(el, "keypress", enter); fire(el, "keyup", enter);
      // wait for the choices: the list changed and holds some; "No Items." only after a while;
      // nothing at all for long enough means the page did not take the Enter
      const tq = Date.now(), end = untilMs(pms("results"));
      let best = null, reacted = false, seen = 0, lastSig = "", steady = 0;
      while (Date.now() < end) {
        await sleep(STEP_MS * 2);
        const opts = optionsFor(el).filter((o) => !optionTicked(o));
        seen = opts.length;
        const now = listSig(el);
        steady = now === lastSig ? steady + 1 : 0; lastSig = now;
        reacted = reacted || listSig(el) !== sig || (!wasOpen && promptListOpen(el)) || (wasOpen && listboxFor(el) !== node0);
        if (reacted && opts.length) {
          for (const o of opts) {
            const sc = spec.score(optionText(o));
            if (sc > 0 && (!best || sc > best.sc || (sc === best.sc && optionText(o).length < optionText(best.o).length))) best = { o, sc };
          }
          if (best) break;
          // choices, none fitting: decided once the list has stood still for a moment (waiting
          // the whole "No Items." time on every such query used up the fill's budget)
          if (!loading(el) && (steady >= 4 || Date.now() - tq >= pms("none"))) break;
        }
        if (reacted && !opts.length && Date.now() - tq >= pms("none")) break;   // "No Items.", and it stayed
        if (!reacted && Date.now() - tq >= pms("silent")) break;
      }
      out.registered = out.registered || reacted;
      // (how many choices came back, never what they say)
      trace(el, "prompt-query-" + (best ? "fit" : reacted ? "no-fit" : "silent") + "-of-" + seen, Date.now() - tq);
      if (!reacted) break;                                 // the page does not take a script's Enter: no further query
      if (!best) continue;
      const shown = cleanText(best.o.textContent), had = promptPicked(el);
      try { if (!choiceClick(best.o)) press(best.o); } catch (e) { press(best.o); }
      for (const stop = untilMs(pms("took")); promptPicked(el) <= had && Date.now() < stop;) await sleep(STEP_MS);
      if (promptPicked(el) <= had && best.o.isConnected) {      // the row's own box, then the full press
        const box = best.o.querySelector("input[type='radio'], input[type='checkbox']");
        press(box || best.o);
        for (const stop = untilMs(600); promptPicked(el) <= had && Date.now() < stop;) await sleep(STEP_MS);
      }
      if (promptPicked(el) > had) { out.picked++; _gen++; tick(1); logFill(el, spec.from || "", shown); }
    }
    if (isTextBox(el) && el.value && !out.picked) setNativeValue(el, "");     // no stray search text behind
    out.closed = await closePromptList(el);
    if (!out.closed) _trouble.set(el, "left-open"); else _trouble.delete(el);
    out.picked = Math.max(out.picked, promptPicked(el) - before);
    trace(el, "prompt-" + (out.closed ? "closed" : "left-open") + "-picked-" + out.picked, Date.now() - t0);
    return out;
  }
  // "X University" <-> "University of X", with and without a leading "The": at most 3 queries.
  function schoolQueries(name) {
    const base = String(name || "").trim().replace(/\s+/g, " ");
    const out = [];
    const add = (q) => { q = String(q || "").trim(); if (q && !out.some((x) => canon(x) === canon(q))) out.push(q); };
    add(base);
    const bare = base.replace(/^the\s+/i, "");
    add(bare);
    let m = /^university of (.+)$/i.exec(bare);
    if (m) add(m[1] + " University");
    m = /^(.+) university$/i.exec(bare);
    if (m) add("University of " + m[1]);
    add(base.split(",")[0]);
    return out.slice(0, 3);
  }
  async function fillSection(sec, item, kind) {
    let n = 0;
    const inputs = qsaSafe("input, textarea", sec.box).filter((el) => !inPopupList(el) && !el.disabled && !el.readOnly
      && !/^(hidden|file|radio|submit|button)$/i.test(el.type || ""));
    const textFor = kind === "work"
      ? { title: item.title, company: item.company, location: item.location, description: item.description }
      : { school: item.school };
    for (const el of inputs) {
      if (over()) break;
      if (el.getAttribute("role") === "spinbutton") continue;
      const lab = boxLabel(el);
      if (!lab) continue;
      if (String(el.type || "").toLowerCase() === "checkbox") {
        if (kind === "work" && item.current && HIST_LABELS.current.test(lab) && !el.checked) { press(el); await sleep(STEP_MS * 4); n++; }
        continue;
      }
      if (kind === "edu" && HIST_LABELS.field.test(lab)) continue;            // a list, below
      const key = Object.keys(textFor).find((k) => HIST_LABELS[k].test(lab));
      if (!key || !textFor[key] || !emptyBox(el)) continue;
      if (isPromptInput(el)) {                                                 // Workday's prompt: searched in the page
        if (chosenPills(el).length) continue;
        const want = textFor[key], sc = answerScorer(want);
        const r = await promptSearch(el, { kind: "school", queries: schoolQueries(want), score: sc, from: "history" });
        if (r.picked) { n++; continue; }
        if (r.registered || r.skipped) continue;
        // the page did not take a script's Enter: the list as it filters while typing, as before
        const r2 = await pickCombo(el, { text: want, score: sc, freeText: true });
        if (r2.ok) { n++; logFill(el); }
        continue;
      }
      if (isWidgetInput(el)) {                                                 // a search list (School on some sites)
        const r = await pickCombo(el, { text: textFor[key], score: answerScorer(textFor[key]), freeText: true });
        if (r.ok) { n++; logFill(el); }
        continue;
      }
      setNativeValue(el, textFor[key]); markFilled(el); n++;
    }
    // (a date typed by the shell is counted by keysLanded once it is really there)
    const from = dateGroup(sec.box, HIST_LABELS.from);
    if (from && (await fillDate(from, item.start, "From")) === true) { n++; logFill(from, "", dateWords(item.start), "From"); }
    if (!item.current) {
      const to = dateGroup(sec.box, HIST_LABELS.to);
      if (to && (await fillDate(to, item.end, "To")) === true) { n++; logFill(to, "", dateWords(item.end), "To"); }
    }
    if (kind === "edu") {
      const lv = { doctorate: /doctor|ph\.?\s?d/i, masters: /master|\bm\.?s\.?\b|\bmba\b|graduate degree/i,
                   bachelors: /bachelor|\bb\.?[sa]\.?\b|undergraduate degree/i, associates: /associate/i,
                   "high school": /high school|secondary/i }[item.level || ""];
      for (const el of qsaSafe("select", sec.box)) {
        if (!HIST_LABELS.degree.test(boxLabel(el)) || !lv) continue;
        if (pickSelectOption(el, (t) => lv.test(t))) n++;           // marked (and logged) inside
      }
      for (const el of comboboxes().filter((c) => sec.box.contains(c))) {
        if (over()) break;
        const lab = widgetLabel(el);
        if (comboValue(el) || chosenPills(el).length) continue;
        if (HIST_LABELS.degree.test(lab) && lv) {
          const r = await pickCombo(el, { score: (t) => (lv.test(t) ? 50 - Math.min(9, t.length / 20) : 0), memo: "re:" + lv.source });
          if (r.ok) { n++; logFill(el); }
        } else if (HIST_LABELS.field.test(lab) && (item.field || item.level)) {
          if (isPromptInput(el)) {
            // searched in the page; only when the page does not take a script's Enter, and can
            // be reached by real keys (it is visible), is the shell asked to search it
            const op = fieldSearch(el, item);
            const r = await promptSearch(el, { kind: "field", queries: op.queries, score: (t) => subjectScore(op.want, t), from: "closest" });
            if (r.picked) n++;
            else if (!r.registered && !r.skipped && pageVisible()) shellSearch(el, op);
            continue;
          }
          if (!item.field) continue;
          const r = await pickCombo(el, { text: item.field, score: answerScorer(item.field) });
          if (r.ok) { n++; logFill(el); }
        }
      }
    }
    return n;
  }
  function addButtonFor(kind, last) {
    if (last && last.card) return null;
    if (last && last.dataset) {
      const own = qsaSafe("button, [role='button'], a", last.dataset).find((b) => !b.closest(".datasetField__row")
        && /^(?:\+\s*)?add\b/i.test(cleanText(b.textContent || b.getAttribute("aria-label") || "")) && boxShown(b) && !b.disabled);
      return own || null;
    }
    // The "Add Another" (or "Add") of this kind's own list: in the smallest box around the last
    // section that has one, and never inside another kind's list.
    for (let box = last.box.parentElement, i = 0; box && i < 4; box = box.parentElement, i++) {
      const other = Object.keys(SECTION_RES).filter((k) => k !== kind);
      const btn = qsaSafe("button, [role='button']", box).find((b) => ADD_RE.test(cleanText(b.textContent || b.getAttribute("aria-label") || ""))
        && !last.box.contains(b) && boxShown(b) && !b.disabled);
      if (btn) {
        const heads = qsaSafe("h1, h2, h3, h4, h5, h6, [role='heading'], legend", box).map((h) => cleanText(h.textContent));
        if (heads.some((t) => other.some((k) => SECTION_RES[k].test(t)))) return null;
        return btn;
      }
    }
    return null;
  }
  // ---- search lists the page fills only on a real Enter (Workday's Field of Study and Skills:
  // a typed word filters nothing until Enter, and a script's Enter is ignored). The engine names
  // them ({ref, queries, want | items}); the shell types each query with real keys and presses
  // Enter, then searchChoice picks the best real option here. Both are OPTIONAL questions: no
  // fitting option leaves them empty, never a question for the person.
  function isSearchBox(el) {
    return el.getAttribute("data-uxi-widget-type") === "selectinput"
      && (el.getAttribute("enterkeyhint") === "search" || el.getAttribute("data-automation-id") === "searchBox"
          || /^search\b/i.test(el.getAttribute("placeholder") || ""));
  }
  const GENERIC_WORDS = new Set(["and", "of", "in", "the", "for", "with", "general", "studies", "study", "science",
    "sciences", "arts", "art", "degree", "program", "other", "s", "a", "an", "to"]);
  const words = (t) => canon(t).split(" ").filter((w) => w && !GENERIC_WORDS.has(w));
  // The subject words the person's degree supports: its field, plus what the degree's own name
  // says (an MBA is Business Administration).
  function fieldWords(item) {
    let t = String(item.field || "");
    if (/\bmba\b|business administration/i.test(String(item.degree || ""))) t += " business administration";
    return [...new Set(words(t))];
  }
  function fieldSearch(el, item) {
    const want = fieldWords(item);
    const own = words(item.field || "");
    const queries = [];
    if (item.field) queries.push(String(item.field));
    for (const w of own.slice().sort((a, b) => b.length - a.length)) if (!queries.some((q) => canon(q) === w)) queries.push(w);
    // At most three, and what the degree's own name says is always among them: the field as the
    // person wrote it, its longest word, then "Business Administration" for an MBA (a field of
    // two words used to push that one out, and "Business Administration/Management" was never
    // even listed; a real Workday form, 2026-11-19), else the next word.
    const mba = want.includes("administration") && !queries.some((q) => canon(q) === "business administration");
    const out = queries.slice(0, mba ? 2 : 3);
    if (mba) out.push("Business Administration");
    return { ref: fieldRef(el), kind: "field", want, queries: out, label: widgetLabel(el) };
  }
  // How well an option fits the subject words. An option whose own words are all supported
  // ("Economics" for "Economics and Sociology"; "Business Administration/Management" for an MBA,
  // "management" and "administration" adding nothing) fits best; one that shares two subject
  // words and adds one ("Business Analytics and Data Science") fits less; a choice that adds a
  // subject the degree does not name ("Agricultural Economics", "Agricultural Business and
  // Management") never fits: on 2026-11-16 a single shared word picked both of those at Uline.
  const SOFT_SUBJECT = new Set(["management", "administration", "general", "studies"]);
  function subjectScore(want, text) {
    const ow = words(text);
    if (!ow.length) return 0;
    const shared = ow.filter((w) => want.includes(w)).length;
    if (!shared) return 0;
    const extra = ow.filter((w) => !want.includes(w) && !SOFT_SUBJECT.has(w));
    if (!extra.length) return 100 + shared * 5 - (ow.length - shared);
    if (shared >= 2 && extra.length === 1) return 60 + shared;
    return 0;
  }
  // The pills of THIS control only: the walk up stops at a box that holds another dropdown (a
  // school's pill is not the Field of Study's answer, nor a reason to skip the Skills list).
  function chosenPills(el) {
    let node = el;
    for (let i = 0; i < 6 && node.parentElement; i++) {
      node = node.parentElement;
      if (otherCombo(node, el)) break;
      const pills = qsaSafe("[data-automation-id='selectedItem'], [aria-label*='items selected' i] [role='option']", node);
      if (pills.length) return pills.map((p) => cleanText(p.textContent));
    }
    return [];
  }
  // One search the shell runs: what the control held before, what was ticked, whether its list
  // ever showed a choice (so a search with nothing fitting is not run again on this page).
  const _searches = new Map();               // ref -> {before, saw}
  function searchState(ref, el) {
    let st = _searches.get(ref);
    if (!st) { st = { before: chosenPills(el).length, saw: false }; _searches.set(ref, st); }
    return st;
  }
  const optionTicked = (o) => {
    const b = o.querySelector("input[type='radio'], input[type='checkbox']");
    return o.getAttribute("aria-selected") === "true" || o.getAttribute("aria-checked") === "true" || !!(b && b.checked);
  };
  // ---- the shell's search, page side. EVERY function here is synchronous: the shell does the
  // waiting, with its own timers. (The first version waited inside the page; on the real page
  // the focus call never answered, a good fill was reported as a hang and thrown away.)
  // The order the shell calls them in, per query:
  //   searchTarget   where to click; starts watching the page for what the click brings up
  //   searchFocus    polled for up to about a second: claims the popup once it shows, and on the
  //                  last poll puts the focus where the query is typed
  //   searchChoice   presses the best real option (searchTook says when the pick has shown)
  // and once per field: searchClose (step 0..2, then -1 to look), then closeSearch for the count.
  //
  // What counts as this search's popup: something that was NOT showing before the click and is
  // not around the control: a role=dialog / aria-modal box, one of Workday's popup containers,
  // or any new box holding both a search box and a list. It may render late or in a portal at
  // the end of <body>: a MutationObserver notes what the page adds after the click.
  const LOOSE_POPUP_SEL = POPUP_SEL + ", [data-automation-id='popupContent'], [data-automation-id='activeListContainer'], "
    + "[data-automation-id='promptSearchPopup'], [data-automation-id='wd-popup']";
  const SEARCH_INPUT_SEL = "input[data-uxi-widget-type='selectinput'], [data-automation-id='searchBox'], "
    + "[data-automation-id='monikerSearchBox'], input[type='search'], input[placeholder^='Search' i]";
  const LIST_PART_SEL = "[role='listbox'], [role='option'], [data-automation-id='promptOption'], [data-automation-id='promptLeafNode']";
  const SEARCH_CLAIM_MS = 5000;
  let _watch = null;                          // {ref, el, before, shownBefore, added, at, obs}
  const _trouble = new Map();                 // control -> why its search did not finish (leftover names it)
  function stopWatch() {
    if (_watch && _watch.obs) { try { _watch.obs.disconnect(); } catch (e) { /* fine */ } }
    _watch = null;
  }
  function startWatch(ref, el) {
    stopWatch();
    const w = { ref, el, before: new Set(pickerPopups()), shownBefore: new Set(qsaDeep(LOOSE_POPUP_SEL).filter(boxShown)),
                added: [], at: Date.now(), obs: null };
    const take = (recs) => {
      for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1 && w.added.length < 200) w.added.push(n);
    };
    try {
      const doc = el.ownerDocument || document;
      w.obs = new MutationObserver(take);
      w.take = take;
      w.obs.observe(doc.body, { childList: true, subtree: true });
    } catch (e) { w.obs = null; }
    _watch = w;
    return w;
  }
  const watchFor = (ref) => {
    const w = _watch && _watch.ref === ref && Date.now() - _watch.at < SEARCH_CLAIM_MS ? _watch : null;
    if (w && w.obs && w.take) { try { w.take(w.obs.takeRecords()); } catch (e) { /* fine */ } }
    return w;
  };
  const holdsForm = (c) => qsaSafe("textarea, select, input[type='file'], input[type='password']", c).length > 0
    || qsaSafe("input", c).filter((i) => !/^(hidden|checkbox|radio|button|submit)$/i.test(i.type || "") && !inPopupList(i)).length > 1;
  // The popup this click brought up, if any: claimed for the control and returned.
  function claimFromWatch(el, w) {
    const own = ourPopupFor(el);
    if (own) return own;
    const found = [];
    const add = (c) => { if (c && !found.includes(c) && c.isConnected && boxShown(c) && !c.contains(el) && !_stuck.has(c) && !holdsForm(c)) found.push(c); };
    for (const p of pickerPopups()) if (!w.before.has(p)) add(p);
    const hasSearch = (x) => qsaSafe(SEARCH_INPUT_SEL, x).some(boxShown);
    const hasList = (x) => qsaSafe(LIST_PART_SEL, x).length > 0;
    for (const a of w.added) {
      if (!a.isConnected || a.contains(el) || ofControl(a, el)) continue;
      let c = null;
      if (a.matches && a.matches(LOOSE_POPUP_SEL)) c = a;
      if (!c) c = qsaSafe(LOOSE_POPUP_SEL, a).find((x) => boxShown(x) && !w.shownBefore.has(x)) || null;
      if (!c) {                                             // content added into a container that was not showing before
        const anc = a.closest ? a.closest(LOOSE_POPUP_SEL) : null;
        if (anc && !w.shownBefore.has(anc)) c = anc;
      }
      if (c && !(hasList(c) || hasSearch(c))) c = null;
      if (!c && hasSearch(a) && hasList(a)) c = a;
      add(c);
    }
    const outer = found.filter((d) => !found.some((o) => o !== d && o.contains(d)));
    const pick = outer.find((c) => popupSearchBox(c)) || outer[0] || null;
    if (!pick) return null;
    _popupOf.set(el, pick);
    _passOurs.set(pick, el);
    trace(el, "popup-claimed");
    return pick;
  }
  // For the debug log, when a click brought up nothing we could claim: what the page added
  // (tag, role, data-automation-id of up to 5 elements; never their text).
  function describeAdded(w) {
    const tops = w.added.filter((a) => a.isConnected && !w.added.some((o) => o !== a && o.contains(a)));
    return tops.slice(0, 5).map((a) => String(a.tagName || "").toLowerCase()
      + (a.getAttribute("role") ? "[role=" + String(a.getAttribute("role")).slice(0, 30) + "]" : "")
      + (a.getAttribute("data-automation-id") ? "[aid=" + String(a.getAttribute("data-automation-id")).slice(0, 40) + "]" : "")
      + (boxShown(a) ? "" : "(hidden)"));
  }
  // Something the click brought up that is still showing and looks like a list or a search box,
  // though it could not be claimed.
  // Part of the control itself (its own box, its chosen pills): never a popup, never a stray list.
  function ofControl(a, el) {
    if (a.closest && a.closest("[data-automation-id='selectedItemList'], [data-automation-id='selectedItem'], [aria-label*='items selected' i]")) return true;
    let node = el;
    for (let i = 0; i < 4 && node.parentElement; i++) {
      node = node.parentElement;
      if (otherCombo(node, el)) break;
      if (node.contains(a)) return true;
    }
    return false;
  }
  function unclaimedShowing(w) {
    if (!w) return false;
    return w.added.some((a) => a.isConnected && boxShown(a) && !a.contains(w.el) && !ofControl(a, w.el)
      && (qsaSafe(LIST_PART_SEL, a).length > 0 || qsaSafe(SEARCH_INPUT_SEL, a).some(boxShown)
          || (a.matches && a.matches(LIST_PART_SEL + ", " + SEARCH_INPUT_SEL))));
  }
  const isTextBox = (x) => !!x && tagOf(x) === "INPUT" && !/^(hidden|checkbox|radio|button|submit|file)$/i.test(x.type || "");
  // null: nothing to click (the control is gone, or a popup would not close before).
  function searchTarget(ref) {
    const el = searchEl(ref);
    if (!el || popupStuckFor(el) || stuckShowing()) return null;
    searchState(ref, el);
    // searched once on this page, whatever comes of it; and not finished until closeSearch says so
    noteMiss(el, SEARCH_MEMO, true);
    if (!_trouble.has(el)) _trouble.set(el, "unfinished");
    const pop = ourPopupFor(el);
    const w = startWatch(ref, el);
    if (!pop) _preOpen.set(el, { pick: w.before, shown: w.shownBefore });
    const t = (pop && popupSearchBox(pop)) || el;
    try { t.scrollIntoView({ block: "center", inline: "nearest" }); } catch (e) { /* fine */ }
    const b = t.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, popup: !!pop };
  }
  // After the shell's click. Not final: only looks (has the popup shown yet?). Final: the focus
  // goes where the query is typed: the popup's own search box; with no popup, the control's own
  // input (an inline list), unless the page itself has moved the focus into a new text box.
  // {popup, focused, added?}  (``added`` only for the debug log, when nothing was claimed)
  function searchFocus(ref, final) {
    const el = searchEl(ref);
    if (!el) return { popup: false, focused: false, gone: true };
    const doc = el.ownerDocument || document;
    const w = watchFor(ref);
    const pop = ourPopupFor(el) || (w ? claimFromWatch(el, w) : null);
    if (!final) return { popup: !!pop, focused: doc.activeElement === el };
    let t = (pop && popupSearchBox(pop)) || el;
    const act = doc.activeElement;
    if (!pop && act !== el && isTextBox(act) && w && w.added.some((a) => a === act || a.contains(act))) t = act;
    try { if (doc.activeElement !== t) t.focus(); if (t.select) t.select(); } catch (e) { /* fine */ }
    searchState(ref, el).sig = listSig(el);
    trace(el, pop ? "search-focus-popup" : t === el ? "search-focus-inline" : "search-focus-new-box");
    const out = { popup: !!pop, focused: doc.activeElement === t };
    if (!pop && w && _traceOn) out.added = describeAdded(w);
    return out;
  }
  // What the list shows now, to tell whether a search changed it: how many choices, the first
  // few, and whether it says it has none.
  function listSig(el) {
    const o = optionsFor(el);
    return o.length + "|" + o.slice(0, 6).map(optionText).join("|") + "|" + (emptyNotice(el) ? "none" : "");
  }
  // {options, changed, none, popup}: what the list shows since the last query was sent.
  function searchSeen(ref) {
    const el = searchEl(ref);
    if (!el) return { options: 0, changed: false, none: false, popup: false, gone: true };
    const w = watchFor(ref);
    const pop = ourPopupFor(el) || (w ? claimFromWatch(el, w) : null);
    const st = searchState(ref, el);
    const n = optionsFor(el).length;
    if (n) st.saw = true;
    return { options: n, changed: st.sig != null && listSig(el) !== st.sig, none: !!emptyNotice(el), popup: !!pop };
  }
  function searchChoice(ref, spec) {
    const el = searchEl(ref);
    if (!el) return { ok: false, why: "gone" };
    const w = watchFor(ref);
    const pop = ourPopupFor(el) || (w ? claimFromWatch(el, w) : null);
    const st = searchState(ref, el);
    st.pending = null;
    const opts = optionsFor(el);
    if (opts.length) st.saw = true;
    let best = null;
    for (const o of opts) {
      if (optionTicked(o)) continue;                       // already chosen: a press would untick it
      const t = optionText(o);
      const sc = spec.kind === "skills" ? ((spec.items || []).some((x) => canon(x) === canon(t)) ? 100 : 0) : subjectScore(spec.want || [], t);
      if (sc > 0 && (!best || sc > best.sc || (sc === best.sc && t.length < optionText(best.o).length))) best = { o, sc };
    }
    trace(el, "search-choice-" + (best ? "fit" : "no-fit") + "-of-" + opts.length);
    if (!best) return { ok: false, why: "no-fit", seen: opts.length };
    st.pending = { o: best.o, text: optionText(best.o), shown: cleanText(best.o.textContent), before: chosenPills(el).length,
                   pop: !!pop, kind: spec.kind, logged: false };
    const box = best.o.querySelector("input[type='radio'], input[type='checkbox']") || best.o;
    press(box);
    return searchTook(ref);
  }
  // Has the pressed choice shown? In a popup it is ticked in the list and reaches the page (as
  // a pill) when the popup closes; closeSearch counts what really arrived.
  // ``again``: the press on the row's own box did not show; press the row itself, once.
  function searchTook(ref, again) {
    const el = searchEl(ref);
    const st = _searches.get(ref);
    const p = st && st.pending;
    if (!el || !p) return { ok: false, pending: false };
    const o = p.o.isConnected ? p.o : optionsFor(el).find((x) => optionText(x) === p.text);
    if (again && o && !p.again && !optionTicked(o) && chosenPills(el).length <= p.before) { p.again = true; press(o); }
    const ok = chosenPills(el).length > p.before || (p.pop && !!o && optionTicked(o));
    // An optional list filled by a rule, never by the person: the Review answers list flags it
    // (2026-11-16, Uline: "Agricultural Economics" and "JavaScript" went in unseen).
    if (ok && !p.logged) { p.logged = true; logFill(el, p.kind === "skills" ? "skills" : "closest", p.shown); }
    return { ok, pending: !ok };
  }
  // One step of closing this search's list, as a person would; the shell waits between steps
  // and asks again with step -1 ("is it still open?").
  //   0  the popup's Done (or OK / Close) button; any text left in the control is cleared
  //   1  Escape, in the popup and on the control
  //   2  a press on the popup's backdrop, then the control's own ways (blur, a press away)
  // {open, real_escape}: ``real_escape`` asks the shell for ONE real Escape key: something the
  // click brought up is still showing (ours or not), and the control is not itself inside a
  // dialog (where Escape could close the form).
  function searchClose(ref, step) {
    const el = searchEl(ref);
    if (!el) return { open: false, real_escape: false };
    const doc = el.ownerDocument || document;
    const w = watchFor(ref);
    const pop = ourPopupFor(el);
    const esc = { key: "Escape", code: "Escape", keyCode: 27, which: 27 };
    if (step === 0) {
      if (isTextBox(el) && el.value) setNativeValue(el, "");
      if (pop && !_stuck.has(pop)) {
        const btns = popupButtons(pop);
        const done = btns.find((b) => DONE_RE.test(buttonName(b)))
          || btns.find((b) => /^(?:ok|okay|close)$/i.test(buttonName(b)) || /^close\b/i.test(b.getAttribute("aria-label") || "")
                              || /^close(?:Button)?$/i.test(b.getAttribute("data-automation-id") || ""));
        if (done) press(done);
        trace(el, done ? "search-close-done" : "search-close-no-done");
      }
    } else if (step === 1) {
      if (pop && !_stuck.has(pop)) {
        const at = doc.activeElement && pop.contains(doc.activeElement) ? doc.activeElement : (popupSearchBox(pop) || pop);
        fire(at, "keydown", esc); fire(at, "keyup", esc);
      }
      fire(el, "keydown", esc);
      trace(el, "search-close-escape");
    } else if (step === 2) {
      if (pop && !_stuck.has(pop)) {
        let back = pop.parentElement;
        const pr = pop.getBoundingClientRect();
        for (let i = 0; back && back !== doc.body && i < 4; i++, back = back.parentElement) {
          const r = back.getBoundingClientRect();
          if (r.width > pr.width + 8 || r.height > pr.height + 8) break;
        }
        press(back || doc.body);
      }
      try { if (el.blur) el.blur(); } catch (e) { /* fine */ }
      // (also for a list that shows nothing now: an empty result box is still a box over the form)
      if (el.getAttribute("aria-expanded") === "true" || optionsFor(el).length > 0 || (!pop && unclaimedShowing(w))) { pressOutside(el); pressAway(el); }
      trace(el, "search-close-outside");
    }
    const mine = !!pop && !popupGone(pop);
    const list = el.getAttribute("aria-expanded") === "true" || optionsFor(el).length > 0;
    const stray = !pop && unclaimedShowing(w);
    const inDialog = !!(el.closest && el.closest(POPUP_SEL));
    return { open: mine || list || stray, real_escape: (mine || stray) && !inDialog };
  }
  // The end of one search: the choices that really reached the page are counted. {ok, picked}:
  // ok false = something of this search is still open (a popup that would not close is given
  // up: noted for its control, never tried again). Nothing picked: not searched again here.
  function closeSearch(ref) {
    const el = searchEl(ref);
    const st = _searches.get(ref);
    _searches.delete(ref);
    if (!el) { stopWatch(); return { ok: true, picked: 0 }; }
    const w = watchFor(ref);
    const pop = ourPopupFor(el);
    const stray = !pop && unclaimedShowing(w);
    if (pop) { giveUpPopup(pop, el); }
    else _passOurs = new Map([..._passOurs].filter(([p]) => !popupGone(p)));
    stopWatch();
    const picked = Math.max(0, chosenPills(el).length - (st ? st.before : 0));
    if (picked) { _gen++; tick(picked); }
    const ok = !pop && !stray;
    if (ok) _trouble.delete(el); else _trouble.set(el, pop ? "popup-stuck" : "left-open");
    trace(el, "search-end-" + (ok ? "closed" : pop ? "popup-stuck" : "left-open") + "-picked-" + picked);
    return { ok, picked };
  }
  // The fields whose search did not finish (the shell's call ran out of time, or its list is
  // still open): named in leftover() by their label until they hold a choice.
  function searchTroubles() {
    const out = [];
    for (const [el] of _trouble) {
      if (!el.isConnected || chosenPills(el).length || comboValue(el)) { _trouble.delete(el); continue; }
      const label = widgetLabel(el);
      if (label && !out.includes(label)) out.push(label);
    }
    return out;
  }

  // (2026-12-02, Tyson Foods' My Experience: the walk filled Job Title and Company only; Location,
  // From, To, the description, "I currently work here" and the school stayed empty, all in the
  // profile) The walk's plan for a form's work history and education sections, from the person's
  // own profile, as walk ops ({ref, op, text, from: "history"}), only for boxes still empty. The
  // walk fills them in sight like any other field and reads each back. A list with no section yet
  // gets its first one (its own Add), and one more per entry the profile has (Add Another), as the
  // fast fill always did. Degrees and fields of study are left to the plan (their lists word them
  // differently from the profile).
  async function historyPlan(payload) {
    const ops = [];
    const lists = { work: (payload && payload.history) || [], edu: (payload && payload.education) || [] };
    const caps = { work: 5, edu: 3 };
    for (const kind of ["work", "edu"]) {
      const items = lists[kind].slice(0, caps[kind]);
      if (!items.length) continue;
      let secs = sectionsOf(kind);
      if (!secs.length) {
        // (2026-12-31, JPMorgan: a blank second job was opened and filled) folded cards ARE this
        // section's entries, and their Add belongs to the card walk (nextCard)
        if (cardsAll().length || qsaDeep(CARD_ADD).some(boxShown) || cardForm()) continue;
        const add = firstAddFor(kind);
        if (!add) continue;
        press(add);
        for (let t = 0; t < 30 && !sectionsOf(kind).length; t++) await sleep(STEP_MS);
        secs = sectionsOf(kind);
        if (!secs.length) continue;
      }
      while (secs.length < items.length && !secs[0].card) {
        const add = addButtonFor(kind, secs[secs.length - 1]);
        if (!add) break;
        const n0 = secs.length;
        press(add);
        for (let t = 0; t < 30 && sectionsOf(kind).length <= n0; t++) await sleep(STEP_MS);
        secs = sectionsOf(kind);
        if (secs.length <= n0) break;
      }
      // each section's entry: the one its company (school) box already names, else the next one
      // not placed yet, in the profile's order (a section the site's resume parse or an earlier run
      // filled is never given another job's dates)
      const nameRe = kind === "work" ? HIST_LABELS.company : HIST_LABELS.school;
      const used = new Set();
      const placed = secs.map((sec) => {
        const named = sectionValue(sec, nameRe).value || (sec.card ? sec.card.name : "");
        if (sec.card && sec.card.k >= 0) return { sec, named: named || "new", hit: sec.card.k < items.length ? sec.card.k : -1, sure: true };
        const hit = named ? items.findIndex((it, k) => !used.has(k) && sameOrg(kind === "work" ? it.company : it.school, named)) : -1;
        if (hit >= 0) used.add(hit);
        return { sec, named, hit, sure: hit >= 0 };
      });
      for (const p of placed) {
        if (p.hit >= 0 || p.named || p.sec.card) continue;
        const k = items.findIndex((it, k2) => !used.has(k2));
        if (k >= 0) { used.add(k); p.hit = k; }
      }
      for (const p of placed) {
        if (p.hit < 0) continue;                         // a job (school) the profile does not have
        const item = items[p.hit], box = p.sec.box;
        const textFor = kind === "work"
          ? { title: item.title, company: item.company, location: item.location, description: item.description }
          : { school: item.school, field: item.field };
        // (2026-12-03, Intuit on Avature) a dataset row is ONE entry: its boxes get this entry's own
        // answers over any single answer the plan gave every such box (the current job in every row)
        const own = p.sec.dataset || p.sec.card ? { fix: true } : {};
        const ym = (w) => (w && w.y ? w.y + "-" + String(w.m || 1).padStart(2, "0") : "");
        const past = (w) => !!(w && w.y) && (w.y * 12 + (w.m || 12)) <= (() => { const d = new Date(); return d.getFullYear() * 12 + d.getMonth() + 1; })();
        for (const el of qsaSafe("select", box)) {
          if (el.disabled || !boxShown(el) && !/select2-hidden/.test(el.className || "")) continue;
          if (/select2-hidden/.test(el.className || "")) continue;          // its own combobox answers it (below)
          const lab = boxLabel(el);
          if (!lab || String(el.value || "").trim()) continue;
          const opts = [...el.options].map((o) => cleanText(o.textContent || "")).filter((t) => t && !isPlaceholderText(t) && !/^select\b/i.test(t));
          const pickBy = (re) => opts.find((o) => re.test(o)) || "";
          let want = "";
          if (kind === "work" && /^current (position|job|role|employer)\b|\bcurrently work/i.test(lab)) want = pickBy(item.current ? /^yes\b/i : /^no\b/i);
          else if (kind === "edu" && /\b(did you )?graduat/i.test(lab)) want = pickBy(item.current || !past(item.end) ? /^no\b/i : /^yes\b/i);
          else if (kind === "edu" && HIST_LABELS.degree.test(lab)) {
            const lv = String(item.level || degreeLevelOf(String(item.degree || "")) || "").toLowerCase();
            const LV = { masters: /master|mba\b|m\.?s\.?\b|m\.?a\.?\b/i, bachelors: /bachelor|b\.?s\.?\b|b\.?a\.?\b/i, doctorate: /doctor|ph\.?d/i,
                         associates: /associate/i, highschool: /high school|secondary|ged/i };
            want = opts.find((o) => canon(o) === canon(item.degree || "")) || (LV[lv] ? pickBy(LV[lv]) : "");
          }
          if (want) ops.push(Object.assign({ ref: fieldRef(el), op: "select", text: want, from: "history" }, own));
        }
        // a select2 school (its combobox; the list searched as a person types)
        if (kind === "edu" && item.school) {
          for (const cb of qsaSafe(".select2-selection[role='combobox'], [role='combobox']", box)) {
            if (!boxShown(cb)) continue;
            const lab = boxLabel(cb) || widgetLabel(cb) || cleanText((document.getElementById(cb.getAttribute("aria-labelledby") || "") || {}).textContent || "");
            if (!HIST_LABELS.school.test(lab)) continue;
            const shows = cleanText((cb.querySelector(".select2-selection__rendered") || cb).textContent || "");
            if (shows && !isPlaceholderText(shows)) continue;
            ops.push(Object.assign({ ref: fieldRef(cb), op: "select", text: String(item.school), from: "history", kind: "school", label: lab }, own));
          }
        }
        for (const el of qsaSafe("input, textarea", box)) {
          if (inPopupList(el) || el.disabled || el.readOnly || el.getAttribute("role") === "spinbutton") continue;
          if (/^(hidden|file|radio|submit|button)$/i.test(el.type || "")) continue;
          if (el.closest && el.closest(".select2-dropdown, .select2-container--open")) continue;
          const lab = boxLabel(el);
          if (!lab) continue;
          // a month box (Avature's Start date / End date): the entry's own month, YYYY-MM
          if (/^month$/i.test(el.type || "")) {
            const when = HIST_LABELS.from.test(lab) ? item.start : HIST_LABELS.to.test(lab) && !item.current ? item.end : null;
            if (when && when.y && emptyBox(el)) ops.push(Object.assign({ ref: fieldRef(el), op: "fill", text: ym(when), from: "history" }, own));
            continue;
          }
          if (String(el.type || "").toLowerCase() === "checkbox") {
            if (kind === "work" && item.current && HIST_LABELS.current.test(lab) && !el.checked) ops.push({ ref: fieldRef(el), op: "check", text: "Yes", from: "history" });
            continue;
          }
          const key = Object.keys(textFor).find((k) => HIST_LABELS[k].test(lab));
          if (!key || !textFor[key]) continue;
          if (isWidgetInput(el) || isPromptInput(el)) {
            if (!comboValue(el) && !chosenPills(el).length) ops.push(Object.assign({ ref: fieldRef(el), op: "select", text: String(textFor[key]), from: "history", kind: key,
                                                                     context: kind === "edu" ? String(item.degree || "") : "" }, own));
            continue;
          }
          if (emptyBox(el)) ops.push(Object.assign({ ref: fieldRef(el), op: "fill", text: String(textFor[key]), from: "history" }, own));
          // a dataset row the site's parse or the plan filled with another entry's words: this entry's
          else if (p.sec.dataset && canon(el.value) !== canon(textFor[key]) && (key === "company" || key === "title" || key === "school" || key === "field")
                   && !(key === "company" && p.sure)) {
            ops.push({ ref: fieldRef(el), op: "fill", text: String(textFor[key]), from: "history", fix: true });
          }
          // (2026-12-03, Mass General Brigham: Workday's resume parse put another job's title in Work
          // Experience 3) a section that is surely this job (its company says so) gets the profile's
          // own title and location over a different one already there
          else if (p.sure && (key === "title" || key === "location") && canon(el.value) !== canon(textFor[key])) {
            ops.push({ ref: fieldRef(el), op: "fill", text: String(textFor[key]), from: "history", fix: true });
          }
        }
        // (2026-12-31) an open card's own lists: this entry's degree, and its dates picked as a month
        // and a year (the plan sees no school's name beside them, and guessed for the newest one)
        if (p.sec.card) {
          for (const cb of qsaSafe("[role='combobox'], button[aria-haspopup='listbox']", box)) {
            if (!boxShown(visibleBox(cb)) || comboValue(cb) || chosenPills(cb).length || ops.some((o) => o.ref === fieldRef(cb))) continue;
            const lab = boxLabel(cb) || widgetLabel(cb) || "";
            const when = HIST_LABELS.from.test(lab) ? item.start : HIST_LABELS.to.test(lab) && !item.current ? item.end : null;
            const want = kind === "edu" && HIST_LABELS.degree.test(lab) ? String(item.degree || "")
              : when && /\bmonth\b/i.test(lab) && when.m ? CARD_MONTHS[Number(when.m) - 1] || "" : when && /\byear\b/i.test(lab) && when.y ? String(when.y) : "";
            if (want) ops.push(Object.assign({ ref: fieldRef(cb), op: "select", text: want, from: "history", kind: /degree/i.test(lab) ? "degree" : "date" }, own));
          }
        }
        // (2026-12-03, Tyson Foods) a school's Degree is a select button ("Select One"): its level
        if (kind === "edu" && item.degree) {
          for (const b of qsaSafe("button[aria-haspopup='listbox']", box)) {
            if (!boxShown(b) || !HIST_LABELS.degree.test(boxLabel(b) || widgetLabel(b) || "")) continue;
            const shows = cleanText(b.textContent || "");
            if (!shows || isPlaceholderText(shows) || /^select\b/i.test(shows)) ops.push({ ref: fieldRef(b), op: "select", text: String(item.degree), from: "history", kind: "degree" });
          }
        }
        // the From / To dates: ONE answer each (month and year typed together and read back
        // together); a date that already says the profile's is left, a wrong one in a section that
        // is surely this job (its company says so) is corrected
        const dates = [[HIST_LABELS.from, item.start]].concat(item.current && kind === "work" ? [] : [[HIST_LABELS.to, item.end]]);
        for (const [re, when] of dates) {
          if (!when || !when.y) continue;
          const g = dateGroup(box, re);
          const spins = g ? qsaSafe(SPIN_SEL, g) : [];
          if (!spins.length) continue;
          const want = { m: spins.some((sp) => spinPart(sp) === "m") ? Number(when.m) || 0 : 0, y: Number(when.y) };
          const parts = spins.filter((sp) => spinPart(sp) === "y" || (spinPart(sp) === "m" && want.m));
          if (!parts.length) continue;
          if (parts.every((sp) => Number(spinDigits(sp)) === want[spinPart(sp)])) continue;        // already the profile's
          const complete = spins.every((sp) => spinDigits(sp));
          if (complete && !p.sure) continue;                 // a whole date in a section not surely this job: the person's
          ops.push({ ref: fieldRef(spins[0]), op: "date", when: want, parts: spins.map((sp) => fieldRef(sp)), from: "history",
                     label: dateLabelOf(spins[0]) || (re === HIST_LABELS.from ? "From" : "To"), fix: complete });
        }
      }
    }
    // (2026-12-03, Amazon) what the site kept from the person's earlier applications there
    try { for (const o of staleAnswers(payload)) if (!ops.some((x) => x.ref === o.ref)) ops.push(o); } catch (e) { /* the plan stands */ }
    return ops;
  }
  // (2026-12-03, Amazon: the form came pre-filled from Kofi's earlier Amazon applications, and the run
  // kept "Address line 2: APT 1735B" from an old address, "Are you currently a student? Yes" though
  // his last school ended Dec 2025, and "Area(s) of study: N/A" though his profile has Business
  // Analytics) A pre-filled answer the profile contradicts: corrected from the profile when it
  // clearly answers it ({fix: true}, from "profile"), else named to the person ({op: "stale"}: the
  // walk hands it over as "the site kept an old answer"). facts: {education, fields: {street,
  // address}, today}.
  const STALE_STUDENT = /\b(are you|currently|presently|now)\b[^?]{0,40}\b(a )?(student|enrolled|attending (a )?(school|college|university))\b/i;
  const STALE_STUDY = /\b(areas?|fields?)\s*(\(s\))?\s*of\s*study\b|\bmajor\b|\bconcentration\b|\bdiscipline\b/i;
  const STALE_NA = /^(n\/?a|na|none|nil|not applicable|tbd|-+|\.+)$/i;
  const STALE_UNIT = /\baddress\s*(line)?\s*2\b|\bapt\b|\bapartment\b|\bsuite\b|\bunit\b/i;
  function staleAnswers(facts) {
    const f = facts || {}, out = [];
    // a date as months: {m, y} (the profile's spans) or "2025-12" / "2025"; a year alone is its December
    const ym = (t) => {
      if (t && typeof t === "object") return Number(t.y) ? Number(t.y) * 12 + ((Number(t.m) || 12) - 1) : 0;
      const m = /(\d{4})(?:-(\d{1,2}))?/.exec(String(t || "")); return m ? Number(m[1]) * 12 + (Number(m[2] || 12) - 1) : 0;
    };
    const now = ym(String(f.today || new Date().toISOString().slice(0, 10)));
    const edu = (f.education || []).filter((e) => e && (e.school || e.degree || e.field));
    const studentKnown = edu.length > 0 && edu.every((e) => e.current || ym(e.end));
    const studentNow = edu.some((e) => e.current || ym(e.end) >= now);
    const fieldOf = String((edu.find((e) => e.field) || {}).field || "").trim();
    const ff = f.fields || {};
    const home = canon([ff.address, ff.street, ff.address2].filter(Boolean).join(" ")).replace(/\s+/g, "");
    // the person's names: the middle one is what the full name holds between the first and the last
    const who = (() => {
      const full = cleanText(ff.name || ""), first = cleanText(ff.first_name || ""), last = cleanText(ff.last_name || "");
      if (!full && !first) return { known: false, middle: "" };
      let mid = String(ff.middle_name || "").trim();
      if (!mid && full) {
        const w = full.split(/\s+/);
        if (w.length > 2 && (!first || canon(w[0]) === canon(first)) && (!last || canon(w[w.length - 1]) === canon(last))) mid = w.slice(1, -1).join(" ");
      }
      return { known: true, middle: mid };
    })();
    const seen = new Set();
    for (const fl of extractForm({})) {
      if (!fl || !fl.ref || seen.has(fl.ref)) continue;
      seen.add(fl.ref);
      const el = elByRef(fl.ref);
      if (!el || !boxShown(el)) continue;
      const lab = cleanText(String(fl.label || ""));
      const val = String(readAnswer(fl.ref) || "").trim();
      if (!lab || !val) continue;
      const t = String(fl.type || "text").toLowerCase();
      const op = t === "select" || t === "radio" ? "select" : t === "checkbox" ? "check" : "fill";
      if (STALE_STUDENT.test(lab) && !/\b(were you|have you ever|ever been)\b/i.test(lab) && studentKnown && !studentNow && /^(yes|true|y)\b/i.test(val)) {
        out.push({ ref: fl.ref, op, text: "No", from: "profile", fix: true, label: lab, stale: val });
      } else if (STALE_STUDY.test(lab) && fieldOf && STALE_NA.test(val) && op !== "check") {
        out.push({ ref: fl.ref, op, text: fieldOf, from: "profile", fix: true, label: lab, stale: val });
      } else if (/\bmiddle (name|initial)s?\b/i.test(lab) && op === "fill" && who.known) {
        // (2026-12-03, the bench: U.S. Bank's Middle Name kept "Avery Quinn" from an earlier fill) a
        // middle name the profile does not have is cleared; another than the profile's is put right
        if (!who.middle) out.push({ ref: fl.ref, op: "clear", label: lab, stale: val, from: "profile" });
        else if (canon(val) !== canon(who.middle)) out.push({ ref: fl.ref, op, text: who.middle, from: "profile", fix: true, label: lab, stale: val });
      } else if (STALE_UNIT.test(lab) && op === "fill" && home && !home.includes(canon(val).replace(/\s+/g, ""))) {
        // the saved address is whole (street, and its city or ZIP) and has no such unit: it clearly
        // says there is none, so the box is emptied; with only a street saved, it is named to the person
        const whole = !!(ff.street && (ff.city || ff.zip || /\b\d{5}\b/.test(String(ff.address || ""))));
        out.push(whole ? { ref: fl.ref, op: "clear", label: lab, stale: val, from: "profile" } : { ref: fl.ref, op: "stale", label: lab, stale: val });
      }
    }
    return out;
  }
  // A list's own Add while it has no entry yet ("Education" with only its Add button): the button
  // in the smallest box around the list's heading, never another list's.
  function firstAddFor(kind) {
    const HEAD = { work: /^(?:work experience|experience|employment(?: history)?|work history)$/i, edu: /^(?:education|schools?)$/i }[kind];
    for (const hd of qsaDeep("h1, h2, h3, h4, h5, h6, [role='heading'], legend")) {
      if (!HEAD.test(cleanText(hd.textContent)) || !boxShown(hd)) continue;
      for (let box = hd.parentElement, i = 0; box && i < 4; box = box.parentElement, i++) {
        const heads = qsaSafe("h1, h2, h3, h4, h5, h6, [role='heading'], legend", box).filter((h) => h !== hd && boxShown(h));
        if (heads.some((h) => /^(?:work experience|experience|education|languages?|skills|websites?|certifications?)\b/i.test(cleanText(h.textContent)))) break;
        const btn = qsaSafe("button, [role='button']", box).find((b) => ADD_RE.test(cleanText(b.textContent || b.getAttribute("aria-label") || "")) && boxShown(b) && !b.disabled);
        if (btn) return btn;
      }
    }
    return null;
  }
  async function fillHistory(payload) {
    const was = _from;
    _from = "history";
    try { return await fillHistoryPass(payload); } finally { _from = was; _section = ""; }
  }
  async function fillHistoryPass(payload) {
    const out = { filled: 0, sections: 0 };
    const lists = { work: (payload && payload.history) || [], edu: (payload && payload.education) || [] };
    const caps = { work: 5, edu: 3 };
    for (const kind of ["work", "edu"]) {
      const items = lists[kind].slice(0, caps[kind]);
      if (!items.length) continue;
      let secs = sectionsOf(kind);
      if (!secs.length) continue;                                            // this page has no such list
      for (let i = 0; i < items.length; i++) {
        if (over()) break;                                    // the budget is spent: what is filled stands
        if (i >= secs.length) {
          const add = addButtonFor(kind, secs[secs.length - 1]);
          if (!add) break;
          press(add);
          for (let t = 0; t < 40 && sectionsOf(kind).length <= secs.length && !over(); t++) await sleep(STEP_MS);
          secs = sectionsOf(kind);
          if (i >= secs.length) break;
        }
        _section = cleanText(secs[i].heading.textContent);
        const t0 = Date.now();
        const n = await fillSection(secs[i], items[i], kind);
        trace(null, kind + "-section-" + (i + 1) + "-filled-" + n, Date.now() - t0);
        _section = "";
        out.filled += n;
        if (n) out.sections++;
      }
    }
    // "Current company" / "Current title" outside the sections (Lever asks it on its first page):
    // the job the profile marks current, else the most recent one (as autoapply/fields.current_job).
    const cur = lists.work.find((x) => x && x.current) || lists.work[0];
    if (cur) {
      for (const el of qsaDeep("input")) {
        if (!/^(text|)$/i.test(el.type || "") || !emptyBox(el) || inPopupList(el) || el.disabled || el.readOnly) continue;
        const lab = boxLabel(el);
        const v = /^(current|present|most recent|latest) (company|employer|organi[sz]ation)( name)?$/i.test(lab) ? cur.company
          : /^(current|present|most recent|latest) (job )?(title|position|role)$/i.test(lab) ? cur.title : "";
        if (v) { setNativeValue(el, v); markFilled(el); out.filled++; }
      }
    }
    // Workday's Languages rows: the person's own languages, an empty row removed.
    try { const L = await fillLanguages(payload); out.filled += L.filled; out.languages = L; } catch (e) { /* the rest stands */ }
    // "Type to Add Skills": a few of the person's own skills, only ones the list offers.
    const skills = ((payload && payload.skills) || []).slice(0, 8);
    // "SQL" is "SQL" and "SQL (Programming Language)"; "Power BI" is "PowerBI". Nothing looser.
    const squash = (t) => canon(String(t || "").replace(/\s*\([^)]*\)\s*/g, " ")).replace(/\s+/g, "");
    const sameSkill = (a, b) => canon(a) === canon(b) || (squash(a).length >= 2 && squash(a) === squash(b));
    if (skills.length) {
      for (const el of comboboxes()) {
        if (over()) break;
        if (!/\bskills?\b/i.test(widgetLabel(el)) || !isSearchBox(el) || chosenPills(el).length) continue;
        // one search per skill, the exact (or all but exact) choice only; optional, so a skill
        // the list does not offer is skipped quietly
        const op = { ref: fieldRef(el), kind: "skills", items: skills, queries: skills.slice(0, 4), max: 3, label: widgetLabel(el) };
        const r = await promptSearch(el, { kind: "skills", queries: skills, maxQueries: 8, max: 8, from: "skills",
                                           score: (t) => (skills.some((x) => sameSkill(x, t)) ? 100 : 0) });
        if (r.picked) out.filled += r.picked;
        else if (!r.registered && !r.skipped && pageVisible()) shellSearch(el, op);
      }
    }
    return out;
  }

  // ---- Languages (Workday's My Experience, 2026-11-19, Home Depot): a row of Language (a
  // dropdown or a search prompt), the proficiency dropdowns (Read / Speak / Write, Reading,
  // Comprehension, Overall) and "I am fluent in this language". An empty row's fields become
  // required and hold Save and Continue, so a row is either the person's own language from the
  // profile (payload.languages: [{name, level}]) or removed with its own Delete. A language is
  // never invented: with none saved and no Delete, the row stays for the person.
  const LANG_PICK_RE = /^languages?$/i;
  const LANG_SKILL_RE = /^(?:read(?:ing)?|speak(?:ing)?|spoken|writ(?:e|ing|ten)|comprehension|listening|overall|proficiency|fluency|level)\b/i;
  const LANG_FLUENT_RE = /\bfluent in this language\b|\bnative (?:speaker|language)\b|\bi am fluent\b/i;
  const LANG_ADD_RE = /^(?:\+\s*)?add(?: another)?(?: languages?)?$/i;
  const LANG_DEL_RE = /^(?:delete|remove)\b/i;
  // 5 native, 4 fluent, 3 advanced, 2 intermediate, 1 basic; 0 when the words say no level.
  function langRank(t) {
    const s = String(t || "").toLowerCase();
    if (/native|bilingual|mother tongue|first language/.test(s)) return 5;
    if (/fluent|expert|full professional|proficient|excellent/.test(s)) return 4;
    if (/advanced|professional working|very good/.test(s)) return 3;
    if (/intermediate|conversational|limited working|good|moderate|working/.test(s)) return 2;
    if (/basic|beginner|elementary|novice|limited|some|fair/.test(s)) return 1;
    return 0;
  }
  function langPickers() {
    const out = [];
    for (const el of comboboxes().concat(qsaDeep("select"))) {
      if (inPopupList(el) || !LANG_PICK_RE.test(tagOf(el) === "SELECT" ? boxLabel(el) : widgetLabel(el))) continue;
      if (!out.includes(el)) out.push(el);
    }
    return out;
  }
  const OTHER_HEAD_RE = /^(?:work experience|experience|employment|education|skills|websites?|social network urls?|resume\/cv|resume|certifications?)\b/i;
  // The row around one Language control: the largest box that holds no other Language control
  // and no other section of the page.
  function langRow(pick, all) {
    let box = pick.parentElement, best = null;
    for (let i = 0; box && i < 8 && box !== document.body; i++, box = box.parentElement) {
      if (all.some((o) => o !== pick && box.contains(o))) break;
      const heads = qsaSafe("h1, h2, h3, h4, h5, h6, [role='heading'], legend", box).map((hd) => cleanText(hd.textContent));
      if (heads.some((t) => OTHER_HEAD_RE.test(t))) break;
      if (qsaSafe("button, [role='button']", box).some((b) => LANG_ADD_RE.test(cleanText(b.textContent || b.getAttribute("aria-label") || "")))) break;
      best = box;
    }
    return best || pick.parentElement;
  }
  function langControls(row) {
    const skills = [], boxes = [];
    for (const el of comboboxes().concat(qsaSafe("select", row))) {
      if (!row.contains(el) || inPopupList(el)) continue;
      const lab = tagOf(el) === "SELECT" ? boxLabel(el) : widgetLabel(el);
      if (LANG_SKILL_RE.test(lab) && !skills.includes(el)) skills.push(el);
    }
    for (const el of qsaSafe("input[type='checkbox']", row)) if (LANG_FLUENT_RE.test(checkboxWords(el)) || /^native$/i.test(el.name || "")) boxes.push(el);
    return { skills, boxes };
  }
  const ctlValue = (el) => (tagOf(el) === "SELECT" ? (/^(select|choose|--|please)/i.test(norm(el.value)) ? "" : norm(el.value)) : comboValue(el));
  function langAddButton(rows) {
    const near = rows.length ? rows[rows.length - 1] : null;
    if (near) {
      for (let box = near.parentElement, i = 0; box && i < 4; box = box.parentElement, i++) {
        const heads = qsaSafe("h1, h2, h3, h4, h5, h6, [role='heading'], legend", box).map((hd) => cleanText(hd.textContent));
        if (heads.some((t) => OTHER_HEAD_RE.test(t))) break;
        const b = qsaSafe("button, [role='button']", box).find((x) => LANG_ADD_RE.test(cleanText(x.textContent || x.getAttribute("aria-label") || ""))
          && !near.contains(x) && boxShown(x) && !x.disabled);
        if (b) return b;
      }
      return null;
    }
    // No row yet: the Add of the section headed "Languages"
    for (const hd of qsaDeep("h1, h2, h3, h4, h5, h6, [role='heading'], legend")) {
      if (!/^languages?$/i.test(cleanText(hd.textContent)) || !boxShown(hd)) continue;
      let box = hd.closest("[role='group'], fieldset, section") || hd.parentElement;
      for (let i = 0; box && i < 3; i++, box = box.parentElement) {
        const b = qsaSafe("button, [role='button']", box).find((x) => LANG_ADD_RE.test(cleanText(x.textContent || x.getAttribute("aria-label") || "")) && boxShown(x) && !x.disabled);
        if (b) return b;
      }
    }
    return null;
  }
  // ``common``: the common-sense default (no languages saved, a required row, an application in
  // English): English at the highest level the list offers that is not native, the fluent box
  // left alone, every fill logged as common sense with its reason.
  const LANG_COMMON_WHY = "your resume and application are in English, and no languages are saved";
  async function fillLanguageRow(row, pick, lang, common) {
    let n = 0;
    const log = (el) => logFill(el, common ? "common_sense" : "languages", undefined, undefined, common ? LANG_COMMON_WHY : "");
    const name = String(lang.name || "").trim();
    if (!ctlValue(pick)) {
      const want = canon(name);
      const score = (t) => { const c = canon(t); return c === want ? 100 : (c.startsWith(want + " ") || want.startsWith(c + " ")) ? 60 - Math.min(9, c.length / 10) : 0; };
      if (tagOf(pick) === "SELECT") { if (pickSelectOption(pick, (t) => score(t) >= 60)) { n++; if (common) log(pick); } }
      else {
        const r = await pickCombo(pick, { text: name, score });
        if (r.ok) { n++; log(pick); }
      }
    }
    const rank = langRank(lang.level);
    const { skills, boxes } = langControls(row);
    if (rank || common) {
      // the closest level the list offers, a lower one before a higher one on a tie; the common
      // default: the highest that is not native
      const score = common ? (t) => { const r = langRank(t); return r && r < 5 ? r * 10 : 0; }
        : (t) => { const r = langRank(t); return r ? 100 - 10 * Math.abs(r - rank) - (r > rank ? 5 : 0) : 0; };
      for (const el of skills) {
        if (ctlValue(el)) continue;
        if (tagOf(el) === "SELECT") {
          let best = null;
          for (const o of el.options) { const sc = score(norm(o.textContent)); if (sc > 0 && (!best || sc > best.sc)) best = { o, sc }; }
          if (best) { setNativeValue(el, best.o.value); markFilled(el, common ? "common_sense" : "languages"); if (common) log(el); n++; }
        } else {
          const r = await pickCombo(el, { score });
          if (r.ok) { n++; log(el); }
        }
      }
      if (rank >= 4 && !common) for (const b of boxes) if (!b.checked) { press(b); await sleep(STEP_MS * 2); if (b.checked) { n++; logFill(b, "languages"); } }
    }
    return n;
  }
  function langDelete(row) {
    return qsaSafe("button, [role='button']", row).find((b) => (LANG_DEL_RE.test(cleanText(b.textContent || "")) || LANG_DEL_RE.test(b.getAttribute("aria-label") || "")
      || /delete/i.test(b.getAttribute("data-automation-id") || "")) && boxShown(b) && !b.disabled) || null;
  }
  function langRequired(pick) {
    const lab = String(rawLabel(pick) || "") + " " + String(pick.getAttribute("aria-label") || "");
    return pick.getAttribute("aria-required") === "true" || pick.required === true || /\brequired\b|\*/i.test(lab);
  }
  function langRowEmpty(row, pick) {
    if (ctlValue(pick)) return false;
    const { skills, boxes } = langControls(row);
    return !skills.some((el) => ctlValue(el)) && !boxes.some((b) => b.checked);
  }
  async function fillLanguages(payload) {
    const out = { filled: 0, rows: 0, removed: 0, kept: 0 };
    const langs = ((payload && payload.languages) || []).filter((x) => x && String(x.name || "").trim()).slice(0, 4);
    // only a Language control in a row of its own (proficiency lists or the fluent box beside
    // it): never the site's own language picker in its header or footer
    const rowPicks = () => { const all = langPickers(); return all.filter((p) => { const c = langControls(langRow(p, all)); return c.skills.length || c.boxes.length; }); };
    let picks = rowPicks();
    if (!picks.length && !langs.length) return out;
    // one row per saved language: "Add" for the ones the page has no row for yet
    for (let i = picks.length; i < langs.length; i++) {
      const add = langAddButton(picks.map((p) => langRow(p, picks)));
      if (!add) break;
      press(add);
      for (let t = 0; t < 40 && rowPicks().length <= picks.length; t++) await sleep(STEP_MS);
      if (rowPicks().length <= picks.length) break;
      picks = rowPicks();
    }
    const rows = picks.map((p) => langRow(p, picks));
    out.rows = rows.length;
    const was = _section;
    for (let i = 0; i < picks.length && i < langs.length; i++) {
      _section = "Languages " + (i + 1);
      out.filled += await fillLanguageRow(rows[i], picks[i], langs[i]);
    }
    // (2026-11-19, Home Depot) No languages saved, and the form REQUIRES its first Language row:
    // common sense says a person whose resume and application are in English speaks English
    // (``payload.language_default``, set by the app only then). English only, never another
    // language, flagged as one to check.
    let used = langs.length;
    const dflt = payload && payload.language_default;
    // A row with its own Delete is not required: it is removed below instead.
    if (!langs.length && dflt && String(dflt.name || "").trim() && picks.length && langRequired(picks[0]) && langRowEmpty(rows[0], picks[0])
        && !langDelete(rows[0])) {
      _section = "Languages 1";
      const n = await fillLanguageRow(rows[0], picks[0], { name: String(dflt.name), level: "" }, true);
      out.filled += n;
      if (n) { used = 1; out.common = true; }
    }
    _section = was;
    // a row nothing fills: removed with its own Delete, from the last one up; never filled with a
    // language the person did not save
    for (let i = picks.length - 1; i >= used; i--) {
      if (!rows[i] || !rows[i].isConnected || !langRowEmpty(rows[i], picks[i])) continue;
      const del = langDelete(rows[i]);
      if (!del) { out.kept++; continue; }
      press(del);
      for (let t = 0; t < 20 && picks[i].isConnected; t++) await sleep(STEP_MS);
      if (!picks[i].isConnected) out.removed++; else out.kept++;
    }
    return out;
  }

  // The signature date of a self-identification or attestation form (the federal CC-305
  // disability form asks "Name" and "Date"): today's date, in the form's own date control, never
  // a question for the person (Uline on Workday, 2026-11-16). Only a box named plainly as that
  // date, on a page that is a self-identification or signature form, and only while empty.
  const SIGN_DATE_RE = /^(?:date|today'?s date|date signed|signature date|date of signature|signed on)$/i;
  const SIGN_PAGE_RE = /self[- ]?identif|\bsignature\b|\bsigned\b|electronic(?:ally)? sign/i;
  async function fillSignatureDate() {
    const text = cleanText((document.body && document.body.innerText) || "").slice(0, 20000);
    if (!SIGN_PAGE_RE.test(text)) return 0;
    const now = new Date();
    const today = { m: now.getMonth() + 1, d: now.getDate(), y: now.getFullYear() };
    let n = 0;
    const seen = new Set();
    for (const g of qsaDeep("fieldset, [role='group']")) {
      const lg = g.querySelector("legend, [role='heading'], label");
      if (!lg || !SIGN_DATE_RE.test(cleanLabel(lg.textContent)) || seen.has(g)) continue;
      if ([...seen].some((x) => x.contains(g) || g.contains(x))) continue;
      seen.add(g);
      if ((await fillDate(g, today, cleanLabel(lg.textContent))) === true) { n++; logFill(g, "today", dateWords(today), cleanLabel(lg.textContent)); }
    }
    for (const el of qsaDeep("input")) {
      if (!/^(date|text)$/i.test(el.type || "text") || el.getAttribute("role") === "spinbutton" || !emptyBox(el)) continue;
      if ([...seen].some((x) => x.contains(el))) continue;
      if (!SIGN_DATE_RE.test(boxLabel(el))) continue;
      if ((await fillDate(el, today)) === true) { markFilled(el, "today"); n++; }
    }
    return n;
  }

  // Boxes that take only real key presses, for the shell to type ({ref, text}).
  let _keyOps = [];
  let _searchOps = [];
  // The keyword fill plus the custom widgets: what the desktop shell runs.
  // ``opts.budgetMs``: past it the engine starts no further widget and returns what it filled,
  // with ``timed_out`` (the shell carries on from the page as it stands).
  // the shell turns the pointer on (or off) for the fill that follows
  function setPointer(on) { _pointerOn = !!on; return _pointerOn; }
  async function fillAsync(payload, opts) {
    stopNeedsWatch();                         // a fill is running: the needs list waits for its end
    const base = startBudget("engine", opts && opts.budgetMs);
    if (opts && "pointer" in opts) _pointerOn = !!opts.pointer;
    if (payload && payload.answers && payload.answers.hear_about_us) setHints({ hear_about_us: String(payload.answers.hear_about_us) });
    _keyOps = [];
    _searchOps = [];
    _keyGroups = [];
    _logOn = true;
    _fillLog = [];
    passStart();
    if (opts && "debug" in opts) setTrace(opts.debug);
    _trace = [];                               // this pass's own lines only
    _promptScale = opts && Number(opts.promptMs) > 0 ? Number(opts.promptMs) / PROMPT_MS.results : 1;
    // (2026-11-26) With the pointer on, the label pass is filled as the pointer arrives at each box,
    // one box at a time; the rest of the fill below finds them filled and goes on as before.
    if (_pointerOn && window.TailorPointer && pageVisible()) {
      try {
        const fields = (payload && payload.fields) || {};
        const todo = withRoots(() => planFill(fields, {})).filter((p) => !String(p.el.value || "").trim() && boxShown(p.el));
        const step = Math.max(PACE_MIN_MS, Math.min(PACE_MAX_MS, Math.floor(PACE_TOTAL_MS / Math.max(1, todo.length))));
        _pacing = true;
        for (const p of todo) {
          if (over()) break;
          pointTo(p.el, "Filling", true);
          await plainSleep(step);
          applyFill([p]);
        }
      } catch (e) { /* the plain fill below does the rest */ }
      finally { _pacing = false; }
    }
    const r = fill(payload);
    if (!r || !r.ok) { endBudget(base); return r; }
    tick(0);
    trace(null, "labels-filled-" + (r.filled || 0), Date.now() - _beat.at);
    let w = { filled: 0, fields: 0, screening: 0, eeo: 0 };
    const tw = Date.now();
    try { w = await fillWidgets(payload); } catch (e) { /* a widget threw: the rest stands */ }
    trace(null, "widgets-filled-" + (w.filled || 0), Date.now() - tw);
    let h = { filled: 0 };
    // (2026-11-26) The site's own parse or draft first: a job the profile does not have, a wrong
    // title or dates, a school that is not theirs. Then the empty sections are filled as before.
    let fixedHistory = { fixed: 0, issues: [] };
    try { fixedHistory = await checkHistory(payload, true); } catch (e) { /* the rest stands */ }
    try { h = await fillHistory(payload); } catch (e) { /* the rest stands */ }
    _from = "today";
    try { h.filled += await fillSignatureDate(); } catch (e) { /* the rest stands */ }
    _from = "";
    // nothing this pass opened stays open (a list, or a prompt's popup dialog over the form)
    try { r.left_open = await closeOpened(); } catch (e) { r.left_open = 0; }
    if (_traceOn) { trace(null, "keys-queued-" + _keyOps.length + "-searches-" + _searchOps.length); r.trace = takeTrace(); }
    // and the contact boxes once more: a widget or a section may have redrawn them
    try {
      const c2 = enforceContact((payload && payload.fields) || {});
      const c = r.contact || {};
      r.contact = { email: (c.email || 0) + c2.email, email_wrong: c2.email_wrong, phone: (c.phone || 0) + c2.phone,
                    address: (c.address || 0) + c2.address, labels: (c.labels || []).concat(c2.labels).slice(0, 12) };
    } catch (e) { /* the fill stands */ }
    r.history_fixed = fixedHistory.fixed;
    r.filled += w.fields + h.filled;
    r.history = h.filled;
    r.keys = _keyOps.slice(0, 60);
    r.searches = _searchOps.slice(0, 8);
    r.screening += w.screening;
    r.eeo += w.eeo;
    r.total += w.filled;
    r.widgets = w.filled;
    r.remaining = extractForm({ onlyEmpty: true }).length;
    const cost = endBudget(base);
    r.timed_out = cost.timed_out;
    r.from_memory = cost.skipped;              // picks skipped: this control already missed this value
    r.opens = cost.opens;
    return r;
  }

  // ---- the fill log, read back: [{label, value, from}] for what this fill set, then emptied.
  // The question as the page words it and what the control shows NOW (a widget that ignored a
  // value is not listed as answered). Never a password or a file box (files are the shell's).
  const LOG_MAX = 160;
  const dateWords = (w) => (w && w.y ? (w.m ? String(w.m).padStart(2, "0") + "/" : "") + (w.d && w.m ? String(w.d).padStart(2, "0") + "/" : "") + w.y : "");
  function optionWords(r) {
    const l = (r.id && labelFor(r)) || r.closest("label");
    if (l) return cleanText(l.textContent);
    if (r.nextElementSibling) return cleanText(r.nextElementSibling.textContent);
    return cleanText(r.value);
  }
  // A checkbox's own words: its label[for], the label wrapping it, else the text right after it.
  // Never its value attribute (an id on Greenhouse).
  function checkboxWords(r) {
    const l = (r.id && labelFor(r)) || r.closest("label");
    if (l) return cleanText(l.textContent);
    const next = r.nextElementSibling;
    if (next && !/^(INPUT|SELECT|TEXTAREA)$/.test(tagOf(next))) return cleanText(next.textContent);
    return "";
  }
  function comboShown(el) {
    if (tagOf(el) !== "INPUT") return cleanText(el.textContent);
    const pills = chosenPills(el);
    if (pills.length) return pills.join(", ");
    let node = el;
    for (let i = 0; i < 5 && node.parentElement; i++) {
      node = node.parentElement;
      if (otherCombo(node, el)) break;
      const v = qsaSafe(VALUE_SEL, node).find((x) => norm(x.textContent));
      if (v) return cleanText(v.textContent);
    }
    return el.getAttribute("aria-expanded") === "true" ? "" : cleanText(el.value);
  }
  const groupQ = (c) => cleanLabel(groupQuestionText(c));
  function readBack(el) {
    let c = el;
    const own = tagOf(el), ownRole = (el.getAttribute && el.getAttribute("role")) || "";
    if (!/^(INPUT|SELECT|TEXTAREA)$/.test(own) && !/^(radio|checkbox|switch|combobox)$/.test(ownRole)) {
      const inner = el.querySelector && (el.querySelector("input[type=radio]:checked, input[type=checkbox]:checked")
        || el.querySelector("input:not([type=hidden]), select, textarea, [role='combobox'], [role='radio'], [role='checkbox']"));
      if (inner) c = inner;
    }
    const t = tagOf(c), role = (c.getAttribute && c.getAttribute("role")) || "", type = String(c.type || "").toLowerCase();
    if (t === "INPUT" && /^(file|password|hidden)$/.test(type)) return null;
    if (role === "radio" || (t === "INPUT" && type === "radio")) {
      const box = c.closest && c.closest("[role='radiogroup']");
      return [(box && widgetQuestion(box)) || groupQ(c), t === "INPUT" ? optionWords(c) : cleanText(rawText(c))];
    }
    if (role === "checkbox" || role === "switch" || (t === "INPUT" && type === "checkbox")) {
      // A box in a group lists the box's own words as the value ("How did you hear about this
      // opportunity?": "Indeed"), never "Checked": Greenhouse wraps each box in its label inside
      // the question's fieldset, so the box's label read as the question (Gusto, 2026-11-16).
      const own = t === "INPUT" ? checkboxWords(c) : cleanLabel(rawText(c));
      const mine = own || (t === "INPUT" ? boxLabel(c) : "");
      const q = groupQ(c);
      return q && mine && q !== mine ? [q, mine] : [mine || q, "Checked"];
    }
    if (t === "SELECT") {
      const o = c.options && c.options[c.selectedIndex];
      return [boxLabel(c) || groupQ(c), o ? cleanText(o.textContent) : ""];
    }
    if (role === "combobox" || isWidgetInput(c) || t === "BUTTON") return [widgetLabel(c) || groupQ(c), comboShown(c)];
    if (t === "INPUT" || t === "TEXTAREA") return [boxLabel(c) || groupQ(c), cleanText(c.value)];
    return [boxLabel(c) || groupQ(c), cleanText(c.textContent)];
  }
  function takeFillLog() {
    const out = [];
    const at = new Map();
    for (const e of _fillLog) {
      let got = null;
      try { got = readBack(e.el); } catch (err) { got = null; }
      if (!got && e.value == null) continue;
      let label = e.label || (got && got[0]) || "";
      const value = e.value != null ? e.value : (got && got[1]) || "";
      if (!label || !value) continue;
      if (e.section && !label.toLowerCase().startsWith(e.section.toLowerCase())) label = e.section + ": " + label;
      const row = { label: label.slice(0, LOG_MAX), value: value.slice(0, LOG_MAX), from: e.from };
      if (e.evidence) { row.agent = true; row.evidence = String(e.evidence).slice(0, LOG_MAX); }
      if (at.has(e.el)) out[at.get(e.el)] = row;                 // the same control again: its last word
      else { at.set(e.el, out.length); out.push(row); }
    }
    _fillLog = [];
    return out.slice(0, 120);
  }

  // What is still blank on this page and needs the person, by label: required checkboxes only
  // (an optional newsletter box is not "left"), a file input only while no file is attached.
  // Only a REQUIRED question is ever "left for you": an optional box the person's material does
  // not answer (Workday's Field of Study, Skills, a second address line) stays empty silently, and
  // never stops a run or shows on the bar (2026-11-16: "3 left for you" on Uline, all optional).
  // ---- (2026-11-26) Guided fill: the shell walks the form top to bottom with the drawn pointer,
  // one field after another (shell-electron/main.js guidedWalk). The decisions are made first (the
  // plan); these only place, type and tidy, so a person watching can follow it with their eyes.
  // (2026-11-26) A box inside a same-origin frame (iCIMS draws its form in one): its place in the
  // TOP window, through each frame's own place on the page (content box), so the walk's order, its
  // "in view", the glow ring and the pointer all measure where the person sees it.
  function topRect(el) {
    let r = el.getBoundingClientRect();
    let dx = 0, dy = 0;
    let w = null;
    try { w = el.ownerDocument && el.ownerDocument.defaultView; } catch (e) { w = null; }
    for (let i = 0; w && w !== window && i < 6; i++) {
      let f = null;
      try { f = w.frameElement; } catch (e) { f = null; }
      if (!f) break;
      const fb = f.getBoundingClientRect();
      let pl = 0, pt = 0;
      try { const g = f.ownerDocument.defaultView.getComputedStyle(f); pl = parseFloat(g.paddingLeft) || 0; pt = parseFloat(g.paddingTop) || 0; } catch (e) { /* fine */ }
      dx += fb.left + (f.clientLeft || 0) + pl; dy += fb.top + (f.clientTop || 0) + pt;
      try { w = f.ownerDocument && f.ownerDocument.defaultView; } catch (e) { w = null; }
    }
    if (!dx && !dy) return r;
    return { left: r.left + dx, right: r.right + dx, top: r.top + dy, bottom: r.bottom + dy, width: r.width, height: r.height, x: r.left + dx, y: r.top + dy };
  }
  // the element's own window (a same-origin frame's), for its own viewport's size
  function ownWin(el) {
    try { return (el.ownerDocument && el.ownerDocument.defaultView) || window; } catch (e) { return window; }
  }
  function docOrder(a, b) {
    if (a === b) return 0;
    const ra = topRect(a), rb = topRect(b);
    const ya = ra.top + (window.scrollY || 0), yb = rb.top + (window.scrollY || 0);
    if (Math.abs(ya - yb) > 4) return ya - yb;                    // top to bottom
    const pos = a.compareDocumentPosition(b);
    return pos & 4 ? -1 : pos & 2 ? 1 : ra.left - rb.left;         // then in the page's own order
  }
  /** The refs in page order, top to bottom; refs no longer on the page are left out. */
  function orderRefs(refs) {
    const els = (refs || []).map((r) => [r, elByRef(r)]).filter(([, el]) => el && el.isConnected);
    els.sort((x, y) => docOrder(visibleBox(x[1]), visibleBox(y[1])));
    return els.map(([r]) => r);
  }
  // A hidden file input or a react-select's zero-width box: the visible box a person sees for it.
  function visibleBox(el) {
    let b = el;
    for (let i = 0; b && i < 5; i++) {
      const r = b.getBoundingClientRect();
      if (r.width > 8 && r.height > 8) return b;
      b = b.parentElement;
    }
    return el;
  }
  // (2026-11-26) In a frame another origin serves, the shell tells the engine which part of the
  // frame the person can see on the top page (setSight, in the frame's own view): a field the
  // frame shows but the top page has scrolled away from is not "in view", and is scrolled to.
  let _sight = null;
  function setSight(sg) {
    _sight = sg && Number.isFinite(Number(sg.top)) && Number.isFinite(Number(sg.bottom)) ? { top: Number(sg.top), bottom: Number(sg.bottom) } : null;
    return !!_sight;
  }
  function inView(el) {
    if (_sight) {
      const o = el.getBoundingClientRect(), pad = Math.min(60, Math.max(0, (_sight.bottom - _sight.top - o.height) / 4));
      return o.top >= _sight.top + pad && o.bottom <= _sight.bottom - pad;
    }
    const r = topRect(el), vh = window.innerHeight || 800;
    if (!(r.top >= 60 && r.bottom <= vh - 60)) return false;
    const w = ownWin(el);
    if (w === window) return true;
    const own = el.getBoundingClientRect(), fh = w.innerHeight || vh;       // and inside its own frame
    return own.top >= 0 && own.bottom <= fh;
  }
  /** Bring the field into view (smoothly unless reduced motion) and wait until the page stops
   * moving, so the pointer lands where the field IS; {scrolled, label}. */
  async function walkTo(ref, o) {
    const r = walkStart(ref, o);
    if (!r.ok || r.covered) return r;
    if (r.scrolled) await settled(visibleBox(elByRef(ref)));
    // (2026-12-25) scrolled to and still not on screen: not a box to fill (outOfSight)
    const el = elByRef(ref);
    if (el && unseenNow(el)) {
      try { el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); } catch (e) { /* as it is */ }
      await plainSleep(60);
      if (unseenNow(el)) return Object.assign({}, r, { unseen: true, why: unseenWhy(seenFace(el), { now: true }) || "" });
    }
    return r;
  }
  // Wait until the page stops moving under an element (a smooth scroll), 1.5 s at most.
  async function settled(el, maxMs) {
    let last = null;
    const n = Math.max(2, Math.ceil((maxMs || 1500) / 50));
    for (let i = 0; i < n; i++) {
      await plainSleep(50);
      const t = Math.round(topRect(el).top);
      if (last !== null && t === last) return;
      last = t;
    }
  }
  // The site's modal window over a field (pointer_overlay.js coverOf), or null.
  function coveredBy(el) {
    try { const P = window.TailorPointer; return P && P.coverOf ? P.coverOf(visibleBox(el)) : null; } catch (e) { return null; }
  }
  function walkStart(ref, o) {
    const el = elByRef(ref);
    if (!el) return { ok: false };
    const box = visibleBox(el);
    const cov = coveredBy(el);
    if (cov) {                         // a window over the page: nothing scrolls behind it
      let t = "";
      try { t = window.TailorPointer.titleOf(cov) || "the window on the page"; } catch (e) { t = "the window on the page"; }
      return { ok: true, scrolled: false, covered: t, label: cleanLabel(rawLabel(el) || widgetLabel(el) || el.getAttribute("aria-label") || "").replace(/\s*\*\s*$/, "").slice(0, 40) };
    }
    let scrolled = false;
    // ``force``: the shell saw the box out of the person's sight (a frame's field below the top
    // page's fold, which the frame alone cannot tell)
    if ((o && o.force) || !inView(box)) {
      let reduce = !!(o && o.instant);    // Next / Previous: there at once, so the pointer lands at once
      try { reduce = reduce || window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { /* keep */ }
      try { box.scrollIntoView({ block: "center", behavior: reduce ? "instant" : "smooth" }); } catch (e) { box.scrollIntoView(); }
      scrolled = true;
    }
    return { ok: true, scrolled, label: cleanLabel(rawLabel(el) || widgetLabel(el) || el.getAttribute("aria-label") || "").replace(/\s*\*\s*$/, "").slice(0, 40) };
  }
  /** The drawn pointer on a field (its visible box), with ``label``. */
  function pointAt(ref, label) {
    const el = elByRef(ref);
    const P = window.TailorPointer;
    if (!el || !P) return false;
    return !!P.at(visibleBox(el), label, { now: true });
  }
  /** Type ``text`` into a text box a few characters at a time, the way a person types: about
   * ``perChar`` ms a character for the first ``burst`` characters, then the rest at once. */
  async function typeVisibly(ref, text, o) {
    const el = elByRef(ref);
    const t = String(text == null ? "" : text);
    if (!el || !("value" in el) || /^(SELECT)$/.test(tagOf(el))) return false;
    if (isWidgetInput(el) || el.getAttribute("role") === "combobox" || /^(checkbox|radio|file|hidden)$/i.test(el.type || "")) return false;
    const per = Math.max(10, Math.min(120, Number(o && o.perChar) || 45));
    const burst = Math.max(0, Math.min(t.length, Number(o && o.burst) || 14));
    try { if (el.focus) el.focus(); } catch (e) { /* fine */ }

    for (let i = 1; i <= burst; i++) { heardSet(el, t.slice(0, i), t.slice(i - 1, i)); await plainSleep(per); }
    heardSet(el, t, t.slice(burst));
    const sg = await pickThenLeave(el, ref, t);
    leaveBox(el);
    return String(el.value || "") === t || !!(sg && sg.ok && String(el.value || "") === sg.value);
  }
  // (2026-12-02, U.S. Bank's Workday: the boxes showed the text but the site's own state said
  // "required and must have a value") A value set the way the site's framework hears it: the native
  // setter, then an InputEvent that says text was inserted, then change; and the box LEFT (blur,
  // focusout), which is when such forms take and check a value.
  function heardSet(el, value, data) {
    const proto = tagOf(el) === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    try { Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value); } catch (e) { el.value = value; }
    let ev;
    try { ev = new InputEvent("input", { bubbles: true, composed: true, inputType: value ? "insertText" : "deleteContentBackward", data: data || null }); }
    catch (e) { ev = new Event("input", { bubbles: true }); }
    el.dispatchEvent(ev);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function leaveBox(el) {
    let heard = false;
    const on = () => { heard = true; };
    try { el.addEventListener("blur", on); } catch (e) { /* fine */ }
    try { if (el.blur) el.blur(); } catch (e) { /* fine */ }
    try { el.removeEventListener("blur", on); } catch (e) { /* fine */ }
    // a page that is not the focused one fires no blur of its own (Chromium sends focus events
    // only to a focused page): said by hand then, once, so the form still takes and checks the box
    if (!heard) { try { el.dispatchEvent(new FocusEvent("blur", { bubbles: false })); el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); } catch (e) { /* fine */ } }
  }
  // Prepare a box for real keys (the shell types them, main.js typeReal): in sight, focused, its
  // text selected. {ok, x, y}: the box's middle, for the click.
  function readyBox(ref) {
    const el = elByRef(ref);
    if (!el || !("value" in el) || /^(SELECT)$/.test(tagOf(el))) return { ok: false };
    if (isWidgetInput(el) || el.getAttribute("role") === "combobox" || /^(checkbox|radio|file|hidden)$/i.test(el.type || "")) return { ok: false };
    // (2026-12-03) a date segment is never typed as a text box: select-all and Backspace in an
    // empty one step back into the segment before it and erase it (wd_input.js typeDate types it)
    if (isDateSeg(el)) return { ok: false, date: true };
    // only a box that takes a stream of keys: a date, time, number, colour or range box takes its
    // value whole (the page's own way), a password is never typed here
    if (tagOf(el) === "INPUT" && !/^(text|email|tel|url|search|)$/i.test(el.getAttribute("type") || "")) return { ok: false };
    if (el.disabled || el.readOnly) return { ok: false };
    try { el.focus({ preventScroll: true }); if (el.select) el.select(); } catch (e) { /* fine */ }
    const b = el.getBoundingClientRect();
    return { ok: deepActive() === el, x: b.left + Math.min(b.width / 2, 40), y: b.top + b.height / 2 };
  }
  // After the keys: the box is left, and what it holds comes back.
  async function doneBox(ref, text) {
    const el = elByRef(ref);
    if (!el) return "";
    // a suggestion list under the box: its pick, before the box is left (a site may empty it then)
    if (text != null) await pickThenLeave(el, ref, String(text));
    leaveBox(el);
    if (String(el.value || "").trim()) markFilled(el);
    return String(el.value || "");
  }
  // Did the SITE take the text (after the box was left)? Not marked invalid, no error tied to it.
  function siteAccepts(ref) {
    const el = elByRef(ref);
    if (!el) return false;
    try { return !errorTied(el); } catch (e) { return el.getAttribute("aria-invalid") !== "true"; }
  }
  /** Close every dropdown left open on the page (a react-select menu, a listbox), whoever opened
   * it, and let go of the keyboard: the page is left tidy. Returns how many were open. */
  async function tidyMenus() {
    let n = 0;
    for (const el of comboboxes()) {
      if (!el.isConnected) continue;
      // only a list a person can SEE (a phone widget's hidden country search says expanded forever)
      if ((el.getAttribute("aria-expanded") === "true" && boxShown(el)) || optionsFor(el).length > 0) {
        n++;
        try { await closeCombo(el); } catch (e) { /* the next one */ }
      }
    }
    try { await closeOpened(); } catch (e) { /* fine */ }
    try { const a = document.activeElement; if (a && a !== document.body && a.blur && /^(INPUT|SELECT|TEXTAREA)$/.test(tagOf(a))) a.blur(); } catch (e) { /* fine */ }
    return n;
  }
  // The fields that need the person, in page order: a glow ring each until answered (or Done), and
  // the pointer can step through them (Next / Previous on the status line).
  //
  // (2026-11-26, the owner) The glow: a soft ring in the pointer's colour (blue #1E5BFF since 2026-12-16, was violet) around each
  // field, gently pulsing (static under reduced motion); the current one brighter. Drawn in an
  // overlay of its own (fixed, pointer-events none, its own shadow root), so the site's layout and
  // styles never change, the field's own error text is never covered (the ring sits just outside
  // the box), and it reads on white and dark pages (blue ring plus a white hairline). A field's
  // ring goes as soon as the field holds an answer.
  let _needs = [], _needsAt = -1;
  const GLOW = "#1E5BFF";
  let _glowHost = null, _glowRoot = null, _glowTimer = null;
  const _glowEls = new Map();                  // element -> ring div
  function glowRoot() {
    if (_glowHost && _glowHost.isConnected) return _glowRoot;
    _glowHost = document.createElement("div");
    _glowHost.setAttribute("data-sj-glow", "");
    _glowHost.setAttribute("aria-hidden", "true");
    _glowHost.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;z-index:2147483645;pointer-events:none;";
    _glowRoot = _glowHost.attachShadow({ mode: "open" });
    const st = document.createElement("style");
    st.textContent = `
      .r { position: fixed; border-radius: 8px; pointer-events: none; box-sizing: border-box;
           border: 2px solid ${GLOW}; outline: 1px solid rgba(255,255,255,.85); outline-offset: 0;
           box-shadow: 0 0 0 3px rgba(30,91,255,.18), 0 0 14px 2px rgba(30,91,255,.35);
           opacity: .55; animation: sjpulse 2s ease-in-out infinite; }
      .r.cur { border-width: 3px; opacity: 1;
               box-shadow: 0 0 0 4px rgba(30,91,255,.28), 0 0 22px 6px rgba(30,91,255,.55); }
      .r.off { display: none; }
      .chip { position: fixed; pointer-events: auto; cursor: pointer; padding: 3px 12px; border-radius: 999px;
              background: ${GLOW}; color: #fff; border: 1px solid rgba(255,255,255,.6);
              font: 600 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
              box-shadow: 0 2px 6px rgba(0,0,0,.25); }
      .chip[hidden] { display: none; }
      @keyframes sjpulse { 0%, 100% { filter: brightness(1); } 50% { filter: brightness(1.45); } }
      @media (prefers-reduced-motion: reduce) { .r { animation: none; } }
    `;
    _glowRoot.appendChild(st);
    (document.body || document.documentElement).appendChild(_glowHost);
    try { window.addEventListener("scroll", placeGlows, true); window.addEventListener("resize", placeGlows); } catch (e) { /* fine */ }
    if (!_glowTimer) _glowTimer = setInterval(() => {
      const cur = needsCurEl();
      // only a choice that is really answered moves on (one still on the list, a wrong answer the
      // app could not undo, stays where it is: no step, no caret), and never during a fill
      const moveOn = !!(cur && needsKind(cur) === "choice" && filledNow(cur) && !stillNeeds(cur)) && Date.now() >= _fillBusyUntil;
      dropAnswered(); placeGlows();
      if (moveOn) needsNext(true);                              // a list or a choice answered: on by itself
    }, 400);
    return _glowRoot;
  }
  /** Ring ``el`` (its visible box); ``cur``: the one to go to now. */
  function glow(el, cur) {
    if (!el) return false;
    const root = glowRoot();
    let r = _glowEls.get(el);
    if (!r) { r = document.createElement("div"); r.className = "r"; root.appendChild(r); _glowEls.set(el, r); }
    r.classList.toggle("cur", !!cur);
    placeGlows();
    return true;
  }
  function unglow(el) {
    const r = _glowEls.get(el);
    if (r) r.remove();
    _glowEls.delete(el);
    if (!_glowEls.size) stopGlows();
  }
  function stopGlows() {
    if (_chip) { try { _chip.remove(); } catch (e) { /* fine */ } _chip = null; }
    for (const r of _glowEls.values()) r.remove();
    _glowEls.clear();
    clearInterval(_glowTimer); _glowTimer = null;
    if (_glowHost && _glowHost.parentNode) _glowHost.parentNode.removeChild(_glowHost);
    _glowHost = _glowRoot = null;
  }
  function placeGlows() {
    if (_chip && _chip.isConnected && !_chip.hidden) {
      const c = needsCurEl();
      const b = c ? topRect(visibleBox(c)) : null;
      if (b && (b.width || b.height) && !coveredBy(c)) { _chip.style.left = Math.max(4, b.right - 60) + "px"; _chip.style.top = (b.bottom + 8) + "px"; _chip.style.display = ""; }
      else _chip.style.display = "none";
    }
    for (const [el, r] of _glowEls) {
      if (!el.isConnected) { r.classList.add("off"); continue; }
      const b = topRect(visibleBox(el));
      if (!b.width && !b.height) { r.classList.add("off"); continue; }
      if (coveredBy(el)) { r.classList.add("off"); continue; }     // never drawn over a site's window
      r.classList.remove("off");
      r.style.left = (b.left - 5) + "px"; r.style.top = (b.top - 5) + "px";
      r.style.width = (b.width + 10) + "px"; r.style.height = (b.height + 10) + "px";
    }
  }
  // a field that now holds an answer loses its ring (and leaves the list)
  function dropAnswered() {
    for (const el of [..._glowEls.keys()]) if (!el.isConnected || (!stillNeeds(el) && !el.__sjFlash && !el.__sjGate)) unglow(el);
  }
  let _chip = null;
  function chipFor(el) {
    const root = glowRoot();
    if (!_chip || !_chip.isConnected) {
      _chip = document.createElement("button");
      _chip.type = "button"; _chip.className = "chip"; _chip.textContent = "Next";
      _chip.addEventListener("mousedown", (e) => e.preventDefault());       // the box keeps the caret
      _chip.addEventListener("click", (e) => { e.preventDefault(); const c = needsCurEl(); if (c) needsEnter(c); });
      root.appendChild(_chip);
    }
    _chip.hidden = !(el && needsKind(el) === "multi");
    placeGlows();
  }
  function currentGlow(ref) {
    for (const r of _needs) { const el = elByRef(r); if (el && _glowEls.has(el)) _glowEls.get(el).classList.toggle("cur", r === ref); }
    try { chipFor(elByRef(ref)); } catch (e) { /* fine */ }
  }
  const _needsSuggest = new Map();       // ref -> the suggestion for it (an acknowledgement), never committed
  // (2026-12-02, the owner) a field the walk handed over after two tries that did not take: WHY in
  // a few words, and the answer the person's profile makes likely (never filled in for them), so
  // the needs line can say "I couldn't work this list. Please pick Job Boards here."
  const _needsNote = new Map();          // ref -> { why, why_code, suggest }
  function noteNeeds(ref, note) {
    if (!ref || !note) return false;
    _needsNote.set(ref, { why: String(note.why || "").slice(0, 80), why_code: String(note.why_code || "").slice(0, 20),
                          suggest: String(note.suggest || "").slice(0, 80) });
    if (note.reason) noteReason(ref, note.reason);
    return true;
  }
  // (2026-12-17, the owner: Maud says why she leaves a field, so people know what to expect) why a
  // field left for the person is theirs, in one class (autoapply/left_reason.py): the plan's class
  // (per_job, new, eeo_ask, file, code), the walk's (an upload the site refused, an answer missing
  // from the site's list), and what only the page shows (a code box, a captcha). No class when none
  // is sure: Maud never invents a reason.
  const REASONS = ["code", "captcha", "file", "file_refused", "per_job", "new", "not_listed", "eeo_ask"];
  const _needsReason = new Map();        // ref -> one of REASONS
  function noteReason(ref, reason) {
    const r = String(reason || "");
    if (!ref || !REASONS.includes(r)) return false;
    // an upload the site refused stays refused; a later plain "file" never undoes it
    if (r === "file" && _needsReason.get(ref) === "file_refused") return true;
    _needsReason.set(ref, r);
    return true;
  }
  const CAPTCHA_SEL = "[class*='captcha' i], [id*='captcha' i], [name*='captcha' i], iframe[src*='captcha' i], iframe[title*='captcha' i], .cf-turnstile";
  function needReason(ref) {
    const el = ref ? elByRef(ref) : null;
    const said = ref ? _needsReason.get(ref) || "" : "";
    if (el) {
      try { if (codeBox(el) || splitCodeBox(el)) return "code"; } catch (e) { /* the next test */ }
      try { if (el.matches && (el.matches(CAPTCHA_SEL) || (el.closest && el.closest(CAPTCHA_SEL)))) return "captcha"; } catch (e) { /* fine */ }
    }
    const n = ref ? _needsNote.get(ref) : null;
    if (n && n.why_code === "list" && (/\b(isn'?t|is not|not) (on|in) (their|the) list\b/i.test(n.why || "") || /^other$/i.test(n.suggest || ""))) return "not_listed";
    if (said) return said;
    if (el && tagOf(el) === "INPUT" && /^file$/i.test(el.type || "")) return "file";
    return "";
  }
  // (2026-12-02, U.S. Bank's Workday) Every list left open on the page is closed (the run that
  // hands the page back to the person never leaves one open over the form): the lists' own close
  // first (tidyMenus), then a press on a neutral spot for a popup that ignores it. Returns how many.
  async function closeLists() {
    let n = 0;
    try { n += await tidyMenus(); } catch (e) { /* the next way */ }
    const open = () => qsaDeep("[data-automation-widget='wd-popup'], [role='listbox']").filter((b) => boxShown(b) && !(b.closest && b.closest("[data-tailor-widget], [aria-hidden='true']"))
      && !qsaSafe("input, select, textarea", b).length);
    for (let i = 0; i < 2 && open().length; i++) {
      const a = document.activeElement;
      if (a && a !== document.body) { fire(a, "keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27 }); try { a.blur(); } catch (e) { /* fine */ } }
      const spot = qsaSafe("h1, h2, h3, h4", document).find((h) => boxShown(h)) || document.body;
      for (const ty of ["pointerdown", "mousedown", "pointerup", "mouseup"]) fire(spot, ty, { button: 0 });
      await sleep(STEP_MS * 2);
      n++;
    }
    return n;
  }
  // Is ``el`` (or the control it sits in) a field handed to the person? The shell's checks after a
  // fill leave those alone: its error mark is not the finishing agent's to fix (main.js).
  function isHanded(el) {
    if (!el) return false;
    for (const ref of _needsNote.keys()) {
      const f = elByRef(ref);
      if (!f) continue;
      if (f === el || (f.contains && f.contains(el)) || (el.contains && el.contains(f))) return true;
      const box = f.closest && f.closest("[data-automation-id^='formField'], fieldset, [role='group']");
      if (box && box.contains(el)) return true;
    }
    return false;
  }
  // (2026-12-14, Primerica's Workday: the finish pressed Save and Continue with "How Did You Hear
  // About Us?" empty, and only the site's "Errors Found" sent it back) the fields handed to the
  // person (a note on them) that are still empty, by their own words: the finishing agent presses
  // no forward button while one is listed (shell-electron/agent.js)
  function handedOpen() {
    return needsList().filter((r) => _needsNote.has(r)).map((r) => {
      const el = elByRef(r);
      const label = el ? cleanLabel(rawLabel(el) || widgetLabel(el) || el.getAttribute("aria-label") || "").replace(/\s*\*\s*$/, "").replace(/\s+/g, " ").trim() : "";
      return { ref: r, label: label.slice(0, 400) };
    }).filter((x) => x.label);
  }
  // the note joined onto a needs item ({n, i, label, ref, ...}): why / why_code / suggest
  // (2026-12-03, Gartner) the entry a field of a repeating section belongs to: "Work Experience 1
  // (BlackOrigin)", so the bar names it ("Work Experience 1 (BlackOrigin), From: please enter 03/2026")
  function entryOf(ref) {
    const el = ref ? elByRef(ref) : null;
    if (!el) return "";
    for (const kind of ["work", "edu"]) {
      let secs = [];
      try { secs = sectionsOf(kind); } catch (e) { secs = []; }
      const sec = secs.find((x) => x.box.contains(el));
      if (!sec) continue;
      const head = cleanText(sec.heading.textContent || "");
      let name = "";
      try { name = sectionValue(sec, kind === "work" ? HIST_LABELS.company : HIST_LABELS.school).value; } catch (e) { name = ""; }
      return (head + (name ? " (" + name + ")" : "")).slice(0, 80);
    }
    return "";
  }
  // (2026-12-10, Walmart: "Email address: this one's yours." under "Invalid input. Please check
  // your information and try again.") what the site itself says about a field: its error text
  // (aria-errormessage, aria-describedby, or an alert in the field's own box) while it marks the
  // field invalid. -> { marked, error }
  function siteSaysOf(el) {
    const out = { marked: false, error: "" };
    if (!el || !el.getAttribute) return out;
    out.marked = el.getAttribute("aria-invalid") === "true";
    const ids = [el.getAttribute("aria-errormessage"), el.getAttribute("aria-describedby")].filter(Boolean).join(" ").split(/\s+/).filter(Boolean);
    const texts = [];
    for (const id of ids) {
      const n = document.getElementById(id);
      const t = n ? cleanText(n.textContent || "") : "";
      if (t) texts.push(t);
    }
    if (!texts.length && out.marked) {
      const box = el.closest && el.closest("[data-testid], .field, .form-group, [class*='field'], [class*='Field'], div");
      const alert = box && box.parentElement ? box.parentElement.querySelector("[role='alert'], [aria-live='assertive'], .error, [class*='error']") : null;
      const t = alert ? cleanText(alert.textContent || "") : "";
      if (t) texts.push(t);
    }
    const err = texts.map((t) => t.replace(/^error\b[:\s-]*/i, "").trim()).find((t) => t && t.length <= 200 && (out.marked || /\b(invalid|required|error|must|please|enter a valid|not valid|incorrect|too (long|short))\b/i.test(t)));
    out.error = err ? err.slice(0, 160) : "";
    return out;
  }
  function withNote(d) {
    const entry = d && d.ref ? entryOf(d.ref) : "";
    const n = d && d.ref ? _needsNote.get(d.ref) : null;
    let base = entry ? Object.assign({}, d, { entry }) : d;
    const el = d && d.ref ? elByRef(d.ref) : null;
    if (el) {
      const said = siteSaysOf(el);
      let has = false;
      try { has = !!filledNow(el); } catch (e) { has = false; }
      base = Object.assign({}, base, { marked: said.marked, filled: has }, said.error ? { site_error: said.error } : {});
      // (2026-12-14, Turo on Workday) an empty file box left for the person: the bar names the document
      // it takes ("Please attach your resume in ..."), never "I don't have an answer for this"
      if (!has && tagOf(el) === "INPUT" && String(el.type || "").toLowerCase() === "file") {
        const k = fileKindOf(el);
        base.file = k === "letter" || k === "other" ? k : (k === "resume" || !resumeHeldElsewhere(el)) ? "resume" : "other";
      }
    }
    const reason = d && d.ref ? needReason(d.ref) : "";
    if (reason) base = Object.assign({}, base, { reason });
    if (!n) return base;
    return Object.assign({}, base, { why: n.why, why_code: n.why_code }, n.suggest && !d.suggest ? { suggest: n.suggest } : {});
  }
  // ``wrong``: the answer the app left in it by mistake and could not undo (2026-12-02): the field
  // stays on the needs list while it still shows that answer, filled or not
  // ``invalid``: it shows text the site did not take (it marks it invalid): on the list while the
  // site's mark stays (the person retyping it clears it)
  function markNeeds(ref, suggest, wrong, invalid) {
    const el = elByRef(ref);
    if (!el || sideWidget(el)) return false;
    if (wrong) { try { el.__sjWrong = { ref, bad: String(wrong) }; } catch (e) { /* fine */ } }
    else if (invalid && errorTied(el)) { try { el.__sjGate = "invalid"; } catch (e) { /* fine */ } }
    else if (filledNow(el)) return false;
    if (suggest) _needsSuggest.set(ref, String(suggest).slice(0, 120));
    try { glow(el, false); } catch (e) { return false; }
    if (!_needs.includes(ref)) _needs.push(ref);
    return true;
  }
  // a field still needs the person: empty, or (the final check) still marked wrong / holding two files
  function stillNeeds(el) {
    if (!el) return false;
    if (el.__sjWrong) { if (readAnswer(el.__sjWrong.ref) === el.__sjWrong.bad) return true; el.__sjWrong = null; }
    if (el.__sjGate === "invalid") { if (errorTied(el)) return true; el.__sjGate = ""; }
    if (el.__sjGate === "dup") { if (deleteButtons(uploadArea(el) || el.parentElement || el).length > 1) return true; el.__sjGate = ""; }
    return !filledNow(el);
  }
  // (2026-11-26, the replay suite) one question is one item: the boxes of a checkbox or radio
  // group count once (Stripe's "countries you anticipate working in" said "38 need you" for 9
  // questions), and a group with a box ticked is answered.
  // and the parts of one question (Workday's month and year boxes of "From") count once too
  const _groupIds = new WeakMap();
  let _groupSeq = 0;
  function groupKey(el) {
    if (!el) return "";
    if (tagOf(el) === "INPUT" && /^(checkbox|radio)$/i.test(el.type || "") && el.name) return (el.form ? "f" : "d") + ":" + el.type + ":" + el.name;
    const box = el.closest ? el.closest("fieldset, [data-automation-id^='formField'], [data-automation-id^='dateInput']") : null;
    if (!box) return "";
    if (!_groupIds.has(box)) _groupIds.set(box, ++_groupSeq);
    return "q:" + _groupIds.get(box);
  }
  function needsList() {
    const seen = new Set();
    _needs = orderRefs(_needs.filter((r) => {
      const el = elByRef(r);
      if (!stillNeeds(el)) return false;
      const k = groupKey(el);
      if (!k) return true;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }));
    return _needs.slice();
  }
  function filledNow(el) {
    if (tagOf(el) === "INPUT" && /^(checkbox|radio)$/i.test(el.type || "")) {
      if (el.checked) return true;
      if (!el.name) return false;
      const scope = el.form || el.getRootNode() || document;
      try { return [...scope.querySelectorAll("input[type='" + el.type + "']")].some((x) => x.name === el.name && x.checked); } catch (e) { return false; }
    }
    if (isWidgetInput(el) || el.getAttribute("role") === "combobox") return !!(comboValue(el) || chosenPills(el).length);
    if (listButton(el)) return !!buttonChoice(el);                     // its words once it holds an answer
    if (isDateSeg(el)) return !!spinDigits(el);                        // read where the site draws it too
    if (el.__sjCard) return !(el.isConnected && cardBad(el));          // a folded card: right once the site says so
    // (2026-12-25, WHOOP on Ashby: a pressed Yes was named as the person's) a group of pressed
    // buttons holds its answer once one is pressed; an ARIA checkbox once it is checked
    if (el.getAttribute && el.getAttribute("data-tailor-widget") === "radio") return qsaSafe("[role='radio'], button[aria-pressed]", el).some(isOn);
    if (el.getAttribute && el.getAttribute("data-tailor-widget") === "checkbox") return el.getAttribute("aria-checked") === "true";
    // (2026-12-03, Gartner: "Upload a file (5MB max)" was left though "Kofi Gilbert Resume.pdf
    // successfully uploaded" was listed under it) a file box whose field lists an uploaded file is filled
    if (tagOf(el) === "INPUT" && /^file$/i.test(el.type || "")) {
      if (el.files && el.files.length) return true;
      // (2026-12-03, Capital One: "Upload a file (5MB max): this one's yours" beside "Kofi Gilbert
      // Resume.pdf 106.53 KB Successfully Uploaded!") the file box sits in a drop zone and the file
      // is listed BESIDE it: every box around it up to its field (never one holding another file box)
      // its words as shown (innerText keeps the line breaks: "…Resume.pdfUploaded: Just now" glued has no word edge)
      const tx = (box) => String((typeof box.innerText === "string" && box.innerText.trim() ? box.innerText : box.textContent) || "");
      const listed = (box) => qsaSafe("[data-automation-id*='file-upload-successful' i], [data-automation-id='fileName'], [data-automation-id*='uploadedFile' i]", box).some(boxShown)
        || /\bsuccessfully uploaded\b|\bupload(ed)? successful(ly)?\b|\buploaded\s*:/i.test(tx(box))
        // a listed file: its name and its size ("Kofi Gilbert Resume.pdf 106.53 KB"), never the box's
        // own "Accepted: .pdf, .docx (5MB max)"
        || (/[A-Za-z0-9_()-][A-Za-z0-9_ ()-]+\.(pdf|docx?|rtf|txt|odt)\b\s*\W{0,3}\s*\d+(\.\d+)?\s*(kb|mb)\b/i.test(tx(box))
            && !/\bmax(imum)?\b/i.test(tx(box).match(/\.(pdf|docx?|rtf|txt|odt)\b\s*\W{0,3}\s*\d+(\.\d+)?\s*(kb|mb)\b[^\n]{0,8}/i)[0]));
      for (let a = el.parentElement, i = 0; a && i < 8; a = a.parentElement, i++) {
        if (i > 0 && qsaSafe("input[type='file']", a).length > 1) break;
        if (listed(a)) return true;
        if (a.matches && a.matches("[data-automation-id^='formField'], fieldset, form, section")) break;
      }
      return false;
    }
    return !!String(el.value || "").trim();
  }
  /** Move to the next (dir 1) or previous (-1) field that needs the person: scroll, pointer, label. */
  // (2026-12-02, U.S. Bank: every 400 ms the needs watch pulled the caret back to the handed-over
  // field, so typing elsewhere (the person's, the walk's) was cut: "5035 S Eas", "63020511")
  // The caret moves to a needs field only when the PERSON asked (Previous / Next / Enter / the
  // chip): never by a timer (``o.auto``), never while a fill is working on the page, never while
  // the caret is in another field.
  let _fillBusyUntil = 0;
  function fillBusy(ms) { _fillBusyUntil = ms ? Date.now() + Math.min(Number(ms) || 0, 60000) : 0; return true; }
  function caretElsewhere(el) {
    const a = deepActive();
    return !!a && a !== document.body && !(el && (a === el || (el.contains && el.contains(a))))
      && (/^(INPUT|TEXTAREA|SELECT)$/.test(tagOf(a)) || !!a.isContentEditable || a.getAttribute("role") === "combobox");
  }
  async function needsStep(dir, o) {
    const auto = !!(o && o.auto);
    const noFocus = Date.now() < _fillBusyUntil || (auto && caretElsewhere((o && o.from) || null));   // the caret in the field just answered is the person moving on
    const list = needsList();
    if (!list.length) return { n: 0, i: -1 };
    _needsAt = dir === 0 ? 0 : (_needsAt + (dir < 0 ? -1 : 1) + list.length) % list.length;
    const ref = list[_needsAt];
    const el = elByRef(ref);
    // (2026-11-27, the owner: "Next takes too long, it looks stopped") the bar names the target
    // first, the page jumps to it (no smooth scroll to wait out), the settle wait is capped, and
    // the pointer lands on the field; nothing is re-checked before the move
    _needsCur = ref;
    if (el) tellNeeds({ n: list.length, i: _needsAt, label: shortName(el), suggest: _needsSuggest.get(ref) || "", ref, going: true });
    const w = walkStart(ref, { instant: true });
    if (w.scrolled && el) await settled(visibleBox(el), 250);
    currentGlow(ref);
    if (!noFocus) { try { if (el && el.focus) el.focus({ preventScroll: true }); } catch (e) { /* fine */ } }
    // (2026-11-26, the owner) a suggestion (an acknowledgement's words) is typed in and left
    // selected, so typing replaces it and Enter accepts it; a list's suggestion is only named
    const sug = _needsSuggest.get(ref) || "";
    if (!noFocus && sug && el && /^(line|multi)$/.test(needsKind(el)) && !filledNow(el)) {
      await typeVisibly(ref, sug, { perChar: 30, burst: 14 });
      try { el.focus({ preventScroll: true }); el.select(); } catch (e) { /* fine */ }
    }
    const P = window.TailorPointer;
    if (P && el) P.at(visibleBox(el), needsSay(el, sug), { now: true, stay: true });
    const name = shortName(el);
    tellNeeds({ n: list.length, i: _needsAt, label: name, suggest: sug, ref });
    startNeedsWatch();
    return withNote({ n: list.length, i: _needsAt, label: name, ref });
  }
  // The item's name in plain words, the same on the bar and beside the pointer: a long notice is
  // "the privacy notice" (or "the terms"), anything else its own question, cut at a word.
  // (2026-12-14, C.H. Robinson on Workday: the bubble read "Waiting on you for C.H. Robinson has
  // partnered with Survale to help us understand and make improvem...") a question of several
  // sentences is named by the one that ASKS, never by its first words: the sentence with the
  // question mark, else the one that asks ("Please select yes below if you consent to Survale
  // contacting you ..."), and in it what the person is asked ("Do you consent to Survale contacting
  // you?"). "" for a one-sentence question (its own words, cut at a word) and when nothing asks.
  const ASK_CUE = /\b(please (select|indicate|confirm|choose|answer|check|tick|tell|let)|do you|are you|have you|will you|would you|can you|could you|did you|if you|whether you)\b/i;
  const ASK_AUX = /^(are|were|have|had|will|would|can|could|do|did|should|may)\b/i;
  const ASK_HANG = /^(to|the|a|an|and|or|of|for|on|in|with|into|from|at|by|as|per|via|its|their|your|my|our|that|which|then|this|these|any|not)$/i;
  function askCut(t, max) {
    let w = String(t || "").replace(/[.?!:;,\s]+$/, "").split(" ").filter(Boolean);
    while (w.length > 3 && w.join(" ").length > max) w.pop();
    while (w.length > 2 && ASK_HANG.test(w[w.length - 1])) w.pop();
    // (2026-12-24, PayPal: "...management team,...") a cut never ends on a comma
    return w.join(" ").replace(/[,;:\-\s]+$/, "");
  }
  function askPart(raw) {
    const s = String(raw || "").replace(/\s+/g, " ").trim();
    // a full stop ends a sentence only after a real word or ")", never "U.S." of "U.S. Bank"
    const sents = s.split(/(?:(?<=[?!])|(?<=(?:[a-z]{3,}|\))\.))\s+(?=[A-Z\u201c"(])/).map((x) => x.trim()).filter(Boolean);
    if (sents.length < 2) return "";
    const pick = sents.find((x) => /\?$/.test(x)) || sents.slice().reverse().find((x) => ASK_CUE.test(x)) || "";
    if (!pick) return "";
    // the person's part: "if you consent to Survale contacting you for a survey" -> "consent to
    // Survale contacting you", said as the question it is
    const m = /\b(?:if|whether) you\s+(.+)$/i.exec(pick);
    if (m) {
      let c = m[1];
      const tail = /\s+(?:via|by|about|regarding|for|in order|so that|to help|because|when|as part)\b|\s*[,;:(]/i.exec(c);
      if (tail && c.slice(0, tail.index).split(" ").length >= 3) c = c.slice(0, tail.index);
      c = askCut(c, 52);
      if (c.split(" ").length < 2) return "";
      const q = ASK_AUX.test(c) ? c.replace(ASK_AUX, (w) => w + " you") : "do you " + c;
      return q.charAt(0).toUpperCase() + q.slice(1) + "?";
    }
    if (pick.length <= NAME_MAX) return pick;
    // a long asking sentence: from its own "do you" / "are you" on ("By continuing, do you agree...")
    const k = /\b(do|are|have|will|would|can|could|did) you\b/i.exec(pick);
    const from = k ? pick.slice(k.index) : pick;
    // (2026-12-24, TMEIC: "Did you provide completed information for all previous?", the cut made a
    // question nobody asked) its first clause when that is a question of its own, else its words
    // cut at a word and marked as cut, never closed with a "?" it does not have there
    const clause = /^([^,;:(]{20,}?)\s*[,;:(]/.exec(from);
    const one = clause && clause[1].split(" ").length >= 5 && clause[1].length <= NAME_MAX ? askCut(clause[1], NAME_MAX) : "";
    const cut = one || askCut(from, NAME_MAX - 3);
    if (!cut) return "";
    const head = cut.charAt(0).toUpperCase() + cut.slice(1);
    return one ? head + (k ? "?" : "") : head + "...";
  }
  // (2026-12-24, Bluesight and Smarsh on Lever: the stop line read "answer 'Yes'") one choice of a
  // Yes/No group is named by the group's question, never by its own word
  function choiceQuestion(el) {
    try {
      if (!el || tagOf(el) !== "INPUT" || !/^(radio|checkbox)$/i.test(String(el.type || "")) || !el.name) return "";
      const scope = el.form || el.getRootNode() || document;
      const peers = Array.from(scope.querySelectorAll("input[type='" + String(el.type).toLowerCase() + "']")).filter((o) => o.name === el.name);
      // a lone choice whose own word is only an answer (Bluesight's Yes-only radios) is named the same way
      const bare = /^(yes|no|n\/a|i agree|agree|i do|i do not|true|false)$/i.test(cleanLabel(rawLabel(el) || ""));
      return peers.length > 1 || bare ? cleanLabel(groupQuestionText(el) || "") : "";
    } catch (e) { return ""; }
  }
  // (2026-12-24, TMEIC) a name up to this long is the question whole; a longer one is cut at a word
  const NAME_MAX = 100;
  // (2026-12-24, PayPal on Eightfold: the job-board choices under "How did you hear about us?" have
  // no question of their own, and were named "Application questions", the section's heading) a
  // choice group whose only question is the heading of a section holding other questions is a
  // follow-up of the question just above it, and is named by that one
  function followUpQuestion(el, q) {
    try {
      const fs = el.closest && el.closest("fieldset");
      const same = optionSetOf(el);
      if (!fs || !same || cleanText(legendOf(el)) !== cleanText(q)) return "";
      const all = qsaSafe("input:not([type=hidden]), select, textarea, [role='combobox']", fs);
      if (!all.some((o) => o !== el && !same(o))) return "";
      const first = all.findIndex((o) => o === el || same(o));
      for (let i = first - 1; i >= 0; i--) {
        const o = all[i];
        if (same(o) || !boxShown(o)) continue;
        const t = cleanLabel(rawLabel(o) || widgetLabel(o) || o.getAttribute("aria-label") || "");
        if (t && cleanText(t) !== cleanText(q)) return t;
      }
    } catch (e) { /* named as it is */ }
    return "";
  }
  function shortName(el) {
    let cq = choiceQuestion(el);
    if (cq) cq = followUpQuestion(el, cq) || cq;
    // (PayPal: "Are you a current Government Official?A Government Official is...") two text
    // pieces of one label read as two sentences
    const raw = cleanLabel(cq || rawLabel(el) || widgetLabel(el) || el.getAttribute("aria-label") || "").replace(/\s*\*\s*$/, "")
      .replace(/([a-z][?!])(?=[A-Z])/g, "$1 ").replace(/\s+/g, " ").trim();
    if (raw.length > NAME_MAX) { const ask = askPart(raw); if (ask) return ask; }
    // (2026-12-12) a question is named by its own words, never as a notice: "Do you have any
    // restrictive covenants (non-compete...) or agreement with...?" is not "the terms"
    const notice = raw.length > 70 && !/\?/.test(raw);
    if (notice && /privacy|personal information|ccpa|data protection|gdpr/i.test(raw)) return "the privacy notice";
    if (notice && /terms|conditions|agreement|acknowledg/i.test(raw)) return "the terms";
    if (raw.length <= NAME_MAX) return raw;
    // (2026-12-14, Primerica: "Certain positions may involve access to..." named an export-control
    // question by its notice) a long label is named by its own question, the last sentence asked
    // (a sentence's own start: what comes before it ends a real sentence, never "U.S." of "U.S. Bank")
    const asked = (raw.match(/[^.?!]*[^.?!\s][^.?!]*\?/g) || []).map((x) => x.trim()).filter((x) => x.length >= 12);
    const ask = asked.length ? asked[asked.length - 1] : "";
    const before = ask ? raw.slice(0, raw.lastIndexOf(ask)).trim() : "";
    if (ask && before && /([a-z]{3,}|\))[.!?:]$/i.test(before)) {
      if (ask.length <= NAME_MAX) return ask;
      return askCut(ask, NAME_MAX - 3) + "...";
    }
    return askCut(raw, NAME_MAX - 3) + "...";
  }
  // The shell hears which item is current (a console line only it reads): the app's bar names the
  // same item the pointer does.
  let _needsSeq = 0;
  function tellNeeds(d) {
    d = withNote(d);
    if (d && !d.going) _needsTold = Number(d.n) || 0;
    // the last one is also kept for the shell to read (a frame's line may not reach its console)
    try { window.__sjNeedsLast = { seq: ++_needsSeq, d }; } catch (e) { /* fine */ }
    tellShell("needs", d);
  }
  // (2026-11-26, the owner) The fields that need the person, one after another: the caret in the
  // first, with the strong ring and "Fill this, then press Enter". Enter in a one-line box (the form
  // is never sent, armSubmitGuard) with a valid answer moves the caret, ring and pointer to the
  // next one; an empty or invalid answer stays and says so. A list, a choice or a tick box moves
  // on by itself once answered. A multi-line box keeps Enter for a new line: its "Next" chip (or
  // Cmd/Ctrl+Enter) moves on. Tab works as always. After the last one: the pointer ON the page's
  // own button with no words (the line says them). The bar's Previous / Next still work.
  let _needsCur = "";
  // A Workday select button (button[aria-haspopup=listbox]) and the answer it shows ("" while it
  // shows its own "Select One")
  const listButton = (el) => !!el && tagOf(el) === "BUTTON" && /listbox/i.test(el.getAttribute("aria-haspopup") || "");
  function buttonChoice(el) {
    const t = cleanText(el.textContent || el.getAttribute("aria-label") || "");
    return t && !isPlaceholderText(t) && !/^select\b/i.test(t) ? t : "";
  }
  function needsKind(el) {
    const t = tagOf(el);
    if (t === "TEXTAREA") return "multi";
    if (t === "INPUT" && /^file$/i.test(el.type || "")) return "file";
    if (t === "SELECT" || isWidgetInput(el) || el.getAttribute("role") === "combobox" || /^(checkbox|radio)$/i.test(el.type || "")) return "choice";
    // (2026-12-25, Ashby's Yes/No buttons) a group of pressed buttons, an ARIA checkbox: choices
    if (/^(radio|checkbox)$/.test((el.getAttribute && el.getAttribute("data-tailor-widget")) || "")) return "choice";
    // (2026-12-03, Gartner: "Fill this, then press Enter" beside a Workday Yes/No select) a select
    // button is a choice
    if (listButton(el)) return "choice";
    return "line";
  }
  function needsSay(el, sug) {
    const k = needsKind(el);
    if (sug && (k === "line" || k === "multi")) return "Suggested: " + sug + ". Press Enter to accept, or type your own";
    if (sug && k === "choice") return "Suggested: " + sug + ". Pick it, or choose another";
    return { line: "Fill this, then press Enter", multi: "Fill this, then press Next", choice: "Choose an answer", file: "Add the file here" }[k];
  }
  function answerValid(el) {
    if (!filledNow(el)) return false;
    try { return typeof el.checkValidity === "function" ? el.checkValidity() : true; } catch (e) { return true; }
  }
  // (2026-12-02, U.S. Bank's Workday page 2) The page's own button that takes the person on: its
  // Submit, else (a page in the middle of a multi-page form) its Next / Save and Continue, as
  // {el, words, kind: "submit" | "next"}, in the button's own words, or null. Never pressed here.
  const SUBMIT_WORDS = /^(submit( (my )?application)?|send( (my )?application)?|review and submit|complete application|apply( now)?)$/i;
  const NEXT_WORDS = /^(next( step| page)?|continue( to (the )?next (step|page))?|save (and|&) continue|save (and|&) next|review( (my |your )?application)?)$/i;
  function buttonWords(b) {
    return String((b && (b.innerText || b.value || b.getAttribute("aria-label"))) || "").replace(/\s+/g, " ").trim().slice(0, 40);
  }
  function pageButton() {
    const recipe = recipeFor();
    try { highlightSubmit(recipe); } catch (e) { /* fine */ }
    let sub = qsaDeep(".tailor-submit-hint")[0];
    if (!sub) {                       // no recipe for this site: the page's own Submit by its words
      const cands = qsaDeep("button, input[type='submit'], [role='button'], a").filter((b) => shown(b)
        && SUBMIT_WORDS.test(buttonWords(b)) && !sideButton(b));
      sub = cands[cands.length - 1] || null;
      // (2026-12-06, Google Careers) a job page's Apply STARTS the application: never outlined as
      // the person's Submit, and said as "start" to every reader (the agent presses it)
      if (sub && startNotSubmit(sub)) return { el: sub, words: buttonWords(sub) || "Apply", kind: "start" };
      if (sub) { injectStyle(); try { sub.classList.add("tailor-submit-hint"); } catch (e) { /* fine */ } }
    }
    if (sub) return { el: sub, words: buttonWords(sub) || "Submit", kind: "submit" };
    // no Submit on this page: its Next (the site's recipe first, then the button's words); an
    // Apply-worded one is the start of an application, never a page's Next; a page with no form
    // field (a job page and its carousel's "Next") has no Next of a form
    if (noFormFields()) return null;
    let nx = null;
    try { nx = continueButton(recipe); } catch (e) { nx = null; }
    if (nx && /^apply\b/i.test(buttonWords(nx))) nx = null;
    if (!nx) {
      const cands = qsaDeep("button, input[type='submit'], input[type='button'], [role='button'], a").filter((b) => shown(b)
        && NEXT_WORDS.test(buttonWords(b)) && !sideButton(b));
      nx = cands[cands.length - 1] || null;
    }
    return nx ? { el: nx, words: buttonWords(nx) || "Next", kind: "next" } : null;
  }
  // Nothing on the page needs the person: the pointer rests ON the page's own button (its Next,
  // its Submit, or a job page's Apply) with NO words. (2026-12-14, Kofi: "The bubble and the cursor
  // are all saying the same thing") Maud's bubble, or the bar with Maud off, already says "All
  // filled. Check it, then press Save and Continue" (app.js allFilledLine) and the button shows its
  // own words, so the arrow alone points at it.
  async function restOnSubmit(found) {
    const b = found || pageButton();
    if (!b) return null;
    const sub = b.el;
    // (2026-12-01, NVIDIA's Workday job page) an Apply button on a page with no application form is
    // the START of the application, not its Submit: never outlined as the Submit there
    const start = b.kind === "start" || (b.kind === "submit" && startNotSubmit(sub));
    if (start) { try { sub.classList.remove("tailor-submit-hint"); } catch (e) { /* fine */ } }
    try { sub.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (e) { sub.scrollIntoView(); }
    await settled(sub);
    try { window.TailorPointer && window.TailorPointer.at(sub, "", { now: true, stay: true, on: true }); } catch (e) { /* fine */ }
    try { sub.__sjStart = start; sub.__sjKind = b.kind; sub.__sjWords = b.words; } catch (e) { /* fine */ }
    return sub;
  }
  const START_LABEL = "Click Apply to start your application";
  // the page's own words for it ("Click Apply Now to start your application")
  function startLabel(words) { return words && APPLY_START_RE.test(words) ? "Click " + words + " to start your application" : START_LABEL; }
  // An Apply-worded button with no application field anywhere on the page (a job description
  // page): the form is not open yet. A field is a shown text box, text area, list, choice or file
  // box that is not a site search box or part of the site's header.
  function startNotSubmit(btn) {
    const t = String(btn.innerText || btn.value || btn.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    if (!/^apply\b/i.test(t)) return false;
    return noFormFields();
  }
  function noFormFields() {
    const fields = qsaDeep("input, textarea, select, [role='combobox'], [role='radio'], [role='checkbox']").filter((el) => {
      if (!shown(el)) return false;
      const type = String(el.getAttribute("type") || "").toLowerCase();
      if (/^(hidden|submit|button|reset|image|search)$/.test(type)) return false;
      if (el.closest && el.closest("[role='search'], header, nav")) return false;
      if (sideWidget(el)) return false;                 // a job alert box, a chat widget
      return true;
    });
    return fields.length === 0;
  }
  // (2026-12-02, the owner: "tell the user which one they need to fill") The needs list is LIVE:
  // the bar and the pointer follow the page, not what the fill saw. A field answered without
  // Enter (typed, then the person clicked away; ticked; the site filled it) moves the pointer on
  // once the person has left it; another field answered meanwhile updates the count; the last one
  // answered ends on the page's own button. Nothing moves while the person is typing in a box.
  let _needsTold = 0, _needsWatch = null;
  function deepActive() {
    let a = document.activeElement;
    try { while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; } catch (e) { /* fine */ }
    return a;
  }
  function focusedIn(el) {
    const a = deepActive();
    return !!el && !!a && (a === el || (!!el.contains && el.contains(a)));
  }
  function needsTick() {
    if (_needsMoving || Date.now() < _fillBusyUntil) return;
    const cur = needsCurEl();
    // the field went away (the person pressed the site's Next, the page changed): the new page's
    // fill says what is next there, never this list
    if (!cur || !cur.isConnected) { stopNeedsWatch(); return; }
    // (2026-12-03, Intuit on Avature: "Home country: this one's yours." stayed after the select was set)
    // a choice changed (a select, a radio, a box, a list) is answered at once, whoever changed it and
    // wherever the caret is; a text box is still being typed while the caret is in it
    const justChosen = Date.now() - _needsChangedAt < 2000 && filledNow(cur);
    if (!justChosen && focusedIn(cur) && (!filledNow(cur) || needsKind(cur) !== "choice")) return;   // still answering it
    const list = needsList();
    // the person is in another box: never take the caret from them
    const a = deepActive();
    const elsewhere = !!a && a !== document.body && !focusedIn(cur)
      && (/^(INPUT|TEXTAREA|SELECT)$/.test(tagOf(a)) || !!a.isContentEditable || a.getAttribute("role") === "combobox");
    if (elsewhere) {
      // they went to another field that needs them: that one is the current one, on the bar too
      const ref = list.find((r) => focusedIn(elByRef(r)));
      if (ref && ref !== _needsCur) {
        const el = elByRef(ref);
        _needsCur = ref; _needsAt = list.indexOf(ref); currentGlow(ref);
        try { const P = window.TailorPointer; if (P) P.at(visibleBox(el), needsSay(el, _needsSuggest.get(ref)), { now: true, stay: true }); } catch (e) { /* fine */ }
        tellNeeds({ n: list.length, i: _needsAt, label: shortName(el), ref });
        return;
      }
    } else if (!list.length || !stillNeeds(cur)) { needsNext(true); return; }
    if (list.length && list.length !== _needsTold) {
      const at = Math.max(0, list.indexOf(_needsCur));
      _needsAt = at;
      const el = elByRef(list[at]);
      tellNeeds({ n: list.length, i: at, label: el ? shortName(el) : "", ref: list[at] });
    }
  }
  function startNeedsWatch() { if (!_needsWatch) _needsWatch = setInterval(() => { try { needsTick(); } catch (e) { /* never in the page's way */ } }, 700); }
  // a change on the field the needs line names (or inside it): read it again now, not at the next tick
  let _needsChangedAt = 0;
  try {
    document.addEventListener("change", (e) => {
      try {
        if (!_needsWatch) return;
        const cur = needsCurEl(), t = e && e.target;
        if (!cur || !t) return;
        const near = cur === t || (cur.contains && cur.contains(t)) || (t.contains && t.contains(cur))
          || (cur.parentElement && t.parentElement && cur.parentElement === t.parentElement);
        if (!near) return;
        if (!/^(SELECT)$/.test(tagOf(t)) && !/^(checkbox|radio)$/i.test(t.type || "") && !(tagOf(t) === "SELECT" || select2Box(t))) {
          if (!(tagOf(t) === "INPUT" || tagOf(t) === "TEXTAREA")) return;
        }
        if (/^(SELECT)$/.test(tagOf(t)) || /^(checkbox|radio)$/i.test(t.type || "")) _needsChangedAt = Date.now();
        setTimeout(() => { try { needsTick(); } catch (x) { /* fine */ } }, 60);
      } catch (x) { /* never in the page's way */ }
    }, true);
  } catch (e) { /* no document events */ }
  function stopNeedsWatch() { clearInterval(_needsWatch); _needsWatch = null; }
  let _needsMoving = false;
  /** The current field is answered: on to the next one that needs the person, else to Submit. */
  async function needsNext(auto) {
    if (_needsMoving) return null;
    _needsMoving = true;
    try {
      const was = elByRef(_needsCur);
      const list = needsList();
      if (!list.length) {
        _needsCur = ""; stopGlows(); stopNeedsWatch();
        // the bar names the page's own button (its Next on a middle page, its Submit on the last)
        const b = pageButton();
        tellNeeds({ n: 0, i: -1, label: "", button: b ? b.words : "", where: b ? b.kind : "" });
        await restOnSubmit(b);
        return { done: true };
      }
      let i = was ? list.findIndex((r) => { const e = elByRef(r); return e && was.compareDocumentPosition(e) & 4; }) : 0;
      if (i < 0) i = 0;
      _needsAt = i - 1;
      return await needsStep(1, { auto: !!auto, from: was });
    } finally { _needsMoving = false; }
  }
  // Enter (or the chip, or Cmd/Ctrl+Enter in a multi-line box) on the current field.
  function needsEnter(el) {
    if (answerValid(el)) { needsNext(); return true; }
    const P = window.TailorPointer;
    if (P) {
      P.at(visibleBox(el), "This one still needs an answer", { now: true, stay: true });
      setTimeout(() => { try { if (_needsCur && elByRef(_needsCur) === el) P.at(visibleBox(el), needsSay(el, _needsSuggest.get(_needsCur)), { now: true, stay: true }); } catch (e) { /* fine */ } }, 1600);
    }
    return false;
  }
  function needsCurEl() { return _needsCur ? elByRef(_needsCur) : null; }
  // (2026-11-26, the owner, Stripe on Greenhouse) The apply agent's guided ask reads a field the
  // way a person sees it: a react-select keeps its choice beside an empty search box, so the box's
  // own value said "not answered" and the ask never moved on. {value, kind} or null.
  // Does the box behind ``ref`` hold an answer now (the guided walk's check after a pick)?
  function refHolds(ref) {
    try { const f = fieldValue(elByRef(ref)); return !!(f && f.value); } catch (e) { return false; }
  }
  function fieldValue(el) {
    if (!el) return null;
    const kind = needsKind(el);
    let value = "";
    if (tagOf(el) === "SELECT") { const o = el.options[el.selectedIndex]; value = o && o.value !== "" ? cleanText(o.text || "") : ""; }
    else if (tagOf(el) === "INPUT" && /^(checkbox|radio)$/i.test(el.type || "")) value = el.checked ? (cleanText(rawLabel(el) || "") || "checked") : "";
    else if (isWidgetInput(el) || el.getAttribute("role") === "combobox") value = shownChoice(el) || comboValue(el) || chosenPills(el).join(", ");
    else if (listButton(el)) value = buttonChoice(el);
    else if (el.getAttribute("data-tailor-widget") === "radio") {
      const on = qsaSafe("[role='radio'], button[aria-pressed]", el).find(isOn);
      value = on ? cleanText(rawText(on) || "") : "";
    } else if (el.getAttribute("data-tailor-widget") === "checkbox") value = el.getAttribute("aria-checked") === "true" ? "checked" : "";
    else value = String(el.value || "").trim();
    return { value: String(value || "").slice(0, 300), kind };
  }
  // The choice beside a react-select's search box in the site's own words ("No", not "no").
  function shownChoice(el) {
    const want = comboValue(el);
    if (!want) return "";
    let node = el;
    for (let i = 0; i < 5 && node.parentElement; i++) {
      node = node.parentElement;
      if (otherCombo(node, el)) break;
      const v = qsaSafe(VALUE_SEL, node).find((x) => norm(x.textContent) === want);
      if (v) return cleanText(v.textContent);
    }
    return "";
  }
  /** The pointer on a field the agent asks the person about, with what to do there: a list or a
   * choice moves on by itself once picked; a box once the person leaves it. */
  function pointNeeds(el) {
    const P = window.TailorPointer;
    if (!el || !P) return "";
    const k = needsKind(el);
    const say = { choice: "Pick one, it moves on by itself", line: "Type your answer, it moves on by itself",
                  multi: "Type your answer, it moves on by itself", file: "Add the file here" }[k];
    try { P.at(visibleBox(el), say, { now: true, stay: true }); } catch (e) { return ""; }
    return say;
  }
  /** Every field the person was asked about is answered: menus closed, the pointer on Submit. */
  // The page's own button that takes the person on, without pointing at it: {kind, words}
  function pageButtonKind() {
    let b = null;
    try { b = pageButton(); } catch (e) { b = null; }
    if (!b) { const w = nextWordsAny(); return w ? { kind: "next", words: w } : { kind: "", words: "" }; }
    return { kind: b.kind, words: b.words };
  }
  // (2026-12-03, Mass General Brigham: "checking its answers was taking too much time" on Workday's
  // Review step) a page that only shows what was entered: no box, list, choice or file to answer,
  // and the site's final Submit (or a step named Review / Summary). Nothing on it is the app's to
  // check: the person reads it and presses Submit. {review, boxes, button, name}
  function reviewReadOnly() {
    const sel = "input, select, textarea, [contenteditable='true'], [role='textbox'], [role='combobox'], [role='radio'], [role='checkbox'], button[aria-haspopup='listbox']";
    const boxes = qsaDeep(sel).filter((el) => {
      if (!boxShown(el) || el.disabled) return false;
      if (tagOf(el) === "INPUT" && /^(hidden|submit|button|reset|image)$/i.test(el.type || "")) return false;
      if (el.closest && el.closest("header, nav, [role='banner'], [role='navigation'], [role='search']")) return false;
      return true;
    }).length;
    let bk = { kind: "", words: "" };
    try { bk = pageButtonKind(); } catch (e) { bk = { kind: "", words: "" }; }
    // the step's name: Workday's progress bar, else the page's own heading (Amazon: "Review & submit")
    const name = pageName() || (qsaDeep("h1, h2, [role='heading']").filter(boxShown).map((h) => String(h.innerText || h.textContent || "").replace(/\s+/g, " ").trim()).find((t) => /\b(review|summary)\b/i.test(t)) || "");
    // (2026-12-03, Capital One: a JOB PAGE's "Apply" was taken for the site's Submit, so the agent
    // never pressed it) a job posting's Apply STARTS an application: never a review step. The button
    // must be a real final submit ("Submit", "Submit application", "Send"), or the step is named Review
    let jobPage = false;
    try { jobPage = jobPageOnly() || !!jobSignals().start; } catch (e) { jobPage = false; }
    const words = String(bk.words || "");
    const finalSubmit = bk.kind === "submit" && !/^apply\b/i.test(words) && /\b(submit|send|finish|complete)\b/i.test(words);
    const review = boxes === 0 && !jobPage && (finalSubmit || /\b(review|summary)\b/i.test(name));
    return { review, boxes, button: review ? words : "", name, job_page: jobPage };
  }
  // (2026-12-03) the page the app is working on, read cheaply: its address, its step, and whether
  // it is the site's "application received" page (a run on a page that is gone ends at once)
  function pageProbe() {
    let success = false;
    try { success = !!detectSuccess(); } catch (e) { success = false; }
    return { url: hereUrl(), step: stepNumber(), name: pageName(), success };
  }
  async function allDone() {
    try { await tidyMenus(); } catch (e) { /* fine */ }
    // the pointer on the page's own button (its Next mid-form, its Submit on the last), no words:
    // the line says what to do
    return !!(await restOnSubmit());
  }
  // (2026-11-26) The site's own window over the page (a privacy notice), as {title}, or null.
  function siteModal() {
    const P = window.TailorPointer;
    const m = P && P.openModal ? P.openModal() : null;
    if (!m) return null;
    const title = (P.titleOf && P.titleOf(m)) || "the window on the page";
    return formModal(m, title) ? { title, form: true } : { title };
  }
  // (2026-12-12, Walmart's "Add work experience") a site window that is a piece of the form: text
  // boxes or lists to fill, and no notice, terms, sign-in or code to read first. The walk fills the
  // boxes inside it (and only those: nothing behind it is touched while it is open).
  const NOTICE_MODAL = /\b(consent|terms|privacy|cookies?|notice|disclosure|acknowledg|agreement|sign ?in|log ?in|sign ?up|verif|password|code|captcha|session|timed? ?out|leave|discard|confirm)\b/i;
  function formModal(m, title) {
    try {
      if (NOTICE_MODAL.test(String(title || ""))) return false;
      // an account window (a password box) is the person's, whatever its title says
      if (qsaSafe("input[type='password']", m).some((x) => boxShown(x))) return false;
      return qsaSafe("input, select, textarea, [role='combobox'], [contenteditable='true']", m).some((x) => {
        const t = String(x.getAttribute("type") || "").toLowerCase();
        if (/^(hidden|submit|button|reset|image|checkbox|radio|file|search)$/.test(t)) return false;
        return boxShown(x) && !x.disabled && !x.readOnly;
      });
    } catch (e) { return false; }
  }
  // the refs of these that sit inside the site's open window (a form window: the walk's fields)
  function refsInModal(refs) {
    const P = window.TailorPointer;
    const m = P && P.openModal ? P.openModal() : null;
    if (!m) return [];
    return (refs || []).filter((r) => { const el = elByRef(r); return !!el && m.contains(el); });
  }
  // (2026-12-03, Capital One: a "Candidate Experience Survey" dialog covered the job page's Apply)
  // the site's own NON-essential overlays (a survey, feedback, a newsletter or job-alert sign-up)
  // closed with their own close button, so the agent can press what is under them. Never a dialog
  // that asks the person something the application needs (consent, terms, privacy, cookies, a
  // sign-in, a verification). -> the names closed
  const SIDE_OVERLAY = /\b(survey|feedback|newsletter|subscribe|job alerts?|talent (community|network)|stay (connected|in touch)|candidate experience|rate (us|your)|how (was|did) (your|we))\b/i;
  const NEEDED_OVERLAY = /\b(consent|terms|privacy|cookies?|agree|accept|acknowledg|notice|sign ?in|log ?in|verif|password|application|apply)\b/i;
  const CLOSE_WORDS = /^(close|dismiss|no,? thanks?|not now|maybe later|skip|cancel|x|\u00d7|\u2715)$/i;
  function dismissSideOverlays() {
    const closed = [];
    for (const d of qsaDeep("dialog[open], [role='dialog'], [role='alertdialog'], [aria-modal='true']")) {
      if (!boxShown(d)) continue;
      const head = d.querySelector && d.querySelector("h1, h2, h3, [role='heading']");
      const name = String(d.getAttribute("aria-label") || (head && head.textContent) || d.id || "").replace(/\s+/g, " ").trim();
      const idWords = String(d.id || "").replace(/[-_]+/g, " ");
      if (!SIDE_OVERLAY.test(name + " " + idWords) || NEEDED_OVERLAY.test(name)) continue;
      const btn = qsaSafe("button, [role='button'], a", d).find((b) => boxShown(b) && (
        /close|dismiss/i.test(String(b.id || "") + " " + String(b.className || "")) || CLOSE_WORDS.test(String(b.getAttribute("aria-label") || b.textContent || "").replace(/\s+/g, " ").trim())));
      if (!btn) continue;
      try { press(btn); closed.push(name.slice(0, 60)); } catch (e) { /* the next one */ }
    }
    return closed;
  }
  /** Read the site's window like a person: the pointer on its title ("Reading: <title>"), its text
   * scrolled through at a readable pace for about ``ms`` (a few seconds, not all of it). */
  async function readModal(ms) {
    const P = window.TailorPointer;
    const m = P && P.openModal ? P.openModal() : null;
    if (!m) return null;
    const title = (P.titleOf && P.titleOf(m)) || "";
    const head = (P.headOf && P.headOf(m)) || m;
    P.at(head, title ? "Reading: " + title : "Reading the window on the page", { now: true, stay: true });
    // the part of the window that scrolls (its body), else the window itself
    let box = null;
    for (const n of [m, ...qsaSafe("*", m)]) {
      if (n.scrollHeight > n.clientHeight + 40) { const g = getComputedStyle(n); if (/(auto|scroll)/.test(g.overflowY)) { box = n; break; } }
    }
    const total = Math.max(1500, Math.min(6000, Number(ms) || 3500));
    const t0 = Date.now();
    if (box) {
      const span = Math.min(box.scrollHeight - box.clientHeight, box.clientHeight * 2);
      while (Date.now() - t0 < total) {
        const f = Math.min(1, (Date.now() - t0) / total);
        box.scrollTop = Math.round(span * f);
        await plainSleep(80);
      }
    } else await plainSleep(total);
    return { title };
  }
  /** (2026-11-26, the owner) Before the walk: the boxes it will fill that the site already filled
   * (its resume parse, a saved draft) are emptied in one quick reset, so the form looks empty and
   * the walk fills each box once, top to bottom. Text boxes, text areas and plain lists with an
   * empty first choice only; a file, a tick box, a radio or a custom list is left as it is (the
   * walk picks our choice in it). Returns how many were emptied. */
  function resetBoxes(refs) {
    let n = 0;
    for (const ref of refs || []) {
      const el = elByRef(ref);
      if (!el || el.disabled || el.readOnly) continue;
      try {
        if (tagOf(el) === "SELECT") {
          const first = el.options[0];
          if (el.selectedIndex > 0 && first && (!first.value || /^(select|choose|--|please)/i.test(first.text || ""))) {
            el.selectedIndex = 0; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); n++;
          }
          continue;
        }
        if (isWidgetInput(el) || el.getAttribute("role") === "combobox") continue;
        if (tagOf(el) === "INPUT" && /^(file|checkbox|radio|hidden|submit|button)$/i.test(el.type || "")) continue;
        // the way the site's framework hears (never left: a form would flash "required" on each box)
        if ("value" in el && String(el.value || "")) { heardSet(el, "", ""); n++; }
      } catch (e) { /* left as it is */ }
    }
    return n;
  }
  // The field being filled glows for the moment it is filled (the needs-you ring's look, brighter).
  function flash(ref, on) {
    if (on) stopNeedsWatch();                 // a walk is filling: the needs list waits for its end
    const el = elByRef(ref);
    if (!el) return false;
    if (on) { if (!_glowEls.has(el)) { glow(el, true); el.__sjFlash = true; } }
    else if (el.__sjFlash) { el.__sjFlash = false; unglow(el); }
    return true;
  }
  function clearNeeds() {
    stopGlows(); stopNeedsWatch();
    _needs = []; _needsAt = -1; _needsCur = ""; _needsSuggest.clear(); _needsNote.clear();
    try { if (window.TailorPointer) window.TailorPointer.hide(); } catch (e) { /* fine */ }
    return true;
  }
  /** The end of a run: the pointer rests on the first field that needs the person, else on the
   * site's Submit (outlined, never pressed) with no words: the bar or Maud's bubble says them. */
  // ---- (2026-12-03, Tyson Foods' step 5 of 6: "Take Assessment", its error "You must complete the
  // assessment test to continue", and the bar said "Nothing new to fill here") A step that asks the
  // person to take an assessment or a test on another site before the application goes on: its
  // button by its own words, and no question on the page to answer. The app never presses it,
  // never answers or sends an assessment: the pointer shows it, the bar says what to do.
  const ASSESS_BTN = /^(take|start|begin|launch|complete|open|go to|continue to)\b[^.]{0,30}\b(assessments?|tests?|quiz(zes)?|exams?|evaluations?)\b|^(assessments?|tests?)$/i;
  function assessmentStep() {
    try { if (extractForm({ onlyEmpty: true }).some((f) => f.required)) return null; } catch (e) { return null; }
    const btn = qsaDeep("button, a, [role='button'], input[type='button']").filter((b) => shown(b) && !sideButton(b))
      .find((b) => ASSESS_BTN.test(buttonWords(b)));
    return btn ? { el: btn, words: buttonWords(btn) } : null;
  }
  // the page's own Next in its words, also on a page with no question (an assessment's step)
  function nextWordsAny() {
    const c = qsaDeep("button, input[type='submit'], input[type='button'], [role='button'], a").filter((b) => shown(b) && NEXT_WORDS.test(buttonWords(b)) && !sideButton(b));
    return c.length ? buttonWords(c[c.length - 1]) : "";
  }
  async function guideEnd() {
    const list = needsList();
    if (list.length) { _needsAt = -1; const r = await needsStep(1); return withNote({ where: "needs", n: list.length, label: r.label, ref: r.ref }); }
    stopNeedsWatch();
    const as = assessmentStep();
    if (as) {
      const P = window.TailorPointer;
      try { if (P) P.at(as.el, "Take it here, then come back", { on: true, stay: true, now: true }); } catch (e) { /* fine */ }
      return { where: "assessment", n: 0, button: as.words, next: nextWordsAny() };
    }
    const sub = await restOnSubmit();
    if (sub && sub.__sjStart) return { where: "start", n: 0, label: startLabel(sub.__sjWords), button: sub.__sjWords || "" };
    if (sub) return { where: sub.__sjKind === "next" ? "next" : "submit", n: 0, button: sub.__sjWords || "" };
    return { where: "none", n: 0 };
  }

  // (2026-11-26, Meriton) The app never submits, and no key ends up submitting for it. On a page
  // the app filled: Enter in a one-line box of a form that has a Submit button does NOT send the
  // form (the browser's "implicit submission"; the owner typed an answer the app asked for in the
  // site's own box and the application went); the site's own Enter handlers still run (a list's
  // search), only the form's default sending is stopped, and the pointer shows where the
  // person's Submit is. A Submit control is never clicked by a script (an untrusted click is
  // stopped before the site sees it). The person's own click on Submit is untouched.
  const SUBMIT_TEXT_RE = /^(submit( (my |your |the )?application)?|send( (my |your )?application)?|apply( now)?|complete( (my )?application)?|finish( (my )?application)?|submit and finish)$/i;
  function submitLike(node) {
    const b = node && node.closest ? node.closest("button, input[type='submit'], input[type='button'], [role='button'], a") : null;
    if (!b) return null;
    const t = String(b.innerText || b.value || b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    return SUBMIT_TEXT_RE.test(t) ? b : null;
  }
  const ONE_LINE_RE = /^(text|email|tel|url|number|search|password|date|month|week|time|datetime-local)$/i;
  function enterWouldSubmit(t) {
    if (!t || tagOf(t) !== "INPUT" || !ONE_LINE_RE.test(t.type || "text")) return false;
    if (t.getAttribute("role") === "combobox" || t.getAttribute("aria-autocomplete") || t.getAttribute("aria-expanded") === "true") return false;
    const f = t.form || (t.closest && t.closest("form"));
    if (!f) return false;
    return qsaSafe("button, input[type='submit']", f).some((b) => b.type === "submit" || submitLike(b));
  }
  function armSubmitGuard() {
    // (2026-11-26) every document of the form: the top page and each same-origin frame (iCIMS's
    // form lives in one); a frame another origin serves runs its own engine and its own guard
    let n = 0;
    for (const r of searchRoots()) if (r && r.nodeType === 9 && guardDoc(r)) n++;
    if (!window.__sjSubmitGuard) window.__sjSubmitGuard = true;
    return n > 0;
  }
  function guardDoc(doc) {
    if (doc.__sjSubmitGuard) return false;
    doc.__sjSubmitGuard = true;
    doc.addEventListener("keydown", (e) => {
      try {
        const cur = e.key === "Enter" && !e.isComposing ? needsCurEl() : null;
        if (cur && (e.target === cur || cur.contains(e.target))) {
          const kind = needsKind(cur);
          if (kind === "multi" && !(e.metaKey || e.ctrlKey)) return;     // a new line, as always
          if (kind === "line" || kind === "multi") { e.preventDefault(); needsEnter(cur); return; }
        }
        if (e.key !== "Enter" || e.isComposing || e.shiftKey || !enterWouldSubmit(e.target)) return;
        e.preventDefault();                                 // the box keeps its words; the form is not sent
        window.__sjEnterStopped = (window.__sjEnterStopped || 0) + 1;
        const f = e.target.form || e.target.closest("form");
        const sub = qsaSafe("button, input[type='submit']", f).find((b) => submitLike(b)) || null;
        const P = window.TailorPointer;
        if (P && sub) P.at(sub, "Press Submit yourself when you are ready", { now: true, stay: true, on: true });
      } catch (err) { /* never in the page's way */ }
    }, true);
    // (2026-12-14) the keydown rule above leaves a site's list box (role=combobox,
    // aria-autocomplete, an open list) its Enter, so react-select and Workday's list search keep
    // working. The browser sends a form on the KEYPRESS that follows an Enter keydown the site did
    // not cancel (its "implicit submission": a trusted click on the form's first Submit or Next,
    // which the click guard lets through). Stopping that keypress, in every one-line box of a form,
    // list boxes included, keeps every site keydown handler running and the form unsent. A tick
    // box or a round choice sends the form on Enter the same way, so it is stopped there too.
    doc.addEventListener("keypress", (e) => {
      try {
        if (e.key !== "Enter" || e.isComposing) return;
        const t = e.target;
        if (!t || tagOf(t) !== "INPUT" || !(ONE_LINE_RE.test(t.type || "text") || /^(checkbox|radio)$/i.test(t.type))) return;
        if (!(t.form || (t.closest && t.closest("form")))) return;
        e.preventDefault();
        window.__sjEnterStopped = (window.__sjEnterStopped || 0) + 1;
      } catch (err) { /* never in the page's way */ }
    }, true);
    doc.addEventListener("click", (e) => {
      try {
        if (e.isTrusted) return;                            // the person's own click (or a real one)
        const sb = submitLike(e.target);
        // (2026-12-02, U.S. Bank) a job page's "Apply" with no form on the page STARTS the
        // application and sends nothing: blocking it held the finishing agent on the job page
        // for 34 s (three swallowed presses, then a hunt for another way in).
        if (sb && startNotSubmit(sb)) return;
        if (sb) { e.preventDefault(); e.stopImmediatePropagation(); window.__sjClickStopped = (window.__sjClickStopped || 0) + 1; }
      } catch (err) { /* fine */ }
    }, true);
    return true;
  }

  // ---- (2026-11-26) Frames another origin serves (cross-origin iCIMS and friends) --------------
  // The shell runs this engine in such a frame too (shell-electron/frames.js) and walks its fields
  // in the same top-to-bottom order as the top page's. The person sees ONE pointer, drawn in the top
  // page: inside the frame, the pointer's moves are kept (relayPointer) and the shell places them
  // on the top page through the frame's own place there (frameBox, pointFrom).
  /** Each ref's place: in this document (``top``, ``left``: from the document's top) and in view. */
  function refPlaces(refs) {
    const out = [];
    for (const ref of refs || []) {
      const el = elByRef(ref);
      if (!el || !el.isConnected) continue;
      const r = topRect(visibleBox(el));
      out.push({ ref, top: r.top + (window.scrollY || 0), left: r.left, vtop: r.top, vbottom: r.bottom,
                 vleft: r.left, vright: r.right, width: r.width, height: r.height });
    }
    return out;
  }
  /** The place on THIS page of the frame the shell tagged ``prefix`` (its content box), or null. */
  function frameBox(prefix) {
    const f = qsaDeep(`iframe[data-sj-frame="${CSS.escape(String(prefix || ""))}"], frame[data-sj-frame="${CSS.escape(String(prefix || ""))}"]`)[0];
    if (!f) return null;
    const r = topRect(f);
    let pl = 0, pt = 0;
    try { const g = getComputedStyle(f); pl = parseFloat(g.paddingLeft) || 0; pt = parseFloat(g.paddingTop) || 0; } catch (e) { /* fine */ }
    const left = r.left + (f.clientLeft || 0) + pl, top = r.top + (f.clientTop || 0) + pt;
    return { left, top, width: f.clientWidth, height: f.clientHeight, abs: top + (window.scrollY || 0),
             vh: window.innerHeight || 800, vw: window.innerWidth || 1200 };
  }
  /** Draw the pointer on this page for a box a frame measured in its own view. */
  function pointFrom(prefix, rect, label, opts) {
    const P = window.TailorPointer;
    if (!P) return false;
    if (opts && opts.hide) { P.hide(); return true; }
    const b = frameBox(prefix);
    if (!b || !rect) return false;
    // only the part of the box the frame shows: a box scrolled out of the frame is not pointed at
    if (rect.bottom < 0 || rect.top > b.height || rect.right < 0 || rect.left > b.width) return false;
    const r = { left: rect.left + b.left, right: rect.right + b.left, top: rect.top + b.top, bottom: rect.bottom + b.top,
                width: rect.width, height: rect.height };
    return !!P.point(r, label, opts || {});
  }
  /** In a frame: the pointer's moves are kept for the shell (it draws them on the top page), never
   * drawn inside the frame, where the frame's edges would cut it off. The site-window checks
   * (coverOf, openModal) stay the overlay's own. */
  function relayPointer() {
    const P = window.TailorPointer;
    if (!P || P.__relay) return !!P;
    let seq = 0;
    const keep = (m) => { try { window.__sjPoint = Object.assign({ seq: ++seq }, m); } catch (e) { /* fine */ } return true; };
    const boxOf = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });
    const at0 = P.at;
    P.at = (el, label, opts) => {
      try {
        if (!el || !el.getBoundingClientRect) return false;
        const cov = P.coverOf ? P.coverOf(el) : null;
        if (cov) {
          const h = (P.headOf && P.headOf(cov)) || cov, t = P.titleOf ? P.titleOf(cov) : "";
          return keep({ rect: boxOf(h.getBoundingClientRect()), label: t ? "Reading: " + t : "Reading the window on the page", opts: opts || {} });
        }
        return keep({ rect: boxOf(el.getBoundingClientRect()), label, opts: opts || {} });
      } catch (e) { return false; }
    };
    P.point = (rect, label, opts) => keep({ rect: boxOf(rect), label, opts: opts || {} });
    P.hide = () => keep({ hide: true });
    P.state = () => null;
    P.__relay = true;
    P.__at0 = at0;
    return true;
  }
  /** The pointer move a frame kept since ``seq`` (relayPointer), its latest needs line, and (2026-11-26)
   * what its form says after the person pressed its Submit: when they did (``submitAt``), how many
   * boxes held an answer then, how many hold one now, and whether the site confirms it. */
  function relayTake(seq) {
    const p = window.__sjPoint, n = window.__sjNeedsLast;
    const stamp = submitStamp();
    const out = { point: p && p.seq > (Number(seq) || 0) ? p : null, needs: n || null, submitAt: stamp.at };
    if (out.submitAt) {
      out.filledAtSubmit = stamp.filled;
      out.submitUrl = String(window.__sjSubmitUrl || "");
      out.submitInFrame = !!window.__sjSubmitInFrame;
      try { out.form = formFill(); } catch (e) { out.form = null; }
      try { out.success = !!detectSuccess(); } catch (e) { out.success = false; }
    }
    return out;
  }
  /** {total, filled}: the form's answerable boxes, and how many hold an answer (text, a pick). */
  function formFill() {
    const all = extractForm({}), empty = extractForm({ onlyEmpty: true });
    return { total: all.length, filled: Math.max(0, all.length - empty.length) };
  }
  // (2026-11-26) The person pressed the form's Submit inside a frame (a real click or the form's own
  // submit): stamped for the shell, which then watches the frame for the site taking it (its
  // confirmation, or the same frame back to an empty form: Instacart's Greenhouse embed).
  // The stamp is also kept in the frame's own session storage, so a frame that loads its page again
  // right after the Submit still says it was pressed (``fresh``: a new run starts without one).
  const SUBMIT_KEY = "__sjFrameSubmit";
  function submitStamp() {
    let at = Number(window.__sjSubmitAt || 0), filled = Number(window.__sjFilledAtSubmit || 0);
    try {
      const k = JSON.parse(sessionStorage.getItem(SUBMIT_KEY) || "null");
      if (k && Number(k.at) > at) { at = Number(k.at); filled = Number(k.filled) || 0; }
    } catch (e) { /* storage off */ }
    return { at, filled };
  }
  function armFrameSubmitWatch(fresh) {
    if (fresh) {
      window.__sjSubmitAt = 0; window.__sjFilledAtSubmit = 0; window.__sjSubmitUrl = ""; window.__sjSubmitInFrame = false;
      try { sessionStorage.removeItem(SUBMIT_KEY); } catch (e) { /* storage off */ }
    }
    // (2026-11-26) every document of the form: this one and each same-origin frame (iCIMS's form
    // lives in one, reached by the top page's engine); ``submitInFrame`` says the Submit was in a frame
    let n = 0;
    for (const doc of searchRoots().filter((r) => r && r.nodeType === 9)) {
      if (doc.__sjFrameSubmitArmed) continue;
      doc.__sjFrameSubmitArmed = true;
      n++;
      const stamp = () => {
        try { window.__sjFilledAtSubmit = formFill().filled; } catch (e) { window.__sjFilledAtSubmit = 0; }
        window.__sjSubmitAt = Date.now();
        window.__sjSubmitInFrame = doc !== document;
        try { window.__sjSubmitUrl = String(doc.URL || ""); } catch (e) { window.__sjSubmitUrl = ""; }
        try { sessionStorage.setItem(SUBMIT_KEY, JSON.stringify({ at: window.__sjSubmitAt, filled: window.__sjFilledAtSubmit })); } catch (e) { /* storage off */ }
      };
      doc.addEventListener("submit", (e) => { if (e.isTrusted) stamp(); }, true);
      doc.addEventListener("click", (e) => { try { if (e.isTrusted && submitLike(e.target)) stamp(); } catch (err) { /* fine */ } }, true);
    }
    return n > 0;
  }
  /** A ref's box in this document's own view (for the shell's in-sight check from the top page). */
  function refRect(ref) {
    const el = elByRef(ref);
    if (!el) return null;
    const r = visibleBox(el).getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  }

  // (2026-11-26) What the person chose in the form's choice questions, as it stands the moment the person presses the site's
  // Submit: the shell keeps it (a console line it alone reads) and, once the site confirms the
  // application (applied_watch.js onSubmitted), saves the background answers among them through
  // the engine. Armed once per page; never in the page's way.
  function armSubmitSnapshot() {
    if (window.__sjSnapArmed) return false;
    window.__sjSnapArmed = true;
    const snap = () => {
      try {
        const items = [];
        for (const f of extractForm({})) {
          if (!f.options || !f.options.length) continue;
          const el = elByRef(f.ref);
          if (!el || !learnSaidHere(el)) continue;      // only what the person chose themselves
          const v = tagOf(el) === "SELECT" ? ((el.options[el.selectedIndex] || {}).text || "") : (/^(radio|checkbox)$/.test(el.type || "") ? learnValue(learnUnit(el)) : comboValue(el) || chosenPills(el).join(", "));
          if (String(v || "").trim()) items.push({ question: cleanLabel(f.label).slice(0, 300), value: String(v).trim().slice(0, 200), options: f.options.slice(0, MAX_CHOICES) });
        }
        tellShell("snapshot", { url: location.href, items: items.slice(0, 60) });
      } catch (e) { /* never in the page's way */ }
    };
    // only the person's own press (or the app's real one) on Submit: never a script's click, and a
    // submit only right after a real key or press (a form a script submits is not the person's)
    document.addEventListener("submit", (e) => {
      const last = _personEvs.length ? _personEvs[_personEvs.length - 1].t : 0;
      if (e && e.isTrusted && Date.now() - last <= 3000) snap();
    }, true);
    document.addEventListener("click", (e) => {
      if (!e || !e.isTrusted) return;
      try {
        const b = e.target && e.target.closest && e.target.closest("button, input[type='submit'], [role='button']");
        const t = b ? String(b.innerText || b.value || "").replace(/\s+/g, " ").trim() : "";
        if (b && (b.type === "submit" || /^(submit|send|apply)\b/i.test(t))) snap();
      } catch (e2) { /* fine */ }
    }, true);
    return true;
  }

  // ---- (2026-12-02, the owner) Learn from your answers -------------------------------------------
  // "For questions we never anticipated on job boards we never visited before, the orb will keep
  // learning my responses so that asking me repetitive questions keeps getting less and less."
  // While Autofill is on a page, every field the PERSON answers or changes (one handed to them, an
  // empty one, or one the app filled that they corrected) is noted on change or when they leave it,
  // never per keystroke: the question, the kind of field, the choices shown, the value, and (a
  // correction) what the app had put there. A field counts as theirs only after a real (trusted)
  // press, click or key on it, and only when what it holds now differs from what it held at that
  // first touch and from what the app itself filled: the app's own typing and picks set the
  // baseline (learnNoteApp from markFilled), so they are never learned. When the person moves on
  // (the site's Next, Save and Continue or Submit, or the page changes) the answers go to the shell
  // as one console line only it reads ("__sj_learn__"), which saves them in the answer library
  // (/api/answers/learn). Never a password, a verification or one-time code, a card number or
  // security code, a government id, or a file. Mirrored in applicant/learned.py NEVER.
  const LEARN_NEVER = /pass ?word|passcode|pass ?phrase|\bpin\b|verification|verify|one[- ]?time|\botp\b|security code|confirmation code|access code|sms code|\bcode sent\b|captcha|card ?number|credit card|debit card|\bcvv\b|\bcvc\b|\bcsc\b|expiry|expiration date|\biban\b|routing number|account number|sort code|social security|\bssn\b|\bsin\b|social insurance|national insurance|\bnino?\b|national id|national identity|government[- ]issued|government id|passport|driver'?s? licen[cs]e (number|no|#)|licen[cs]e number|tax (id|identification|number|file number)|\btin\b|\bitin\b|\bein\b|\bnric\b|\bcurp\b|\baadhaa?r\b|\bpan (card|number)\b|identity (card|document) number|id number|\bdigit \d+\b|\bcharacter \d+ of \d+\b/i;
  const LEARN_NEVER_AC = /one-time-code|cc-|password|webauthn/i;
  const LEARN_NEXT_RE = /^(next|next step|next page|continue|save (and|&) continue|save (and|&) next|save (and|&) proceed|proceed|review|review (and|&) submit|save|done)\b/i;
  const _learnUnits = new Map();         // unit key -> { key, el, kind, base, app, options, at }
  const _learnUnitOf = new WeakMap();    // a control -> its unit key
  let _learnSeq = 0, _learnLastCombo = null, _learnTimer = null;
  function learnUnit(target) {
    const t = target && target.nodeType === 1 ? target : (target && target.parentElement) || null;
    if (!t || !t.closest) return null;
    let el = t.closest("input, select, textarea, [role='combobox'], [role='radio'], [role='checkbox'], [role='switch'], [data-uxi-widget-type='selectinput']");
    if (!el) {
      // a press on a list's own box (react-select's control around its search input): its one list
      for (let n = t, i = 0; n && n.nodeType === 1 && i < 4 && !el; n = n.parentElement, i++) {
        const c = qsaSafe(COMBO_SEL, n);
        if (c.length > 1) break;
        if (c.length === 1) el = c[0];
      }
    }
    if (!el) return null;
    if (inPopupList(el)) return null;            // a choice inside an open list: its box is the unit
    let kind, rep = el;
    const tg = tagOf(el), type = String(el.type || "").toLowerCase();
    // (2026-12-03, Capital One / Gartner / Mass General Brigham on Workday: none of the person's answers
    // to a select button ("Select One" -> "Yes") were learned: a button was refused as a button) a
    // Workday select button is a list: its answer is the words it shows
    if (learnListButton(el)) {
      kind = "listbutton";
    } else if (tg === "INPUT" && type === "radio") {
      const root = rootOf(el);
      const peers = el.name ? qsaSafe("input[type='radio']", root).filter((r) => r.name === el.name) : [el];
      rep = peers[0] || el; kind = "radio";
    } else if (tg === "INPUT" && type === "checkbox") {
      const peers = checkboxGroup(el);
      rep = peers.length > 1 ? peers[0] : el; kind = peers.length > 1 ? "checkboxes" : "checkbox";
    } else if (el.getAttribute("role") === "radio") {
      rep = el.closest("[role='radiogroup']") || el.parentElement || el; kind = "aria-radio";
    } else if (/^(checkbox|switch)$/.test(el.getAttribute("role") || "")) {
      kind = "checkbox";
    } else if (isWidgetInput(el) || el.getAttribute("role") === "combobox") {
      kind = "combobox";
    } else if (tg === "SELECT") kind = "select";
    else if (tg === "TEXTAREA") kind = "textarea";
    else kind = type || "text";
    let key = _learnUnitOf.get(rep);
    if (!key) { key = "u" + (++_learnSeq); _learnUnitOf.set(rep, key); }
    return { key, el: rep, kind, control: el };
  }
  function learnListButton(el) {
    return !!el && tagOf(el) === "BUTTON" && /listbox/i.test(el.getAttribute("aria-haspopup") || "");
  }
  // a select button's answer: the words it shows, never its placeholder ("Select One")
  function learnButtonWords(el) {
    const t = cleanText(String(el.innerText || el.textContent || "").replace(/\s+/g, " "));
    return !t || isPlaceholderText(t) || /^select( one)?$/i.test(t) ? "" : t;
  }
  function learnValue(u) {
    const el = u.el;
    try {
      if (u.kind === "listbutton") return learnButtonWords(el);
      if (u.kind === "radio") {
        const root = rootOf(el);
        const on = (el.name ? qsaSafe("input[type='radio']", root).filter((r) => r.name === el.name) : [el]).find((r) => r.checked);
        return on ? cleanText(radioOptionText(on) || "") : "";
      }
      if (u.kind === "aria-radio") {
        const on = qsaSafe("[role='radio'], button[aria-pressed]", el).find(isOn);
        return on ? rawText(on) : "";
      }
      if (u.kind === "checkboxes") {
        return checkboxGroup(el).filter((c) => c.checked).map((c) => {
          const lab = checkboxLabel(c, rawLabel(c));
          return cleanText(lab.includes(": ") ? lab.slice(lab.lastIndexOf(": ") + 2) : lab);
        }).filter(Boolean).join(", ");
      }
      if (u.kind === "checkbox") {
        const on = tagOf(el) === "INPUT" ? el.checked : el.getAttribute("aria-checked") === "true";
        return on ? "Yes" : "";
      }
      if (u.kind === "select") {
        const o = el.options[el.selectedIndex];
        const t = o ? cleanText(o.textContent || o.value || "") : "";
        return !o || o.value === "" || isPlaceholderText(t) ? "" : t;
      }
      if (u.kind === "combobox") {
        const v = shownChoice(el) || comboValue(el) || chosenPills(el).join(", ");
        return isPlaceholderText(v) ? "" : cleanText(v);
      }
      return String(el.value || "").trim();
    } catch (e) { return ""; }
  }
  function learnQuestion(u) {
    const el = u.el;
    let q = "";
    try {
      if (u.kind === "radio" || u.kind === "checkboxes") q = groupQuestionText(el);
      else if (u.kind === "aria-radio") q = widgetQuestion(el);
      else if (u.kind === "combobox") q = widgetLabel(el);
      else if (u.kind === "listbutton") {
        // its field's own label (Workday: the formField's label; the button's aria-label holds its value too)
        const box = el.closest("[data-automation-id^='formField']") || el.parentElement;
        const lab = box ? box.querySelector("label, legend, [data-automation-id='promptLabel'], [id$='-label']") : null;
        q = (lab && (lab.innerText || lab.textContent)) || rawLabel(el) || String(el.getAttribute("aria-label") || "").split(/\s+select one\b|\s+required\b/i)[0];
      }
      else q = cleanLabel(rawLabel(el) || el.getAttribute("aria-label") || "");
    } catch (e) { q = ""; }
    return cleanText(cleanLabel(q)).replace(/[\s*✱:]+$/, "").slice(0, 300);
  }
  function learnOptions(u) {
    const el = u.el;
    try {
      if (u.kind === "select") return [...el.options].map((o) => cleanText(o.textContent || o.value)).filter((t) => t && !isPlaceholderText(t)).slice(0, MAX_CHOICES);
      if (u.kind === "radio") return qsaSafe("input[type='radio']", rootOf(el)).filter((r) => el.name ? r.name === el.name : r === el).map((r) => cleanText(radioOptionText(r))).filter(Boolean).slice(0, MAX_CHOICES);
      if (u.kind === "aria-radio") return qsaSafe("[role='radio'], button[aria-pressed]", el).map(rawText).filter(Boolean).slice(0, 40);
      if (u.kind === "checkboxes") return checkboxGroup(el).map((c) => { const l = checkboxLabel(c, rawLabel(c)); return cleanText(l.includes(": ") ? l.slice(l.lastIndexOf(": ") + 2) : l); }).filter(Boolean).slice(0, 40);
      if (u.kind === "listbutton") {
        // its own list (aria-controls) while it is open; else what was seen open before
        const id = el.getAttribute("aria-controls");
        const list = id ? (el.getRootNode && el.getRootNode().getElementById ? el.getRootNode().getElementById(id) : document.getElementById(id)) : null;
        const open = list ? qsaSafe("[role='option']", list).map((o) => cleanText(o.innerText || o.textContent || "")).filter((t) => t && !isPlaceholderText(t)) : [];
        if (open.length) _comboOptions.set(el, open);
        return (open.length ? open : (_comboOptions.get(el) || [])).slice(0, 40);
      }
      if (u.kind === "combobox") {
        const open = optionsFor(el).map((o) => cleanText(o.textContent || o.getAttribute("aria-label") || ""));
        return (open.length ? open : (_comboOptions.get(el) || [])).filter((t) => t && !isPlaceholderText(t)).slice(0, 40);
      }
    } catch (e) { /* none */ }
    return [];
  }
  // (2026-12-17, careers.walmart.com: the six boxes of an emailed code were learned as "Digit 2 of
  // 6" ... answers) One box of a split one-time code: a 1 or 2 character input among 4 to 8 alike
  // siblings. Its digit is never an answer, whatever the box is called.
  // (2026-12-17) its own name: as a second ``codeBox`` it replaced the code-box test above for every
  // caller, so a one-box "Verification code" (autocomplete one-time-code) was walked and filled again
  function splitCodeBox(el) {
    try {
      const max = parseInt(el.getAttribute("maxlength") || "0", 10);
      if (!(max >= 1 && max <= 2)) return false;
      const box = el.parentElement && el.parentElement.parentElement;
      const scope = (box && box.querySelectorAll("input").length <= 10) ? box : el.parentElement;
      if (!scope) return false;
      const alike = [...scope.querySelectorAll("input")].filter((x) => {
        const m = parseInt(x.getAttribute("maxlength") || "0", 10);
        return m >= 1 && m <= 2 && String(x.type || "text").toLowerCase() === String(el.type || "text").toLowerCase();
      });
      return alike.length >= 4 && alike.length <= 8;
    } catch (e) { return false; }
  }
  // A field whose answer is never kept, whatever it holds.
  function learnRefused(u, question) {
    const el = u.control || u.el;
    const type = String(el.type || "").toLowerCase();
    if (u.kind !== "listbutton" && /^(password|file|hidden|submit|button|reset|image|search)$/.test(type)) return true;
    if (LEARN_NEVER_AC.test(String(el.getAttribute("autocomplete") || ""))) return true;
    if (LEARN_NEVER.test(question) || LEARN_NEVER.test(String(el.name || "") + " " + String(el.id || "") + " " + String(el.getAttribute("placeholder") || ""))) return true;
    if (codeBox(el) || splitCodeBox(el)) return true;
    try { if (siteSearch(el) || honeypot(el)) return true; } catch (e) { /* fine */ }
    // (2026-12-03, Tyson Foods: "School or University = DePaul University" and "Field of Study =
    // Business Analytics" were learned as answers to every form) a field of a repeating section
    // (Work Experience n, Education n, a language, a website) is that one entry's, never one answer
    if (inRepeatingEntry(el)) return true;
    return false;
  }
  const ENTRY_SEL = "[data-automation-id^='workExperience-'], [data-automation-id^='education-'], [data-automation-id^='language-'], [data-automation-id^='websites-'], [data-automation-id^='certification-']";
  function inRepeatingEntry(el) {
    if (!el) return false;
    try { if (el.closest && el.closest(ENTRY_SEL)) return true; } catch (e) { /* fine */ }
    for (const kind of ["work", "edu"]) {
      let secs = [];
      try { secs = sectionsOf(kind); } catch (e) { secs = []; }
      if (secs.some((x) => x.box && x.box.contains(el))) return true;
    }
    return false;
  }
  function learnTouch(target) {
    const u = learnUnit(target);
    if (!u) return null;
    let rec = _learnUnits.get(u.key);
    if (!rec) {
      const question = learnQuestion(u);
      if (!question || learnRefused(u, question)) return null;
      rec = { key: u.key, el: u.el, control: u.control, kind: u.kind, question, base: learnValue(u), app: "", options: [], at: Date.now() };
      _learnUnits.set(u.key, rec);
    }
    if (u.kind === "combobox" || u.kind === "listbutton") _learnLastCombo = rec;
    const opts = learnOptions(rec);
    if (opts.length) rec.options = opts;
    return rec;
  }
  /** The app filled this control (markFilled): what it holds now is the app's, the baseline. */
  function learnNoteApp(el) {
    try {
      const u = learnUnit(el);
      if (!u) return;
      const v = learnValue(u);
      const rec = _learnUnits.get(u.key);
      _learnAppVals.set(u.key, v);
      if (rec) { rec.base = v; rec.app = v; }
    } catch (e) { /* never in the fill's way */ }
  }
  const _learnAppVals = new Map();       // unit key -> what the app filled there
  // The answers the person gave since the last move-on: [{question, kind, options, value, was}].
  function learnItems() {
    const out = [];
    for (const rec of _learnUnits.values()) {
      if (!rec.el || !rec.el.isConnected) continue;
      const v = learnValue(rec);
      const app = _learnAppVals.has(rec.key) ? _learnAppVals.get(rec.key) : "";
      if (!v || v === rec.base || (app && v === app)) continue;
      // only what the field held right after the person's own input: a value the page's script
      // put there later is not their answer
      if (rec.said === undefined || v !== rec.said) continue;
      if ((rec.kind !== "combobox" && rec.kind !== "listbutton") || !rec.options.length) { const o = learnOptions(rec); if (o.length) rec.options = o; }
      out.push({ question: rec.question, kind: rec.kind, options: rec.options.slice(0, MAX_CHOICES), value: v.slice(0, 4000), was: app && app !== v ? app.slice(0, 4000) : "" });
    }
    return out.slice(0, 60);
  }
  // The page's step, in its own words: the current step of its progress bar, else its heading.
  function learnStep() {
    try {
      const cur = qsaDeep("[aria-current='step'], [data-automation-id='progressBarActiveStep']").find((x) => cleanText(x.innerText || x.textContent));
      if (cur) return cleanText(cur.innerText || cur.textContent).slice(0, 80);
      const h = qsaDeep("h1, h2, [role='heading']").find((x) => { try { return shown(x) && cleanText(x.innerText); } catch (e) { return false; } });
      if (h) return cleanText(h.innerText).slice(0, 80);
    } catch (e) { /* the title then */ }
    return cleanText(document.title || "").slice(0, 80);
  }
  // What a field holds just after the person's own (trusted) input on it is what they said. A box,
  // a browser list, a radio or a checkbox is read at its input or change event; a later value counts
  // only when it is the same answer in the site's own format. A site's own list shows its choice a
  // moment after it is made, so it is read once more when the short wait after a choice ends (an
  // option pressed, a key in the list), never after a press that only opens it.
  const LEARN_SAID_MS = 1500;
  const LEARN_SITE_LIST = /^(combobox|listbutton|aria-radio)$/;
  const learnPlain = (v) => String(v).toLowerCase().replace(/[.,]00(?!\d)/g, "").replace(/(^|\D)0+(?=\d)/g, "$1").replace(/[^\p{L}\p{N}]+/gu, "");
  function learnNoteSaid() {
    const now = Date.now();
    for (const rec of _learnUnits.values()) {
      if (!rec.el || !rec.el.isConnected) continue;
      if (rec.choseAt && now - rec.choseAt <= LEARN_SAID_MS) { rec.said = learnValue(rec); continue; }
      if (!rec.said) continue;
      const v = learnValue(rec);
      if (v !== rec.said && learnPlain(v) && learnPlain(v) === learnPlain(rec.said)) rec.said = v;
    }
  }
  /** Does this control hold the answer the person gave it themselves? */
  function learnSaidHere(el) {
    learnNoteSaid();
    const u = learnUnit(el), rec = u && _learnUnits.get(u.key);
    return !!(rec && rec.said && learnValue(rec) === rec.said);
  }
  function learnSay(commit, held) {
    learnNoteSaid();
    const items = learnItems();
    if (!items.length && !commit) return items;
    tellShell("learn", { commit: !!commit, held: !!held, url: location.href, step: learnStep(), items });
    if (commit) {
      // what was said is the baseline now: the same answer is not sent again from this page
      for (const rec of _learnUnits.values()) { if (rec.el && rec.el.isConnected) rec.base = learnValue(rec); }
    }
    return items;
  }
  function learnSoon() {
    clearTimeout(_learnTimer);
    // a list's choice lands in its box a moment after the click (react-select, Workday)
    _learnTimer = setTimeout(() => learnSay(false), 250);
  }
  // While the app itself fills (a fill, the agent's finish), nothing is noted: its own key presses
  // and clicks go through the browser as real ones. What the person said so far is said first; on
  // release, what every field holds is the new baseline (the app's own values are never learned).
  let _learnHeld = false;
  function learnHold(on) {
    if (on) { if (!_learnHeld) learnSay(false, true); _learnHeld = true; return true; }
    _learnHeld = false;
    for (const rec of _learnUnits.values()) { if (rec.el && rec.el.isConnected) rec.base = learnValue(rec); }
    return true;
  }
  function learnOnEvent(e) {
    try {
      if (!e || !e.isTrusted || _learnHeld) return;
      const t = e.target;
      if (e.type === "click" || e.type === "submit") {
        const b = e.type === "submit" ? null : (t && t.closest ? t.closest("button, input[type='submit'], input[type='button'], [role='button'], a") : null);
        const words = b ? String(b.innerText || b.value || b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim() : "";
        if (e.type === "submit" || (b && (submitLike(b) || LEARN_NEXT_RE.test(words)))) { clearTimeout(_learnTimer); learnSay(true); return; }
      }
      // a choice clicked in an open list belongs to the list's box (the one focused, else the last)
      if (t && t.closest && inPopupList(t)) {
        const a = t.getRootNode && t.getRootNode().activeElement;
        const rec = (a && learnUnit(a) && learnTouch(a)) || _learnLastCombo;
        if (rec && e.type === "click") rec.choseAt = Date.now();
        if (rec) learnSoon();
        return;
      }
      const rec = learnTouch(t);
      if (rec) {
        if (e.type === "input" || e.type === "change") rec.said = learnValue(rec);
        else if (LEARN_SITE_LIST.test(rec.kind) ? e.type === "keydown" || (e.type === "click" && rec.kind === "aria-radio" && t !== rec.el)
          : e.type === "click" && rec.kind === "checkbox" && tagOf(rec.el) !== "INPUT") rec.choseAt = Date.now();
      }
      if (rec && (e.type === "change" || e.type === "focusout" || e.type === "click")) learnSoon();
    } catch (err) { /* never in the page's way */ }
  }
  /** Start noting the person's answers on this page (the top page and its same-origin frames). */
  function armLearn() {
    learnHold(false);
    let n = 0;
    for (const doc of searchRoots().filter((r) => r && r.nodeType === 9)) {
      if (doc.__sjLearnArmed) continue;
      doc.__sjLearnArmed = true;
      n++;
      for (const ev of ["pointerdown", "keydown", "input", "change", "focusout", "click", "submit"]) doc.addEventListener(ev, learnOnEvent, true);
      try { (doc.defaultView || window).addEventListener("pagehide", () => learnSay(false), true); } catch (e) { /* fine */ }
    }
    return n > 0;
  }
  /** What the person answered so far, without moving on (the shell's read before a page change). */
  function learnPending() { return learnItems(); }

  // ---- (2026-11-26, the owner) The final check before "Check it, then submit" -----------------
  // Read every answerable field of this document (and its same-origin frames) fresh from the page:
  // required by the form (required, aria-required, an asterisk label, or the shell's reading of
  // Chrome's accessibility tree: data-sj-ax-required), what it holds (text, a pick, a tick in its
  // group, a file), and whether the site marks it wrong (aria-invalid, the browser's own check, an
  // error line tied to it). A required field that is empty or wrong becomes a needs-you item; a file
  // box with more than one file and a one-answer group with more than one tick are flagged too. The
  // end message is made from this alone: "Filled N" counts the fields that hold an answer NOW.
  function requiredNow(el, f) {
    if (f && f.required) return true;
    try {
      if (isDateSeg(el) && dateRequired(el)) return true;
      if (el.required || el.getAttribute("aria-required") === "true" || el.getAttribute("data-sj-ax-required") === "1") return true;
      const g = el.closest && el.closest("[role='radiogroup'], [role='group'], fieldset");
      if (g && (g.getAttribute("aria-required") === "true" || g.getAttribute("data-sj-ax-required") === "1")) return true;
      return /\*\s*$/.test(String(rawLabel(el) || widgetLabel(el) || "").trim());
    } catch (e) { return false; }
  }
  function holdsAnswer(el, f) {
    const t = tagOf(el), type = String(el.type || "").toLowerCase();
    if (t === "INPUT" && type === "file") return !!(el.files && el.files.length) || (deleteButtons(uploadArea(el) || el.parentElement || el).length > 0) || filledNow(el);
    if (t === "INPUT" && type === "radio") {
      const root = rootOf(el);
      return el.name ? qsaSafe(`input[type="radio"][name="${CSS.escape(el.name)}"]`, root).some((r) => r.checked) : el.checked;
    }
    if (t === "INPUT" && type === "checkbox") return el.checked || checkboxGroup(el).some((c) => c.checked);
    if (el.getAttribute && el.getAttribute("role") === "checkbox") return el.getAttribute("aria-checked") === "true";
    if (el.getAttribute && el.getAttribute("role") === "radiogroup") return !!qsaSafe("[role='radio'][aria-checked='true']", el).length;
    // (2026-12-25, WHOOP on Ashby: a pressed Yes was named as the person's at the end) a group of
    // pressed buttons holds its answer once one is pressed
    if (el.getAttribute && el.getAttribute("data-tailor-widget") === "radio") return qsaSafe("[role='radio'], button[aria-pressed]", el).some(isOn);
    if (t === "SELECT") {
      const o = el.options[el.selectedIndex];
      return !!(o && String(o.value || "").trim() && !/^(select|choose|--|please)/i.test(String(o.text || "").trim()));
    }
    if (isWidgetInput(el) || (el.getAttribute && el.getAttribute("role") === "combobox")) return !!(comboValue(el) || chosenPills(el).length);
    // (2026-12-14, C.H. Robinson on Workday: a required "Select One" list read as answered, so the
    // end said nothing was left) a select button holds an answer only when it SHOWS one, never by
    // its value attribute (the same rule as the needs list, filledNow)
    if (listButton(el)) return !!buttonChoice(el);
    return !!String(el.value || "").trim();
  }
  function errorTied(el) {
    try {
      if (el.getAttribute("aria-invalid") === "true") return true;
      const ids = [el.getAttribute("aria-errormessage"), el.getAttribute("aria-describedby")].filter(Boolean).join(" ").split(/\s+/);
      for (const id of ids) {
        const n = id && byId(el, id);
        if (n && shown(n) && /error|invalid|required|must|please/i.test((n.className || "") + " " + (n.getAttribute("role") || "") + " " + (n.textContent || ""))) return true;
      }
    } catch (e) { /* fine */ }
    return false;
  }
  // (2026-12-24, the eyes' live runs: a box that was filled, a tick box Maud ticked, was still listed
  // among "These N are yours" because the site's "This field is required" line, drawn when it was
  // empty, had not gone yet) a box that HOLDS an answer is wrong only when the site says something
  // about that answer: a "required" / "please fill" line beside a filled box is stale and says
  // nothing; a tick box that is ticked is never wrong by such marks
  const REQUIRED_MSG_RE = /^\W*(this (field|question|box)( is)? required|(is |field )?required( field)?|please (fill( in| out)?|complete|answer|select|choose|check|tick|provide)( (in |out )?(this|the) (field|question|box))?|(this|the) (field|question) (is )?(mandatory|required)|mandatory( field)?|cannot be (blank|empty)|(must|should) not be (blank|empty)|you must (accept|agree|tick|check)[^.]*)\W*$/i;
  function staleFree(el) {
    if (tagOf(el) === "INPUT" && /^(checkbox|radio)$/i.test(el.type || "")) return false;
    if (isTickBox(el)) return false;
    try {
      const ids = [el.getAttribute("aria-errormessage"), el.getAttribute("aria-describedby")].filter(Boolean).join(" ").split(/\s+/);
      let msg = false, real = false;
      for (const id of ids) {
        const n = id && byId(el, id);
        if (!n || !shown(n) || !/error|invalid|required|must|please/i.test((n.className || "") + " " + (n.getAttribute("role") || "") + " " + (n.textContent || ""))) continue;
        msg = true;
        const t = cleanText(n.textContent || "");
        if (t && !REQUIRED_MSG_RE.test(t)) real = true;
      }
      if (real) return true;
      if (msg) return false;                   // only a stale "required" line beside a filled box
      return el.getAttribute("aria-invalid") === "true";
    } catch (e) { return false; }
  }
  // (2026-12-07, Google Careers' "Please indicate your race / ethnic group (choose all that apply)*",
  // the owner: "why the orb clearly not say it has missed one answer") a pick-any list drawn as a
  // listbox that is always open on the page (role=option rows, aria-selected; the real checkboxes
  // inside are hidden): ONE question, named by the list. The app never answers it (the person's own,
  // often self-identification); the end check names it when it is required and nothing is picked.
  // A dropdown's popup (a combobox owns it, or it sits in a dialog or a menu) is not one.
  function pickAnyQuestion(lb) {
    for (let n = lb.parentElement, i = 0; n && i < 4; n = n.parentElement, i++) {
      const aria = n.getAttribute && n.getAttribute("aria-label");
      if (aria) return cleanText(aria);
      const own = [...n.childNodes].filter((c) => c.nodeType === 3).map((c) => c.nodeValue).join(" ");
      if (cleanText(own)) return cleanText(own);
    }
    return "";
  }
  function pickAnyLists() {
    const out = [];
    for (const r of searchRoots()) {
      for (const lb of qsaSafe("[role='listbox'][aria-multiselectable='true']", r)) {
        if (!shown(lb) || (lb.closest && lb.closest("[role='combobox'], [role='dialog'], [role='menu']"))) continue;
        if (lb.id && qsaSafe(`[aria-controls~="${CSS.escape(lb.id)}"], [aria-owns~="${CSS.escape(lb.id)}"]`, rootOf(lb)).length) continue;
        const opts = qsaSafe("[role='option']", lb).filter((o) => shown(o));
        if (opts.length < 2) continue;
        const question = pickAnyQuestion(lb);
        const required = lb.getAttribute("aria-required") === "true" || /\(required\)\s*$/i.test(question) || REQUIRED_MARK.test(question);
        const picked = opts.some((o) => o.getAttribute("aria-selected") === "true" || o.getAttribute("aria-checked") === "true");
        const label = cleanLabel(lb.getAttribute("aria-label") || question.replace(/\s*\(required\)\s*$/i, ""));
        out.push({ el: lb, ref: fieldRef(lb), label, required, picked });
      }
    }
    return out;
  }
  function verifyForm() {
    return withRoots(() => {
      const out = { needs: [], invalid: [], dup_uploads: [], multi_ticked: [], filled: 0, total: 0 };
      const seen = new Set();
      for (const f of extractForm({})) {
        const el = elByRef(f.ref);
        if (!el || seen.has(el)) continue;
        seen.add(el);
        if (el.closest && el.closest("[role='listbox'][aria-multiselectable='true']")) continue;   // its list is the question (below)
        // (2026-12-25, TMEIC on Workable: 3 of 5 empty required boxes named) a custom dropdown's box
        // is read-only by design, which shown() reads as "not for a person": its box on screen counts
        const onScreen = f.widget ? boxShown(visibleBox(el)) : shown(visibleBox(el));
        if (!onScreen && !(tagOf(el) === "INPUT" && /^file$/i.test(el.type || ""))) continue;
        // a date is ONE item, by its own name ("From"), held once every part of it is
        const dg = isDateSeg(el) ? segGroupOf(el) : null;
        const segs = dg ? qsaSafe(SPIN_SEL, dg).filter(boxShown) : [];
        for (const x of segs) seen.add(x);
        const has = dg ? segs.length > 0 && segs.every((x) => spinDigits(x)) : holdsAnswer(el, f);
        out.total++;
        if (has) out.filled++;
        const label = (dg && dateLabelOf(el)) || shortName(el) || cleanLabel(f.label || "");
        if (requiredNow(el, f) && !has) { out.needs.push({ ref: f.ref, label }); continue; }
        let bad = false;
        try { bad = (has ? staleFree(el) : errorTied(el)) || (has && typeof el.checkValidity === "function" && !el.checkValidity()); } catch (e) { bad = false; }
        if (bad) out.invalid.push({ ref: f.ref, label });
        if (tagOf(el) === "INPUT" && /^file$/i.test(el.type || "") && !el.multiple) {
          const n = deleteButtons(uploadArea(el) || el.parentElement || el).length;
          if (n > 1) out.dup_uploads.push({ ref: f.ref, label, files: n });
        }
      }
      // (2026-12-31, JPMorgan) a folded card the site marks wrong, named by its school or job
      for (const el of cardsAll()) {
        out.total++;
        if (!cardBad(el)) { out.filled++; continue; }
        el.__sjCard = true;
        out.needs.push({ ref: fieldRef(el), label: cardLabel(el) });
      }
      for (const p of pickAnyLists()) {
        if (seen.has(p.el)) continue;
        seen.add(p.el);
        out.total++;
        if (p.picked) out.filled++;
        else if (p.required) out.needs.push({ ref: p.ref, label: p.label });
      }
      for (const r of searchRoots()) {
        for (const g of qsaSafe("[role='radiogroup']", r)) {
          const on = qsaSafe("[role='radio'][aria-checked='true']", g);
          if (on.length > 1) out.multi_ticked.push({ label: cleanText(g.getAttribute("aria-label") || g.textContent || "").slice(0, 70) });
        }
      }
      return out;
    });
  }
  // (2026-12-14, C.H. Robinson on Workday) the fields the finishing agent hands back as the
  // person's own choice (a consent to a third party contacting them): marked like every field that
  // needs the person, with the "choice" note, so the end names them, the pointer goes to them and
  // Next reaches them. ``labels``: the questions as the agent read them (its view cuts them at 80).
  // Returns [{ ref, label }] for each one marked, the label its plain name (shortName).
  function markPersons(labels) {
    const sq = (t) => cleanLabel(String(t || "")).replace(/(\u2026|\.\.\.)$/, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const want = (Array.isArray(labels) ? labels : [labels]).map(sq).filter((w) => w.length >= 6);
    if (!want.length) return [];
    return withRoots(() => {
      const out = [];
      // (2026-12-24, PayPal, TMEIC, Smarsh: each race box, and each of a Yes/No pair, was marked
      // and named on its own) one choice group is one item: marked once, named by its question
      const groups = [];
      const groupKey = (el) => {
        if (tagOf(el) !== "INPUT" || !/^(radio|checkbox)$/i.test(el.type || "")) return null;
        if (el.name) return String(el.type).toLowerCase() + "|" + el.name;
        const g = el.closest && el.closest("fieldset, [role='group'], [role='radiogroup']");
        return g || null;
      };
      for (const f of extractForm({})) {
        const el = elByRef(f.ref);
        if (!el || out.some((o) => o.ref === f.ref) || holdsAnswer(el, f)) continue;
        const gk = groupKey(el);
        if (gk && groups.includes(gk)) continue;
        // a choice also answers to its own words (the agent names a box by them)
        const ownWords = tagOf(el) === "INPUT" && /^(radio|checkbox)$/i.test(el.type || "")
          ? cleanText(el.getAttribute("aria-label") || (el.labels && el.labels[0] && el.labels[0].textContent) || "") : "";
        // never by a section's heading alone (PayPal's "Application questions" names a dozen boxes):
        // a follow-up choice answers to the question above it
        const cq = choiceQuestion(el);
        const fu = cq ? followUpQuestion(el, cq) : "";
        const fs = el.closest && el.closest("fieldset");
        const sameSet = optionSetOf(el);
        const heading = fs && qsaSafe("input:not([type=hidden]), select, textarea", fs).some((o) => o !== el && !(sameSet && sameSet(o))) ? sq(legendOf(el)) : "";
        const names = [sq(f.label), sq(rawLabel(el) || widgetLabel(el) || ""), sq(fu || cq), sq(ownWords)].filter((x) => x && (!heading || (x !== heading && !x.startsWith(heading + " "))));
        if (!want.some((x) => names.some((y) => y === x || y.startsWith(x) || (y.length >= 12 && x.startsWith(y))))) continue;
        noteNeeds(f.ref, { why: "Your choice", why_code: "choice" });
        if (markNeeds(f.ref)) { out.push({ ref: f.ref, label: shortName(el) }); if (gk) groups.push(gk); }
        else _needsNote.delete(f.ref);
      }
      return out;
    });
  }
  /** The check, and every required field it found empty or wrong outlined as needs-you (ring),
   * in page order. {needs: n, filled, total, items: [labels], invalid, dup_uploads, multi_ticked}. */
  function verifyAndMark() {
    const v = verifyForm();
    for (const x of v.needs) markNeeds(x.ref);
    for (const [list, kind] of [[v.invalid, "invalid"], [v.dup_uploads, "dup"]]) {
      for (const x of list) {
        const el = elByRef(x.ref);
        if (!el) continue;
        el.__sjGate = kind;
        try { glow(el, false); } catch (e) { /* fine */ }
        if (!_needs.includes(x.ref)) _needs.push(x.ref);
      }
    }
    const items = v.needs.concat(v.invalid, v.dup_uploads).map((x) => x.label).concat(v.multi_ticked.map((x) => x.label));
    // (2026-12-17) each item's reason beside it (one class or ""): a field the site marks wrong or
    // that holds two files has the site's own words, never a class
    const reasons = v.needs.map((x) => needReason(x.ref)).concat(v.invalid.concat(v.dup_uploads, v.multi_ticked).map(() => ""));
    return { needs: items.length, filled: v.filled, total: v.total, items, reasons,
             invalid: v.invalid.length, dup_uploads: v.dup_uploads.length, multi_ticked: v.multi_ticked.length };
  }

  // (2026-12-31, Capital One: "7 errors" on the page and Maud's chat knew of none) what the page
  // still asks for, in its own words, for a question to Maud: {page, needs: ["Work Experience 1, From", ...]}
  function pageAsks() {
    const v = verifyForm(), out = [];
    for (const d of v.needs.concat(v.invalid)) {
      const t = [entryOf(d.ref).replace(/\s*\(.*$/, ""), String(d.label || "").replace(/\s*\*\s*$/, "")].filter(Boolean).join(", ");
      if (t && !out.includes(t)) out.push(t.slice(0, 80));
      if (out.length >= 12) break;
    }
    return { page: String(pageName() || "").slice(0, 80), needs: out };
  }
  function leftover() {
    const out = [];
    for (const f of extractForm({ onlyEmpty: true })) {
      const el = elByRef(f.ref);
      if (!f.required) continue;
      if (f.type === "file") { if (el && filledNow(el)) continue; }      // a file listed under it counts
      else if (f.type === "checkbox") {
        if (el && (el.checked || el.getAttribute("aria-checked") === "true")) continue;
        if (el && tagOf(el) === "INPUT") {
          const peers = checkboxGroup(el);
          if (peers.some((c) => c.checked)) continue;
          if (peers.length > 1) {
            const q = cleanLabel(groupQuestionText(el));
            if (q) { if (!out.includes(q)) out.push(q); continue; }
          }
        }
      }
      if (el && isDateSeg(el) && spinDigits(el)) continue;               // drawn beside its bare box
      const label = (el && isDateSeg(el) && dateLabelOf(el)) || cleanLabel(f.label);
      if (label && !out.includes(label)) out.push(label);
    }
    // a pick-any list with nothing picked (pickAnyLists): named once
    try { for (const p of withRoots(() => pickAnyLists())) if (p.required && !p.picked && p.label && !out.includes(p.label)) out.push(p.label); } catch (e) { /* as it is */ }
    for (const el of cardsAll()) if (cardBad(el)) { const l = cardLabel(el); if (!out.includes(l)) out.push(l); }
    // a list whose search did not finish, or is still open: the person's (or the agent's) to look at
    for (const label of searchTroubles()) if (!out.includes(label)) out.push(label);
    return out;
  }

  // A cheap fingerprint of the form on screen, for spotting "the person pressed Next and a new
  // page of questions appeared" (URL changes alone miss single-page apps like Workday).
  function pageSignature() {
    return withRoots(() => {
      const all = extractForm({});
      return { labels: all.map((f) => cleanLabel(f.label)).filter(Boolean).slice(0, 200),
               empty: extractForm({ onlyEmpty: true }).length,
               blocker: pageBlocker(), success: !!detectSuccess(), url: hereUrl(),
               // (2026-12-03, Mass General Brigham) a password box on the page: a sign-in or an account
               password: qsaDeep("input[type='password']").some((x) => boxShown(x)),
               // the form's step ("current step 3 of 6") and its name: going Back is the step going down
               step: stepNumber(), page_name: pageName(),
               cross_frames: crossOriginFrames() };
    });
  }

  // (2026-12-02) What the PERSON chose themselves (a real click or key, never a script's): marked
  // on the control, so the finish after Autofill never changes their answer. A radio's whole group.
  try {
    document.addEventListener("change", (e) => {
      const t = e && e.isTrusted ? e.target : null;
      if (!t || !t.tagName) return;
      try {
        const group = tagOf(t) === "INPUT" && /^radio$/i.test(t.type || "") && t.name
          ? qsaSafe("input[type='radio']", t.form || document).filter((x) => x.name === t.name) : [t];
        for (const x of group) x.__sjPerson = Date.now();
      } catch (err) { /* fine */ }
    }, true);
    document.addEventListener("click", (e) => {
      const t = e && e.isTrusted && e.target && e.target.closest ? e.target.closest("[role='radio'], [role='option'], [role='checkbox']") : null;
      if (!t) return;
      const box = t.closest("[role='radiogroup'], [data-automation-id^='formField']") || t;
      try { box.__sjPerson = Date.now(); t.__sjPerson = Date.now(); } catch (err) { /* fine */ }
    }, true);
  } catch (e) { /* no document events: nothing marked */ }
  // (the guided ask) The person's own (trusted) presses, keys and changes, with the element they
  // landed on and the element that had the focus (a list's choice keeps the focus in its box).
  // A page's script cannot make a trusted event, so a field it filled by itself has none.
  const _touches = [];
  try {
    for (const ty of ["pointerdown", "keydown", "input", "change", "click"]) {
      document.addEventListener(ty, (e) => {
        if (!e || !e.isTrusted) return;
        const t = Date.now();
        let tgt = e.target;
        try { const p = e.composedPath ? e.composedPath() : []; if (p[0] && p[0].nodeType === 1) tgt = p[0]; } catch (err) { /* fine */ }
        if (tgt && tgt.nodeType === 1) _touches.push({ t, el: tgt });
        try { const a = deepActive(); if (a && a !== tgt && a !== document.body) _touches.push({ t, el: a }); } catch (err) { /* fine */ }
        while (_touches.length > 300) _touches.shift();
      }, true);
    }
  } catch (e) { /* no document events: nothing noted */ }
  // The boxes a person types into, other than this field's own.
  const TYPED_SEL = "input:not([type='radio']):not([type='checkbox']):not([type='hidden']):not([type='button']):not([type='submit']), select, textarea";
  function onlyField(box, el) {
    if (!box || box === document.body || box === document.documentElement || tagOf(box) === "FORM") return false;
    return qsaSafe(TYPED_SEL, box).every((x) => x === el || (el.contains && el.contains(x)));
  }
  /** Did the person themselves (a trusted press, key or change) work on this field since ``since``? */
  function personOn(el, since) {
    if (!el) return false;
    const s = Number(since) || 0;
    let box = null;
    try { box = el.closest && el.closest("[data-automation-id^='formField'], fieldset, [role='radiogroup'], [role='group']"); } catch (e) { box = null; }
    if (box && !onlyField(box, el)) box = null;
    for (let i = _touches.length - 1; i >= 0; i--) {
      const x = _touches[i];
      if (x.t < s) break;
      const n = x.el;
      if (!n) continue;
      if (n === el || (el.contains && el.contains(n))) return true;
      if (box && box.contains(n)) return true;
      if (n.contains && n.contains(el) && onlyField(n, el)) return true;
    }
    return false;
  }
  // Did the person choose this control's answer themselves on this page?
  function personChose(el) {
    if (!el) return false;
    if (el.__sjPerson) return true;
    if (tagOf(el) === "INPUT" && /^radio$/i.test(el.type || "") && el.name) {
      return qsaSafe("input[type='radio']", el.form || document).some((x) => x.name === el.name && x.__sjPerson);
    }
    const box = el.closest && el.closest("[role='radiogroup'], [data-automation-id^='formField']");
    return !!(box && box.__sjPerson);
  }
  window.TailorAutofill = {
    fill, pageBlocker, applicationForm, applyButtonLabel, siteSearch, planFill, applyFill, fillScreening, fillTextAnswers, answerKeyForLabel,
    fillEeo, hasResumeUpload, resumeInput, resumeInputOpen, uploadButtonPoint, isLetterBox, candidates, categorize, signature, setNativeValue, markFilled,
    rawLabel, answerableTextareas, pageJobContext, screeningAnswer,
    extractForm, applyOps, fieldRef,                                         // AI-planned autoapply
    // deep DOM + custom widgets + multi-page (desktop shell)
    fillAsync, fillWidgets, fillHistory, fillLanguages, fillSignatureDate, searchChoice, searchTook, searchSeen, searchClose, promptSearch, closeSearch, searchTarget, searchFocus, searchTroubles,
    keysLanded, closeOpened, pickerPopups, takeTrace, setTrace, extractFormAsync, setSpin, spinDigits,
    cleanLabel, readBack, fileListed, fileListing: fileListingAt, dropDuplicateFiles, dropUnsizedCopy, fileCopies, sizeReadings, sizeMatches, applyOpsAsync, leftover, pageSignature, setRefPrefix, takeFillLog,
    crossOriginFrames, comboboxes, comboValue, pickCombo, valueScorer, answerScorer, addsQualifier,
    agentPick, agentOptions, agentClickOption, agentQueries,                // the apply agent's own hands (agent_view.js)
    pickHeard, heardChoices, otherSources, otherRows, genericSources, sameSource, isHeardLabel, heardStats, setHints, nestedPaths, splitPath,
    fillProgress, openCounts, lastExtract,
    // recipes: the per-system table, success detection, continue hints, corrections
    setRecipes, recipes: () => RECIPES, recipeFor, globToRe, highlightSubmit, continueButton,
    detectSuccess, watchSuccess, stopSuccessWatch, watchCorrections, takeCorrections,
    // the agent's page view leaves out what a person cannot see or must not fill
    honeypot, parkedOffCanvas,
    // (2026-11-26) what the site's own parse or draft filled, checked against the profile
    nextCard, openCard, cardRefs, saveCard, pageAsks,
    enforceContact, checkHistory, prefillIssues, phoneCodeOnPage, guardContact, phoneRetype, setPointer,
    // (2026-11-26) guided fill: top to bottom, visible, ends where the person acts
    orderRefs, walkTo, pointAt, typeVisibly, tidyMenus, topRect, setSight, verifyForm, verifyAndMark, markPersons, askPart, armFrameSubmitWatch, formFill, refPlaces, frameBox, pointFrom, relayPointer, relayTake, refRect, markNeeds, needsList, needsStep, clearNeeds, guideEnd, glow, unglow, armSubmitSnapshot,
    pickAnyLists, siteModal, refsInModal, shortName, readModal, flash, sideWidget, sideButton, sideFrame, frameUnseen, outOfSight, unseenWhy, jobPageOnly, siteParseBox, resetBoxes, armSubmitGuard, dropZones, dropTook, emailStep, codeStep, codeBox, siteSaysOf, enterWouldSubmit, submitLike, needsNext, needsKind,
    // (2026-11-26) the apply agent's guided ask: what a field holds, the pointer on it, then Submit
    fieldValue, refHolds, pointNeeds, allDone,
    // (2026-12-02) learn from your answers: what the person answers on the page, kept when they move on
    armLearn, learnPending, learnSay, learnHold, setChannel, personOn,
    // (2026-12-02) a field's second and last try, its hand-over note, and the form's sections (the trail)
    pickAnotherWay, noteNeeds, noteReason, needReason, isHanded, handedOpen, closeLists, formSections, pageName, stepName, findRef: (ref) => elByRef(ref),
    readAnswer, answerMatches, undoAnswer, personChose, sameMeaning, correctChoice, textMatches, setText, fillBusy, readyBox, doneBox, siteAccepts,
    textCheck, historyPlan,
    wdInfo, wdMark, wdRows, wdScroll, wdScanLevel, wdReveal, wdRowAt, wdRowUnder, wdPicked, wdSearchBox, wdCloseOthers, wdNeutral, wdKeepOnly, wdChoose, degreeLevelOf, refOf,
    chatWidget, signupWidget, notApplication, resumeBoxNo, resumeBoxOk, holdsFileNamed, openFormBoxes, shownText,
    wdRowStable, wdNoItems, wdOpenAt, wdInputState, wdPillDel, degreeAbbr, assessmentStep, tickPoint, tickOn, groupTicked, untickExtra, pickSuggestion, suggestedFor, pageButtonKind, personActive, reviewReadOnly, pageProbe, stepNumber, staleAnswers, filledNow, dismissSideOverlays, dropEarlierFiles, guestPath, formUploadControl, registerAndApply, passwordStep,
    fileContext, fileKindOf, fileHeldRef,
    dateInfo, dateFocus, dateCheck, dateSegs, setDate,
  };
})();
