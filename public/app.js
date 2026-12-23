(function () {
  var btn = document.getElementById("sign-btn");
  var box = document.getElementById("troll-box");

  function flash(status, message) {
    if (!status) return;
    status.hidden = false;
    status.textContent = message;
    window.clearTimeout(status._copyTimer);
    status._copyTimer = window.setTimeout(function () {
      status.hidden = true;
      status.textContent = "";
    }, 2200);
  }

  function selectField(field) {
    if (!field) return;
    field.focus();
    field.select();
    if (typeof field.setSelectionRange === "function") {
      field.setSelectionRange(0, field.value.length);
    }
  }

  function fallbackCopy(field, status) {
    selectField(field);
    var copied = false;
    try {
      copied = Boolean(document.execCommand && document.execCommand("copy"));
    } catch (err) {
      copied = false;
    }
    if (copied) {
      flash(status, "Copied!");
      return;
    }
    flash(status, "Clipboard unavailable. The prompt is selected — copy it yourself.");
  }

  function copyText(value, field, status) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(function () {
        flash(status, "Copied!");
      }).catch(function () {
        fallbackCopy(field, status);
      });
      return;
    }
    fallbackCopy(field, status);
  }

  function bindCopy(buttonId, fieldId, statusId, plainValue) {
    var button = document.getElementById(buttonId);
    var field = fieldId ? document.getElementById(fieldId) : null;
    var status = document.getElementById(statusId);
    if (!button) return;
    button.addEventListener("click", function () {
      var value = plainValue || (field && field.value) || "";
      copyText(value, field, status);
    });
  }

  if (btn && box) {
    btn.addEventListener("click", function () {
      box.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      box.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }

  bindCopy("copy-send-prompt", "send-agent-prompt", "send-copy-status");
  bindCopy("copy-prompt", "agent-prompt", "copy-status");
  bindCopy("copy-link", null, "copy-status", "https://consc.app");
})();
