// The Help page: a search that filters the questions as you type, and deep links. Every question
// is a <details> with an id, so /help#can-i-get-a-refund opens that answer and scrolls to it.
// Self-hosted, no inline script (CSP). Without this script the box stays hidden, links still jump
// to the question, and every answer is one click away.
(function () {
  var find = document.getElementById("help-find");
  var box = document.getElementById("help-q");
  var status = document.getElementById("help-status");
  var popular = document.querySelector(".help-popular");
  if (!find || !box || !status) return;
  find.hidden = false;

  function norm(s) { return (s || "").toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim(); }

  var groups = Array.prototype.map.call(document.querySelectorAll(".help-group"), function (g) {
    var link = document.querySelector('.toc a[href="#' + g.id + '"]');
    return {
      el: g,
      toc: link ? link.parentNode : null,
      items: Array.prototype.map.call(g.querySelectorAll("details"), function (d) {
        return { el: d, text: norm(d.textContent), wasOpen: false };
      })
    };
  });
  var searching = false;

  function run() {
    var words = norm(box.value).split(" ").filter(Boolean);
    if (words.length && !searching) {
      // Remember what the person had open, to put it back when the search is cleared.
      groups.forEach(function (g) { g.items.forEach(function (it) { it.wasOpen = it.el.open; }); });
    }
    searching = words.length > 0;
    var total = 0;
    groups.forEach(function (g) {
      var shown = 0;
      g.items.forEach(function (it) {
        var hit = words.every(function (w) { return it.text.indexOf(w) !== -1; });
        it.el.hidden = !hit;
        it.el.open = searching ? hit : it.wasOpen;
        if (hit) shown++;
      });
      g.el.hidden = shown === 0;
      if (g.toc) g.toc.hidden = shown === 0;
      total += shown;
    });
    if (popular) popular.hidden = searching;
    if (!searching) status.textContent = "";
    else if (total === 0) status.textContent = "No questions match. Try other words, or email us.";
    else status.textContent = total === 1 ? "1 question matches." : total + " questions match.";
  }

  // Open the question a link or the address names, clearing a search that hides it.
  function openQuestion(id, scroll) {
    var d = id ? document.getElementById(id) : null;
    if (!d || d.tagName !== "DETAILS") return false;
    if (box.value) { box.value = ""; run(); }
    d.open = true;
    if (scroll) d.scrollIntoView({ block: "start" });
    return true;
  }
  function fromHash() {
    var id = "";
    try { id = decodeURIComponent(location.hash.slice(1)); } catch (_e) { return; }
    openQuestion(id, true);
  }
  document.addEventListener("click", function (e) {
    var a = e.target.closest ? e.target.closest('a[href^="#"]') : null;
    if (a) openQuestion(a.getAttribute("href").slice(1), false);
  });
  window.addEventListener("hashchange", fromHash);
  fromHash();

  box.addEventListener("input", run);
  box.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && box.value) { box.value = ""; run(); }
  });
})();
