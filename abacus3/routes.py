"""Abacus 3.0: every work package through the same six steps, start to end.

The old Abacus had 12 processes and 57 sub-steps, so every package was tracked differently
and the method was hard to show or sell. Here every package follows STEPS below, 13 ticks in all.

    page    /abacus/      (/abacus3/, its first address, redirects here)
    API     /api/abacus3/...
"""
from __future__ import annotations

import base64
import datetime as dt
import json
import re
from pathlib import Path

import io

from flask import (Blueprint, abort, current_app, jsonify, redirect, render_template, request,
                   send_file, url_for)

from . import store

bp = Blueprint("abacus3", __name__, static_folder="static", static_url_path="/abacus/static",
               template_folder="templates")
API = "/api/abacus3"


@bp.record_once
def _setup(state):
    # On the dashboards site nothing chose a home: use the site's database. server.py (a PC)
    # chooses the JSON file before registering.
    if not store.chosen():
        store.use_db(root=state.app.root_path)

# Each tick: [key, label, the old Abacus processes it folds in].
STEPS = [
    # No Win step (21 Dec 2026): a package is won once it is in Assessment or Execution in
    # Inside Track; Pipeline is possible work, shown with its confidence instead.
    {"key": "kickoff", "title": "Kick-off", "ticks": [
        ["loe", "LOE signed", ""], ["fee", "Fee and gain share agreed", ""],
        ["scope", "Scope and current position agreed", "Old Abacus 1, Scope & Current Status"],
        ["baseline", "Baseline spend benchmarked", "Old Abacus 2, Benchmarking & Baseline"]]},
    {"key": "discover", "title": "Discover", "ticks": [
        # simplified 21 Dec 2026: discovery is mostly assessing the data the client sends us
        ["request", "Data requested", "Old Abacus 6, Information Requests"],
        ["received", "Data received", ""],
        ["assessed", "Data assessed", "Old Abacus 3 and 4, Market Picture, Strategic Hypotheses"],
        ["found", "Opportunities found", ""]]},
    {"key": "recommend", "title": "Recommend", "ticks": [
        ["options", "Alternatives costed", "Old Abacus 7, Alternatives & Financial Analysis"],
        ["signoff", "Recommendation signed off", "Old Abacus 8, Recommendation"]]},
    {"key": "deliver", "title": "Deliver", "ticks": [
        ["terms", "New terms in place", "Old Abacus 9, Commercial Terms"],
        ["owners", "Owners named", "Old Abacus 10, Roles & Accountability"]]},
    {"key": "close", "title": "Invoice & close", "ticks": [
        ["paid", "Invoiced and paid", "Old Abacus 11, Invoicing & Collection"],
        ["learn", "Learnings saved", "Old Abacus 12, Learnings & IP Capture"]]},
]
TICK_LABEL = {f"{s['key']}.{t[0]}": f"{s['title']}: {t[1]}" for s in STEPS for t in s["ticks"]}

# Templates to fill out, by task key ("kickoff.loe", or "SG1" for every savings area). Paths are
# relative to the 01 Standardisation folder, so Abacus always opens the current master.
STANDARDISATION = Path(__file__).resolve().parents[5]
TEMPLATES = {
    "kickoff.loe": [
        "Process - Letter of Engagement/03 Live/LOE/InsiderPro-Benchmark-LOE-Contract.docx",
        "Process - Letter of Engagement/03 Live/LOE/InsiderPro-Benchmark-LOE-Letter.docx",
        "Process - Letter of Engagement/03 Live/LOE/InsiderPro-Transform-LOE-Contract.docx",
        "Process - Letter of Engagement/03 Live/LOE/InsiderPro-Transform-LOE-Letter.docx",
        "Process - Letter of Engagement/03 Live/LOE/InsiderPro-Transact-LOE-Contract.docx",
        "Process - Letter of Engagement/03 Live/LOE/InsiderPro-Transact-LOE-Letter.docx",
    ],
    "SG1": ["Process - SG1 Creation/02 Working/template/Stage Gate 1 Template.docx"],
    "SG2": [],      # no SG2 template on file yet (21 Dec 2026)
    "SG3": [],      # no SG3 template on file yet
}
MAX_FILE = 30 * 1024 * 1024


