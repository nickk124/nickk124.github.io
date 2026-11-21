"""Build the data files for Paper Forecast from the cache that fetch.py fills.

  python3 -I build.py --cache DIR --out ../data

Model in one paragraph
----------------------
For every past ICLR year we fit P(accept | z_mean, z_min, z_max), where each z is the
paper's rank-normal score inside its own year (ranked among all reviewed submissions,
withdrawn ones included). Ranks make years with different rating scales comparable.
Because ICLR 2027 uses a 4-point scale and about 3 reviews per paper, past years are
first re-scored onto that scale: each review keeps its rank among that year's reviews
and is mapped onto 2027's share of 1s, 2s, 3s and 4s, then each paper keeps 3 random
reviews. Each past year then gives one "decision regime" (a set of weights). For 2027,
each regime's intercept is set so the expected number of acceptances equals the
assumed acceptance rate times the number of submissions. The forecast is the average
over regimes; the spread across regimes is shown as the range.
"""

import argparse
import collections
import datetime as dt
import json
import math
import os
import warnings

import numpy as np
import pandas as pd
from scipy.optimize import brentq
from scipy.stats import norm, rankdata
from scipy.stats import t as student_t
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss, roc_auc_score

warnings.filterwarnings("ignore")

CUR = 2027
HIST_YEARS = list(range(2017, CUR))
REGIME_YEARS = list(range(2018, CUR))
ACC = {"Poster": "poster", "Spotlight": "spotlight", "Oral": "oral", "Talk": "oral",
       "Top-25%": "spotlight", "Top-5%": "oral"}
REJ = {"Reject": "reject", "Workshop": "reject"}
OTH = {"Withdraw": "withdraw", "Desk Reject": "desk", "Active": "active"}
OUTCOME = {**ACC, **REJ, **OTH}
ACCEPTED = {"poster", "spotlight", "oral"}
DECIDED = ACCEPTED | {"reject"}
FIRST_SNAPSHOT = {2027: "2026-11-07"}
TIMELINE = {
    2027: ["2026-11-07", "2026-11-09", "2026-11-11", "2026-11-14", "2026-11-16",
           "2026-11-18", "2026-11-20"],
    2026: ["2025-11-15", "2025-11-19", "2025-11-22", "2025-11-25", "2025-11-28", "2025-12-04"],
}
RATE_GRID = [round(x, 3) for x in np.arange(0.15, 0.4001, 0.005)]
N_DRAWS = 6
BT_DRAWS = 3
RATE_NODES = 9
RATE_FROM = 2018
RNG = np.random.default_rng(20261121)


# ----------------------------------------------------------------------------- parsing

def parse_list(s):
    if s is None or s == "":
        return []
    out = []
    for v in str(s).split(";"):
        v = v.strip()
        try:
            out.append(float(v))
        except ValueError:
            out.append(float("nan"))
    return out


def clean(vals):
    return [v for v in vals if not math.isnan(v)]


def load_year(cache, year):
    with open(os.path.join(cache, "final", f"iclr{year}.json")) as f:
        raw = json.load(f)
    rows = []
    for p in raw:
        st = p.get("status")
        if st not in OUTCOME or p.get("track", "main") != "main":
            continue
        ratings = parse_list(p.get("rating") or p.get("recommendation"))
        rev_ids = [r for r in str(p.get("reviewers", "")).split(";")] if p.get("reviewers") else []
        sub = {}
        for k in ("confidence", "soundness", "presentation", "contribution", "informativeness"):
            sub[k] = parse_list(p.get(k))
        rows.append({
            "year": year, "id": p["id"], "title": p.get("title", "").strip(), "status": OUTCOME[st],
            "area": p.get("primary_area", "") or "", "ratings": ratings, "rev_ids": rev_ids, **sub,
        })
    df = pd.DataFrame(rows)
    r = df.ratings.map(clean)
    df["n"] = r.map(len)
    df["mean"] = r.map(lambda x: float(np.mean(x)) if x else np.nan)
    df["mn"] = r.map(lambda x: min(x) if x else np.nan)
    df["mx"] = r.map(lambda x: max(x) if x else np.nan)
    df["acc"] = df.status.isin(ACCEPTED)
    return df


def rank_normal(x):
    x = np.asarray(x, float)
    r = rankdata(x)
    return norm.ppf((r - 0.5) / len(x))


def sigmoid(x):
    return 1.0 / (1.0 + np.exp(-x))


# ----------------------------------------------------------------------------- pools

def pool_mask(df):
    """Papers that define a year's ranking: reviewed and not desk-rejected."""
    return (df.status != "desk") & (df.n > 0)


def add_z(df, cols=("mean", "mn", "mx")):
    m = pool_mask(df)
    for c in cols:
        df.loc[m, "z_" + c] = rank_normal(df.loc[m, c].values)
    return df


def ecdf_table(values):
    vals, counts = np.unique(np.round(values, 4), return_counts=True)
    return {"v": [float(v) for v in vals], "c": [int(c) for c in counts]}


# ----------------------------------------------------------------------------- coarsening

def coarsen_year(df, target_shares, rng, k=3):
    """Re-score one past year on the 2027 scale and keep k reviews per paper.

    Every review keeps its rank among all of that year's reviews (ties broken at random)
    and is assigned the 2027 level whose cumulative share covers that rank.
    """
    m = pool_mask(df)
    sub = df[m]
    flat = [(i, v) for i, rs in zip(sub.index, sub.ratings) for v in clean(rs)]
    idx = np.array([i for i, _ in flat])
    vals = np.array([v for _, v in flat])
    jitter = rng.random(len(vals))
    order = np.lexsort((jitter, vals))
    u = np.empty(len(vals))
    u[order] = (np.arange(len(vals)) + 0.5) / len(vals)
    cum = np.cumsum(target_shares)
    levels = np.searchsorted(cum, u) + 1
    levels = np.minimum(levels, len(target_shares))
    per = collections.defaultdict(list)
    for i, l in zip(idx, levels):
        per[i].append(l)
    out = df.copy()
    means, mns, mxs = [], [], []
    for i in out.index:
        ls = per.get(i, [])
        if len(ls) > k:
            ls = list(rng.choice(ls, size=k, replace=False))
        if ls:
            means.append(float(np.mean(ls))); mns.append(min(ls)); mxs.append(max(ls))
        else:
            means.append(np.nan); mns.append(np.nan); mxs.append(np.nan)
    out["mean"], out["mn"], out["mx"] = means, mns, mxs
    out["n"] = [min(n, k) for n in out.n]
    return add_z(out)


def fit_regime(df):
    d = df[df.status.isin(DECIDED) & df.z_mean.notna()]
    X = d[["z_mean", "z_mn", "z_mx"]].values
    m = LogisticRegression(C=100, max_iter=5000).fit(X, d.acc.astype(int))
    return m.coef_[0], float(m.intercept_[0])


