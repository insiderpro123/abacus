"""Abacus 3.0: where the data lives.

ON A PC (run.bat; server.py calls use_file)
    data\\abacus.json beside the app folder, re-read before every save so edits from another PC
    on the same Dropbox file are kept; attached forms in data\\files\\<package id>\\; a copy in
    data\\backups before the first save of each hour (last 200 kept).

ON THE LIVE PROCESS DASHBOARD (the blueprint calls use_db when nothing else was chosen)
    Three tables on the site's database (DATABASE_URL; with none, abacus3.db in the site folder):
      abacus3_doc      one row, "abacus3": everything except the attached files
      abacus3_file     the attached forms themselves (Render's disk is wiped on every deploy)
      abacus3_backup   the document before the first save of each hour, compressed, last 200
    A save locks the row (SELECT ... FOR UPDATE on Postgres), so two people saving at once are
    both kept. No other model on the site uses these table names.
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
MAIN = "abacus3"
KEEP_BACKUPS = 200
_lock = threading.Lock()
_MODE: str | None = None
DATA_FILE = HERE.parents[1] / "data" / "abacus.json"
_engine = None
_db_url = ""
_meta = _docs = _files = _backups = None


def empty() -> dict:
    return {"packages": [], "next_id": 1, "changes": []}


# ------------------------------------------------------------------ choosing the home
def use_file(path) -> None:
    global DATA_FILE, _MODE
    DATA_FILE = Path(path).resolve()
    _MODE = "file"


def _normalise(url: str) -> str:
    # same fix as the site's models.py: postgres:// is legacy, and a bare postgresql:// means
    # psycopg v3 from SQLAlchemy 2.1 on, which the site does not install
    for legacy in ("postgres://", "postgresql://"):
        if url.startswith(legacy):
            return "postgresql+psycopg2://" + url[len(legacy):]
    return url


def use_db(url: str | None = None, root: str | Path | None = None) -> None:
    global _engine, _db_url, _MODE
    from sqlalchemy import create_engine
    url = (url or os.environ.get("DATABASE_URL", "")).strip()
    if not url:
        url = "sqlite:///" + str(Path(root or HERE.parent).resolve() / "abacus3.db")
    url = _normalise(url)
    args = {"check_same_thread": False} if url.startswith("sqlite") else {}
    _engine = create_engine(url, future=True, pool_pre_ping=True, connect_args=args)
    _db_url = url
    _tables().create_all(_engine)
    _MODE = "db"


def chosen() -> bool:
    return _MODE is not None


def mode() -> str:
    return _MODE or "file"


def where() -> str:
    if mode() == "db":
        return "database " + (_db_url.split("@")[-1] if "@" in _db_url else _db_url)
    return str(DATA_FILE)


def _tables():
    global _meta, _docs, _files, _backups
    if _meta is None:
        from sqlalchemy import Column, DateTime, Integer, LargeBinary, MetaData, String, Table, Text
        _meta = MetaData()
        _docs = Table("abacus3_doc", _meta,
                      Column("name", String(40), primary_key=True),
                      Column("body", Text, nullable=False),
                      Column("updated_at", DateTime, nullable=False))
        _files = Table("abacus3_file", _meta,
                       Column("id", Integer, primary_key=True, autoincrement=True),
                       Column("package_id", Integer, nullable=False, index=True),
                       Column("stored", String(260), nullable=False, index=True),
                       Column("body", LargeBinary, nullable=False),
                       Column("added_at", DateTime, nullable=False))
        _backups = Table("abacus3_backup", _meta,
                         Column("id", Integer, primary_key=True, autoincrement=True),
                         Column("stamp", String(16), nullable=False, index=True),
                         Column("taken_at", DateTime, nullable=False),
                         Column("body", LargeBinary, nullable=False))
    return _meta


# ------------------------------------------------------------------ time and people
def now_dt() -> dt.datetime:
    """UK time without a zone: the site's server runs on UTC."""
    try:
        from zoneinfo import ZoneInfo
        return dt.datetime.now(ZoneInfo("Europe/London")).replace(tzinfo=None, microsecond=0)
    except Exception:  # noqa: BLE001 - a Windows PC without tzdata: its clock is UK time
        return dt.datetime.now().replace(microsecond=0)


def now() -> str:
    return now_dt().isoformat()


def today() -> str:
    return now_dt().date().isoformat()


def who() -> str:
    """This PC's user; on the site, where there is only the team password, "Team"."""
    if mode() == "db":
        return "Team"
    return os.environ.get("ABACUS_USER") or os.environ.get("USERNAME") or os.environ.get("USER") or ""