def _tpl_stored(key, n):
    """On the site the templates live in the database (loaded with the data), under this name.
    The LOEs were loaded under the old Win step's key, so that name is kept."""
    return f"template:{ {'kickoff.loe': 'win.loe'}.get(key, key)}:{n}"


def _migrate(data) -> bool:
    """Win was folded into Kick-off: move any win.* ticks, files and skips across. True if changed."""
    changed = False
    for p in data.get("packages", []):
        for field in ("progress", "files"):
            d = p.get(field) or {}
            for k in [k for k in d if k.startswith("win.")]:
                d.setdefault("kickoff." + k[4:], d.pop(k)); changed = True
        if "win" in (p.get("skip") or {}):
            p["skip"].pop("win"); changed = True
    return changed


def _tpl_bytes(key, n):
    paths = TEMPLATES.get(key) or []
    if not 0 <= n < len(paths):
        return None
    if store.mode() == "db":
        return store.read_file(0, _tpl_stored(key, n))
    f = STANDARDISATION / paths[n]
    return f.read_bytes() if f.is_file() else None


def templates_info() -> dict:
    have = store.stored_names(0) if store.mode() == "db" else None
    return {k: [{"n": i, "name": Path(r).name,
                 "ok": (_tpl_stored(k, i) in have) if have is not None else (STANDARDISATION / r).is_file()}
                for i, r in enumerate(v)] for k, v in TEMPLATES.items()}


# ------------------------------------------------------------------ Inside Track 2.0
# Each Abacus package can point at its Inside Track package (inside_track_id). On the site both
# run in one app and Abacus reads Inside Track's store; on a PC it reads Inside Track's data file.
IT_FILE = STANDARDISATION / "Process - Inside Track Version 2" / "03 Live" / "data" / "inside_track.json"


def _it_on_site() -> bool:
    return "inside_track" in current_app.blueprints


def it_packages() -> dict:
    """{id: {customer, name, owner, stage, start, end}} for Inside Track's live packages, or {}."""
    try:
        if _it_on_site():
            from inside_track import store as its
            if not its.exists():
                return {}
            data = its.load()
        elif IT_FILE.is_file():
            data = json.loads(IT_FILE.read_bytes().decode("utf-8"))
        else:
            return {}
    except Exception:  # noqa: BLE001 - Inside Track unreadable: Abacus works on without it
        return {}
    pk = [p for p in data.get("packages", []) if isinstance(p, dict) and not p.get("nullified")]
    shown = _it_on_screen(pk)
    return {str(p["id"]): {**{k: p.get(k) for k in ("customer", "name", "owner", "stage", "start", "end", "confidence")},
                           "shown": p["id"] in shown} for p in pk}


def _it_model():
    """Inside Track's money rules: its package on the site, its PC folder beside this one otherwise."""
    try:
        from inside_track import model
        return model
    except ImportError:
        import sys
        app_dir = str(IT_FILE.parents[1] / "app")
        if app_dir not in sys.path:
            sys.path.append(app_dir)
        from inside_track import model
        return model


def _it_on_screen(pk) -> set:
    """The ids Inside Track's Packages tab shows by default (its inWindow rule, cash view): money in
    the three financial years on screen, or not Collected and the end date not before them."""
    try:
        model = _it_model()
        res = model.compute(pk)
    except Exception:  # noqa: BLE001 - no money rules: fall back to open packages only
        return {p["id"] for p in pk if p.get("stage") != "Collected"}
    t = model.mi(dt.date.fromisoformat(store.today()))
    fy = t // 12 if t % 12 >= 3 else t // 12 - 1
    lo, hi = (fy - 1) * 12 + 3, (fy + 1) * 12 + 3 + 11
    out = set()
    for p in pk:
        cash = res.get(p["id"], {}).get("cash", {})
        if any(lo <= m <= hi and round(sum(c.values())) != 0 for m, c in cash.items()):
            out.add(p["id"])
        elif p.get("stage") != "Collected":
            end = _date(p.get("end"))
            if not end or model.mi(dt.date.fromisoformat(end)) >= lo:
                out.add(p["id"])
    return out


