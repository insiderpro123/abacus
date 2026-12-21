"""Inside Track V2: the money rules.

Every figure on screen comes from here. The rules were read off Inside Track V1's own
KPI export (02 Working\\kpi_export_2026_12_14_14_52_25.xlsx) and reproduce its numbers:

  Revenue (net)   Gainshare: impact x gainshare % x (1 - PEPCO %)
                  Fixed fee: fee x (1 - PEPCO %)
                  Drawdown:  amount x (1 - PEPCO %)
  Weighted        revenue x confidence %
  Cash in         first payment = end date + N weeks (N can be negative), then the
                  pattern: Single, Monthly x n, Quarterly x n, 50/25/25, 50/17/17/17
                  (monthly steps), or a Custom list of payments.
  Cash category   Drawdown packages -> Drawdown. Otherwise a payment in a financial
                  year after the end date's year -> Wave, after the start date's
                  year -> Carryover, else New.
  Drawdown offset A drawdown is paid up front, then netted off against the customer's
                  packages marked "part of drawdown", earliest payments first
                  ("Left to right") or latest first ("Right to left").
  Revenue (P&L)   Gainshare in the end date's month; fixed fee spread evenly over the
                  months from start to end. Drawdowns earn no revenue.

Months are held as integer indexes (year * 12 + month - 1) so sums and ranges are cheap.
Financial years start on 1 April.
"""
from __future__ import annotations

import calendar
import datetime as dt
from collections import defaultdict

STAGES = ["Pipeline", "Assessment", "Execution", "Collecting", "Collected"]
TYPES = ["Gainshare", "Fixed Fee", "Drawdown"]
PATTERNS = ["Single", "Monthly", "Quarterly", "50/25/25", "50/17/17/17", "Custom"]
SPLITS = {"50/25/25": [50, 25, 25], "50/17/17/17": [50, 50 / 3, 50 / 3, 50 / 3]}
CASH_CATS = ["Drawdown", "Wave", "Carryover", "New"]
FY_START_MONTH = 4


# ------------------------------------------------------------------ dates / months
def parse_date(s):
    if not s:
        return None
    if isinstance(s, dt.date):
        return s
    try:
        return dt.date.fromisoformat(str(s)[:10])
    except ValueError:
        return None


def mi(d: dt.date) -> int:
    """Month index of a date."""
    return d.year * 12 + d.month - 1


def mi_from_key(key: str) -> int:
    y, m = key.split("-")
    return int(y) * 12 + int(m) - 1


def key_from_mi(m: int) -> str:
    return f"{m // 12:04d}-{m % 12 + 1:02d}"


def fy_of(m: int) -> int:
    """Financial year (by its starting calendar year) holding month index m."""
    y, mo = divmod(m, 12)
    return y if mo + 1 >= FY_START_MONTH else y - 1


def fy_label(fy: int) -> str:
    return f"{fy}/{(fy + 1) % 100:02d}"


def add_months(d: dt.date, n: int) -> dt.date:
    y = d.year + (d.month - 1 + n) // 12
    mo = (d.month - 1 + n) % 12 + 1
    return dt.date(y, mo, min(d.day, calendar.monthrange(y, mo)[1]))


# ------------------------------------------------------------------ one package
def num(v, default=0.0) -> float:
    try:
        if v is None or v == "":
            return default
        return float(v)
    except (TypeError, ValueError):
        return default


def partner_pct(p) -> float:
    return num(p.get("partner_pct")) if p.get("partner") else 0.0


def gross_revenue(p) -> float:
    """Revenue before the PEPCO fee comes off."""
    if p.get("type") == "Gainshare":
        return num(p.get("impact")) * num(p.get("gainshare_pct")) / 100
    return num(p.get("fee"))


def revenue(p) -> float:
    """Net revenue to Insider Pro at 100% confidence."""
    manual = p.get("revenue_manual")
    if manual not in (None, ""):
        return num(manual)
    return gross_revenue(p) * (1 - partner_pct(p) / 100)


def confidence(p) -> float:
    return max(0.0, min(100.0, num(p.get("confidence"), 100))) / 100


def first_payment_date(p):
    end = parse_date(p.get("end"))
    if not end:
        return None
    return end + dt.timedelta(weeks=num(p.get("weeks_to_pay")))


def payments(p) -> list[tuple[dt.date | int, float]]:
    """The package's own payments at 100% confidence, before any drawdown offset.
    Returns (date or month index, amount). Custom payments are month-level."""
    pat = p.get("pattern") or "Single"
    rev = revenue(p)
    if pat == "Custom":
        out = []
        for row in p.get("custom_payments") or []:
            try:
                out.append((mi_from_key(row["month"]), num(row.get("amount"))))
            except (KeyError, ValueError, AttributeError):
                continue
        return out
    p1 = first_payment_date(p)
    if p1 is None:
        return []
    n = max(1, int(num(p.get("payments_n"), 1)))
    if pat == "Monthly":
        return [(add_months(p1, k), rev / n) for k in range(n)]
    if pat == "Quarterly":
        return [(add_months(p1, 3 * k), rev / n) for k in range(n)]
    if pat in SPLITS:
        return [(add_months(p1, k), rev * pc / 100) for k, pc in enumerate(SPLITS[pat])]
    return [(p1, rev)]


def _as_mi(x) -> int:
    return x if isinstance(x, int) else mi(x)