def quota_intercept(s, k):
    return brentq(lambda a: sigmoid(a + s).sum() - k, -60, 60)


def combine_trend(P, yrs, target, nodes=9):
    """Combine per-year forecasts with a linear trend in year on the log-odds scale.

    P: array (n_years, n_papers). For each paper, logit P_y = a + b (y - ybar) + e is fit by
    least squares; the forecast for `target` averages sigma over the Student-t predictive
    (n - 2 degrees of freedom) at equally likely quantiles. With fewer than 4 years it
    returns the plain mean.
    """
    P = np.clip(np.asarray(P, float), 1e-6, 1 - 1e-6)
    n = P.shape[0]
    if n < 4:
        return P.mean(axis=0), None, None
    y = np.array(yrs, float); yb = y.mean(); tt = y - yb; sxx = float((tt ** 2).sum())
    L = np.log(P / (1 - P))
    b = (tt[:, None] * (L - L.mean(axis=0))).sum(axis=0) / sxx
    a = L.mean(axis=0)
    resid = L - (a + b * tt[:, None])
    s = np.sqrt((resid ** 2).sum(axis=0) / (n - 2))
    t0 = target - yb
    m = a + b * t0
    sc = s * math.sqrt(1 + 1 / n + t0 ** 2 / sxx)
    q = student_t.ppf((np.arange(nodes) + 0.5) / nodes, n - 2)
    p = sigmoid(m[None, :] + sc[None, :] * q[:, None]).mean(axis=0)
    lo = sigmoid(m + sc * student_t.ppf(0.1, n - 2)); hi = sigmoid(m + sc * student_t.ppf(0.9, n - 2))
    return p, lo, hi


def reviewed_rate(s):
    return s["accepted"] / (s["N"] - s["desk"])


def rate_model(by_year, upto):
    """Predictive distribution for year `upto`'s acceptance rate from years RATE_FROM..upto-1.

    Linear trend in year on the log scale, with the usual noninformative prior:
        log r_t = alpha + gamma (t - tbar) + eps_t,   eps_t ~ N(0, sigma^2)
    The predictive distribution for a new year t* is Student-t with n - 2 degrees of freedom:
        log r_{t*} ~ t_{n-2}( alpha_hat + gamma_hat (t* - tbar),
                              s * sqrt(1 + 1/n + (t* - tbar)^2 / Sxx) ),
    with s^2 = SSE / (n - 2). With fewer than 4 years it falls back to a constant mean.
    The distribution is represented by RATE_NODES equally likely quantile nodes.
    """
    ys = np.array(list(range(RATE_FROM, upto)), float)
    r = np.array([reviewed_rate(by_year[int(y)]) for y in ys])
    l = np.log(r)
    n = len(l)
    tbar = float(ys.mean())
    sxx = float(((ys - tbar) ** 2).sum())
    if n >= 4:
        gamma, alpha = np.polyfit(ys - tbar, l, 1)
        resid = l - (alpha + gamma * (ys - tbar))
        df = n - 2
        s = float(np.sqrt((resid ** 2).sum() / df))
    else:
        gamma, alpha = 0.0, float(l.mean())
        df = max(n - 1, 1)
        s = float(l.std(ddof=1)) if n > 1 else 0.1

    def predictive(t):
        mu = float(alpha + gamma * (t - tbar))
        sc = s * math.sqrt(1 + 1 / n + ((t - tbar) ** 2 / sxx if (n >= 4 and sxx > 0) else 0))
        return mu, sc

    m, scale = predictive(upto)
    q = (np.arange(RATE_NODES) + 0.5) / RATE_NODES
    nodes = np.clip(np.exp(m + scale * student_t.ppf(q, df)), RATE_GRID[0], RATE_GRID[-1])
    band = []
    for t in list(ys) + [upto]:
        mu, sc = predictive(t)
        band.append([int(t), round(math.exp(mu), 4), round(math.exp(mu + sc * student_t.ppf(0.1, df)), 4),
                     round(math.exp(mu + sc * student_t.ppf(0.9, df)), 4)])
    return {"years": [int(y) for y in ys], "rates": r, "n": n, "m": m, "s": s, "df": df, "scale": scale, "nodes": nodes,
            "alpha": float(alpha), "gamma": float(gamma), "tbar": tbar, "sxx": sxx, "band": band,
            "q10": float(np.exp(m + scale * student_t.ppf(0.1, df))), "q90": float(np.exp(m + scale * student_t.ppf(0.9, df)))}


def share_model(ys, vals, target):
    """Linear trend on the log of a share over years, Student-t predictive at `target`.

    Same model as rate_model, for any yearly share (e.g. orals among accepted papers).
    """
    ys = np.array(ys, float); l = np.log(np.array(vals, float)); n = len(l)
    tbar = float(ys.mean()); sxx = float(((ys - tbar) ** 2).sum())
    if n >= 4:
        gamma, alpha = np.polyfit(ys - tbar, l, 1)
        df = n - 2
        s = float(np.sqrt(((l - (alpha + gamma * (ys - tbar))) ** 2).sum() / df))
        sc = s * math.sqrt(1 + 1 / n + (target - tbar) ** 2 / sxx)
    else:
        gamma, alpha = 0.0, float(l.mean()); df = max(n - 1, 1)
        s = float(l.std(ddof=1)) if n > 1 else 0.2
        sc = s * math.sqrt(1 + 1 / n)
    m = float(alpha + gamma * (target - tbar))
    q = (np.arange(RATE_NODES) + 0.5) / RATE_NODES
    nodes = np.clip(np.exp(m + sc * student_t.ppf(q, df)), 0.005, 0.6)
    return {"median": float(np.exp(m)), "q10": float(np.exp(m + sc * student_t.ppf(0.1, df))),
            "q90": float(np.exp(m + sc * student_t.ppf(0.9, df))), "nodes": nodes, "gamma": float(gamma), "df": df}


def fit_tier(cd, tiers):
    """Logistic regression of 'tier in tiers' among accepted papers on the three normal scores."""
    d = cd[cd.status.isin(ACCEPTED) & cd.z_mean.notna()]
    y = d.status.isin(tiers).astype(int)
    if y.sum() < 10:
        return None
    m = LogisticRegression(C=100, max_iter=5000).fit(d[["z_mean", "z_mn", "z_mx"]].values, y)
    return m.coef_[0]


TIERS = {"oral": {"oral"}, "spotlight_or_oral": {"oral", "spotlight"}}
TIER_YEARS = {"oral": list(range(2018, CUR)), "spotlight_or_oral": [2020, 2021, 2022, 2023, 2024, 2025]}


