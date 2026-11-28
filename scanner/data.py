"""데이터 수집: 국내 전 종목 리스트 + 일봉(네이버 수정주가).

KRX(data.krx.co.kr)는 2025년부터 비로그인 요청을 막는 경우가 많아,
로그인 없이 동작하는 네이버 데이터를 기본으로 쓰고 FDR/pykrx는 보조로 둡니다.
"""
from __future__ import annotations

import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import numpy as np
import pandas as pd
import requests

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Referer": "https://finance.naver.com/",
}
LISTING_COLS = ["code", "name", "market", "marcap", "dept"]


def _session() -> requests.Session:
    s = requests.Session()
    s.headers.update(HEADERS)
    return s


# ---------------------------------------------------------------- 종목 리스트
def _listing_fdr() -> pd.DataFrame:
    import FinanceDataReader as fdr

    df = fdr.StockListing("KRX")
    df = df.rename(columns={"Code": "code", "Name": "name", "Market": "market",
                            "Marcap": "marcap", "Dept": "dept"})
    df = df[df["market"].isin(["KOSPI", "KOSDAQ", "KOSDAQ GLOBAL"])].copy()
    df["market"] = df["market"].replace({"KOSDAQ GLOBAL": "KOSDAQ"})
    df["marcap"] = pd.to_numeric(df["marcap"], errors="coerce") / 1e8  # 억원
    if "dept" not in df:
        df["dept"] = ""
    df["dept"] = df["dept"].fillna("").astype(str)
    if len(df) < 1000:
        raise RuntimeError(f"FDR listing too small: {len(df)}")
    return df[LISTING_COLS]


def _listing_naver() -> pd.DataFrame:
    s = _session()
    rows, seen = [], set()
    for sosok, mkt in ((0, "KOSPI"), (1, "KOSDAQ")):
        for page in range(1, 80):
            r = s.get("https://finance.naver.com/sise/sise_market_sum.naver",
                      params={"sosok": sosok, "page": page}, timeout=15)
            html = r.content.decode("euc-kr", "replace")
            new = 0
            for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
                m = re.search(r'code=(\d{6})"[^>]*class="tltle">([^<]+)<', tr)
                if not m or m.group(1) in seen:
                    continue
                cells = [re.sub(r"<[^>]+>|\s+", " ", c).strip()
                         for c in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]
                marcap = np.nan
                if len(cells) > 6:  # N,종목명,현재가,전일비,등락률,액면가,시가총액(억)...
                    try:
                        marcap = float(cells[6].replace(",", ""))
                    except ValueError:
                        pass
                seen.add(m.group(1))
                rows.append((m.group(1), m.group(2).strip(), mkt, marcap, ""))
                new += 1
            if new == 0:  # 마지막 페이지를 지나면 신규 종목이 없음
                break
            time.sleep(0.1)
    df = pd.DataFrame(rows, columns=LISTING_COLS)
    if len(df) < 1000:
        raise RuntimeError(f"Naver listing too small: {len(df)}")
    return df


def _listing_pykrx() -> pd.DataFrame:
    # KRX_ID / KRX_PW 환경변수가 있으면 동작
    from pykrx import stock

    rows = []
    for mkt in ("KOSPI", "KOSDAQ"):
        for t in stock.get_market_ticker_list(market=mkt):
            rows.append((t, stock.get_market_ticker_name(t), mkt, np.nan, ""))
    return pd.DataFrame(rows, columns=LISTING_COLS)


def _with_timeout(fn, sec: float):
    """응답 없는 외부 라이브러리 호출이 전체 작업을 멈추지 않도록 제한 시간을 둡니다."""
    box: dict = {}

    def run():
        try:
            box["v"] = fn()
        except Exception as e:  # noqa: BLE001
            box["e"] = e

    t = threading.Thread(target=run, daemon=True)
    t.start()
    t.join(sec)
    if t.is_alive():
        raise TimeoutError(f"{sec:.0f}초 초과")
    if "e" in box:
        raise box["e"]
    return box["v"]


def get_listing(log=print) -> tuple[pd.DataFrame, str]:
    errors = []
    for name, fn, sec in (("FinanceDataReader", _listing_fdr, 90),
                          ("Naver", _listing_naver, 300),
                          ("pykrx", _listing_pykrx, 300)):
        try:
            df = _with_timeout(fn, sec)
            df = df.dropna(subset=["code"]).drop_duplicates("code")
            df["code"] = df["code"].astype(str).str.zfill(6)
            log(f"[listing] {name}: {len(df)}종목")
            return df.reset_index(drop=True), name
        except Exception as e:  # noqa: BLE001
            errors.append(f"{name}: {e}")
            log(f"[listing] {name} 실패 → {e}")
    raise RuntimeError("종목 리스트를 가져오지 못했습니다: " + " | ".join(errors))


