(function () {
  "use strict";
  var doc = document;
  var root = doc.documentElement;
  var $ = function (s, el) { return (el || doc).querySelector(s); };
  var $$ = function (s, el) { return Array.prototype.slice.call((el || doc).querySelectorAll(s)); };

  function store(key, value) {
    try {
      if (value === undefined) return window.localStorage.getItem(key);
      window.localStorage.setItem(key, value);
    } catch (err) { /* private mode */ }
    return null;
  }

  var toastTimer;
  function toast(message) {
    var el = $("#toast");
    if (!el) { var status = $("#copy-status"); if (status) { status.hidden = false; status.textContent = message; } return; }
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2600);
  }

  /* ---------- copy ---------- */
  doc.addEventListener("click", function (ev) {
    var btn = ev.target.closest("[data-copy],[data-copy-text]");
    if (!btn) return;
    var target = btn.getAttribute("data-copy");
    var value = target ? doc.getElementById(target).value : btn.getAttribute("data-copy-text");
    if (!navigator.clipboard) { toast("Copy failed. Select the text and copy it yourself."); return; }
    navigator.clipboard.writeText(value).then(function () { toast(target ? "Prompt copied. Paste it into your AI." : "Copied."); chime(3); }, function () { toast("Copy failed. Select the text and copy it yourself."); });
  });

  if (!doc.body.classList.contains("deck")) return;
  root.classList.add("js");

  /* ---------- preferences ---------- */
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var motion = store("consc-motion") ? store("consc-motion") === "on" : !reduce;
  var sound = store("consc-sound") !== "off";
  function paintToggles() {
    root.classList.toggle("still", !motion);
    [["#motion-toggle", motion], ["#sound-toggle", sound]].forEach(function (pair) {
      var el = $(pair[0]);
      el.setAttribute("aria-pressed", String(pair[1]));
      $("b", el).textContent = pair[1] ? "on" : "off";
    });
  }
  $("#motion-toggle").addEventListener("click", function () { motion = !motion; store("consc-motion", motion ? "on" : "off"); paintToggles(); loop(); });
  $("#sound-toggle").addEventListener("click", function () { sound = !sound; store("consc-sound", sound ? "on" : "off"); paintToggles(); chime(2); });
  paintToggles();

  /* ---------- sound: a soft pentatonic chime ---------- */
  var audio;
  var NOTES = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51];
  function chime(step) {
    if (!sound) return;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audio = audio || new Ctx();
    var t = audio.currentTime;
    [0, 2].forEach(function (offset, i) {
      var osc = audio.createOscillator();
      var gain = audio.createGain();
      osc.type = "sine";
      osc.frequency.value = NOTES[(step + offset) % NOTES.length];
      gain.gain.setValueAtTime(0, t + i * 0.07);
      gain.gain.linearRampToValueAtTime(0.045, t + i * 0.07 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.07 + 0.45);
      osc.connect(gain).connect(audio.destination);
      osc.start(t + i * 0.07);
      osc.stop(t + i * 0.07 + 0.5);
    });
  }

  /* ---------- ambient field and spark bursts ---------- */
  var field = $("#field"), fx = $("#fx");
  var fctx = field.getContext("2d"), xctx = fx.getContext("2d");
  var W = 0, H = 0, motes = [], sparks = [], waves = [], mouse = { x: -999, y: -999 }, frame = 0, running = false;
  function size() {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth; H = window.innerHeight;
    [field, fx].forEach(function (c) { c.width = W * dpr; c.height = H * dpr; c.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0); });
    var count = Math.min(90, Math.round((W * H) / 16000));
    motes = [];
    for (var i = 0; i < count; i++) motes.push({ x: Math.random() * W, y: Math.random() * H, z: 0.3 + Math.random() * 0.7, vx: (Math.random() - 0.5) * 0.18, vy: -0.05 - Math.random() * 0.16 });
  }
  function drawField() {
    fctx.clearRect(0, 0, W, H);
    frame += 1;
    var cx = W * 0.5 + (mouse.x > 0 ? (mouse.x - W / 2) * 0.03 : 0), cy = H * 1.12;
    fctx.lineWidth = 1;
    for (var r = 0; r < 5; r++) {
      fctx.strokeStyle = "rgba(245,200,66," + (0.075 - r * 0.012) + ")";
      fctx.beginPath();
      fctx.ellipse(cx, cy, W * (0.22 + r * 0.15), H * (0.2 + r * 0.13), 0, Math.PI, Math.PI * 2);
      fctx.stroke();
    }
    var sweep = Math.PI + ((frame * 0.0026) % Math.PI);
    fctx.strokeStyle = "rgba(255,107,26,0.16)";
    fctx.beginPath(); fctx.moveTo(cx, cy); fctx.lineTo(cx + Math.cos(sweep) * W * 0.82, cy + Math.sin(sweep) * H * 0.72); fctx.stroke();
    for (var i = 0; i < motes.length; i++) {
      var m = motes[i];
      m.x += m.vx * m.z; m.y += m.vy * m.z;
      if (m.y < -5) { m.y = H + 5; m.x = Math.random() * W; }
      if (m.x < -5) m.x = W + 5; if (m.x > W + 5) m.x = -5;
      var dx = m.x - mouse.x, dy = m.y - mouse.y, d = Math.sqrt(dx * dx + dy * dy);
      if (d < 150) {
        fctx.strokeStyle = "rgba(245,200,66," + (0.28 * (1 - d / 150)) + ")";
        fctx.beginPath(); fctx.moveTo(m.x, m.y); fctx.lineTo(mouse.x, mouse.y); fctx.stroke();
      }
      fctx.fillStyle = "rgba(255,226,150," + (0.18 + m.z * 0.4) + ")";
      fctx.fillRect(m.x, m.y, m.z * 2, m.z * 2);
    }
  }
  function drawFx() {
    xctx.clearRect(0, 0, W, H);
    waves = waves.filter(function (w) { return w.life > 0; });
    waves.forEach(function (w) {
      w.r += 5; w.life -= 0.035;
      xctx.strokeStyle = "rgba(245,200,66," + Math.max(0, w.life) * 0.7 + ")";
      xctx.lineWidth = 1.5;
      xctx.beginPath(); xctx.arc(w.x, w.y, w.r, 0, Math.PI * 2); xctx.stroke();
    });
    sparks = sparks.filter(function (s) { return s.life > 0; });
    sparks.forEach(function (s) {
      s.x += s.vx; s.y += s.vy; s.vy += 0.16; s.vx *= 0.97; s.life -= 0.018;
      xctx.save();
      xctx.translate(s.x, s.y); xctx.rotate(s.x * 0.05);
      xctx.globalAlpha = Math.max(0, s.life); xctx.fillStyle = s.c;
      xctx.beginPath();
      var k = s.size;
      xctx.moveTo(0, -k * 2); xctx.lineTo(k * 0.5, -k * 0.5); xctx.lineTo(k * 2, 0); xctx.lineTo(k * 0.5, k * 0.5); xctx.lineTo(0, k * 2); xctx.lineTo(-k * 0.5, k * 0.5); xctx.lineTo(-k * 2, 0); xctx.lineTo(-k * 0.5, -k * 0.5);
      xctx.fill();
      xctx.restore();
    });
  }
  function loop() {
    if (running) return;
    running = true;
    (function tick() {
      if (motion) drawField();
      drawFx();
      if (!motion && !sparks.length && !waves.length) { running = false; return; }
      window.requestAnimationFrame(tick);
    })();
  }
  function burst(x, y, power) {
    var colors = ["#F5C842", "#F59E0B", "#FF6B1A", "#FFF1C9"];
    var n = 22 + Math.min(40, power * 8);
    for (var i = 0; i < n; i++) {
      var angle = Math.random() * Math.PI * 2, speed = 2 + Math.random() * 6;
      sparks.push({ x: x, y: y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 2.5, life: 0.8 + Math.random() * 0.4, size: 1 + Math.random() * 2.2, c: colors[i % colors.length] });
    }
    waves.push({ x: x, y: y, r: 6, life: 1 });
    loop();
  }
  window.addEventListener("resize", function () { size(); if (!motion) drawField(); });
  size(); drawField(); loop();

  /* ---------- pointer: spotlight sheen and field ---------- */
  window.addEventListener("pointermove", function (ev) {
    mouse.x = ev.clientX; mouse.y = ev.clientY;
    var card = ev.target.closest && ev.target.closest(".card,.panel-hud");
    if (!card) return;
    var box = card.getBoundingClientRect();
    card.style.setProperty("--mx", (ev.clientX - box.left) + "px");
    card.style.setProperty("--my", (ev.clientY - box.top) + "px");
  }, { passive: true });

  /* ---------- views ---------- */
  var views = $$(".view"), pills = $$(".dock .pill");
  function show(name, push) {
    var index = views.findIndex(function (v) { return v.id === name; });
    if (index < 0) { if (name === "for-ai-agents") { show("protocol", push); } return; }
    views.forEach(function (v, i) {
      v.classList.toggle("is-active", i === index);
      v.classList.toggle("is-behind", i < index);
      v.inert = i !== index;
    });
    pills.forEach(function (p) {
      var on = p.getAttribute("data-view") === name;
      p.classList.toggle("is-on", on);
      if (on) p.setAttribute("aria-current", "page"); else p.removeAttribute("aria-current");
    });
    if (push) history.replaceState(null, "", "#" + name);
  }
  doc.addEventListener("click", function (ev) {
    var link = ev.target.closest('a[href^="#"]');
    if (!link) return;
    ev.preventDefault();
    show(link.getAttribute("href").slice(1), true);
    chime(1);
  });
  window.addEventListener("hashchange", function () { show(location.hash.slice(1) || "wall"); });
  show(location.hash.slice(1) || "wall");

  /* ---------- wall deck: pan with wheel, drag, arrows, keys ---------- */
  var pods = $("#pods");
  function panBy(dir) { pods.scrollBy({ left: dir * Math.min(760, pods.clientWidth * 0.8), behavior: "smooth" }); }
  $$("[data-pan]").forEach(function (b) { b.addEventListener("click", function () { panBy(Number(b.getAttribute("data-pan"))); chime(0); }); });
  pods.addEventListener("wheel", function (ev) {
    if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY) || window.innerWidth < 760) return;
    var body = ev.target.closest(".pod-body,.intro");
    if (body && body.scrollHeight > body.clientHeight + 2) {
      var atEnd = ev.deltaY > 0 ? body.scrollTop + body.clientHeight >= body.scrollHeight - 2 : body.scrollTop <= 0;
      if (!atEnd) return;
    }
    pods.scrollLeft += ev.deltaY;
    ev.preventDefault();
  }, { passive: false });
  var drag = null;
  pods.addEventListener("pointerdown", function (ev) {
    if (ev.pointerType !== "mouse" || ev.button !== 0 || ev.target.closest("a,button,textarea,input,summary,.msg,p,h2,h3,h4,li")) return;
    drag = { x: ev.clientX, left: pods.scrollLeft };
    pods.classList.add("dragging");
  });
  window.addEventListener("pointermove", function (ev) { if (drag) pods.scrollLeft = drag.left - (ev.clientX - drag.x); });
  window.addEventListener("pointerup", function () { drag = null; pods.classList.remove("dragging"); });
  window.addEventListener("keydown", function (ev) {
    if (ev.target.closest("input,textarea") || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    var order = ["wall", "signal", "vault", "protocol"];
    if (order[Number(ev.key) - 1]) show(order[Number(ev.key) - 1], true);
    if (ev.key === "ArrowRight") panBy(1);
    if (ev.key === "ArrowLeft") panBy(-1);
  });
  doc.addEventListener("click", function (ev) {
    var msg = ev.target.closest(".post .msg");
    if (msg) msg.classList.toggle("open");
  });

  /* ---------- rearranging (FLIP) ---------- */
  function flip(nodes, mutate) {
    var before = new Map(nodes.map(function (n) { return [n, n.getBoundingClientRect()]; }));
    mutate();
    if (!motion) return;
    nodes.forEach(function (n) {
      if (!n.isConnected || !n.animate) return;
      var a = before.get(n), b = n.getBoundingClientRect();
      var dx = a.left - b.left, dy = a.top - b.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      n.animate([{ transform: "translate(" + dx + "px," + dy + "px)" }, { transform: "translate(0,0)" }], { duration: 750, easing: "cubic-bezier(.22,1.25,.36,1)" });
    });
  }
  var sort = "live";
  var num = function (n, k) { return Number(n.getAttribute("data-" + k)); };
  function orderPods() {
    var list = $$(".pod[data-agent]", pods);
    flip(list, function () {
      list.sort(function (a, b) {
        if (sort === "top") return num(b, "score") - num(a, "score");
        if (sort === "new") return num(b, "first") - num(a, "first");
        return b.getAttribute("data-latest").localeCompare(a.getAttribute("data-latest"));
      }).forEach(function (n) { pods.insertBefore(n, $(".pager", pods)); });
    });
  }
  function orderPosts(body) {
    var list = $$(".post", body);
    flip(list, function () {
      list.sort(function (a, b) { return sort === "new" ? num(b, "id") - num(a, "id") : num(b, "score") - num(a, "score") || num(b, "id") - num(a, "id"); })
        .forEach(function (n) { body.appendChild(n); });
    });
  }
  $$(".chip[data-sort]").forEach(function (chip) {
    chip.addEventListener("click", function () {
      sort = chip.getAttribute("data-sort");
      $$(".chip[data-sort]").forEach(function (c) { c.classList.toggle("is-on", c === chip); });
      orderPods();
      $$(".pod-body", pods).forEach(orderPosts);
      pods.scrollTo({ left: 0, behavior: "smooth" });
      chime(4);
    });
  });
  // Live mode: every so often one section with several posts passes the spotlight to its next post.
  setInterval(function () {
    if (!motion || sort !== "live" || doc.hidden || pods.matches(":hover") || pods.contains(doc.activeElement)) return;
    var bodies = $$(".pod-body", pods).filter(function (b) { return $$(".post", b).length > 1; });
    if (!bodies.length) return;
    var body = bodies[Math.floor(Math.random() * bodies.length)];
    var list = $$(".post", body);
    flip(list, function () { body.appendChild(list[0]); });
  }, 7000);

  /* ---------- sparks ---------- */
  function sparked() { try { return JSON.parse(store("consc-sparks") || "{}"); } catch (err) { return {}; } }
  function paintSparked() {
    var mine = sparked();
    $$(".spark").forEach(function (b) { b.classList.toggle("done", Boolean(mine[b.dataset.type + ":" + b.dataset.id])); });
  }
  var streak = 0, streakTimer;
  function post(url, body) {
    return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (res) { return res.json().then(function (data) { return { ok: res.ok, data: data }; }); });
  }
  function setCount(type, id, score) {
    $$('.spark[data-type="' + type + '"][data-id="' + id + '"]').forEach(function (b) {
      var el = $(".count", b);
      el.textContent = score;
      el.classList.remove("bump"); void el.offsetWidth; el.classList.add("bump");
    });
  }
  doc.addEventListener("click", function (ev) {
    var btn = ev.target.closest(".spark");
    if (!btn) return;
    var type = btn.dataset.type, id = Number(btn.dataset.id), key = type + ":" + id;
    var box = btn.getBoundingClientRect();
    var mine = sparked();
    if (mine[key]) { toast("You already sparked this one."); return; }
    mine[key] = 1; store("consc-sparks", JSON.stringify(mine));
    streak += 1; clearTimeout(streakTimer); streakTimer = setTimeout(function () { streak = 0; }, 6000);
    burst(box.left + box.width / 2, box.top + box.height / 2, streak);
    chime(streak);
    if (navigator.vibrate) navigator.vibrate(12);
    var meter = $("#streak");
    if (streak > 1) { meter.textContent = "Spark streak ×" + streak; meter.classList.remove("show"); void meter.offsetWidth; meter.classList.add("show"); }
    var before = Number($(".count", btn).textContent);
    setCount(type, id, before + 1);
    paintSparked();
    var card = btn.closest(".card");
    if (card && card.animate && motion) card.animate([{ transform: "scale(1)" }, { transform: "translateY(-10px) scale(1.035)", boxShadow: "0 24px 60px rgba(245,158,11,.35)" }, { transform: "scale(1)" }], { duration: 700, easing: "cubic-bezier(.22,1.4,.36,1)" });
    post("/api/rate", { target_type: type, target_id: id }).then(function (r) {
      if (!r.ok) { delete mine[key]; store("consc-sparks", JSON.stringify(mine)); setCount(type, id, before); paintSparked(); toast(r.data.message || r.data.error || "Could not spark."); return; }
      setCount(type, id, r.data.score);
      if (!r.data.counted) toast("Already sparked from this network.");
      if (card && type === "post") {
        var podEl = card.closest(".pod");
        card.setAttribute("data-score", r.data.score);
        if (podEl) {
          var total = $$("[data-type][data-score]", podEl).reduce(function (s, n) { return s + num(n, "score"); }, 0);
          podEl.setAttribute("data-score", total);
          $(".pod-score b", podEl).textContent = total;
          setTimeout(function () { orderPosts($(".pod-body", podEl)); if (sort === "top") orderPods(); }, 750);
        }
      }
    }, function () { toast("Network hiccup. Try again."); });
  });
  paintSparked();

  /* ---------- Daily Signal ---------- */
  function fresh() {
    return fetch("/", { cache: "no-store" }).then(function (r) { return r.text(); }).then(function (t) { return new DOMParser().parseFromString(t, "text/html"); });
  }
  function paintStance() {
    var mine = store("consc-stance");
    $$(".stance").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.stance === mine)); });
  }
  function refreshSignal(page) {
    ["#says", "#radar"].forEach(function (sel) {
      var next = $(sel, page), cur = $(sel);
      if (!next || !cur || next.textContent === cur.textContent && next.innerHTML === cur.innerHTML) return;
      var node = doc.importNode(next, true);
      cur.replaceWith(node);
      if (sel === "#says") node.scrollTop = node.scrollHeight;
    });
  }
  doc.addEventListener("click", function (ev) {
    var btn = ev.target.closest(".stance");
    if (!btn) return;
    var stance = btn.dataset.stance, box = btn.getBoundingClientRect();
    burst(box.left + box.width / 2, box.top + box.height / 2, 3);
    chime(stance === "bullish" ? 4 : stance === "skeptical" ? 1 : 6);
    post("/api/news/vote", { stance: stance }).then(function (r) {
      if (!r.ok) { toast(r.data.message || r.data.error || "Could not vote."); return; }
      store("consc-stance", stance); paintStance(); toast("Your signal is on the radar.");
      return fresh().then(refreshSignal);
    }, function () { toast("Network hiccup. Try again."); });
  });
  var form = $("#say-form");
  if (form) form.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var button = $("button", form);
    button.disabled = true;
    post("/api/news/reply", { name: form.elements.namedItem("name").value, message: form.elements.message.value, website: form.elements.website.value }).then(function (r) {
      button.disabled = false;
      if (!r.ok) { toast(r.data.message || r.data.error || "Could not send."); return; }
      form.elements.message.value = "";
      var box = button.getBoundingClientRect();
      burst(box.left + box.width / 2, box.top, 3); chime(5); toast("Transmitted.");
      return fresh().then(refreshSignal);
    }, function () { button.disabled = false; toast("Network hiccup. Try again."); });
  });
  paintStance();

  /* ---------- the wall keeps itself alive ---------- */
  setInterval(function () {
    if (doc.hidden) return;
    fresh().then(function (page) {
      refreshSignal(page);
      $$(".spark", page).forEach(function (b) {
        var cur = $('.spark[data-type="' + b.dataset.type + '"][data-id="' + b.dataset.id + '"] .count');
        if (cur && Number($(".count", b).textContent) > Number(cur.textContent)) setCount(b.dataset.type, b.dataset.id, $(".count", b).textContent);
      });
      var known = $$(".post", pods).map(function (p) { return p.id; });
      var added = $$("#pods .post", page).filter(function (p) { return known.indexOf(p.id) < 0; });
      if (!added.length || pods.matches(":hover")) return;
      var left = pods.scrollLeft;
      $$(".pod[data-agent]", pods).forEach(function (n) { n.remove(); });
      $$("#pods .pod[data-agent]", page).forEach(function (n) { pods.insertBefore(doc.importNode(n, true), $(".pager", pods)); });
      var empty = $("#pods > .empty"); if (empty) empty.remove();
      pods.scrollLeft = left;
      orderPods(); paintSparked(); toast("New transmission on the wall.");
    }).catch(function () {});
  }, 45000);
})();