def build_tiers(by_year, coarse_cache, Z_active, P_active):
    """Tier models (oral; spotlight or oral) among accepted papers, with backtests and 2027 intercepts."""
    out = {}
    for name, tiers in TIERS.items():
        yrs = TIER_YEARS[name]
        share = {y: sum(by_year[y][t] for t in tiers) / by_year[y]["accepted"] for y in yrs}
        regs = {}
        for y in yrs:
            ws = [w for w in (fit_tier(cd, tiers) for cd in coarse_cache[y]) if w is not None]
            regs[y] = np.mean(ws, axis=0)
        # backtest: P(tier | accepted) for year Y from earlier years only
        bt = []
        for Y in yrs:
            prev = [y for y in yrs if y < Y]
            if len(prev) < 2:
                continue
            sm = share_model(prev, [share[y] for y in prev], Y)
            ps, ys_ = [], []
            for cd in coarse_cache[Y][:BT_DRAWS]:
                d = cd[cd.status.isin(ACCEPTED) & cd.z_mean.notna()]
                Z = d[["z_mean", "z_mn", "z_mx"]].values
                terms = []
                for y in prev:
                    lin = Z @ regs[y]
                    for sh in sm["nodes"]:
                        terms.append(sigmoid(quota_intercept(lin, float(sh) * len(d)) + lin))
                ps.append(np.mean(terms, axis=0)); ys_.append(d.status.isin(tiers).values.astype(int))
            p = np.concatenate(ps); yv = np.concatenate(ys_)
            bt.append({"year": Y, "share_pred": round(sm["median"], 4), "share_true": round(share[Y], 4),
                       "auc": round(float(roc_auc_score(yv, p)), 4), "brier": round(float(brier_score_loss(yv, p)), 4),
                       "base_brier": round(float(brier_score_loss(yv, np.full(len(yv), yv.mean()))), 4)})
            print("tier backtest", name, bt[-1], flush=True)
        # 2027: share forecast and intercepts so expected tier count = share x expected acceptances
        sm = share_model(yrs, [share[y] for y in yrs], CUR)
        exp_acc = float(P_active.sum())
        regimes = []
        for y in yrs:
            lin = Z_active @ regs[y]
            regimes.append({"year": y, "w": [round(float(x), 4) for x in regs[y]],
                            "b_nodes": [round(brentq(lambda b: (P_active * sigmoid(b + lin)).sum() - float(sh) * exp_acc, -60, 60), 4)
                                        for sh in sm["nodes"]]})
        out[name] = {"years": yrs, "share": {str(y): round(share[y], 4) for y in yrs},
                     "share_median": round(sm["median"], 4), "share_q10": round(sm["q10"], 4), "share_q90": round(sm["q90"], 4),
                     "regimes": regimes, "backtest": bt}
    return out


def rate_candidates(by_year):
    """One-year-ahead errors of simple rate forecasts, 2019-2026 (log scale)."""
    ys = list(range(RATE_FROM, CUR))
    r = np.array([reviewed_rate(by_year[y]) for y in ys])
    N = np.array([by_year[y]["N"] for y in ys], float)
    cands = {
        "Last year's rate": lambda i: r[i - 1],
        "Mean of the last 3 years": lambda i: r[max(0, i - 3):i].mean(),
        "Mean of all years since 2018": lambda i: math.exp(np.log(r[:i]).mean()),
        "Linear trend in year (used)": lambda i: math.exp(np.polyval(np.polyfit(np.arange(i), np.log(r[:i]), 1), i)) if i >= 4 else math.exp(np.log(r[:i]).mean()),
        "Trend on conference size": lambda i: math.exp(np.polyval(np.polyfit(np.log(N[:i]), np.log(r[:i]), 1), math.log(N[i]))) if i >= 3 else r[i - 1],
    }
    out = []
    for name, f in cands.items():
        e = [math.log(f(i) / r[i]) for i in range(1, len(ys))]
        out.append({"name": name, "rmse": round(float(np.sqrt(np.mean(np.square(e)))), 4),
                    "mae": round(float(np.mean(np.abs(e))), 4)})
    return out


# ----------------------------------------------------------------------------- main build

