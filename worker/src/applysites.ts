// Which hosts are job application sites, for request signing (src/botauth.ts).
//
// A port of the lists the desktop app's navigation fence uses (submit/policy.py ATS_HOSTS,
// ATS_HOST_PATTERNS, SHARED_HOSTING and registrable_domain; submit/allowlist.py PROHIBITED_HOSTS).
// Keep them in step: the app only asks for signatures inside a run's fence, and the Worker
// refuses anything outside the same rules.

/** Hiring systems' own domains (and their sub-domains): signed without further question. */
export const ATS_HOSTS: readonly string[] = [
  "greenhouse.io", "lever.co", "ashbyhq.com", "workable.com", "recruitee.com", "smartrecruiters.com",
  "myworkdayjobs.com", "icims.com", "taleo.net", "successfactors.com", "jobvite.com",
  "bamboohr.com", "paylocity.com", "ultipro.com", "adp.com",
  "sapsf.com", "sapsf.eu", "successfactors.eu", "myworkdaysite.com", "myworkday.com",
  "jibeapply.com", "phenompeople.com", "avature.net", "eightfold.ai", "brassring.com", "csod.com",
  "dayforcehcm.com", "paycomonline.net", "ukg.net", "applytojob.com", "breezy.hr", "teamtailor.com",
  "personio.de", "personio.com", "pinpointhq.com", "jazzhr.com", "applicantpro.com", "isolvedhire.com",
  "hrmdirect.com", "zohorecruit.com", "freshteam.com", "governmentjobs.com", "paradox.ai",
];

/** Oracle Recruiting Cloud tenants: only this shape of oraclecloud.com, which also hosts others. */
export const ATS_HOST_PATTERNS: readonly RegExp[] = [/(^|\.)fa(\.[a-z0-9-]+)?\.oraclecloud\.com$/];

/** Employer career sites the job list reads (config/careersites.json, the career-site lane's
 * verified allowlist, sourcing/careersite.py) plus Amazon's (sourcing/amazonjobs.py). An apply run
 * on a site that is not a hiring system must be on one of these employers' own domains: the server,
 * not the app, decides which employer sites are job application sites, so a signature under our
 * name is never handed out for a domain a client merely names (security batch 3). A job whose
 * apply page is elsewhere still works, unsigned, as before signing existed. Keep it in step with
 * config/careersites.json: test/botauth.test.ts compares the two. */
export const CAREER_SITE_HOSTS: readonly string[] = [
  "www.amazon.jobs",
  "apply.careers.microsoft.com", "bostonscientific.eightfold.ai", "career.lpl.com", "careers.academy.com",
  "careers.aegistherapies.com", "careers.alexion.com", "careers.ancestry.com", "careers.appliedmaterials.com",
  "careers.arm.com", "careers.arrow.com", "careers.aspendental.com", "careers.astrazeneca.com",
  "careers.asurion.com", "careers.bankofamerica.com", "careers.blackrock.com", "careers.blueyonder.com",
  "careers.brighthorizons.com", "careers.carmax.com", "careers.catalent.com", "careers.chenmed.com",
  "careers.chewy.com", "careers.cisco.com", "careers.citynational.com", "careers.conagrabrands.com",
  "careers.corning.com", "careers.costargroup.com", "careers.costco.com", "careers.deere.com", "careers.dexcom.com",
  "careers.dpr.com", "careers.elevancehealth.com", "careers.eliassen.com", "careers.epam.com", "careers.equinix.com",
  "careers.exemplarluxurygroup.com", "careers.fedex.com", "careers.fiserv.com", "careers.fivebelow.com",
  "careers.flagstar.com", "careers.flooranddecor.com", "careers.freedommortgage.com", "careers.garmin.com",
  "careers.gehealthcare.com", "careers.gevernova.com", "careers.henryford.com", "careers.highmarkhealth.org",
  "careers.hitachi.com", "careers.homedepot.com", "careers.howardhughes.com", "careers.hpe.com",
  "careers.humana.com", "careers.icf.com", "careers.incyte.com", "careers.infor.com", "careers.lamresearch.com",
  "careers.landolakesinc.com", "careers.lennar.com", "careers.marriott.com", "careers.mastercard.com",
  "careers.micron.com", "careers.molinahealthcare.com", "careers.msci.com", "careers.netapp.com", "careers.nike.com",
  "careers.nttdata.com", "careers.ochsner.org", "careers.petco.com", "careers.pnc.com", "careers.pruitthealth.com",
  "careers.qualcomm.com", "careers.questdiagnostics.com", "careers.roche.com", "careers.skechers.com",
  "careers.sleepnumber.com", "careers.snowflake.com", "careers.southwestair.com", "careers.statestreet.com",
  "careers.stryker.com", "careers.sunbeltrentals.com", "careers.sunrun.com", "careers.synopsys.com",
  "careers.sysco.com", "careers.teradata.com", "careers.thorntontomasetti.com", "careers.thumbtack.com",
  "careers.truist.com", "careers.usbank.com", "careers.veeva.com", "careers.walmart.com", "careers.wawa.com",
  "careers.wellstar.org", "careers.xoriant.com", "corporate.target.com", "eaton.eightfold.ai", "herecareers.com",
  "jobs.amdocs.com", "jobs.arcadis.com", "jobs.boeing.com", "jobs.citizensbank.com", "jobs.clarios.com",
  "jobs.comcast.com", "jobs.cvshealth.com", "jobs.danaher.com", "jobs.dolby.com", "jobs.ericsson.com",
  "jobs.eversource.com", "jobs.geisinger.org", "jobs.greystar.com", "jobs.intuit.com", "jobs.iqvia.com",
  "jobs.medallia.com", "jobs.meijer.com", "jobs.memorialhermann.org", "jobs.merck.com", "jobs.newbalance.com",
  "jobs.northropgrumman.com", "jobs.nvidia.com", "jobs.rbc.com", "jobs.republicservices.com",
  "jobs.sutterhealth.org", "jobs.takeda.com", "jobs.thecignagroup.com", "jobs.thermofisher.com", "jobs.tjx.com",
  "jobs.trinet.com", "jobs.trinity-health.org", "jobs.whirlpool.com", "paypal.eightfold.ai", "search.jobs.barclays",
  "www.accenture.com", "www.att.jobs", "www.audiblecareers.com", "www.capitalonecareers.com", "www.careers.ford.com",
  "www.dickssportinggoods.jobs", "www.gapinc.com", "www.gdit.com", "www.jobs.abbott", "www.novartis.com",
  "www.santandercareers.com", "www.synchronycareers.com", "www.yelp.careers",
];

