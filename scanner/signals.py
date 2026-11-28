"""이동평균 지표 계산: 밀집도·밀집 돌파·정배열·골든크로스 등.

밀집도(%) = (이평선 중 최댓값 − 최솟값) ÷ 이평선 평균 × 100
값이 작을수록 5·20·60·120·240일선이 한 점에 모여 있다는 뜻입니다.
"""
from __future__ import annotations

import math
import re

import numpy as np
import pandas as pd

DEFAULT_PERIODS = (5, 20, 60, 120, 240)
SPREAD_HISTORY = 60   # 웹앱에서 '밀집 지속일'을 임계값별로 계산하려고 보내는 일수
CROSS_LOOKBACK = 120  # 골든크로스 탐색 범위(거래일)

ETF_BRANDS = ("KODEX", "TIGER", "KBSTAR", "RISE", "ACE", "SOL", "HANARO", "ARIRANG",
              "KOSEF", "PLUS", "KIWOOM", "TIMEFOLIO", "WOORI", "BNK", "FOCUS", "TREX",
              "VITA", "UNICORN", "KoAct", "1Q", "WON", "TRUSTON", "마이다스", "에셋플러스",
              "파워", "마이티", "히어로즈", "흥국", "DAISHIN343", "KCGI")
_PREF_RE = re.compile(r"(우|우B|우C|\d우B?)$")


def _days_since_last(mask: np.ndarray) -> int | None:
    idx = np.flatnonzero(mask)
    return int(len(mask) - 1 - idx[-1]) if len(idx) else None


def _trailing_run(mask: np.ndarray) -> int:
    if not len(mask) or not mask[-1]:
        return 0
    rev = mask[::-1]
    return len(mask) if rev.all() else int(np.argmin(rev))


def _r(x, nd=2):
    if x is None:
        return None
    x = float(x)
    return None if math.isnan(x) or math.isinf(x) else round(x, nd)


def flags_for(code: str, name: str, dept: str = "") -> dict:
    up = name.upper()
    return {
        "pref": int(bool(_PREF_RE.search(name)) or (code[-1:] != "0")),
        "spac": int("스팩" in name),
        "etf": int(up.startswith(tuple(b.upper() for b in ETF_BRANDS)) or "ETN" in up),
        "mgmt": int("관리" in (dept or "")),
    }


def analyze(df: pd.DataFrame, periods=DEFAULT_PERIODS) -> dict | None:
    periods = tuple(sorted(periods))
    if df is None or len(df) < max(periods) + 2:
        return None
    c = df["Close"].to_numpy(float)
    v = df["Volume"].to_numpy(float)
    cs = pd.Series(c)
    M = np.column_stack([cs.rolling(p).mean().to_numpy() for p in periods])
    valid = ~np.isnan(M).any(axis=1)
    mx, mn, avg = M.max(axis=1), M.min(axis=1), M.mean(axis=1)
    spread = np.where(valid, (mx - mn) / avg * 100, np.nan)

    # 밀집 상단(가장 높은 이평선) 상향 돌파
    above_top = valid & (c > mx)
    prev_above = np.r_[False, above_top[:-1]]
    prev_valid = np.r_[False, valid[:-1]]
    cross_top = above_top & ~prev_above & prev_valid
    breakout = _days_since_last(cross_top) if above_top[-1] else None

    # 정배열: 단기 > … > 장기
    aligned = valid & np.all(np.diff(M, axis=1) < 0, axis=1)

    # 인접 이평선 골든크로스(최근 CROSS_LOOKBACK일 이내 마지막 교차까지 경과일)
    gc = {}
    for i in range(len(periods) - 1):
        s_, l_ = M[:, i], M[:, i + 1]
        ok = ~np.isnan(s_) & ~np.isnan(l_)
        up = ok & (s_ > l_)
        cross = up & ~np.r_[False, up[:-1]] & np.r_[False, ok[:-1]]
        d = _days_since_last(cross)
        gc[f"{periods[i]}_{periods[i + 1]}"] = d if (d is not None and d <= CROSS_LOOKBACK) else None

    long_ma = M[:, -1]
    slope = (long_ma[-1] / long_ma[-21] - 1) * 100 if len(c) > max(periods) + 21 else np.nan
    tv20 = np.nanmean((c * v)[-20:]) / 1e8
    base_v = np.nanmean(v[-21:-1])
    vr = v[-1] / base_v if base_v > 0 else np.nan
    hist = spread[-SPREAD_HISTORY:]
    pz = perfect_zone(c)

    return {
        "d": df.index[-1].strftime("%Y-%m-%d"),
        "px": _r(c[-1], 0),
        "ch": _r((c[-1] / c[-2] - 1) * 100),
        "sp": _r(spread[-1]),
        "sh": [_r(x, 1) for x in hist],
        "vt": _r((c[-1] / mx[-1] - 1) * 100),   # 이평선 상단 대비 현재가 위치(%)
        "vb": _r((c[-1] / mn[-1] - 1) * 100),   # 이평선 하단 대비
        "bk": breakout,
        "al": int(aligned[-1]),
        "ad": _trailing_run(aligned),
        "g": gc,
        "sl": _r(slope),
        "tv": _r(tv20, 1),
        "vr": _r(vr),
        "pz": pz,
    }


def perfect_zone(c: np.ndarray) -> dict | None:
    """퍼펙트존 판정용 원값(임계값은 웹앱에서 조절).

    퍼펙트존: 60일선이 240일선을 골든크로스한 뒤 60일선이 눕고(기울기 둔화),
    먼저 올라갔던 20일선이 60일선 근처로 내려와 눕는 구간 → 이후 재상승.
    """
    if len(c) < 262:
        return None
    cs = pd.Series(c)
    m20, m60, m240 = (cs.rolling(p).mean().to_numpy() for p in (20, 60, 240))
    if np.isnan(m240[-21]):
        return None
    ok = ~np.isnan(m60) & ~np.isnan(m240)
    up = ok & (m60 > m240)
    cross = up & ~np.r_[False, up[:-1]] & np.r_[False, ok[:-1]]
    gap = (m20 / m60 - 1) * 100
    return {
        "gc": _days_since_last(cross) if up[-1] else None,  # 60/240 GC 경과일(현재 60>240일 때만)
        "s60": _r((m60[-1] / m60[-21] - 1) * 100),         # 60일선 20일 기울기(%)
        "s20": _r((m20[-1] / m20[-6] - 1) * 100),          # 20일선 5일 기울기(%)
        "gap": _r(gap[-1]),                                 # 20일선−60일선 간격(%)
        "pk": _r(np.nanmax(gap[-120:])),                    # 최근 120일 20일선 최대 이격(선행 상승)
        "p20": _r((c[-1] / m20[-1] - 1) * 100),            # 현재가−20일선(%)
        "s240": _r((m240[-1] / m240[-21] - 1) * 100),      # 240일선 20일 기울기(%)
        "g6": _r((m60[-1] / m240[-1] - 1) * 100),          # 60일선−240일선 간격(%)
    }


def compact_chart(df: pd.DataFrame, bars: int = 500) -> dict:
    t = df.tail(bars)
    return {
        "d": [int(x.strftime("%Y%m%d")) for x in t.index],
        "o": [int(x) for x in t["Open"].fillna(0)],
        "h": [int(x) for x in t["High"].fillna(0)],
        "l": [int(x) for x in t["Low"].fillna(0)],
        "c": [int(x) for x in t["Close"].fillna(0)],
        "v": [int(x) for x in t["Volume"].fillna(0)],
    }
