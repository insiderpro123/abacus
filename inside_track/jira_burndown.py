"""Sprint burndowns for the KPIs page: last week's and this week's sprints, as on V1's KPIs page.
Read-only: nothing here writes to Jira.

WHICH SPRINTS
    The team runs four sprints side by side each week (ISP Sprint NN, ISP Marketing,
    Process & Ops, ODM). A sprint belongs to the week (Monday to Sunday, UK time) holding the
    middle of its dates, as in the Sprint Retro. "This week" is the week holding today.

WHICH TICKETS
    Tickets labelled SCRUM (the label the team's sprint board filters on), from every project,
    ODM included as V1 did. Points are the ticket's story points at each moment.

HOW IT IS WORKED OUT (Jira's own burndown rules, rebuilt from each ticket's history because
Jira's burndown report is not open to this token)
    Total start   points in the sprint when it really started. A sprint is often started
                  minutes after the last one is completed, with its start date set earlier
                  in the day, so the start is the later of its start date and the completion
                  of the board's previous sprint, plus a few minutes for the carried-over
                  tickets to land.
    Total now     points in the sprint now; for a finished sprint, just before it was completed.
    Done / WIP    points in a Done / In Progress status at that moment.
    Added, removed      tickets put into or taken out of the sprint after the start, at their
                        points then.
    Reduced, increased  points changed on tickets in the sprint after the start.
    Remaining     each day, as V1 drew it: of the points in the sprint now, those not yet Done at
                  the end of that day.
    Guideline     a straight line from the total now on Monday to nothing on Friday, as in V1.

    Run from the app folder:
    python -m inside_track.jira_burndown              print both weeks (the copy beside the PC's data file)
    python -m inside_track.jira_burndown --data PATH  use the copy beside another data file
    python -m inside_track.jira_burndown --as-at 2026-09-16T09:20   both weeks as they stood then (UTC)
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import sys
import threading
import time
from collections import defaultdict
from pathlib import Path

from . import jira_points as jp
from . import store

REQUIRE_LABEL = jp.REQUIRE_LABEL
CACHE_MINUTES = 15              # a copy younger than this is served without asking Jira
START_GRACE = dt.timedelta(minutes=10)
VERSION = 1
UTC = dt.timezone.utc
_LOCK = threading.Lock()


# ------------------------------------------------------------------ UK time
def _utc(s):
    # Jira writes "+0000"; Python before 3.11 (a Mac's built-in python3 is 3.9) only reads "+00:00".
    if not s:
        return None
    s = re.sub(r"([+-]\d\d)(\d\d)$", r"\1:\2", str(s).replace("Z", "+00:00"))
    return dt.datetime.fromisoformat(s)


def _last_sunday(year: int, month: int) -> dt.date:
    d = (dt.date(year, month + 1, 1) if month < 12 else dt.date(year + 1, 1, 1)) - dt.timedelta(days=1)
    return d - dt.timedelta(days=(d.weekday() + 1) % 7)


def _uk_offset(t: dt.datetime) -> dt.timedelta:
    """British Summer Time runs from 01:00 UTC on the last Sunday of March to the last Sunday of October."""
    a = dt.datetime.combine(_last_sunday(t.year, 3), dt.time(1), UTC)
    b = dt.datetime.combine(_last_sunday(t.year, 10), dt.time(1), UTC)
    return dt.timedelta(hours=1) if a <= t < b else dt.timedelta(0)


def uk_day(t: dt.datetime) -> dt.date:
    return (t + _uk_offset(t)).date()


def uk_day_end(d: dt.date) -> dt.datetime:
    midnight = dt.datetime.combine(d + dt.timedelta(days=1), dt.time(0), UTC)
    return midnight - _uk_offset(midnight - dt.timedelta(hours=2))


def done_at(sprint: dict, now: dt.datetime):
    """When the sprint was completed, if it had been by `now`."""
    c = _utc(sprint.get("completeDate"))
    return c if c and c <= now else None


def week_of(sprint: dict, now: dt.datetime) -> dt.date:
    """The Monday of the week holding the middle of the sprint."""
    a = _utc(sprint.get("startDate"))
    b = done_at(sprint, now) or _utc(sprint.get("endDate")) or a
    mid = uk_day(a + (b - a) / 2) if a and b and b > a else uk_day(a)
    return mid - dt.timedelta(days=mid.weekday())


# ------------------------------------------------------------------ the copy
def load_copy() -> dict | None:
    """The copy kept beside the data file on a PC, or in the site's database online."""
    d = store.load_doc("jira_burndown")
    return d if isinstance(d, dict) and d.get("version") == VERSION else None


