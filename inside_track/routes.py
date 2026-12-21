"""Inside Track 2.0: the page and its JSON API, as one Flask blueprint.

The same blueprint runs in two places:
    on a PC       server.py (run.bat) registers it over the JSON data file, with no password
                  (it only listens on 127.0.0.1)
    on the site   the live process dashboard registers it like the CRM's tracking/ package;
                  the data sits in the site's database, and the page has its own password
                  (INSIDE_TRACK_PASSWORD) on top of the site's team password

    page    /inside-track/
    API     /api/inside-track/...   (under /api/ so the site's sign-in answers 401, not a redirect)

All the money rules live in model.py.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import io
import json
import os
import time

from flask import (Blueprint, current_app, jsonify, redirect, render_template, request, send_file,
                   session, url_for)

from . import forecasts, model, store

bp = Blueprint("inside_track", __name__, template_folder="templates", static_folder="static",
               static_url_path="/inside-track/static")
API = "/api/inside-track"


@bp.record_once
def _setup(state):
    # On the site nothing chose a home for the data: use the site's database (DATABASE_URL, else
    # inside_track.db in the site's folder). server.py chooses the JSON file before registering.
    if not store.chosen():
        store.use_db(root=state.app.root_path)


# ------------------------------------------------------------------ Inside Track's own password
def _open() -> bool:
    """No password: the PC copy (server.py sets INSIDE_TRACK_OPEN)."""
    return bool(current_app.config.get("INSIDE_TRACK_OPEN"))


def _password() -> str:
    return os.environ.get("INSIDE_TRACK_PASSWORD", "")


def _stamp() -> str:
    # what a signed-in session carries: changing the password in Render signs everyone out
    return hashlib.sha256(("inside-track:" + _password()).encode("utf-8")).hexdigest()[:24]


def _site_nav() -> bool:
    """True on the site, whose shared nav strip (_nav.html) then goes across the top."""
    try:
        current_app.jinja_env.get_template("_nav.html")
        return True
    except Exception:  # noqa: BLE001 - TemplateNotFound on a PC
        return False


@bp.before_request
def _gate():
    ep = request.endpoint or ""
    if ep == "inside_track.static":
        return None
    writes = request.method in ("POST", "PUT", "DELETE")
    if writes and request.path.startswith(API) and not request.is_json:
        # every write from the page is JSON; a plain form posted from another site is not
        return jsonify({"error": "Inside Track only takes JSON."}), 400
    if _open():
        return None
    if not _password():
        msg = "Inside Track is locked until INSIDE_TRACK_PASSWORD is set in Render (Environment)."
        if request.path.startswith("/api/"):
            return jsonify({"error": msg}), 503
        return render_template("inside_track_signin.html", locked=msg, site_nav=_site_nav()), 503
    if ep in ("inside_track.signin", "inside_track.signout"):
        return None
    if hmac.compare_digest(str(session.get("inside_track_ok") or ""), _stamp()):
        return None
    if request.path.startswith("/api/"):
        return jsonify({"error": "Sign in to Inside Track first.", "signin": True}), 401
    return redirect(url_for("inside_track.signin"))


@bp.route("/inside-track/sign-in", methods=["GET", "POST"])
def signin():
    if _open():
        return redirect(url_for("inside_track.index"))
    err = None
    name = session.get("inside_track_who") or ""
    if request.method == "POST":
        name = " ".join(str(request.form.get("name") or "").split())[:40]
        given = str(request.form.get("password") or "")
        if not name:
            err = "Type your name. It goes on the changes you make."
        elif hmac.compare_digest(given.encode("utf-8"), _password().encode("utf-8")):
            session["inside_track_ok"] = _stamp()
            session["inside_track_who"] = name
            session.permanent = True
            return redirect(url_for("inside_track.index"))
        else:
            time.sleep(1)       # slows down guessing
            err = "That password is not right."
    code = 401 if err else 200
    return render_template("inside_track_signin.html", error=err, name=name, site_nav=_site_nav()), code


@bp.get("/inside-track/sign-out")
def signout():
    session.pop("inside_track_ok", None)
    return redirect(url_for("inside_track.signin") if not _open() else url_for("inside_track.index"))


# ------------------------------------------------------------------ helpers
TEXT = ["customer", "name", "owner", "partner", "notes"]
MONEY = ["impact", "scope", "ott", "fee", "revenue_manual"]
NUMS = ["gainshare_pct", "partner_pct", "confidence", "weeks_to_pay", "payments_n"]
FLAGS = ["part_of_drawdown", "exclude_ttv", "nullified"]
# Changing any of these on an imported package drops V1's revenue months, so the
# standard rule takes over.
REVENUE_INPUTS = ["type", "impact", "gainshare_pct", "fee", "partner", "partner_pct",
                  "revenue_manual", "start", "end"]


def today() -> dt.date:
    return store.today()


def clean(body: dict, base: dict | None = None) -> dict:
    """Turn a posted form into a package, keeping fields the form does not send."""
    p = dict(base or {})
    for k in TEXT:
        if k in body:
            p[k] = str(body.get(k) or "").strip()
    for k in MONEY:
        if k in body:
            v = body.get(k)
            p[k] = None if v in (None, "") else model.num(str(v).replace(",", "").replace("£", ""), None)
    for k in NUMS:
        if k in body:
            p[k] = model.num(body.get(k), 0)
    for k in FLAGS:
        if k in body:
            p[k] = bool(body.get(k))
    if "stage" in body:
        p["stage"] = body["stage"] if body["stage"] in model.STAGES else "Pipeline"
    if "type" in body:
        p["type"] = body["type"] if body["type"] in model.TYPES else "Gainshare"
    if "rag" in body:
        p["rag"] = body["rag"] if body["rag"] in ("R", "A", "G") else "G"
    if "pattern" in body:
        p["pattern"] = body["pattern"] if body["pattern"] in model.PATTERNS else "Single"
    if "offset" in body:
        p["offset"] = body["offset"] if body["offset"] in ("early", "late", "none") else "early"
    for k in ("start", "end"):
        if k in body:
            d = model.parse_date(body.get(k))
            p[k] = d.isoformat() if d else None
    if "custom_payments" in body:
        rows = []
        for r in body.get("custom_payments") or []:
            try:
                model.mi_from_key(str(r.get("month")))
                rows.append({"month": str(r["month"])[:7], "amount": model.num(str(r.get("amount")).replace(",", ""))})
            except (ValueError, AttributeError, KeyError):
                continue
        p["custom_payments"] = sorted(rows, key=lambda r: r["month"])
    p["payments_n"] = max(1, int(p.get("payments_n") or 1))
    p["confidence"] = max(0.0, min(100.0, model.num(p.get("confidence"), 100)))
    if not p.get("partner"):
        p["partner_pct"] = 0.0
    # a package missing any of these would drop out of the grid filters and totals
    if p.get("stage") not in model.STAGES:
        p["stage"] = "Pipeline"
    if p.get("type") not in model.TYPES:
        p["type"] = "Gainshare"
    if p.get("rag") not in ("R", "A", "G"):
        p["rag"] = "G"
    if p.get("pattern") not in model.PATTERNS:
        p["pattern"] = "Single"
    p.setdefault("custom_payments", [])
    p.setdefault("offset", "early")
    p.setdefault("revenue_override", None)
    p.setdefault("ye_override", None)
    return p


def shown(v):
    if isinstance(v, float) and v.is_integer():
        return int(v)
    return v


def diff(old: dict, new: dict) -> dict:
    keys = TEXT + MONEY + NUMS + FLAGS + ["stage", "type", "rag", "pattern", "offset", "start", "end"]
    out = {}
    for k in keys:
        a, b = old.get(k), new.get(k)
        if (a in (None, "") and b in (None, "")) or a == b:
            continue
        out[k] = [shown(a), shown(b)]
    if (old.get("custom_payments") or []) != (new.get("custom_payments") or []):
        out["custom_payments"] = ["changed", f"{len(new.get('custom_payments') or [])} payments"]
    return out


def payload(data: dict) -> dict:
    res = model.compute(data["packages"])
    cat_ix = {c: i for i, c in enumerate(model.CASH_CATS)}
    pkgs = []
    for p in data["packages"]:
        r = res[p["id"]]
        q = {k: v for k, v in p.items() if k not in ("revenue_override", "ye_override")}
        q["v1_revenue_months"] = p.get("revenue_override") is not None
        q["cash"] = [[m, cat_ix[c], v] for m, cats in r["cash"].items() for c, v in cats.items() if v]
        q["rev"] = [[m, v] for m, v in r["rev"].items()]
        q["ye"] = [[m, v] for m, v in r["ye"].items()]
        q["revenue"] = r["revenue"]
        q["weighted"] = r["weighted"]
        q["gross"] = model.gross_revenue(p)
        q["duration"] = model.duration_days(p)
        fp = model.first_payment_date(p)
        q["first_payment"] = fp.isoformat() if fp else None
        pkgs.append(q)
    return {
        "today": today().isoformat(),
        "today_mi": model.mi(today()),
        "user": store.who(),
        "stages": model.STAGES,
        "types": model.TYPES,
        "patterns": model.PATTERNS,
        "cash_cats": model.CASH_CATS,
        "settings": data.get("settings", {}),
        "packages": pkgs,
        "costs": data.get("costs", {}),
        "cost_marks": data.get("cost_marks", {}),
        "budgets": data.get("budgets", {}),
        "quarter_spend": data.get("quarter_spend", {}),
        "kpi_inputs": data.get("kpi_inputs", {}),
        "forecasts": data.get("forecasts", []),
        "bank": data.get("bank", {}),
        "changes": list(reversed(data.get("changes", [])[-400:])),
        "imported_from": data.get("imported_from"),
        "imported_at": data.get("imported_at"),
    }


def find(data: dict, pid: int) -> dict | None:
    return next((p for p in data["packages"] if p["id"] == pid), None)


@bp.errorhandler(LookupError)
def _no_data(e):
    if request.path.startswith("/api/"):
        return jsonify({"error": str(e)}), 409
    return redirect(url_for("inside_track.index"))


# ------------------------------------------------------------------ pages
@bp.get("/inside-track/")
def index():
    if not store.exists():
        # a new site: load today's data file once (Online becomes the one copy)
        return render_template("inside_track_load.html", site_nav=_site_nav(), error=None)
    return render_template("inside_track.html", site_nav=_site_nav(), open_mode=_open())


@bp.post("/inside-track/load")
def load_first():
    """The one-time load: a copy of data\\inside_track.json from the PC. Refused once there is data."""
    if store.exists():
        return redirect(url_for("inside_track.index"))
    f = request.files.get("file")
    err = None
    data = None
    try:
        data = json.loads((f.read() if f else b"").decode("utf-8-sig"))
        if not isinstance(data, dict) or not isinstance(data.get("packages"), list) or \
                not all(isinstance(p, dict) and isinstance(p.get("id"), int) for p in data["packages"]):
            err = "That file is not Inside Track's data file (it has no packages)."
        else:
            model.compute(data["packages"])     # it must work out before it goes in
    except (ValueError, UnicodeDecodeError):
        err = "That file is not Inside Track's data file (it is not JSON)."
    except Exception as e:  # noqa: BLE001 - a package the money rules cannot work out
        err = f"The packages in that file do not work out: {e}"
    if err:
        return render_template("inside_track_load.html", site_nav=_site_nav(), error=err), 400
    name = getattr(f, "filename", "") or "inside_track.json"
    store.log_change(data, "Loaded", None, {}, note=f"Loaded onto the site from {name}: "
                     f"{len(data['packages'])} packages. The site is the one copy from now on.")
    data["loaded_online_at"] = store.now().isoformat()
    store.put(data)
    return redirect(url_for("inside_track.index"))


@bp.get(f"{API}/data")
def api_data():
    data = store.load()
    if not forecasts.has(data, today()):
        # the first open in a month saves the forecast as it stands (for Forecast vs actual)
        _, data = store.mutate(lambda d: forecasts.ensure(d, today()))
    return jsonify(payload(data))


@bp.post(f"{API}/preview")
def api_preview():
    body = request.get_json(force=True) or {}
    data = store.load()
    base = find(data, int(body.get("id") or -1)) or {}
    p = clean(body, base)
    if base and base.get("revenue_override") is not None and any(base.get(k) != p.get(k) for k in REVENUE_INPUTS):
        p["revenue_override"] = None
    return jsonify(model.preview(p, data["packages"]))


@bp.post(f"{API}/packages")
def api_create():
    body = request.get_json(force=True) or {}

    def go(data):
        p = clean(body)
        p["id"] = int(data.get("next_id") or (max([q["id"] for q in data["packages"]] or [0]) + 1))
        data["next_id"] = p["id"] + 1
        now = store.now().isoformat()
        p.update(source="V2", created=now, updated=now, updated_by=store.who())
        data["packages"].append(p)
        store.log_change(data, "Added", p, note=f"{p.get('stage')} · {p.get('type')}")
        return p["id"]

    pid, data = store.mutate(go)
    return jsonify({"id": pid, "data": payload(data)})


@bp.put(f"{API}/packages/<int:pid>")
def api_update(pid):
    body = request.get_json(force=True) or {}

    def go(data):
        old = find(data, pid)
        if old is None:
            return None
        new = clean(body, old)
        if old.get("revenue_override") is not None and any(old.get(k) != new.get(k) for k in REVENUE_INPUTS):
            new["revenue_override"] = None
        d = diff(old, new)
        if not d:
            return pid
        new["updated"] = store.now().isoformat()
        new["updated_by"] = store.who()
        old.clear()
        old.update(new)
        action = "Edited"
        if list(d) == ["nullified"]:
            action = "Nullified" if new.get("nullified") else "Restored"
        store.log_change(data, action, new, d)
        return pid

    res, data = store.mutate(go)
    if res is None:
        return jsonify({"error": "That package no longer exists. Someone may have deleted it."}), 404
    return jsonify({"id": pid, "data": payload(data)})


@bp.delete(f"{API}/packages/<int:pid>")
def api_delete(pid):
    def go(data):
        p = find(data, pid)
        if p is None:
            return None
        data["packages"].remove(p)
        store.log_change(data, "Deleted", p, note="A full copy is in the backups." if store.mode() == "db"
                         else "A full copy is in the backups folder.")
        return pid

    res, data = store.mutate(go)
    if res is None:
        return jsonify({"error": "That package no longer exists."}), 404
    return jsonify({"data": payload(data)})


@bp.put(f"{API}/costs")
def api_costs():
    body = request.get_json(force=True) or {}
    line, month = str(body.get("line")), str(body.get("month"))[:7]
    model.mi_from_key(month)
    if line not in ("staff", "consultants", "overheads", "nonop"):
        return jsonify({"error": "Unknown cost line"}), 400
    v = body.get("amount")
    amount = None if v in (None, "") else model.num(str(v).replace(",", "").replace("£", ""), None)

    def go(data):
        costs = data.setdefault("costs", {}).setdefault(line, {})
        old = costs.get(month)
        if amount is None:
            costs.pop(month, None)
        else:
            costs[month] = amount
        if old != amount:
            # a figure typed over a V1 quarter total is the user's own from now on
            mark = (data.get("cost_marks") or {}).get(line, {}).pop(month, None)
            store.log_change(data, "Cost", None, {f"{line} {month}": [shown(old), shown(amount)]},
                             note=f"Replaced the {mark}." if mark else "")

    _, data = store.mutate(go)
    return jsonify({"data": payload(data)})


BUDGET_MEASURES = ("spend", "collect", "generate")


@bp.put(f"{API}/budget")
def api_budget():
    """One quarter's budget: {fy: 2026, measure: spend|collect|generate, q: 1-4, amount}."""
    body = request.get_json(force=True) or {}
    try:
        fy, q = int(body.get("fy")), int(body.get("q"))
    except (TypeError, ValueError):
        return jsonify({"error": "Needs a year and a quarter"}), 400
    measure = str(body.get("measure"))
    if measure not in BUDGET_MEASURES or not 1 <= q <= 4 or not 2000 <= fy <= 2100:
        return jsonify({"error": "Unknown budget line"}), 400
    v = body.get("amount")
    amount = None if v in (None, "") else model.num(str(v).replace(",", "").replace("£", ""), None)

    def go(data):
        row = data.setdefault("budgets", {}).setdefault(str(fy), {}).setdefault(measure, [None] * 4)
        old = row[q - 1]
        row[q - 1] = amount
        if old != amount:
            label = f"{measure.title()} budget Q{q} {model.fy_label(fy)}"
            store.log_change(data, "Budget", None, {label: [shown(old), shown(amount)]})

    _, data = store.mutate(go)
    return jsonify({"data": payload(data)})


