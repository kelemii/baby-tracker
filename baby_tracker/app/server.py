#!/usr/bin/env python3
"""Baby Tracker backend.

A dependency-free (stdlib only) HTTP server + SQLite store, designed to run as a
Home Assistant add-on behind Ingress. Home Assistant handles authentication on
the ingress port, which only accepts the Supervisor's ingress proxy.

Optionally a second, "direct" listener (HTTPS only) serves the same app to the
iPhone app without going through Home Assistant. Every request on it needs a
per-phone token, created from the ingress UI; see direct.py.
"""
import csv
import io
import json
import math
import mimetypes
import os
import re
import sqlite3
import threading
import time
import traceback
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlparse

from sensors import Sensors
import direct
import scan_ai

DATA_DIR = os.environ.get("DATA_DIR", "/data")
PORT = int(os.environ.get("PORT", "8099"))
# When running as an add-on, only accept connections from the ingress proxy.
INGRESS_ONLY = os.environ.get("INGRESS_ONLY", "0") == "1"
INGRESS_IPS = {"172.30.32.2", "127.0.0.1", "::1"}
STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")

TYPES = {"feed", "diaper", "sleep", "growth", "medicine", "temp", "tummy", "bath", "note"}
TIMER_TYPES = {"sleep", "tummy"}  # the only entries that may be running (end is null)
# Times are milliseconds since 1970. Anything outside 2000..2100 is a mistake
# (most often seconds sent as milliseconds), so it is refused.
MIN_MS, MAX_MS = 946_684_800_000, 4_102_444_800_000
MAX_DATA_BYTES = 20_000   # one entry's details, as JSON
MAX_NOTE = 2000
MAX_IMPORT_ENTRIES = 100_000
MAX_IMPORT_BYTES = 32_000_000
MAX_SCAN_BYTES = 15_000_000
SCANS_PER_HOUR = 30
# A deleted baby is hidden at once but kept this long, so it can be brought back.
KEEP_DELETED_MS = 30 * 86_400_000
# API routes that only exist inside Home Assistant (never on the phone port).
INGRESS_ONLY_ROUTES = {"devices"}
# Sent with every response. Scripts and styles only load from the add-on itself,
# and inline scripts don't run, so text that slipped into the page as HTML can't
# run code. (The phone port adds its own stricter set, see direct.py.)
CSP = ("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
       "script-src 'self'; base-uri 'none'; form-action 'self'")
DEFAULT_PREFS = {"volume": "oz", "weight": "lb", "length": "in", "temp": "F",
                 "formula_kcal_oz": 20, "breastmilk_kcal_oz": 20}
FOOD_UNITS = {"tbsp", "tsp", "oz", "g", "cup", "piece", "pouch", "jar"}
# Starting food list (calories per unit). Rough averages for plain foods;
# the user edits these in Settings to match what they actually serve.
DEFAULT_FOODS = [
    {"id": "f1", "name": "Infant oatmeal cereal (dry)", "unit": "tbsp", "kcal": 15},
    {"id": "f2", "name": "Avocado, mashed", "unit": "tbsp", "kcal": 24},
    {"id": "f3", "name": "Banana, mashed", "unit": "tbsp", "kcal": 13},
    {"id": "f4", "name": "Sweet potato puree", "unit": "tbsp", "kcal": 11},
    {"id": "f5", "name": "Carrot puree", "unit": "tbsp", "kcal": 5},
    {"id": "f6", "name": "Pea puree", "unit": "tbsp", "kcal": 9},
    {"id": "f7", "name": "Butternut squash puree", "unit": "tbsp", "kcal": 6},
    {"id": "f8", "name": "Applesauce, unsweetened", "unit": "tbsp", "kcal": 6},
    {"id": "f9", "name": "Pear puree", "unit": "tbsp", "kcal": 7},
    {"id": "f10", "name": "Whole-milk yogurt, plain", "unit": "tbsp", "kcal": 9},
    {"id": "f11", "name": "Scrambled egg", "unit": "tbsp", "kcal": 22},
    {"id": "f12", "name": "Chicken puree", "unit": "tbsp", "kcal": 20},
    {"id": "f13", "name": "Peanut butter (thinned)", "unit": "tsp", "kcal": 31},
    {"id": "f14", "name": "Blueberries, mashed", "unit": "tbsp", "kcal": 5},
    {"id": "f15", "name": "Puffs", "unit": "piece", "kcal": 0.5},
]
TIME_RE = re.compile(r"([01]\d|2[0-3]):[0-5]\d")       # use with fullmatch
DATE_RE = re.compile(r"\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])")
CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")

# Each request runs in its own thread. On Alpine (the add-on's image) a thread
# gets a 128 KB stack unless told otherwise, which is too small for Python to
# notice runaway recursion before the stack is gone: one request holding 100,000
# nested "[" ended the whole add-on with a segmentation fault. With 4 MB, Python
# raises RecursionError instead. (Requests nested that deeply are also refused
# before they are parsed, see too_deep.)
try:
    threading.stack_size(4 * 1024 * 1024)