/** Job boards whose terms forbid automation: never signed for (CLAUDE.md 7). */
export const PROHIBITED_HOSTS: readonly string[] = ["linkedin.com", "indeed.com", "glassdoor.com", "ziprecruiter.com",
  "monster.com", "dice.com"];

/** One registrable domain, many unrelated owners: only the very host is the site's own. */
export const SHARED_HOSTING: readonly string[] = [
  "oraclecloud.com", "amazonaws.com", "cloudfront.net", "azurewebsites.net", "azureedge.net",
  "windows.net", "herokuapp.com", "github.io", "gitlab.io", "netlify.app", "vercel.app",
  "pages.dev", "workers.dev", "web.app", "firebaseapp.com", "appspot.com",
  "googleusercontent.com", "blogspot.com", "wordpress.com", "wixsite.com", "squarespace.com",
  "sharepoint.com", "myshopify.com", "webflow.io", "notion.site", "onrender.com", "fly.dev",
];

const TWO_PART_SUFFIXES = new Set(["co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au", "co.nz", "co.jp",
  "co.in", "com.br", "com.mx", "co.za", "com.sg", "com.hk", "co.kr", "com.tr"]);
const REGISTRY_LABELS = new Set(["co", "com", "org", "net", "ac", "gov", "edu", "or", "ne"]);

/** "acme.com:8443" -> "acme.com"; a leading "www." is dropped, as the app does. */
export function bareHost(authority: string): string {
  const h = authority.replace(/:\d{1,5}$/, "").toLowerCase();
  return h.startsWith("www.") ? h.slice(4) : h;
}

/** acme.wd5.myworkdayjobs.com -> myworkdayjobs.com, careers.acme.co.uk -> acme.co.uk. */
export function registrableDomain(host: string): string {
  const labels = host.toLowerCase().split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const last2 = labels.slice(-2).join(".");
  const twoPart = TWO_PART_SUFFIXES.has(last2) || (labels[labels.length - 1]!.length === 2 && REGISTRY_LABELS.has(labels[labels.length - 2]!));
  return labels.slice(twoPart ? -3 : -2).join(".");
}

const within = (h: string, list: readonly string[]) => list.some((a) => h === a || h.endsWith(`.${a}`));

export const isAtsHost = (host: string): boolean => {
  const h = bareHost(host);
  return within(h, ATS_HOSTS) || ATS_HOST_PATTERNS.some((re) => re.test(h));
};

export const isProhibitedHost = (host: string): boolean => within(bareHost(host), PROHIBITED_HOSTS);

/** A name that is a public suffix or a shared-hosting root rather than one owner's site: "com",
 * "co.uk", "herokuapp.com" itself. Everything below it belongs to many different owners. */
function isSuffix(h: string): boolean {
  const labels = h.split(".").filter(Boolean);
  if (labels.length < 2) return true;
  if (labels.length === 2 && (TWO_PART_SUFFIXES.has(h) || (labels[1]!.length === 2 && REGISTRY_LABELS.has(labels[0]!)))) return true;
  return SHARED_HOSTING.includes(h);
}

/** The key a site is counted under per day: its registrable domain, or the host itself on shared
 * hosting (two tenants of one cloud domain are two sites). "" when the name is not one owner's
 * site (a public suffix or a shared-hosting root): such a site is refused. */
export function siteKey(site: string): string {
  const h = bareHost(site);
  const reg = registrableDomain(h);
  const key = SHARED_HOSTING.includes(reg) ? h : reg;
  return isSuffix(key) ? "" : key;
}

let careerKeys: Set<string> | null = null;

/** Is `site` on a known employer career site's own domain (CAREER_SITE_HOSTS, compared by siteKey:
 * "login.walmart.com" is on "careers.walmart.com")? A hiring system's host is a separate question
 * (isAtsHost). */
export function isCareerSite(site: string): boolean {
  careerKeys ??= new Set(CAREER_SITE_HOSTS.map(siteKey).filter(Boolean));
  const k = siteKey(site);
  return !!k && careerKeys.has(k);
}

/** Is `authority` part of the application site `site` (the run's apply host)? The same host, or
 * the same registrable domain (on shared hosting: the same host or one below it). */
export function onSite(authority: string, site: string): boolean {
  const a = bareHost(authority);
  const s = bareHost(site);
  if (!a || !s) return false;
  const key = siteKey(s);
  if (!key) return false;
  return a === key || a.endsWith(`.${key}`);
}
