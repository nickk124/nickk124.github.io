/* ICLR 2027 acceptance forecast: page logic and interactive charts (ECharts + KaTeX). */
(function () {
  "use strict";

  var D = {}, model = null, P = null;
  var state = { paper: null, edit: [3, 3, 2], example: true };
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
  function lab(formatter) { return { color: C("--ink-3"), fontSize: 12, fontFamily: FONT, formatter: formatter }; }
  function tip(extra) {
    return Object.assign({
      backgroundColor: C("--page"), borderColor: C("--line-2"), borderWidth: 1, padding: [8, 10],
      textStyle: { color: C("--ink"), fontSize: 13, fontFamily: FONT },
      extraCssText: "box-shadow:0 6px 20px rgba(0,0,0,.14);border-radius:8px;max-width:320px;white-space:normal;"
    }, extra || {});
  }
  function tools(features) {
    return { right: 4, top: 0, itemSize: 16, itemGap: 10, iconStyle: { borderColor: C("--ink-3") },
      emphasis: { iconStyle: { borderColor: C("--blue") } }, feature: features };
  }
  function title(text, sub) {
    return { text: text, subtext: sub || "", left: 0, top: 0, itemGap: 4, right: 120,
      textStyle: { color: C("--ink"), fontSize: 15, fontWeight: 650, fontFamily: FONT, width: 640, overflow: "break" },
      subtextStyle: { color: C("--ink-3"), fontSize: 13, fontFamily: FONT, width: 640, overflow: "break" } };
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
    $("manual").addEventListener("click", function () { setManual([3, 3, 2], false); });
    $("random").addEventListener("click", function () {
      if (!P) return;
      var c = P.rows.filter(function (o) { return o.r0.some(function (v, i) { return v != null && v !== o.r[i]; }); });
      pick(c[Math.floor(Math.random() * c.length)]);
    });
  }
  function pick(o) {
    if (!o) return;
    state.paper = o; state.edit = o.r.slice(); state.example = false;
    $("q").value = "#" + o.number + "  " + o.title;
    sugg = []; renderSuggest();
    history.replaceState(null, "", "#" + o.number);
    update();
  }
  function setManual(r, example) {
    state.paper = null; state.edit = r.slice(); state.example = !!example;
    if (!example) history.replaceState(null, "", "#scores=" + r.join(""));
    update();
  }
  function update() { renderCard(); drawHero(); drawFlow(); renderMath(); }

  /* ------------------------------------------------------------------ paper card */
  function renderCard() {
    var o = state.paper, r = state.edit, f = model.forecast(r);
    var box = $("result");
    if (!f) { box.innerHTML = ""; return; }
    var base = o ? model.forecast(o.r) : null;
    var edited = o && r.some(function (v, i) { return v !== o.r[i]; });
    var rk = rankOf(f.f.mean);
    var h = '<div class="top"><div>';
    if (o) h += '<div class="ptitle">' + esc(o.title) + '</div><div class="small">#' + o.number + " · " + esc(o.area || "no area") +
      ' · <a href="https://openreview.net/forum?id=' + encodeURIComponent(o.forum) + '" target="_blank" rel="noopener">OpenReview</a></div>';
    else h += '<div class="ptitle">' + (state.example ? "Example scores" : "Your scores") + '</div><div class="small">Search above to load a real paper.</div>';
    h += '<div class="big num">' + pct(f.p) + (edited ? "<small>with changed scores (actual " + pct(base.p) + ")</small>" : "") + "</div>";
    h += "<p>Chance of acceptance. 80% interval: <b class=\"num\">" + pct(f.lo) + "–" + pct(f.hi) + "</b>.</p>";
    var po = model.tier(r, "oral"), ps = model.tier(r, "spotlight_or_oral");
    if (po != null) h += '<p class="num"><b>Oral:</b> ' + pct(f.p * po, 1) + ' <span class="small">(' + pct(po, 1) + ' if accepted)</span><br><b>Spotlight or oral:</b> ' + pct(f.p * ps, 1) +
      ' <span class="small">(' + pct(ps, 1) + " if accepted), if ICLR 2027 has spotlights</span></p>";
    h += '<p class="small">The interval covers uncertainty in how many papers ICLR will accept and in how closely decisions will follow scores.</p>';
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
    h += "<li><b>Rank " + (rk.best === rk.worst ? fmt(rk.best) : fmt(rk.best) + "–" + fmt(rk.worst)) + "</b> of " + fmt(rk.n) + " active papers by mean score (" + m2(f.f.mean) + "). " + fmt(rk.eq) + " papers have this mean.</li>";
    if (o && o.r0.some(function (v) { return v != null; })) {
      var f0 = model.forecast(o.r0), m0 = mean(o.r0);
      h += "<li><b>Rebuttal:</b> mean " + m2(m0) + " in the initial reviews, " + m2(o.mean) + " after the rebuttal. With the initial scores the forecast would be " + pct(f0.p) + ".</li>";
      var pc = peer(o);
      if (pc) h += "<li><b>Papers whose initial scores were " + comboLabel(pc.key) + ":</b> " + fmt(pc.n) + ". " + pct(pc.up) + " ended with a higher mean and " + pct(pc.same) + " were unchanged. " +
        (pc.above < 0.005 ? "None" : pct(pc.above)) + " ended above this paper.</li>";
    }
    var ar = o && D.areas.past.find(function (a) { return a.area === o.area; });
    if (ar) h += "<li><b>Area:</b> in 2024–2026, papers in " + esc(ar.area) + " had " + Math.exp(ar.effect).toFixed(2) + " times the odds of acceptance of papers with the same scores in other areas (90% interval " +
      Math.exp(ar.lo).toFixed(2) + "–" + Math.exp(ar.hi).toFixed(2) + "). The forecast does not use this.</li>";
    h += "</ul></div></div>";
    h += '<div class="chart" id="spread" style="height:300px;margin-top:14px"></div>';
    box.innerHTML = h;
    box.querySelectorAll(".seg button").forEach(function (b) {
      b.addEventListener("click", function () {
        state.edit[+b.dataset.i] = +b.dataset.l; state.example = false;
        if (!state.paper) history.replaceState(null, "", "#scores=" + state.edit.join(""));
        update();
      });
    });
    var x;
    if ((x = $("addRev"))) x.addEventListener("click", function () { if (state.edit.length < 6) state.edit.push(2); update(); });
    if ((x = $("delRev"))) x.addEventListener("click", function () { state.edit.pop(); update(); });
    if ((x = $("reset"))) x.addEventListener("click", function () { state.edit = state.paper.r.slice(); update(); });
    drawSpread(f);
  }

  /* ------------------------------------------------------------------ forecast under each past year's model */
  function drawSpread(f) {
    if (charts.spread) { charts.spread.dispose(); delete charts.spread; }
    var ch = chart("spread");
    var rows = f.per.slice().reverse();
    var years = rows.map(function (d) { return "Fit on " + d.year; });
    ch.setOption(Object.assign(baseOpt(), {
      title: title("Forecast from each past year's regression", "Dot: that year's model, averaged over the nine acceptance rates. Line: lowest to highest rate. Shaded: 80% interval of all 81. Black line: the forecast (" + pct(f.p) + ")."),
      grid: { left: 92, right: 24, top: 66, bottom: 34 },
      xAxis: axis("", { type: "value", min: 0, max: 1, interval: 0.1, axisLabel: lab(pctAxis) }),
      yAxis: { type: "category", data: years, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: C("--ink-2"), fontSize: 12, fontFamily: FONT } },
      tooltip: tip({ trigger: "item", formatter: function (p) {
        var d = rows[p.dataIndex];
        if (!d) return "";
        return "<b>Regression fit on ICLR " + d.year + "</b><br>" + pct(d.p, 1) + " averaged over the nine rates<br>" + pct(d.pmin, 1) + " at the lowest rate, " + pct(d.pmax, 1) + " at the highest";
      } }),
      series: [
        { name: "Range", type: "custom", z: 2, data: rows.map(function (d, i) { return [d.pmin, d.pmax, i]; }),
          renderItem: function (params, api) {
            var a = api.coord([api.value(0), api.value(2)]), b = api.coord([api.value(1), api.value(2)]);
            return { type: "line", shape: { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, style: { stroke: C("--blue"), lineWidth: 3, opacity: 0.45, lineCap: "round" } };
          } },
        { name: "Year", type: "scatter", z: 3, data: rows.map(function (d, i) { return [d.p, i]; }), symbolSize: 13,
          itemStyle: { color: C("--blue"), borderColor: C("--page"), borderWidth: 2 },
          label: { show: true, position: "right", distance: 8, formatter: function (p) { return pct(p.value[0]); }, color: C("--ink-2"), fontSize: 12 },
          markArea: { silent: true, itemStyle: { color: C("--blue-soft"), opacity: 0.45 }, data: [[{ xAxis: f.lo }, { xAxis: f.hi }]] },
          markLine: { silent: true, symbol: "none", lineStyle: { color: C("--ink"), width: 2, type: "solid" }, label: { show: false }, data: [{ xAxis: f.p }] } }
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
    var cur = model.forecast(state.edit), o = state.paper;
    var f0 = o && o.r0.some(function (v) { return v != null; }) ? model.forecast(o.r0) : null;
    var name = o ? (state.edit.some(function (v, i) { return v !== o.r[i]; }) ? "Changed scores" : "This paper") : (state.example ? "Example" : "Your scores");
    var series = [
      { name: "Score combinations", type: "scatter", data: heroGroups, symbolSize: function (v) { return 6 + 50 * Math.sqrt(v[2] / maxN); },
        itemStyle: { color: C("--blue"), opacity: 0.42, borderColor: C("--page"), borderWidth: 1 },
        emphasis: { itemStyle: { opacity: 0.9, borderColor: C("--ink"), borderWidth: 1.5 } }, z: 2 },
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
          color: C("--ink"), fontSize: 13, fontWeight: 650, backgroundColor: C("--page"), padding: [2, 4], borderRadius: 4 } }
    ];
    if (f0 && Math.abs(f0.f.mean - o.mean) > 1e-6) {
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
      grid: { left: 60, right: 24, top: 78, bottom: 58 },
      toolbox: tools({ dataZoom: { title: { zoom: "Box zoom", back: "Undo zoom" } }, brush: { type: ["rect", "clear"], title: { rect: "Select circles", clear: "Clear selection" } },
        restore: { title: "Reset" }, saveAsImage: { title: "Save PNG", pixelRatio: 2 } }),
      brush: { toolbox: ["rect", "clear"], xAxisIndex: 0, seriesIndex: 0, brushStyle: { color: "rgba(42,120,214,0.08)", borderColor: C("--blue") }, throttleType: "debounce", throttleDelay: 150 },
      dataZoom: [{ type: "inside", xAxisIndex: 0, filterMode: "none" }, { type: "inside", yAxisIndex: 0, filterMode: "none" }],
      xAxis: axis("Mean review score (1 strong reject, 2 weak reject, 3 weak accept, 4 strong accept)", { type: "value", min: 0.75, max: 4.25, interval: 0.25, splitLine: { show: false }, axisLabel: lab(function (v) { return Math.abs(v * 2 - Math.round(v * 2)) < 1e-9 && v >= 1 && v <= 4 ? v.toFixed(1) : ""; }) }),
      yAxis: axis("Chance of acceptance", { type: "value", min: 0, max: 1, nameGap: 44, axisLabel: lab(pctAxis) }),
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
      else setManual(r, false);
    });
    ch.on("brushSelected", function (e) {
      var sel = e.batch && e.batch[0] && e.batch[0].selected[0], idx = sel ? sel.dataIndex : [];
      if (!idx.length) { $("heroCap").textContent = heroCaption(); return; }
      var n = 0, a = 0;
      idx.forEach(function (i) { n += heroGroups[i].value[2]; a += heroGroups[i].exp; });
      $("heroCap").textContent = "Selected: " + idx.length + " score combinations, " + fmt(n) + " papers, about " + fmt(a) + " expected to be accepted (" + pct(a / n) + ").";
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
        return { name: side + k, depth: depth, value: m.get(k), label: { position: depth === 0 ? "left" : "right", distance: 6, overflow: "none", width: 80, align: depth === 0 ? "right" : "left" }, itemStyle: { color: echarts.color.lerp((k - 1) / 3, [C("--gray-bar"), C("--blue")]), borderColor: C("--page") } };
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
      series: [{ type: "sankey", left: 56, right: 56, top: 72, bottom: 8, nodeWidth: 16, nodeGap: 7, layoutIterations: 0, draggable: false,
        data: nodes(left, "Initial ", 0).concat(nodes(right, "After ", 1)), links: linkData, emphasis: { focus: "adjacency" },
        label: { color: C("--ink"), fontSize: 13, fontFamily: FONT, overflow: "none", formatter: function (p) { return p.name.replace("Initial ", "").replace("After ", ""); } },
        }]
    }), { notMerge: true });
    $("flowCap").textContent = pct(up / n) + " of these papers ended with a higher mean and " + pct(down / n, 1) + " with a lower one. The most common change was " +
      top.a + " to " + top.b + " (" + fmt(top.value) + " papers). Initial reviews are from the Nov 7, 2026 snapshot; the rebuttal closed on Nov 19. Each review is matched to the same reviewer on both dates.";
  }

  /* ------------------------------------------------------------------ math */
  function renderMath() {
    var f = model.forecast(state.edit);
    if (!f) return;
    var R = D.model.rate, N = D.model.n_reviewed, nAct = D.model.n_active, beta = D.model.beta;
    var z = f.f.z, rk = f.f.ranks, names = ["mean", "min", "max"];
    var who = state.paper ? "paper #" + state.paper.number : "the scores " + state.edit.join(", ");
    var h = '<p class="small">Numbers below are for ' + who + ".</p>";
    h += '<div class="math"><h3>1. Rank the scores among 2027 submissions</h3>';
    h += "<p>All " + fmt(N) + " reviewed 2027 submissions are ranked three ways: by mean score, by lowest score and by highest score. Tied papers share the average rank. Each rank becomes a normal score:</p>";
    h += '<div class="eq">' + tex("z_k = \\Phi^{-1}\\!\\left(\\frac{\\operatorname{rank}_k - \\tfrac12}{N}\\right),\\quad k \\in \\{\\text{mean},\\text{min},\\text{max}\\},\\quad N = " + texNum(fmt(N))) + "</div>";
    h += '<div class="eq">' + tex(names.map(function (k, i) {
      return "z_{\\text{" + k + "}} = \\Phi^{-1}\\!\\left(\\tfrac{" + texNum(fmt(rk[i].mid)) + "}{" + texNum(fmt(rk[i].n)) + "}\\right) = " + z[i].toFixed(2);
    }).join(",\\quad ")) + "</div>";
    h += '<p class="small">Using ranks makes years with different rating scales comparable. ICLR used 1–10 until 2021, {1, 3, 5, 6, 8, 10} in 2022–2025, {0, 2, 4, 6, 8, 10} in 2026 and 1–4 in 2027.</p></div>';

    h += '<div class="math"><h3>2. Fit one logistic regression per past year</h3>';
    h += "<p>For each year y from 2018 to 2026, a logistic regression predicts accept or reject from the same three normal scores. Before fitting, past reviews are moved to the 2027 scale (each review keeps its rank among that year's reviews and takes the 2027 score at the same rank), and each paper keeps three reviews chosen at random, as in 2027.</p>";
    h += '<div class="eq">' + tex("\\tilde s = F_{2027}^{-1}\\big(\\hat F_y(s)\\big),\\qquad P_y(\\text{accept}) = \\sigma\\!\\big(a_y + \\beta\\,(w_{y,1} z_{\\text{mean}} + w_{y,2} z_{\\text{min}} + w_{y,3} z_{\\text{max}})\\big),\\qquad \\sigma(x) = \\tfrac{1}{1+e^{-x}}") + "</div>";
    h += "<p>β = " + beta + " shrinks all weights so the forecasts are not overconfident. It was chosen by log-loss on 2020–2026, with each year scored by a value chosen without it. The intercepts a<sub>y</sub> come from step 4.</p></div>";

    h += '<div class="math"><h3>3. Forecast how many papers ICLR 2027 will accept</h3>';
    h += "<p>Let r<sub>t</sub> be the share of reviewed submissions (submissions minus desk rejections) accepted in year t. The log rate for 2018–2026 is fit with a straight line in the year. With the standard noninformative prior, the forecast for 2027 is a Student-t distribution whose spread includes the uncertainty in the slope:</p>";
    h += '<div class="eq">' + tex("\\log r_t = \\alpha + \\gamma\\,(t - \\bar t) + \\varepsilon_t,\\quad \\varepsilon_t \\sim \\mathcal{N}(0, \\sigma^2),\\qquad \\hat\\gamma = " + R.gamma.toFixed(4) + "\\ \\text{per year},\\quad s = " + R.s.toFixed(3) + ",\\quad \\bar t = " + R.tbar) + "</div>";
    h += '<div class="eq">' + tex("\\log r_{2027} \\sim t_{" + R.df + "}\\!\\left(\\hat\\alpha + \\hat\\gamma\\,(2027 - \\bar t),\\ \\ s\\sqrt{1 + \\tfrac{1}{" + R.n + "} + \\tfrac{(2027 - \\bar t)^2}{\\sum_t (t - \\bar t)^2}}\\right) = t_{" + R.df + "}\\!\\left(\\log " + R.median.toFixed(3) + ",\\ " + R.scale.toFixed(3) + "\\right)") + "</div>";
    h += "<p>The fitted trend is " + (100 * (Math.exp(R.gamma) - 1)).toFixed(1) + "% a year in relative terms.</p>";
    h += "<p>Median " + pct(R.median, 1) + ", 80% interval " + pct(R.q10, 1) + "–" + pct(R.q90, 1) + ": about " + fmt(R.median * N) + " accepted papers (" + fmt(R.q10 * N) + "–" + fmt(R.q90 * N) +
      "). The distribution is represented by nine equally likely rates r<sub>1</sub>, …, r<sub>9</sub>. One-year-ahead errors on 2019–2026 for this and four simpler forecasts are below. The trend has the larger error, mostly from 2022: a line fit on 2018–2021 pointed to 25%, and ICLR accepted 32%. Its wider interval reflects that.</p>";
    h += '<table class="yrs num"><tr><th>Forecast of next year\'s rate</th><th>RMS error of log rate</th></tr>' + R.candidates.map(function (c) { return "<tr><td>" + esc(c.name) + "</td><td>" + c.rmse.toFixed(3) + "</td></tr>"; }).join("") + "</table>";
    h += '<div class="chart" id="rateChart" style="height:300px;margin-top:12px"></div></div>';

    h += '<div class="math"><h3>4. Set each intercept from the number of acceptances</h3>';
    h += "<p>For each year's regression and each rate r<sub>j</sub>, the intercept is chosen so that the " + fmt(nAct) + " active papers are expected to produce r<sub>j</sub>N acceptances:</p>";
    h += '<div class="eq">' + tex("\\sum_{i\\,\\in\\,\\text{active}} \\sigma\\!\\big(a_y(r_j) + \\beta\\,\\mathbf{w}_y^{\\top}\\mathbf{z}_i\\big) = r_j N") + "</div>";
    h += '<p class="small">Papers that will still withdraw are counted as active. Most have low scores and add little to the sum.</p></div>';

    h += '<div class="math"><h3>5. Average</h3>';
    h += '<div class="eq">' + tex("P(\\text{accept}) = \\frac{1}{81}\\sum_{y=2018}^{2026}\\ \\sum_{j=1}^{9} \\sigma\\!\\big(a_y(r_j) + \\beta\\,\\mathbf{w}_y^{\\top}\\mathbf{z}\\big) = " + f.p.toFixed(3)) + "</div>";
    h += "<p>The 80% interval (" + pct(f.lo) + "–" + pct(f.hi) + ") is the 10th to 90th percentile of the 81 terms. By year:</p>";
    h += '<table class="yrs num"><tr><th>Regression fit on</th><th>β w<sub>y</sub>·z</th><th>a<sub>y</sub> at median r</th><th>P<sub>y</sub>, averaged over r</th></tr>' +
      f.per.map(function (d) { return "<tr><td>ICLR " + d.year + "</td><td>" + d.lin.toFixed(2) + "</td><td>" + d.aMid.toFixed(2) + "</td><td>" + pct(d.p, 1) + "</td></tr>"; }).join("") + "</table></div>";
    var T = D.model.tiers;
    if (T) {
      var po = model.tier(state.edit, "oral"), ps = model.tier(state.edit, "spotlight_or_oral");
      var bo = T.oral.backtest, bs = T.spotlight_or_oral.backtest;
      var rng = function (a, k) { var v = a.map(function (x) { return x[k]; }); return Math.min.apply(null, v).toFixed(2) + "–" + Math.max.apply(null, v).toFixed(2); };
      h += '<div class="math"><h3>6. Oral and spotlight</h3>';
      h += "<p>Among accepted papers, a second logistic regression per year predicts an oral (2018–2026) or a spotlight-or-oral (2020–2025, the years ICLR had both). The share of accepted papers in each tier is forecast with the same linear trend as the acceptance rate, and the intercepts b<sub>y</sub> are set from it:</p>";
      h += '<div class="eq">' + tex("P(\\text{oral}) = P(\\text{accept}) \\cdot \\frac{1}{|Y|\\,9}\\sum_{y}\\sum_{k=1}^{9} \\sigma\\!\\big(b_y(q_k) + \\mathbf{v}_y^{\\top}\\mathbf{z}\\big),\\qquad \\sum_i P_i(\\text{accept})\\,\\sigma\\!\\big(b_y(q_k) + \\mathbf{v}_y^{\\top}\\mathbf{z}_i\\big) = q_k \\sum_i P_i(\\text{accept})") + "</div>";
      h += "<p>Forecast share of accepted papers: orals " + pct(T.oral.share_median, 1) + " (80% interval " + pct(T.oral.share_q10, 1) + "–" + pct(T.oral.share_q90, 1) + "), spotlight or oral " + pct(T.spotlight_or_oral.share_median, 1) +
        ". For these scores: " + pct(f.p * po, 1) + " oral, " + pct(f.p * ps, 1) + " spotlight or oral. Backtest AUC among accepted papers: " + rng(bo, "auc") + " for orals (" + bo[0].year + "–" + bo[bo.length - 1].year + "), " + rng(bs, "auc") + " for spotlight or oral. Tiers are harder to predict from scores than acceptance.</p></div>";
    }
    $("mathBody").innerHTML = h;
    drawRate();
  }

  function drawRate() {
    var R = D.model.rate;
    if (charts.rateChart) { charts.rateChart.dispose(); delete charts.rateChart; }
    var ch = chart("rateChart");
    ch.setOption(Object.assign(baseOpt(), {
      title: title("Share of reviewed submissions accepted", "Dots: actual. Dashed: fitted trend. Shaded: 80% prediction band for a new year. 2027: the nine rates used (orange)."),
      grid: { left: 58, right: 20, top: 66, bottom: 36 },
      xAxis: axis("", { type: "value", min: 2017.5, max: 2027.5, interval: 1, splitLine: { show: false }, axisLabel: lab(function (v) { return Number.isInteger(v) ? String(v) : ""; }) }),
      yAxis: axis("", { type: "value", min: 0.2, max: 0.4, axisLabel: lab(pctAxis) }),
      tooltip: tip({ trigger: "item", formatter: function (p) {
        if (p.seriesName === "Actual") return "<b>ICLR " + p.value[0] + "</b><br>" + pct(p.value[1], 1) + " of reviewed submissions accepted";
        if (p.seriesName === "Rates used") return "<b>2027, one of nine equally likely rates</b><br>" + pct(p.value[1], 1) + " (" + fmt(p.value[1] * D.model.n_reviewed) + " papers)";
        if (p.seriesName === "Interval") return "<b>2027 forecast</b><br>Median " + pct(R.median, 1) + "<br>80% interval " + pct(R.q10, 1) + "–" + pct(R.q90, 1) + "<br>" + fmt(R.q10 * D.model.n_reviewed) + "–" + fmt(R.q90 * D.model.n_reviewed) + " papers";
        return "";
      } }),
      series: [
        { name: "Band low", type: "line", data: R.band.map(function (b) { return [b[0], b[2]]; }), stack: "band", symbol: "none", silent: true, lineStyle: { opacity: 0 } },
        { name: "80% prediction band", type: "line", data: R.band.map(function (b) { return [b[0], b[3] - b[2]]; }), stack: "band", symbol: "none", silent: true,
          lineStyle: { opacity: 0 }, areaStyle: { color: C("--blue-soft"), opacity: 0.55 } },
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

  /* ------------------------------------------------------------------ figure 3: calibration */
  function drawCalib() {
    var B = D.history.backtest, ch = chart("calib");
    var maxN = Math.max.apply(null, B.bins.map(function (b) { return b.n; }));
    ch.setOption(Object.assign(baseOpt(), {
      title: title("Forecast vs. share accepted", "ICLR 2020–2026, each year forecast from earlier years only"),
      grid: { left: 58, right: 20, top: 66, bottom: 52 },
      xAxis: axis("Forecast", { type: "value", min: 0, max: 1, axisLabel: lab(pctAxis) }),
      yAxis: axis("Accepted", { type: "value", min: 0, max: 1, nameGap: 44, axisLabel: lab(pctAxis) }),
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
      grid: { left: 60, right: 54, top: 70, bottom: 92 },
      legend: { bottom: 0, type: "scroll", textStyle: { color: C("--ink-2"), fontSize: 12 }, itemWidth: 18, itemHeight: 4 },
      toolbox: tools({ dataZoom: { yAxisIndex: "none", title: { zoom: "Box zoom", back: "Undo zoom" } }, restore: { title: "Reset" }, saveAsImage: { title: "Save PNG", pixelRatio: 2 } }),
      dataZoom: [{ type: "inside", xAxisIndex: 0, filterMode: "none" }],
      xAxis: axis("Rank, as the share of papers ranked higher", { type: "value", min: 0, max: 1, nameGap: 30, axisLabel: lab(pctAxis) }),
      yAxis: axis("Accepted", { type: "value", min: 0, max: 1, nameGap: 44, axisLabel: lab(pctAxis) }),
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
    $("lede").textContent = fmt(s.active) + " of the " + fmt(s.N) + " ICLR 2027 submissions are still under review. Based on 2018–2026, ICLR should accept about " + fmt(R.median * N) +
      " of them (80% interval " + fmt(R.q10 * N) + "–" + fmt(R.q90 * N) + "). Look up a paper to see its chance of acceptance, how its scores changed in the rebuttal, and how the number is computed.";
    var aucs = D.history.backtest.years.map(function (r) { return r.auc; });
    $("limitsText").textContent = "The forecast uses only numeric scores. Area chairs also read the reviews and the discussion, which is why papers with identical scores get different decisions; in the backtests, scores alone separated accepted from rejected papers with an AUC of " +
      Math.min.apply(null, aucs).toFixed(2) + "–" + Math.max.apply(null, aucs).toFixed(2) + ". Reviewers can still change scores before decisions. ICLR 2026 is included even though its rebuttal increases were reversed, which makes it the least predictable year.";
    $("genTime").textContent = "Data built " + D.meta.generated + ".";
  }

  /* ------------------------------------------------------------------ theme */
  function redrawAll() {
    Object.keys(charts).forEach(function (k) { charts[k].dispose(); delete charts[k]; });
    if (!model) return;
    drawCalib(); drawCurves();
    if (P) update(); else renderMath();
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

  /* ------------------------------------------------------------------ boot */
  bindSearch();
  Promise.all(["meta", "model", "history", "rebuttal", "areas"].map(load)).then(function (res) {
    D.meta = res[0]; D.model = res[1]; D.history = res[2]; D.rebuttal = res[3]; D.areas = res[4];
    model = new PF.Model(D.model);
    renderText(); drawCalib(); drawCurves(); renderMath();
    return load("papers");
  }).then(function (raw) {
    P = prepPapers(raw);
    $("loadstate").textContent = fmt(P.rows.length) + " papers loaded.";
    var h = decodeURIComponent(location.hash.slice(1));
    if (/^\d+$/.test(h) && P.byNum.get(h)) pick(P.byNum.get(h));
    else if (/^scores=[1-4]{1,6}$/.test(h)) setManual(h.slice(7).split("").map(Number), false);
    else update();
  }).catch(function (e) {
    console.error(e);
    $("loadstate").textContent = "Could not load the data: " + e.message;
  });
  var rt;
  window.addEventListener("resize", function () { clearTimeout(rt); rt = setTimeout(function () { Object.keys(charts).forEach(function (k) { charts[k].resize(); }); }, 120); });
})();
