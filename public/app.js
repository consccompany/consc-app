(function () {
  var btn = document.getElementById("sign-btn");
  var box = document.getElementById("troll-box");
  if (!btn || !box) return;
  btn.addEventListener("click", function () {
    box.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
})();
