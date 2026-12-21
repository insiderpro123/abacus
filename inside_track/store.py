"""Inside Track: where the data lives.

Two homes for the same data, chosen by whoever hosts the package:

ON A PC (run.bat, server.py calls use_file)
    One JSON file, data\\inside_track.json beside the app folder. It sits in Dropbox, so:
    - every save re-reads the file first and applies just the one change, so two people with
      the app open on different machines do not wipe each other's packages;
    - a copy goes into data\\backups once an hour (the last 200 are kept);
    - the write goes to a temp file and is swapped in, retrying while Dropbox holds the file,
      then falls back to a plain write (Dropbox can refuse the swap outright).
    The Jira copies sit beside it as jira_points.json and jira_burndown.json.

ON THE LIVE PROCESS DASHBOARD (the blueprint calls use_db when nothing else was chosen)
    Two tables on the site's own database (DATABASE_URL, the same Postgres as Abacus and the
    CRM; with no DATABASE_URL, a SQLite file inside_track.db in the host app's folder):
      inside_track_doc     one row per document: "inside_track" (everything the app keeps),
                           "jira_points" and "jira_burndown" (the Jira copies)
      inside_track_backup  the "inside_track" document as it was before the first save of each
                           hour, compressed; the last 200 are kept
    A save locks the row (SELECT ... FOR UPDATE on Postgres), applies the one change and writes
    it back in the same transaction, so two people saving at once cannot wipe each other.
    Neither table name is used by the site's other models; keep it that way.

The site is the one copy once Inside Track is online (21 Dec 2026): today's data file is loaded
into it once with load_online.py, and the local app is for testing from then on.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import shutil
import threading
import time
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
MAIN = "inside_track"          # the document holding everything the app keeps
KEEP_BACKUPS = 200
KEEP_CHANGES = 2000

_lock = threading.Lock()
_MODE: str | None = None       # "file" or "db"; None means the file below (scripts, CLIs)


def default_file() -> Path:
    """The data file on a PC: 03 Live\\data\\inside_track.json (this package is 03 Live\\app\\inside_track)."""
    return HERE.parents[1] / "data" / "inside_track.json"


DATA_FILE = default_file()
BACKUP_DIR = DATA_FILE.parent / "backups"


# ------------------------------------------------------------------ choosing the home
def use_file(path) -> None:
    """Keep the data in a JSON file (its backups and Jira copies go beside it)."""
    global DATA_FILE, BACKUP_DIR, _MODE
    DATA_FILE = Path(path).resolve()
    BACKUP_DIR = DATA_FILE.parent / "backups"
    _MODE = "file"


_engine = None
_db_url = ""


def _normalise(url: str) -> str:
    # Render hands out the legacy postgres:// scheme, and a bare postgresql:// means psycopg v3
    # from SQLAlchemy 2.1 on, which the live site does not install. Same fix as its models.py.
    for legacy in ("postgres://", "postgresql://"):
        if url.startswith(legacy):
            return "postgresql+psycopg2://" + url[len(legacy):]
    return url


def use_db(url: str | None = None, root: str | Path | None = None) -> None:
    """Keep the data in the database at url, else DATABASE_URL, else a SQLite file
    inside_track.db in root (the host app's folder). Creates the two tables if missing."""
    global _engine, _db_url, _MODE
    from sqlalchemy import create_engine
    url = (url or os.environ.get("DATABASE_URL", "")).strip()
    if not url:
        url = "sqlite:///" + str(Path(root or HERE.parent).resolve() / "inside_track.db")
    url = _normalise(url)
    args = {"check_same_thread": False} if url.startswith("sqlite") else {}
    _engine = create_engine(url, future=True, pool_pre_ping=True, connect_args=args)
    _db_url = url
    _tables().create_all(_engine)
    _MODE = "db"


def chosen() -> bool:
    """True once use_file or use_db has been called."""
    return _MODE is not None


def mode() -> str:
    return _MODE or "file"


def where(name: str = MAIN) -> str:
    """Where a document lives, in words (for messages and /ping)."""
    if mode() == "db":
        safe = _db_url.split("@")[-1] if "@" in _db_url else _db_url
        return f"database {safe} ({name})"
    return str(_file_for(name))


def cli_setup(argv: list) -> None:
    """For the command-line tools: --data PATH, --db URL, else DATABASE_URL, else the PC's file."""
    if "--data" in argv:
        use_file(argv[argv.index("--data") + 1])
    elif "--db" in argv:
        use_db(argv[argv.index("--db") + 1])
    elif os.environ.get("DATABASE_URL"):
        use_db()
    else:
        use_file(DATA_FILE)


# ------------------------------------------------------------------ the database tables
_meta = None


def _tables():
    global _meta, _docs, _backups
    if _meta is None:
        from sqlalchemy import Column, DateTime, Integer, LargeBinary, MetaData, String, Table, Text
        _meta = MetaData()
        _docs = Table("inside_track_doc", _meta,
                      Column("name", String(40), primary_key=True),
                      Column("body", Text, nullable=False),
                      Column("updated_at", DateTime, nullable=False))
        _backups = Table("inside_track_backup", _meta,
                         Column("id", Integer, primary_key=True, autoincrement=True),
                         Column("stamp", String(16), nullable=False, index=True),
                         Column("taken_at", DateTime, nullable=False),
                         Column("body", LargeBinary, nullable=False))
    return _meta


# ------------------------------------------------------------------ time (UK, also on a UTC server)
def now() -> dt.datetime:
    """Now in UK time, without a zone: the live site's server runs on UTC."""
    try:
        from zoneinfo import ZoneInfo
        return dt.datetime.now(ZoneInfo("Europe/London")).replace(tzinfo=None, microsecond=0)
    except Exception:  # noqa: BLE001 - a Windows PC without tzdata: its own clock is UK time
        return dt.datetime.now().replace(microsecond=0)


def today() -> dt.date:
    return now().date()


# ------------------------------------------------------------------ files
def _file_for(name: str) -> Path:
    return DATA_FILE if name == MAIN else DATA_FILE.parent / f"{name}.json"


def write_json(path: Path, data: dict, indent: int | None = 1) -> None:
    text = json.dumps(data, indent=indent, ensure_ascii=False, separators=None if indent else (",", ":"))
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(text.encode("utf-8"))
    for _ in range(8):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            time.sleep(0.25)
    path.write_bytes(text.encode("utf-8"))
    try:
        tmp.unlink()
    except OSError:
        pass


def read_json(path: Path) -> dict:
    last = None
    for _ in range(6):
        try:
            return json.loads(path.read_bytes().decode("utf-8"))
        except (OSError, ValueError) as e:  # mid-sync or mid-write: try again
            last = e
            time.sleep(0.25)
    raise last


def _backup_file() -> None:
    if not DATA_FILE.exists():
        return
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = now().strftime("%Y-%m-%d_%H00")
    dest = BACKUP_DIR / f"inside_track_{stamp}.json"
    if not dest.exists():
        shutil.copyfile(DATA_FILE, dest)
        olds = sorted(BACKUP_DIR.glob("inside_track_*.json"))
        for f in olds[:-KEEP_BACKUPS]:
            try:
                f.unlink()
            except OSError:
                pass


# ------------------------------------------------------------------ the main document
def exists() -> bool:
    """True when there is data to show (the site is empty until load_online.py has run)."""
    if mode() == "db":
        return _db_get(MAIN) is not None
    return DATA_FILE.exists()


def load() -> dict:
    if mode() == "db":
        body = _db_get(MAIN)
        if body is None:
            raise LookupError("There is no Inside Track data on this site yet (see load_online.py).")
        return json.loads(body)
    return read_json(DATA_FILE)


def mutate(fn):
    """Re-read the data, let fn change it (fn returns a result), save, return (result, data)."""
    with _lock:
        if mode() == "db":
            return _db_mutate(fn)
        data = load()
        result = fn(data)
        _backup_file()
        _cap(data)
        write_json(DATA_FILE, data)
        return result, data


def _cap(data: dict) -> None:
    if len(data.get("changes", [])) > KEEP_CHANGES:
        data["changes"] = data["changes"][-KEEP_CHANGES:]


def _db_get(name: str) -> str | None:
    from sqlalchemy import select
    with _engine.connect() as c:
        row = c.execute(select(_docs.c.body).where(_docs.c.name == name)).first()
    return row[0] if row else None


def _db_mutate(fn):
    from sqlalchemy import select, update
    with _engine.begin() as c:
        row = c.execute(select(_docs.c.body).where(_docs.c.name == MAIN).with_for_update()).first()
        if row is None:
            raise LookupError("There is no Inside Track data on this site yet (see load_online.py).")
        old = row[0]
        data = json.loads(old)
        result = fn(data)
        _cap(data)
        c.execute(update(_docs).where(_docs.c.name == MAIN)
                  .values(body=json.dumps(data, ensure_ascii=False), updated_at=now()))
        _db_backup(c, old)
    return result, data


def _db_backup(c, body: str) -> None:
    """Keep the document as it was before the first save of each hour; the last 200."""
    from sqlalchemy import delete, insert, select
    stamp = now().strftime("%Y-%m-%d_%H00")
    if c.execute(select(_backups.c.id).where(_backups.c.stamp == stamp)).first():
        return
    c.execute(insert(_backups).values(stamp=stamp, taken_at=now(), body=zlib.compress(body.encode("utf-8"), 6)))
    old = [r[0] for r in c.execute(select(_backups.c.id).order_by(_backups.c.id.desc()).offset(KEEP_BACKUPS))]
    if old:
        c.execute(delete(_backups).where(_backups.c.id.in_(old)))


def put(data: dict, name: str = MAIN) -> None:
    """Write a whole document as it stands (load_online.py; the Jira copies)."""
    if mode() == "db":
        from sqlalchemy import insert, select, update
        body = json.dumps(data, ensure_ascii=False, separators=(",", ":") if name != MAIN else None)
        with _engine.begin() as c:
            if c.execute(select(_docs.c.name).where(_docs.c.name == name)).first():
                c.execute(update(_docs).where(_docs.c.name == name).values(body=body, updated_at=now()))
            else:
                c.execute(insert(_docs).values(name=name, body=body, updated_at=now()))
        return
    write_json(_file_for(name), data, indent=1 if name == MAIN else None)


# ------------------------------------------------------------------ the Jira copies
def load_doc(name: str) -> dict | None:
    """A side document (the Jira copies), or None when there is none yet or it cannot be read."""
    try:
        if mode() == "db":
            body = _db_get(name)
            return json.loads(body) if body else None
        return json.loads(_file_for(name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def save_doc(name: str, data: dict) -> None:
    put(data, name)


# ------------------------------------------------------------------ the change log
def who() -> str:
    """Who is making the change: the name given at Inside Track's sign-in on the site,
    else "Team" on the site (no own sign-in, so no name), else this PC's user."""
    try:
        from flask import current_app, has_request_context, session
        if has_request_context():
            if session.get("inside_track_who"):
                return session["inside_track_who"]
            if not current_app.config.get("INSIDE_TRACK_OPEN"):
                return "Team"
    except Exception:  # noqa: BLE001 - outside Flask (scripts)
        pass
    return os.environ.get("INSIDE_TRACK_USER") or os.environ.get("USERNAME") or os.environ.get("USER") or ""


def log_change(data: dict, action: str, pkg: dict | None, diff: dict | None = None, note: str = "") -> None:
    data.setdefault("changes", []).append({
        "when": now().isoformat(),
        "who": who(),
        "action": action,
        "id": pkg.get("id") if pkg else None,
        "customer": pkg.get("customer") if pkg else None,
        "name": pkg.get("name") if pkg else None,
        "diff": diff or {},
        "note": note,
    })