def save_copy(d: dict):
    store.save_doc("jira_burndown", d)


def get(refresh: bool = False) -> dict:
    """The copy if it is recent and for this week, otherwise a fresh pull. Raises jp.JiraError."""
    with _LOCK:
        d = load_copy()
        now = dt.datetime.now(UTC)
        this_monday = uk_day(now) - dt.timedelta(days=uk_day(now).weekday())
        if d and not refresh and d.get("monday") == this_monday.isoformat():
            age = now - (_utc(d.get("pulled_at")) or now - dt.timedelta(days=1))
            if age < dt.timedelta(minutes=CACHE_MINUTES):
                return d
        d = pull()
        save_copy(d)
        return d


# ------------------------------------------------------------------ Jira
def _search_with_history(jira: jp.Jira, jql: str, fields: str) -> list:
    issues, token = [], None
    while True:
        params = {"jql": jql, "maxResults": jp.PAGE, "fields": fields, "expand": "changelog"}
        if token:
            params["nextPageToken"] = token
        d = jira.get("/rest/api/3/search/jql", params)
        issues += d.get("issues", [])
        token = d.get("nextPageToken")
        if d.get("isLast") or not token:
            break
    for i in issues:   # a search sends at most 100 history entries a ticket: fetch the rest
        cl = i.get("changelog") or {}
        if cl.get("total", 0) > len(cl.get("histories", [])):
            hist, start = [], 0
            while True:
                page = jira.get(f"/rest/api/3/issue/{i['key']}/changelog", {"startAt": start, "maxResults": 100})
                hist += page.get("values", [])
                start += len(page.get("values", []))
                if page.get("isLast", True) or not page.get("values"):
                    break
            i["changelog"] = {"total": len(hist), "histories": hist}
    return issues


def _ids(v) -> set:
    return {int(x) for x in str(v or "").replace(" ", "").split(",") if x.strip().isdigit()}


def _num(v) -> float:
    try:
        return float(v) if v not in (None, "") else 0.0
    except (TypeError, ValueError):
        return 0.0


class Ticket:
    """A ticket's sprints, points and status category now, and every change to them."""

    def __init__(self, issue: dict, sprint_f: str, sp_f: list, statuses: dict):
        f = issue.get("fields") or {}
        self.key = issue.get("key") or ""
        self.project = self.key.split("-")[0].upper()
        self.labels = f.get("labels") or []
        self.now = {"sprints": {s["id"] for s in (f.get(sprint_f) or []) if isinstance(s, dict) and "id" in s},
                    "points": next((_num(f[k]) for k in sp_f if f.get(k) is not None), 0.0),
                    "cat": (((f.get("status") or {}).get("statusCategory")) or {}).get("key")}
        ch = []
        for h in (issue.get("changelog") or {}).get("histories", []):
            t = _utc(h.get("created"))
            for it in h.get("items", []):
                fid = it.get("fieldId") or ""
                if fid == sprint_f or (it.get("field") or "").lower() == "sprint":
                    ch.append((t, "sprints", _ids(it.get("from")), _ids(it.get("to"))))
                elif fid in sp_f:
                    ch.append((t, "points", _num(it.get("fromString")), _num(it.get("toString"))))
                elif fid == "status":
                    ch.append((t, "cat", statuses.get(str(it.get("from"))), statuses.get(str(it.get("to")))))
        self.changes = sorted(ch, key=lambda c: c[0])          # oldest first

    def at(self, t: dt.datetime) -> dict:
        s = dict(self.now)
        for (ct, field, fr, _to) in reversed(self.changes):     # undo every change after t
            if ct <= t:
                break
            s[field] = fr
        return s