def main():
    ap = argparse.ArgumentParser()
    here = os.path.dirname(os.path.abspath(__file__))
    ap.add_argument("--cache", default=os.path.join(here, "cache"))
    ap.add_argument("--out", default=os.path.join(here, "..", "data"))
    args = ap.parse_args()
    cache, out = args.cache, args.out
    os.makedirs(out, exist_ok=True)

    years = {y: add_z(load_year(cache, y)) for y in HIST_YEARS + [CUR]}
    cur = years[CUR]

    # ---- per-year summary
    summary = []
    for y in HIST_YEARS + [CUR]:
        d = years[y]
        scale = sorted({v for rs in d.ratings for v in clean(rs)})
        summary.append({
            "year": y, "N": int(len(d)), "accepted": int(d.acc.sum()),
            "oral": int((d.status == "oral").sum()), "spotlight": int((d.status == "spotlight").sum()),
            "poster": int((d.status == "poster").sum()), "rejected": int((d.status == "reject").sum()),
            "withdrawn": int((d.status == "withdraw").sum()), "desk": int((d.status == "desk").sum()),
            "active": int((d.status == "active").sum()),
            "reviews": int(d.n.sum()), "reviews_per_paper": round(float(d[d.n > 0].n.mean()), 2),
            "scale": [int(v) if float(v).is_integer() else v for v in scale if (sum(1 for rs in d.ratings for x in clean(rs) if x == v) > 0.002 * d.n.sum())],
        })

    # ---- 2027 review-level shares (target for coarsening)
    cur_pool = cur[pool_mask(cur)]
    flat_cur = np.array([v for rs in cur_pool.ratings for v in clean(rs)])
    shares = np.array([(flat_cur == l).mean() for l in (1, 2, 3, 4)])

    # ---- regimes: actual scale and 2027 scale
    regimes = []
    coarse_cache = {}
    for y in REGIME_YEARS:
        w_act, b_act = fit_regime(years[y])
        ws, bs, aucs = [], [], []
        coarse_cache[y] = []
        for draw in range(N_DRAWS):
            cd = coarsen_year(years[y], shares, RNG)
            coarse_cache[y].append(cd)
            w, b = fit_regime(cd)
            ws.append(w); bs.append(b)
            dd = cd[cd.status.isin(DECIDED) & cd.z_mean.notna()]
            aucs.append(roc_auc_score(dd.acc, dd[["z_mean", "z_mn", "z_mx"]].values @ w))
        dd = years[y][years[y].status.isin(DECIDED) & years[y].z_mean.notna()]
        regimes.append({
            "year": y,
            "w_coarse": [round(float(x), 4) for x in np.mean(ws, axis=0)],
            "w_actual": [round(float(x), 4) for x in w_act],
            "auc_actual": round(float(roc_auc_score(dd.acc, dd[["z_mean", "z_mn", "z_mx"]].values @ w_act)), 4),
            "auc_coarse": round(float(np.mean(aucs)), 4),
            "accept_rate_decided": round(float(dd.acc.mean()), 4),
        })
        print("regime", y, regimes[-1], flush=True)

    # ---- acceptance-rate model: share of reviewed (not desk-rejected) submissions accepted.
    # log r_t is treated as exchangeable across years since 2018; the forecast for the next
    # year is the Student-t predictive distribution, represented by equally likely nodes.
    by_year = {s["year"]: s for s in summary}
    rate_cands = rate_candidates(by_year)

    # ---- backtest: forecast year Y from regimes of years < Y, on the 2027 scale.
    # The decided pool plays the role of 2027's still-active papers. The number of
    # acceptances comes from the rate model fit on years < Y. One temperature (beta,
    # which shrinks all weights) is chosen leave-one-year-out by log-loss.
    cases = []
    for Y in range(2020, CUR):
        prev = [np.array(r["w_coarse"]) for r in regimes if r["year"] < Y]
        rm = rate_model(by_year, Y)
        n_rev = by_year[Y]["N"] - by_year[Y]["desk"]
        for cd in coarse_cache[Y][:BT_DRAWS]:
            dd = cd[cd.status.isin(DECIDED) & cd.z_mean.notna()]
            cases.append({"Y": Y, "Z": dd[["z_mean", "z_mn", "z_mx"]].values, "y": dd.acc.values.astype(int),
                          "ks": [float(r) * n_rev for r in rm["nodes"]], "prev": prev, "rm": rm})

    def predict(case, beta):
        ps = []
        for w in case["prev"]:
            s = case["Z"] @ (beta * w)
            for k in case["ks"]:
                ps.append(sigmoid(quota_intercept(s, k) + s))
        return np.mean(ps, axis=0)

    betas = [round(b, 2) for b in np.arange(0.6, 1.01, 0.1)]
    preds = {b: [predict(c, b) for c in cases] for b in betas}
    print("backtest predictions done", flush=True)
    ll = {b: {} for b in betas}
    for b in betas:
        for c, p in zip(cases, preds[b]):
            ll[b].setdefault(c["Y"], []).append(log_loss(c["y"], np.clip(p, 1e-6, 1 - 1e-6)))
    bt_years = sorted({c["Y"] for c in cases})
    beta_star = min(betas, key=lambda b: sum(np.mean(v) for v in ll[b].values()))
    backtest = {"beta": beta_star, "years": [], "bins": [], "bins_raw": []}
    pooled, pooled_raw = [], []
    for Y in bt_years:
        bY = min(betas, key=lambda b: sum(np.mean(v) for yy, v in ll[b].items() if yy != Y))
        idx = [i for i, c in enumerate(cases) if c["Y"] == Y]
        p = np.concatenate([preds[bY][i] for i in idx]); yv = np.concatenate([cases[i]["y"] for i in idx])
        p1 = np.concatenate([preds[1.0][i] for i in idx])
        pooled.append((p, yv)); pooled_raw.append((p1, yv))
        rm = cases[idx[0]]["rm"]
        row = {"year": Y, "beta": bY,
               "rate_pred": round(float(np.median(rm["nodes"])), 4),
               "rate_lo": round(float(rm["q10"]), 4), "rate_hi": round(float(rm["q90"]), 4),
               "rate_true": round(by_year[Y]["accepted"] / (by_year[Y]["N"] - by_year[Y]["desk"]), 4),
               "auc": round(float(roc_auc_score(yv, p)), 4), "brier": round(float(brier_score_loss(yv, p)), 4),
               "brier_uncal": round(float(brier_score_loss(yv, p1)), 4),
               "base_brier": round(float(brier_score_loss(yv, np.full(len(yv), yv.mean()))), 4),
               "logloss": round(float(log_loss(yv, np.clip(p, 1e-6, 1 - 1e-6))), 4)}
        backtest["years"].append(row)
        print("backtest", row, flush=True)
    # trend combination (years with at least 4 earlier regressions), same beta
    trend_rows, pooled_trend = [], []
    for Y in bt_years:
        idx = [i for i, c in enumerate(cases) if c["Y"] == Y]
        prevY = [r["year"] for r in regimes if r["year"] < Y]
        if len(prevY) < 4:
            continue
        pt, pm, yy = [], [], []
        for i in idx:
            c = cases[i]
            per = []
            for w in c["prev"]:
                sv = c["Z"] @ (beta_star * w)
                per.append(np.mean([sigmoid(quota_intercept(sv, k) + sv) for k in c["ks"]], axis=0))
            per = np.array(per)
            pt.append(combine_trend(per, prevY, Y)[0]); pm.append(per.mean(axis=0)); yy.append(c["y"])
        pt = np.concatenate(pt); pm = np.concatenate(pm); yy = np.concatenate(yy)
        pooled_trend.append((pt, yy))
        trend_rows.append({"year": Y, "brier_trend": round(float(brier_score_loss(yy, pt)), 4), "brier_mean": round(float(brier_score_loss(yy, pm)), 4),
                           "auc_trend": round(float(roc_auc_score(yy, pt)), 4), "auc_mean": round(float(roc_auc_score(yy, pm)), 4),
                           "logloss_trend": round(float(log_loss(yy, np.clip(pt, 1e-6, 1 - 1e-6))), 4), "logloss_mean": round(float(log_loss(yy, np.clip(pm, 1e-6, 1 - 1e-6))), 4)})
        print("trend backtest", trend_rows[-1], flush=True)
    backtest["trend"] = trend_rows
    backtest["bins_trend"] = []
    edges = [0, .05, .1, .2, .3, .4, .5, .6, .7, .8, .9, .95, 1.0001]
    for key, pl in (("bins", pooled), ("bins_raw", pooled_raw), ("bins_trend", pooled_trend)):
        p = np.concatenate([a for a, _ in pl]); yv = np.concatenate([b for _, b in pl])
        for lo, hi in zip(edges[:-1], edges[1:]):
            m = (p >= lo) & (p < hi)
            if m.sum():
                backtest[key].append({"lo": lo, "hi": min(hi, 1), "n": int(round(m.sum() / BT_DRAWS)),
                                      "pred": round(float(p[m].mean()), 4), "obs": round(float(yv[m].mean()), 4)})
    print("beta*", beta_star, flush=True)

    # ---- 2027: rate model, pool tables and quota intercepts (weights scaled by beta*)
    rm27 = rate_model(by_year, CUR)
    for reg in regimes:
        reg["w"] = [round(float(x) * beta_star, 4) for x in reg["w_coarse"]]
    zt = {c: ecdf_table(cur_pool[c].values) for c in ("mean", "mn", "mx")}
    active = cur[(cur.status == "active") & cur.z_mean.notna()]
    Z_active = active[["z_mean", "z_mn", "z_mx"]].values
    n_sub = len(cur)
    n_reviewed = int(len(cur) - (cur.status == "desk").sum())
    for reg in regimes:
        s = Z_active @ np.array(reg["w"])
        reg["a"] = [round(quota_intercept(s, r * n_reviewed), 4) for r in RATE_GRID]
        reg["a_nodes"] = [round(quota_intercept(s, float(r) * n_reviewed), 4) for r in rm27["nodes"]]

    # ---- per-paper forecast averaged over regimes and rate nodes (used for area summaries)
    P = np.mean([sigmoid(a + Z_active @ np.array(reg["w"])) for reg in regimes for a in reg["a_nodes"]], axis=0)
    active = active.assign(p=P)
    tiers = build_tiers(by_year, coarse_cache, Z_active, P)
    rate_out = {
        "basis": "accepted / (submissions - desk rejections)", "from": RATE_FROM,
        "years": rm27["years"], "rates": [round(float(r), 4) for r in rm27["rates"]],
        "m": round(float(rm27["m"]), 5), "s": round(float(rm27["s"]), 5), "n": rm27["n"], "df": rm27["df"],
        "alpha": round(rm27["alpha"], 5), "gamma": round(rm27["gamma"], 5), "tbar": rm27["tbar"], "sxx": rm27["sxx"], "band": rm27["band"],
        "scale": round(float(rm27["scale"]), 5), "nodes": [round(float(r), 4) for r in rm27["nodes"]],
        "median": round(float(np.exp(rm27["m"])), 4), "q10": round(float(rm27["q10"]), 4), "q90": round(float(rm27["q90"]), 4),
        "n_reviewed": n_reviewed, "candidates": rate_cands,
    }

    # ---- acceptance curves per year (actual scale): accept share by rank-from-top bins
    curves = {}
    for y in HIST_YEARS:
        d = years[y]
        pool = d[pool_mask(d)].copy()
        pool["top"] = 1 - (rankdata(pool["mean"].values) - 0.5) / len(pool)  # share ranked above (midrank)
        dec = pool[pool.status.isin(DECIDED)]
        bins = np.arange(0, 1.0001, 0.02)
        cut = pd.cut(dec.top, bins, include_lowest=True)
        g = dec.groupby(cut, observed=True).acc.agg(["mean", "size"])
        curves[y] = [[round(float(iv.mid), 3), round(float(r["mean"]), 4), int(r["size"])] for iv, r in g.iterrows()]

    # ---- outcomes by mean score bins per year (for the "what happened at my score" chart)
    outcomes = {}
    for y in HIST_YEARS:
        d = years[y][years[y].n > 0]
        scale_max = 10
        width = 0.5
        b = (np.floor(d["mean"] / width) * width).round(2)
        t = d.groupby([b, d.status]).size().unstack(fill_value=0)
        outcomes[y] = {"bin": width, "rows": [[float(k)] + [int(t.loc[k].get(c, 0)) for c in ("oral", "spotlight", "poster", "reject", "withdraw")] for k in t.index]}

    # ---- rosetta: mean score at the top-k% cut in each year (pool = reviewed, not desk-rejected)
    rosetta = {}
    tops = [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]
    for y in HIST_YEARS + [CUR]:
        d = years[y][pool_mask(years[y])]
        rosetta[y] = [round(float(np.quantile(d["mean"], 1 - t)), 3) for t in tops]

    # ---- rebuttal: per-reviewer transitions
    rebut = build_rebuttal(cache, years)
    rebut["hazard"] = build_hazard(cache, final_as_snap(years[CUR]))

    # ---- areas (2027 now; past effects)
    areas = build_areas(years, active)

    # ---- per-paper rows for 2027 lookup
    papers = build_papers(cache, cur, active)

    meta = {
        "generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "current": CUR, "summary": summary, "rate_grid": RATE_GRID,
        "shares2027": [round(float(s), 4) for s in shares],
        "first_snapshot": FIRST_SNAPSHOT[CUR],
    }
    model = {"z": zt, "regimes": regimes, "n_sub": n_sub, "n_reviewed": n_reviewed, "n_active": int(len(active)),
             "rate_grid": RATE_GRID, "rate": rate_out, "beta": beta_star, "tiers": tiers,
             "trend": {"df": len(regimes) - 2, "q": [round(float(x), 5) for x in student_t.ppf((np.arange(9) + 0.5) / 9, len(regimes) - 2)],
                       "t90": round(float(student_t.ppf(0.9, len(regimes) - 2)), 5)}}
    history = {"curves": curves, "outcomes": outcomes, "rosetta": {"tops": tops, "years": rosetta},
               "backtest": backtest}

    venues = build_venues(cache)
    for name, obj in (("meta", meta), ("model", model), ("history", history), ("rebuttal", rebut), ("venues", venues),
                      ("areas", areas), ("papers", papers)):
        with open(os.path.join(out, f"{name}.json"), "w") as f:
            json.dump(obj, f, separators=(",", ":"), allow_nan=False)
        print("wrote", name, os.path.getsize(os.path.join(out, f"{name}.json")), flush=True)


