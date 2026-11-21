"""Download the raw data behind Paper Forecast and reduce it to compact files.

Sources (all derived from public OpenReview data, CC BY 4.0):
  * Paper Copilot paperlists  - one JSON per ICLR year with final scores and decisions,
    plus its git history, which holds daily snapshots taken during each rebuttal.
  * iclr-insights (Kargaran et al. 2025) - per-reviewer pre/post-rebuttal scores
    for ICLR 2024 and 2025.

Usage:
  python3 -I fetch.py [--cache DIR]

Raw downloads are parsed as data only and deleted after reduction when they are
large snapshot files. Nothing here writes into the published site.
"""

import argparse
import json
import os
import sys
import urllib.request

RAW = "https://raw.githubusercontent.com/papercopilot/paperlists"
MEDIA = "https://media.githubusercontent.com/media/papercopilot/paperlists"
INSIGHTS = "https://raw.githubusercontent.com/papercopilot/iclr-insights/main/dataset"

# Years whose file is stored with Git LFS in paperlists (needs the media host).
LFS_YEARS = {2025, 2026, 2027}
FINAL_YEARS = list(range(2017, 2028))

# Rebuttal-period snapshots (first commit of the day). Dates are commit times (UTC).
SNAPSHOTS = {
    2026: [
        ("2025-11-12", "2f395a539cac7653622e8a8a4e021931d327f6f0"),
        ("2025-11-15", "208c4daee2fa42819ccfe80e928e36217ca3c67a"),
        ("2025-11-19", "ba1d0decdcdcad0d670d3d8d3224123d95851c74"),
        ("2025-11-22", "38ee15f98cba12fbb1b0c6c6fa8cb4b8044e7afd"),
        ("2025-11-25", "5c0fcd1f909abd703701b1a32c48ae33666ff81f"),
        ("2025-11-28", "35cf8098c4e53f09ecd4163ee1787a66be21f684"),
        ("2025-12-04", "c874c869ce2a7c786e0d8cdd7baac06f644737a2"),
    ],
    2025: [
        ("2024-11-12", "c10058d58d6539cb18407c9e94cb60d71dc62ccb"), ("2024-11-13", "5a3fe3eea5fb277c86a49f308150f6e86c0a3346"),
        ("2024-11-14", "e1cc8121112c27fe13d20bcc910af4a2a8864d0f"), ("2024-11-15", "72059929da32c1a42346ed1b89d832a680232570"),
        ("2024-11-16", "6ed0cd090c6ec77305016d14842182f29b699807"), ("2024-11-17", "888b6ae66b350a07768d0d520f5c6355dafa634a"),
        ("2024-11-18", "817c55aa3371d918b71fdb5990b2c2cb7d2813f8"), ("2024-11-19", "3aa82e5c7ee52962ca7457d1877dbdeb0383cb6b"),
        ("2024-11-20", "2575482ca886a180302a4dd6b20a73a7b5ab809b"), ("2024-11-21", "55e99e6c8051818862a0601319e4561b51fd4026"),
        ("2024-11-22", "e6df87d786173f39b52ee964ede61ea0173aabb9"), ("2024-11-23", "11598c67b7fa15f5a7e483bef46e64d8fd7c5d4f"),
        ("2024-11-24", "4eebe1b47d8ba242ebff800e16adde5e90873356"), ("2024-11-25", "7adfe630ca7f17f90554b745ad016280deda7552"),
        ("2024-11-26", "6a96affdc9305e4ba254ad44ad34ef3a2bb57b84"), ("2024-11-27", "e8df667dccd9a13d6a86904a424b12962f438fe5"),
        ("2024-11-28", "6c018b12132cd9f8432810e099fefcea16d07683"), ("2024-11-29", "0a17dea8a450edb990c38ca7ef2bcc02586a8547"),
        ("2024-11-30", "31a658dc0d2f4fca5c527a49fd6a2bbf65931e00"), ("2024-12-01", "e63da44f4680f8768aeb35536f9aba97fa232499"),
        ("2024-12-02", "94aa411cc96f519d290a9b946a86953318b2aaa9"), ("2024-12-03", "b9cfb5dc6704dc564e3de100427e53949bb65e20"),
        ("2024-12-04", "d5c23afe8cbea2f00358acadd1dbf81d436d96aa"), ("2024-12-05", "4bb2fea0d082dc63562f71b9085b30f2481837c3"),
    ],
    2027: [
        ("2026-11-07", "edaae3c76dbfc00d439b18fce75005debfa8361b"),
        ("2026-11-08", "463ed32fe22c419da73ba900d794b9ec25480ec5"),
        ("2026-11-10", "1cdf1e6836e75abaa435c41039f238c3636788ca"),
        ("2026-11-12", "d14c1693c6ac0595a199189aabb6235bb70d264c"),
        ("2026-11-15", "2a56c85a36140b68be4510bc504d169d29a16b05"),
        ("2026-11-17", "df57ba9dd9fa22eff00ab2f26ca04431d0715b94"),
        ("2026-11-09", "76679e53eb7c95f11aad4946f910f0fa78110c3e"),
        ("2026-11-11", "a4c7c17ecafbdc0cbdcdc4d25ae6c8836c39d7d5"),
        ("2026-11-14", "4eaf78245c494f672e529a95bc604ab234f0d623"),
        ("2026-11-16", "1e26bbb61aa668eb84d77155715232f73d8bc2ca"),
        ("2026-11-18", "af5f895fe23031a5d27123dd2bea84b884856a9e"),
        ("2026-11-20", "53a3be1bd587f811f837a60239edda4776164f59"),
    ],
}