def _week(sprints: list, prev_done: dict, tickets: list, names: dict, now: dt.datetime, monday: dt.date) -> dict:
    rows = defaultdict(lambda: {"start": 0.0, "now": 0.0, "done": 0.0, "wip": 0.0})
    moves = {"added": 0.0, "removed": 0.0, "reduced": 0.0, "increased": 0.0}
    plan = []
    for s in sprints:
        start = _utc(s["startDate"])
        pc = prev_done.get(s["id"])
        if pc and pc + START_GRACE > start:
            start = pc + START_GRACE
        c = done_at(s, now)
        end = c - dt.timedelta(seconds=1) if c else now
        plan.append((s["id"], min(start, end), end))
    for sid, start, end in plan:
        for tk in tickets:
            a, b = tk.at(start), tk.at(end)
            name = names.get(tk.project, tk.project)
            if sid in a["sprints"]:
                rows[name]["start"] += a["points"]
            if sid in b["sprints"]:
                r = rows[name]
                r["now"] += b["points"]
                if b["cat"] == "done":
                    r["done"] += b["points"]
                elif b["cat"] == "indeterminate":
                    r["wip"] += b["points"]
            for (ct, field, fr, to) in tk.changes:
                if not start < ct <= end:
                    continue
                st = tk.at(ct)
                if field == "sprints":
                    if sid in to and sid not in fr:
                        moves["added"] += st["points"]
                    elif sid in fr and sid not in to:
                        moves["removed"] += st["points"]
                elif field == "points" and sid in st["sprints"]:
                    moves["reduced" if to < fr else "increased"] += abs(to - fr)
    # one point a day: Monday to Sunday, and on to the day the last sprint was completed
    last_day = max([monday + dt.timedelta(days=6)] + [uk_day(e) for _, _, e in plan if e < now])
    friday = monday + dt.timedelta(days=4)
    total_now = sum(r["now"] for r in rows.values())
    final = []   # (ticket, points) in each sprint now, or when it was completed
    for sid, start, end in plan:
        for tk in tickets:
            st = tk.at(end)
            if sid in st["sprints"]:
                final.append((tk, st["points"], end))
    days, d = [], monday
    while d <= last_day:
        t = uk_day_end(d)
        rem = None
        if d <= uk_day(now):
            rem = sum(pts for tk, pts, end in final if tk.at(min(t, end))["cat"] != "done")
        guide = max(0.0, total_now * (1 - (d - monday).days / 4)) if d <= friday else 0.0
        days.append({"day": d.isoformat(), "remaining": None if rem is None else round(rem, 2), "guide": round(guide, 2)})
        d += dt.timedelta(days=1)
    out_rows = [{"project": p, **{k: round(v, 2) for k, v in r.items()}} for p, r in rows.items() if r["start"] or r["now"]]
    out_rows.sort(key=lambda r: (-r["now"], -r["start"], r["project"]))
    total = {k: round(sum(r[k] for r in out_rows), 2) for k in ("start", "now", "done", "wip")}
    return {"monday": monday.isoformat(), "sprints": [s.get("name") or str(s["id"]) for s in sprints],
            "days": days, "rows": out_rows, "total": total, **{k: round(v, 2) for k, v in moves.items()}}