except (ValueError, RuntimeError):
    pass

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
    -- "the last feed/diaper/bath/weight" without reading back through every other entry
    CREATE INDEX IF NOT EXISTS ix_entries_baby_type_start ON entries(baby_id, type, start);
    -- running timers (end IS NULL), and entries that ended after a given time
    CREATE INDEX IF NOT EXISTS ix_entries_baby_end ON entries(baby_id, end, start);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS appointments (
        id INTEGER PRIMARY KEY,
        baby_id INTEGER NOT NULL REFERENCES babies(id) ON DELETE CASCADE,
        start INTEGER NOT NULL,
        title TEXT NOT NULL,
        location TEXT,
        notes TEXT,
        created_by TEXT,
        created_at INTEGER,
        updated_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS ix_appt_baby_start ON appointments(baby_id, start);
    CREATE TABLE IF NOT EXISTS devices (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_by TEXT,
        created_at INTEGER,
        last_used INTEGER,
        last_ip TEXT
    );
    """
)
if "settings" not in [r[1] for r in _db.execute("PRAGMA table_info(babies)")]:
    _db.execute("ALTER TABLE babies ADD COLUMN settings TEXT NOT NULL DEFAULT '{}'")
if "deleted_at" not in [r[1] for r in _db.execute("PRAGMA table_info(babies)")]:
    _db.execute("ALTER TABLE babies ADD COLUMN deleted_at INTEGER")  # set while deleted but still restorable
if "deleted_at" not in [r[1] for r in _db.execute("PRAGMA table_info(entries)")]:
    # A deleted entry is hidden at once and kept for 30 days ("Recently deleted").
    _db.execute("ALTER TABLE entries ADD COLUMN deleted_at INTEGER")
# only the deleted ones are in this index, so it stays tiny
_db.execute("CREATE INDEX IF NOT EXISTS ix_entries_deleted ON entries(baby_id, deleted_at) WHERE deleted_at IS NOT NULL")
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
        try:
            cur = _db.execute(sql, args)
            _db.commit()
        except Exception:
            _db.rollback()
            raise
        return cur.lastrowid


def tx(statements):
    """Run several statements as one change: all of them, or none."""
    with _lock:
        try:
            for sql, args in statements:
                if isinstance(args, list):
                    _db.executemany(sql, args)
                else:
                    _db.execute(sql, args)
            _db.commit()
        except Exception:
            _db.rollback()
            raise


# ---------- JSON ----------
# Python's json module reads and writes NaN and Infinity, which are not JSON:
# a browser refuses the whole answer. Requests containing them are rejected,
# and anything already stored is read back as null.
def _reject_constant(name):
    raise ValueError(f"{name} is not valid JSON")


def _finite(text):
    f = float(text)
    if not math.isfinite(f):
        raise ValueError("number out of range")
    return f


def _finite_or_none(text):
    f = float(text)
    return f if math.isfinite(f) else None


MAX_JSON_DEPTH = 32  # the app's own requests nest about five levels
_JSON_STRING = re.compile(rb'"(?:[^"\\]|\\.)*"')
_NOT_BRACKETS = bytes(set(range(256)) - set(b"[]{}"))


def too_deep(raw, limit=MAX_JSON_DEPTH):
    """True if JSON text nests lists and objects more than `limit` deep.
    Works on the raw bytes, so nothing is parsed (and nothing recurses) first."""
    text = _JSON_STRING.sub(b"", raw)  # brackets inside strings don't count
    if text.count(b"[") + text.count(b"{") <= limit:
        return False
    text = text.translate(None, _NOT_BRACKETS)
    for _ in range(limit):  # each round removes the innermost pairs
        peeled = text.replace(b"[]", b"").replace(b"{}", b"")
        if len(peeled) == len(text):
            break
        text = peeled
    return bool(text)


def parse_json(raw):
    """Strict parse for request bodies. Raises ValueError."""
    if too_deep(raw):
        raise ValueError("nested too deeply")
    try:
        return json.loads(raw, parse_constant=_reject_constant, parse_float=_finite)
    except RecursionError:
        raise ValueError("nested too deeply")


def stored_json(text, default):
    """Tolerant parse for values read from the database: never raises, and
    always returns the same kind of value as `default`."""
    try:
        v = json.loads(text or "", parse_constant=lambda _: None, parse_float=_finite_or_none)
    except (ValueError, TypeError, RecursionError):
        return default
    return v if isinstance(v, type(default)) else default


def entry_dict(r):
    if r is None:
        return None
    d = dict(r)
    d["data"] = stored_json(d["data"], {})
    return d


def baby_dict(r):
    d = dict(r)
    d["settings"] = stored_json(d.get("settings"), {})
    return d


def get_foods():
    r = q("SELECT value FROM settings WHERE key='foods'", one=True)
    foods = stored_json(r["value"], []) if r else None
    return foods if r and all(isinstance(f, dict) for f in foods) else DEFAULT_FOODS


def get_prefs():
    r = q("SELECT value FROM settings WHERE key='prefs'", one=True)
    prefs = dict(DEFAULT_PREFS)
    if r:
        prefs.update(stored_json(r["value"], {}))
    return prefs


# ---------- validation ----------
class BadRequest(Exception):
    status = 400


class TooLarge(BadRequest):
    status = 413


def as_int(v, name, allow_none=False, lo=None, hi=None):
    """An integer from a JSON number or a string of digits (query strings and
    paths). Fractions are dropped, as before; true/false, NaN and numbers too
    large to store are refused."""
    if v is None and allow_none:
        return None
    try:
        if isinstance(v, bool) or (isinstance(v, float) and not math.isfinite(v)):
            raise ValueError
        n = int(v)
    except (TypeError, ValueError, OverflowError):
        raise BadRequest(f"{name} must be an integer")
    if abs(n) >= 2 ** 63:
        raise BadRequest(f"{name} is out of range")
    if (lo is not None and n < lo) or (hi is not None and n > hi):
        raise BadRequest(f"{name} must be between {lo} and {hi}")
    return n


def as_ms(v, name, allow_none=False):
    """A time in milliseconds since 1970, between the years 2000 and 2100."""
    n = as_int(v, name, allow_none)
    if n is not None and not MIN_MS <= n < MAX_MS:
        raise BadRequest(f"{name} must be a time in milliseconds")
    return n


def _number(v, name, lo=0, hi=1e7):
    if v is None:
        return
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not lo <= v <= hi:
        raise BadRequest(f"{name} must be a number between {lo:g} and {hi:g}")


def _text(v, name, limit=200):
    if v is not None and (not isinstance(v, str) or len(v) > limit):
        raise BadRequest(f"{name} must be text of at most {limit} characters")


def clean_data(type_, data):
    """Checks an entry's details and returns them as JSON text.

    The app, the Home Assistant sensors and the iPhone widget all read these
    fields without checking them again, so the fields they rely on must have
    the right kind of value here. Fields this version doesn't know are kept
    as they are (a newer app may add some), within the size limit."""
    if not isinstance(data, dict):
        raise BadRequest("data must be an object")
    if type_ == "feed":
        _text(data.get("method"), "method", 20)
        _text(data.get("contents"), "contents", 20)
        _text(data.get("food"), "food", 12_000)
        _number(data.get("kcal"), "kcal", 0, 100_000)
        if data.get("method") == "bottle":
            _number(data.get("amount"), "amount", 0, 5000)  # mL
        else:
            amount = data.get("amount")  # older solids: "2 tbsp" or a number
            if isinstance(amount, str):
                _text(amount, "amount", 40)
            else:
                _number(amount, "amount", 0, 100_000)
        items = data.get("items")
        if items is not None:
            if not isinstance(items, list) or len(items) > 50:
                raise BadRequest("items must be a list of at most 50 foods")
            for it in items:
                if not isinstance(it, dict) or not isinstance(it.get("name"), str) or not it["name"].strip():
                    raise BadRequest("each food needs a name")
                _text(it["name"], "food name", 200)
                _text(it.get("unit"), "food unit", 20)
                if isinstance(it.get("amount"), str):
                    _text(it["amount"], "food amount", 40)
                else:
                    _number(it.get("amount"), "food amount", 0, 100_000)
                for k in ("kcal", "ate", "tsp"):
                    _number(it.get(k), k, 0, 100_000)
    elif type_ == "diaper":
        _text(data.get("kind"), "kind", 20)
        _text(data.get("color"), "color", 20)
    elif type_ == "sleep":
        wakes = data.get("wakes")
        if wakes is not None:
            if not isinstance(wakes, list) or len(wakes) > 100:
                raise BadRequest("wakes must be a list of at most 100 wakes")
            for w in wakes:
                if not isinstance(w, dict) or w.get("start") is None:
                    raise BadRequest("each wake needs a start time")
                _number(w["start"], "wake start", MIN_MS, MAX_MS)
                _number(w.get("end"), "wake end", MIN_MS, MAX_MS)
    elif type_ == "growth":
        for k in ("weight", "length", "head"):  # grams, cm, cm
            _number(data.get(k), k, 0, 1_000_000)
    elif type_ == "medicine":
        _text(data.get("name"), "name")
        _text(data.get("dose"), "dose")
    elif type_ == "temp":
        _number(data.get("value"), "value", -100, 1000)  # degrees C
    try:
        text = json.dumps(data, allow_nan=False)
    except (ValueError, RecursionError):
        raise BadRequest("data is not valid JSON")
    if len(text) > MAX_DATA_BYTES:
        raise BadRequest("data is too large")
    return text


def clean_entry(body, partial=False):
    """Checks an entry from a request. With `partial` (an update), only the
    fields that were sent are returned; "data" still needs the entry's type,
    which the caller passes in as body["type"] if the request left it out."""
    if not isinstance(body, dict):
        raise BadRequest("each entry must be an object")
    out = {}
    if not partial or "type" in body:
        if not isinstance(body.get("type"), str) or body["type"] not in TYPES:
            raise BadRequest("invalid type")
        out["type"] = body["type"]
    if not partial or "baby_id" in body:
        out["baby_id"] = as_int(body.get("baby_id"), "baby_id")
    if not partial or "start" in body:
        out["start"] = as_ms(body.get("start"), "start")
    if "end" in body:
        out["end"] = as_ms(body.get("end"), "end", allow_none=True)
    if "data" in body:
        out["data"] = clean_data(out.get("type"), body["data"])
    if "note" in body:
        n = body.get("note")
        if n is not None and not isinstance(n, str):
            raise BadRequest("note must be text")
        out["note"] = n[:MAX_NOTE] if n else None
    if out.get("end") is not None and out.get("start") is not None and out["end"] < out["start"]:
        raise BadRequest("end is before start")
    return out


CHANGED = "Someone else just changed this. It has been updated here: check it and try again."

# Everything the app can change belongs to a baby that has not been deleted.
LIVE = "baby_id IN (SELECT id FROM babies WHERE deleted_at IS NULL)"
# An entry that has not been deleted. Everything that shows or counts entries asks for this.
KEPT = "deleted_at IS NULL"


def baby_exists(baby_id):
    """True for a baby that is there and not deleted."""
    return q("SELECT 1 FROM babies WHERE id=? AND deleted_at IS NULL", (baby_id,), one=True) is not None


_last_purge = 0


def purge_deleted(force=False):
    """Removes, for good, babies deleted more than KEEP_DELETED_MS ago. Checked at
    start and about once an hour."""
    global _last_purge
    if not force and time.time() - _last_purge < 3600:
        return
    _last_purge = time.time()
    cutoff = now_ms() - KEEP_DELETED_MS
    x("DELETE FROM entries WHERE deleted_at IS NOT NULL AND deleted_at<?", (cutoff,))
    for r in q("SELECT id FROM babies WHERE deleted_at IS NOT NULL AND deleted_at<?", (cutoff,)):
        remove_baby(r["id"], "30 days after it was deleted", before=cutoff)


def remove_baby(baby_id, why, before=None):
    """Removes a deleted baby for good. Whether it is (still) deleted is checked in
    the same transaction as the removal, so a restore that got in first wins.
    Returns False if nothing was removed."""
    still = "id=? AND deleted_at IS NOT NULL" + ("" if before is None else " AND deleted_at<?")
    args = (baby_id,) if before is None else (baby_id, before)
    with _lock:
        try:
            if _db.execute(f"SELECT 1 FROM babies WHERE {still}", args).fetchone() is None:
                return False
            n = _db.execute("DELETE FROM entries WHERE baby_id=?", (baby_id,)).rowcount
            _db.execute("DELETE FROM appointments WHERE baby_id=?", (baby_id,))
            _db.execute("DELETE FROM babies WHERE id=?", (baby_id,))
            _db.commit()
        except Exception:
            _db.rollback()
            raise
    print(f"removed baby {baby_id} and {n} entries for good ({why})", flush=True)
    return True


class Handler(BaseHTTPRequestHandler):
    server_version = "BabyTracker"
    sys_version = ""
    direct = False  # True on the direct (phone app) listener

    csp = CSP
    started = False  # a response has begun, so an error can no longer be reported

    def log_message(self, fmt, *args):  # quieter logs
        if os.environ.get("DEBUG"):
            super().log_message(fmt, *args)

    # ---------- helpers ----------
    def user(self):
        """Who is logging: the Home Assistant user, as told by the ingress proxy."""
        name = (self.headers.get("X-Remote-User-Display-Name")
                or self.headers.get("X-Remote-User-Name") or "")
        return CONTROL_RE.sub(" ", name).strip()[:100]

    def send_response(self, code, message=None):
        self.started = True
        super().send_response(code, message)

    def send_header(self, keyword, value):
        # a header can never carry a line break, whatever text ends up in it
        super().send_header(keyword, re.sub(r"[\r\n]+", " ", str(value)))

    def security_headers(self):
        return {"X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
                "Content-Security-Policy": self.csp}

    def end_headers(self):
        for k, v in self.security_headers().items():
            self.send_header(k, v)
        super().end_headers()

    def send_json(self, obj, status=200):
        body = json.dumps(obj, allow_nan=False).encode()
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
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = -1
        if n < 0:
            raise BadRequest("bad Content-Length")
        if n > limit:
            # Read the body anyway (in pieces, keeping none of it): if the connection
            # is closed with data still arriving, the client gets a broken connection
            # instead of this answer. Past 64 MB, just close.
            left = n if n <= 64_000_000 else 0
            while left > 0:
                chunk = self.rfile.read(min(left, 65536))
                if not chunk:
                    break
                left -= len(chunk)
            raise TooLarge("body too large")
        raw = self.rfile.read(n) if n else b"{}"
        try:
            data = parse_json(raw or b"{}")
        except ValueError:  # includes bad UTF-8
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
                name = parts[0].replace(".", "_")
                route = ROUTES.get((method, name))
                if route is None or len(parts) - 1 != route[1]:
                    return self.send_json({"error": "not found"}, 404)
                if self.direct and name in INGRESS_ONLY_ROUTES:
                    return self.send_json({"error": "pair phones from Home Assistant"}, 403)
                return getattr(self, route[0])(params, *parts[1:])
            if method == "get":
                return self.static(path)
            self.send_json({"error": "not found"}, 404)
        except BadRequest as e:
            self.fail(e.status, str(e))
        except sqlite3.IntegrityError:
            self.fail(400, "that doesn't fit the data already stored")
        except OSError:
            raise  # the connection dropped; nothing to answer
        except Exception:  # a bug: say so in the add-on log, tell the client nothing about it
            print(f"error in {method.upper()} {path}:\n{traceback.format_exc()}", flush=True)
            self.fail(500, "internal error")
        finally:
            if method != "get":
                SENSORS.poke()

    def fail(self, status, message):
        if not self.started:
            self.close_connection = True
            self.send_json({"error": message}, status)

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

    # ---------- scan handwritten notes (sent to Anthropic; nothing saved here) ----------
    def api_get_scan(self, p):
        o = load_options()
        self.send_json({"available": scan_ai.available(), "configured": bool((o.get("anthropic_api_key") or "").strip()),
                        "model": o.get("scan_model") or "sonnet"})

    def api_post_scan(self, p):
        b = self.body(limit=MAX_SCAN_BYTES)
        image, media_type = b.get("image"), b.get("media_type", "image/jpeg")
        if not isinstance(image, str) or not image or len(image) > 14_000_000:
            raise BadRequest("image must be a base64 string under 10 MB")
        if media_type not in scan_ai.IMAGE_TYPES:
            raise BadRequest("unsupported image type")
        baby_id = as_int(b.get("baby_id"), "baby_id")
        # food names to steer the reading: recently logged solids first, then the food list
        names = []
        for r in q(f"SELECT data FROM entries WHERE baby_id=? AND type='feed' AND start>=? AND {KEPT} ORDER BY start DESC",
                   (baby_id, now_ms() - 120 * 86_400_000)):
            d = stored_json(r["data"], {})
            if d.get("method") == "solids" and isinstance(d.get("items"), list):
                names += [str(i.get("name", "")).strip() for i in d["items"] if isinstance(i, dict)]
        names += [str(f.get("name", "")).strip() for f in get_foods()]
        foods = list(dict.fromkeys(CONTROL_RE.sub(" ", n) for n in names if n and len(n) <= 60))[:80]
        o = load_options()
        try:
            # each scan costs money and holds a connection for up to a few minutes:
            # one at a time, and a limited number an hour
            with ScanSlot():
                out = scan_ai.read_notes((o.get("anthropic_api_key") or "").strip(), o.get("scan_model") or "sonnet",
                                         image, media_type, foods)
        except scan_ai.ScanError as e:
            return self.send_json({"error": str(e)}, e.status)
        self.send_json(out)

    # ---------- phone app pairing (ingress only; blocked on the direct port) ----------
    def api_get_devices(self, p):
        rows = q("SELECT id, name, created_by, created_at, last_used, last_ip FROM devices ORDER BY id")
        self.send_json({"direct": direct.INFO, "devices": [dict(r) for r in rows]})

    def api_post_devices(self, p):
        b = self.body(4096)
        name = CONTROL_RE.sub(" ", str(b.get("name") or "")).strip()[:40]
        if not name:
            raise BadRequest("name is required")
        token = direct.new_token()
        dev_id = x("INSERT INTO devices (name, token_hash, created_by, created_at) VALUES (?,?,?,?)",
                   (name, direct.token_hash(token), self.user(), now_ms()))
        print(f"phone app: paired \"{name}\" (by {self.user() or 'unknown'})", flush=True)
        # The token is only ever returned here, once; the database keeps a hash.
        self.send_json({"id": dev_id, "name": name, "token": token, "direct": direct.INFO}, 201)

    def api_delete_devices(self, p, dev_id):
        dev_id = as_int(dev_id, "id")
        row = q("SELECT name FROM devices WHERE id=?", (dev_id,), one=True)
        x("DELETE FROM devices WHERE id=?", (dev_id,))
        if row:
            print(f"phone app: removed \"{CONTROL_RE.sub(' ', row['name'])}\" (by {self.user() or 'unknown'})", flush=True)
        self.send_json({"ok": True})

    def api_get_state(self, p):
        purge_deleted()
        babies = [baby_dict(r) for r in q("SELECT * FROM babies WHERE deleted_at IS NULL ORDER BY id")]
        deleted = [{"id": r["id"], "name": r["name"], "deleted_at": r["deleted_at"],
                    "restore_until": r["deleted_at"] + KEEP_DELETED_MS, "entries": r["n"]} for r in q(
            "SELECT b.id, b.name, b.deleted_at, "
            "(SELECT COUNT(*) FROM entries e WHERE e.baby_id=b.id AND e.deleted_at IS NULL) AS n "
            "FROM babies b WHERE b.deleted_at IS NOT NULL ORDER BY b.deleted_at DESC")]
        baby_id = as_int(p.get("baby_id"), "baby_id", True) if p.get("baby_id") else None
        if baby_id not in [b["id"] for b in babies]:
            # none asked for, or one that was deleted on another phone: the first baby
            baby_id = babies[0]["id"] if babies else None
        active, last, binned = [], {}, 0
        if baby_id is not None:
            active = [entry_dict(r) for r in q(
                f"SELECT * FROM entries WHERE baby_id=? AND end IS NULL AND {KEPT} ORDER BY start", (baby_id,))]
            for t in ("feed", "diaper", "sleep", "bath"):
                last[t] = entry_dict(q(
                    f"SELECT * FROM entries WHERE baby_id=? AND type=? AND end IS NOT NULL AND {KEPT} "
                    "ORDER BY start DESC LIMIT 1", (baby_id, t), one=True))
            last["bottle"] = entry_dict(q(
                f"SELECT * FROM entries WHERE baby_id=? AND type='feed' AND end IS NOT NULL AND {KEPT} "
                "AND json_extract(data,'$.method')='bottle' ORDER BY start DESC LIMIT 1", (baby_id,), one=True))
            last["weight"] = entry_dict(q(
                f"SELECT * FROM entries WHERE baby_id=? AND type='growth' AND {KEPT} "
                "AND json_extract(data,'$.weight') IS NOT NULL ORDER BY start DESC LIMIT 1",
                (baby_id,), one=True))
            binned = q("SELECT COUNT(*) AS n FROM entries WHERE baby_id=? AND deleted_at IS NOT NULL",
                       (baby_id,), one=True)["n"]
        self.send_json({
            "babies": babies, "deleted_babies": deleted, "baby_id": baby_id, "prefs": get_prefs(), "foods": get_foods(),
            # upcoming appointments (one that started within the last hour still counts)
            "appointments": [dict(r) for r in q(
                "SELECT * FROM appointments WHERE baby_id=? AND start>=? ORDER BY start LIMIT 50",
                (baby_id, now_ms() - 3600000))] if baby_id is not None else [],
            "active": active, "last": last, "deleted_entries": binned,
            "user": self.user(), "direct": self.direct, "now": now_ms(),
        })

    def api_get_entries(self, p):
        baby_id = as_int(p.get("baby_id"), "baby_id")
        if p.get("deleted"):
            # "Recently deleted": newest deletion first
            return self.send_json([dict(entry_dict(r), restore_until=r["deleted_at"] + KEEP_DELETED_MS, can_restore=True) for r in q(
                f"SELECT * FROM entries WHERE baby_id=? AND deleted_at IS NOT NULL AND {LIVE} "
                "ORDER BY deleted_at DESC, id DESC LIMIT 2000", (baby_id,))])
        sql = f"SELECT * FROM entries WHERE baby_id=? AND {KEPT} AND {LIVE}"
        args = [baby_id]
        if p.get("from"):
            # Also entries that started earlier but were still running at `from`.
            # Written as three lookups: "start>=? OR end IS NULL OR end>=?" in one
            # makes SQLite read the baby's whole log on every refresh of every phone.
            f = as_int(p["from"], "from")
            more, margs = "", []
            if p.get("to"):
                more += " AND +start<?"
                margs.append(as_int(p["to"], "to"))
            if p.get("type"):
                more += " AND +type=?"
                margs.append(p["type"])
            # (the + keeps SQLite on the index that finds each kind quickly)
            sql = ("SELECT * FROM entries WHERE id IN ("
                   f"SELECT id FROM entries WHERE baby_id=? AND start>=?{more.replace('+', '')} "
                   f"UNION SELECT id FROM entries WHERE baby_id=? AND end IS NULL{more} "
                   f"UNION SELECT id FROM entries WHERE baby_id=? AND end>=?{more}) AND {KEPT} AND {LIVE}")
            args = [baby_id, f, *margs, baby_id, *margs, baby_id, f, *margs]
        else:
            if p.get("to"):
                sql += " AND start<?"
                args.append(as_int(p["to"], "to"))
            if p.get("type"):
                sql += " AND type=?"
                args.append(p["type"])
        sql += " ORDER BY start DESC, id DESC LIMIT ?"
        args.append(max(1, min(as_int(p.get("limit", 2000), "limit"), 10000)))
        self.send_json([entry_dict(r) for r in q(sql, args)])

    def api_post_entries(self, p):
        e = clean_entry(self.body())
        if not baby_exists(e["baby_id"]):
            raise BadRequest("unknown baby")
        if e.get("end") is None and e["type"] not in TIMER_TYPES:
            e["end"] = e["start"]  # only sleep and tummy time can be running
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
        b = self.body(limit=MAX_IMPORT_BYTES)
        baby_id = as_int(b.get("baby_id"), "baby_id")
        items = b.get("entries")
        if not isinstance(items, list) or len(items) > MAX_IMPORT_ENTRIES:
            raise BadRequest(f"entries must be a list of at most {MAX_IMPORT_ENTRIES}")

        # Two entries are the same event when type, start and details match. A note's
        # text is its whole content, so two different notes at one time are both kept.
        def key(type_, start, data, note):
            return (type_, start, json.dumps(stored_json(data, {}), sort_keys=True),
                    note if type_ == "note" else None)

        rows, errors, dupes = [], [], 0
        t = now_ms()
        who = (self.user() + " (import)").strip()
        with _import_lock:  # one import at a time, so two can't both add the same entries
            if not baby_exists(baby_id):
                raise BadRequest("unknown baby")
            cleaned = []
            for i, item in enumerate(items):
                try:
                    if not isinstance(item, dict):
                        raise BadRequest("each entry must be an object")
                    e = clean_entry({**item, "baby_id": baby_id})
                    if e.get("end") is None and e["type"] not in TIMER_TYPES:
                        e["end"] = e["start"]
                except BadRequest as err:
                    if len(errors) < 200:  # enough to show; the count below is complete
                        errors.append({"index": i, "error": str(err)})
                    continue
                cleaned.append(e)
            # an entry can only repeat one that starts at the same time, so only the
            # stored entries within the file's own span of time need to be read
            seen = set()
            if cleaned:
                seen = {key(r["type"], r["start"], r["data"], r["note"]) for r in
                        q(f"SELECT type,start,data,note FROM entries WHERE baby_id=? AND start BETWEEN ? AND ? AND {KEPT}",
                          (baby_id, min(e["start"] for e in cleaned), max(e["start"] for e in cleaned)))}
            for e in cleaned:
                k = key(e["type"], e["start"], e.get("data", "{}"), e.get("note"))
                if k in seen:
                    dupes += 1
                    continue
                seen.add(k)
                rows.append((baby_id, e["type"], e["start"], e.get("end"), e.get("data", "{}"),
                             e.get("note"), who, t, t))
            tx([("INSERT INTO entries (baby_id,type,start,end,data,note,created_by,created_at,updated_at) "
                 "VALUES (?,?,?,?,?,?,?,?,?)", rows)])
        self.send_json({"added": len(rows), "duplicates": dupes, "errors": errors,
                        "rejected": len(items) - len(rows) - dupes})

    def api_put_entries(self, p, entry_id):
        entry_id = as_int(entry_id, "id")
        body = self.body()
        cur = q(f"SELECT * FROM entries WHERE id=? AND {LIVE} AND {KEPT}", (entry_id,), one=True)
        if cur is None:
            return self.send_json({"error": "not found"}, 404)
        # "seen": the entry's updated_at as the screen had it. If someone has
        # changed the entry since, saving would silently undo their change.
        seen = body.pop("seen", None) if isinstance(body, dict) else None
        if seen is not None and cur["updated_at"] is not None and cur["updated_at"] != as_int(seen, "seen"):
            return self.send_json({"error": CHANGED}, 409)
        if "data" in body:  # details are checked against the entry's type
            body.setdefault("type", cur["type"])
        e = clean_entry(body, partial=True)
        if not e:
            raise BadRequest("nothing to update")
        if "baby_id" in e and not baby_exists(e["baby_id"]):
            raise BadRequest("unknown baby")
        start = e.get("start", cur["start"])
        end = e["end"] if "end" in e else cur["end"]
        if end is None and e.get("type", cur["type"]) not in TIMER_TYPES:
            end = e["end"] = start  # only sleep and tummy time can be running
        if end is not None and end < start:
            raise BadRequest("end is before start")
        # always later than before, so "seen" can tell any two versions apart
        e["updated_at"] = max(now_ms(), (cur["updated_at"] or 0) + 1)
        cols = ", ".join(f"{k}=?" for k in e)
        if seen is None:
            x(f"UPDATE entries SET {cols} WHERE id=?", (*e.values(), entry_id))
        else:
            # only if it is still the version that was checked above (another
            # request can come in between)
            with _lock:
                try:
                    changed = _db.execute(f"UPDATE entries SET {cols} WHERE id=? AND updated_at IS ?",
                                          (*e.values(), entry_id, cur["updated_at"])).rowcount
                    _db.commit()
                except Exception:
                    _db.rollback()
                    raise
            if not changed:
                return self.send_json({"error": CHANGED}, 409)
        self.send_json(entry_dict(q("SELECT * FROM entries WHERE id=?", (entry_id,), one=True)))

    def api_delete_entries(self, p, entry_id):
        # Hidden at once, kept for 30 days: see "Recently deleted" in History.
        t = now_ms()
        x(f"UPDATE entries SET deleted_at=?, updated_at=MAX(?, COALESCE(updated_at, 0) + 1) "
          f"WHERE id=? AND {LIVE} AND {KEPT}", (t, t, as_int(entry_id, "id")))
        self.send_json({"ok": True, "restore_until": t + KEEP_DELETED_MS})

    def api_post_undelete(self, p, entry_id):
        entry_id = as_int(entry_id, "id")
        t = now_ms()
        x(f"UPDATE entries SET deleted_at=NULL, updated_at=MAX(?, COALESCE(updated_at, 0) + 1) "
          f"WHERE id=? AND {LIVE} AND deleted_at IS NOT NULL", (t, entry_id))
        r = q(f"SELECT * FROM entries WHERE id=? AND {LIVE} AND {KEPT}", (entry_id,), one=True)
        if r is None:  # gone for good after 30 days, or never there
            return self.send_json({"error": "This entry can no longer be brought back"}, 404)
        self.send_json(entry_dict(r))

    def _baby_fields(self):
        b = self.body()
        name = CONTROL_RE.sub(" ", str(b.get("name") or "")).strip()[:100]
        if not name:
            raise BadRequest("name is required")
        birth = str(b.get("birth") or "").strip() or None
        if birth and not DATE_RE.fullmatch(birth):
            raise BadRequest("birth must be a date like 2026-03-14")
        return name, birth

    def api_post_babies(self, p):
        name, birth = self._baby_fields()
        new_id = x("INSERT INTO babies (name,birth,created_at) VALUES (?,?,?)", (name, birth, now_ms()))
        self.send_json(baby_dict(q("SELECT * FROM babies WHERE id=?", (new_id,), one=True)), 201)

    def api_put_babies(self, p, baby_id):
        baby_id = as_int(baby_id, "id")
        name, birth = self._baby_fields()
        if not baby_exists(baby_id):
            return self.send_json({"error": "not found"}, 404)
        x("UPDATE babies SET name=?, birth=? WHERE id=?", (name, birth, baby_id))
        self.send_json({"ok": True})

    def api_delete_babies(self, p, baby_id):
        """Deleting a baby hides it and everything logged for it, and keeps it for
        KEEP_DELETED_MS so it can be restored (POST /api/restore/<id>). The request
        must repeat the baby's name (?confirm=...), so a wrong id or a stray call
        deletes nothing. Removing it for good before then (?forever=1) can only be
        done from inside Home Assistant, and only to a baby already deleted: a
        paired phone, or a token taken from one, can never destroy the data."""
        baby_id = as_int(baby_id, "id")
        row = q("SELECT name, deleted_at FROM babies WHERE id=?", (baby_id,), one=True)
        if row is None:
            return self.send_json({"error": "not found"}, 404)
        if (p.get("confirm") or "").strip().casefold() != row["name"].strip().casefold():
            raise BadRequest("type the baby's name to confirm")
        who = self.user() or "unknown"
        if p.get("forever") == "1":
            if self.direct:
                return self.send_json({"error": "a baby can only be removed for good from Home Assistant"}, 403)
            if row["deleted_at"] is None:
                raise BadRequest("delete the baby first; after that it can be removed for good")
            if not remove_baby(baby_id, f"by {who}"):  # restored a moment ago by someone else
                raise BadRequest("delete the baby first; after that it can be removed for good")
            return self.send_json({"ok": True})
        deleted_at = row["deleted_at"]
        if deleted_at is None:
            deleted_at = now_ms()
            x("UPDATE babies SET deleted_at=? WHERE id=?", (deleted_at, baby_id))
            print(f"deleted baby {baby_id} (by {who}); it can be restored for 30 days", flush=True)
        self.send_json({"ok": True, "restore_until": deleted_at + KEEP_DELETED_MS})

    def api_post_restore(self, p, baby_id):
        """Brings a deleted baby back, with everything that was logged for it."""
        baby_id = as_int(baby_id, "id")
        row = q("SELECT deleted_at FROM babies WHERE id=?", (baby_id,), one=True)
        if row is None:
            return self.send_json({"error": "not found"}, 404)
        if row["deleted_at"] is not None:
            x("UPDATE babies SET deleted_at=NULL WHERE id=?", (baby_id,))
            print(f"restored baby {baby_id} (by {self.user() or 'unknown'})", flush=True)
        self.send_json({"ok": True})

    def api_put_prefs(self, p):
        b = self.body()
        prefs = get_prefs()
        allowed = {"volume": {"oz", "ml"}, "weight": {"lb", "kg"}, "length": {"in", "cm"}, "temp": {"F", "C"}}
        for k, opts in allowed.items():
            if isinstance(b.get(k), str) and b[k] in opts:
                prefs[k] = b[k]
        for k in ("formula_kcal_oz", "breastmilk_kcal_oz"):
            if k in b:
                try:
                    v = float(b[k])
                except (TypeError, ValueError):
                    raise BadRequest(f"{k} must be a number")
                if not 5 <= v <= 40:
                    raise BadRequest(f"{k} should be between 5 and 40")
                prefs[k] = v
        # morning pet-feeding reminder (household-wide): a time ("" turns it off), a name,
        # and when the pet was last marked fed
        if "pet_time" in b:
            v = str(b["pet_time"] or "").strip()
            if v and not TIME_RE.fullmatch(v):
                raise BadRequest("pet_time must look like 07:30")
            if v:
                prefs["pet_time"] = v
            else:
                prefs.pop("pet_time", None)
        if "pet_name" in b:
            v = CONTROL_RE.sub(" ", str(b["pet_name"] or "")).strip()[:30]
            if v:
                prefs["pet_name"] = v
            else:
                prefs.pop("pet_name", None)
        if "pet_fed_at" in b:
            v = as_int(b["pet_fed_at"], "pet_fed_at")
            if not 0 < v <= now_ms() + 60000:
                raise BadRequest("pet_fed_at must not be in the future")
            prefs["pet_fed_at"] = v
        # a second feeding, this many hours after the first was marked fed ("" or 0: none),
        # and when that one was marked
        if "pet_again_hours" in b:
            raw = b["pet_again_hours"]
            if isinstance(raw, str):
                raw = raw.strip()
            if raw in (None, "", 0, "0"):
                prefs.pop("pet_again_hours", None)
            else:
                try:
                    v = float(raw) if not isinstance(raw, bool) else None
                except (TypeError, ValueError):
                    v = None
                if v is None or v != v:
                    raise BadRequest("pet_again_hours must be a number of hours")
                if not 1 <= v <= 23:
                    raise BadRequest("The second feeding should be 1 to 23 hours after the first")
                prefs["pet_again_hours"] = int(v) if v == int(v) else v
        if "pet_fed2_at" in b:
            v = as_int(b["pet_fed2_at"], "pet_fed2_at")
            if not 0 < v <= now_ms() + 60000:
                raise BadRequest("pet_fed2_at must not be in the future")
            prefs["pet_fed2_at"] = v
        x("INSERT OR REPLACE INTO settings (key,value) VALUES ('prefs',?)", (json.dumps(prefs),))
        self.send_json(prefs)

    def api_put_foods(self, p):
        foods = self.body().get("foods")
        if not isinstance(foods, list) or len(foods) > 500:
            raise BadRequest("foods must be a list")
        out = []
        for i, f in enumerate(foods):
            if not isinstance(f, dict):
                raise BadRequest("each food must be an object")
            name = CONTROL_RE.sub(" ", str(f.get("name") or "")).strip()[:60]
            unit = f.get("unit")
            try:
                kcal = float(f.get("kcal"))
            except (TypeError, ValueError):
                raise BadRequest(f"{name or 'food'}: calories must be a number")
            if not name or not isinstance(unit, str) or unit not in FOOD_UNITS or not 0 <= kcal <= 2000:
                raise BadRequest(f"{name or 'food'}: needs a name, a unit and calories")
            out.append({"id": str(f.get("id") or f"f{now_ms()}{i}")[:40], "name": name, "unit": unit, "kcal": kcal})
        x("INSERT OR REPLACE INTO settings (key,value) VALUES ('foods',?)", (json.dumps(out),))
        self.send_json(out)

    def api_put_schedule(self, p, baby_id):
        """Per-baby plan settings. Keys set to null go back to the age-based default."""
        baby_id = as_int(baby_id, "id")
        b = self.body()  # read first: a slow upload must not sit between reading the settings and saving them
        r = q("SELECT settings FROM babies WHERE id=? AND deleted_at IS NULL", (baby_id,), one=True)
        if r is None:
            return self.send_json({"error": "not found"}, 404)
        cur = stored_json(r["settings"], {})
        ranges = {"wake_window": (10, 600), "nap_min": (10, 300), "feed_interval": (60, 480),
                  "naps": (0, 6), "solid_meals": (0, 4), "rinse_after": (5, 720)}
        for k, v in b.items():
            if v is None or v == "":
                cur.pop(k, None)
            elif k in ("bedtime", "bath"):
                if not isinstance(v, str) or not TIME_RE.fullmatch(v):
                    raise BadRequest(f"{k} must look like 19:30")
                cur[k] = v
            elif k in ranges:
                lo, hi = ranges[k]
                v = as_int(v, k)
                if not lo <= v <= hi:
                    raise BadRequest(f"{k} must be between {lo} and {hi}")
                cur[k] = v
            elif k == "rinsed_at":  # bottles marked as rinsed (ms)
                v = as_int(v, k)
                if not 0 < v <= now_ms() + 60000:
                    raise BadRequest("rinsed_at must not be in the future")
                cur[k] = v
            elif k == "wake_today":
                if not (isinstance(v, dict) and TIME_RE.fullmatch(str(v.get("time")))
                        and DATE_RE.fullmatch(str(v.get("date")))):
                    raise BadRequest("wake_today needs a date and time")
                cur[k] = {"date": v["date"], "time": v["time"]}
            else:
                raise BadRequest(f"unknown setting {k}")
        x("UPDATE babies SET settings=? WHERE id=?", (json.dumps(cur), baby_id))
        self.send_json(cur)

    # ---------- appointments ----------
    def _appt_fields(self, b):
        title = str(b.get("title") or "").strip()[:100]
        if not title:
            raise BadRequest("title is required")
        out = {"title": title, "start": as_ms(b.get("start"), "start")}
        for k, n in (("location", 200), ("notes", 2000)):
            v = str(b.get(k) or "").strip()[:n]
            out[k] = v or None
        return out

    def api_get_appointments(self, p):
        baby_id = as_int(p.get("baby_id"), "baby_id")
        self.send_json([dict(r) for r in q(
            f"SELECT * FROM appointments WHERE baby_id=? AND {LIVE} ORDER BY start", (baby_id,))])

    def api_post_appointments(self, p):
        b = self.body()
        baby_id = as_int(b.get("baby_id"), "baby_id")
        if not baby_exists(baby_id):
            raise BadRequest("unknown baby")
        a = self._appt_fields(b)
        t = now_ms()
        new_id = x("INSERT INTO appointments (baby_id,start,title,location,notes,created_by,created_at,updated_at) "
                   "VALUES (?,?,?,?,?,?,?,?)",
                   (baby_id, a["start"], a["title"], a["location"], a["notes"], self.user(), t, t))
        self.send_json(dict(q("SELECT * FROM appointments WHERE id=?", (new_id,), one=True)), 201)

    def api_put_appointments(self, p, appt_id):
        appt_id = as_int(appt_id, "id")
        a = self._appt_fields(self.body())
        if not q(f"SELECT id FROM appointments WHERE id=? AND {LIVE}", (appt_id,), one=True):
            return self.send_json({"error": "not found"}, 404)
        x("UPDATE appointments SET start=?, title=?, location=?, notes=?, updated_at=? WHERE id=?",
          (a["start"], a["title"], a["location"], a["notes"], now_ms(), appt_id))
        self.send_json(dict(q("SELECT * FROM appointments WHERE id=?", (appt_id,), one=True)))

    def api_delete_appointments(self, p, appt_id):
        x(f"DELETE FROM appointments WHERE id=? AND {LIVE}", (as_int(appt_id, "id"),))
        self.send_json({"ok": True})

    def api_get_export_csv(self, p):
        baby_id = as_int(p.get("baby_id"), "baby_id")
        baby = q("SELECT * FROM babies WHERE id=? AND deleted_at IS NULL", (baby_id,), one=True)
        rows = q(f"SELECT * FROM entries WHERE baby_id=? AND {KEPT} AND {LIVE} ORDER BY start", (baby_id,))
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["id", "type", "start_utc", "end_utc", "details", "note", "logged_by"])
        for r in rows:
            w.writerow([r["id"], r["type"], iso_utc(r["start"]), iso_utc(r["end"]), r["data"],
                        csv_text(r["note"]), csv_text(r["created_by"])])
        # the file name: plain letters for old browsers, the real name for the rest
        name = CONTROL_RE.sub("", baby["name"] if baby else "export").lower().strip()
        plain = re.sub(r"[^a-z0-9]+", "-", name).strip("-") or "export"
        full = quote("baby-tracker-" + re.sub(r"[\s/\\]+", "-", name) + ".csv", safe="")
        self.send_text(buf.getvalue(), 200, "text/csv; charset=utf-8", {
            "Cache-Control": "no-store",
            "Content-Disposition": f"attachment; filename=\"baby-tracker-{plain}.csv\"; filename*=UTF-8''{full}"})


def iso_utc(ms):
    """Milliseconds -> 2026-12-01T08:15:00.000Z (to the millisecond, so an export
    read back in matches the entries it came from exactly)."""
    if ms is None:
        return ""
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(ms // 1000)) + f".{ms % 1000:03d}Z"


def csv_text(v):
    """Text for a CSV cell. A spreadsheet runs a cell that starts with = + - or @
    as a formula; a leading apostrophe makes it plain text. The app's own import
    takes the apostrophe off again."""
    v = v or ""
    return "'" + v if v[:1] in ("=", "+", "-", "@", "\t", "\r") else v


ROUTES = {}  # (method, name) -> (handler method, number of path arguments after the name)
for _name, _fn in vars(Handler).items():
    _m = re.fullmatch(r"api_(get|post|put|delete)_(\w+)", _name)
    if _m:
        ROUTES[(_m.group(1), _m.group(2))] = (_name, _fn.__code__.co_argcount - 2)

_import_lock = threading.Lock()


class ScanSlot:
    """Lets one scan run at a time and SCANS_PER_HOUR in any hour."""
    lock = threading.Lock()
    busy = False
    recent = deque()

    def __enter__(self):
        cls, now = ScanSlot, time.time()
        with cls.lock:
            while cls.recent and now - cls.recent[0] > 3600:
                cls.recent.popleft()
            if cls.busy:
                raise scan_ai.ScanError("Another scan is still being read. Try again in a minute.", 429)
            if len(cls.recent) >= SCANS_PER_HOUR:
                raise scan_ai.ScanError("That's a lot of scans in one hour. Try again later.", 429)
            cls.busy = True
            cls.recent.append(now)

    def __exit__(self, *exc):
        with ScanSlot.lock:
            ScanSlot.busy = False


def load_options():
    try:
        with open(os.path.join(DATA_DIR, "options.json")) as f:
            opts = json.load(f)
    except (OSError, ValueError):
        return {}
    return opts if isinstance(opts, dict) else {}


SENSORS = Sensors(q, get_prefs, enabled=load_options().get("sensors", True))


def main():
    purge_deleted(force=True)
    SENSORS.start()
    opts = load_options()
    if opts.get("direct_access") or os.environ.get("DIRECT_ACCESS") == "1":
        direct.start(Handler, q, x, opts, DATA_DIR)
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    srv.daemon_threads = True
    print(f"Baby Tracker listening on :{PORT}, data in {DB_PATH}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
