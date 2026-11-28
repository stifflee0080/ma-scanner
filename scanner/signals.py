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
    wv = wave_stage(c, df["High"].to_numpy(float) if "High" in df else c)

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
        "wv": wv,
    }


WAVE_LABEL = {
    "S": "S파동 하락",          # 완전정배열 꼭지 후 5일선이 240일선 하향 이탈
    "S2": "S파동 반등",         # 60일선까지 반등(저항 구간)
    "M": "M파동 하락",          # 60일선 저항 후 S저점 이탈
    "M2": "M파동 반등",         # 240일선까지 반등(저항 구간)
    "L": "L파동 하락",          # 240일선 저항 후 재하락 → 완전역배열 진행
    "R": "완전역배열",          # 5<20<60<120<240 도달
}


def wave_stage(c: np.ndarray, h: np.ndarray) -> dict | None:
    """완전정배열 꼭지 이후 S→M→L 파동 하락 단계 판정(주의종목).

    1) 완전정배열(5>20>60>120>240) 마지막 시점 = 꼭지
    2) 이후 5일선이 240일선을 하향 이탈 → S파동
    3) 60일선까지 반등(고가가 60일선 98% 이상) → S파동 반등
    4) 반등 후 종가가 S저점 이탈 → M파동
    5) 240일선까지 반등 → M파동 반등, 이후 60일선 아래로 재하락 → L파동
    6) 현재 완전역배열 → 완전역배열 도달
    반등 단계에서 저항을 뚫고 올라서거나(종가가 저항선 +3% 위),
    종가가 60·120·240일선을 모두 3% 이상 웃돌면 경고 해제.
    """
    n = len(c)
    if n < 262:
        return None
    cs = pd.Series(c)
    m5, m20, m60, m120, m240 = (cs.rolling(p).mean().to_numpy() for p in (5, 20, 60, 120, 240))
    valid = ~np.isnan(m240)
    bull = valid & (m5 > m20) & (m20 > m60) & (m60 > m120) & (m120 > m240)
    bear = valid & (m5 < m20) & (m20 < m60) & (m60 < m120) & (m120 < m240)
    pk = np.flatnonzero(bull)
    if not len(pk):
        return None
    peak = int(pk[-1])
    below = valid & (m5 < m240)
    brk = np.flatnonzero(below[peak + 1:])
    if not len(brk):
        return None
    t_brk = peak + 1 + int(brk[0])
    last = n - 1

    def first(mask_from: int, cond) -> int | None:
        idx = np.flatnonzero(cond[mask_from:])
        return mask_from + int(idx[0]) if len(idx) else None

    def rebound_to(start: int, ma: np.ndarray, depth: float) -> int | None:
        """start 이후 종가가 ma보다 depth 이상 떨어졌다가 고가가 ma의 98%까지 반등한 첫 시점."""
        low = np.inf
        for t in range(start, n):
            low = min(low, c[t])
            if t >= start + 3 and low <= ma[t] * (1 - depth) and h[t] >= ma[t] * 0.98:
                return t
        return None

    stage, t_stage, s_low, m_low, t_m = "S", t_brk, None, None, None
    touch60 = rebound_to(t_brk, m60, 0.05)
    if touch60 is not None:
        s_low = float(np.min(c[t_brk:touch60 + 1]))
        stage, t_stage = "S2", touch60
        t_m = first(touch60, c < s_low * 0.99)
        if t_m is None:
            if c[last] > m60[last] * 1.03 and m5[last] > m240[last]:
                return None  # 60일선 저항 돌파 → 경고 해제
        else:
            stage, t_stage = "M", t_m
            touch240 = rebound_to(t_m, m240, 0.08)
            if touch240 is not None:
                m_low = float(np.min(c[t_m:touch240 + 1]))
                stage, t_stage = "M2", touch240
                t_l = first(touch240, c < m60)
                if t_l is not None:
                    stage, t_stage = "L", t_l
                elif c[last] > m240[last] * 1.03:
                    return None  # 240일선 저항 돌파 → 경고 해제
    # 60·120·240일선을 모두 3% 이상 회복하면 하락 파동 시나리오 무효(경고 해제)
    if c[last] > max(m60[last], m120[last], m240[last]) * 1.03:
        return None
    if s_low is None and touch60 is None:
        s_low_now = float(np.min(c[t_brk:]))
    else:
        s_low_now = s_low
    if bear[last]:
        run = _trailing_run(bear)
        stage, t_stage = "R", last - run + 1
    if m_low is None and stage in ("M", "M2", "L", "R") and t_m is not None:
        m_low = float(np.min(c[t_m:]))
    return {
        "st": stage,
        "pk": last - peak,          # 완전정배열 꼭지 이후 경과일
        "br": last - t_brk,         # 5/240 하향 이탈 이후 경과일
        "ev": last - t_stage,       # 현재 단계 진입 후 경과일
        "sl": _r(s_low_now, 0),     # S파동 저점
        "ml": _r(m_low, 0),         # M파동 저점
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