# Conferences whose public data covers accepted papers only (scores and tiers).
OTHER_VENUES = ["nips/nips2021", "nips/nips2023", "nips/nips2024", "nips/nips2025", "icml/icml2025", "icml/icml2026"]

SCORE_FIELDS = ["rating", "recommendation", "confidence", "soundness", "presentation",
                "contribution", "informativeness"]


def download(url, dest):
    tmp = dest + ".part"
    req = urllib.request.Request(url, headers={"User-Agent": "paper-forecast-pipeline"})
    with urllib.request.urlopen(req, timeout=600) as r, open(tmp, "wb") as f:
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)
    os.replace(tmp, dest)


def reduce_snapshot(path, out):
    """Keep only id, status, reviewer ids and numeric score strings."""
    with open(path) as f:
        papers = json.load(f)
    keep = {}
    for p in papers:
        if p.get("track", "main") != "main":
            continue
        rec = {"s": p.get("status", ""), "r": p.get("reviewers", "")}
        for k in SCORE_FIELDS:
            if p.get(k):
                rec[k] = p[k]
        keep[p["id"]] = rec
    with open(out, "w") as f:
        json.dump(keep, f, separators=(",", ":"))
    return len(keep)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "cache"))
    args = ap.parse_args()
    cache = args.cache
    for sub in ("final", "snap", "insights"):
        os.makedirs(os.path.join(cache, sub), exist_ok=True)

    for y in FINAL_YEARS:
        dest = os.path.join(cache, "final", f"iclr{y}.json")
        if os.path.exists(dest):
            continue
        base = MEDIA if y in LFS_YEARS else RAW
        print("final", y, flush=True)
        download(f"{base}/main/iclr/iclr{y}.json", dest)

    os.makedirs(os.path.join(cache, "other"), exist_ok=True)
    for f in OTHER_VENUES:
        dest = os.path.join(cache, "other", f.split("/")[1] + ".json")
        if not os.path.exists(dest):
            print("venue", f, flush=True)
            download(f"{RAW}/main/{f}.json", dest)
            with open(dest, "rb") as fh:
                if fh.read(64).startswith(b"version https://git-lfs"):
                    download(f"{MEDIA}/main/{f}.json", dest)

    for name in ("iclr2024_threshold6_7407_reviewers.json", "iclr2025_threshold6_11677_reviewers.json"):
        dest = os.path.join(cache, "insights", name)
        if not os.path.exists(dest):
            print("insights", name, flush=True)
            download(f"{INSIGHTS}/{name}", dest)

    for y, snaps in SNAPSHOTS.items():
        for date, sha in snaps:
            out = os.path.join(cache, "snap", f"iclr{y}_{date}.json")
            if os.path.exists(out):
                continue
            raw = os.path.join(cache, "snap", f"raw_{y}_{date}.json")
            print("snapshot", y, date, flush=True)
            # Older commits stored the file directly; newer ones store an LFS pointer.
            download(f"{RAW}/{sha}/iclr/iclr{y}.json", raw)
            with open(raw, "rb") as f:
                head = f.read(64)
            if head.startswith(b"version https://git-lfs"):
                download(f"{MEDIA}/{sha}/iclr/iclr{y}.json", raw)
            n = reduce_snapshot(raw, out)
            os.remove(raw)
            print("   kept", n, flush=True)


if __name__ == "__main__":
    sys.exit(main())