# ---------------------------------------------------------------- 일봉
def _ohlcv_naver(s: requests.Session, code: str, count: int) -> pd.DataFrame | None:
    r = s.get("https://fchart.stock.naver.com/sise.nhn",
              params={"symbol": code, "timeframe": "day", "count": count,
                      "requestType": 0}, timeout=15)
    items = re.findall(r'data="([^"]+)"', r.text)
    if not items:
        return None
    df = pd.DataFrame([x.split("|") for x in items],
                      columns=["Date", "Open", "High", "Low", "Close", "Volume"])
    df["Date"] = pd.to_datetime(df["Date"], format="%Y%m%d")
    df = df.set_index("Date").apply(pd.to_numeric, errors="coerce")
    return df.dropna(subset=["Close"])


def fetch_ohlcv(s: requests.Session, code: str, count: int) -> pd.DataFrame | None:
    for attempt in range(3):
        try:
            df = _ohlcv_naver(s, code, count)
            if df is not None and len(df):
                return df
        except Exception:  # noqa: BLE001
            time.sleep(0.5 * (attempt + 1))
    return None


def fetch_all(codes: list[str], count: int = 500, workers: int = 8,
              log=print) -> dict[str, pd.DataFrame]:
    out: dict[str, pd.DataFrame] = {}
    sessions = [_session() for _ in range(workers)]
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(fetch_ohlcv, sessions[i % workers], c, count): c
                for i, c in enumerate(codes)}
        for i, f in enumerate(as_completed(futs), 1):
            df = f.result()
            if df is not None and len(df):
                out[futs[f]] = df
            if i % 250 == 0 or i == len(codes):
                log(f"[ohlcv] {i}/{len(codes)} ({time.time() - t0:.0f}s), 성공 {len(out)}")
    return out


# ---------------------------------------------------------------- 데모 데이터
def make_demo(n: int = 300, days: int = 500, seed: int = 7):
    """오프라인 테스트용 합성 데이터(밀집·돌파·정배열·하락·랜덤 패턴 혼합)."""
    rng = np.random.default_rng(seed)
    dates = pd.bdate_range(end=pd.Timestamp.today().normalize(), periods=days)
    rows, data = [], {}
    for i in range(n):
        kind = i % 7
        code = f"{(i * 37 + 1000) % 100000:05d}0"
        if i % 41 == 0:
            code = code[:5] + "5"  # 우선주 형태
        name = f"데모{['밀집', '밀집돌파', '상승', '하락', '랜덤', '퍼펙트', '주의'][kind]}{i:03d}"
        if i % 53 == 0:
            name = f"데모스팩{i}호"
        p = np.empty(days)
        p[0] = np.log(rng.uniform(3000, 150000))
        drift = rng.normal(0.002, 0.001) * (1 if rng.random() > 0.5 else -1)
        level = None
        for t in range(1, days):
            if kind == 6:  # 상승(완전정배열) → 하락 S → 반등 → M → 반등 → L (종목마다 진행 정도 다름)
                cut = days - 200 + (i % 5) * 0
                segs = [(cut, 0.0035), (cut + 45, -0.007), (cut + 75, 0.0045),
                        (cut + 125, -0.006), (cut + 165, 0.006), (days, -0.006)]
                stop = days - (i % 4) * 25  # 일부는 앞 단계에서 멈춤
                if t >= stop:
                    mu = -0.0005
                else:
                    mu = next(m for e, m in segs if t < e)
                step = mu + rng.normal(0, 0.009)
            elif kind == 5:  # 횡보 → 상승(60/240 GC) → 눌림 횡보 → 일부 재상승
                ph = t - (days - 240)
                if ph < 0:
                    step = rng.normal(-0.0002, 0.009)
                elif ph < 120:
                    step = 0.004 + rng.normal(0, 0.009)
                elif ph < 228 or i % 12 != 5:
                    step = -0.0003 + rng.normal(0, 0.008)
                else:
                    step = 0.008 + rng.normal(0, 0.006)
            elif kind in (0, 1) and t >= days - 300:
                level = p[t - 1] if level is None else level
                step = -0.06 * (p[t - 1] - level) + rng.normal(0, 0.012)
                if kind == 1 and t >= days - 4:
                    step = 0.035 + rng.normal(0, 0.005)
            elif kind == 2:
                step = 0.0015 + rng.normal(0, 0.015)
            elif kind == 3:
                step = -0.0015 + rng.normal(0, 0.015)
            else:
                step = (drift if kind in (0, 1) else 0) + rng.normal(0, 0.018)
            p[t] = p[t - 1] + step
        close = np.round(np.exp(p))
        opn = np.round(np.r_[close[0], close[:-1]] * (1 + rng.normal(0, 0.004, days)))
        high = np.maximum(opn, close) * (1 + np.abs(rng.normal(0, 0.008, days)))
        low = np.minimum(opn, close) * (1 - np.abs(rng.normal(0, 0.008, days)))
        vol = np.round(rng.lognormal(np.log(rng.uniform(5e4, 2e6)), 0.4, days))
        if kind == 1:
            vol[-4:] *= 3.5
        data[code] = pd.DataFrame({"Open": opn, "High": np.round(high), "Low": np.round(low),
                                   "Close": close, "Volume": vol}, index=dates)
        rows.append((code, name, "KOSPI" if i % 3 == 0 else "KOSDAQ",
                     float(np.round(rng.uniform(150, 80000))), ""))
    return pd.DataFrame(rows, columns=LISTING_COLS), data
