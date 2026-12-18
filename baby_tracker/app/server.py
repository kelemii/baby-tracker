#!/usr/bin/env python3
"""Baby Tracker backend.

A dependency-free (stdlib only) HTTP server + SQLite store, designed to run as a
Home Assistant add-on behind Ingress. Home Assistant handles authentication and
remote access; this server only ever talks to the Supervisor's ingress proxy.
"""
import csv
import io
import json
import mimetypes
import os
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from sensors import Sensors

DATA_DIR = os.environ.get("DATA_DIR", "/data")
PORT = int(os.environ.get("PORT", "8099"))
# When running as an add-on, only accept connections from the ingress proxy.
INGRESS_ONLY = os.environ.get("INGRESS_ONLY", "0") == "1"
INGRESS_IPS = {"172.30.32.2", "127.0.0.1", "::1"}
STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")

TYPES = {"feed", "diaper", "sleep", "growth", "medicine", "temp", "tummy", "bath", "note"}
DEFAULT_PREFS = {"volume": "oz", "weight": "lb", "length": "in", "temp": "F"}

os.makedirs(DATA_DIR, exist_ok=True)
DB_PATH = os.path.join(DATA_DIR, "baby_tracker.db")
_lock = threading.Lock()
_db = sqlite3.connect(DB_PATH, check_same_thread=False)
_db.row_factory = sqlite3.Row
_db.executescript(
    """
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS babies (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        birth TEXT,
        created_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS entries (
        id INTEGER PRIMARY KEY,
        baby_id INTEGER NOT NULL REFERENCES babies(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        start INTEGER NOT NULL,
        end INTEGER,
        data TEXT NOT NULL DEFAULT '{}',
        note TEXT,
        created_by TEXT,
        created_at INTEGER,
        updated_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS ix_entries_baby_start ON entries(baby_id, start);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    """
)
_db.commit()


def now_ms():
    return int(time.time() * 1000)


def q(sql, args=(), one=False):
    with _lock:
        cur = _db.execute(sql, args)
        rows = cur.fetchall()
    return (rows[0] if rows else None) if one else rows


def x(sql, args=()):
    with _lock:
        cur = _db.execute(sql, args)
        _db.commit()
        return cur.lastrowid


def entry_dict(r):
    if r is None:
        return None
    d = dict(r)
    try:
        d["data"] = json.loads(d["data"] or "{}")
    except ValueError:
        d["data"] = {}
    return d


def get_prefs():
    r = q("SELECT value FROM settings WHERE key='prefs'", one=True)
    prefs = dict(DEFAULT_PREFS)
    if r:
        try:
            prefs.update(json.loads(r["value"]))
        except ValueError:
            pass
    return prefs


class BadRequest(Exception):
    pass


def as_int(v, name, allow_none=False):
    if v is None and allow_none:
        return None
    try:
        return int(v)
    except (TypeError, ValueError):
        raise BadRequest(f"{name} must be an integer")