# ----------------------------------------------------------------------------- rebuttal

def per_review(rec):
    ids = str(rec.get("r", "")).split(";")
    vals = str(rec.get("rating", "")).split(";")
    if len(ids) != len(vals):
        return None
    out = {}
    for i, v in zip(ids, vals):
        v = v.strip()
        if i and v:
            try:
                out[i] = float(v)
            except ValueError:
                pass
    return out


def load_snap(cache, year, date):
    with open(os.path.join(cache, "snap", f"iclr{year}_{date}.json")) as f:
        return json.load(f)


def final_as_snap(df):
    return {pid: {"s": st, "r": ";".join(ids), "rating": ";".join("" if math.isnan(v) else (str(int(v)) if float(v).is_integer() else str(v)) for v in rs)}
            for pid, st, ids, rs in zip(df.id, df.status, df.rev_ids, df.ratings)}


def position(v, others):
    """Where a review sits relative to the other reviews on the same paper."""
    if not others:
        return "only"
    m = np.mean(others)
    if v < m - 0.25:
        return "below"
    if v > m + 0.25:
        return "above"
    return "with"


def transitions(pairs, levels):
    T = {(a, b): 0 for a in levels for b in levels}
    for a, b, _ in pairs:
        if a in levels and b in levels:
            T[(a, b)] += 1
    return [[T[(a, b)] for b in levels] for a in levels]


