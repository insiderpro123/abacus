"""Story points done in Jira, for Inside Track's Jira page. Read-only: nothing here writes to Jira.

WHAT COUNTS (the Sprint Retro's rules, so the two agree on which tickets are delivery work)
    - a ticket in a Done status, with story points
    - labelled SCRUM (the label the team's sprint board filters on)
    - not in ODM (Office and Director Mgt), which the Sprint Retro leaves out as internal admin
    A ticket counts in the month it was finished: its resolution date, or, where Jira has no
    resolution date (some projects close tickets without one), the date it moved to Done.
    The Sprint Retro counts by sprint week instead, so a ticket closed on the Monday morning
    after a sprint can sit in a different week there; month totals barely move.

    Area: ISPMKTG is Marketing, ISPOPS2 is Process and Ops, everything else is Customer work
    (the Sprint Retro's split, read off the project key).

THE COPY
    Every done ticket is kept in a copy, so the page opens at once: jira_points.json beside the
    data file on a PC, a row of the site's database online (store.py). Sync pulls only the
    tickets updated since the last pull (a ticket re-opened, re-pointed
    or relabelled is updated too). A full pull, about a minute, runs when there is no copy, when
    the copy is over FULL_AFTER_DAYS old, or when asked for.

CREDENTIALS
    The Jira token Abacus and the Sprint Retro already use: JIRA_API_TOKEN (and JIRA_EMAIL,
    JIRA_BASE_URL) from the environment, else 03 Live\\.env, else the live process dashboard's
    .env. One token, one place to rotate it. The token is never written anywhere by this file.

    Run from the app folder:
    python -m inside_track.jira_points --check            test the credentials
    python -m inside_track.jira_points --pull [--full]    pull into the copy beside the PC's data file
    python -m inside_track.jira_points --data PATH ...    use the copy beside another data file
    python -m inside_track.jira_points --db URL ...       use a database's copy instead
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

from . import store

HERE = Path(__file__).resolve().parent


def _env_files() -> list:
    # On a PC: 03 Live\.env (this package is 03 Live\app\inside_track), then the live process
    # dashboard's .env. On the live site the token comes from the environment and neither exists.
    out = []
    try:
        out.append(HERE.parents[1] / ".env")
        out.append(HERE.parents[3] / "Process - Online Dashboards (sprint retro,Abacus, etc)" / "03 Live"
                   / "live process dashboard" / ".env")
    except IndexError:
        pass
    return out


ENV_FILES = _env_files()

AREAS = ("Customer", "Process and Ops", "Marketing")
AREA_BY_PROJECT = {"ISPMKTG": "Marketing", "ISPOPS2": "Process and Ops", "ODM": "Process and Ops",
                   # the old marketing project, which Jira itself names "ISP Marketing DO NOT USE"
                   "ISPSALES": "Marketing"}
EXCLUDE_PROJECTS = {"ODM"}

# Jira projects and Inside Track customers, for revenue per point by customer. A project whose
# name is the customer's name (Monica Vinader, ITSU, Voyage Care...) links by itself; these are the
# ones that do not, or that share a customer: Practice Plus Group's revenue sits on three customer
# names and its points on two projects. Wellma is a Bridgepoint company with its own Jira project; its
# work is a Bridgepoint package, so "packages" (package ids) gives it that package's revenue and takes
# it off Bridgepoint (21 Dec 2026: the user said the Wellma 1 week discovery is package 662 "Wiking").
CUSTOMER_GROUPS = {
    "Practice Plus Group": {"jira": ["PP", "HIJ"],
                            "customers": ["Practice Plus Group", "Practice Plus Group - Hospitals",
                                          "Practice Plus Group HIJ"]},
    "Bridgepoint": {"jira": ["BPT"], "customers": ["Bridgepoint"]},
    "Wellma": {"jira": ["WELLMA"], "customers": ["Bridgepoint"], "packages": [662]},
    "MyDentist": {"jira": ["MYD"], "customers": ["MyDentist"]},
    "De Montfort University": {"jira": ["DMU"], "customers": ["DeMontfort University"]},
    "Energy Saving Trust": {"jira": ["EST"], "customers": ["Energy Saving Trust"]},
    "Safe Life": {"jira": ["SAF"], "customers": ["Safe Life"]},
    "Fera Science": {"jira": ["FERA"], "customers": ["Fera Science"]},
    "Prescient Health": {"jira": ["PRES"], "customers": ["Prescient Health"]},
    "Berry Bros & Rudd": {"jira": ["BBR"], "customers": ["Berry Brother & Rudd"]},
    "The Big Table Group": {"jira": ["BTG"], "customers": ["The Big Table Group"]},
    "Calor Gas": {"jira": ["CAL"], "customers": ["Calor Gas Ltd (UK)"]},
}
REQUIRE_LABEL = "SCRUM"
_SP_FIELD_NAMES = ("story points", "story point estimate")

FULL_AFTER_DAYS = 30        # a copy older than this is pulled again in full
SLACK_HOURS = 24            # a recent pull starts this long before the last one
FIRST_YEAR = 2018           # a full pull asks for tickets created from this year on
WORKERS = 6                 # years pulled side by side in a full pull
TIMEOUT = 30
PAGE = 100
RETRIES = 4
RETRY_STATUSES = {429, 502, 503, 504}
VERSION = 1


class JiraError(Exception):
    """A Jira call that failed, with a message fit to show on screen."""


# ------------------------------------------------------------------ config
def _read_env(path: Path) -> dict:
    out = {}
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return out
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, _, v = line.partition("=")
        v = v.strip().strip('"').strip("'")
        if v:
            out[k.strip()] = v
    return out


def config() -> dict:
    cfg = {}
    for f in reversed(ENV_FILES):           # the first file in the list wins
        cfg.update(_read_env(f))
    for k in ("JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"):
        if os.environ.get(k):
            cfg[k] = os.environ[k]
    return {
        "base_url": (cfg.get("JIRA_BASE_URL") or "https://insiderpro.atlassian.net").rstrip("/"),
        "email": cfg.get("JIRA_EMAIL") or "team@insiderpro.co.uk",
        "token": cfg.get("JIRA_API_TOKEN") or "",
    }


def configured() -> bool:
    return bool(config()["token"])


# ------------------------------------------------------------------ client
class Jira:
    """Read-only. The scoped token only works through the api.atlassian.com gateway, so the
    site's cloudId is read from its public tenant_info first (as Abacus does)."""

    def __init__(self, cfg: dict | None = None):
        cfg = cfg or config()
        self.base_url, self.email, self.token = cfg["base_url"], cfg["email"], cfg["token"]
        self._cloud = None
        self._local = threading.local()

    @property
    def session(self):
        s = getattr(self._local, "s", None)
        if s is None:
            s = self._local.s = requests.Session()
        return s

    def _send(self, url, **kw):
        for attempt in range(1, RETRIES + 1):
            last = attempt == RETRIES
            try:
                r = self.session.get(url, timeout=TIMEOUT, **kw)
            except (requests.ConnectionError, requests.Timeout, requests.exceptions.ChunkedEncodingError) as e:
                if last:
                    raise JiraError(f"Could not reach Jira after {RETRIES} tries ({type(e).__name__}).") from e
                time.sleep(2 ** (attempt - 1))
                continue
            except requests.RequestException as e:
                raise JiraError(f"Could not reach Jira ({type(e).__name__}).") from e
            if last or r.status_code not in RETRY_STATUSES:
                return r
            try:
                wait = min(20.0, float(r.headers.get("Retry-After", "")))
            except ValueError:
                wait = 2 ** (attempt - 1)
            time.sleep(wait)

    def cloud_id(self):
        if not self._cloud:
            r = self._send(f"{self.base_url}/_edge/tenant_info")
            try:
                r.raise_for_status()
                self._cloud = r.json()["cloudId"]
            except (requests.RequestException, KeyError, ValueError) as e:
                raise JiraError(f"Could not find the Jira site at {self.base_url}.") from e
        return self._cloud

    def get(self, path, params=None):
        if not self.token:
            raise JiraError("No Jira token on this PC (JIRA_API_TOKEN).")
        r = self._send(f"https://api.atlassian.com/ex/jira/{self.cloud_id()}{path}", params=params,
                       auth=(self.email, self.token), headers={"Accept": "application/json"})
        if r.status_code == 401:
            raise JiraError("Jira turned the token down (401). It may have expired: check JIRA_API_TOKEN.")
        if r.status_code == 403:
            raise JiraError("Jira refused access (403). The token may lack the read:jira-work scope.")
        if r.status_code == 429:
            raise JiraError("Jira is busy with this token (429). Wait a minute and sync again.")
        if r.status_code >= 400:
            raise JiraError(f"Jira replied {r.status_code}: {r.text[:200]}")
        try:
            return r.json()
        except ValueError as e:
            raise JiraError("Jira sent something that is not JSON.") from e

    def story_point_fields(self):
        return [f["id"] for f in self.get("/rest/api/3/field")
                if (f.get("name") or "").strip().lower() in _SP_FIELD_NAMES and f.get("id")]

    def project_names(self):
        out, start = {}, 0
        while True:
            d = self.get("/rest/api/3/project/search", {"startAt": start, "maxResults": 50})
            for p in d.get("values", []):
                if p.get("key"):
                    out[p["key"].upper()] = (p.get("name") or p["key"]).strip()
            start += len(d.get("values", []))
            if d.get("isLast", True) or not d.get("values"):
                return out

    def search(self, jql, fields, on_page=None):
        issues, token = [], None
        while True:
            params = {"jql": jql, "maxResults": PAGE, "fields": fields}
            if token:
                params["nextPageToken"] = token
            d = self.get("/rest/api/3/search/jql", params)
            page = d.get("issues", [])
            issues += page
            if on_page:
                on_page(len(page))
            token = d.get("nextPageToken")
            if d.get("isLast") or not token:
                return issues


