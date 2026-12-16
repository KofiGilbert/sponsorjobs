// A job's places, read once and shared by every surface that shows them (2026-12-16).
//
// About 5,800 board jobs list four or more places in one string ("Atlanta, Georgia; Austin,
// Texas; ... Remote - California"). list() splits it on the same separators the feed uses
// (sourcing/sponsors.py _PLACE_SPLIT), tidies each US place to "City, ST", writes remote entries
// as "Remote (US)" / "Remote (California only)" and drops exact repeats. It never invents a place:
// a part it cannot read is kept as written. order() puts the person's own city first (else the
// place the Jobs location filter names, else the first US place listed), then the rest in listed
// order with remote entries last. The Jobs cards, the Home Today cards and the job pane's
// At a glance column all draw from here. tests/js/test_places.js runs it under node.
(function (root) {
  "use strict";

  const T = (k, f) => (root.I18N && root.I18N.t ? root.I18N.t(k, f) : f);

  const ST = { Alabama: "AL", Alaska: "AK", Arizona: "AZ", Arkansas: "AR", California: "CA", Colorado: "CO", Connecticut: "CT", Delaware: "DE", Florida: "FL", Georgia: "GA", Hawaii: "HI", Idaho: "ID", Illinois: "IL", Indiana: "IN", Iowa: "IA", Kansas: "KS", Kentucky: "KY", Louisiana: "LA", Maine: "ME", Maryland: "MD", Massachusetts: "MA", Michigan: "MI", Minnesota: "MN", Mississippi: "MS", Missouri: "MO", Montana: "MT", Nebraska: "NE", Nevada: "NV", "New Hampshire": "NH", "New Jersey": "NJ", "New Mexico": "NM", "New York": "NY", "North Carolina": "NC", "North Dakota": "ND", Ohio: "OH", Oklahoma: "OK", Oregon: "OR", Pennsylvania: "PA", "Rhode Island": "RI", "South Carolina": "SC", "South Dakota": "SD", Tennessee: "TN", Texas: "TX", Utah: "UT", Vermont: "VT", Virginia: "VA", Washington: "WA", "West Virginia": "WV", Wisconsin: "WI", Wyoming: "WY", "District of Columbia": "DC", "Puerto Rico": "PR" };
  const BY_NAME = {}, BY_CODE = {};
  for (const [name, code] of Object.entries(ST)) { BY_NAME[name.toLowerCase()] = code; BY_CODE[code] = name; }
  const DC = /^(?:washington,?\s*d\.?\s*c\.?|d\.?c\.?|district of columbia(?:\s*\(dc\))?)$/i;
  // the state a word names, as its code: "Georgia" / "GA" / "Washington D.C." -> "GA" / "GA" / "DC"
  const stateCode = (w) => {
    const t = String(w || "").trim().replace(/\.$/, "");
    if (DC.test(t)) return "DC";
    const d = t.replace(/\./g, "");
    if (/^[A-Z]{2}$/.test(d) && BY_CODE[d] && (d === t || /^[A-Z]\.[A-Z]$/.test(t))) return d;   // "NY", "N.Y", "M.A."
    return BY_NAME[t.toLowerCase()] || "";
  };
  const stateName = (code) => (code === "DC" ? "Washington, DC" : BY_CODE[code] || code);

  // The separators of sourcing/sponsors.py _PLACE_SPLIT: ";", "|", a new line, or " / ".
  const SPLIT = /\s*(?:;|\||\n)\s*|\s+\/\s+/;
  const US_WORD = "(?:united states(?: of america)?|u\\.s\\.a\\.?|u\\.s\\.?|usa|us)";
  const US_ONLY = new RegExp("^" + US_WORD + "$", "i");
  const US_HEAD = new RegExp("^" + US_WORD + "\\s*(?:[,;|/:\u2013\u2014-]\\s*)+", "i");
  const US_TAIL = new RegExp("^(.*?)[\\s,]+" + US_WORD + "\\s*$", "i");
  const REMOTE = /\b(?:remote|work\s+(?:at|from)\s+home|wfh|telecommute|telework)\b/i;
  const ANYWHERE = /^(?:us|usa|u\.s\.a?\.?|united states(?: of america)?|any ?where|any location|nationwide|us only|usa only)$/i;

  // The map coordinates some employers type into the location never show (as app.js cleanLoc).
  function clean(loc) {
    let s = String(loc || "").trim();
    if (s.includes("|")) s = s.split("|").map((p) => p.trim()).filter((p) => p && !/^[+-]?\d{1,3}\.\d{3,}$/.test(p)).join(" | ");
    return s.replace(/[\s,;|([]*[+-]?\d{1,2}\.\d{3,}\s*[,;/ ]\s*[+-]?\d{1,3}\.\d{3,}\s*[)\]]?\s*$/, "").replace(/^[\s|,;]+|[\s|,;]+$/g, "");
  }
  // "Redmond, WA,US, US" -> "Redmond, WA"; "US - PA, Philadelphia" -> "PA, Philadelphia". A
  // country after a dash ("Central - United States") is part of the name and stays.
  function dropCountry(p) {
    let t = p.trim(), m;
    while ((m = t.match(US_TAIL)) && m[1].trim() && !/[-\u2013\u2014]$/.test(m[1].trim())) t = m[1].trim().replace(/,$/, "").trim();
    return t.replace(US_HEAD, "").trim();
  }
  const title = (c) => (/^[A-Z][A-Z .'-]{3,}$/.test(c) ? c.toLowerCase().replace(/(^|[\s.'-])[a-z]/g, (x) => x.toUpperCase()) : c);

  // One part of the string -> one tidy place, or the part as written when it does not read.
  function tidy(part) {
    const raw = String(part || "").replace(/\s+/g, " ").trim();
    if (!raw) return "";
    if (US_ONLY.test(raw)) return "United States";
    const t = dropCountry(raw);
    if (!t) return "United States";
    if (REMOTE.test(t)) {
      const left = t.replace(REMOTE, " ").replace(/^\s*in\s+/i, "").replace(/[()]/g, " ").replace(/^[\s,:\u2013\u2014-]+|[\s,:\u2013\u2014-]+$/g, "").replace(/\s+/g, " ").trim();
      if (!left || ANYWHERE.test(left)) return "Remote (US)";
      const code = stateCode(left.replace(/\s*,\s*/g, ", "));
      return code ? `Remote (${stateName(code)} only)` : raw;
    }
    if (DC.test(t)) return "Washington, DC";
    const parts = t.split(/\s*,\s*/).filter(Boolean);
    if (parts.length === 2) {
      let [a, b] = parts;
      if (/^washington,? ?d\.?c\.?$/i.test(a) && stateCode(b) === "DC") return "Washington, DC";
      const zip = b.match(/^([A-Z]{2})\s+\d{5}(?:-\d{4})?$/);          // "Chicago, IL 60607"
      if (zip && BY_CODE[zip[1]]) b = zip[1];
      let code = "";
      if (/^[A-Z]{2}$/.test(a) && BY_CODE[a] && !/^[A-Z]{2}$/.test(b)) { code = a; a = b; }   // "PA, Philadelphia", "NY, New York"
      else if (stateCode(b)) code = stateCode(b);                                             // "New York, New York" -> "New York, NY"
      else if (stateCode(a)) { code = stateCode(a); a = b; }                                  // "Georgia, Atlanta"
      return code ? `${title(a)}, ${code}` : parts.join(", ");
    }
    // "Illinois - Chicago", "New York - New York", "OH - Rossford", "California-El Segundo",
    // "Boston-MA", "IL Belvidere"
    let m = t.match(/^([A-Za-z .]+?)\s*[-\u2013]\s*([^,\-\u2013]+)$/);
    if (m && stateCode(m[1]) && (!stateCode(m[2]) || norm(m[1]) === norm(m[2]))) return `${title(m[2].trim())}, ${stateCode(m[1])}`;
    if (m && stateCode(m[2]) && !stateCode(m[1]) && /^[A-Z]{2}$/.test(m[2].trim())) return `${title(m[1].trim())}, ${stateCode(m[2])}`;
    m = t.match(/^([A-Z][A-Za-z .']+?)\s+([A-Z]{2})$/);
    if (m && BY_CODE[m[2]] && !stateCode(m[1])) return `${title(m[1].trim())}, ${m[2]}`;
    m = t.match(/^([A-Z]{2})\s+([A-Z][A-Za-z .]+)$/);
    if (m && BY_CODE[m[1]] && !stateCode(m[2])) return `${m[2].trim()}, ${m[1]}`;
    return parts.join(", ");
  }

  // Commas outside brackets: "Falkland Islands (Malvinas), Grenada" -> two parts, not three.
  function commaParts(s) {
    const out = []; let depth = 0, cur = "";
    for (const ch of s) {
      if (ch === "(" || ch === "[") depth++;
      else if ((ch === ")" || ch === "]") && depth) depth--;
      if (ch === "," && !depth) { out.push(cur.trim()); cur = ""; } else cur += ch;
    }
    out.push(cur.trim());
    return out.filter(Boolean);
  }
  // A list written with commas only ("Anguilla, Antigua and Barbuda, Argentina, ..."): four or
  // more comma parts once the country and region tails are off, so "City, ST" and "City, ST,
  // Country" stay one place. Anything that reads as one address stays one string: a number (a
  // street or ZIP), a county, a bracketed code list, a part with its own dash or wide gap, a state
  // code with no city before it, state names mixed with codes ("Mogadore, Ohio, Mogadore, OH"), or
  // one place said twice ("Lincoln, NE, Lincoln, NE, US"). "San Francisco, CA, New York, NY" and
  // "Atlanta, Georgia, Austin, Texas" pair back into their places; an ISO-style name ("Virgin
  // Islands, British", "Korea, Republic of") keeps its two halves.
  const REGION = "(?:amer|americas|emea|apac|latam|noram|na|global)";
  const REGION_TAIL = new RegExp("[\\s,]+" + REGION + "\\s*$", "i"), REGION_ONLY = new RegExp("^" + REGION + "$", "i");
  function commaList(s) {
    s = s.replace(/^locations?\s*:\s*/i, "");
    let core = s, prev;
    do { prev = core; core = dropCountry(core.replace(REGION_TAIL, "")); } while (core !== prev);
    const code = (p) => /^[A-Z]\.?[A-Z]\.?$/.test(p) && !!stateCode(p) || /^d\.?c\.?$/i.test(p);
    // "Chicago, IL or Austin, TX": an "or" / "and" after a state or the country starts a new place
    const cut = (xs) => xs.flatMap((p) => { const m = p.match(/^(.+?)\s+(?:or|and)\s+(.+)$/i); return m && (code(m[1]) || US_ONLY.test(m[1])) ? [m[1], m[2]] : [p]; });
    const parts = cut(commaParts(s)), cp = cut(commaParts(core));
    if (cp.length < 4 || parts.some((p) => /\d|\bcounty\b|[[\]'"]|\s[-\u2013]\s|\s{2}|\)\s*[A-Za-z]|^US[-\s][A-Z]{2}$/i.test(p))) return null;
    if (parts.some((p) => /^[A-Za-z]\.?[A-Za-z]?\.?$/.test(p) && !code(p) && !US_ONLY.test(p))) return null;   // a stray letter or two: one address
    // "Chemence, Inc., Alpharetta, GA, US": the country once, right after a state, ends ONE address
    const us = parts.map((p, i) => (US_ONLY.test(p) ? i : -1)).filter((i) => i >= 0);
    if (us.length === 1 && us[0] > 0 && code(parts[us[0] - 1])) return null;
    const distinct = (out) => new Set(out.filter((p) => !US_ONLY.test(p) && !REGION_ONLY.test(p)).map((p) => tidy(p).toLowerCase())).size;
    // "Greensboro, North Carolina, United States, Raleigh, North Carolina, United States": the
    // country ends each place
    const seg = [[]]; for (const p of parts) { if (US_ONLY.test(p)) { if (seg[seg.length - 1].length) seg.push([]); } else seg[seg.length - 1].push(p); }
    const segs = seg.filter((x) => x.length);
    if (segs.length >= 2 && segs.every((x) => x.length === 1 || (x.length === 2 && stateCode(x[1])))) { const out = segs.map((x) => x.join(", ")); return distinct(out) >= 2 ? out : null; }
    const pairAll = cp.length % 2 === 0 && cp.every((p, i) => (i % 2 ? !!stateCode(p) : !code(p) && (!stateCode(p) || norm(p) === norm(cp[i + 1]))));
    if (!pairAll && cp.some((p) => code(p)) && cp.some((p, i) => !code(p) && BY_NAME[p.toLowerCase()] && !code(cp[i + 1] || ""))) return null;
    const out = [];
    for (const p of parts) {
      const last = out.length ? out[out.length - 1] : "", lone = last && !/,/.test(last);
      const dc = /^d\.?c\.?$/i.test(p);
      if (dc && !/^washington$/i.test(last)) out.push(p);                                                          // "New York, D.C": D.C. is its own place
      else if (lone && (code(p) || (pairAll && stateCode(p)))) out[out.length - 1] = last + ", " + p;              // "Portland, OR"
      else if (code(p)) return null;                                                                              // a code with no city
      else if (lone && (/^(?:british|u\.s\.?|the)$/i.test(p) || /\bof(?: the)?$/i.test(p))) out[out.length - 1] = last + ", " + p;   // "Virgin Islands, U.S."
      else out.push(p.replace(/^(?:or|and)\s+/i, ""));
    }
    return distinct(out) >= 2 ? out : null;
  }

  // The whole string -> its places, each once. A string that is one address cut into fields
  // ("US | FL | Tampa | 3407 W ...") is one place, so it stays a single string.
  function list(loc) {
    const s = clean(loc);
    if (!s) return [];
    let raw = s.split(SPLIT).map((p) => p.trim()).filter(Boolean), byComma = false;
    if (raw.length < 2) { const c = commaList(s); if (!c) return raw.length ? [s] : []; raw = c; byComma = true; }
    if (!byComma && !s.includes(";") && raw.some((p) => US_ONLY.test(p) || /^[A-Z]{2}$/.test(p))) return [s];
    const out = [], seen = new Set();
    for (const p of raw) {
      // among countries, "Remote" is not "Remote (US)", and "Virgin Islands, U.S." keeps its "U.S."
      const x = byComma && (/^remote$/i.test(p) || /,\s*(?:british|u\.s\.?|.*\bof(?: the)?)$/i.test(p)) ? p : tidy(p); const k = x.toLowerCase();
      if (x && !seen.has(k)) { seen.add(k); out.push(x); }
    }
    return out;
  }

  const isRemote = (p) => /^remote\b/i.test(p || "") || REMOTE.test(p || "");
  const isUS = (p) => {
    const t = String(p || "");
    if (t === "United States" || /^Remote \(/.test(t)) return true;
    const m = t.match(/,\s*([A-Z]{2})$/);
    return !!(m && BY_CODE[m[1]]) || !!BY_NAME[t.toLowerCase()];
  };
  const norm = (s) => String(s || "").toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").replace(/\s+city$/, "").trim();
  const cityOf = (p) => (isRemote(p) ? "" : norm(String(p || "").split(",")[0]));

  // Your city first: the person's own city (how: "city"), else the place the Jobs location
  // filter names (how: "filter"), else the first US place listed (how: "first"). Then the rest in
  // listed order, remote entries last. "Remote (US)" is never a city match.
  function order(places, opts) {
    const ps = (places || []).slice(), o = opts || {};
    if (!ps.length) return { places: ps, how: "" };
    let i = -1, how = "first";
    const city = norm(String(o.city || "").split(",")[0]);
    if (city) { i = ps.findIndex((p) => cityOf(p) && cityOf(p) === city); if (i >= 0) how = "city"; }
    const f = norm(String(o.filter || "").split(",")[0]);
    if (i < 0 && f) {
      i = ps.findIndex((p) => cityOf(p) && cityOf(p) === f);
      if (i < 0 && f.length >= 3) i = ps.findIndex((p) => cityOf(p) && cityOf(p).startsWith(f));
      if (i >= 0) how = "filter";
    }
    if (i < 0) { i = ps.findIndex(isUS); if (i < 0) i = 0; how = "first"; }
    const first = ps[i], rest = ps.filter((_, k) => k !== i);
    return { places: [first, ...rest.filter((p) => !isRemote(p)), ...rest.filter(isRemote)], how };
  }

  // "Chicago, IL +12 more" for a card, or null when the job lists one place (the card then
  // shows the place exactly as before).
  function short(loc, opts) {
    const ps = list(loc);
    if (ps.length < 2) return null;
    const o = order(ps, opts);
    return { first: o.places[0], more: ps.length - 1, how: o.how, text: o.places[0] + " " + T("jobs.morePlaces", "+{n} more").replace("{n}", ps.length - 1) };
  }

  const api = { list, tidy, order, short, isRemote, isUS, cityOf, t: T };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.SJPlaces = api;
})(typeof window !== "undefined" ? window : globalThis);
