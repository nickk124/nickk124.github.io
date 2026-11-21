/* ICLR 2027 acceptance forecast: page logic and interactive charts (ECharts + KaTeX). */
(function () {
  "use strict";

  var D = {}, model = null, P = null;
  var state = { paper: null, edit: null };
  var charts = {};
  var $ = function (id) { return document.getElementById(id); };
  var LEVEL = { 1: "strong reject", 2: "weak reject", 3: "weak accept", 4: "strong accept" };
  var FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  /* ------------------------------------------------------------------ helpers */
  function C(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
  function fmt(n) { return Math.round(n).toLocaleString("en-US"); }
  function pct(p, d) {
    if (p == null || isNaN(p)) return "–";
    if (p < 0.005) return "<1%";
    if (p > 0.995) return ">99%";
    return (100 * p).toFixed(d || 0) + "%";
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function mean(a) { var r = a.filter(function (x) { return x != null; }); return r.length ? r.reduce(function (s, x) { return s + x; }, 0) / r.length : NaN; }
  function m2(x) { return (Math.round(x * 100) / 100).toFixed(2); }
  function combo(r) { return r.filter(function (x) { return x != null; }).slice().sort(function (a, b) { return b - a; }); }
  function comboKey(r) { return combo(r).join(""); }
  function comboLabel(k) { return String(k).split("").join(", "); }
  function load(name) {
    return fetch("data/" + name + ".json", { cache: "no-cache" }).then(function (r) {
      if (!r.ok) throw new Error(name + ": HTTP " + r.status);
      return r.json();
    });
  }
  function tex(s) { return katex.renderToString(s, { displayMode: true, throwOnError: false }); }
  function texNum(s) { return String(s).replace(/,/g, "{,}"); }
  function pctAxis(v) { return Math.round(v * 100) + "%"; }

  /* ------------------------------------------------------------------ chart styling */
  function chart(id) {
    if (!charts[id]) charts[id] = echarts.init($(id), null, { renderer: "canvas" });
    return charts[id];
  }
  function axis(name, extra) {
    return Object.assign({
      name: name, nameLocation: "middle", nameGap: 34,
      nameTextStyle: { color: C("--ink-2"), fontSize: 13, fontFamily: FONT },
      axisLine: { lineStyle: { color: C("--line-2") } }, axisTick: { lineStyle: { color: C("--line-2") } },
      axisLabel: { color: C("--ink-3"), fontSize: 12, fontFamily: FONT },
      splitLine: { lineStyle: { color: C("--line") } }
    }, extra || {});
  }
  function yAx(name, extra) {
    return axis(name, Object.assign({ nameLocation: "end", nameGap: 14,
      nameTextStyle: { color: C("--ink-2"), fontSize: 13, fontFamily: FONT, align: "left", padding: [0, 0, 0, -48] } }, extra || {}));
  }
  // Shaded band between lower and upper values, drawn as one polygon. pts: [[x, lo, hi], ...]
  function bandSeries(name, pts) {
    return { name: name, type: "custom", silent: true, z: 1, data: [0], renderItem: function (params, api) {
      var up = pts.map(function (d) { return api.coord([d[0], d[2]]); }), dn = pts.slice().reverse().map(function (d) { return api.coord([d[0], d[1]]); });
      return { type: "polygon", shape: { points: up.concat(dn) }, style: { fill: C("--blue"), opacity: 0.14 } };
    } };
  }
  function lab(formatter) { return { color: C("--ink-3"), fontSize: 12, fontFamily: FONT, formatter: formatter }; }
  function tip(extra) {
    return Object.assign({
      backgroundColor: C("--page"), borderColor: C("--line-2"), borderWidth: 1, padding: [8, 10],
      textStyle: { color: C("--ink"), fontSize: 13, fontFamily: FONT },
      extraCssText: "box-shadow:0 6px 20px rgba(0,0,0,.14);border-radius:8px;max-width:320px;white-space:normal;"
    }, extra || {});
  }
  function tools(features) {
    return { show: !narrow(), right: 4, top: 0, itemSize: 16, itemGap: 10, iconStyle: { borderColor: C("--ink-3") },
      emphasis: { iconStyle: { borderColor: C("--blue") } }, feature: features };
  }
  function narrow() { return window.innerWidth < 640; }
  function title(text, sub) {
    var w = Math.min(640, window.innerWidth - (narrow() ? 70 : 150));
    return { text: text, subtext: sub || "", left: 0, top: 0, itemGap: 4,
      textStyle: { color: C("--ink"), fontSize: narrow() ? 14 : 15, fontWeight: 650, fontFamily: FONT, width: w, overflow: "break" },
      subtextStyle: { color: C("--ink-3"), fontSize: 12.5, fontFamily: FONT, width: w, overflow: "break" } };
  }
  function baseOpt() { return { textStyle: { fontFamily: FONT }, animationDuration: 500, animationDurationUpdate: 450 }; }

  /* ------------------------------------------------------------------ papers */
  function decode(s) { return s.split("").map(function (c) { return c === "-" ? null : +c; }); }
  function prepPapers(raw) {
    var idx = {};
    raw.columns.forEach(function (c, i) { idx[c] = i; });
    var rows = raw.rows.map(function (r) {
      var o = { forum: r[idx.forum], number: r[idx.number], title: r[idx.title], area: raw.areas[r[idx.area]] || "",
        r: decode(r[idx.r]), r0: decode(r[idx.r0]), conf: decode(r[idx.conf]), snd: decode(r[idx.snd]),
        pres: decode(r[idx.pres]), inf: decode(r[idx.inf]) };
      o.mean = mean(o.r); o.lt = o.title.toLowerCase();
      return o;
    });
    var means = rows.map(function (o) { return o.mean; }).filter(function (m) { return !isNaN(m); }).sort(function (a, b) { return a - b; });
    var groups = new Map();
    rows.forEach(function (o) {
      if (isNaN(o.mean)) return;
      var k = comboKey(o.r), g = groups.get(k);
      if (!g) groups.set(k, g = { key: k, r: combo(o.r), mean: o.mean, n: 0 });
      g.n++;
    });
    return { rows: rows, means: means, groups: Array.from(groups.values()),
      byNum: new Map(rows.map(function (o) { return [String(o.number), o]; })),
      byForum: new Map(rows.map(function (o) { return [o.forum, o]; })) };
  }
  function bisect(a, x) { var lo = 0, hi = a.length; while (lo < hi) { var m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; }
  function rankOf(m) {
    var a = P.means, n = a.length, lo = bisect(a, m - 1e-9), hi = bisect(a, m + 1e-9);
    return { n: n, best: n - hi + 1, worst: n - lo, eq: hi - lo };
  }

  /* ------------------------------------------------------------------ search */
  var sugg = [], on = -1;
  function search(q) {
    q = q.trim();
    if (!P || !q) return [];
    var out = [];
    if (/^#?\d+$/.test(q)) {
      var num = q.replace("#", ""), ex = P.byNum.get(num);
      if (ex) out.push(ex);
      for (var i = 0; i < P.rows.length && out.length < 8; i++) if (P.rows[i] !== ex && String(P.rows[i].number).indexOf(num) === 0) out.push(P.rows[i]);
      return out;
    }
    if (P.byForum.get(q)) return [P.byForum.get(q)];
    var t = q.toLowerCase().split(/\s+/).filter(Boolean);
    for (var j = 0; j < P.rows.length && out.length < 8; j++) {
      var s = P.rows[j].lt, ok = true;
      for (var k = 0; k < t.length; k++) if (s.indexOf(t[k]) < 0) { ok = false; break; }
      if (ok) out.push(P.rows[j]);
    }
    return out;
  }
  function renderSuggest() {
    var box = $("suggest");
    box.hidden = !sugg.length;
    box.innerHTML = sugg.map(function (o, i) {
      return '<button role="option" data-i="' + i + '" class="' + (i === on ? "on" : "") + '"><span class="sn num">#' + o.number + "</span>" + esc(o.title) +
        '<span class="ss num">' + combo(o.r).join(" ") + "</span></button>";
    }).join("");
  }
  function bindSearch() {
    var q = $("q");
    q.addEventListener("input", function () { sugg = search(q.value); on = sugg.length ? 0 : -1; renderSuggest(); });
    q.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") { on = Math.min(sugg.length - 1, on + 1); renderSuggest(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { on = Math.max(0, on - 1); renderSuggest(); e.preventDefault(); }
      else if (e.key === "Enter" && on >= 0) { pick(sugg[on]); e.preventDefault(); }
      else if (e.key === "Escape") { sugg = []; renderSuggest(); }
    });
    $("suggest").addEventListener("mousedown", function (e) { var b = e.target.closest("button"); if (b) { pick(sugg[+b.dataset.i]); e.preventDefault(); } });
    q.addEventListener("blur", function () { setTimeout(function () { sugg = []; renderSuggest(); }, 150); });
    $("manual").addEventListener("click", function () { setManual([2, 3, 3]); });
  }
  function pick(o) {
    if (!o) return;
    state.paper = o; state.edit = o.r.slice();
    $("q").value = "#" + o.number + "  " + o.title;
    sugg = []; renderSuggest();
    history.replaceState(null, "", "#" + o.number);
    update();
  }
  function setManual(r) {
    state.paper = null; state.edit = r.slice();
    $("q").value = "";
    history.replaceState(null, "", "#scores=" + r.join(""));
    update();
  }
  function clearSel() {
    state.paper = null; state.edit = null; $("q").value = "";
    history.replaceState(null, "", location.pathname);
    update();
  }
  function update() { renderCard(); drawHero(); drawFlow(); }

  /* ------------------------------------------------------------------ paper card */
  function renderCard() {
    var o = state.paper, r = state.edit, box = $("result");
    if (!r) { box.hidden = true; box.innerHTML = ""; return; }
    var f = model.forecast(r);
    if (!f) { box.hidden = true; return; }
    box.hidden = false;
    var base = o ? model.forecast(o.r) : null;
    var edited = o && r.some(function (v, i) { return v !== o.r[i]; });
    var rk = rankOf(f.f.mean);
    var h = '<div class="top"><div>';
    if (o) h += '<div class="ptitle">' + esc(o.title) + '</div><div class="small">#' + o.number + " · " + esc(o.area || "no area") +
      ' · <a href="https://openreview.net/forum?id=' + encodeURIComponent(o.forum) + '" target="_blank" rel="noopener">OpenReview</a></div>';
    else h += '<div class="ptitle">Scores entered by hand</div>';
    h += '<div class="actions small"><button class="link" id="clearSel">Clear</button></div>';
    h += '<div class="big num">' + pct(f.p) + (edited ? "<small>with changed scores (actual " + pct(base.p) + ")</small>" : "") + "</div>";
    h += "<p>Chance of acceptance. 80% interval: <b class=\"num\">" + pct(f.lo) + "–" + pct(f.hi) + "</b>.</p>";
    var po = model.tier(r, "oral"), ps = model.tier(r, "spotlight_or_oral");
    if (po != null) h += '<p class="num"><b>Oral:</b> ' + pct(f.p * po, 1) + ' <span class="small">(' + pct(po, 1) + ' if accepted)</span><br><b>Spotlight or oral:</b> ' + pct(f.p * ps, 1) +
      ' <span class="small">(' + pct(ps, 1) + " if accepted), if ICLR 2027 has spotlights</span></p>";
    h += det('<p class="cap">The interval covers uncertainty in how many papers ICLR will accept and in how closely decisions will follow scores.</p>' + eqForecast(f) + (po != null ? eqTier(f, po) : ""));
    h += "</div><div>";
    h += '<div class="small">Scores' + (o ? " (orange underline: initial review score)" : "") + ". Click a number to change a score.</div><div class=\"reviews\">";
    r.forEach(function (v, i) {
      var v0 = o ? o.r0[i] : null;
      h += '<div class="rv"><div class="lbl">Review ' + (i + 1) + (v ? ": " + LEVEL[v] : "") + "</div>";
      h += '<div class="seg" role="group" aria-label="Score for review ' + (i + 1) + '">' + [1, 2, 3, 4].map(function (l) {
        return '<button data-i="' + i + '" data-l="' + l + '" class="' + (v === l ? "on " : "") + (o && v0 === l && v0 !== o.r[i] ? "was" : "") + '" aria-pressed="' + (v === l) + '">' + l + "</button>";
      }).join("") + "</div>";
      if (o) h += '<div class="sub num">conf ' + (o.conf[i] || "–") + " · sound " + (o.snd[i] || "–") + " · pres " + (o.pres[i] || "–") + " · inform " + (o.inf[i] || "–") + "</div>";
      h += "</div>";
    });
    h += "</div>";
    if (!o) h += '<div class="actions small"><button class="link" id="addRev">Add a review</button>' + (r.length > 1 ? '<button class="link" id="delRev">Remove a review</button>' : "") + "</div>";
    if (edited) h += '<div class="actions small"><button class="link" id="reset">Back to the real scores</button></div>';
    h += '<ul class="facts">';
    h += "<li><b>Rank " + (rk.best === rk.worst ? fmt(rk.best) : fmt(rk.best) + "–" + fmt(rk.worst)) + "</b> of " + fmt(rk.n) + " active papers by mean score (" + m2(f.f.mean) + "). " + fmt(rk.eq) + " papers have this mean." + det(eqRank(f)) + "</li>";
    if (o && o.r0.some(function (v) { return v != null; })) {
      var f0 = model.forecast(o.r0), m0 = mean(o.r0);
      h += "<li><b>Rebuttal:</b> mean " + m2(m0) + " in the initial reviews, " + m2(o.mean) + " after the rebuttal. With the initial scores the forecast would be " + pct(f0.p) + ".</li>";
      var pc = peer(o);
      if (pc) h += "<li><b>Papers whose initial scores were " + comboLabel(pc.key) + ":</b> " + fmt(pc.n) + ". " + pct(pc.up) + " ended with a higher mean and " + pct(pc.same) + " were unchanged. " +
        (pc.above < 0.005 ? "None" : pct(pc.above)) + " ended above this paper.</li>";
    }
    var initial = o && o.r0.some(function (v) { return v != null; }) ? o.r0 : r;
    h += '<li><b>During a rebuttal:</b> chance that at least one of ' + (o ? "this paper's initial scores" : "these scores") + ' rises within the next 24 hours: <b class="num" id="riseP"></b>' +
      '<label class="slider-label" for="riseSlider">Days before the rebuttal deadline: <b class="num" id="riseDl">1</b></label>' +
      '<div class="slider-row"><span>0 (deadline day)</span><input type="range" id="riseSlider" min="0" max="14" step="1" value="1"><span>14</span></div>' + det('<div class="cap" id="riseDetail"></div><div class="cap">Tested across years (trained on 2025, tested on 2027 and the reverse), this model was no more accurate than the average daily rate, because the timing of raises differed between years. Treat it as a rough guide.</div>') + "</li>";
    var ar = o && D.areas.past.find(function (a) { return a.area === o.area; });
    if (ar) h += "<li><b>Area:</b> in 2024–2026, papers in " + esc(ar.area) + " had " + Math.exp(ar.effect).toFixed(2) + " times the odds of acceptance of papers with the same scores in other areas (90% interval " +
      Math.exp(ar.lo).toFixed(2) + "–" + Math.exp(ar.hi).toFixed(2) + "). The forecast does not use this.</li>";
    h += "</ul></div></div>";
    h += '<div class="chart" id="spread" style="height:300px;margin-top:14px"></div>' + det(eqRegression());
    box.innerHTML = h;
    box.querySelectorAll(".seg button").forEach(function (b) {
      b.addEventListener("click", function () {
        state.edit[+b.dataset.i] = +b.dataset.l;
        if (!state.paper) history.replaceState(null, "", "#scores=" + state.edit.join(""));
        update();
      });
    });
    var x;
    if ((x = $("clearSel"))) x.addEventListener("click", clearSel);
    if ((x = $("addRev"))) x.addEventListener("click", function () { if (state.edit.length < 6) state.edit.push(2); update(); });
    if ((x = $("delRev"))) x.addEventListener("click", function () { state.edit.pop(); update(); });
    if ((x = $("reset"))) x.addEventListener("click", function () { state.edit = state.paper.r.slice(); update(); });
    drawSpread(f);
    var sl = $("riseSlider");
    function upd() {
      var dl = +sl.value, hs = hazards(initial, dl);
      $("riseDl").textContent = dl; $("riseP").textContent = pct(riseAny(hs), 1);
      $("riseDetail").textContent = hs.map(function (d) { return "score " + d.v + " (" + (d.pos === "with" ? "in line" : d.pos) + "): " + pct(d.h, 1); }).join(" · ");
    }
    sl.addEventListener("input", upd); upd();
  }

  /* ------------------------------------------------------------------ forecast under each past year's model */
  function drawSpread(f) {
    if (charts.spread) { charts.spread.dispose(); delete charts.spread; }
    var ch = chart("spread"), T = f.trend, last = T.line[T.line.length - 1];
    ch.setOption(Object.assign(baseOpt(), {
      title: title("Forecast from each past year's regression, and the trend to 2027", "Blue dots: one regression per year (bar: lowest to highest acceptance rate). Dashed: trend. Shaded: 80% prediction band. Black: the 2027 forecast."),
      grid: { left: 60, right: 24, top: narrow() ? 140 : 96, bottom: 52 },
      xAxis: axis("Year of ICLR data the regression was fit on", { type: "value", min: 2017, max: 2028, interval: 1, splitLine: { show: false },
        axisLabel: lab(function (v) { return v === 2017 || v === 2028 ? "" : v === 2027 ? (narrow() ? "2027" : "2027 forecast") : (narrow() && (v % 2 || v === 2026) ? "" : String(v)); }) }),
      yAxis: yAx("Forecast chance of acceptance at ICLR 2027", { type: "value", min: 0, max: 1, axisLabel: lab(pctAxis) }),
      tooltip: tip({ trigger: "item", formatter: function (p) {
        if (p.seriesName === "Past-year regressions") { var d = f.per[p.dataIndex]; return "<b>Regression fit on ICLR " + d.year + "</b><br>" + pct(d.p, 1) + " (" + pct(d.pmin, 1) + " to " + pct(d.pmax, 1) + " across the nine acceptance rates)"; }
        if (p.seriesName === "2027 forecast") return "<b>2027 forecast</b><br>" + pct(f.p, 1) + " (80% interval " + pct(f.lo) + "–" + pct(f.hi) + ")";
        return "";
      } }),
      series: [
        bandSeries("80% prediction band", T.line.map(function (d) { return [d.year, d.lo, d.hi]; })),
        { name: "Trend", type: "line", data: T.line.map(function (d) { return [d.year, d.p]; }), symbol: "none", silent: true, lineStyle: { color: C("--ink-3"), type: "dashed", width: 1.5 } },
        { name: "Range", type: "custom", silent: true, data: f.per.map(function (d) { return [d.year, d.pmin, d.pmax]; }), renderItem: function (params, api) {
          var a = api.coord([api.value(0), api.value(1)]), b = api.coord([api.value(0), api.value(2)]);
          return { type: "line", shape: { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, style: { stroke: C("--blue"), lineWidth: 3, opacity: 0.4, lineCap: "round" } };
        } },
        { name: "Past-year regressions", type: "scatter", data: f.per.map(function (d) { return [d.year, d.p]; }), symbolSize: 11, itemStyle: { color: C("--blue"), borderColor: C("--page"), borderWidth: 2 } },
        { name: "2027 forecast", type: "scatter", data: [[2027, f.p]], symbolSize: 15, z: 5, itemStyle: { color: C("--ink"), borderColor: C("--page"), borderWidth: 2 },
          label: { show: true, position: "left", distance: 10, formatter: pct(f.p), color: C("--ink"), fontSize: 13, fontWeight: 650, backgroundColor: C("--page"), padding: [2, 4] } },
        { name: "2027 interval", type: "custom", silent: true, data: [[2027, f.lo, f.hi]], renderItem: function (params, api) {
          var a = api.coord([2027, api.value(1)]), b = api.coord([2027, api.value(2)]), st = { stroke: C("--ink"), lineWidth: 2 };
          return { type: "group", children: [{ type: "line", shape: { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, style: st },
            { type: "line", shape: { x1: a[0] - 6, y1: a[1], x2: a[0] + 6, y2: a[1] }, style: st }, { type: "line", shape: { x1: b[0] - 6, y1: b[1], x2: b[0] + 6, y2: b[1] }, style: st }] };
        } }
      ]
    }), { notMerge: true });
  }

  function peer(o) {
    var key = combo(o.r0).join(""), dist = D.rebuttal.profiles[key];
    if (!dist) return null;
    var n = 0, above = 0, up = 0, same = 0, m0 = mean(o.r0);
    dist.forEach(function (d) {
      n += d[1];
      if (d[0] > o.mean + 0.01) above += d[1];
      if (d[0] > m0 + 0.01) up += d[1]; else if (Math.abs(d[0] - m0) <= 0.01) same += d[1];
    });
    return { key: key, n: n, above: above / n, up: up / n, same: same / n };
  }

  /* ------------------------------------------------------------------ figure 1: score combinations */
  var heroGroups = [];
  function drawHero() {
    if (!P) return;
    var ch = chart("hero");
    heroGroups = P.groups.filter(function (g) { return g.n >= 15; }).map(function (g) {
      var f = model.forecast(g.r);
      return { value: [g.mean, f.p, g.n], key: g.key, lo: f.lo, hi: f.hi, exp: g.n * f.p };
    });
    var maxN = Math.max.apply(null, heroGroups.map(function (g) { return g.value[2]; }));
    var cur = state.edit ? model.forecast(state.edit) : null, o = state.paper;
    var f0 = o && o.r0.some(function (v) { return v != null; }) ? model.forecast(o.r0) : null;
    var name = o ? (state.edit.some(function (v, i) { return v !== o.r[i]; }) ? "Changed scores" : "This paper") : "Your scores";
    var series = [
      { name: "Score combinations", type: "scatter", data: heroGroups, symbolSize: function (v) { return 6 + 50 * Math.sqrt(v[2] / maxN); },
        itemStyle: { color: C("--blue"), opacity: 0.42, borderColor: C("--page"), borderWidth: 1 },
        emphasis: { itemStyle: { opacity: 0.9, borderColor: C("--ink"), borderWidth: 1.5 } }, z: 2 }
    ];
    if (cur) series.push(
      { name: "80% interval", type: "custom", silent: true, z: 3, data: [[cur.f.mean, cur.lo, cur.hi]],
        renderItem: function (params, api) {
          var a = api.coord([api.value(0), api.value(1)]), b = api.coord([api.value(0), api.value(2)]), st = { stroke: C("--ink"), lineWidth: 2 };
          return { type: "group", children: [
            { type: "line", shape: { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, style: st },
            { type: "line", shape: { x1: a[0] - 6, y1: a[1], x2: a[0] + 6, y2: a[1] }, style: st },
            { type: "line", shape: { x1: b[0] - 6, y1: b[1], x2: b[0] + 6, y2: b[1] }, style: st }] };
        } },
      { name: "Selected", type: "scatter", data: [{ value: [cur.f.mean, cur.p], name: name }], symbolSize: 14, z: 5,
        itemStyle: { color: C("--ink"), borderColor: C("--page"), borderWidth: 2 },
        label: { show: true, position: "right", distance: 10, formatter: function (p) { return p.name + ": " + pct(p.value[1]); },
          color: C("--ink"), fontSize: 13, fontWeight: 650, backgroundColor: C("--page"), padding: [2, 4], borderRadius: 4 } });
    if (cur && f0 && Math.abs(f0.f.mean - o.mean) > 1e-6) {
      var now = model.forecast(o.r);
      series.push({ name: "Initial reviews", type: "scatter", data: [{ value: [f0.f.mean, f0.p], name: "Initial reviews" }], symbolSize: 12, z: 4,
        itemStyle: { color: C("--page"), borderColor: C("--orange"), borderWidth: 2.5 },
        label: { show: true, position: "left", distance: 8, formatter: function (p) { return "Initial reviews: " + pct(p.value[1]); }, color: C("--ink-2"), fontSize: 13, backgroundColor: C("--page"), padding: [2, 4] } });
      series.push({ name: "Rebuttal change", type: "lines", coordinateSystem: "cartesian2d", silent: true, z: 4,
        data: [{ coords: [[f0.f.mean, f0.p], [o.mean, now.p]] }],
        lineStyle: { color: C("--orange"), width: 2, type: "dashed", opacity: 0.9 }, symbol: ["none", "arrow"], symbolSize: 9 });
    }
    ch.setOption(Object.assign(baseOpt(), {
      title: title("Every combination of review scores in ICLR 2027", "Circle area: number of active papers with those scores. Height: their forecast."),
      grid: { left: 60, right: 24, top: 100, bottom: 58 },
      toolbox: tools({ dataZoom: { title: { zoom: "Box zoom", back: "Undo zoom" } }, brush: { type: ["rect", "clear"], title: { rect: "Select circles", clear: "Clear selection" } },
        restore: { title: "Reset" }, saveAsImage: { title: "Save PNG", pixelRatio: 2 } }),
      brush: { toolbox: ["rect", "clear"], xAxisIndex: 0, seriesIndex: 0, brushStyle: { color: "rgba(42,120,214,0.08)", borderColor: C("--blue") }, throttleType: "debounce", throttleDelay: 150 },
      dataZoom: [{ type: "inside", xAxisIndex: 0, filterMode: "none" }, { type: "inside", yAxisIndex: 0, filterMode: "none" }],
      xAxis: axis(narrow() ? "Mean review score (1 to 4)" : "Mean review score (1 strong reject, 2 weak reject, 3 weak accept, 4 strong accept)", { type: "value", min: 0.75, max: 4.25, interval: 0.25, splitLine: { show: false }, axisLabel: lab(function (v) { return Math.abs(v * 2 - Math.round(v * 2)) < 1e-9 && v >= 1 && v <= 4 ? v.toFixed(1) : ""; }) }),
      yAxis: yAx("Forecast chance of acceptance at ICLR 2027", { type: "value", min: 0, max: 1, axisLabel: lab(pctAxis) }),
      tooltip: tip({ trigger: "item", formatter: function (p) {
        if (p.seriesName === "Score combinations") {
          var d = p.data;
          return "<b>Scores " + comboLabel(d.key) + "</b> (mean " + m2(d.value[0]) + ")<br>" + fmt(d.value[2]) + " active papers<br>Forecast " + pct(d.value[1]) +
            " (80% interval " + pct(d.lo) + "–" + pct(d.hi) + ")<br>About " + fmt(d.exp) + " of them accepted<br><span style=\"color:" + C("--ink-3") + "\">Click to load these scores</span>";
        }
        if (p.seriesName === "Selected" || p.seriesName === "Initial reviews") return "<b>" + p.name + "</b>: " + pct(p.value[1]);
        return "";
      } }),
      series: series
    }), { notMerge: true });
    ch.off("click"); ch.off("brushSelected");
    ch.on("click", function (p) {
      if (p.seriesName !== "Score combinations") return;
      var r = String(p.data.key).split("").map(Number);
      if (state.paper && r.length === state.paper.r.length) { state.edit = r; update(); }
      else setManual(r);
    });
    ch.on("brushSelected", function (e) {
      var sel = e.batch && e.batch[0] && e.batch[0].selected[0], idx = sel ? sel.dataIndex : [];
      if (!idx.length) { $("heroSel").textContent = ""; return; }
      var n = 0, a = 0;
      idx.forEach(function (i) { n += heroGroups[i].value[2]; a += heroGroups[i].exp; });
      $("heroSel").textContent = "Selected: " + idx.length + " score combinations, " + fmt(n) + " papers, about " + fmt(a) + " expected to be accepted (" + pct(a / n) + ").";
    });
    $("heroCap").textContent = heroCaption();
  }
  function heroCaption() {
    var big = heroGroups.slice().sort(function (a, b) { return b.value[2] - a.value[2]; })[0];
    var mid = heroGroups.filter(function (g) { return g.value[1] > 0.2 && g.value[1] < 0.8; }).reduce(function (s, g) { return s + g.value[2]; }, 0);
    return "The most common scores are " + comboLabel(big.key) + " (" + fmt(big.value[2]) + " papers, forecast " + pct(big.value[1]) + "). " +
      fmt(mid) + " papers have a forecast between 20% and 80%. Combinations held by fewer than 15 papers are left out.";
  }

  /* ------------------------------------------------------------------ figure 2: rebuttal flow */
  function drawFlow() {
    if (!P) return;
    var ch = chart("flow");
    var links = new Map(), left = new Map(), right = new Map(), n = 0, up = 0, down = 0;
    P.rows.forEach(function (o) {
      if (o.r.length !== 3 || o.r0.some(function (v) { return v == null; }) || o.r.some(function (v) { return v == null; })) return;
      var a = m2(mean(o.r0)), b = m2(o.mean), k = a + ">" + b;
      links.set(k, (links.get(k) || 0) + 1);
      left.set(a, (left.get(a) || 0) + 1); right.set(b, (right.get(b) || 0) + 1);
      n++; if (+b > +a) up++; else if (+b < +a) down++;
    });
    var o = state.paper, mine = null;
    if (o && o.r.length === 3 && o.r0.every(function (v) { return v != null; })) mine = m2(mean(o.r0)) + ">" + m2(o.mean);
    function nodes(m, side, depth) {
      return Array.from(m.keys()).sort(function (a, b) { return b - a; }).map(function (k) {
        return { name: side + k, depth: depth, value: m.get(k), label: { show: m.get(k) >= 300, position: depth === 0 ? "left" : "right", distance: 6, overflow: "none", width: 80, align: depth === 0 ? "right" : "left" }, itemStyle: { color: echarts.color.lerp((k - 1) / 3, [C("--gray-bar"), C("--blue")]), borderColor: C("--page") } };
      });
    }
    var leftTot = {}; left.forEach(function (v, k) { leftTot[k] = v; });
    var linkData = Array.from(links.entries()).map(function (e) {
      var p = e[0].split(">"), dir = +p[1] > +p[0] ? 1 : +p[1] < +p[0] ? -1 : 0, isMine = e[0] === mine;
      return { source: "Initial " + p[0], target: "After " + p[1], value: e[1], a: p[0], b: p[1],
        lineStyle: { color: dir > 0 ? C("--blue") : dir < 0 ? C("--orange") : C("--gray-bar"), opacity: isMine ? 0.95 : (dir === 0 ? 0.35 : 0.5) } };
    });
    var top = linkData.filter(function (l) { return l.a !== l.b; }).sort(function (a, b) { return b.value - a.value; })[0];
    ch.setOption(Object.assign(baseOpt(), {
      title: title("Changes from initial mean review score to now", fmt(n) + " active papers with three reviews. Left: initial mean. Right: mean now. Blue: rose. Orange: fell. Grey: unchanged." + (mine ? " Darker band: the selected paper." : "")),
      tooltip: tip({ trigger: "item", formatter: function (p) {
        if (p.dataType === "edge") return "<b>" + p.data.a + " to " + p.data.b + "</b><br>" + fmt(p.data.value) + " papers, " + pct(p.data.value / leftTot[p.data.a], 1) + " of those with an initial mean of " + p.data.a;
        return "<b>" + p.name.replace("Initial ", "Initial reviews: ").replace("After ", "After the rebuttal: ") + "</b><br>" + fmt(p.value) + " papers";
      } }),
      graphic: [
        { type: "text", left: 8, top: narrow() ? 96 : 62, style: { text: "Initial mean review score", fill: C("--ink-2"), font: "13px " + FONT } },
        { type: "text", right: 8, top: narrow() ? 96 : 62, style: { text: "Mean review score now", fill: C("--ink-2"), font: "13px " + FONT, textAlign: "right" } }],
      series: [{ type: "sankey", left: 56, right: 56, top: narrow() ? 120 : 86, bottom: 8, nodeWidth: 16, nodeGap: 7, layoutIterations: 0, draggable: false,
        data: nodes(left, "Initial ", 0).concat(nodes(right, "After ", 1)), links: linkData, emphasis: { focus: "adjacency" },
        label: { color: C("--ink"), fontSize: 13, fontFamily: FONT, overflow: "none", formatter: function (p) { return p.name.replace("Initial ", "").replace("After ", ""); } },
        }]
    }), { notMerge: true });
    $("flowCap").textContent = pct(up / n) + " of these papers ended with a higher mean and " + pct(down / n, 1) + " with a lower one. The most common change was " +
      top.a + " to " + top.b + " (" + fmt(top.value) + " papers). Initial reviews are from the Nov 7, 2026 snapshot; the rebuttal closed on Nov 19. Each review is matched to the same reviewer on both dates.";
  }

  /* ------------------------------------------------------------------ equations shown under results */
  function det(inner) { return '<details class="more"><summary>Details and math</summary><div class="pop">' + inner + "</div></details>"; }
  function eqs(list, note) {
    return '<div class="eqs">' + list.map(tex).join("") + (note ? "<p>" + note + "</p>" : "") + "</div>";
  }
  function eqForecast(f) {
    var T = f.trend, bt = D.history.backtest.trend || [];
    var diff = bt.length ? Math.max.apply(null, bt.map(function (r) { return Math.abs(r.brier_trend - r.brier_mean); })) : null;
    return eqs(["P_y = \\frac{1}{9}\\sum_{j=1}^{9} \\sigma\\!\\big(a_y(r_j) + \\beta\\,\\mathbf{w}_y^{\\top}\\mathbf{z}\\big),\\qquad \\operatorname{logit} P_y = a + b\\,(y - \\bar y) + \\varepsilon_y",
      "P(\\text{accept}) = \\mathbb{E}\\big[\\sigma(T)\\big],\\quad T \\sim t_{" + (T.n - 2) + "}\\!\\left(\\hat a + \\hat b\\,(2027 - \\bar y),\\ s\\sqrt{1 + \\tfrac{1}{" + T.n + "} + \\tfrac{(2027-\\bar y)^2}{\\sum_y (y-\\bar y)^2}}\\right) = " + f.p.toFixed(3)],
      "P<sub>y</sub>: the forecast from the logistic regression fit on year y, averaged over nine equally likely acceptance rates r<sub>j</sub>. A straight line in year is fit through logit P<sub>y</sub> for 2018–2026 (slope " + T.b.toFixed(3) + " per year) and extended to 2027; the 80% interval is its prediction band. β = " + D.model.beta + "." +
      (diff != null ? " On 2022–2026, this trend and a plain average of the P<sub>y</sub> differed by at most " + diff.toFixed(3) + " in Brier score." : ""));
  }
  function eqRank(f) {
    var nm = ["mean", "min", "max"];
    return eqs([nm.map(function (k, i) {
      return "z_{\\text{" + k + "}} = \\Phi^{-1}\\!\\big(\\tfrac{" + texNum(fmt(f.f.ranks[i].mid)) + "}{" + texNum(fmt(f.f.ranks[i].n)) + "}\\big) = " + f.f.z[i].toFixed(2);
    }).join(",\\quad ")], "Each z is the rank of the paper's mean, lowest or highest score among " + fmt(D.model.n_reviewed) + " reviewed 2027 submissions (ties share the average rank), minus ½, over N, through the inverse normal CDF Φ<sup>−1</sup>.");
  }
  function eqTier(f, po) {
    return eqs(["P(\\text{oral}) = P(\\text{accept})\\,P(\\text{oral}\\mid\\text{accept}) = " + f.p.toFixed(3) + "\\times" + po.toFixed(3) + " = " + (f.p * po).toFixed(3),
      "P(\\text{oral}\\mid\\text{accept}) = \\tfrac{1}{9|Y|}\\textstyle\\sum_{y}\\sum_{k}\\sigma\\big(b_y(q_k) + \\mathbf{v}_y^{\\top}\\mathbf{z}\\big)"],
      "v<sub>y</sub>: a logistic regression among accepted papers of year y. q<sub>k</sub>: nine equally likely oral shares from a linear trend on 2018–2026 (median " + pct(D.model.tiers.oral.share_median, 1) + " of accepted papers). b<sub>y</sub> is set so the expected number of orals matches q<sub>k</sub>.");
  }
  function eqRegression() {
    return eqs(["P_y(\\text{accept}) = \\sigma\\!\\big(a_y + \\beta\\,(w_{y,1} z_{\\text{mean}} + w_{y,2} z_{\\text{min}} + w_{y,3} z_{\\text{max}})\\big),\\qquad \\tilde s = F_{2027}^{-1}\\big(\\hat F_y(s)\\big)"],
      "Before fitting, each past review s is moved to the 2027 scale: it keeps its rank among that year's reviews (F̂<sub>y</sub>) and takes the 2027 score at the same rank. Each paper keeps three reviews chosen at random.");
  }
  function renderGeneralEqs() {
    var R = D.model.rate, N = D.model.n_reviewed;
    $("heroEq").innerHTML = eqs(["\\sum_{i\\,\\in\\,\\text{active}} \\sigma\\!\\big(a_y(r_j) + \\beta\\,\\mathbf{w}_y^{\\top}\\mathbf{z}_i\\big) = r_j\\,N,\\qquad N = " + texNum(fmt(N))],
      "Each circle's height is the forecast for its scores. The intercepts a<sub>y</sub>(r<sub>j</sub>) are set so the " + fmt(D.model.n_active) + " active papers are expected to produce r<sub>j</sub>N acceptances.");
    $("rateEq").innerHTML = eqs([
      "\\log r_t = \\alpha + \\gamma\\,(t - \\bar t) + \\varepsilon_t,\\quad \\varepsilon_t \\sim \\mathcal{N}(0,\\sigma^2),\\qquad \\hat\\gamma = " + R.gamma.toFixed(4) + ",\\ s = " + R.s.toFixed(3) + ",\\ \\bar t = " + R.tbar,
      "\\log r_{2027} \\sim t_{" + R.df + "}\\!\\left(\\hat\\alpha + \\hat\\gamma\\,(2027 - \\bar t),\\ s\\sqrt{1 + \\tfrac{1}{" + R.n + "} + \\tfrac{(2027 - \\bar t)^2}{\\sum_t (t-\\bar t)^2}}\\right) = t_{" + R.df + "}(\\log " + R.median.toFixed(3) + ",\\ " + R.scale.toFixed(3) + ")"],
      "r<sub>t</sub>: share of reviewed submissions (submissions minus desk rejections) accepted in year t. Least-squares fit with the standard noninformative prior; the t distribution includes the uncertainty in the slope.") +
      '<details class="more"><summary>Error of this and simpler forecasts on 2019–2026</summary><table class="yrs num"><tr><th>Forecast of next year\'s rate</th><th>RMS error of log rate</th></tr>' +
      R.candidates.map(function (c) { return "<tr><td>" + esc(c.name) + "</td><td>" + c.rmse.toFixed(3) + "</td></tr>"; }).join("") +
      "</table><p>The trend's larger error comes mostly from 2022: a line fit on 2018–2021 pointed to 25%, and ICLR accepted 32%.</p></details>";
    $("curvesEq").innerHTML = eqs(["x_i = \\frac{\\#\\{k : \\bar s_k > \\bar s_i\\} + \\tfrac12\\,\\#\\{k \\ne i : \\bar s_k = \\bar s_i\\}}{N}"],
      "x<sub>i</sub>: share of that year's reviewed papers with a higher mean score s̄ than paper i (ties count half). Each line is the share accepted in 5-point bins of x.");
    $("calibEq").innerHTML = eqs(["\\text{Brier} = \\frac{1}{n}\\sum_{i=1}^{n} (p_i - y_i)^2"],
      "p<sub>i</sub>: forecast; y<sub>i</sub> = 1 if accepted. Each year was forecast with regressions and an acceptance-rate trend fit on earlier years only. β = " + D.model.beta + " was chosen by log-loss, leaving each scored year out.");
  }

  function drawRate() {
    var R = D.model.rate;
    var ch = chart("rateChart");
    ch.setOption(Object.assign(baseOpt(), {
      title: title("Share of reviewed submissions accepted", "Dots: actual. Dashed: fitted trend. Shaded: 80% prediction band for a new year. 2027: the nine rates used (orange)."),
      grid: { left: 58, right: 20, top: 92, bottom: 52 },
      xAxis: axis("ICLR year", { type: "value", min: 2017, max: 2028, interval: 1, splitLine: { show: false }, axisLabel: lab(function (v) { return v === 2017 || v === 2028 || (narrow() && v % 2 && v !== 2027) ? "" : String(v); }) }),
      yAxis: yAx("Accepted papers as a share of reviewed submissions", { type: "value", min: 0.2, max: 0.4, axisLabel: lab(pctAxis) }),
      tooltip: tip({ trigger: "item", formatter: function (p) {
        if (p.seriesName === "Actual") return "<b>ICLR " + p.value[0] + "</b><br>" + pct(p.value[1], 1) + " of reviewed submissions accepted";
        if (p.seriesName === "Rates used") return "<b>2027, one of nine equally likely rates</b><br>" + pct(p.value[1], 1) + " (" + fmt(p.value[1] * D.model.n_reviewed) + " papers)";
        if (p.seriesName === "Interval") return "<b>2027 forecast</b><br>Median " + pct(R.median, 1) + "<br>80% interval " + pct(R.q10, 1) + "–" + pct(R.q90, 1) + "<br>" + fmt(R.q10 * D.model.n_reviewed) + "–" + fmt(R.q90 * D.model.n_reviewed) + " papers";
        return "";
      } }),
      series: [
        bandSeries("80% prediction band", R.band.map(function (b) { return [b[0], b[2], b[3]]; })),
        { name: "Trend", type: "line", data: R.band.map(function (b) { return [b[0], b[1]]; }), symbol: "none", silent: true, lineStyle: { color: C("--ink-3"), width: 1.5, type: "dashed" } },
        { name: "Actual", type: "line", data: R.years.map(function (y, i) { return [y, R.rates[i]]; }), symbolSize: 9, lineStyle: { color: C("--blue"), width: 2 }, itemStyle: { color: C("--blue"), borderColor: C("--page"), borderWidth: 2 } },
        { name: "Interval", type: "custom", data: [[2027, R.q10, R.q90]], z: 3, renderItem: function (params, api) {
          var a = api.coord([2027, api.value(1)]), b = api.coord([2027, api.value(2)]);
          return { type: "rect", shape: { x: a[0] - 9, y: b[1], width: 18, height: a[1] - b[1], r: 4 }, style: { fill: C("--blue-soft") } };
        } },
        { name: "Rates used", type: "scatter", data: R.nodes.map(function (v) { return [2027, v]; }), symbolSize: 7, z: 4, itemStyle: { color: C("--orange"), borderColor: C("--page"), borderWidth: 1 } }
      ]
    }), { notMerge: true });
  }

  /* ------------------------------------------------------------------ 24-hour score rises */
  var POS_LABEL = { below: "review started below the other reviews", "with": "review started in line with the other reviews", above: "review started above the other reviews" };
  function posOf(v, others) {
    if (!others.length) return "with";
    var m = mean(others);
    return v < m - 0.25 ? "below" : v > m + 0.25 ? "above" : "with";
  }
  function hazards(scores, dl) {
    var H = D.rebuttal.hazard, zmap = H.years[String(D.meta.current)].zmap, r = scores.filter(function (x) { return x != null; });
    return r.map(function (v, i) {
      var others = r.filter(function (_, j) { return j !== i; }), pos = posOf(v, others);
      var x = [];
      for (var k = H.dl_min; k <= H.dl_max; k++) x.push(Math.min(Math.max(dl, H.dl_min), H.dl_max) === k ? 1 : 0);
      x.push(pos === "with" ? 1 : 0, pos === "above" ? 1 : 0, zmap[v.toFixed(1)] || 0, 0);
      var lin = H.intercept;
      x.forEach(function (xi, k) { lin += xi * H.coef[k]; });
      return { v: v, pos: pos, h: PF.sigmoid(lin) };
    });
  }
  function riseAny(hs) { return 1 - hs.reduce(function (p, d) { return p * (1 - d.h); }, 1); }
  function drawRise() {
    var H = D.rebuttal.hazard, ch = chart("riseChart");
    var cols = { below: C("--blue"), "with": C("--ink-3"), above: C("--orange") }, series = [];
    Object.keys(H.years).sort().reverse().forEach(function (Y) {
      ["below", "with", "above"].forEach(function (pos) {
        var data = H.years[Y].intervals.filter(function (iv) { return iv.by_pos[pos][0] > 200; }).map(function (iv) {
          var n = iv.by_pos[pos][0], k = iv.by_pos[pos][1];
          return [iv.days_left, 1 - Math.pow(1 - k / n, 1 / iv.gap), n, k, iv.date];
        });
        series.push({ name: "ICLR " + Y + ", " + POS_LABEL[pos], type: "line", data: data, symbolSize: 6, showSymbol: true,
          lineStyle: { color: cols[pos], width: Y === String(D.meta.current) ? 2.5 : 1.5, type: Y === String(D.meta.current) ? "solid" : "dashed" },
          itemStyle: { color: cols[pos] }, emphasis: { focus: "series" }, blur: { lineStyle: { opacity: 0.15 } } });
      });
    });
    ch.setOption(Object.assign(baseOpt(), {
      title: title("Share of reviews raised per day during the rebuttal", "Solid: ICLR 2027. Dashed: ICLR 2025. Color: where the review started compared with the paper's other reviews."),
      grid: { left: 60, right: 24, top: 96, bottom: 120 },
      legend: { bottom: 0, left: 0, right: 0, type: "plain", textStyle: { color: C("--ink-2"), fontSize: 12 }, itemWidth: 18, itemHeight: 4, itemGap: 12 },
      toolbox: tools({ dataZoom: { title: { zoom: "Box zoom", back: "Undo zoom" } }, restore: { title: "Reset" }, saveAsImage: { title: "Save PNG", pixelRatio: 2 } }),
      xAxis: axis("Days before the rebuttal deadline", { type: "value", inverse: true, axisLine: { onZero: false, lineStyle: { color: C("--line-2") } }, min: -2, max: 16, interval: 2, nameGap: 30, axisLabel: lab(function (v) { return v === 0 ? "deadline" : v < 0 ? "after" : v; }) }),
      yAxis: yAx("Share of reviews whose score was raised that day", { type: "value", min: 0, axisLine: { onZero: false, lineStyle: { color: C("--line-2") } }, position: "left", axisLabel: lab(function (v) { return (v * 100).toFixed(0) + "%"; }) }),
      tooltip: tip({ trigger: "item", formatter: function (p) {
        var d = p.data;
        return "<b>" + p.seriesName + "</b><br>" + (d[0] === 0 ? "Deadline day" : d[0] < 0 ? "After the deadline" : d[0] + " days before the deadline") + " (" + d[4] + ")<br>" + pct(d[1], 1) + " raised per day<br>" + fmt(d[3]) + " of " + fmt(d[2]) + " reviews";
      } }),
      series: series
    }), { notMerge: true });
    var cur = H.years[String(D.meta.current)].intervals, last = cur.filter(function (iv) { return iv.days_left === 1; })[0] || cur[cur.length - 2];
    var t = H.tests;
    $("riseCap").textContent = "In ICLR 2027, on the day before the deadline, " + pct(last.by_pos.below[1] / last.by_pos.below[0], 1) + " of reviews that started below the paper's other reviews were raised, against " +
      pct(last.by_pos.above[1] / last.by_pos.above[0], 1) + " of reviews that started above them. 2025 has two peaks because its deadline was extended from late November to Dec 2. A model trained on one year and tested on the other ranks daily raises with an AUC of " +
      t[0].auc.toFixed(2) + " (2025 to 2027) and " + t[1].auc.toFixed(2) + " (2027 to 2025), but its Brier score (" + t[0].brier.toFixed(4) + ") was no better than always predicting the average daily rate (" + t[0].base_brier.toFixed(4) + "). 2025 reviews have no reviewer ids in the snapshots, so they are matched day to day by their sub-scores.";
    $("riseEq").innerHTML = eqs(["h_i = \\sigma\\big(c + \\delta_{d} + \\theta_{\\text{pos}(i)} + \\lambda z_i + \\rho\\,\\mathbb{1}[\\text{already raised}]\\big),\\qquad P(\\text{a score rises within 24 h}) = 1 - \\prod_i (1 - h_i)"],
      "h<sub>i</sub>: chance review i is raised by the next day; d: days before the deadline; pos: below, in line with, or above the other reviews; z<sub>i</sub>: rank of the score among all initial reviews. A logistic regression on daily snapshots of ICLR 2025 and 2027.");
  }

  /* ------------------------------------------------------------------ other conferences */
  function venueRec() { return D.venues[+$("venueSel").value]; }
  function venueScores() {
    var V = venueRec(), lo = Math.min.apply(null, V.scale), hi = Math.max.apply(null, V.scale);
    return $("venueScores").value.split(/[\s,;]+/).map(Number).filter(function (x) { return !isNaN(x) && x >= lo && x <= hi && String(x) !== ""; });
  }
  function venueForecast(V, r) {
    var mean_ = mean(r), z = [PF.rankOf(V.z.mean, mean_).z, PF.rankOf(V.z.mn, Math.min.apply(null, r)).z, PF.rankOf(V.z.mx, Math.max.apply(null, r)).z];
    var out = { mean: mean_, below: PF.rankOf(V.z.mean, mean_).u };
    Object.keys(V.models).forEach(function (k) { var M = V.models[k]; out[k] = PF.sigmoid(M.b + M.w[0] * z[0] + M.w[1] * z[1] + M.w[2] * z[2]); });
    return out;
  }
  function drawVenue() {
    var V = venueRec(), r = venueScores(), ch = chart("venueChart");
    var lo = Math.min.apply(null, V.scale), hi = Math.max.apply(null, V.scale), name = V.venue + " " + V.year;
    $("venueScale").textContent = name + " scores run from " + lo + " to " + hi + ".";
    var fc = r.length ? venueForecast(V, r) : null;
    $("venueOut").innerHTML = fc ? "Mean " + m2(fc.mean) + ": higher than <b>" + pct(fc.below) + "</b> of accepted " + name + " papers. If accepted: <b>" +
      pct(fc.spotlight_or_oral, 1) + "</b> spotlight or oral" + (fc.oral != null ? ", <b>" + pct(fc.oral, 1) + "</b> oral" : " (" + name + " had no orals)") + "." : '<span class="small">Type your review scores to see where they fall.</span>';
    var x = V.bins.map(function (b) { return m2(b[0]) + "–" + m2(b[0] + 0.5); });
    var mine = fc ? V.bins.findIndex(function (b) { return fc.mean >= b[0] && fc.mean < b[0] + 0.5; }) : -1;
    var tiers = [["Poster", 1, C("--gray-bar")], ["Spotlight", 2, C("--blue")], ["Oral", 3, "#0d366b"]];
    ch.setOption(Object.assign(baseOpt(), {
      title: title("Accepted " + name + " papers by mean review score and tier", "Main track. Scores of rejected papers are not public, so this chart shows accepted papers only."),
      grid: { left: 60, right: 24, top: 96, bottom: 76 },
      legend: { bottom: 0, textStyle: { color: C("--ink-2"), fontSize: 12 } },
      xAxis: axis("Mean review score (" + name + " scale, " + lo + " to " + hi + ")", { type: "category", data: x, nameGap: 32, axisLabel: lab(function (v) { return v; }) }),
      yAxis: yAx("Number of accepted papers", { type: "value" }),
      tooltip: tip({ trigger: "axis", axisPointer: { type: "shadow" }, formatter: function (ps) {
        var i = ps[0].dataIndex, b = V.bins[i], n = b[1] + b[2] + b[3];
        return "<b>Mean score " + x[i] + "</b><br>" + fmt(n) + " accepted papers<br>Poster " + fmt(b[1]) + " (" + pct(b[1] / n) + ")<br>Spotlight " + fmt(b[2]) + " (" + pct(b[2] / n) + ")<br>Oral " + fmt(b[3]) + " (" + pct(b[3] / n) + ")";
      } }),
      series: tiers.map(function (t) {
        return { name: t[0], type: "bar", stack: "tiers", data: V.bins.map(function (b, i) { return { value: b[t[1]], itemStyle: { opacity: mine < 0 || i === mine ? 1 : 0.45 } }; }),
          itemStyle: { color: t[2] }, barMaxWidth: 34 };
      })
    }), { notMerge: true });
    var M = V.models.spotlight_or_oral, O = V.models.oral;
    $("venueCap").textContent = name + ": " + fmt(V.n) + " accepted main-track papers, " + fmt(V.counts.spotlight) + " spotlights and " + fmt(V.counts.oral) + " orals. " +
      (M.auc_next ? "Fit on " + V.year + " and tested on " + V.venue + " " + M.next_year + ", the spotlight-or-oral model had an AUC of " + M.auc_next.toFixed(2) + (O && O.auc_next ? " (orals: " + O.auc_next.toFixed(2) + ")" : "") + ". " : "This is the latest year, so there is no later year to test on. ") +
      "NeurIPS and ICML publish scores for accepted papers only, so the chance of acceptance itself cannot be estimated. CVPR, WACV and AAAI publish no review scores.";
    $("venueEq").innerHTML = eqs(["P(\\text{spotlight or oral}\\mid\\text{accepted}) = \\sigma\\!\\big(b + w_1 z_{\\text{mean}} + w_2 z_{\\text{min}} + w_3 z_{\\text{max}}\\big)"],
      "A logistic regression on that year's accepted papers; z: the normal score of each paper's rank among accepted papers by mean, lowest and highest score.");
  }
  function initVenues() {
    var sel = $("venueSel");
    D.venues.forEach(function (v, i) { var o = document.createElement("option"); o.value = i; o.textContent = v.venue + " " + v.year; sel.appendChild(o); });
    sel.value = String(D.venues.findIndex(function (v) { return v.venue === "NeurIPS" && v.year === 2025; }));
    sel.addEventListener("change", drawVenue);
    $("venueScores").addEventListener("input", drawVenue);
    drawVenue();
  }

  /* ------------------------------------------------------------------ figure 3: calibration */
  function drawCalib() {
    var B = D.history.backtest, ch = chart("calib");
    var maxN = Math.max.apply(null, B.bins.map(function (b) { return b.n; }));
    ch.setOption(Object.assign(baseOpt(), {
      title: title("Forecast vs. share accepted", "ICLR 2020–2026, each year forecast from earlier years only"),
      grid: { left: 58, right: 20, top: 92, bottom: 52 },
      xAxis: axis("Forecast chance of acceptance, made from earlier years only", { type: "value", min: 0, max: 1, axisLabel: lab(pctAxis) }),
      yAxis: yAx("Share of those papers actually accepted", { type: "value", min: 0, max: 1, axisLabel: lab(pctAxis) }),
      tooltip: tip({ trigger: "item", formatter: function (p) {
        if (p.seriesName !== "Groups of papers") return "";
        var b = p.data.b;
        return "<b>Forecast " + pct(b.lo) + "–" + pct(b.hi) + "</b><br>" + fmt(b.n) + " papers<br>Average forecast " + pct(b.pred, 1) + "<br>Accepted " + pct(b.obs, 1);
      } }),
      series: [
        { name: "Forecast = outcome", type: "line", data: [[0, 0], [1, 1]], symbol: "none", silent: true, lineStyle: { color: C("--line-2"), width: 1.5 } },
        { name: "Groups of papers", type: "scatter", data: B.bins.map(function (b) { return { value: [b.pred, b.obs], b: b }; }),
          symbolSize: function (v, p) { return 8 + 22 * Math.sqrt(p.data.b.n / maxN); },
          itemStyle: { color: C("--blue"), opacity: 0.85, borderColor: C("--page"), borderWidth: 1.5 } }
      ]
    }), { notMerge: true });
    var Y = B.years, avg = function (k) { return Y.reduce(function (s, r) { return s + r[k]; }, 0) / Y.length; };
    var b3 = B.bins.find(function (b) { return Math.abs(b.lo - 0.3) < 1e-9; }), b8 = B.bins.find(function (b) { return Math.abs(b.lo - 0.8) < 1e-9; });
    $("calibText").textContent = "Each year from 2020 to 2026 was forecast using only earlier years, including the acceptance-rate forecast. Of papers given 30–40%, " + pct(b3.obs) + " were accepted; of papers given 80–90%, " + pct(b8.obs) +
      ". The mean Brier score was " + avg("brier").toFixed(3) + ", against " + avg("base_brier").toFixed(3) + " for giving every paper its year's acceptance rate. 2026 was the hardest year (" + Y[Y.length - 1].brier.toFixed(3) + ").";
    $("calibTable").innerHTML = "<tr><th>Year</th><th>Rate forecast</th><th>Actual rate</th><th>AUC</th><th>Brier</th></tr>" + Y.map(function (r) {
      return "<tr><td>" + r.year + "</td><td>" + pct(r.rate_pred, 1) + "</td><td>" + pct(r.rate_true, 1) + "</td><td>" + r.auc.toFixed(3) + "</td><td>" + r.brier.toFixed(3) + "</td></tr>";
    }).join("");
  }

  /* ------------------------------------------------------------------ figure 4: acceptance by rank */
  function rebin(rows, w) {
    var out = [];
    for (var i = 0; i * w < 1 - 1e-9; i++) {
      var a = i * w, sel = rows.filter(function (r) { return r[0] >= a && r[0] < a + w; });
      var n = sel.reduce(function (s, r) { return s + r[2]; }, 0);
      if (n >= 15) out.push([+(a + w / 2).toFixed(3), sel.reduce(function (s, r) { return s + r[1] * r[2]; }, 0) / n, n]);
    }
    return out;
  }
  function band(y, a, b) {
    var rows = D.history.curves[y].filter(function (r) { return r[0] >= a && r[0] < b; }), n = rows.reduce(function (s, r) { return s + r[2]; }, 0);
    return rows.reduce(function (s, r) { return s + r[1] * r[2]; }, 0) / n;
  }
  function drawCurves() {
    var Cv = D.history.curves, ch = chart("curves"), years = Object.keys(Cv).sort();
    var ramp = function (i) { return echarts.color.lerp(0.2 + 0.8 * i / (years.length - 1), [C("--blue-soft"), C("--blue"), "#0d366b"]); };
    ch.setOption(Object.assign(baseOpt(), {
      title: title("Share of decided papers accepted, by rank within their year", "Rank by mean score among reviewed submissions. Darker blue: later years. 2026 in orange."),
      grid: { left: 60, right: 54, top: 96, bottom: 92 },
      legend: { bottom: 0, left: 0, right: 0, type: "plain", textStyle: { color: C("--ink-2"), fontSize: 12 }, itemWidth: 18, itemHeight: 4, itemGap: 12 },
      toolbox: tools({ dataZoom: { yAxisIndex: "none", title: { zoom: "Box zoom", back: "Undo zoom" } }, restore: { title: "Reset" }, saveAsImage: { title: "Save PNG", pixelRatio: 2 } }),
      dataZoom: [{ type: "inside", xAxisIndex: 0, filterMode: "none" }],
      xAxis: axis("Share of that year's reviewed papers with a higher mean review score", { type: "value", min: 0, max: 1, nameGap: 30, axisLabel: lab(pctAxis) }),
      yAxis: yAx("Share of decided papers that were accepted", { type: "value", min: 0, max: 1, axisLabel: lab(pctAxis) }),
      tooltip: tip({ trigger: "axis", axisPointer: { type: "line", lineStyle: { color: C("--ink-3") } }, formatter: function (ps) {
        if (!ps.length) return "";
        var x = ps[0].value[0];
        return "<b>Papers with " + Math.round((x - 0.025) * 100) + "–" + Math.round((x + 0.025) * 100) + "% ranked above them</b><br>" + ps.slice().sort(function (a, b) { return b.value[1] - a.value[1]; }).map(function (p) {
          return '<span style="display:inline-block;width:12px;height:4px;background:' + p.color + ';margin-right:6px;vertical-align:middle"></span>' + p.seriesName + ": " + pct(p.value[1]) + " accepted";
        }).join("<br>");
      } }),
      series: years.map(function (y, i) {
        var hl = y === "2025" || y === "2026", col = y === "2026" ? C("--orange") : ramp(i);
        return { name: y, type: "line", data: rebin(Cv[y], 0.05), smooth: 0.25, showSymbol: false, symbolSize: 7,
          lineStyle: { width: hl ? 3 : 1.6, color: col }, itemStyle: { color: col },
          emphasis: { focus: "series", lineStyle: { width: 4 } }, blur: { lineStyle: { opacity: 0.15 } },
          endLabel: { show: hl, formatter: y, color: C("--ink"), fontSize: 12 } };
      })
    }), { notMerge: true });
    $("curvesCap").textContent = "In 2025, " + pct(band("2025", 0, 0.1)) + " of papers in the top 10% were accepted, " + pct(band("2025", 0.3, 0.4)) + " of papers ranked 30–40%, and " + pct(band("2025", 0.5, 0.6)) +
      " of papers ranked 50–60%. 2026 had the shallowest curve: " + pct(band("2026", 0.1, 0.2)) + " at 10–20% and " + pct(band("2026", 0.5, 0.6)) +
      " at 50–60%. Its scale had no middle score (0, 2, 4, 6, 8, 10), and rebuttal score increases were reversed after the Nov 27, 2025 OpenReview security incident. Withdrawn papers count toward rank but not toward the share accepted.";
  }

  /* ------------------------------------------------------------------ text */
  function renderText() {
    var s = D.meta.summary.find(function (x) { return x.year === D.meta.current; }), R = D.model.rate, N = D.model.n_reviewed;
    var y27 = D.rebuttal.years[String(D.meta.current)];
    var stats = [["Submissions", fmt(s.N), fmt(s.withdrawn + s.desk) + " withdrawn or desk-rejected"], ["Still under review", fmt(s.active), "as of " + D.meta.generated.slice(0, 10)],
      ["Expected acceptances", fmt(R.median * N), "80% interval " + fmt(R.q10 * N) + "–" + fmt(R.q90 * N)], ["Reviews raised in the rebuttal", pct(y27.up), pct(y27.papers_up) + " of papers rose"]];
    $("stats").innerHTML = stats.map(function (x) { return '<div class="stat"><div class="k">' + x[0] + '</div><div class="v num">' + x[1] + '</div><div class="d">' + x[2] + "</div></div>"; }).join("");
    $("rateCap").textContent = "ICLR accepted " + pct(Math.min.apply(null, R.rates), 0) + "–" + pct(Math.max.apply(null, R.rates), 0) + " of reviewed submissions in 2018–2026. The trend line falls " + Math.abs(100 * (Math.exp(R.gamma) - 1)).toFixed(1) +
      "% a year in relative terms, which puts 2027 at " + pct(R.median, 1) + " (80% interval " + pct(R.q10, 1) + "–" + pct(R.q90, 1) + "), or " + fmt(R.median * N) + " of the " + fmt(N) + " reviewed submissions.";
    var aucs = D.history.backtest.years.map(function (r) { return r.auc; });
    $("limitsText").textContent = "The forecast uses only numeric scores. Area chairs also read the reviews and the discussion, which is why papers with identical scores get different decisions; in the backtests, scores alone separated accepted from rejected papers with an AUC of " +
      Math.min.apply(null, aucs).toFixed(2) + "–" + Math.max.apply(null, aucs).toFixed(2) + ". Reviewers can still change scores before decisions. ICLR 2026 is included even though its rebuttal increases were reversed, which makes it the least predictable year.";
    $("genTime").textContent = "Data built " + D.meta.generated + ".";
  }

  /* ------------------------------------------------------------------ theme */
  function redrawAll() {
    Object.keys(charts).forEach(function (k) { charts[k].dispose(); delete charts[k]; });
    if (!model) return;
    drawCalib(); drawCurves(); drawRate(); drawRise(); drawVenue();
    if (P) update();
  }
  (function () {
    var t = "light";
    try { t = localStorage.getItem("pf-theme") || "light"; } catch (e) { /* storage unavailable */ }
    document.documentElement.setAttribute("data-theme", t);
    $("theme").textContent = t === "dark" ? "Light mode" : "Dark mode";
    $("theme").addEventListener("click", function () {
      var nt = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", nt);
      $("theme").textContent = nt === "dark" ? "Light mode" : "Dark mode";
      try { localStorage.setItem("pf-theme", nt); } catch (e) { /* storage unavailable */ }
      redrawAll();
    });
  })();

  /* ------------------------------------------------------------------ detail windows */
  document.addEventListener("toggle", function (e) {
    var d = e.target;
    if (!d.classList || !d.classList.contains("more") || !d.open) return;
    document.querySelectorAll("details.more[open]").forEach(function (o) { if (o !== d && !o.contains(d)) o.open = false; });
    var pop = d.querySelector(":scope > .pop");
    if (!pop) return;
    pop.style.left = "0px";
    var r = pop.getBoundingClientRect(), over = r.right - (window.innerWidth - 16);
    if (over > 0) pop.style.left = -Math.min(over, d.getBoundingClientRect().left - 16) + "px";
  }, true);
  document.addEventListener("click", function (e) {
    document.querySelectorAll("details.more[open]").forEach(function (o) { if (!o.contains(e.target)) o.open = false; });
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") document.querySelectorAll("details.more[open]").forEach(function (o) { o.open = false; });
  });

  /* ------------------------------------------------------------------ boot */
  bindSearch();
  Promise.all(["meta", "model", "history", "rebuttal", "areas", "venues"].map(load)).then(function (res) {
    D.meta = res[0]; D.model = res[1]; D.history = res[2]; D.rebuttal = res[3]; D.areas = res[4]; D.venues = res[5];
    model = new PF.Model(D.model);
    renderText(); renderGeneralEqs(); drawCalib(); drawCurves(); drawRate(); drawRise(); initVenues();
    return load("papers");
  }).then(function (raw) {
    P = prepPapers(raw);
    $("loadstate").textContent = fmt(P.rows.length) + " papers loaded.";
    var h = decodeURIComponent(location.hash.slice(1));
    if (/^\d+$/.test(h) && P.byNum.get(h)) pick(P.byNum.get(h));
    else if (/^scores=[1-4]{1,6}$/.test(h)) setManual(h.slice(7).split("").map(Number));
    else update();
  }).catch(function (e) {
    console.error(e);
    $("loadstate").textContent = "Could not load the data: " + e.message;
  });
  var rt;
  window.addEventListener("resize", function () { clearTimeout(rt); rt = setTimeout(function () { Object.keys(charts).forEach(function (k) { charts[k].resize(); }); }, 120); });
})();