def _sync(data, its) -> int:
    """Adds every package Inside Track shows that Abacus does not have yet. Returns how many."""
    have = {str(p.get("inside_track_id")) for p in data["packages"]}
    added = 0
    for iid, it in sorted(its.items(), key=lambda kv: int(kv[0])):
        if not it.get("shown") or iid in have:
            continue
        p = {"id": data["next_id"], "customer": it.get("customer") or "", "name": it.get("name") or "",
             "owner": it.get("owner") or "", "start": _date(it.get("start")), "end": _date(it.get("end")),
             "notes": "", "closed": False, "progress": {}, "subs": [], "files": {}, "inside_track_id": int(iid),
             "created": store.now(), "created_by": "From Inside Track"}
        data["next_id"] += 1
        data["packages"].append(p)
        added += 1
    if added:
        store.log(data, "Added from Inside Track", None, f"{added} package{'s' if added != 1 else ''} shown in Inside Track 2.0")
    return added


LOCK_MSG = "Locked while the package is in Pipeline: only Kick-off is open until it moves to Assessment or Execution."


def locked(p, step_key: str, its: dict | None = None) -> bool:
    """In Pipeline (possible work) only Kick-off is open; every later step is locked, except
    Discover when it was opened on the package (work found during discovery, e.g. PPG HIJ's WAN)."""
    if step_key == STEPS[0]["key"] or p.get("inside_track_id") is None or step_key in (p.get("opened") or {}):
        return False
    it = (its if its is not None else it_packages()).get(str(p["inside_track_id"]))
    return bool(it and it.get("stage") == "Pipeline")


WON = ("Assessment", "Execution", "Collecting", "Collected")


def state(p, its: dict | None = None) -> dict:
    """Where a package is: the first step not fully ticked, and ticks done of all. Once the
    package is won (Assessment on in Inside Track), Kick-off counts as done."""
    prog, skip = p.get("progress") or {}, p.get("skip") or {}
    it = (its or {}).get(str(p.get("inside_track_id")))
    won = bool(it and it.get("stage") in WON)
    collected = bool(it and it.get("stage") == "Collected")     # all paid: every step done
    cur, n, of = len(STEPS), 0, 0
    for i, s in enumerate(STEPS):
        if s["key"] in skip:            # not needed on this package: counts as done
            continue
        done = len(s["ticks"]) if collected or (won and i == 0) else sum(f"{s['key']}.{t[0]}" in prog for t in s["ticks"])
        n, of = n + done, of + len(s["ticks"])
        if done < len(s["ticks"]) and cur == len(STEPS):
            cur = i
    return {"step": cur, "title": STEPS[cur]["title"] if cur < len(STEPS) else "Finished", "n": n, "of": of}


FIELDS = ["customer", "name", "owner", "notes"]
FIELD_NAME = {"customer": "Customer", "name": "Package", "owner": "Owner", "notes": "Notes",
              "start": "Start", "end": "End"}


def _date(v):
    try:
        return dt.date.fromisoformat(str(v)[:10]).isoformat() if v else None
    except ValueError:
        return None


def _find(data, pid):
    return next((p for p in data["packages"] if p["id"] == pid), None)


def payload(data: dict) -> dict:
    return {"today": store.today(), "user": store.who(), "steps": STEPS, "sg": SG, "templates": templates_info(),
            "it": it_packages(), "it_url": "/inside-track/" if _it_on_site() else None,
            "packages": data["packages"], "changes": data.get("changes", [])[:200]}


@bp.before_request
def _json_only():
    if request.endpoint == "abacus3.load_first":
        return None                     # a plain form; only works while the site has no data
    if request.endpoint == "abacus3.api_file_add":
        # a file upload is a form, not JSON; the custom header keeps other sites from posting one
        if request.headers.get("X-Abacus") != "1":
            return jsonify({"error": "Uploads come from the Abacus page only."}), 400
        return None
    if request.method in ("POST", "PUT", "DELETE") and request.path.startswith(API) and not request.is_json:
        return jsonify({"error": "Abacus only takes JSON."}), 400
    return None


