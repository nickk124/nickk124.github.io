/* Paper Forecast: page logic and charts. */
(function () {
  "use strict";

  var D = {};                 // loaded data
  var model = null;           // PF.Model
  var P = null;               // decoded 2027 papers
  var state = { rate: 0.28, paper: null, edit: null, manual: false };
  var charts = {};            // id -> render()
  var $ = function (id) { return document.getElementById(id); };
  var fmtInt = d3.format(",");
  var LEVEL = { 1: "strong reject", 2: "weak reject", 3: "weak accept", 4: "strong accept" };

  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function pct(p, digits) {
    if (p == null || isNaN(p)) return "–";
    if (p < 0.005) return "<1%";
    if (p > 0.995) return ">99%";
    return (100 * p).toFixed(digits || 0) + "%";
  }
  function pts(d) { var v = Math.round(100 * d); return (v > 0 ? "+" : v < 0 ? "−" : "±") + Math.abs(v) + " pts"; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function mean(a) { var r = a.filter(function (x) { return x != null; }); return r.length ? r.reduce(function (s, x) { return s + x; }, 0) / r.length : NaN; }
  function fmtMean(m) { return isNaN(m) ? "–" : (Math.round(m * 100) / 100).toFixed(2); }
  function load(name) {
    return fetch("data/" + name + ".json", { cache: "no-cache" }).then(function (r) {
      if (!r.ok) throw new Error(name + ": HTTP " + r.status);
      return r.json();
    });
  }

  /* ------------------------------------------------------------------ tooltip */
  var tipEl = $("tip");
  function showTip(html, ev) {
    tipEl.innerHTML = html;
    tipEl.style.opacity = 1;
    var x = ev.clientX + 14, y = ev.clientY + 14;
    var r = tipEl.getBoundingClientRect();
    if (x + r.width > window.innerWidth - 8) x = ev.clientX - r.width - 14;
    if (y + r.height > window.innerHeight - 8) y = ev.clientY - r.height - 14;
    tipEl.style.left = Math.max(8, x) + "px";
    tipEl.style.top = Math.max(8, y) + "px";
  }
  function hideTip() { tipEl.style.opacity = 0; }

  /* ------------------------------------------------------------------ chart scaffolding */
  function frame(id, height, m) {
    var el = $(id);
    el.innerHTML = "";
    var W = Math.max(280, el.clientWidth);
    m = Object.assign({ t: 12, r: 16, b: 34, l: 44 }, m || {});
    var svg = d3.select(el).append("svg").attr("width", W).attr("height", height).attr("viewBox", "0 0 " + W + " " + height);
    var g = svg.append("g").attr("transform", "translate(" + m.l + "," + m.t + ")");
    return { el: el, svg: svg, g: g, w: W - m.l - m.r, h: height - m.t - m.b, W: W, m: m };
  }
  function yGrid(f, y, ticks, fmt) {
    var ax = f.g.append("g").attr("class", "grid");
    y.ticks(ticks).forEach(function (t) {
      ax.append("line").attr("x1", 0).attr("x2", f.w).attr("y1", y(t)).attr("y2", y(t));
      f.g.append("text").attr("x", -8).attr("y", y(t)).attr("dy", "0.32em").attr("text-anchor", "end").attr("class", "num").text(fmt ? fmt(t) : t);
    });
  }
  function xAxis(f, x, ticks, fmt, label) {
    var g = f.g.append("g").attr("class", "axis").attr("transform", "translate(0," + f.h + ")");
    g.append("line").attr("x1", 0).attr("x2", f.w).attr("stroke", css("--axis"));
    (Array.isArray(ticks) ? ticks : x.ticks(ticks)).forEach(function (t) {
      g.append("text").attr("x", x(t)).attr("y", 18).attr("text-anchor", "middle").attr("class", "num").text(fmt ? fmt(t) : t);
    });
    if (label) g.append("text").attr("x", f.w).attr("y", 32).attr("text-anchor", "end").text(label);
  }
  function key(id, items) {
    $(id).innerHTML = items.map(function (it) {
      var style = it.line ? "background:" + it.color : "background:" + it.color;
      return '<span><i class="' + (it.line ? "line" : "") + '" style="' + style + (it.dash ? ";background:repeating-linear-gradient(90deg," + it.color + " 0 4px,transparent 4px 7px)" : "") + '"></i>' + esc(it.label) + "</span>";
    }).join("");
  }
  // Bar with a 4px rounded data-end and a square baseline (vertical bars).
  function colPath(x, y, w, h, r) {
    if (h <= 0) return "";
    r = Math.min(r, w / 2, h);
    return "M" + x + "," + (y + h) + "V" + (y + r) + "Q" + x + "," + y + " " + (x + r) + "," + y + "H" + (x + w - r) + "Q" + (x + w) + "," + y + " " + (x + w) + "," + (y + r) + "V" + (y + h) + "Z";
  }
  // Horizontal bar with rounded right end.
  function barPath(x, y, w, h, r) {
    if (w <= 0) return "";
    r = Math.min(r, h / 2, w);
    return "M" + x + "," + y + "H" + (x + w - r) + "Q" + (x + w) + "," + y + " " + (x + w) + "," + (y + r) + "V" + (y + h - r) + "Q" + (x + w) + "," + (y + h) + " " + (x + w - r) + "," + (y + h) + "H" + x + "Z";
  }

  /* ------------------------------------------------------------------ papers */
  function decode(s) { return s.split("").map(function (c) { return c === "-" ? null : +c; }); }
  function prepPapers(raw) {
    var cols = raw.columns, idx = {};
    cols.forEach(function (c, i) { idx[c] = i; });
    var rows = raw.rows.map(function (r) {
      var o = {
        forum: r[idx.forum], number: r[idx.number], title: r[idx.title], area: raw.areas[r[idx.area]] || "",
        r: decode(r[idx.r]), r0: decode(r[idx.r0]), conf: decode(r[idx.conf]), snd: decode(r[idx.snd]),
        pres: decode(r[idx.pres]), inf: decode(r[idx.inf])
      };
      o.mean = mean(o.r);
      o.lt = o.title.toLowerCase();
      return o;
    });
    var means = rows.map(function (o) { return o.mean; }).filter(function (m) { return !isNaN(m); }).sort(d3.ascending);
    var byNum = new Map(rows.map(function (o) { return [String(o.number), o]; }));
    var byForum = new Map(rows.map(function (o) { return [o.forum, o]; }));
    // group papers by (mean, min, max) so the field chart needs one forecast per group
    var groups = new Map();
    rows.forEach(function (o) {
      var rr = o.r.filter(function (x) { return x != null; });
      if (!rr.length) return;
      var k = o.mean.toFixed(4) + "|" + Math.min.apply(null, rr) + "|" + Math.max.apply(null, rr);
      var g = groups.get(k);
      if (!g) groups.set(k, g = { r: rr, mean: o.mean, n: 0 });
      g.n++;
    });
    return { rows: rows, means: means, byNum: byNum, byForum: byForum, groups: Array.from(groups.values()) };
  }
  function rankOf(m) {
    var a = P.means, n = a.length;
    var lo = d3.bisectLeft(a, m - 1e-9), hi = d3.bisectRight(a, m + 1e-9);
    var higher = n - hi, eq = hi - lo;
    return { n: n, best: higher + 1, worst: higher + Math.max(eq, 1), higher: higher, eq: eq };
  }

  /* ------------------------------------------------------------------ search */
  var sugg = [], suggOn = -1;
  function search(q) {
    q = q.trim();
    if (!P || !q) return [];
    var out = [];
    if (/^#?\d+$/.test(q)) {
      var num = q.replace("#", "");
      var exact = P.byNum.get(num);
      if (exact) out.push(exact);
      for (var i = 0; i < P.rows.length && out.length < 8; i++) {
        var o = P.rows[i];
        if (o !== exact && String(o.number).indexOf(num) === 0) out.push(o);
      }
      return out;
    }
    if (/^[A-Za-z0-9_-]{10}$/.test(q) && P.byForum.get(q)) return [P.byForum.get(q)];
    var toks = q.toLowerCase().split(/\s+/).filter(Boolean);
    for (var j = 0; j < P.rows.length && out.length < 8; j++) {
      var t = P.rows[j].lt, ok = true;
      for (var k = 0; k < toks.length; k++) if (t.indexOf(toks[k]) < 0) { ok = false; break; }
      if (ok) out.push(P.rows[j]);
    }
    return out;
  }
  function renderSuggest() {
    var box = $("suggest");
    if (!sugg.length) { box.hidden = true; box.innerHTML = ""; return; }
    box.hidden = false;
    box.innerHTML = sugg.map(function (o, i) {
      return '<button role="option" data-i="' + i + '" class="' + (i === suggOn ? "on" : "") + '"><span class="sn num">#' + o.number + '</span>' + esc(o.title) +
        '<span class="ss num">' + o.r.filter(function (x) { return x != null; }).join(" ") + "</span></button>";
    }).join("");
  }
  function bindSearch() {
    var q = $("q");
    q.addEventListener("input", function () { sugg = search(q.value); suggOn = sugg.length ? 0 : -1; renderSuggest(); });
    q.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") { suggOn = Math.min(sugg.length - 1, suggOn + 1); renderSuggest(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { suggOn = Math.max(0, suggOn - 1); renderSuggest(); e.preventDefault(); }
      else if (e.key === "Enter" && suggOn >= 0) { pick(sugg[suggOn]); e.preventDefault(); }
      else if (e.key === "Escape") { sugg = []; renderSuggest(); }
    });
    $("suggest").addEventListener("mousedown", function (e) {
      var b = e.target.closest("button");
      if (b) { pick(sugg[+b.dataset.i]); e.preventDefault(); }
    });
    q.addEventListener("blur", function () { setTimeout(function () { sugg = []; renderSuggest(); }, 150); });
    $("manual").addEventListener("click", function () { startManual([2, 3, 3]); });
    $("random").addEventListener("click", function () {
      if (!P) return;
      var cand = P.rows.filter(function (o) { return o.r0.some(function (v, i) { return v != null && v !== o.r[i]; }); });
      pick(cand[Math.floor(Math.random() * cand.length)]);
    });
  }
  function pick(o) {
    if (!o) return;
    state.paper = o; state.manual = false; state.edit = o.r.slice();
    $("q").value = "#" + o.number + "  " + o.title;
    sugg = []; renderSuggest();
    history.replaceState(null, "", "#" + o.number);
    renderPaper();
    charts.fieldChart && charts.fieldChart();
  }
  function startManual(r) {
    state.paper = null; state.manual = true; state.edit = r.slice();
    history.replaceState(null, "", "#manual=" + r.join(""));
    renderPaper();
    charts.fieldChart && charts.fieldChart();
  }

  /* ------------------------------------------------------------------ forecast card */
  function verdict(p) {
    if (p >= 0.85) return "Very likely in";
    if (p >= 0.65) return "Likely in";
    if (p >= 0.35) return "Toss-up";
    if (p >= 0.15) return "Unlikely";
    return "Long shot";
  }
  function renderPaper() {
    var box = $("result");
    if (!state.edit) { box.innerHTML = ""; return; }
    var o = state.paper, r = state.edit, rate = state.rate;
    var f = model.forecast(r, rate);
    if (!f) { box.innerHTML = '<div class="card">This paper has no scores yet.</div>'; return; }
    var base = o ? model.forecast(o.r, rate) : null;
    var edited = o && r.some(function (v, i) { return v !== o.r[i]; });
    var rk = rankOf(f.f.mean);
    var html = '<div class="card"><div class="fc"><div>';
    if (o) {
      html += '<div class="title">' + esc(o.title) + '</div><div class="small">#' + o.number + " · " + esc(o.area || "no area") +
        ' · <a href="https://openreview.net/forum?id=' + encodeURIComponent(o.forum) + '" target="_blank" rel="noopener">OpenReview</a></div>';
    } else {
      html += '<div class="title">Scores entered by hand</div><div class="small">Ranked against ICLR 2027’s still-active papers.</div>';
    }
    html += '<div class="hero num">' + pct(f.p) + (edited ? ' <small>what-if (now ' + pct(base.p) + ")</small>" : "") + "</div>";
    html += '<div class="verdict">' + verdict(f.p) + " · chance of acceptance</div>";
    html += '<p class="small">Between <b>' + pct(f.lo) + "</b> and <b>" + pct(f.hi) + "</b>, depending on which past year’s decisions 2027 turns out to resemble.</p>";
    html += '<div class="chart" id="regChart"></div>';
    html += "</div><div>";
    // reviews
    html += "<h3>Reviews" + (o ? " (day one → now)" : "") + '</h3><div class="chips">';
    r.forEach(function (v, i) {
      var v0 = o ? o.r0[i] : null, vNow = o ? o.r[i] : v;
      html += '<div class="rv"><div class="lbl">Review ' + (i + 1) + (v != null ? " · " + LEVEL[v] : "") + "</div>";
      html += '<div class="score num">' + (v == null ? "–" : v);
      if (o && v0 != null && v0 !== vNow) html += '<span class="from">from ' + v0 + '</span><span class="' + (vNow > v0 ? "up" : "down") + '">' + (vNow > v0 ? "▲" : "▼") + "</span>";
      if (o && v0 == null) html += '<span class="from">added later</span>';
      html += "</div>";
      if (o) html += '<div class="subs num">conf ' + (o.conf[i] || "–") + " · sound " + (o.snd[i] || "–") + " · pres " + (o.pres[i] || "–") + " · inf " + (o.inf[i] || "–") + "</div>";
      html += '<div class="seg" role="group" aria-label="What-if score for review ' + (i + 1) + '">' + [1, 2, 3, 4].map(function (l) {
        return '<button data-i="' + i + '" data-l="' + l + '" class="' + (v === l ? "on" : "") + '" aria-pressed="' + (v === l) + '">' + l + "</button>";
      }).join("") + "</div></div>";
    });
    html += "</div>";
    html += '<div class="row-actions">';
    if (edited) html += '<button class="ghost" id="resetEdit">Reset to real scores</button>';
    if (!o) html += '<button class="ghost" id="addRev">Add a review</button>' + (r.length > 1 ? '<button class="ghost" id="delRev">Remove a review</button>' : "");
    html += '<span class="small">Click a number to try a different score.</span></div>';

    // facts
    html += '<div class="facts">';
    html += '<div class="fact"><div class="k">Rank among ' + fmtInt(rk.n) + ' active papers</div><div class="v num">' +
      (rk.best === rk.worst ? "#" + fmtInt(rk.best) : "#" + fmtInt(rk.best) + "–" + fmtInt(rk.worst)) + '</div><div class="d">Top ' +
      pct(rk.best / rk.n) + (rk.best === rk.worst ? "" : "–" + pct(rk.worst / rk.n)) + " by mean score " + fmtMean(f.f.mean) + "</div></div>";
    if (o) {
      var hasR0 = o.r0.some(function (v) { return v != null; });
      if (hasR0) {
        var f0 = model.forecast(o.r0, rate), m0 = mean(o.r0);
        var moved = Math.abs(m0 - o.mean) > 1e-9;
        html += '<div class="fact"><div class="k">The rebuttal</div><div class="v num">' + fmtMean(m0) + " → " + fmtMean(o.mean) + '</div><div class="d">' +
          (moved ? "Forecast went from " + pct(f0.p) + " to " + pct(base.p) + " (" + pts(base.p - f0.p) + ")." : "No score changed. The forecast still moved " + pts(base.p - f0.p) + " because other papers moved.") + "</div></div>";
        var peer = peerCompare(o);
        if (peer) html += '<div class="fact"><div class="k">Against papers that started at ' + peer.key.split("").join("·") + '</div><div class="v num">Ahead of ' + pct(peer.ahead) + '</div><div class="d">' + fmtInt(peer.n) + " papers began with the same scores. " + pct(peer.up) + " of them ended higher than they started.</div></div>";
      }
    }
    var tie = tieCompare(r, rate);
    if (tie) html += '<div class="fact"><div class="k">Same mean, different spread</div><div class="v num">' + tie.text + '</div><div class="d">' + tie.note + "</div></div>";
    html += "</div>";

    // levers
    html += '<h3 style="margin-top:16px">If one reviewer changes their score</h3><table class="lev"><thead><tr><th>Review</th><th>Change</th><th>Forecast</th><th>Difference</th></tr></thead><tbody>';
    // one row per distinct change; reviews with the same score share a row
    var levers = [], seen = {};
    r.forEach(function (v, i) {
      [1, -1].forEach(function (dlt) {
        var nv = v + dlt;
        if (v == null || nv < 1 || nv > 4) return;
        var k = v + ">" + nv;
        if (seen[k]) { seen[k].who.push(i + 1); return; }
        var rr = r.slice(); rr[i] = nv;
        var g = model.forecast(rr, rate);
        levers.push(seen[k] = { who: [i + 1], from: v, to: nv, p: g.p, d: g.p - f.p });
      });
    });
    levers.sort(function (a, b) { return b.d - a.d; });
    function who(l) { return l.who.length === 1 ? "Review " + l.who[0] : "Any one of reviews " + l.who.slice(0, -1).join(", ") + " or " + l.who[l.who.length - 1]; }
    var best = levers.reduce(function (b, l) { return !b || l.d > b.d ? l : b; }, null);
    levers.forEach(function (l) {
      html += "<tr" + (l === best && l.d > 0 ? ' style="background:var(--hl)"' : "") + "><td>" + who(l) + "</td><td class=num>" + l.from + " → " + l.to + "</td><td class=num>" + pct(l.p) + '</td><td class="num ' + (l.d >= 0 ? "pos" : "neg") + '">' + pts(l.d) + "</td></tr>";
    });
    html += "</tbody></table>";
    if (best && best.d > 0) html += '<p class="note">The highlighted row is the single change worth the most. Reviewers can still change scores while the area chair discusses the paper with them.</p>';
    html += "</div></div></div>";
    box.innerHTML = html;

    box.querySelectorAll(".seg button").forEach(function (b) {
      b.addEventListener("click", function () { state.edit[+b.dataset.i] = +b.dataset.l; renderPaper(); charts.fieldChart && charts.fieldChart(); });
    });
    var rs = $("resetEdit"); if (rs) rs.addEventListener("click", function () { state.edit = o.r.slice(); renderPaper(); charts.fieldChart && charts.fieldChart(); });
    var ad = $("addRev"); if (ad) ad.addEventListener("click", function () { if (state.edit.length < 6) state.edit.push(2); renderPaper(); });
    var dl = $("delRev"); if (dl) dl.addEventListener("click", function () { state.edit.pop(); renderPaper(); });
    if (!o) history.replaceState(null, "", "#manual=" + r.join(""));
    charts.regChart = function () { drawRegimes(f); };
    charts.regChart();
  }

  function peerCompare(o) {
    var day0 = o.r0.filter(function (v) { return v != null; }).sort(d3.descending);
    if (!day0.length) return null;
    var k = day0.join("");
    var dist = D.rebuttal.profiles[k];
    if (!dist) return null;
    var n = 0, below = 0, eq = 0, up = 0, m0 = mean(day0);
    dist.forEach(function (d) {
      n += d[1];
      // means in the table are rounded to 4 decimals, so compare with a loose tolerance
      if (d[0] < o.mean - 0.01) below += d[1]; else if (Math.abs(d[0] - o.mean) <= 0.01) eq += d[1];
      if (d[0] > m0 + 0.01) up += d[1];
    });
    return { key: k, n: n, ahead: (below + 0.5 * eq) / n, up: up / n };
  }

  function tieCompare(r, rate) {
    var rr = r.filter(function (x) { return x != null; });
    var n = rr.length, total = rr.reduce(function (s, x) { return s + x; }, 0);
    if (n < 2 || n > 5) return null;
    // all multisets of n scores in 1..4 with the same total
    var alts = [];
    (function rec(start, left, acc) {
      if (left === 0) { if (acc.reduce(function (s, x) { return s + x; }, 0) === total) alts.push(acc.slice()); return; }
      for (var v = start; v >= 1; v--) { acc.push(v); rec(v, left - 1, acc); acc.pop(); }
    })(4, n, []);
    if (alts.length < 2) return null;
    var mine = rr.slice().sort(d3.descending).join("");
    var scored = alts.map(function (a) { return { a: a, p: model.forecast(a, rate).p }; }).sort(function (x, y) { return y.p - x.p; });
    var top = scored[0], bot = scored[scored.length - 1];
    var text = top.a.join("·") + " " + pct(top.p) + " vs " + bot.a.join("·") + " " + pct(bot.p);
    var me = scored.find(function (s) { return s.a.join("") === mine; });
    var note = "Same mean of " + fmtMean(total / n) + "; yours (" + mine.split("").join("·") + ") is " + pct(me.p) + ". At equal means, who is in favor still matters: in 2022–2025, four-review papers averaging 6.0 were accepted 87% of the time with four 6s, 60% with 3·5·8·8, and 46% with 5·5·6·8.";
    return { text: text, note: note };
  }

  function drawRegimes(f) {
    var fr = frame("regChart", 74, { t: 10, r: 14, b: 26, l: 14 });
    var x = d3.scaleLinear().domain([0, 1]).range([0, fr.w]);
    fr.g.append("line").attr("x1", 0).attr("x2", fr.w).attr("y1", 22).attr("y2", 22).attr("stroke", css("--grid")).attr("stroke-width", 6).attr("stroke-linecap", "round");
    fr.g.append("line").attr("x1", x(f.lo)).attr("x2", x(f.hi)).attr("y1", 22).attr("y2", 22).attr("stroke", css("--seq-2")).attr("stroke-width", 6).attr("stroke-linecap", "round");
    [0, 0.25, 0.5, 0.75, 1].forEach(function (t) { fr.g.append("text").attr("x", x(t)).attr("y", 50).attr("text-anchor", "middle").attr("class", "num").text(100 * t + "%"); });
    fr.g.selectAll("circle.r").data(f.per).enter().append("circle").attr("class", "r")
      .attr("cx", function (d) { return x(d.p); }).attr("cy", 22).attr("r", 4.5)
      .attr("fill", css("--s1")).attr("stroke", css("--surface")).attr("stroke-width", 2)
      .on("mousemove", function (ev, d) { showTip("<b>Decided like ICLR " + d.year + "</b><br>" + pct(d.p), ev); }).on("mouseleave", hideTip);
    fr.g.append("line").attr("x1", x(f.p)).attr("x2", x(f.p)).attr("y1", 8).attr("y2", 36).attr("stroke", css("--ink")).attr("stroke-width", 2);
    fr.g.append("text").attr("x", x(f.p)).attr("y", 4).attr("text-anchor", x(f.p) > fr.w - 60 ? "end" : x(f.p) < 60 ? "start" : "middle").attr("class", "lab-strong").text("average " + pct(f.p));
  }

  /* ------------------------------------------------------------------ field chart */
  function drawField() {
    if (!P) return;
    var rate = state.rate;
    var bins = new Map();
    P.groups.forEach(function (g) {
      var k = (Math.round(g.mean * 1000) / 1000).toFixed(3);
      var b = bins.get(k);
      if (!b) bins.set(k, b = { m: g.mean, n: 0, acc: 0 });
      b.n += g.n; b.acc += g.n * model.forecast(g.r, rate).p;
    });
    var data = Array.from(bins.values()).filter(function (b) { return b.n >= 100; }).sort(function (a, b) { return a.m - b.m; });
    var hidden = d3.sum(Array.from(bins.values()).filter(function (b) { return b.n < 100; }), function (b) { return b.n; });
    var fr = frame("fieldChart", 320, { l: 52, b: 40, t: 24 });
    var x = d3.scaleLinear().domain([0.9, 4.1]).range([0, fr.w]);
    var y = d3.scaleLinear().domain([0, d3.max(data, function (d) { return d.n; }) * 1.08]).nice().range([fr.h, 0]);
    yGrid(fr, y, 5, d3.format("~s"));
    xAxis(fr, x, [1, 1.5, 2, 2.5, 3, 3.5, 4], d3.format(".1f"), "mean score");
    var minGap = d3.min(data.slice(1), function (d, i) { return x(d.m) - x(data[i].m); }) || 20;
    var bw = Math.max(4, Math.min(18, minGap - 2));
    var gAcc = css("--acc-2"), gRest = css("--pending");
    data.forEach(function (d) {
      var x0 = x(d.m) - bw / 2;
      var hAll = fr.h - y(d.n), hAcc = fr.h - y(d.acc);
      // accepted part at the baseline, the rest above it with a 2px surface gap
      if (hAll - hAcc > 3) fr.g.append("path").attr("d", colPath(x0, y(d.n), bw, hAll - hAcc - 2, 4)).attr("fill", gRest);
      if (hAcc > 0.5) fr.g.append("path").attr("d", hAll - hAcc > 3 ? "M" + x0 + "," + fr.h + "V" + y(d.acc) + "H" + (x0 + bw) + "V" + fr.h + "Z" : colPath(x0, y(d.acc), bw, hAcc, 4)).attr("fill", gAcc);
      fr.g.append("rect").attr("x", x0 - 4).attr("y", 0).attr("width", bw + 8).attr("height", fr.h).attr("fill", "transparent")
        .on("mousemove", function (ev) {
          showTip("<b>Mean " + fmtMean(d.m) + "</b><br>" + fmtInt(d.n) + ' active papers<br><span class="tk">Expected accepted:</span> ' + fmtInt(Math.round(d.acc)) + " (" + pct(d.acc / d.n) + ")", ev);
        }).on("mouseleave", hideTip);
    });
    if (state.edit) {
      var mm = mean(state.edit);
      fr.g.append("line").attr("x1", x(mm)).attr("x2", x(mm)).attr("y1", -10).attr("y2", fr.h).attr("stroke", css("--ink")).attr("stroke-width", 2);
      fr.g.append("text").attr("x", x(mm)).attr("y", -12).attr("text-anchor", x(mm) > fr.w - 70 ? "end" : "middle").attr("class", "lab-strong").text(state.paper ? "your paper" : "your scores");
    }
    var totalAcc = d3.sum(P.groups, function (g) { return g.n * model.forecast(g.r, rate).p; });
    key("fieldKey", [{ color: gAcc, label: "expected to be accepted" }, { color: gRest, label: "rest of the papers" }]);
    $("fieldNote").textContent = "At " + pct(rate, 1) + " of 42,789 submissions, about " + fmtInt(Math.round(rate * D.model.n_sub)) + " papers get in. Scores held by fewer than 100 papers (" + fmtInt(hidden) + " papers in total, mostly with 5 or more reviews) are not drawn. Hover a bar for numbers.";
  }

  /* ------------------------------------------------------------------ rebuttal charts */
  function drawTimeline() {
    var T = D.rebuttal.timeline;
    var series = [
      { y: "2027", color: css("--s1"), base: new Date(T["2027"].base), rows: T["2027"].rows, label: "ICLR 2027 (from Nov 7, 2026)" },
      { y: "2026", color: css("--s2"), base: new Date(T["2026"].base), rows: T["2026"].rows, label: "ICLR 2026 (from Nov 15, 2025)" }
    ];
    series.forEach(function (s) {
      s.pts = [{ d: 0, up: 0, date: s.base }].concat(s.rows.map(function (r) { var dt = new Date(r.date); return { d: (dt - s.base) / 864e5, up: r.up, date: dt }; }));
    });
    var fr = frame("tlChart", 260, { l: 44, r: 20 });
    var x = d3.scaleLinear().domain([0, 20]).range([0, fr.w]);
    var y = d3.scaleLinear().domain([0, 0.16]).range([fr.h, 0]);
    yGrid(fr, y, 4, d3.format(".0%"));
    xAxis(fr, x, [0, 5, 10, 15, 20], null, "days after day one");
    var line = d3.line().x(function (d) { return x(d.d); }).y(function (d) { return y(d.up); });
    series.forEach(function (s) {
      fr.g.append("path").datum(s.pts).attr("d", line).attr("fill", "none").attr("stroke", s.color).attr("stroke-width", 2).attr("stroke-linejoin", "round").attr("stroke-linecap", "round");
      fr.g.selectAll(null).data(s.pts).enter().append("circle").attr("cx", function (d) { return x(d.d); }).attr("cy", function (d) { return y(d.up); }).attr("r", 4)
        .attr("fill", s.color).attr("stroke", css("--surface")).attr("stroke-width", 2);
    });
    // annotations
    var dl = (new Date("2026-11-19T12:00:00Z") - series[0].base) / 864e5;
    fr.g.append("line").attr("x1", x(dl)).attr("x2", x(dl)).attr("y1", 0).attr("y2", fr.h).attr("stroke", css("--axis"));
    fr.g.append("text").attr("x", x(dl) - 4).attr("y", 10).attr("text-anchor", "end").attr("class", "lab").text("2027 deadline");
    var peak = series[1].pts.reduce(function (b, p) { return p.up > b.up ? p : b; });
    fr.g.append("text").attr("x", x(peak.d) + 6).attr("y", y(peak.up) - 8).attr("class", "lab").text("2026: raises undone");
    // hover
    var hl = fr.g.append("line").attr("y1", 0).attr("y2", fr.h).attr("stroke", css("--ink-3")).attr("opacity", 0);
    fr.g.append("rect").attr("width", fr.w).attr("height", fr.h).attr("fill", "transparent")
      .on("mousemove", function (ev) {
        var d = Math.round(x.invert(d3.pointer(ev)[0]));
        hl.attr("x1", x(d)).attr("x2", x(d)).attr("opacity", 1);
        var html = "<b>Day " + d + "</b>";
        series.forEach(function (s) {
          var p = s.pts.reduce(function (b, q) { return Math.abs(q.d - d) < Math.abs(b.d - d) ? q : b; });
          if (Math.abs(p.d - d) <= 1.5) html += "<br>" + s.y + ": " + pct(p.up, 1) + ' raised <span class="tk">(' + d3.timeFormat("%b %-d")(p.date) + ")</span>";
        });
        showTip(html, ev);
      }).on("mouseleave", function () { hl.attr("opacity", 0); hideTip(); });
    key("tlKey", series.map(function (s) { return { color: s.color, label: s.label, line: true }; }));
    var y27 = D.rebuttal.years["2027"];
    $("tlNote").textContent = "ICLR 2027: " + pct(y27.up, 1) + " of reviews on still-active papers went up and " + pct(y27.down, 1) + " went down; " + pct(y27.papers_up) + " of papers ended with a higher mean. Most raises came in the last three days before the deadline. In 2026, raises stopped and were reversed after the OpenReview security incident of Nov 27, 2025, so final 2026 scores mostly show the reviewers’ first opinion.";
  }

  function drawPosition() {
    var Y = D.rebuttal.years;
    var years = ["2024", "2025", "2027"];
    var colors = { "2024": css("--s3"), "2025": css("--s2"), "2027": css("--s1") };
    var groups = [["below", "Below the others"], ["with", "In line"], ["above", "Above the others"]];
    var fr = frame("posChart", 260, { l: 112, b: 30 });
    var y0 = d3.scaleBand().domain(groups.map(function (g) { return g[0]; })).range([0, fr.h]).paddingInner(0.28);
    var y1 = d3.scaleBand().domain(years).range([0, y0.bandwidth()]).paddingInner(0.15);
    var x = d3.scaleLinear().domain([0, 0.35]).range([0, fr.w]);
    x.ticks(4).forEach(function (t) {
      fr.g.append("line").attr("x1", x(t)).attr("x2", x(t)).attr("y1", 0).attr("y2", fr.h).attr("stroke", css("--grid"));
      fr.g.append("text").attr("x", x(t)).attr("y", fr.h + 18).attr("text-anchor", "middle").attr("class", "num").text(d3.format(".0%")(t));
    });
    groups.forEach(function (g) {
      fr.g.append("text").attr("x", -10).attr("y", y0(g[0]) + y0.bandwidth() / 2).attr("dy", "0.32em").attr("text-anchor", "end").attr("class", "lab").text(g[1]);
      years.forEach(function (yr) {
        var v = Y[yr].by_position[g[0]];
        if (!v) return;
        var bh = Math.min(16, y1.bandwidth());
        var yy = y0(g[0]) + y1(yr) + (y1.bandwidth() - bh) / 2;
        fr.g.append("path").attr("d", barPath(0, yy, x(v.up), bh, 4)).attr("fill", colors[yr])
          .on("mousemove", function (ev) { showTip("<b>ICLR " + yr + " · " + g[1].toLowerCase() + "</b><br>" + pct(v.up, 1) + " raised · " + pct(v.down, 1) + " lowered<br>" + fmtInt(v.n) + " reviews", ev); })
          .on("mouseleave", hideTip);
        if (yr === "2027") fr.g.append("text").attr("x", x(v.up) + 6).attr("y", yy + bh / 2).attr("dy", "0.32em").attr("class", "lab num").text(pct(v.up));
      });
    });
    fr.g.append("line").attr("x1", 0).attr("x2", 0).attr("y1", 0).attr("y2", fr.h).attr("stroke", css("--axis"));
    key("posKey", years.map(function (yr) { return { color: colors[yr], label: "ICLR " + yr }; }));
    var b = Y["2027"].by_position;
    $("posNote").textContent = "In 2027 a reviewer whose score sat below the others on the same paper raised it " + pct(b.below.up) + " of the time, against " + pct(b.above.up) + " for one above. In-line means within a quarter point of the other reviewers’ mean. 2024 and 2025 use the 1–10 scale.";
  }

  function drawMatrix() {
    var y27 = D.rebuttal.years["2027"], M = y27.matrix, L = [1, 2, 3, 4];
    var fr = frame("mxChart", 250, { l: 150, t: 34, b: 10, r: 10 });
    var cw = Math.min(110, fr.w / 4), ch = (fr.h) / 4;
    var col = d3.scaleSequential().domain([0, 1]).interpolator(d3.interpolateRgbBasis(["--seq-0", "--seq-1", "--seq-2", "--seq-3", "--seq-4", "--seq-5"].map(css)));
    L.forEach(function (l, j) {
      fr.g.append("text").attr("x", j * cw + cw / 2).attr("y", -18).attr("text-anchor", "middle").attr("class", "lab").text(cw >= 80 ? l + " " + LEVEL[l].split(" ")[0] : l);
    });
    fr.g.append("text").attr("x", 0).attr("y", -4).attr("class", "small").attr("fill", css("--ink-3")).text("score at the end →");
    M.forEach(function (row, i) {
      var tot = d3.sum(row);
      fr.g.append("text").attr("x", -10).attr("y", i * ch + ch / 2).attr("dy", "0.32em").attr("text-anchor", "end").attr("class", "lab").text("day one " + L[i] + " · " + LEVEL[L[i]]);
      row.forEach(function (c, j) {
        var s = c / tot;
        var fill = col(Math.sqrt(s));
        fr.g.append("rect").attr("x", j * cw + 1).attr("y", i * ch + 1).attr("width", cw - 2).attr("height", ch - 2).attr("rx", 4).attr("fill", fill)
          .on("mousemove", function (ev) { showTip("<b>Day one " + L[i] + " → end " + L[j] + "</b><br>" + fmtInt(c) + " of " + fmtInt(tot) + " reviews (" + pct(s, 1) + ")", ev); })
          .on("mouseleave", hideTip);
        var lum = d3.hsl(d3.color(fill)).l;
        fr.g.append("text").attr("x", j * cw + cw / 2).attr("y", i * ch + ch / 2).attr("dy", "0.32em").attr("text-anchor", "middle")
          .attr("class", "num").style("fill", lum < 0.55 ? "#ffffff" : "#0b0b0b").style("font-size", "13px").style("pointer-events", "none").text(s < 0.0005 ? "0" : pct(s, s < 0.1 ? 1 : 0));
      });
    });
  }

  /* ------------------------------------------------------------------ decision curves */
  function drawCurves() {
    var C = D.history.curves, sel = +$("yearSel").value;
    var fr = frame("curveChart", 320, { l: 48, b: 40 });
    var x = d3.scaleLinear().domain([0, 1]).range([0, fr.w]);
    var y = d3.scaleLinear().domain([0, 1]).range([fr.h, 0]);
    yGrid(fr, y, 5, d3.format(".0%"));
    var narrow = fr.w < 520;
    xAxis(fr, x, narrow ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.2, 0.4, 0.6, 0.8, 1], function (t) { return (narrow ? "" : "top ") + Math.round(100 * t) + "%"; }, "");
    fr.g.append("text").attr("x", fr.w).attr("y", fr.h + 34).attr("text-anchor", "end").text("share of reviewed papers ranked above");
    var line = d3.line().x(function (d) { return x(d[0]); }).y(function (d) { return y(d[1]); }).curve(d3.curveMonotoneX);
    var years = Object.keys(C).map(Number).sort();
    years.forEach(function (yr) {
      if (yr === sel) return;
      fr.g.append("path").datum(C[yr].filter(function (d) { return d[2] >= 10; })).attr("d", line).attr("fill", "none").attr("stroke", css("--axis")).attr("stroke-width", 1.5);
    });
    var hd = C[sel].filter(function (d) { return d[2] >= 10; });
    fr.g.append("path").datum(hd).attr("d", line).attr("fill", "none").attr("stroke", css("--s1")).attr("stroke-width", 2.5);
    var last = hd[hd.length - 1];
    var mid = hd.find(function (d) { return d[1] < 0.5; }) || hd[0];
    fr.g.append("text").attr("x", x(mid[0]) + 12).attr("y", y(0.5) - 6).attr("class", "lab-strong").text("ICLR " + sel);
    var dot = fr.g.append("circle").attr("r", 4.5).attr("fill", css("--s1")).attr("stroke", css("--surface")).attr("stroke-width", 2).attr("opacity", 0);
    fr.g.append("rect").attr("width", fr.w).attr("height", fr.h).attr("fill", "transparent")
      .on("mousemove", function (ev) {
        var xv = x.invert(d3.pointer(ev)[0]);
        var d = hd.reduce(function (b, q) { return Math.abs(q[0] - xv) < Math.abs(b[0] - xv) ? q : b; });
        dot.attr("cx", x(d[0])).attr("cy", y(d[1])).attr("opacity", 1);
        showTip("<b>ICLR " + sel + "</b><br>Papers ranked around the top " + Math.round(100 * d[0]) + "%:<br>" + pct(d[1]) + " accepted (" + fmtInt(d[2]) + " decided papers)", ev);
      }).on("mouseleave", function () { dot.attr("opacity", 0); hideTip(); });
    var reg = D.model.regimes.find(function (r) { return r.year === sel; });
    $("curveNote").textContent = "Grey lines are the other years. Withdrawn papers count toward rank but not toward the acceptance share. " +
      (reg ? "In " + sel + ", scores separated accepted from rejected papers with an AUC of " + reg.auc_actual.toFixed(3) + "." : "") +
      (sel === 2026 ? " 2026 is the flattest year: its 0–10 scale had no middle score, and its scores were rolled back during the discussion." : "");
  }

  function drawAUC() {
    var R = D.model.regimes;
    var fr = frame("aucChart", 34 * R.length + 40, { l: 48, b: 34, t: 8 });
    var x = d3.scaleLinear().domain([0.8, 1]).range([0, fr.w]);
    var y = d3.scaleBand().domain(R.map(function (r) { return r.year; })).range([0, fr.h]).padding(0.3);
    x.ticks(4).forEach(function (t) {
      fr.g.append("line").attr("x1", x(t)).attr("x2", x(t)).attr("y1", 0).attr("y2", fr.h).attr("stroke", css("--grid"));
    });
    xAxis(fr, x, x.ticks(4), d3.format(".2f"), "AUC");
    R.forEach(function (r) {
      var cy = y(r.year) + y.bandwidth() / 2;
      fr.g.append("text").attr("x", -10).attr("y", cy).attr("dy", "0.32em").attr("text-anchor", "end").attr("class", "lab num").text(r.year);
      fr.g.append("line").attr("x1", x(r.auc_coarse)).attr("x2", x(r.auc_actual)).attr("y1", cy).attr("y2", cy).attr("stroke", css("--axis")).attr("stroke-width", 2);
      [["auc_coarse", "--s2", "Re-scored to 1–4, three reviews"], ["auc_actual", "--s1", "Real scores"]].forEach(function (k) {
        fr.g.append("circle").attr("cx", x(r[k[0]])).attr("cy", cy).attr("r", 5.5).attr("fill", css(k[1])).attr("stroke", css("--surface")).attr("stroke-width", 2)
          .on("mousemove", function (ev) { showTip("<b>ICLR " + r.year + "</b><br>" + k[2] + ": " + r[k[0]].toFixed(3), ev); }).on("mouseleave", hideTip);
      });
    });
    key("aucKey", [{ color: css("--s2"), label: "re-scored to the 2027 scale" }, { color: css("--s1"), label: "real scores" }]);
    var gap = d3.mean(R, function (r) { return r.auc_actual - r.auc_coarse; });
    $("aucNote").textContent = "On average the 2027 scale loses " + gap.toFixed(3) + " AUC. Scores alone separate accepted from rejected papers less well, so forecasts for papers near the cut-off sit closer to 50%.";
  }

  /* ------------------------------------------------------------------ backtest */
  function drawReliability() {
    var B = D.history.backtest;
    var fr = frame("relChart", 300, { l: 44, b: 40, r: 18 });
    var x = d3.scaleLinear().domain([0, 1]).range([0, fr.w]);
    var y = d3.scaleLinear().domain([0, 1]).range([fr.h, 0]);
    yGrid(fr, y, 5, d3.format(".0%"));
    xAxis(fr, x, [0, 0.25, 0.5, 0.75, 1], d3.format(".0%"), "forecast");
    fr.g.append("line").attr("x1", 0).attr("y1", fr.h).attr("x2", fr.w).attr("y2", 0).attr("stroke", css("--axis")).attr("stroke-width", 1.5);
    var rs = d3.scaleSqrt().domain([0, d3.max(B.bins, function (b) { return b.n; })]).range([4, 13]);
    fr.g.selectAll(null).data(B.bins).enter().append("circle")
      .attr("cx", function (d) { return x(d.pred); }).attr("cy", function (d) { return y(d.obs); }).attr("r", function (d) { return rs(d.n); })
      .attr("fill", css("--s1")).attr("fill-opacity", 0.85).attr("stroke", css("--surface")).attr("stroke-width", 2)
      .on("mousemove", function (ev, d) { showTip("<b>Forecast " + pct(d.lo) + "–" + pct(d.hi) + "</b><br>Average forecast " + pct(d.pred) + "<br>Actually accepted " + pct(d.obs) + "<br>" + fmtInt(d.n) + " papers", ev); })
      .on("mouseleave", hideTip);
    fr.g.append("text").attr("x", 4).attr("y", 12).attr("class", "lab").text("share actually accepted");
    key("relKey", [{ color: css("--s1"), label: "ICLR 2020–2026, each forecast made from earlier years only" }]);
  }

  function drawBrier() {
    var Y = D.history.backtest.years;
    var fr = frame("brChart", 30 * Y.length + 40, { l: 48, b: 34, t: 6 });
    var x = d3.scaleLinear().domain([0, 0.26]).range([0, fr.w]);
    var y = d3.scaleBand().domain(Y.map(function (r) { return r.year; })).range([0, fr.h]).padding(0.25);
    x.ticks(4).forEach(function (t) { fr.g.append("line").attr("x1", x(t)).attr("x2", x(t)).attr("y1", 0).attr("y2", fr.h).attr("stroke", css("--grid")); });
    xAxis(fr, x, x.ticks(4), d3.format(".2f"), "Brier score");
    Y.forEach(function (r) {
      var y0 = y(r.year), bh = Math.min(10, y.bandwidth() / 2 - 1);
      fr.g.append("text").attr("x", -10).attr("y", y0 + y.bandwidth() / 2).attr("dy", "0.32em").attr("text-anchor", "end").attr("class", "lab num").text(r.year);
      fr.g.append("path").attr("d", barPath(0, y0 + y.bandwidth() / 2 - bh - 1, x(r.base_brier), bh, 4)).attr("fill", css("--rej"));
      fr.g.append("path").attr("d", barPath(0, y0 + y.bandwidth() / 2 + 1, x(r.brier), bh, 4)).attr("fill", css("--s1"));
      fr.g.append("rect").attr("x", 0).attr("y", y0).attr("width", fr.w).attr("height", y.bandwidth()).attr("fill", "transparent")
        .on("mousemove", function (ev) { showTip("<b>ICLR " + r.year + "</b><br>Guessing the rate: " + r.base_brier.toFixed(3) + "<br>This forecast: " + r.brier.toFixed(3) + "<br>AUC " + r.auc.toFixed(3) + "<br>Assumed rate " + pct(r.rate_prev, 1) + " (actual " + pct(r.rate_true, 1) + ")", ev); })
        .on("mouseleave", hideTip);
    });
    key("brKey", [{ color: css("--rej"), label: "guess the acceptance rate" }, { color: css("--s1"), label: "this forecast" }]);
    var gain = d3.mean(Y, function (r) { return 1 - r.brier / r.base_brier; });
    $("brNote").textContent = "On average the forecast cuts the error by " + pct(gain) + ". The worst year is 2026, when scores told the least about decisions.";
  }

  /* ------------------------------------------------------------------ translator */
  function drawRosetta() {
    var R = D.history.rosetta, tops = R.tops, years = Object.keys(R.years).map(Number).sort(function (a, b) { return b - a; });
    var S = {}; D.meta.summary.forEach(function (s) { S[s.year] = s; });
    var show = [0.1, 0.3, 0.5], cols = { 0.1: css("--s1"), 0.3: css("--s2"), 0.5: css("--s3") };
    var fr = frame("roChart", 30 * years.length + 30, { l: 48, r: 140, t: 10, b: 20 });
    var row = fr.h / years.length;
    years.forEach(function (yr, i) {
      var sc = S[yr].scale, lo = Math.min.apply(null, sc), hi = Math.max.apply(null, sc);
      var x = d3.scaleLinear().domain([lo, hi]).range([0, fr.w]);
      var cy = i * row + row / 2;
      fr.g.append("text").attr("x", -10).attr("y", cy).attr("dy", "0.32em").attr("text-anchor", "end").attr("class", (yr === 2027 ? "lab-strong" : "lab") + " num").text(yr);
      fr.g.append("line").attr("x1", 0).attr("x2", fr.w).attr("y1", cy).attr("y2", cy).attr("stroke", css("--grid")).attr("stroke-width", 6).attr("stroke-linecap", "round");
      sc.forEach(function (v) {
        fr.g.append("line").attr("x1", x(v)).attr("x2", x(v)).attr("y1", cy - 6).attr("y2", cy + 6).attr("stroke", css("--axis"));
      });
      fr.g.append("text").attr("x", 0).attr("y", cy - 8).attr("class", "num").style("font-size", "10px").text(lo);
      fr.g.append("text").attr("x", fr.w).attr("y", cy - 8).attr("text-anchor", "end").attr("class", "num").style("font-size", "10px").text(hi);
      var vals = [];
      show.forEach(function (t) {
        var v = R.years[yr][tops.indexOf(t)];
        vals.push(v);
        fr.g.append("circle").attr("cx", x(v)).attr("cy", cy).attr("r", 5.5).attr("fill", cols[t]).attr("stroke", css("--surface")).attr("stroke-width", 2)
          .on("mousemove", function (ev) { showTip("<b>ICLR " + yr + "</b><br>Top " + 100 * t + "% of reviewed papers: mean ≥ " + v.toFixed(2) + '<br><span class="tk">Scale: ' + sc.join(", ") + "</span>", ev); })
          .on("mouseleave", hideTip);
      });
      fr.g.append("text").attr("x", fr.w + 14).attr("y", cy).attr("dy", "0.32em").attr("class", "lab num").text(vals.map(function (v) { return v.toFixed(2); }).join("  ·  "));
    });
    fr.g.append("text").attr("x", fr.w + 14).attr("y", -2).attr("class", "small").text("top 10 · 30 · 50%");
    key("roKey", show.map(function (t) { return { color: cols[t], label: "top " + 100 * t + "%" }; }));
    $("roNote").textContent = "Each row uses that year’s own scale, drawn end to end. Ticks mark the allowed scores. In 2027 a mean of " + R.years[2027][tops.indexOf(0.3)].toFixed(2) + " put a paper in the top 30%; in 2025 that took " + R.years[2025][tops.indexOf(0.3)].toFixed(2) + " on the 1–10 scale.";
  }

  /* ------------------------------------------------------------------ growth */
  function drawGrowth() {
    var S = D.meta.summary;
    var cats = [
      ["oral", "oral", "--acc-1"], ["spotlight", "spotlight", "--acc-2"], ["poster", "poster", "--acc-3"],
      ["rejected", "rejected", "--rej"], ["active", "awaiting decision", "--pending"], ["withdrawn", "withdrawn", "--wd"], ["desk", "desk-rejected", "--desk"]
    ];
    var fr = frame("grChart", 320, { l: 52, b: 34, t: 20 });
    var x = d3.scaleBand().domain(S.map(function (s) { return s.year; })).range([0, fr.w]).padding(0.25);
    var y = d3.scaleLinear().domain([0, d3.max(S, function (s) { return s.N; }) * 1.05]).nice().range([fr.h, 0]);
    yGrid(fr, y, 5, d3.format("~s"));
    var bw = Math.min(28, x.bandwidth());
    S.forEach(function (s) {
      var x0 = x(s.year) + (x.bandwidth() - bw) / 2, acc = 0;
      var parts = cats.map(function (c) { return { c: c, v: s[c[0]] || 0 }; }).filter(function (p) { return p.v > 0; });
      parts.forEach(function (p, i) {
        var top = y(acc + p.v), bot = y(acc);
        var h = bot - top - (i < parts.length - 1 ? 2 : 0);
        if (i === parts.length - 1) fr.g.append("path").attr("d", colPath(x0, top, bw, Math.max(0, bot - top - (i > 0 ? 2 : 0)), 4)).attr("fill", css(p.c[2]));
        else fr.g.append("rect").attr("x", x0).attr("y", top + 2 * (i > 0 ? 0 : 0)).attr("width", bw).attr("height", Math.max(0, bot - top - (i > 0 ? 2 : 0))).attr("fill", css(p.c[2]));
        acc += p.v;
      });
      fr.g.append("text").attr("x", x(s.year) + x.bandwidth() / 2).attr("y", fr.h + 18).attr("text-anchor", "middle").attr("class", "num").text("'" + String(s.year).slice(2));
      if (s.year === 2017 || s.year >= 2025) fr.g.append("text").attr("x", x(s.year) + x.bandwidth() / 2).attr("y", y(s.N) - 6).attr("text-anchor", "middle").attr("class", "lab num").text(d3.format(".3~s")(s.N));
      fr.g.append("rect").attr("x", x(s.year)).attr("y", 0).attr("width", x.bandwidth()).attr("height", fr.h).attr("fill", "transparent")
        .on("mousemove", function (ev) {
          var html = "<b>ICLR " + s.year + "</b> · " + fmtInt(s.N) + " submissions";
          cats.forEach(function (c) { if (s[c[0]]) html += "<br>" + c[1] + ": " + fmtInt(s[c[0]]) + ' <span class="tk">(' + pct(s[c[0]] / s.N) + ")</span>"; });
          if (s.accepted) html += "<br><b>accepted: " + pct(s.accepted / s.N, 1) + "</b>";
          showTip(html, ev);
        }).on("mouseleave", hideTip);
    });
    var s27 = S[S.length - 1], exp = state.rate * s27.N;
    var bigger = S.filter(function (s) { return s.year < s27.year && s.N < exp; }).pop();
    fr.g.append("line").attr("x1", 0).attr("x2", x(s27.year) + x.bandwidth()).attr("y1", y(exp)).attr("y2", y(exp)).attr("stroke", css("--ink")).attr("stroke-width", 1.5).attr("stroke-dasharray", "4 3");
    fr.g.append("text").attr("x", 4).attr("y", y(exp) - 8).attr("class", "lab-strong num").text("2027 at " + pct(state.rate, 1) + ": ~" + fmtInt(Math.round(exp)) + " accepted" +
      (bigger ? ", more than every paper submitted to ICLR " + bigger.year : ""));
    key("grKey", cats.map(function (c) { return { color: css(c[2]), label: c[1] }; }));
  }

  /* ------------------------------------------------------------------ areas */
  function rowsChart(id, rows, opts) {
    var rh = 40;
    var fr = frame(id, rows.length * rh + 34, { l: 8, r: 52, t: 4, b: 30 });
    var x = opts.x.range([0, fr.w]);
    opts.ticks.forEach(function (t) {
      fr.g.append("line").attr("x1", x(t)).attr("x2", x(t)).attr("y1", 0).attr("y2", fr.h).attr("stroke", css(t === opts.ref ? "--axis" : "--grid"));
      fr.g.append("text").attr("x", x(t)).attr("y", fr.h + 18).attr("text-anchor", "middle").attr("class", "num").text(opts.fmt(t));
    });
    rows.forEach(function (r, i) {
      var y0 = i * rh;
      var name = r.area.length > 58 ? r.area.slice(0, 56) + "…" : r.area;
      fr.g.append("text").attr("x", 0).attr("y", y0 + 12).attr("class", "lab").text(name);
      opts.draw(fr.g, r, x, y0 + 24);
      fr.g.append("rect").attr("x", 0).attr("y", y0).attr("width", fr.w).attr("height", rh).attr("fill", "transparent")
        .on("mousemove", function (ev) { showTip(opts.tip(r), ev); }).on("mouseleave", hideTip);
    });
  }
  function drawAreas() {
    var past = D.areas.past.slice().reverse();
    rowsChart("arPast", past, {
      x: d3.scaleLog().domain([0.55, 1.75]), ticks: [0.6, 0.8, 1, 1.25, 1.5], ref: 1, fmt: function (t) { return "×" + t; },
      draw: function (g, r, x, cy) {
        g.append("line").attr("x1", x(Math.exp(r.lo))).attr("x2", x(Math.exp(r.hi))).attr("y1", cy).attr("y2", cy).attr("stroke", css("--seq-2")).attr("stroke-width", 4).attr("stroke-linecap", "round");
        g.append("circle").attr("cx", x(Math.exp(r.effect))).attr("cy", cy).attr("r", 5).attr("fill", css("--s1")).attr("stroke", css("--surface")).attr("stroke-width", 2);
        g.append("text").attr("x", x(Math.exp(r.hi)) + 8).attr("y", cy).attr("dy", "0.32em").attr("class", "num").text("×" + Math.exp(r.effect).toFixed(2));
      },
      tip: function (r) { return "<b>" + esc(r.area) + "</b><br>Odds ×" + Math.exp(r.effect).toFixed(2) + " (90%: ×" + Math.exp(r.lo).toFixed(2) + "–×" + Math.exp(r.hi).toFixed(2) + ")<br>" + fmtInt(r.n) + " decided papers, 2024–2026"; }
    });
    drawAreasNow();
  }
  function drawAreasNow() {
    if (!P) return;
    var rate = state.rate, by = new Map();
    P.rows.forEach(function (o) {
      if (!o.area || isNaN(o.mean)) return;
      var a = by.get(o.area); if (!a) by.set(o.area, a = { area: o.area, n: 0, acc: 0, sum: 0 });
      a.n++; a.sum += o.mean; a.acc += model.forecast(o.r, rate).p;
    });
    var rows = Array.from(by.values()).filter(function (a) { return a.n >= 200; }).map(function (a) { a.share = a.acc / a.n; a.mean = a.sum / a.n; return a; })
      .sort(function (a, b) { return b.share - a.share; });
    var mx = d3.max(rows, function (r) { return r.share; });
    rowsChart("arNow", rows, {
      x: d3.scaleLinear().domain([0, Math.min(1, mx * 1.1)]), ticks: d3.ticks(0, Math.min(1, mx * 1.1), 4), ref: -1, fmt: d3.format(".0%"),
      draw: function (g, r, x, cy) {
        g.append("path").attr("d", barPath(0, cy - 6, x(r.share), 12, 4)).attr("fill", css("--s1"));
        g.append("text").attr("x", x(r.share) + 6).attr("y", cy).attr("dy", "0.32em").attr("class", "num").text(pct(r.share));
      },
      tip: function (r) { return "<b>" + esc(r.area) + "</b><br>" + fmtInt(r.n) + " active papers · mean score " + r.mean.toFixed(2) + "<br>Expected accepted: " + fmtInt(Math.round(r.acc)) + " (" + pct(r.share) + ")"; }
    });
  }

  /* ------------------------------------------------------------------ header + method */
  function renderStats() {
    var s = D.meta.summary.find(function (x) { return x.year === D.meta.current; });
    var y27 = D.rebuttal.years[String(D.meta.current)];
    var items = [
      ["Submissions", fmtInt(s.N)], ["Still in the running", fmtInt(s.active)], ["Withdrawn or desk-rejected", fmtInt(s.withdrawn + s.desk)],
      ["Reviews", fmtInt(s.reviews)], ["Reviews raised in the rebuttal", pct(y27.up)]
    ];
    $("stats").innerHTML = items.map(function (it) { return '<div class="stat"><div class="label">' + it[0] + '</div><div class="value">' + it[1] + "</div></div>"; }).join("");
    $("genTime").textContent = "Data last built " + D.meta.generated + ". ICLR 2027 scores as of that date; day-one scores from the " + D.meta.first_snapshot + " snapshot.";
    $("betaV").textContent = D.history.backtest.beta;
  }

  function renderRate() {
    var r = state.rate;
    $("ratev").textContent = pct(r, 1);
    $("ratec").textContent = "≈ " + fmtInt(Math.round(r * D.model.n_sub)) + " papers";
  }

  function rerenderAll() { Object.keys(charts).forEach(function (k) { try { charts[k](); } catch (e) { console.error(k, e); } }); }

  /* ------------------------------------------------------------------ boot */
  bindSearch();
  Promise.all(["meta", "model", "history", "rebuttal", "areas"].map(load)).then(function (res) {
    D.meta = res[0]; D.model = res[1]; D.history = res[2]; D.rebuttal = res[3]; D.areas = res[4];
    model = new PF.Model(D.model);
    state.rate = D.model.default_rate;
    $("rate").value = state.rate;
    renderRate(); renderStats();
    var sel = $("yearSel");
    Object.keys(D.history.curves).sort().reverse().forEach(function (y) { var o = document.createElement("option"); o.value = y; o.textContent = "ICLR " + y; sel.appendChild(o); });
    sel.value = "2025";
    sel.addEventListener("change", function () { charts.curveChart(); });
    charts.tlChart = drawTimeline; charts.posChart = drawPosition; charts.mxChart = drawMatrix;
    charts.curveChart = drawCurves; charts.aucChart = drawAUC; charts.relChart = drawReliability; charts.brChart = drawBrier;
    charts.roChart = drawRosetta; charts.grChart = drawGrowth; charts.arPast = drawAreas;
    rerenderAll();
    $("rate").addEventListener("input", function () {
      state.rate = +$("rate").value; renderRate(); renderPaper();
      charts.fieldChart && charts.fieldChart(); drawGrowth(); drawAreasNow();
    });
    return load("papers");
  }).then(function (raw) {
    P = prepPapers(raw);
    $("loadstate").textContent = fmtInt(P.rows.length) + " active papers loaded.";
    charts.fieldChart = drawField;
    drawField(); drawAreasNow();
    var h = decodeURIComponent(location.hash.slice(1));
    if (/^\d+$/.test(h) && P.byNum.get(h)) pick(P.byNum.get(h));
    else if (/^manual=[1-4]{1,6}$/.test(h)) startManual(h.slice(7).split("").map(Number));
  }).catch(function (e) {
    console.error(e);
    $("loadstate").textContent = "Could not load the data: " + e.message;
  });

  var rt;
  window.addEventListener("resize", function () { clearTimeout(rt); rt = setTimeout(rerenderAll, 150); });

  // highlight the section in view
  var links = Array.from(document.querySelectorAll("nav.toc a"));
  var io = new IntersectionObserver(function (ents) {
    ents.forEach(function (e) {
      if (e.isIntersecting) links.forEach(function (a) { a.classList.toggle("on", a.getAttribute("href") === "#" + e.target.id); });
    });
  }, { rootMargin: "-45% 0px -50% 0px" });
  document.querySelectorAll("section.block").forEach(function (s) { io.observe(s); });
})();