def clean_entry(body, partial=False):
    out = {}
    if not partial or "type" in body:
        if body.get("type") not in TYPES:
            raise BadRequest("invalid type")
        out["type"] = body["type"]
    if not partial or "baby_id" in body:
        out["baby_id"] = as_int(body.get("baby_id"), "baby_id")
    if not partial or "start" in body:
        out["start"] = as_int(body.get("start"), "start")
    if "end" in body:
        out["end"] = as_int(body.get("end"), "end", allow_none=True)
    if "data" in body:
        if not isinstance(body["data"], dict):
            raise BadRequest("data must be an object")
        out["data"] = json.dumps(body["data"])
    if "note" in body:
        n = body.get("note")
        out["note"] = str(n)[:2000] if n else None
    if out.get("end") is not None and out.get("start") is not None and out["end"] < out["start"]:
        raise BadRequest("end is before start")
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "BabyTracker/1.0"

    def log_message(self, fmt, *args):  # quieter logs
        if os.environ.get("DEBUG"):
            super().log_message(fmt, *args)

    # ---------- helpers ----------
    def user(self):
        return (
            self.headers.get("X-Remote-User-Display-Name")
            or self.headers.get("X-Remote-User-Name")
            or ""
        )

    def send_json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_text(self, text, status=200, ctype="text/plain; charset=utf-8", extra=None):
        body = text.encode() if isinstance(text, str) else text
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def body(self, limit=1_000_000):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise BadRequest("body too large")
        raw = self.rfile.read(n) if n else b"{}"
        try:
            data = json.loads(raw or b"{}")
        except ValueError:
            raise BadRequest("invalid JSON")
        if not isinstance(data, dict):
            raise BadRequest("expected an object")
        return data

    def allowed(self):
        if INGRESS_ONLY and self.client_address[0] not in INGRESS_IPS:
            self.send_text("Forbidden", 403)
            return False
        return True

    def dispatch(self, method):
        if not self.allowed():
            return
        url = urlparse(self.path)
        path = url.path.rstrip("/") or "/"
        params = {k: v[-1] for k, v in parse_qs(url.query).items()}
        try:
            if path.startswith("/api/"):
                parts = path[5:].split("/")
                fn = getattr(self, f"api_{method}_{parts[0].replace('.', '_')}", None)
                if fn is None:
                    return self.send_json({"error": "not found"}, 404)
                return fn(params, *parts[1:])
            if method == "get":
                return self.static(path)
            self.send_json({"error": "not found"}, 404)
        except BadRequest as e:
            self.send_json({"error": str(e)}, 400)
        except TypeError:
            self.send_json({"error": "bad route"}, 404)
        finally:
            if method != "get":
                SENSORS.poke()

    def do_GET(self):
        self.dispatch("get")

    def do_POST(self):
        self.dispatch("post")

    def do_PUT(self):
        self.dispatch("put")

    def do_DELETE(self):
        self.dispatch("delete")

    # ---------- static ----------
    def static(self, path):
        name = "index.html" if path == "/" else path.lstrip("/")
        full = os.path.realpath(os.path.join(STATIC_DIR, name))
        if not full.startswith(os.path.realpath(STATIC_DIR) + os.sep) or not os.path.isfile(full):
            return self.send_text("Not found", 404)
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith("javascript"):
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            self.send_text(f.read(), 200, ctype, {"Cache-Control": "no-cache"})

    # ---------- api ----------
    def api_get_health(self, p):
        self.send_json({"ok": True})

    def api_get_state(self, p):
        babies = [dict(r) for r in q("SELECT * FROM babies ORDER BY id")]
        baby_id = as_int(p.get("baby_id"), "baby_id", True) if p.get("baby_id") else None
        if baby_id is None and babies:
            baby_id = babies[0]["id"]
        active, last = [], {}
        if baby_id is not None:
            active = [entry_dict(r) for r in q(
                "SELECT * FROM entries WHERE baby_id=? AND end IS NULL ORDER BY start", (baby_id,))]
            for t in ("feed", "diaper", "sleep"):
                last[t] = entry_dict(q(
                    "SELECT * FROM entries WHERE baby_id=? AND type=? AND end IS NOT NULL "
                    "ORDER BY start DESC LIMIT 1", (baby_id, t), one=True))
        self.send_json({
            "babies": babies, "baby_id": baby_id, "prefs": get_prefs(),
            "active": active, "last": last, "user": self.user(), "now": now_ms(),
        })

    def api_get_entries(self, p):
        baby_id = as_int(p.get("baby_id"), "baby_id")
        sql = "SELECT * FROM entries WHERE baby_id=?"
        args = [baby_id]
        if p.get("from"):
            # include entries that started earlier but were still running at `from`
            sql += " AND (start>=? OR end IS NULL OR end>=?)"
            f = as_int(p["from"], "from")
            args += [f, f]
        if p.get("to"):
            sql += " AND start<?"
            args.append(as_int(p["to"], "to"))
        if p.get("type"):
            sql += " AND type=?"
            args.append(p["type"])
        sql += " ORDER BY start DESC LIMIT ?"
        args.append(min(as_int(p.get("limit", 2000), "limit"), 10000))
        self.send_json([entry_dict(r) for r in q(sql, args)])

    def api_post_entries(self, p):
        e = clean_entry(self.body())
        t = now_ms()
        new_id = x(
            "INSERT INTO entries (baby_id,type,start,end,data,note,created_by,created_at,updated_at) "
            "VALUES (?,?,?,?,?,?,?,?,?)",
            (e["baby_id"], e["type"], e["start"], e.get("end"), e.get("data", "{}"),
             e.get("note"), self.user(), t, t))
        self.send_json(entry_dict(q("SELECT * FROM entries WHERE id=?", (new_id,), one=True)), 201)

    def api_post_import(self, p):
        """Bulk-add entries (already parsed by the browser). Skips exact duplicates,
        so importing the same file twice is harmless."""
        b = self.body(limit=50_000_000)
        baby_id = as_int(b.get("baby_id"), "baby_id")
        if not q("SELECT id FROM babies WHERE id=?", (baby_id,), one=True):
            raise BadRequest("unknown baby")
        items = b.get("entries")
        if not isinstance(items, list) or len(items) > 100_000:
            raise BadRequest("entries must be a list")
        key = lambda t, start, data: (t, start, json.dumps(json.loads(data or "{}"), sort_keys=True))
        seen = {key(r["type"], r["start"], r["data"]) for r in
                q("SELECT type,start,data FROM entries WHERE baby_id=?", (baby_id,))}
        rows, errors, dupes = [], [], 0
        t = now_ms()
        who = (self.user() + " (import)").strip()
        for i, item in enumerate(items):
            try:
                e = clean_entry({**item, "baby_id": baby_id})
            except BadRequest as err:
                errors.append({"index": i, "error": str(err)})
                continue
            if e.get("end") is None and e["type"] not in ("sleep", "tummy"):
                e["end"] = e["start"]
            k = key(e["type"], e["start"], e.get("data", "{}"))
            if k in seen:
                dupes += 1
                continue
            seen.add(k)
            rows.append((baby_id, e["type"], e["start"], e.get("end"), e.get("data", "{}"),
                         e.get("note"), who, t, t))
        with _lock:
            _db.executemany(
                "INSERT INTO entries (baby_id,type,start,end,data,note,created_by,created_at,updated_at) "
                "VALUES (?,?,?,?,?,?,?,?,?)", rows)
            _db.commit()
        self.send_json({"added": len(rows), "duplicates": dupes, "errors": errors})

    def api_put_entries(self, p, entry_id):
        entry_id = as_int(entry_id, "id")
        e = clean_entry(self.body(), partial=True)
        if not e:
            raise BadRequest("nothing to update")
        cur = q("SELECT * FROM entries WHERE id=?", (entry_id,), one=True)
        if cur is None:
            return self.send_json({"error": "not found"}, 404)
        start = e.get("start", cur["start"])
        end = e["end"] if "end" in e else cur["end"]
        if end is not None and end < start:
            raise BadRequest("end is before start")
        e["updated_at"] = now_ms()
        cols = ", ".join(f"{k}=?" for k in e)
        x(f"UPDATE entries SET {cols} WHERE id=?", (*e.values(), entry_id))
        self.send_json(entry_dict(q("SELECT * FROM entries WHERE id=?", (entry_id,), one=True)))

    def api_delete_entries(self, p, entry_id):
        x("DELETE FROM entries WHERE id=?", (as_int(entry_id, "id"),))
        self.send_json({"ok": True})

    def _baby_fields(self):
        b = self.body()
        name = str(b.get("name") or "").strip()[:100]
        if not name:
            raise BadRequest("name is required")
        birth = str(b.get("birth") or "")[:10] or None
        return name, birth

    def api_post_babies(self, p):
        name, birth = self._baby_fields()
        new_id = x("INSERT INTO babies (name,birth,created_at) VALUES (?,?,?)", (name, birth, now_ms()))
        self.send_json(dict(q("SELECT * FROM babies WHERE id=?", (new_id,), one=True)), 201)

    def api_put_babies(self, p, baby_id):
        name, birth = self._baby_fields()
        x("UPDATE babies SET name=?, birth=? WHERE id=?", (name, birth, as_int(baby_id, "id")))
        self.send_json({"ok": True})

    def api_delete_babies(self, p, baby_id):
        baby_id = as_int(baby_id, "id")
        x("DELETE FROM entries WHERE baby_id=?", (baby_id,))
        x("DELETE FROM babies WHERE id=?", (baby_id,))
        self.send_json({"ok": True})

    def api_put_prefs(self, p):
        b = self.body()
        prefs = get_prefs()
        allowed = {"volume": {"oz", "ml"}, "weight": {"lb", "kg"}, "length": {"in", "cm"}, "temp": {"F", "C"}}
        for k, opts in allowed.items():
            if b.get(k) in opts:
                prefs[k] = b[k]
        x("INSERT OR REPLACE INTO settings (key,value) VALUES ('prefs',?)", (json.dumps(prefs),))
        self.send_json(prefs)

    def api_get_export_csv(self, p):
        baby_id = as_int(p.get("baby_id"), "baby_id")
        baby = q("SELECT * FROM babies WHERE id=?", (baby_id,), one=True)
        rows = q("SELECT * FROM entries WHERE baby_id=? ORDER BY start", (baby_id,))
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["id", "type", "start_utc", "end_utc", "details", "note", "logged_by"])
        iso = lambda ms: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ms / 1000)) if ms else ""
        for r in rows:
            w.writerow([r["id"], r["type"], iso(r["start"]), iso(r["end"]), r["data"], r["note"] or "", r["created_by"] or ""])
        fname = f"baby-tracker-{(baby['name'] if baby else 'export').lower().replace(' ', '-')}.csv"
        self.send_text(buf.getvalue(), 200, "text/csv; charset=utf-8",
                       {"Content-Disposition": f'attachment; filename="{fname}"'})


def load_options():
    try:
        with open(os.path.join(DATA_DIR, "options.json")) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


SENSORS = Sensors(q, get_prefs, enabled=load_options().get("sensors", True))


def main():
    SENSORS.start()
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    srv.daemon_threads = True
    print(f"Baby Tracker listening on :{PORT}, data in {DB_PATH}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
