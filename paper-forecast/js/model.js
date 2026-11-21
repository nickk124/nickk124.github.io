/* Paper Forecast: model math. Mirrors _pipeline/build.py. */
(function (global) {
  "use strict";

  // Inverse standard normal CDF (Acklam's rational approximation, |error| < 1.2e-9).
  function invNorm(p) {
    var a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
    var b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
    var c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
    var d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
    var pl = 0.02425, q, r;
    if (p < pl) {
      q = Math.sqrt(-2 * Math.log(p));
      return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p > 1 - pl) {
      q = Math.sqrt(-2 * Math.log(1 - p));
      return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    q = p - 0.5; r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }

  function sigmoid(x) { return 1 / (1 + Math.exp(-x)); }
  function round4(x) { return Math.round(x * 10000) / 10000; }
  function quantile(sorted, q) {
    var i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
  }

  // Mid-rank of value v in a value/count table, and its normal score (scipy rankdata "average").
  function rankOf(tab, v) {
    v = round4(v);
    var below = 0, eq = 0, n = 0;
    for (var i = 0; i < tab.v.length; i++) {
      var c = tab.c[i];
      n += c;
      if (tab.v[i] < v - 1e-9) below += c;
      else if (Math.abs(tab.v[i] - v) < 1e-9) eq += c;
    }
    var mid = eq > 0 ? below + 0.5 * eq : below + 0.5;   // rank - 1/2
    var u = Math.min(Math.max(mid / n, 0.5 / n), 1 - 0.5 / n);
    return { mid: mid, n: n, u: u, z: invNorm(u) };
  }

  function Model(m) { this.m = m; this.cache = {}; }

  Model.prototype.features = function (ratings) {
    var r = ratings.filter(function (x) { return x != null && !isNaN(x); });
    if (!r.length) return null;
    var mean = r.reduce(function (s, x) { return s + x; }, 0) / r.length;
    var mn = Math.min.apply(null, r), mx = Math.max.apply(null, r);
    var key = mean.toFixed(4) + "|" + mn + "|" + mx;
    if (!this.cache[key]) {
      var rk = [rankOf(this.m.z.mean, mean), rankOf(this.m.z.mn, mn), rankOf(this.m.z.mx, mx)];
      this.cache[key] = { mean: mean, min: mn, max: mx, ranks: rk, z: rk.map(function (x) { return x.z; }) };
    }
    return this.cache[key];
  };

  // P(accept) averaged over past-year decision rules (regimes) and the acceptance-rate
  // forecast (equally likely nodes). lo/hi: 10th/90th percentile over all combinations.
  Model.prototype.forecast = function (ratings) {
    var f = this.features(ratings);
    if (!f) return null;
    var all = [], per = [];
    this.m.regimes.forEach(function (reg) {
      var lin = reg.w[0] * f.z[0] + reg.w[1] * f.z[1] + reg.w[2] * f.z[2];
      var ps = reg.a_nodes.map(function (a) { return sigmoid(a + lin); });
      var py = ps.reduce(function (s, x) { return s + x; }, 0) / ps.length;
      per.push({ year: reg.year, lin: lin, aMid: reg.a_nodes[Math.floor(reg.a_nodes.length / 2)], p: py,
        pmin: Math.min.apply(null, ps), pmax: Math.max.apply(null, ps) });
      all.push.apply(all, ps);
    });
    var sorted = all.slice().sort(function (a, b) { return a - b; });
    return {
      p: all.reduce(function (s, x) { return s + x; }, 0) / all.length,
      lo: quantile(sorted, 0.1), hi: quantile(sorted, 0.9), per: per, f: f
    };
  };

  // P(tier | accepted) for "oral" or "spotlight_or_oral", averaged over past-year models and share nodes.
  Model.prototype.tier = function (ratings, name) {
    var f = this.features(ratings), T = this.m.tiers && this.m.tiers[name];
    if (!f || !T) return null;
    var all = [];
    T.regimes.forEach(function (reg) {
      var lin = reg.w[0] * f.z[0] + reg.w[1] * f.z[1] + reg.w[2] * f.z[2];
      reg.b_nodes.forEach(function (b) { all.push(sigmoid(b + lin)); });
    });
    return all.reduce(function (s, x) { return s + x; }, 0) / all.length;
  };

  global.PF = { Model: Model, invNorm: invNorm, sigmoid: sigmoid, quantile: quantile };
})(window);
