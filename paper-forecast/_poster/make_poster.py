"""Build a 36 x 48 in portrait poster PDF from the live Paper Forecast page.

Needs the page served locally (default http://127.0.0.1:8766/) and Playwright.

  python make_poster.py --url http://127.0.0.1:8766/ --out ../_devlog/poster.pdf

Steps: screenshot each chart at 3x, fill poster.html with numbers from data/*.json,
print it to PDF. --reuse-figs skips the screenshots. The script warns when a column's
content is taller than the space it has, and writes a small PNG preview next to the PDF.
"""

import argparse
import asyncio
import json
import os

from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "..", "data")
FIGS = ["hero", "flow", "calib", "curves", "rateChart", "riseChart"]
W_IN, H_IN = 36, 48  # portrait


def fmt(n):
    return f"{round(n):,}"


def pct(p, d=0):
    return f"{100 * p:.{d}f}%"


def numbers():
    meta = json.load(open(os.path.join(DATA, "meta.json")))
    model = json.load(open(os.path.join(DATA, "model.json")))
    hist = json.load(open(os.path.join(DATA, "history.json")))
    reb = json.load(open(os.path.join(DATA, "rebuttal.json")))
    s = next(x for x in meta["summary"] if x["year"] == meta["current"])
    R, N = model["rate"], model["n_reviewed"]
    bt = hist["backtest"]["years"]
    y27 = reb["years"][str(meta["current"])]
    return {
        "N": fmt(s["N"]), "ACTIVE": fmt(s["active"]), "GONE": fmt(s["withdrawn"] + s["desk"]),
        "EXP": fmt(R["median"] * N), "EXP_LO": fmt(R["q10"] * N), "EXP_HI": fmt(R["q90"] * N),
        "RATE": pct(R["median"], 1), "RATE_LO": pct(R["q10"], 1), "RATE_HI": pct(R["q90"], 1),
        "UP": pct(y27["up"]), "PAPERS_UP": pct(y27["papers_up"]),
        "BRIER": f"{sum(r['brier'] for r in bt) / len(bt):.3f}", "BASE": f"{sum(r['base_brier'] for r in bt) / len(bt):.3f}",
        "AUC_LO": f"{min(r['auc'] for r in bt):.2f}", "AUC_HI": f"{max(r['auc'] for r in bt):.2f}",
        "BETA": str(model["beta"]), "DATE": meta["generated"][:10],
        "BELOW": pct(y27["by_position"]["below"]["up"]), "ABOVE": pct(y27["by_position"]["above"]["up"]),
    }


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8766/")
    ap.add_argument("--out", default=os.path.join(HERE, "..", "_devlog", "poster.pdf"))
    ap.add_argument("--reuse-figs", action="store_true", help="keep the chart PNGs already in fig/")
    args = ap.parse_args()
    figdir = os.path.join(HERE, "fig")
    os.makedirs(figdir, exist_ok=True)
    async with async_playwright() as p:
        b = await p.chromium.launch()
        if not args.reuse_figs:
            pg = await b.new_page(viewport={"width": 1200, "height": 1000}, device_scale_factor=3, color_scheme="light")
            await pg.goto(args.url)
            await pg.wait_for_function("document.getElementById('loadstate').textContent.indexOf('loaded') >= 0", timeout=60000)
            await pg.wait_for_timeout(3500)
            # hide chart toolbars for print
            await pg.evaluate("""() => document.querySelectorAll('.chart').forEach(el => {
                const ch = echarts.getInstanceByDom(el); if (ch) ch.setOption({ toolbox: { show: false } }); })""")
            for fid in FIGS:
                el = pg.locator("#" + fid)
                await el.scroll_into_view_if_needed()
                await pg.wait_for_timeout(1200)
                await el.screenshot(path=os.path.join(figdir, fid + ".png"))
        html = open(os.path.join(HERE, "poster.html")).read()
        for k, v in numbers().items():
            html = html.replace("{{" + k + "}}", v)
        filled = os.path.join(HERE, "poster_filled.html")
        open(filled, "w").write(html)
        pp = await b.new_page(viewport={"width": W_IN * 96, "height": H_IN * 96}, device_scale_factor=0.5)
        await pp.goto(args.url.rstrip("/") + "/_poster/poster_filled.html")
        await pp.wait_for_timeout(2500)
        # every column must fit inside the poster
        fits = await pp.evaluate("""() => [...document.querySelectorAll('.col, .poster')].map(el => {
            const kids = [...el.children], r = el.getBoundingClientRect();
            const bottom = kids.length ? Math.max(...kids.map(k => k.getBoundingClientRect().bottom)) : r.bottom;
            return { cls: el.className, room: r.bottom - bottom };
        })""")
        for f in fits:
            room = f["room"] / 96
            print(f"{f['cls']:8s} {'spare' if room >= 0 else 'OVERFLOW'} {abs(room):.2f} in")
        await pp.screenshot(path=os.path.splitext(args.out)[0] + "_preview.png")
        await pp.pdf(path=args.out, width=f"{W_IN}in", height=f"{H_IN}in", print_background=True, margin={"top": "0", "bottom": "0", "left": "0", "right": "0"})
        await b.close()
    print("wrote", os.path.abspath(args.out))


if __name__ == "__main__":
    asyncio.run(main())