def pull(jira: jp.Jira | None = None, as_at: dt.datetime | None = None) -> dict:
    """Both weeks now, or as they stood at `as_at` (for checking against V1)."""
    jira = jira or jp.Jira()
    fields = jira.get("/rest/api/3/field")
    sprint_f = next((f["id"] for f in fields if (f.get("name") or "").strip().lower() == "sprint"), None)
    if not sprint_f:
        raise jp.JiraError("Jira has no Sprint field this token can read.")
    sp_f = [f["id"] for f in fields if (f.get("name") or "").strip().lower() in jp._SP_FIELD_NAMES and f.get("id")]
    statuses = {str(s["id"]): (s.get("statusCategory") or {}).get("key") for s in jira.get("/rest/api/3/status")}
    names = jira.project_names()
    now = as_at or dt.datetime.now(UTC)
    this_monday = uk_day(now) - dt.timedelta(days=uk_day(now).weekday())
    weeks = {"last": this_monday - dt.timedelta(days=7), "this": this_monday}

    # the sprints on recent tickets, by week and by board
    seen = {}
    jql = ("sprint in openSprints() OR (sprint in closedSprints() AND updated >= -35d)" if not as_at else
           f'sprint in closedSprints() AND updated >= "{(now - dt.timedelta(days=21)):%Y-%m-%d}"')
    for i in jira.search(jql, sprint_f):
        for s in (i.get("fields") or {}).get(sprint_f) or []:
            if isinstance(s, dict) and s.get("startDate") and s.get("state") in ("active", "closed") and _utc(s["startDate"]) <= now:
                seen[s["id"]] = s
    by_week = defaultdict(list)
    for s in seen.values():
        by_week[week_of(s, now)].append(s)
    if not by_week.get(this_monday):
        # this week's sprints aren't started yet (they start Monday evening): show the two weeks before
        weeks = {"last": this_monday - dt.timedelta(days=14), "this": this_monday - dt.timedelta(days=7)}
    prev_done = {}   # when the board's sprint before this one was completed
    for s in seen.values():
        earlier = [o for o in seen.values() if o.get("boardId") == s.get("boardId") and o["id"] != s["id"]
                   and done_at(o, now) and _utc(o["startDate"]) < _utc(s["startDate"])]
        if earlier:
            prev_done[s["id"]] = max(done_at(o, now) for o in earlier)

    want = {k: sorted(by_week.get(m, []), key=lambda s: s.get("name") or "") for k, m in weeks.items()}
    ids = sorted({s["id"] for ss in want.values() for s in ss})
    if not ids:
        return {"version": VERSION, "pulled_at": now.isoformat(timespec="seconds"), "monday": this_monday.isoformat(),
                "label": REQUIRE_LABEL, "weeks": {}, "tickets": 0}
    since = min(min(_utc(s["startDate"]) for ss in want.values() for s in ss), uk_day_end(weeks["last"] - dt.timedelta(days=1)))
    # every ticket in these sprints now, plus anything touched since, which finds the ones taken out
    jql = f'sprint in ({",".join(map(str, ids))}) OR updated >= "{(since - dt.timedelta(days=1)).strftime("%Y-%m-%d")}"'
    issues = _search_with_history(jira, jql, ",".join([sprint_f, *sp_f, "status", "labels"]))
    tickets = [Ticket(i, sprint_f, sp_f, statuses) for i in issues]
    idset = set(ids)
    tickets = [t for t in tickets if REQUIRE_LABEL in t.labels and (
        t.now["sprints"] & idset or any(c[1] == "sprints" and (c[2] | c[3]) & idset for c in t.changes))]
    out = {k: _week(ss, prev_done, tickets, names, now, weeks[k]) for k, ss in want.items() if ss}
    return {"version": VERSION, "pulled_at": now.isoformat(timespec="seconds"), "monday": this_monday.isoformat(),
            "label": REQUIRE_LABEL, "weeks": out, "tickets": len(tickets)}


def main(argv):
    store.cli_setup(argv)
    as_at = None
    if "--as-at" in argv:   # e.g. --as-at 2026-09-16T09:20 (UTC)
        as_at = dt.datetime.fromisoformat(argv[argv.index("--as-at") + 1]).replace(tzinfo=UTC)
    sys.stdout.reconfigure(encoding="utf-8")
    t0 = time.time()
    d = pull(as_at=as_at)
    print(f"{d['tickets']} tickets in {time.time() - t0:.1f}s")
    for k, w in d["weeks"].items():
        t = w["total"]
        print(f"\n{k} (w/c {w['monday']}): {', '.join(w['sprints'])}")
        print(f"  start {t['start']:g}  now {t['now']:g}  done {t['done']:g}  wip {t['wip']:g}  | added {w['added']:g} "
              f"removed {w['removed']:g} reduced {w['reduced']:g} increased {w['increased']:g}")
        for r in w["rows"]:
            print(f"    {r['project'][:24]:24} {r['start']:6g} {r['now']:6g} {r['done']:6g} {r['wip']:6g}")
        print("  days " + "  ".join(f"{x['day'][5:]}:{x['remaining']}/{x['guide']:g}" for x in w["days"]))


if __name__ == "__main__":
    main(sys.argv[1:])