def summarize_pairs(pairs, levels):
    n = len(pairs)
    up = sum(1 for a, b, _ in pairs if b > a)
    down = sum(1 for a, b, _ in pairs if b < a)
    by_pos = {}
    for pos in ("below", "with", "above"):
        sel = [(a, b) for a, b, p in pairs if p == pos]
        if sel:
            by_pos[pos] = {"n": len(sel), "up": round(sum(1 for a, b in sel if b > a) / len(sel), 4),
                           "down": round(sum(1 for a, b in sel if b < a) / len(sel), 4)}
    by_level = {}
    for l in levels:
        sel = [(a, b) for a, b, _ in pairs if a == l]
        if sel:
            by_level[str(l)] = {"n": len(sel), "up": round(sum(1 for a, b in sel if b > a) / len(sel), 4),
                                "down": round(sum(1 for a, b in sel if b < a) / len(sel), 4)}
    return {"pairs": n, "up": round(up / n, 4), "down": round(down / n, 4), "levels": levels,
            "matrix": transitions(pairs, levels), "by_position": by_pos, "by_level": by_level}


def build_rebuttal(cache, years):
    out = {"years": {}, "timeline": {}, "profiles": {}}
    # 2024, 2025 from iclr-insights (exact per reviewer)
    for y, name in ((2024, "iclr2024_threshold6_7407_reviewers.json"), (2025, "iclr2025_threshold6_11677_reviewers.json")):
        with open(os.path.join(cache, "insights", name)) as f:
            data = json.load(f)
        pairs = []
        paper_up = paper_down = paper_n = 0
        for p in data:
            revs = p.get("review", {})
            ab = []
            for rid, r in revs.items():
                parts = str(r.get("rating", "")).split(";")
                if len(parts) != 2:
                    continue
                try:
                    ab.append((float(parts[0]), float(parts[1])))
                except ValueError:
                    continue
            if not ab:
                continue
            for i, (a, b) in enumerate(ab):
                others = [x for j, (x, _) in enumerate(ab) if j != i]
                pairs.append((a, b, position(a, others)))
            paper_n += 1
            m0 = np.mean([a for a, _ in ab]); m1 = np.mean([b for _, b in ab])
            paper_up += m1 > m0 + 1e-9; paper_down += m1 < m0 - 1e-9
        levels = sorted({a for a, _, _ in pairs} | {b for _, b, _ in pairs})
        levels = [l for l in levels if sum(1 for a, _, _ in pairs if a == l) > 50]
        s = summarize_pairs(pairs, levels)
        s.update({"papers": paper_n, "papers_up": round(paper_up / paper_n, 4), "papers_down": round(paper_down / paper_n, 4),
                  "source": "iclr-insights"})
        out["years"][str(y)] = s

    # 2027: first Paper Copilot snapshot vs now, matched by reviewer id
    cur = years[CUR]
    first = load_snap(cache, CUR, FIRST_SNAPSHOT[CUR])
    now = final_as_snap(cur)
    pairs = []
    paper_up = paper_down = paper_n = 0
    profiles = collections.defaultdict(collections.Counter)
    for pid, rec in first.items():
        a = per_review(rec)
        b = per_review(now.get(pid, {}))
        if not a or not b or now.get(pid, {}).get("s") != "active":
            continue
        common = [r for r in a if r in b]
        if not common:
            continue
        for r in common:
            others = [a[o] for o in common if o != r]
            pairs.append((a[r], b[r], position(a[r], others)))
        m0 = np.mean([a[r] for r in common]); m1 = np.mean([b[r] for r in common])
        paper_n += 1
        paper_up += m1 > m0 + 1e-9; paper_down += m1 < m0 - 1e-9
        key = "".join(str(int(a[r])) for r in sorted(common, key=lambda r: -a[r]))
        profiles[key][round(float(np.mean(list(b.values()))), 4)] += 1
    s = summarize_pairs(pairs, [1.0, 2.0, 3.0, 4.0])
    s.update({"papers": paper_n, "papers_up": round(paper_up / paper_n, 4), "papers_down": round(paper_down / paper_n, 4),
              "source": "Paper Copilot snapshots"})
    out["years"][str(CUR)] = s
    out["profiles"] = {k: sorted([[m, c] for m, c in v.items()]) for k, v in profiles.items() if sum(v.values()) >= 30}

    # timelines: share of day-one reviews raised / lowered by each snapshot
    for y, dates in TIMELINE.items():
        base = load_snap(cache, y, dates[0])
        rows = []
        for date in dates[1:] + (["final"] if y == CUR else []):
            snap = now if date == "final" else load_snap(cache, y, date)
            up = down = n = 0
            mean_sum = 0.0; mean_n = 0
            for pid, rec in base.items():
                a = per_review(rec); b = per_review(snap.get(pid, {}))
                if not a or not b:
                    continue
                for r, v in a.items():
                    if r in b:
                        n += 1; up += b[r] > v; down += b[r] < v
            rows.append({"date": date if date != "final" else dt.date.today().isoformat(),
                         "up": round(up / n, 4), "down": round(down / n, 4), "n": n})
        out["timeline"][str(y)] = {"base": dates[0], "rows": rows}
    return out


# ----------------------------------------------------------------------------- 24-hour score rises

# Rebuttal deadline per year (the last day reviewers could change scores in the discussion).
HAZARD_DEADLINE = {2025: "2024-12-02", 2027: "2026-11-19"}
POSITIONS = ["below", "with", "above"]
DL_MIN, DL_MAX = -1, 10   # days-left buckets: "after the deadline" .. "10 or more days before"


def per_review_field(rec, field):
    ids = str(rec.get("r", "")).split(";")
    vals = str(rec.get(field, "")).split(";")
    if len(ids) != len(vals):
        return {}
    out = {}
    for i, v in zip(ids, vals):
        try:
            out[i] = float(v)
        except ValueError:
            pass
    return out


def assign_ids(snaps, dates):
    """Give reviews stable ids across snapshots when the source has no reviewer ids.

    Reviews on a paper are matched day to day by their scores: first all five
    (rating, confidence, soundness, presentation, contribution), then the four
    sub-scores without the rating, then the closest sub-score profile with the same
    confidence. This follows the idea of iclr-insights' reviewer tracing.
    """
    fields = ["rating", "confidence", "soundness", "presentation", "contribution"]
    tracked, counter, out = {}, {}, {}

    def num(x):
        try:
            return float(x)
        except ValueError:
            return 0.0

    for d in dates:
        new = {}
        for pid, rec in snaps[d].items():
            cols = [str(rec.get(f, "")).split(";") for f in fields]
            n = len(cols[0]) if rec.get("rating") else 0
            if n == 0:
                new[pid] = {"s": rec.get("s"), "r": "", "rating": ""}
                continue
            tup = [tuple(c[i] if len(c) == n else "" for c in cols) for i in range(n)]
            prev = tracked.get(pid, [])
            ids, free = [None] * n, list(range(len(prev)))
            for test in (lambda a, b: a == b, lambda a, b: a[1:] == b[1:]):
                for i, t in enumerate(tup):
                    if ids[i] is None:
                        for j in free:
                            if test(prev[j][1], t):
                                ids[i] = prev[j][0]; free.remove(j); break
            for i, t in enumerate(tup):
                if ids[i] is None and free:
                    same = [j for j in free if prev[j][1][1] == t[1]] or free
                    j = min(same, key=lambda j: sum(abs(num(a) - num(b)) for a, b in zip(prev[j][1][2:], t[2:])))
                    ids[i] = prev[j][0]; free.remove(j)
            for i in range(n):
                if ids[i] is None:
                    counter[pid] = counter.get(pid, 0) + 1
                    ids[i] = f"t{counter[pid]}"
            tracked[pid] = [(ids[i], tup[i]) for i in range(n)]
            new[pid] = {"s": rec.get("s"), "r": ";".join(ids), "rating": ";".join(t[0] for t in tup)}
        out[d] = new
    return out