def _site_nav() -> bool:
    """True on the site, whose shared nav strip (_nav.html) then goes across the top."""
    try:
        current_app.jinja_env.get_template("_nav.html")
        return True
    except Exception:  # noqa: BLE001 - TemplateNotFound on a PC
        return False


@bp.get("/abacus3/")
@bp.get("/abacus3/<path:rest>")
def old_address(rest=""):
    """The page was at /abacus3/ until 23 Dec 2026: old links and bookmarks still land."""
    return redirect("/abacus/" + rest)


@bp.get("/abacus/")
def index():
    if store.mode() == "db" and not store.has_data():
        return render_template("abacus3_load.html", site_nav=_site_nav(), error=None)
    return render_template("abacus3.html", site_nav=_site_nav())


@bp.post("/abacus/load")
def load_first():
    """The one-time load on the site: abacus_site_upload.json from make_site_upload.py (the PC's
    data, its attached forms and the templates). Refused once there is data."""
    if store.mode() != "db" or store.has_data():
        return redirect(url_for("abacus3.index"))
    f = request.files.get("file")
    try:
        up = json.loads((f.read() if f else b"").decode("utf-8-sig"))
        data = up["data"]
        assert isinstance(data.get("packages"), list) and isinstance(data.get("next_id"), int)
        files = [(int(x["pid"]), str(x["stored"]), base64.b64decode(x["b64"])) for x in up.get("files", [])]
        tpls = [(k, int(n), base64.b64decode(b)) for k, n, b in up.get("templates", [])]
    except Exception:  # noqa: BLE001 - anything that is not the upload file
        return render_template("abacus3_load.html", site_nav=_site_nav(),
                               error="That is not abacus_site_upload.json (run make_site_upload.py on the PC)."), 400
    for pid, stored, raw in files:
        store.save_file(pid, stored, raw)
    for key, n, raw in tpls:
        if key in TEMPLATES and 0 <= n < len(TEMPLATES[key]):
            store.save_file(0, _tpl_stored(key, n), raw)

    def go(d):
        d.clear()
        d.update(data)
        store.log(d, "Loaded", None, f"Loaded onto the site: {len(data['packages'])} packages, "
                  f"{len(files)} attached forms, {len(tpls)} templates. The site is the one copy from now on.")
    store.mutate(go)
    return redirect(url_for("abacus3.index"))


@bp.get(f"{API}/data")
def api_data():
    data = store.get()
    if _migrate(data):
        _, data = store.mutate(_migrate)
    its = it_packages()
    have = {str(p.get("inside_track_id")) for p in data["packages"]}
    if any(it.get("shown") and iid not in have for iid, it in its.items()):
        _, data = store.mutate(lambda d: _sync(d, its))
    return jsonify(payload(data))


def _clean(body: dict, base: dict) -> tuple[dict, str | None]:
    p = dict(base)
    for k in FIELDS:
        if k in body:
            p[k] = " ".join(str(body.get(k) or "").split())[:80 if k != "notes" else 600]
    for k in ("start", "end"):
        if k in body:
            p[k] = _date(body.get(k))
    if "closed" in body:
        p["closed"] = bool(body.get("closed"))
    if "inside_track_id" in body:
        v = body.get("inside_track_id")
        p["inside_track_id"] = int(v) if str(v or "").isdigit() else None
    if not p.get("customer") or not p.get("name"):
        return p, "A package needs a customer and a name."
    if p.get("start") and p.get("end") and p["end"] < p["start"]:
        return p, "The end date is before the start date."
    return p, None


@bp.post(f"{API}/packages")
def api_add():
    body = request.get_json(force=True) or {}
    p, err = _clean(body, {"progress": {}, "closed": False})
    if err:
        return jsonify({"error": err}), 400

    def go(data):
        if any(q["customer"].lower() == p["customer"].lower() and q["name"].lower() == p["name"].lower()
               for q in data["packages"]):
            return None
        p["id"] = data["next_id"]
        data["next_id"] += 1
        p["created"], p["created_by"] = store.now(), store.who()
        data["packages"].append(p)
        store.log(data, "Added", p, "")
        return p["id"]

    res, data = store.mutate(go)
    if res is None:
        return jsonify({"error": "There is already a package with that customer and name."}), 400
    return jsonify({"id": res, "data": payload(data)})