# ------------------------------------------------------------------ the document
def _read_file() -> dict:
    if not DATA_FILE.exists():
        return empty()
    for i in range(6):                      # Dropbox can hold the file for a moment
        try:
            return json.loads(DATA_FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            if i == 5:
                raise
            time.sleep(0.3)
    return empty()


def _write_file(data: dict) -> None:
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, indent=1, ensure_ascii=False)
    tmp = DATA_FILE.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    for _ in range(6):
        try:
            os.replace(tmp, DATA_FILE)      # Dropbox sometimes refuses a rename over the file
            return
        except PermissionError:
            time.sleep(0.3)
    DATA_FILE.write_text(text, encoding="utf-8")
    tmp.unlink(missing_ok=True)


def _backup_file() -> None:
    if not DATA_FILE.exists():
        return
    bdir = DATA_FILE.parent / "backups"
    bdir.mkdir(exist_ok=True)
    dest = bdir / f"abacus_{now_dt():%Y-%m-%d_%H}00.json"
    if not dest.exists():
        shutil.copy2(DATA_FILE, dest)
        for old in sorted(bdir.glob("abacus_*.json"))[:-KEEP_BACKUPS]:
            old.unlink(missing_ok=True)


def get() -> dict:
    if mode() == "db":
        from sqlalchemy import select
        with _engine.connect() as c:
            row = c.execute(select(_docs.c.body).where(_docs.c.name == MAIN)).first()
        return json.loads(row[0]) if row else empty()
    return _read_file()


def mutate(fn):
    """Run fn(data) on the latest copy and save it. Returns (fn's result, data)."""
    with _lock:
        if mode() == "db":
            return _db_mutate(fn)
        data = _read_file()
        res = fn(data)
        _backup_file()
        _write_file(data)
        return res, data


def _db_mutate(fn):
    from sqlalchemy import delete, insert, select, update
    with _engine.begin() as c:
        row = c.execute(select(_docs.c.body).where(_docs.c.name == MAIN).with_for_update()).first()
        old = row[0] if row else None
        data = json.loads(old) if old else empty()
        res = fn(data)
        body = json.dumps(data, ensure_ascii=False)
        if row:
            c.execute(update(_docs).where(_docs.c.name == MAIN).values(body=body, updated_at=now_dt()))
        else:
            c.execute(insert(_docs).values(name=MAIN, body=body, updated_at=now_dt()))
        if old:
            stamp = now_dt().strftime("%Y-%m-%d_%H00")
            if not c.execute(select(_backups.c.id).where(_backups.c.stamp == stamp)).first():
                c.execute(insert(_backups).values(stamp=stamp, taken_at=now_dt(),
                                                  body=zlib.compress(old.encode("utf-8"), 6)))
                gone = [r[0] for r in c.execute(select(_backups.c.id).order_by(_backups.c.id.desc())
                                                 .offset(KEEP_BACKUPS))]
                if gone:
                    c.execute(delete(_backups).where(_backups.c.id.in_(gone)))
    return res, data


# ------------------------------------------------------------------ attached forms
def save_file(pid: int, stored: str, raw: bytes) -> None:
    if mode() == "db":
        from sqlalchemy import insert
        with _engine.begin() as c:
            c.execute(insert(_files).values(package_id=pid, stored=stored, body=raw, added_at=now_dt()))
        return
    d = DATA_FILE.parent / "files" / str(pid)
    d.mkdir(parents=True, exist_ok=True)
    (d / stored).write_bytes(raw)


def has_data() -> bool:
    if mode() == "db":
        from sqlalchemy import select
        with _engine.connect() as c:
            return c.execute(select(_docs.c.name).where(_docs.c.name == MAIN)).first() is not None
    return DATA_FILE.exists()


def stored_names(pid: int) -> set:
    if mode() == "db":
        from sqlalchemy import select
        with _engine.connect() as c:
            return {r[0] for r in c.execute(select(_files.c.stored).where(_files.c.package_id == pid))}
    d = DATA_FILE.parent / "files" / str(pid)
    return {f.name for f in d.iterdir()} if d.is_dir() else set()


def read_file(pid: int, stored: str) -> bytes | None:
    if mode() == "db":
        from sqlalchemy import select
        with _engine.connect() as c:
            row = c.execute(select(_files.c.body).where(_files.c.package_id == pid, _files.c.stored == stored)
                            .order_by(_files.c.id.desc())).first()
        return bytes(row[0]) if row else None
    f = DATA_FILE.parent / "files" / str(pid) / stored
    if f.parent.resolve() != (DATA_FILE.parent / "files" / str(pid)).resolve() or not f.is_file():
        return None
    return f.read_bytes()


# ------------------------------------------------------------------ the change log
def log(data: dict, action: str, pkg: dict | None, what: str) -> None:
    data.setdefault("changes", []).insert(0, {
        "when": now(), "who": who(), "action": action,
        "id": pkg.get("id") if pkg else None,
        "package": f"{pkg.get('customer')} / {pkg.get('name')}" if pkg else "", "what": what})
    del data["changes"][2000:]