def hazard_features(dl, pos, z, raised):
    x = [0.0] * (DL_MAX - DL_MIN + 1)
    x[min(max(dl, DL_MIN), DL_MAX) - DL_MIN] = 1.0
    x += [1.0 if pos == p else 0.0 for p in POSITIONS[1:]]   # "below" is the reference
    x += [z, 1.0 if raised else 0.0]
    return x


def build_hazard(cache, final_cur):
    """Daily chance that a review's score is raised during the rebuttal, by year."""
    out = {"years": {}, "deadline": HAZARD_DEADLINE, "dl_min": DL_MIN, "dl_max": DL_MAX, "positions": POSITIONS}
    data = {}
    for Y, deadline in HAZARD_DEADLINE.items():
        dates = sorted(f[len(f"iclr{Y}_"):-5] for f in os.listdir(os.path.join(cache, "snap")) if f.startswith(f"iclr{Y}_"))
        snaps = {d: load_snap(cache, Y, d) for d in dates}
        if Y == CUR:
            dates.append(dt.date.today().isoformat()); snaps[dates[-1]] = final_cur
        if not any(v.get("r") for v in snaps[dates[0]].values()):
            snaps = assign_ids(snaps, dates)
        # start on the first day by which nearly all reviews were out
        rated = {d: sum(1 for v in snaps[d].values() if v.get("rating")) for d in dates}
        dates = dates[next(i for i, d in enumerate(dates) if rated[d] >= 0.95 * max(rated.values())):]
        base = snaps[dates[0]]
        init, allv = {}, []
        for pid, rec in base.items():
            a = per_review(rec)
            if not a:
                continue
            for rid, v in a.items():
                others = [a[o] for o in a if o != rid]
                pos = position(v, others)
                init[(pid, rid)] = (v, "with" if pos == "only" else pos)
                allv.append(v)
        allv = np.array(allv)
        zmap = {float(u): float(norm.ppf(((allv < u).sum() + 0.5 * (allv == u).sum()) / len(allv))) for u in np.unique(allv)}
        dd = dt.date.fromisoformat(deadline)
        raised, X, yv, wv, intervals = set(), [], [], [], []
        for d0, d1 in zip(dates[:-1], dates[1:]):
            gap = (dt.date.fromisoformat(d1) - dt.date.fromisoformat(d0)).days
            dl = (dd - dt.date.fromisoformat(d0)).days
            s0, s1 = snaps[d0], snaps[d1]
            cnt = {p: [0, 0] for p in POSITIONS}
            for pid, rec in s0.items():
                a = per_review(rec); b = per_review(s1.get(pid, {}))
                if not a or not b:
                    continue
                for rid, v in a.items():
                    if rid not in b or (pid, rid) not in init:
                        continue
                    ev = b[rid] > v
                    sc, pos = init[(pid, rid)]
                    cnt[pos][0] += 1; cnt[pos][1] += int(ev)
                    # a raise seen across a g-day gap is spread evenly over its g days (weights 1/g)
                    for k in range(gap):
                        X.append(hazard_features(dl - k, pos, zmap[sc], (pid, rid) in raised)); yv.append(int(ev))
                        wv.append(1.0 / gap if ev else 1.0)
                    if ev:
                        raised.add((pid, rid))
            intervals.append({"date": d0, "gap": gap, "days_left": dl,
                              "by_pos": {p: [cnt[p][0], cnt[p][1]] for p in POSITIONS}})
        data[Y] = (np.array(X), np.array(yv), np.array(wv))
        out["years"][str(Y)] = {"intervals": intervals, "zmap": {str(k): round(v, 4) for k, v in zmap.items()}}
        print("hazard", Y, "rows", len(yv), "raised", int(np.sum(yv)), flush=True)
    # cross-year test, then a model fit on both years
    tests = []
    yrs = list(HAZARD_DEADLINE)
    for tr, te in ((yrs[0], yrs[1]), (yrs[1], yrs[0])):
        m = LogisticRegression(C=1.0, max_iter=3000).fit(data[tr][0], data[tr][1], sample_weight=data[tr][2])
        p = m.predict_proba(data[te][0])[:, 1]
        y, w = data[te][1], data[te][2]
        tests.append({"train": tr, "test": te, "auc": round(float(roc_auc_score(y, p, sample_weight=w)), 4),
                      "brier": round(float(brier_score_loss(y, p, sample_weight=w)), 5),
                      "base_brier": round(float(brier_score_loss(y, np.full(len(y), np.average(y, weights=w)), sample_weight=w)), 5),
                      "pred_rate": round(float(np.average(p, weights=w)), 4), "true_rate": round(float(np.average(y, weights=w)), 4)})
        print("hazard test", tests[-1], flush=True)
    Xa = np.vstack([data[y][0] for y in yrs]); ya = np.concatenate([data[y][1] for y in yrs]); wa = np.concatenate([data[y][2] for y in yrs])
    m = LogisticRegression(C=1.0, max_iter=3000).fit(Xa, ya, sample_weight=wa)
    out["coef"] = [round(float(c), 5) for c in m.coef_[0]]
    out["intercept"] = round(float(m.intercept_[0]), 5)
    out["tests"] = tests
    return out


# ----------------------------------------------------------------------------- other conferences (accepted papers only)

VENUES = [("NeurIPS", 2021, "nips2021"), ("NeurIPS", 2023, "nips2023"), ("NeurIPS", 2024, "nips2024"), ("NeurIPS", 2025, "nips2025"),
          ("ICML", 2025, "icml2025"), ("ICML", 2026, "icml2026")]
TIER_RANK = {"Poster": 0, "Spotlight": 1, "Oral": 2}


