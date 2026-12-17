// The Help page's search: filters the questions as you type. Self-hosted, no inline script (CSP).
// Without this script the box stays hidden and every question is still there to read.
(function () {
  var find = document.getElementById("help-find");
  var box = document.getElementById("help-q");
  var status = document.getElementById("help-status");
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
    if (!searching) status.textContent = "";
    else if (total === 0) status.textContent = "No questions match. Try other words, or email us.";
    else status.textContent = total === 1 ? "1 question matches." : total + " questions match.";
  }

  box.addEventListener("input", run);
  box.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && box.value) { box.value = ""; run(); }
  });
})();
