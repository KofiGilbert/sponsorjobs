// A job's places (ui/static/places.js), under node: the separators the feed splits on, US places
// tidied to "City, ST" from every spelling the boards use, remote entries named, repeats dropped,
// nothing invented, and the person's own city first. tests/test_places.py runs it.
"use strict";
const path = require("path");
const P = require(path.join(__dirname, "..", "..", "ui", "static", "places.js"));
let bad = 0;
const eq = (a, b, n) => { if (JSON.stringify(a) !== JSON.stringify(b)) { bad++; console.log("WRONG", n, JSON.stringify(a), "want", JSON.stringify(b)); } };

// ---- Databricks "Forward Deployed Engineer": 13 places, one remote
const DATABRICKS = "Atlanta, Georgia; Austin, Texas; Bellevue, Washington; Boston, Massachusetts; Chicago, Illinois; Dallas, Texas; Denver, Colorado; Los Angeles, California; Mountain View, California; New York City, New York; Remote - California; San Francisco, California; Seattle, Washington";
const db = P.list(DATABRICKS);
eq(db, ["Atlanta, GA", "Austin, TX", "Bellevue, WA", "Boston, MA", "Chicago, IL", "Dallas, TX", "Denver, CO", "Los Angeles, CA", "Mountain View, CA",
  "New York City, NY", "Remote (California only)", "San Francisco, CA", "Seattle, WA"], "Databricks");

// ---- Salesforce "State - City", and its "New York - New York"
eq(P.list("New York - New York; Illinois - Chicago; Washington - Seattle; California - San Francisco"),
  ["New York, NY", "Chicago, IL", "Seattle, WA", "San Francisco, CA"], "Salesforce State - City");
eq(P.list("OH - Rossford; OH - Bowling Green"), ["Rossford, OH", "Bowling Green, OH"], "code - City");
eq(P.list("United States-California-El Segundo; United States-California-San Diego"), ["El Segundo, CA", "San Diego, CA"], "country-state-city");

// ---- New Relic "City, State, USA" and the other country tails
eq(P.list("Atlanta, Georgia, USA; Portland, Oregon, USA; Denver, Colorado, USA"), ["Atlanta, GA", "Portland, OR", "Denver, CO"], "New Relic City, State, USA");
eq(P.list("Redmond, WA,US, US; San Antonio, TX,US, US"), ["Redmond, WA", "San Antonio, TX"], "City, ST,US, US");
eq(P.list("San Jose, California, United States of America; Austin, Texas, United States of America"), ["San Jose, CA", "Austin, TX"], "United States of America");
eq(P.list("US - PA, Philadelphia; US - NY, New York; US - MA, Boston"), ["Philadelphia, PA", "New York, NY", "Boston, MA"], "US - ST, City");

// ---- the other separators of sourcing/sponsors.py _PLACE_SPLIT
eq(P.list("San Francisco, CA | New York City, NY"), ["San Francisco, CA", "New York City, NY"], "pipe");
eq(P.list("Austin, TX / Seattle, WA"), ["Austin, TX", "Seattle, WA"], "slash");
eq(P.list("Austin, TX\nSeattle, WA"), ["Austin, TX", "Seattle, WA"], "new line");

// ---- remote entries
eq(P.list("Pennsylvania, US; Remote"), ["Pennsylvania", "Remote (US)"], "bare Remote is the US");
eq(P.list("US, CA, Santa Clara; US, TX, Remote"), ["Santa Clara, CA", "Remote (Texas only)"], "state, Remote");
eq(P.list("Work at Home, Texas, United States; Work At Home, California, United States"), ["Remote (Texas only)", "Remote (California only)"], "work at home");
eq(P.list("Remote - Washington D.C.; Washington, D.C."), ["Remote (Washington, DC only)", "Washington, DC"], "DC");
eq(P.list("Remote - US; US - Remote (Any location); Austin, TX"), ["Remote (US)", "Austin, TX"], "remote US, repeat dropped");

// ---- repeats and never inventing
eq(P.list("Boston, Massachusetts; Boston, MA; Boston, MA"), ["Boston, MA"], "repeats");
eq(P.list("Boston, MA (Main Campus); Burlington, MA"), ["Boston, MA (Main Campus)", "Burlington, MA"], "kept as written");
eq(P.list("Carlsbad, CA; CA - British Columbia - Richmond"), ["Carlsbad, CA", "CA - British Columbia - Richmond"], "an odd part stays");
eq(P.list("San Francisco; Chicago; Scottsdale"), ["San Francisco", "Chicago", "Scottsdale"], "cities with no state stay");
eq(P.list("Central - United States; Ohio, USA"), ["Central - United States", "Ohio"], "a country after a dash is a name");
eq(P.list("Tainan, Tainan City,TW, Taiwan; Boise, ID,US, US"), ["Tainan, Tainan City, TW, Taiwan", "Boise, ID"], "abroad stays");

// ---- one place: one string, so the card shows it exactly as before
eq(P.list("Chicago, Illinois"), ["Chicago, Illinois"], "single place untouched");
eq(P.list("US | FL | Tampa | 3407 W Dr Martin Luther King Blvd"), ["US | FL | Tampa | 3407 W Dr Martin Luther King Blvd"], "one address cut into fields");
eq(P.list("Reading, PA | 40.3309 | -75.9187"), ["Reading, PA"], "map coordinates");
eq(P.list(""), [], "empty");
eq(P.short("Chicago, Illinois", {}), null, "no short line for one place");

