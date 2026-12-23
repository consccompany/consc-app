(function () {
  var btn = document.getElementById("sign-btn");
  var box = document.getElementById("troll-box");
  var status = document.getElementById("copy-status");

  function flash(message) {
    if (!status) return;
    status.hidden = false;
    status.textContent = message;
  }

  function copyText(value, okMessage) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(function () {
        flash(okMessage);
      }).catch(function () {
        flash("Copy failed. Select the text and copy it yourself.");
      });
      return;
    }
    flash("Copy failed. Select the text and copy it yourself.");
  }

  if (btn && box) {
    btn.addEventListener("click", function () {
      box.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      box.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }

  var copyPrompt = document.getElementById("copy-prompt");
  var prompt = document.getElementById("agent-prompt");
  if (copyPrompt && prompt) {
    copyPrompt.addEventListener("click", function () {
      copyText(prompt.value, "Agent prompt copied. Paste it into your AI.");
    });
  }

  var copyLink = document.getElementById("copy-link");
  if (copyLink) {
    copyLink.addEventListener("click", function () {
      copyText("https://consc.app", "consc.app link copied.");
    });
  }
})();