def revenue_months(p) -> dict[int, float]:
    """P&L revenue by month at 100% confidence."""
    if p.get("type") == "Drawdown":
        return {}
    override = p.get("revenue_override")
    if override is not None:
        return {mi_from_key(k): num(v) for k, v in override.items()}
    rev = revenue(p)
    end = parse_date(p.get("end"))
    if not end or not rev:
        return {}
    if p.get("type") == "Fixed Fee":
        start = parse_date(p.get("start")) or end
        a, b = mi(start), mi(end)
        if b < a:
            a = b
        months = list(range(a, b + 1))
        return {m: rev / len(months) for m in months}
    return {mi(end): rev}


def duration_days(p):
    s, e = parse_date(p.get("start")), parse_date(p.get("end"))
    if s and e:
        return (e - s).days
    return None


# ------------------------------------------------------------------ the whole book
def compute(packages: list[dict]) -> dict:
    """Work out every package's cash and revenue by month.

    Returns {id: {"cash": {mi: {cat: amount}}, "rev": {mi: amount}, "ye": {mi: amount},
    "revenue": net, "weighted": net x confidence}}. Amounts are confidence-weighted.
    Nullified packages get empty schedules.
    """
    out = {}
    live = [p for p in packages if not p.get("nullified")]
    for p in packages:
        out[p["id"]] = {"cash": defaultdict(lambda: defaultdict(float)), "rev": {}, "ye": {},
                        "revenue": revenue(p), "weighted": revenue(p) * confidence(p)}

    # own payments, categorised, then rounded to whole pounds per month as V1 did
    # (V1's cash grid adds up whole-pound months: 2027/28 is 316,521, not 316,518)
    pool = defaultdict(list)  # customer -> [[mi, amount_left, sort_key]]
    for p in live:
        c = confidence(p)
        start, end = parse_date(p.get("start")), parse_date(p.get("end"))
        sfy = fy_of(mi(start)) if start else None
        efy = fy_of(mi(end)) if end else None
        cash = out[p["id"]]["cash"]
        for when, amt in payments(p):
            m = _as_mi(when)
            v = amt * c
            if not v:
                continue
            if p.get("type") == "Drawdown":
                cat = "Drawdown"
            else:
                pfy = fy_of(m)
                if efy is not None and pfy > efy:
                    cat = "Wave"
                elif sfy is not None and pfy > sfy:
                    cat = "Carryover"
                else:
                    cat = "New"
            cash[m][cat] += v
        for m, cats in cash.items():
            for cat in list(cats):
                cats[cat] = pounds(cats[cat])
                if cat != "Drawdown" and cats[cat] > 0 and p.get("part_of_drawdown") and p.get("type") != "Drawdown":
                    pool[_ckey(p)].append([m, cats[cat], (m, p["id"])])
        # revenue is NOT rounded by month: V1's P&L totals are sums of the exact amounts
        rm = revenue_months(p)
        out[p["id"]]["rev"] = {m: v * c for m, v in rm.items() if abs(v * c) > 1e-9}
        ye = p.get("ye_override") or {}
        out[p["id"]]["ye"] = {mi_from_key(k): num(v) * c for k, v in ye.items() if abs(num(v) * c) > 1e-9}

    # drawdown offsets: each drawdown, in order of its first receipt, eats into the
    # customer's linked payments (shared pool, so two drawdowns never offset the same pound)
    for lst in pool.values():
        lst.sort(key=lambda r: r[2])
    dds = [p for p in live if p.get("type") == "Drawdown" and p.get("offset") != "none"]
    dds.sort(key=lambda p: (min(out[p["id"]]["cash"]) if out[p["id"]]["cash"] else 10 ** 9, p["id"]))
    for d in dds:
        cash = out[d["id"]]["cash"]
        remaining = sum(v.get("Drawdown", 0) for v in cash.values())
        if remaining <= 0:
            continue
        lst = pool.get(_ckey(d), [])
        order = lst if d.get("offset", "early") != "late" else list(reversed(lst))
        for row in order:
            if remaining <= 1e-9:
                break
            take = min(row[1], remaining)
            if take <= 0:
                continue
            row[1] -= take
            remaining -= take
            cash[row[0]]["Drawdown"] -= take

    for v in out.values():
        v["cash"] = {m: dict(c) for m, c in v["cash"].items()}
    return out


def pounds(v: float) -> float:
    """Round half away from zero to whole pounds."""
    return float(int(abs(v) + 0.5)) * (1 if v >= 0 else -1)


def _ckey(p) -> str:
    return (p.get("customer") or "").strip().lower()


def preview(p: dict, others: list[dict]) -> dict:
    """What one package would look like, worked out alongside the rest of the book."""
    pid = p.get("id") or -1
    q = dict(p, id=pid)
    book = [o for o in others if o["id"] != pid] + [q]
    res = compute(book)[pid]
    cash = sorted((m, sum(c.values())) for m, c in res["cash"].items())
    return {
        "gross": gross_revenue(q),
        "partner_cut": gross_revenue(q) * partner_pct(q) / 100 if q.get("revenue_manual") in (None, "") else None,
        "revenue": res["revenue"],
        "weighted": res["weighted"],
        "confidence": confidence(q) * 100,
        "first_payment": (first_payment_date(q).isoformat() if first_payment_date(q) else None),
        "duration": duration_days(q),
        "cash": [{"month": key_from_mi(m), "amount": round(v, 2)} for m, v in cash if abs(v) > 0.005],
        "rev": [{"month": key_from_mi(m), "amount": round(v, 2)} for m, v in sorted(res["rev"].items())],
    }