# ------------------------------------------------------------------ tickets
def _points(f, sp_fields):
    for fid in sp_fields:
        v = f.get(fid)
        if v is not None:
            try:
                return float(v)
            except (TypeError, ValueError):
                return 0.0
    return 0.0


def _finished(f):
    raw = f.get("resolutiondate") or f.get("statuscategorychangedate") or ""
    return str(raw)[:10] or None


def _is_done(f):
    return (((f.get("status") or {}).get("statusCategory") or {}).get("key") or "").lower() == "done"


def ticket_row(issue, sp_fields):
    """[project, points, finished YYYY-MM-DD, has the SCRUM label 1/0], or None."""
    f = issue.get("fields") or {}
    day = _finished(f)
    if not day:
        return None
    code = (issue.get("key") or "").split("-")[0].upper()
    return [code, round(_points(f, sp_fields), 2), day, 1 if REQUIRE_LABEL in (f.get("labels") or []) else 0]


# ------------------------------------------------------------------ the copy
def load_copy() -> dict | None:
    """The copy kept beside the data file on a PC, or in the site's database online."""
    d = store.load_doc("jira_points")
    return d if isinstance(d, dict) and d.get("version") == VERSION and isinstance(d.get("tickets"), dict) else None


def save_copy(d: dict):
    store.save_doc("jira_points", d)