@bp.put(f"{API}/packages/<int:pid>")
def api_edit(pid):
    body = request.get_json(force=True) or {}

    def go(data):
        old = _find(data, pid)
        if old is None:
            return "gone"
        new, err = _clean(body, old)
        if err:
            return err
        what = []
        for k in FIELDS + ["start", "end"]:
            if (old.get(k) or "") != (new.get(k) or ""):
                what.append(f"{FIELD_NAME[k]}: {old.get(k) or 'blank'} to {new.get(k) or 'blank'}")
        action = "Edited"
        if bool(old.get("closed")) != bool(new.get("closed")):
            action = "Closed" if new.get("closed") else "Reopened"
        if not what and action == "Edited":
            return None
        old.clear()
        old.update(new)
        store.log(data, action, new, "; ".join(what))
        return None

    res, data = store.mutate(go)
    if res == "gone":
        return jsonify({"error": "That package no longer exists."}), 404
    if res:
        return jsonify({"error": res}), 400
    return jsonify({"id": pid, "data": payload(data)})


@bp.delete(f"{API}/packages/<int:pid>")
def api_delete(pid):
    def go(data):
        p = _find(data, pid)
        if p is None:
            return False
        data["packages"].remove(p)
        store.log(data, "Deleted", p, "")
        return True

    ok, data = store.mutate(go)
    if not ok:
        return jsonify({"error": "That package no longer exists."}), 404
    return jsonify({"data": payload(data)})


@bp.put(f"{API}/progress")
def api_progress():
    """Tick or untick one step: {id, key: "kickoff.loe", done: true|false}."""
    body = request.get_json(force=True) or {}
    key = str(body.get("key") or "")
    if key not in TICK_LABEL:
        return jsonify({"error": "Unknown step"}), 400
    try:
        pid = int(body.get("id"))
    except (TypeError, ValueError):
        return jsonify({"error": "Needs a package"}), 400
    done = bool(body.get("done"))
    its = it_packages()

    def go(data):
        p = _find(data, pid)
        if p is None:
            return False
        if locked(p, key.split(".")[0], its):
            return "locked"
        prog = p.setdefault("progress", {})
        if done and key not in prog:
            prog[key] = {"date": store.today(), "who": store.who()}
            store.log(data, "Ticked", p, TICK_LABEL[key])
        elif not done and key in prog:
            prog.pop(key)
            store.log(data, "Unticked", p, TICK_LABEL[key])
        return True

    ok, data = store.mutate(go)
    if ok == "locked":
        return jsonify({"error": LOCK_MSG}), 400
    if not ok:
        return jsonify({"error": "That package no longer exists."}), 404
    return jsonify({"id": pid, "data": payload(data)})


OPENABLE = ("discover",)       # steps that can be opened while a package is in Pipeline


@bp.put(f"{API}/open")
def api_open():
    """Open Discover on a Pipeline package, or lock it again: {id, step: "discover", open}."""
    body = request.get_json(force=True) or {}
    step = next((s for s in STEPS if s["key"] == body.get("step") and s["key"] in OPENABLE), None)
    pid, on = _pid(body.get("id")), bool(body.get("open"))
    if step is None or pid is None:
        return jsonify({"error": "Only Discover can be opened in Pipeline."}), 400

    def go(data):
        p = _find(data, pid)
        if p is None:
            return False
        op = p.setdefault("opened", {})
        if on and step["key"] not in op:
            op[step["key"]] = {"date": store.today(), "who": store.who()}
            store.log(data, "Opened in Pipeline", p, f"{step['title']}: found at this step")
        elif not on and step["key"] in op:
            op.pop(step["key"])
            store.log(data, "Locked again", p, step["title"])
        return True

    ok, data = store.mutate(go)
    if not ok:
        return jsonify({"error": "That package no longer exists."}), 404
    return jsonify({"id": pid, "data": payload(data)})


