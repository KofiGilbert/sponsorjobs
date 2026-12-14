// The checkout return page (site/paid.html): the words for a canceled checkout, then one
// request to open the app. The browser asks the person before it opens SponsorJobs.
(function () {
  "use strict";
  var q = new URLSearchParams(window.location.search);
  if (q.get("checkout") === "cancel") {
    document.getElementById("paid-h").textContent = "Checkout canceled.";
    document.getElementById("paid-p").textContent = "Nothing was charged.";
    document.title = "Checkout canceled. SponsorJobs";
  } else if (q.get("checkout") === "portal") {
    document.getElementById("paid-h").textContent = "Changes saved.";
    document.getElementById("paid-p").textContent = "They show up in SponsorJobs.";
    document.title = "Changes saved. SponsorJobs";
  }
  window.setTimeout(function () { window.location.href = "sponsorjobs://open"; }, 400);
})();