STATE = {"running": False, "fetched": 0, "mode": "", "error": "", "started": None}
_LOCK = threading.Lock()


def pull(full: bool = False, jira: Jira | None = None) -> dict:
    """Bring the copy up to date and return it. Raises JiraError."""
    jira = jira or Jira()
    started = dt.datetime.now().astimezone()
    old = load_copy()
    if old and not full:
        try:
            made = dt.datetime.fromisoformat(old["pulled_at"])
            full = (started - made).days >= FULL_AFTER_DAYS
        except (KeyError, ValueError):
            full = True
    full = full or old is None
    STATE.update(mode="full" if full else "recent", fetched=0)

    def counted(n):
        STATE["fetched"] += n

    sp = jira.story_point_fields()
    if not sp:
        raise JiraError("This Jira site has no Story Points field.")
    names = jira.project_names()
    fields = ",".join(["labels", "status", "resolutiondate", "statuscategorychangedate"] + sp)
    if full:
        tickets = {}
        jira.cloud_id()
        years = range(FIRST_YEAR, started.year + 1)

        def one(y):
            jql = f'statusCategory = Done AND created >= "{y}-01-01" AND created < "{y + 1}-01-01"'
            return jira.search(jql, fields, counted)

        with ThreadPoolExecutor(max_workers=WORKERS) as pool:
            for issues in pool.map(one, years):
                for it in issues:
                    row = ticket_row(it, sp)
                    if row:
                        tickets[it["key"]] = row
        # anything created before FIRST_YEAR
        for it in jira.search(f'statusCategory = Done AND created < "{FIRST_YEAR}-01-01"', fields, counted):
            row = ticket_row(it, sp)
            if row:
                tickets[it["key"]] = row
    else:
        tickets = dict(old["tickets"])
        since = dt.datetime.fromisoformat(old["pulled_at"]) - dt.timedelta(hours=SLACK_HOURS)
        jql = f'updated >= "{since:%Y-%m-%d %H:%M}"'
        for it in jira.search(jql, fields, counted):
            f = it.get("fields") or {}
            row = ticket_row(it, sp) if _is_done(f) else None
            if row:
                tickets[it["key"]] = row
            else:
                tickets.pop(it.get("key"), None)    # re-opened, or never done
    projects = dict((old or {}).get("projects") or {})
    projects.update(names)
    out = {
        "version": VERSION,
        "pulled_at": started.isoformat(timespec="seconds"),
        "full_at": started.isoformat(timespec="seconds") if full else (old or {}).get("full_at"),
        "mode": "full" if full else "recent",
        "seconds": round((dt.datetime.now().astimezone() - started).total_seconds(), 1),
        "site": jira.base_url,
        "projects": projects,
        "tickets": tickets,
    }
    save_copy(out)
    return out