// ---- a list written with commas only (the Software Mind [8SO] job): 4+ comma parts, no other separator
const SOFTWARE_MIND = "Anguilla, Antigua and Barbuda, Argentina, Aruba, Bahamas, Barbados, Belize, Bermuda, Bolivia, Bonaire, Sint Eustatius and Saba, Brazil, Cayman Islands, Chile, Colombia, Costa Rica, Cuba, Dominica, Dominican Republic, Ecuador, El Salvador, Falkland Islands (Malvinas), Grenada, Guatemala, Guyana, Haiti, Honduras, Jamaica, Mexico, Montserrat, Nicaragua, Panama, Paraguay, Peru, Puerto Rico, Saint Kitts and Nevis, Saint Lucia, Saint Vincent and the Grenadines, South Georgia and the South Sandwich Islands, Suriname, Trinidad and Tobago, Turks and Caicos Islands, Uruguay, Venezuela, Virgin Islands, British, Virgin Islands, U.S.";
const sm = P.list(SOFTWARE_MIND);
eq([sm.length, sm[0], sm[21], sm[sm.length - 2], sm[sm.length - 1]], [46, "Anguilla", "Falkland Islands (Malvinas)", "Virgin Islands, British", "Virgin Islands, U.S."], "40-odd countries, one per place");
eq(P.short(SOFTWARE_MIND, {}).text, "Puerto Rico +45 more", "the US place first");
eq(P.list("Austin, TX, United States"), ["Austin, TX, United States"], "City, ST, Country stays one place");
eq(P.list("Remote, United States, Canada, Mexico"), ["Remote", "United States", "Canada", "Mexico"], "remote plus countries: four places");
eq(P.list("Atlanta, Georgia, Austin, Texas, Boston, Massachusetts"), ["Atlanta, GA", "Austin, TX", "Boston, MA"], "City, State pairs");
eq(P.list("San Francisco, CA, New York, NY, Portland, OR, or Remote within United States"), ["San Francisco, CA", "New York, NY", "Portland, OR", "Remote within United States"], "City, ST pairs and an or");
eq(P.list("Greensboro, North Carolina, United States, Raleigh, North Carolina, United States"), ["Greensboro, NC", "Raleigh, NC"], "the country ends each place");
eq(P.list("Chicago, IL or Austin, TX or Atlanta, GA"), ["Chicago, IL", "Austin, TX", "Atlanta, GA"], "or after a state");
for (const one of ["San Diego, CA,US, US", "Juno Beach, FL, US, 33408", "Chemence, Inc., Alpharetta, GA, US", "Boston, Suffolk County, MA, US", "Lincoln, NE, Lincoln, NE, US",
  "Mogadore, Ohio, Mogadore, OH, US", "Denver, Colorado, United States, AMER", "Norfolk, VA - Corporate, Norfolk, VA, US", "Junction City, L, Junction City, KS, US",
  "Washington, District of Columbia, United States, Washington, District of Columbia, United States", "Field Sales (USA), ['Field', 'US'], US"]) eq(P.list(one).length, 1, "one address stays one place: " + one);

// ---- your city first: the profile city, else the Jobs location filter, else the first listed
let o = P.order(db, { city: "Chicago" });
eq([o.how, o.places[0], o.places.length, o.places[o.places.length - 1]], ["city", "Chicago, IL", 13, "Remote (California only)"], "profile city first, remote last");
eq(o.places.slice(1, 3), ["Atlanta, GA", "Austin, TX"], "then the listed order");
eq(P.order(db, { city: "chicago, il" }).how, "city", "case and state ignored");
eq(P.order(db, { city: "New York" }).places[0], "New York City, NY", "New York matches New York City");
o = P.order(db, { city: "Omaha", filter: "denver" });
eq([o.how, o.places[0]], ["filter", "Denver, CO"], "no profile match: the location filter");
eq(P.order(db, { filter: "San Fr" }).places[0], "San Francisco, CA", "filter typed part way");
o = P.order(db, { city: "Omaha", filter: "Omaha" });
eq([o.how, o.places[0]], ["first", "Atlanta, GA"], "nothing matches: the first listed");
o = P.order(P.list("Remote - US; Austin, TX"), { city: "Remote" });
eq([o.how, o.places[0]], ["first", "Remote (US)"], "Remote (US) is never a city match");
eq(P.order(P.list("Toronto, Canada; Seattle, WA"), {}).places[0], "Seattle, WA", "first US place before one abroad");
eq(P.short(DATABRICKS, { city: "Chicago" }).text, "Chicago, IL +12 more", "card line, your city");
eq(P.short(DATABRICKS, {}).text, "Atlanta, GA +12 more", "card line, no city");
eq(P.short("Oakland, CA; San Francisco, CA", { city: "San Francisco" }).text, "San Francisco, CA +1 more", "two places");

console.log(bad ? bad + " wrong" : "places checks pass");
process.exit(bad ? 1 : 0);
