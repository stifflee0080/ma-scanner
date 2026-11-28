"""전 종목 스캔 → 웹앱용 JSON 생성.

사용:
  python scanner/scan.py --out site/data           # 실데이터
  python scanner/scan.py --out site/data --demo    # 합성 데이터(오프라인 테스트)
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from data import fetch_all, get_listing, make_demo  # noqa: E402
from signals import DEFAULT_PERIODS, analyze, compact_chart, flags_for  # noqa: E402

KST = dt.timezone(dt.timedelta(hours=9))


def dump(path: Path, obj) -> None:
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="site/data")
    ap.add_argument("--demo", action="store_true")
    ap.add_argument("--bars", type=int, default=500, help="종목별 수집 일봉 수")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--periods", default=",".join(map(str, DEFAULT_PERIODS)))
    ap.add_argument("--limit", type=int, default=0, help="테스트용 종목 수 제한")
    a = ap.parse_args()

    periods = tuple(sorted({int(x) for x in a.periods.split(",") if x.strip()}))
    out = Path(a.out)
    if out.exists():
        shutil.rmtree(out)
    (out / "c").mkdir(parents=True)

    if a.demo:
        listing, data = make_demo()
        source = "DEMO"
    else:
        listing, source = get_listing()
        codes = listing["code"].tolist()[: a.limit or None]
        data = fetch_all(codes, count=a.bars, workers=a.workers)

    rows, last_dates = [], []
    for r in listing.itertuples(index=False):
        df = data.get(r.code)
        f = analyze(df, periods) if df is not None else None
        if f is None:
            continue
        f.update({"c": r.code, "n": r.name, "m": r.market,
                  "cap": None if r.marcap != r.marcap else round(float(r.marcap)),
                  **flags_for(r.code, r.name, r.dept)})
        rows.append(f)
        last_dates.append(f["d"])
        dump(out / "c" / f"{r.code}.json", compact_chart(df, a.bars))

    if not rows:
        print("분석 가능한 종목이 없습니다.", file=sys.stderr)
        return 1

    asof = max(set(last_dates), key=last_dates.count)  # 가장 많은 종목의 마지막 거래일
    meta = {
        "asof": asof,
        "generated": dt.datetime.now(KST).strftime("%Y-%m-%d %H:%M KST"),
        "source": source,
        "periods": list(periods),
        "count": len(rows),
        "listed": int(len(listing)),
    }
    dump(out / "meta.json", meta)
    dump(out / "stocks.json", rows)

    top = sorted((x for x in rows if x["sp"] is not None and not x["pref"] and not x["spac"]),
                 key=lambda x: x["sp"])[:10]
    print(f"[done] {meta}")
    for x in top:
        print(f"  {x['n']}({x['c']}) 밀집도 {x['sp']}% 상단대비 {x['vt']}%")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
