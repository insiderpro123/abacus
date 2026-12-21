"""Inside Track V2: monthly forecast snapshots, for Forecast vs actual on the KPIs page.

The first time Inside Track is opened in a month, it saves the forecast as it stands then:
cash in and revenue by month, weighted by confidence exactly as on Financials (cash in = every
cash category after drawdown offsets; revenue = P&L revenue plus V1's year-end figures), from
that month to 23 months ahead. The page later sets each finished month's saved forecasts
against what the packages say for that month now.

Nothing is backfilled: a month with no saved forecast stays blank.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict

from . import model, store

AHEAD = 24      # months saved in each snapshot, starting with the month it is taken in


def month_key(m: int) -> str:
    return model.key_from_mi(m)


def has(data: dict, today: dt.date) -> bool:
    k = month_key(model.mi(today))
    return any(f.get("month") == k for f in data.get("forecasts") or [])


def snapshot(data: dict, today: dt.date) -> dict:
    res = model.compute(data["packages"])
    a = model.mi(today)
    z = a + AHEAD - 1
    cash, rev = defaultdict(float), defaultdict(float)
    for p in data["packages"]:
        if p.get("nullified"):
            continue
        r = res[p["id"]]
        for m, cats in r["cash"].items():
            if a <= m <= z:
                cash[m] += sum(cats.values())
        for part in (r["rev"], r["ye"]):
            for m, v in part.items():
                if a <= m <= z:
                    rev[m] += v
    tidy = lambda d: {month_key(m): round(v, 2) for m, v in sorted(d.items()) if round(v, 2)}  # noqa: E731
    return {"month": month_key(a), "taken": store.now().isoformat(),
            "who": store.who(), "cash": tidy(cash), "rev": tidy(rev)}


def ensure(data: dict, today: dt.date) -> bool:
    """Save this month's forecast unless one is already saved (another PC may have saved it)."""
    if has(data, today):
        return False
    snap = snapshot(data, today)
    data.setdefault("forecasts", []).append(snap)
    y, mo = divmod(model.mi(today), 12)
    store.log_change(data, "Forecast", None, {}, note=f"Forecast saved for {dt.date(y, mo + 1, 1):%b %Y} onwards")
    return True