KPI_INPUT_ROWS = {"bank": "Bank balance budget", "won": "Work won budget", "fte": "FTEs", "fte_budget": "Budget FTEs"}
MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


@bp.put(f"{API}/kpi_input")
def api_kpi_input():
    """One month of a KPI input for the lookahead charts: {fy: 2026, row: bank|won|fte|fte_budget, i: 0-11 (Apr to Mar), amount}."""
    body = request.get_json(force=True) or {}
    try:
        fy, i = int(body.get("fy")), int(body.get("i"))
    except (TypeError, ValueError):
        return jsonify({"error": "Needs a year and a month"}), 400
    row_k = str(body.get("row"))
    if row_k not in KPI_INPUT_ROWS or not 0 <= i <= 11 or not 2000 <= fy <= 2100:
        return jsonify({"error": "Unknown KPI line"}), 400
    v = body.get("amount")
    amount = None if v in (None, "") else model.num(str(v).replace(",", "").replace("£", ""), None)

    def go(data):
        row = data.setdefault("kpi_inputs", {}).setdefault(str(fy), {}).setdefault(row_k, [None] * 12)
        old = row[i]
        row[i] = amount
        if old != amount:
            year = fy + (1 if i >= 9 else 0)
            label = f"{KPI_INPUT_ROWS[row_k]} {MONTH_ABBR[(3 + i) % 12]} {str(year)[2:]}"
            store.log_change(data, "Budget", None, {label: [shown(old), shown(amount)]})

    _, data = store.mutate(go)
    return jsonify({"data": payload(data)})