@bp.put(f"{API}/skip")
def api_skip():
    """Mark a whole step not needed on a package, or needed again: {id, step: "discover", skip}."""
    body = request.get_json(force=True) or {}
    step = next((s for s in STEPS if s["key"] == body.get("step")), None)
    pid, skip = _pid(body.get("id")), bool(body.get("skip"))
    if step is None or pid is None:
        return jsonify({"error": "Unknown step"}), 400

    its = it_packages()

    def go(data):
        p = _find(data, pid)
        if p is None:
            return False
        if locked(p, step["key"], its):
            return "locked"
        sk = p.setdefault("skip", {})
        if skip and step["key"] not in sk:
            sk[step["key"]] = {"date": store.today(), "who": store.who()}
            store.log(data, "Not needed", p, step["title"])
        elif not skip and step["key"] in sk:
            sk.pop(step["key"])
            store.log(data, "Needed again", p, step["title"])
        return True

    ok, data = store.mutate(go)
    if ok == "locked":
        return jsonify({"error": LOCK_MSG}), 400
    if not ok:
        return jsonify({"error": "That package no longer exists."}), 404
    return jsonify({"id": pid, "data": payload(data)})


# ------------------------------------------------------------------ savings areas
# Once a package reaches Recommend, each savings area becomes a sub work package under it, and
# each goes through SG1, SG2 and SG3 (single ticks until the user says what done means at each).
SG = ["SG1", "SG2", "SG3"]


def _sub(p, sid):
    return next((s for s in p.get("subs", []) if s["id"] == sid), None)