def load_venue(cache, fname):
    with open(os.path.join(cache, "other", fname + ".json")) as f:
        raw = json.load(f)
    rows = []
    for p in raw:
        if p.get("track", "main") != "main" or p.get("status") not in TIER_RANK:
            continue
        r = clean(parse_list(p.get("rating") or p.get("recommendation")))
        if not r:
            continue
        rows.append({"mean": float(np.mean(r)), "mn": min(r), "mx": max(r), "tier": TIER_RANK[p["status"]], "key": ";".join(str(int(x)) if float(x).is_integer() else str(x) for x in sorted(r, reverse=True))})
    d = pd.DataFrame(rows)
    for c in ("mean", "mn", "mx"):
        d["z_" + c] = rank_normal(d[c].values)
    return d


def build_venues(cache):
    out = []
    data = {}
    for name, year, f in VENUES:
        if not os.path.exists(os.path.join(cache, "other", f + ".json")):
            continue
        d = load_venue(cache, f)
        data[(name, year)] = d
        scale = sorted({float(x) for k in d.key for x in k.split(";")})
        rec = {"venue": name, "year": year, "n": int(len(d)), "scale": scale,
               "counts": {"poster": int((d.tier == 0).sum()), "spotlight": int((d.tier == 1).sum()), "oral": int((d.tier == 2).sum())},
               "z": {c: ecdf_table(d[c].values) for c in ("mean", "mn", "mx")}, "models": {}}
        for tname, thr in (("spotlight_or_oral", 1), ("oral", 2)):
            y = (d.tier >= thr).astype(int)
            if y.sum() < 20:
                continue
            m = LogisticRegression(C=100, max_iter=5000).fit(d[["z_mean", "z_mn", "z_mx"]].values, y)
            rec["models"][tname] = {"w": [round(float(x), 4) for x in m.coef_[0]], "b": round(float(m.intercept_[0]), 4),
                                    "auc_in": round(float(roc_auc_score(y, m.decision_function(d[["z_mean", "z_mn", "z_mx"]].values))), 4)}
        # tier shares by mean-score bin, for the chart
        b = (np.floor(d["mean"] * 2) / 2).round(2)
        t = d.groupby([b, d.tier]).size().unstack(fill_value=0)
        rec["bins"] = [[float(k)] + [int(t.loc[k].get(i, 0)) for i in (0, 1, 2)] for k in t.index]
        out.append(rec)
        print("venue", name, year, rec["n"], rec["counts"], {k: v["auc_in"] for k, v in rec["models"].items()}, flush=True)
    # next-year test: fit on one year of a conference, score the next year it has
    for i, rec in enumerate(out):
        nxt = next((r for r in out[i + 1:] if r["venue"] == rec["venue"]), None)
        if not nxt:
            continue
        d1 = data[(nxt["venue"], nxt["year"])]
        for tname, thr in (("spotlight_or_oral", 1), ("oral", 2)):
            if tname not in rec["models"]:
                continue
            w = np.array(rec["models"][tname]["w"]); y = (d1.tier >= thr).astype(int)
            if y.sum() < 20:
                continue
            rec["models"][tname]["auc_next"] = round(float(roc_auc_score(y, d1[["z_mean", "z_mn", "z_mx"]].values @ w)), 4)
            rec["models"][tname]["next_year"] = nxt["year"]
    return out


# ----------------------------------------------------------------------------- areas

def build_areas(years, active):
    # pooled 2024-2026 area effect on acceptance, holding score rank fixed
    rows = []
    for y in (2024, 2025, 2026):
        d = years[y]
        rows.append(d[d.status.isin(DECIDED) & d.z_mean.notna() & (d.area != "")][["year", "area", "z_mean", "z_mn", "z_mx", "acc"]])
    D = pd.concat(rows)
    counts = D.area.value_counts()
    keep = counts[counts >= 150].index
    D = D[D.area.isin(keep)]
    X = pd.concat([D[["z_mean", "z_mn", "z_mx"]], pd.get_dummies(D.year, prefix="y").astype(float),
                   pd.get_dummies(D.area).astype(float)], axis=1)
    m = LogisticRegression(C=1.0, max_iter=5000, fit_intercept=False).fit(X, D.acc.astype(int))
    coef = dict(zip(X.columns, m.coef_[0]))
    area_names = sorted(keep)
    base = np.mean([coef[a] for a in area_names])
    # bootstrap for intervals
    boot = collections.defaultdict(list)
    rng = np.random.default_rng(7)
    for _ in range(40):
        idx = rng.integers(0, len(D), len(D))
        Db = D.iloc[idx]
        Xb = X.iloc[idx]
        mb = LogisticRegression(C=1.0, max_iter=3000, fit_intercept=False).fit(Xb, Db.acc.astype(int))
        cb = dict(zip(X.columns, mb.coef_[0]))
        bb = np.mean([cb[a] for a in area_names])
        for a in area_names:
            boot[a].append(cb[a] - bb)
    past = []
    for a in area_names:
        lo, hi = np.percentile(boot[a], [5, 95])
        past.append({"area": a, "n": int(counts[a]), "effect": round(float(coef[a] - base), 4),
                     "lo": round(float(lo), 4), "hi": round(float(hi), 4)})
    past.sort(key=lambda r: r["effect"])
    # 2027 now
    now = []
    for a, g in active.groupby("area"):
        if len(g) < 200 or not a:
            continue
        now.append({"area": a, "n": int(len(g)), "mean": round(float(g["mean"].mean()), 4),
                    "expected_accepts": round(float(g.p.sum()), 1), "share": round(float(g.p.mean()), 4)})
    now.sort(key=lambda r: -r["share"])
    return {"past": past, "now": now}


# ----------------------------------------------------------------------------- papers

def build_papers(cache, cur, active):
    first = load_snap(cache, CUR, FIRST_SNAPSHOT[CUR])
    numbers = {}
    radar = os.path.join(cache, "radar_papers.json")
    if os.path.exists(radar):
        with open(radar) as f:
            rp = json.load(f)
        ci = rp["columns"].index("forum"); ni = rp["columns"].index("number")
        numbers = {row[ci]: row[ni] for row in rp["rows"]}
    areas = sorted({a for a in active.area if a})
    aidx = {a: i for i, a in enumerate(areas)}
    rows = []
    for _, p in active.iterrows():
        rec0 = per_review(first.get(p.id, {})) or {}
        r_now = p.ratings
        r0 = [rec0.get(rid) for rid in p.rev_ids] if len(p.rev_ids) == len(r_now) else [None] * len(r_now)

        def enc(vals):
            return "".join("-" if (v is None or (isinstance(v, float) and math.isnan(v))) else str(int(v)) for v in vals)

        rows.append([p.id, numbers.get(p.id), p.title, aidx.get(p.area, -1), enc(r_now), enc(r0),
                     enc(p.confidence), enc(p.soundness), enc(p.presentation), enc(p.informativeness)])
    return {"columns": ["forum", "number", "title", "area", "r", "r0", "conf", "snd", "pres", "inf"],
            "areas": areas, "rows": rows}


if __name__ == "__main__":
    main()