@bp.put(f"{API}/bank")
def api_bank():
    body = request.get_json(force=True) or {}
    month = str(body.get("month") or "")[:7] or None
    if month:
        model.mi_from_key(month)
    v = body.get("balance")
    bal = None if v in (None, "") else model.num(str(v).replace(",", "").replace("£", ""), None)

    def said(m, b):
        if not m or b is None:
            return None
        mo = dt.date(int(m[:4]), int(m[5:7]), 1).strftime("%b %Y")
        return f"£{b:,.0f} at end of {mo}"

    def go(data):
        old = data.get("bank") or {}
        data["bank"] = {"month": month, "balance": bal}
        store.log_change(data, "Bank", None, {"bank balance": [said(old.get("month"), old.get("balance")),
                                                               said(month, bal)]})

    _, data = store.mutate(go)
    return jsonify({"data": payload(data)})


@bp.post(f"{API}/people")
def api_people():
    body = request.get_json(force=True) or {}
    name = " ".join(str(body.get("name") or "").split())
    if not name:
        return jsonify({"error": "Type a name"}), 400

    def go(data):
        people = data.setdefault("settings", {}).setdefault("people", [])
        for x in people:
            if x["name"].lower() == name.lower():
                x["active"] = True
                return x
        ini = "".join(w[0] for w in name.split()[:2]).upper()
        n = 1 + sum(1 for x in people if x["code"].rstrip("0123456789") == ini)
        x = {"name": name, "code": f"{ini}{n}", "active": True}
        people.append(x)
        store.log_change(data, "Person", None, {"team": ["", f"{name} ({x['code']})"]})
        return x

    person, data = store.mutate(go)
    return jsonify({"person": person, "data": payload(data)})