def _pid(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


@bp.post(f"{API}/packages/<int:pid>/subs")
def api_sub_add(pid):
    name = " ".join(str((request.get_json(force=True) or {}).get("name") or "").split())[:80]
    if not name:
        return jsonify({"error": "Name the savings area."}), 400

    def go(data):
        p = _find(data, pid)
        if p is None:
            return "That package no longer exists."
        subs = p.setdefault("subs", [])
        if any(s["name"].lower() == name.lower() for s in subs):
            return "That savings area is already on this package."
        subs.append({"id": max([s["id"] for s in subs], default=0) + 1, "name": name, "sg": {}})
        store.log(data, "Savings area added", p, name)
        return None

    err, data = store.mutate(go)
    if err:
        return jsonify({"error": err}), 400
    return jsonify({"id": pid, "data": payload(data)})


@bp.delete(f"{API}/packages/<int:pid>/subs/<int:sid>")
def api_sub_delete(pid, sid):
    def go(data):
        p = _find(data, pid)
        s = _sub(p, sid) if p else None
        if s is None:
            return False
        p["subs"].remove(s)
        store.log(data, "Savings area deleted", p, s["name"])
        return True

    ok, data = store.mutate(go)
    if not ok:
        return jsonify({"error": "That savings area no longer exists."}), 404
    return jsonify({"id": pid, "data": payload(data)})


# money on a savings area, a year's figure in pounds: baseline spend, found at SG1, agreed at SG2,
# delivered at SG3. Blank stays blank (facts only). The package holds the gain share %.
MONEY = {"baseline": "Baseline spend", "found": "Found (SG1)", "agreed": "Agreed (SG2)", "delivered": "Delivered (SG3)"}


def _money(v):
    """A pound figure from the page, or None for blank. Raises ValueError on anything else."""
    if v is None or str(v).strip() == "":
        return None
    n = float(str(v).replace(",", "").replace("£", "").strip())
    if n < 0 or n > 1e10:
        raise ValueError
    return round(n, 2)


@bp.put(f"{API}/packages/<int:pid>/subs/<int:sid>/money")
def api_sub_money(pid, sid):
    """Set one figure on a savings area: {field: "found", value: 159000 or ""}."""
    body = request.get_json(force=True) or {}
    field = str(body.get("field") or "")
    if field not in MONEY:
        return jsonify({"error": "Unknown figure"}), 400
    try:
        val = _money(body.get("value"))
    except ValueError:
        return jsonify({"error": "Enter a pound figure, e.g. 159000."}), 400

    def go(data):
        p = _find(data, pid)
        s = _sub(p, sid) if p else None
        if s is None:
            return False
        if s.get(field) != val:
            s[field] = val
            store.log(data, "Figure set", p, f"{s['name']}: {MONEY[field]} {'blank' if val is None else f'£{val:,.0f}'}")
        return True

    ok, data = store.mutate(go)
    if not ok:
        return jsonify({"error": "That savings area no longer exists."}), 404
    return jsonify({"id": pid, "data": payload(data)})


@bp.put(f"{API}/packages/<int:pid>/share")
def api_share(pid):
    """Gain share % on a package: {value: 30 or ""}."""
    try:
        val = _money((request.get_json(force=True) or {}).get("value"))
        if val is not None and val > 100:
            raise ValueError
    except ValueError:
        return jsonify({"error": "Enter a percentage from 0 to 100."}), 400

    def go(data):
        p = _find(data, pid)
        if p is None:
            return False
        if p.get("share") != val:
            p["share"] = val
            store.log(data, "Gain share set", p, "blank" if val is None else f"{val:g}%")
        return True

    ok, data = store.mutate(go)
    if not ok:
        return jsonify({"error": "That package no longer exists."}), 404
    return jsonify({"id": pid, "data": payload(data)})


@bp.put(f"{API}/packages/<int:pid>/status")
def api_status(pid):
    """Where the project is, in one plain line: {text, source (e.g. a Jamie meeting), date}."""
    body = request.get_json(force=True) or {}
    text = " ".join(str(body.get("text") or "").split())[:300]
    source = " ".join(str(body.get("source") or "").split())[:120]
    date = _date(body.get("date")) or store.today()

    def go(data):
        p = _find(data, pid)
        if p is None:
            return False
        new = {"text": text, "source": source, "date": date, "who": store.who()} if text else None
        if (p.get("status") or {}).get("text") != text:
            p["status"] = new
            store.log(data, "Status set", p, text or "cleared")
        return True

    ok, data = store.mutate(go)
    if not ok:
        return jsonify({"error": "That package no longer exists."}), 404
    return jsonify({"id": pid, "data": payload(data)})


@bp.put(f"{API}/packages/<int:pid>/next")
def api_next(pid):
    """The next step on a package: {text, who, date}, or {done: true} to finish and clear it."""
    body = request.get_json(force=True) or {}
    text = " ".join(str(body.get("text") or "").split())[:200]
    who = " ".join(str(body.get("who") or "").split())[:80]
    date = _date(body.get("date"))
    done = bool(body.get("done"))
    if not done and body.get("date") and not date:
        return jsonify({"error": "That date is not valid."}), 400
    if not done and not text and (who or date):
        return jsonify({"error": "Say what the next step is."}), 400

    def go(data):
        p = _find(data, pid)
        if p is None:
            return False
        old = p.get("next") or {}
        if done:
            if old:
                p["next"] = None
                store.log(data, "Next step done", p, old.get("text", ""))
            return True
        new = {"text": text, "who": who, "date": date} if text else {}
        if {k: old.get(k) for k in new} != new or (old and not new):
            p["next"] = {**new, "set": store.today(), "by": store.who()} if new else None
            store.log(data, "Next step set", p, ", ".join(x for x in (text, who, date) if x) or "cleared")
        return True

    ok, data = store.mutate(go)
    if not ok:
        return jsonify({"error": "That package no longer exists."}), 404
    return jsonify({"id": pid, "data": payload(data)})


@bp.put(f"{API}/sg")
def api_sg():
    """Tick or untick SG1/SG2/SG3 on a savings area: {id, sid, key: "SG1", done}."""
    body = request.get_json(force=True) or {}
    pid, sid, key, done = _pid(body.get("id")), _pid(body.get("sid")), str(body.get("key") or ""), bool(body.get("done"))
    if key not in SG or pid is None or sid is None:
        return jsonify({"error": "Unknown step"}), 400

    def go(data):
        p = _find(data, pid)
        s = _sub(p, sid) if p else None
        if s is None:
            return False
        sg = s.setdefault("sg", {})
        if done and key not in sg:
            sg[key] = {"date": store.today(), "who": store.who()}
            store.log(data, "Ticked", p, f"{s['name']}: {key}")
        elif not done and key in sg:
            sg.pop(key)
            store.log(data, "Unticked", p, f"{s['name']}: {key}")
        return True

    ok, data = store.mutate(go)
    if not ok:
        return jsonify({"error": "That savings area no longer exists."}), 404
    return jsonify({"id": pid, "data": payload(data)})


# ------------------------------------------------------------------ templates and filled-in forms
@bp.get("/abacus/template/<key>/<int:n>")
def template(key, n):
    raw = _tpl_bytes(key, n)
    if raw is None:
        abort(404)
    return send_file(io.BytesIO(raw), as_attachment=True, download_name=Path(TEMPLATES[key][n]).name)


def _task_ok(p, key):
    """A task a file can hang on: a step tick ("kickoff.loe") or a savings area's SG ("sub3.SG1")."""
    if key in TICK_LABEL:
        return TICK_LABEL[key]
    m = re.fullmatch(r"sub(\d+)\.(SG[123])", key)
    s = _sub(p, int(m.group(1))) if m else None
    return f"{s['name']}: {m.group(2)}" if s else None


@bp.post(f"{API}/packages/<int:pid>/files")
def api_file_add(pid):
    key = str(request.form.get("key") or "")
    up = request.files.get("file")
    if not up or not up.filename:
        return jsonify({"error": "Pick a file to attach."}), 400
    raw = up.read(MAX_FILE + 1)
    if len(raw) > MAX_FILE:
        return jsonify({"error": "That file is over 30 MB."}), 400
    name = re.sub(r'[\\/:*?"<>|]+', "_", Path(up.filename).name).strip() or "file"

    def go(data):
        p = _find(data, pid)
        label = _task_ok(p, key) if p else None
        if not label:
            return "That task no longer exists."
        stored = f"{store.now_dt():%Y%m%d-%H%M%S}-{name}"
        store.save_file(pid, stored, raw)
        p.setdefault("files", {}).setdefault(key, []).append(
            {"name": name, "stored": stored, "date": store.today(), "who": store.who()})
        store.log(data, "Attached", p, f"{label}: {name}")
        return None

    err, data = store.mutate(go)
    if err:
        return jsonify({"error": err}), 400
    return jsonify({"id": pid, "data": payload(data)})


@bp.get(f"{API}/packages/<int:pid>/files/<path:stored>")
def api_file_get(pid, stored):
    p = _find(store.get(), pid)
    known = p and any(f["stored"] == stored for fs in (p.get("files") or {}).values() for f in fs)
    raw = store.read_file(pid, stored) if known else None
    if raw is None:
        abort(404)
    name = next(x["name"] for fs in p["files"].values() for x in fs if x["stored"] == stored)
    return send_file(io.BytesIO(raw), as_attachment=True, download_name=name)


@bp.delete(f"{API}/packages/<int:pid>/files/<path:stored>")
def api_file_remove(pid, stored):
    """Takes the file off the task. The file itself stays in data\\files, so nothing is lost."""
    def go(data):
        p = _find(data, pid)
        for key, fs in ((p or {}).get("files") or {}).items():
            for x in fs:
                if x["stored"] == stored:
                    fs.remove(x)
                    store.log(data, "Removed file", p, f"{_task_ok(p, key) or key}: {x['name']}")
                    return True
        return False

    ok, data = store.mutate(go)
    if not ok:
        return jsonify({"error": "That file is no longer attached."}), 404
    return jsonify({"id": pid, "data": payload(data)})


@bp.get(f"{API}/by-inside-track")
def api_by_it():
    """For Inside Track's package card: {inside track id: {id, step, title, n, of}}."""
    its = it_packages()
    return jsonify({str(p["inside_track_id"]): {"id": p["id"], "closed": bool(p.get("closed")), **state(p, its)}
                    for p in store.get()["packages"] if p.get("inside_track_id") is not None})


@bp.get(f"{API}/ping")
def api_ping():
    return jsonify({"app": "abacus3", "data": str(store.DATA_FILE)})