def start_sync(full: bool = False) -> bool:
    """Pull in the background. False when a pull is already running."""
    if not _LOCK.acquire(blocking=False):
        return False
    STATE.update(running=True, error="", fetched=0, started=dt.datetime.now().isoformat(timespec="seconds"))

    def run():
        try:
            pull(full)
        except JiraError as e:
            STATE["error"] = str(e)
        except Exception as e:  # noqa: BLE001 - shown on the page rather than lost in the console
            STATE["error"] = f"The pull stopped: {type(e).__name__}: {e}"
        finally:
            STATE["running"] = False
            _LOCK.release()

    threading.Thread(target=run, daemon=True).start()
    return True


# ------------------------------------------------------------------ for the page
def _mi(day: str) -> int:
    return int(day[:4]) * 12 + int(day[5:7]) - 1


def _fy(mi: int) -> int:
    y, m = divmod(mi, 12)
    return y if m >= 3 else y - 1


def _plain(name: str) -> str:
    return "".join(ch for ch in (name or "").lower() if ch.isalnum())


def customer_links(projects: dict, customers: list) -> tuple[dict, dict]:
    """Which Inside Track customer each customer-work Jira project belongs to.
    Returns ({code: group name}, {group name: [customer names on the packages]})."""
    have = set(customers or [])
    by_plain = {_plain(c): c for c in have}
    link, groups = {}, {}
    for group, g in CUSTOMER_GROUPS.items():
        names = [c for c in g["customers"] if c in have]
        if names:
            groups[group] = names
            for code in g["jira"]:
                link[code] = group
    for code, name in projects.items():
        if code in link or AREA_BY_PROJECT.get(code, "Customer") != "Customer":
            continue
        c = by_plain.get(_plain(name)) or by_plain.get(_plain(code))
        if c:
            link[code] = c
            groups.setdefault(c, [c])
    return link, groups


def points_to_date(d: dict, today: dt.date | None = None) -> dict:
    """Points from 1 April to today, and over the same days a year earlier (same rules as the
    page: SCRUM label, ODM left out), for the 'Points to <date>' tile."""
    today = today or store.today()
    start = dt.date(today.year if today.month >= 4 else today.year - 1, 4, 1)
    back = lambda x: x.replace(year=x.year - 1) if (x.month, x.day) != (2, 29) else dt.date(x.year - 1, 2, 28)  # noqa: E731
    lo1, hi1, lo0, hi0 = start.isoformat(), today.isoformat(), back(start).isoformat(), back(today).isoformat()
    this = last = 0.0
    for code, pts, day, scrum in d["tickets"].values():
        if not pts or code in EXCLUDE_PROJECTS or (REQUIRE_LABEL and not scrum):
            continue
        day = str(day)[:10]
        if lo1 <= day <= hi1:
            this += pts
        elif lo0 <= day <= hi0:
            last += pts
    return {"fy": start.year, "day": hi1, "last_day": hi0, "this": round(this, 2), "last": round(last, 2)}