@bp.get(f"{API}/export.xlsx")
def api_export():
    from . import export_xlsx
    data = store.load()
    buf = io.BytesIO()
    export_xlsx.write(data, buf)
    buf.seek(0)
    name = f"inside_track_export_{store.now():%Y_%m_%d_%H%M}.xlsx"
    return send_file(buf, as_attachment=True, download_name=name,
                     mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


# ------------------------------------------------------------------ Jira (read-only)
def _jira():
    """The Jira module, or None when 'requests' is missing on this PC."""
    try:
        from . import jira_points
    except ImportError:
        return None
    return jira_points


NO_REQUESTS = ("This PC is missing the 'requests' package that the Jira page needs. Close Inside Track "
               "and run run.bat again: it installs it.")


def _no_token() -> str:
    if store.mode() == "db":
        return "There is no Jira token on the site (JIRA_API_TOKEN in Render, the one Abacus uses)."
    return "There is no Jira token on this PC. See the Jira section of README.md."


@bp.get(f"{API}/jira")
def api_jira():
    jp = _jira()
    if jp is None:
        return jsonify({"configured": False, "has_copy": False, "error": NO_REQUESTS})
    return jsonify(jp.summary(_customers()))


def _customers() -> list:
    """Every customer name on the packages, for linking Jira projects to customers."""
    try:
        return sorted({p.get("customer") or "" for p in store.load().get("packages", [])} - {""})
    except Exception:  # noqa: BLE001 - the Jira page still works without the link
        return []


@bp.post(f"{API}/jira/sync")
def api_jira_sync():
    """Start a pull from Jira in the background; the page polls the Jira call until it is done."""
    jp = _jira()
    if jp is None:
        return jsonify({"error": NO_REQUESTS}), 400
    if not jp.configured():
        return jsonify({"error": _no_token()}), 400
    body = request.get_json(silent=True) or {}
    jp.start_sync(bool(body.get("full")))
    return jsonify(jp.summary(_customers()))


@bp.get(f"{API}/jira/burndown")
def api_jira_burndown():
    """Last week's and this week's sprint burndowns for the KPIs page (read-only, kept 15 minutes)."""
    jp = _jira()
    if jp is None:
        return jsonify({"error": NO_REQUESTS, "weeks": {}})
    from . import jira_burndown
    if not jp.configured():
        old = jira_burndown.load_copy() or {}
        return jsonify({**old, "error": _no_token()})
    try:
        return jsonify(jira_burndown.get(refresh=request.args.get("refresh") == "1"))
    except jp.JiraError as e:
        old = jira_burndown.load_copy() or {"weeks": {}}
        return jsonify({**old, "error": str(e)})


@bp.get(f"{API}/jira/weekly")
def api_jira_weekly():
    """Points finished each week, from the Jira copy; starts a quiet sync when the copy is over an hour old."""
    jp = _jira()
    if jp is None:
        return jsonify({"error": NO_REQUESTS})
    out = jp.weekly_points()
    if jp.configured() and not jp.STATE["running"]:
        try:
            age = dt.datetime.now().astimezone() - dt.datetime.fromisoformat(out.get("pulled_at") or "")
            stale = age > dt.timedelta(hours=1)
        except (TypeError, ValueError):
            stale = True
        if stale and jp.start_sync(False):
            out["running"] = True
    elif not jp.configured() and not out.get("has_copy"):
        out["error"] = _no_token()
    return jsonify(out)


@bp.get(f"{API}/ping")
def api_ping():
    return jsonify({"app": "inside-track", "data": store.where()})
