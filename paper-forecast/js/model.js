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

  // Mid-rank normal score of value v in a value/count table (same as scipy rankdata average).
  function zOf(tab, v) {
    v = round4(v);
    var below = 0, eq = 0, n = 0;
    for (var i = 0; i < tab.v.length; i++) {
      var c = tab.c[i];
      n += c;
      if (tab.v[i] < v - 1e-9) below += c;
      else if (Math.abs(tab.v[i] - v) < 1e-9) eq += c;
    }
    var u = eq > 0 ? (below + 0.5 * eq) / n : (below + 0.5) / (n + 1);
    u = Math.min(Math.max(u, 0.5 / n), 1 - 0.5 / n);
    return invNorm(u);
  }

  function Model(m) {
    this.m = m;
    this.grid = m.rate_grid;
    this.cache = {};
  }

  Model.prototype.intercept = function (reg, rate) {
    var g = this.grid, a = reg.a;
    if (rate <= g[0]) return a[0];
    if (rate >= g[g.length - 1]) return a[a.length - 1];
    var i = 0;
    while (g[i + 1] < rate) i++;
    var t = (rate - g[i]) / (g[i + 1] - g[i]);
    return a[i] * (1 - t) + a[i + 1] * t;
  };

  Model.prototype.features = function (ratings) {
    var r = ratings.filter(function (x) { return x != null && !isNaN(x); });
    if (!r.length) return null;
    var mean = r.reduce(function (s, x) { return s + x; }, 0) / r.length;
    var key = mean.toFixed(4) + "|" + Math.min.apply(null, r) + "|" + Math.max.apply(null, r);
    if (this.cache[key]) return this.cache[key];
    var z = [zOf(this.m.z.mean, mean), zOf(this.m.z.mn, Math.min.apply(null, r)), zOf(this.m.z.mx, Math.max.apply(null, r))];
    this.cache[key] = { mean: mean, min: Math.min.apply(null, r), max: Math.max.apply(null, r), z: z };
    return this.cache[key];
  };

  // Forecast for one score vector at an assumed acceptance rate (share of all submissions).
  Model.prototype.forecast = function (ratings, rate) {
    var f = this.features(ratings);
    if (!f) return null;
    var self = this;
    var per = this.m.regimes.map(function (reg) {
      var s = reg.w[0] * f.z[0] + reg.w[1] * f.z[1] + reg.w[2] * f.z[2];
      return { year: reg.year, p: sigmoid(self.intercept(reg, rate) + s) };
    });
    var ps = per.map(function (d) { return d.p; });
    return {
      p: ps.reduce(function (s, x) { return s + x; }, 0) / ps.length,
      lo: Math.min.apply(null, ps), hi: Math.max.apply(null, ps), per: per, f: f
    };
  };

  global.PF = { Model: Model, invNorm: invNorm, sigmoid: sigmoid, zOf: zOf };
})(window);