def summary(customers: list | None = None) -> dict:
    """Points by month and project, for the tickets that count, plus what was left out.
    With the package customers, each customer project also says which customer it belongs to."""
    d = load_copy()
    out = {
        "configured": configured(),
        "running": STATE["running"], "fetched": STATE["fetched"], "mode": STATE["mode"], "error": STATE["error"],
        "areas": list(AREAS),
        "has_copy": d is not None,
    }
    if not d:
        return out
    rows, left = {}, {}
    names = d.get("projects") or {}
    used = set()
    for code, pts, day, scrum in d["tickets"].values():
        if not pts:
            continue
        mi = _mi(day)
        lo = left.setdefault(str(_fy(mi)), {"odm": 0, "no_label": 0})
        if code in EXCLUDE_PROJECTS:
            lo["odm"] += pts
            continue
        if REQUIRE_LABEL and not scrum:
            lo["no_label"] += pts
            continue
        r = rows.setdefault((mi, code), [mi, code, 0, 0])
        r[2] += pts
        r[3] += 1
        used.add(code)
    link, groups = customer_links({c: names.get(c, c) for c in used}, customers)
    out.update(
        pulled_at=d.get("pulled_at"), full_at=d.get("full_at"), seconds=d.get("seconds"), site=d.get("site"),
        last_mode=d.get("mode"), tickets=len(d["tickets"]),
        projects={c: {"name": names.get(c, c), "area": AREA_BY_PROJECT.get(c, "Customer"), "customer": link.get(c)}
                  for c in sorted(used)},
        customer_groups=groups,
        package_groups={str(i): g for g, v in CUSTOMER_GROUPS.items() if g in groups for i in v.get("packages", [])},
        rows=[[mi, c, round(p, 2), n] for (mi, c), (_, _, p, n) in sorted(rows.items())],
        left_out={fy: {k: round(v, 2) for k, v in lo.items()} for fy, lo in sorted(left.items())},
        to_date=points_to_date(d),
    )
    return out


def weekly_points(weeks: int = 12, today: dt.date | None = None) -> dict:
    """Points finished each week (shown as Monday to Friday; a weekend finish counts in its week), for the KPIs page:
    the last `weeks` full weeks plus this week so far. Tickets labelled SCRUM, ODM included,
    as in the burndowns. Counted on the day each ticket was finished."""
    d = load_copy()
    out = {"has_copy": d is not None, "label": REQUIRE_LABEL, "running": STATE["running"], "error": STATE["error"]}
    if not d:
        return out
    today = today or store.today()
    monday = today - dt.timedelta(days=today.weekday())
    first = monday - dt.timedelta(weeks=weeks)
    names = d.get("projects") or {}
    pts, n, by = {}, {}, {}
    for code, p, day, scrum in d["tickets"].values():
        if not p or (REQUIRE_LABEL and not scrum):
            continue
        try:
            when = dt.date.fromisoformat(str(day)[:10])
        except ValueError:
            continue
        if not first <= when <= today:
            continue
        wk = when - dt.timedelta(days=when.weekday())
        pts[wk] = pts.get(wk, 0) + p
        n[wk] = n.get(wk, 0) + 1
        by.setdefault(wk, {})
        by[wk][code] = by[wk].get(code, 0) + p
    rows = []
    for i in range(weeks + 1):
        wk = first + dt.timedelta(weeks=i)
        top = sorted((by.get(wk) or {}).items(), key=lambda kv: -kv[1])[:4]
        rows.append({"monday": wk.isoformat(), "points": round(pts.get(wk, 0), 2), "tickets": n.get(wk, 0),
                     "partial": wk == monday, "top": [[names.get(c, c), round(v, 2)] for c, v in top]})
    out.update(pulled_at=d.get("pulled_at"), weeks=rows)
    return out


# ------------------------------------------------------------------ command line
def main(argv):
    store.cli_setup(argv)
    if "--check" in argv:
        cfg = config()
        print("token found:", bool(cfg["token"]), "| site:", cfg["base_url"])
        j = Jira(cfg)
        print("story point fields:", j.story_point_fields())
        print("projects:", len(j.project_names()))
        return 0
    if "--pull" in argv:
        t = time.time()
        d = pull("--full" in argv)
        print(f"{d['mode']} pull: {len(d['tickets'])} done tickets in the copy, {time.time() - t:.1f}s -> {store.where('jira_points')}")
        return 0
    print(__doc__)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
