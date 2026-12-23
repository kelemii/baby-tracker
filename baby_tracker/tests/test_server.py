"""Tests for the add-on server: sign-in on the phone port, input checks, import
and export, scan results and the Home Assistant sensors.

Standard library only. From the repository root:

    python3 -m unittest discover -s baby_tracker/tests -v

The server runs inside the test process, on free local ports, with its data in
a temporary folder. Nothing here talks to Home Assistant or to Anthropic; the
one test that exercises the Anthropic SDK (skipped when it isn't installed)
points it at a small stand-in server on this machine.
"""
import base64
import csv
import http.client
import io
import json
import os
import shutil
import socket
import ssl
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime
from urllib.parse import quote
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TMP = tempfile.mkdtemp(prefix="bt-test-")
os.environ["DATA_DIR"] = TMP
os.environ["INGRESS_ONLY"] = "0"
os.environ.pop("SUPERVISOR_TOKEN", None)  # sensors stay off
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app"))

import direct  # noqa: E402
import scan_ai  # noqa: E402
import sensors  # noqa: E402
import server  # noqa: E402

T0 = 1_796_000_000_000  # a fixed time in late 2026, in milliseconds
HOUR = 3_600_000
INGRESS = DIRECT = None  # ports
DIRECT_SERVER = None


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def setUpModule():
    global INGRESS, DIRECT, DIRECT_SERVER
    srv = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    srv.daemon_threads = True
    INGRESS = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    if shutil.which("openssl"):
        direct.PORT = free_port()
        DIRECT_SERVER = direct.start(server.Handler, server.q, server.x, {}, TMP)
        if DIRECT_SERVER:
            DIRECT = direct.PORT


def tearDownModule():
    shutil.rmtree(TMP, ignore_errors=True)


def strict_json(raw):
    """Parse the way a browser does: NaN and Infinity are errors."""
    def bad(name):
        raise ValueError(name)
    return json.loads(raw, parse_constant=bad)


def call(method, path, body=None, headers=None, tls=False, raw=None):
    """One request. Returns (status, headers, body) with JSON bodies parsed."""
    if tls:
        conn = http.client.HTTPSConnection("127.0.0.1", DIRECT, timeout=10,
                                           context=ssl._create_unverified_context())
    else:
        conn = http.client.HTTPConnection("127.0.0.1", INGRESS, timeout=10)
    headers = dict(headers or {})
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    try:
        conn.request(method, path, body=data, headers=headers)
        r = conn.getresponse()
        text = r.read()
        out = strict_json(text) if "json" in (r.getheader("Content-Type") or "") else text.decode()
        return r.status, r.headers, out
    finally:
        conn.close()


def new_baby(name="Test"):
    return call("POST", "/api/babies", {"name": name})[2]["id"]


def drop_baby(baby_id, forever=False, **kw):
    """Deletes a baby the way the app does: the request repeats the baby's name."""
    row = server.q("SELECT name FROM babies WHERE id=?", (baby_id,), one=True)
    name = quote(row["name"] if row else "?", safe="")
    return call("DELETE", f"/api/babies/{baby_id}?confirm={name}" + ("&forever=1" if forever else ""), **kw)


def pair(name="Test phone"):
    """Creates a phone token the way Home Assistant's Settings screen does."""
    return call("POST", "/api/devices", {"name": name})[2]


class InputChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.baby = new_baby()

    def post(self, **entry):
        return call("POST", "/api/entries", {"baby_id": self.baby, "type": "note", "start": T0, **entry})

    def test_good_entry_is_saved(self):
        status, _, e = self.post(type="feed", data={"method": "bottle", "amount": 120, "contents": "formula"})
        self.assertEqual(status, 201)
        self.assertEqual(e["data"]["amount"], 120)

    def test_bad_values_are_refused_not_crashes(self):
        bad = [
            {"baby_id": 987654},                      # no such baby
            {"start": 10 ** 30},                      # too large for the database
            {"start": T0 // 1000},                    # seconds instead of milliseconds
            {"start": True},
            {"start": "soon"},
            {"end": T0 - 1},                          # ends before it starts
            {"type": "cake"},
            {"type": ["feed"]},
            {"note": {"a": 1}},
            {"data": []},
            {"type": "feed", "data": {"method": "bottle", "amount": "lots"}},
            {"type": "feed", "data": {"method": "solids", "items": "banana"}},
            {"type": "feed", "data": {"method": "solids", "items": [{"kcal": 5}]}},
            {"type": "diaper", "data": {"kind": 7}},
            {"type": "sleep", "end": T0 + HOUR, "data": {"wakes": [{"start": "x"}]}},
            {"type": "growth", "data": {"weight": "heavy"}},
            {"data": {"blob": "x" * 30_000}},         # details too large
        ]
        for extra in bad:
            with self.subTest(extra=str(extra)[:60]):
                status, _, out = self.post(**extra)
                self.assertEqual(status, 400, out)
                self.assertIn("error", out)

    def test_not_a_number_is_refused(self):
        for raw in (b'{"baby_id": %d, "type": "note", "start": %d, "data": {"x": NaN}}',
                    b'{"baby_id": %d, "type": "note", "start": %d, "data": {"x": 1e999}}',
                    b'{"baby_id": %d, "type": "note", "start": %d, "data": {"x": -Infinity}}'):
            status, _, out = call("POST", "/api/entries", raw=raw % (self.baby, T0))
            self.assertEqual(status, 400, out)

    def test_malformed_requests(self):
        self.assertEqual(call("POST", "/api/babies", raw=b"{not json")[0], 400)
        self.assertEqual(call("POST", "/api/babies", raw=b"[1]")[0], 400)
        self.assertEqual(call("POST", "/api/babies", raw=b"\xff\xfe")[0], 400)
        self.assertEqual(call("POST", "/api/babies", raw=b"[" * 100_000)[0], 400)
        self.assertEqual(call("POST", "/api/babies", raw=b"{}", headers={"Content-Length": "abc"})[0], 400)
        self.assertEqual(call("POST", "/api/babies", raw=b"", headers={"Content-Length": "-5"})[0], 400)

    def test_deeply_nested_json_is_refused_before_it_is_parsed(self):
        deep = lambda n: b"[" * n + b"]" * n
        self.assertFalse(server.too_deep(deep(server.MAX_JSON_DEPTH)))
        self.assertTrue(server.too_deep(deep(server.MAX_JSON_DEPTH + 1)))
        self.assertTrue(server.too_deep(b'{"a":' * 40 + b"1" + b"}" * 40))
        self.assertTrue(server.too_deep(b"[" * 100_000))
        # brackets inside text are not nesting, and wide is not deep
        self.assertFalse(server.too_deep(json.dumps({"note": "[" * 5000 + '"\\'}).encode()))
        self.assertFalse(server.too_deep(json.dumps({"entries": [{"data": {"items": [{"n": [1]}]}}] * 5000}).encode()))
        for raw in (deep(33), b"[" * 100_000, b'{"a":' * 100_000, b'{"data":' + deep(50) + b"}"):
            status, _, out = call("POST", "/api/babies", raw=raw)
            self.assertEqual((status, out), (400, {"error": "invalid JSON"}))
        self.assertEqual(call("GET", "/api/health")[0], 200)  # and the server is still there

    def test_body_size_limit(self):
        for size in (1_000_001, 5_000_000):
            status, _, out = call("POST", "/api/babies", raw=b" " * size)
            self.assertEqual((status, out), (413, {"error": "body too large"}))

    def test_only_timers_can_be_left_running(self):
        _, _, diaper = self.post(type="diaper", start=T0 + 1, data={"kind": "wet"})
        self.assertEqual(diaper["end"], diaper["start"])
        _, _, sleep = self.post(type="sleep", start=T0 + 2)
        self.assertIsNone(sleep["end"])
        _, _, edited = call("PUT", f"/api/entries/{diaper['id']}", {"end": None})
        self.assertEqual(edited["end"], edited["start"])
        call("DELETE", f"/api/entries/{sleep['id']}")

    def test_update_checks_details_against_the_entry_type(self):
        _, _, e = self.post(type="feed", start=T0 + 3, data={"method": "bottle", "amount": 90})
        status, _, _ = call("PUT", f"/api/entries/{e['id']}", {"data": {"method": "bottle", "amount": "x"}})
        self.assertEqual(status, 400)
        status, _, out = call("PUT", f"/api/entries/{e['id']}", {"data": {"method": "bottle", "amount": 100}})
        self.assertEqual((status, out["data"]["amount"]), (200, 100))
        self.assertEqual(call("PUT", f"/api/entries/{e['id']}", {"baby_id": 987654})[0], 400)
        self.assertEqual(call("PUT", "/api/entries/987654", {"note": "x"})[0], 404)

    def test_fields_this_version_does_not_know_are_kept(self):
        _, _, e = self.post(type="diaper", start=T0 + 4, data={"kind": "wet", "from_a_newer_app": {"a": [1, 2]}})
        self.assertEqual(e["data"]["from_a_newer_app"], {"a": [1, 2]})

    def test_a_bad_value_already_stored_still_reads_as_valid_json(self):
        server.x("INSERT INTO entries (baby_id,type,start,end,data) VALUES (?,?,?,?,?)",
                 (self.baby, "note", T0 + 5, T0 + 5, '{"x": NaN, "y": 1e999}'))
        server.x("INSERT INTO entries (baby_id,type,start,end,data) VALUES (?,?,?,?,?)",
                 (self.baby, "note", T0 + 6, T0 + 6, 'not json'))
        status, _, rows = call("GET", f"/api/entries?baby_id={self.baby}&from={T0 + 5}&to={T0 + 7}")
        self.assertEqual(status, 200)  # call() parses the way a browser does
        self.assertEqual([r["data"] for r in rows], [{}, {"x": None, "y": None}])

    def test_routes(self):
        self.assertEqual(call("GET", "/api/nothing")[0], 404)
        self.assertEqual(call("GET", "/api/health/extra")[0], 404)
        self.assertEqual(call("DELETE", "/api/entries")[0], 404)
        self.assertEqual(call("GET", "/api/entries?baby_id=abc")[0], 400)
        self.assertEqual(call("GET", f"/api/entries?baby_id={self.baby}&limit=-1")[0], 200)
        self.assertEqual(call("GET", "/../server.py")[0], 404)
        self.assertEqual(call("GET", "/%2e%2e/server.py")[0], 404)

    def test_a_bug_answers_500_and_the_server_carries_on(self):
        real = server.get_foods
        server.get_foods = lambda: 1 / 0
        try:
            status, _, out = call("GET", "/api/state")
        finally:
            server.get_foods = real
        self.assertEqual((status, out), (500, {"error": "internal error"}))
        self.assertEqual(call("GET", "/api/state")[0], 200)

    def test_page_cannot_run_inline_scripts(self):
        _, headers, _ = call("GET", "/")
        csp = headers["Content-Security-Policy"]
        self.assertIn("script-src 'self'", csp)
        self.assertNotIn("'unsafe-inline'", csp.split("script-src")[1].split(";")[0])
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")

    def test_baby_fields(self):
        self.assertEqual(call("POST", "/api/babies", {"name": "  "})[0], 400)
        self.assertEqual(call("POST", "/api/babies", {"name": "A", "birth": "tomorrow"})[0], 400)
        self.assertEqual(call("POST", "/api/babies", {"name": "A", "birth": "2026-13-01"})[0], 400)
        self.assertEqual(call("PUT", "/api/babies/987654", {"name": "A"})[0], 404)
        status, _, b = call("POST", "/api/babies", {"name": "A", "birth": "2026-03-14"})
        self.assertEqual((status, b["birth"]), (201, "2026-03-14"))
        drop_baby(b["id"])

    def test_state_falls_back_when_the_selected_baby_is_gone(self):
        gone = new_baby("Gone")
        drop_baby(gone)
        _, _, st = call("GET", f"/api/state?baby_id={gone}")
        self.assertIn(st["baby_id"], [b["id"] for b in st["babies"]])

    def test_pet_second_feeding(self):
        # a number of hours after the first; "" or 0 turns it off again
        self.assertEqual(call("PUT", "/api/prefs", {"pet_again_hours": "12"})[2]["pet_again_hours"], 12)
        self.assertEqual(call("PUT", "/api/prefs", {"pet_again_hours": 10.5})[2]["pet_again_hours"], 10.5)
        for bad in ("soon", 0.5, 24, -3, "NaN", True, [12]):
            self.assertEqual(call("PUT", "/api/prefs", {"pet_again_hours": bad})[0], 400, bad)
        self.assertEqual(call("GET", "/api/state")[2]["prefs"]["pet_again_hours"], 10.5)
        # marking the second feeding is kept apart from the first
        now = int(time.time() * 1000)
        _, _, p = call("PUT", "/api/prefs", {"pet_fed_at": now - 1000})
        _, _, p = call("PUT", "/api/prefs", {"pet_fed2_at": now})
        self.assertEqual((p["pet_fed_at"], p["pet_fed2_at"]), (now - 1000, now))
        self.assertEqual(call("PUT", "/api/prefs", {"pet_fed2_at": now + 3600000})[0], 400)
        for off in ("", 0, None):
            call("PUT", "/api/prefs", {"pet_again_hours": 12})
            self.assertNotIn("pet_again_hours", call("PUT", "/api/prefs", {"pet_again_hours": off})[2])

    def test_settings_checks(self):
        self.assertEqual(call("PUT", "/api/prefs", {"pet_time": "7:30pm"})[0], 400)
        self.assertEqual(call("PUT", "/api/prefs", {"formula_kcal_oz": "NaN"})[0], 400)
        self.assertEqual(call("PUT", f"/api/schedule/{self.baby}", {"bath": ["18:30"]})[0], 400)
        self.assertEqual(call("PUT", f"/api/schedule/{self.baby}", {"wake_today": {"date": "2026-12-01\n", "time": "07:00"}})[0], 400)
        self.assertEqual(call("PUT", f"/api/schedule/{self.baby}", {"bath": "18:45"})[0], 200)
        self.assertEqual(call("PUT", "/api/foods", {"foods": [{"name": "x", "unit": ["tbsp"], "kcal": 1}]})[0], 400)
        self.assertEqual(call("POST", "/api/appointments", {"baby_id": self.baby, "title": "x", "start": 5})[0], 400)


class TwoPeopleOneEntry(unittest.TestCase):
    """A save says which version of the entry the screen had ("seen"). One made
    from a screen that is behind is refused, not allowed to undo the other."""

    @classmethod
    def setUpClass(cls):
        cls.baby = new_baby("Shared")

    def sleep(self):
        return call("POST", "/api/entries", {"baby_id": self.baby, "type": "sleep", "start": T0, "end": None,
                                             "data": {"wakes": []}})[2]

    def test_a_save_from_a_screen_that_is_behind_is_refused(self):
        e = self.sleep()
        wake = {"wakes": [{"start": T0 + HOUR, "end": T0 + HOUR + 60000}]}
        status, _, mum = call("PUT", f"/api/entries/{e['id']}", {"data": wake, "seen": e["updated_at"]})
        self.assertEqual(status, 200)
        self.assertGreater(mum["updated_at"], e["updated_at"])
        # the other phone still shows the sleep without the wake, and stops it
        status, _, out = call("PUT", f"/api/entries/{e['id']}", {"end": T0 + 2 * HOUR, "data": {"wakes": []},
                                                                  "seen": e["updated_at"]})
        self.assertEqual(status, 409)
        self.assertIn("Someone else", out["error"])
        stored = call("GET", f"/api/entries?baby_id={self.baby}&type=sleep")[2]
        stored = [x for x in stored if x["id"] == e["id"]][0]
        self.assertEqual(len(stored["data"]["wakes"]), 1)
        self.assertIsNone(stored["end"])
        # after looking again it goes through
        status, _, out = call("PUT", f"/api/entries/{e['id']}", {"end": T0 + 2 * HOUR, "seen": stored["updated_at"]})
        self.assertEqual(status, 200)
        self.assertEqual(len(out["data"]["wakes"]), 1)

    def test_two_saves_in_the_same_millisecond_are_still_told_apart(self):
        e = self.sleep()
        first = call("PUT", f"/api/entries/{e['id']}", {"note": "a", "seen": e["updated_at"]})[2]
        second = call("PUT", f"/api/entries/{e['id']}", {"note": "b", "seen": first["updated_at"]})[2]
        self.assertGreater(first["updated_at"], e["updated_at"])
        self.assertGreater(second["updated_at"], first["updated_at"])

    def test_a_save_without_a_version_works_as_before(self):
        e = self.sleep()
        call("PUT", f"/api/entries/{e['id']}", {"note": "one"})
        status, _, out = call("PUT", f"/api/entries/{e['id']}", {"note": "two"})
        self.assertEqual((status, out["note"]), (200, "two"))
        self.assertEqual(call("PUT", f"/api/entries/{e['id']}", {"note": "x", "seen": "soon"})[0], 400)

    def test_many_saves_at_once_from_the_same_version_let_exactly_one_through(self):
        e = self.sleep()
        results = []

        def save(i):
            results.append(call("PUT", f"/api/entries/{e['id']}", {"note": f"n{i}", "seen": e["updated_at"]})[0])
        threads = [threading.Thread(target=save, args=(i,)) for i in range(12)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(sorted(results), [200] + [409] * 11)


class ADaysEntries(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.baby = new_baby("Window")
        add = lambda **e: call("POST", "/api/entries", {"baby_id": cls.baby, **e})[2]["id"]  # noqa: E731
        cls.before = add(type="sleep", start=T0 - 9 * HOUR, end=T0 - 8 * HOUR)
        cls.into = add(type="sleep", start=T0 - 7 * HOUR, end=T0 + 1000)
        cls.running = add(type="tummy", start=T0 - 6 * HOUR, end=None)
        cls.a = add(type="diaper", start=T0 + 5000, data={"kind": "wet"})
        cls.b = add(type="diaper", start=T0 + 5000, data={"kind": "dirty"})

    def test_what_started_ended_or_is_still_running_in_the_window(self):
        got = [e["id"] for e in call("GET", f"/api/entries?baby_id={self.baby}&from={T0}")[2]]
        self.assertEqual(got, [self.b, self.a, self.running, self.into])  # newest first; same moment: newest id first
        got = [e["id"] for e in call("GET", f"/api/entries?baby_id={self.baby}&from={T0}&to={T0 + 5000}")[2]]
        self.assertEqual(got, [self.running, self.into])
        got = [e["id"] for e in call("GET", f"/api/entries?baby_id={self.baby}&from={T0}&type=sleep")[2]]
        self.assertEqual(got, [self.into])
        self.assertEqual(len(call("GET", f"/api/entries?baby_id={self.baby}")[2]), 5)
        self.assertEqual(len(call("GET", f"/api/entries?baby_id={self.baby}&from={T0}&limit=2")[2]), 2)

    def test_a_day_is_looked_up_not_searched_for(self):
        """With years of entries, the lists the screens ask for every few seconds
        must not read the whole log."""
        def plan(sql, args):
            return " | ".join(r["detail"] for r in server.q("EXPLAIN QUERY PLAN " + sql, args))
        day = plan("SELECT * FROM entries WHERE id IN ("
                   "SELECT id FROM entries WHERE baby_id=? AND start>=? AND start<? "
                   "UNION SELECT id FROM entries WHERE baby_id=? AND end IS NULL AND +start<? "
                   "UNION SELECT id FROM entries WHERE baby_id=? AND end>=? AND +start<?) "
                   "ORDER BY start DESC, id DESC LIMIT ?", (1, T0, T0 + 1, 1, T0 + 1, 1, T0, T0 + 1, 2000))
        self.assertNotIn("SCAN entries", day)
        self.assertIn("ix_entries_baby_start (baby_id=? AND start>? AND start<?)", day)
        self.assertIn("ix_entries_baby_end (baby_id=? AND end=?)", day)
        self.assertIn("ix_entries_baby_end (baby_id=? AND end>?)", day)
        active = plan("SELECT * FROM entries WHERE baby_id=? AND end IS NULL ORDER BY start", (1,))
        self.assertIn("ix_entries_baby_end", active)
        last = plan("SELECT * FROM entries WHERE baby_id=? AND type=? AND end IS NOT NULL ORDER BY start DESC LIMIT 1",
                    (1, "bath"))
        self.assertIn("ix_entries_baby_type_start", last)


class RecentlyDeletedEntries(unittest.TestCase):
    def setUp(self):
        self.baby = new_baby("Bin")
        add = lambda **e: call("POST", "/api/entries", {"baby_id": self.baby, **e})[2]
        self.bottle = add(type="feed", start=T0, data={"method": "bottle", "amount": 120})
        self.diaper = add(type="diaper", start=T0 + HOUR, data={"kind": "wet"})
        self.sleep = add(type="sleep", start=T0 + 2 * HOUR, end=None, data={"wakes": []})

    def listed(self, extra=""):
        return [e["id"] for e in call("GET", f"/api/entries?baby_id={self.baby}{extra}")[2]]

    def test_a_deleted_entry_is_hidden_everywhere_and_kept(self):
        status, _, out = call("DELETE", f"/api/entries/{self.bottle['id']}")
        self.assertEqual(status, 200)
        self.assertGreater(out["restore_until"], server.now_ms() + 29 * 24 * HOUR)
        self.assertNotIn(self.bottle["id"], self.listed())
        self.assertNotIn(self.bottle["id"], self.listed(f"&from={T0 - HOUR}"))
        state = call("GET", f"/api/state?baby_id={self.baby}")[2]
        self.assertIsNone(state["last"]["feed"])
        self.assertIsNone(state["last"]["bottle"])
        self.assertEqual(state["deleted_entries"], 1)
        self.assertNotIn("bottle", call("GET", f"/api/export.csv?baby_id={self.baby}")[2])
        binned = call("GET", f"/api/entries?baby_id={self.baby}&deleted=1")[2]
        self.assertEqual([e["id"] for e in binned], [self.bottle["id"]])
        self.assertEqual(binned[0]["data"]["amount"], 120)
        self.assertEqual(binned[0]["restore_until"], binned[0]["deleted_at"] + 30 * 24 * HOUR)

    def test_a_deleted_timer_is_no_longer_running(self):
        call("DELETE", f"/api/entries/{self.sleep['id']}")
        self.assertEqual(call("GET", f"/api/state?baby_id={self.baby}")[2]["active"], [])

    def test_bringing_one_back_gives_the_same_entry(self):
        call("DELETE", f"/api/entries/{self.diaper['id']}")
        status, _, back = call("POST", f"/api/undelete/{self.diaper['id']}")
        self.assertEqual(status, 200)
        self.assertEqual((back["id"], back["start"], back["data"], back["deleted_at"]),
                         (self.diaper["id"], T0 + HOUR, {"kind": "wet"}, None))
        self.assertGreater(back["updated_at"], self.diaper["updated_at"])  # a new version, for `seen`
        self.assertIn(self.diaper["id"], self.listed())
        self.assertEqual(call("GET", f"/api/entries?baby_id={self.baby}&deleted=1")[2], [])
        # twice is harmless
        self.assertEqual(call("POST", f"/api/undelete/{self.diaper['id']}")[0], 200)

    def test_a_deleted_entry_cannot_be_edited_or_found_by_guessing(self):
        call("DELETE", f"/api/entries/{self.bottle['id']}")
        self.assertEqual(call("PUT", f"/api/entries/{self.bottle['id']}", {"note": "x"})[0], 404)
        self.assertEqual(call("POST", "/api/undelete/987654321")[0], 404)
        self.assertEqual(call("POST", "/api/undelete/abc")[0], 400)

    def test_after_30_days_it_is_removed_for_good(self):
        call("DELETE", f"/api/entries/{self.bottle['id']}")
        call("DELETE", f"/api/entries/{self.diaper['id']}")
        server.x("UPDATE entries SET deleted_at=? WHERE id=?", (server.now_ms() - 31 * 24 * HOUR, self.bottle["id"]))
        server.purge_deleted(force=True)
        left = [e["id"] for e in call("GET", f"/api/entries?baby_id={self.baby}&deleted=1")[2]]
        self.assertEqual(left, [self.diaper["id"]])
        self.assertEqual(call("POST", f"/api/undelete/{self.bottle['id']}")[0], 404)
        self.assertIn(self.sleep["id"], self.listed())  # entries that were not deleted are never touched

    def test_importing_a_deleted_entry_again_adds_it(self):
        call("DELETE", f"/api/entries/{self.diaper['id']}")
        out = call("POST", "/api/import", {"baby_id": self.baby, "entries": [
            {"type": "diaper", "start": T0 + HOUR, "data": {"kind": "wet"}}]})[2]
        self.assertEqual(out["added"], 1)

    def test_a_deleted_babys_log_is_not_handed_out(self):
        drop_baby(self.baby)
        self.assertEqual(self.listed(), [])
        self.assertEqual(call("GET", f"/api/entries?baby_id={self.baby}&deleted=1")[2], [])
        self.assertEqual(call("GET", f"/api/appointments?baby_id={self.baby}")[2], [])
        self.assertNotIn("diaper", call("GET", f"/api/export.csv?baby_id={self.baby}")[2])
        call("POST", f"/api/restore/{self.baby}")
        self.assertEqual(len(self.listed()), 3)

    def test_an_older_database_gets_the_new_column(self):
        cols = [r[1] for r in server._db.execute("PRAGMA table_info(entries)")]
        self.assertIn("deleted_at", cols)
        plan = " ".join(r[3] for r in server._db.execute(
            "EXPLAIN QUERY PLAN SELECT COUNT(*) FROM entries WHERE baby_id=? AND deleted_at IS NOT NULL", (1,)))
        self.assertIn("ix_entries_deleted", plan)


class SmallServerFixes(unittest.TestCase):
    def test_a_unit_that_is_not_text_is_ignored_not_a_crash(self):
        status, _, prefs = call("PUT", "/api/prefs", {"volume": [], "weight": {"a": 1}})
        self.assertEqual(status, 200)
        self.assertIn(prefs["volume"], ("oz", "ml"))

    def test_a_restore_that_gets_in_first_beats_removal_for_good(self):
        baby = new_baby("Back")
        call("POST", "/api/entries", {"baby_id": baby, "type": "note", "start": T0, "note": "keep"})
        drop_baby(baby)
        cutoff = server.now_ms() + 1
        # the purge has picked this baby; before it removes it, someone restores it
        self.assertEqual(call("POST", f"/api/restore/{baby}")[0], 200)
        self.assertFalse(server.remove_baby(baby, "test", before=cutoff))
        self.assertEqual(len(call("GET", f"/api/entries?baby_id={baby}")[2]), 1)
        drop_baby(baby)
        self.assertTrue(server.remove_baby(baby, "test", before=server.now_ms() + 1))

    def test_import_still_skips_what_is_already_there(self):
        baby = new_baby("Imp")
        items = [{"type": "diaper", "start": T0 + i * HOUR, "data": {"kind": "wet"}} for i in range(5)]
        self.assertEqual(call("POST", "/api/import", {"baby_id": baby, "entries": items})[2]["added"], 5)
        more = items[1:3] + [{"type": "diaper", "start": T0 + 9 * HOUR, "data": {"kind": "wet"}}]
        out = call("POST", "/api/import", {"baby_id": baby, "entries": more})[2]
        self.assertEqual((out["added"], out["duplicates"]), (1, 2))


class DeletingABaby(unittest.TestCase):
    """Deleting hides a baby and keeps it for 30 days; only Home Assistant can
    remove it for good, and only after that."""

    def setUp(self):
        self.baby = new_baby("Robin")
        self.entry = call("POST", "/api/entries", {"baby_id": self.baby, "type": "bath", "start": T0})[2]["id"]
        self.appt = call("POST", "/api/appointments", {"baby_id": self.baby, "title": "Checkup", "start": T0})[2]["id"]

    def tearDown(self):
        if server.q("SELECT 1 FROM babies WHERE id=?", (self.baby,), one=True):
            drop_baby(self.baby)
            drop_baby(self.baby, forever=True)

    def counts(self):
        one = lambda sql: server.q(sql, (self.baby,), one=True)["n"]
        return (one("SELECT COUNT(*) AS n FROM babies WHERE id=?"), one("SELECT COUNT(*) AS n FROM entries WHERE baby_id=?"),
                one("SELECT COUNT(*) AS n FROM appointments WHERE baby_id=?"))

    def state(self):
        return call("GET", "/api/state")[2]

    def test_the_name_must_be_repeated(self):
        for path in (f"/api/babies/{self.baby}", f"/api/babies/{self.baby}?confirm=", f"/api/babies/{self.baby}?confirm=Robyn",
                     f"/api/babies/{self.baby}?forever=1", f"/api/babies/{self.baby}?confirm=Robyn&forever=1"):
            status, _, out = call("DELETE", path)
            self.assertEqual(status, 400, path)
        self.assertEqual(call("DELETE", "/api/babies/987654?confirm=Robin")[0], 404)
        self.assertIn(self.baby, [b["id"] for b in self.state()["babies"]])
        self.assertEqual(self.counts(), (1, 1, 1))

    def test_deleting_hides_the_baby_but_keeps_everything(self):
        status, _, out = call("DELETE", f"/api/babies/{self.baby}?confirm=%20robin%20")  # spaces and case don't matter
        self.assertEqual(status, 200)
        self.assertGreater(out["restore_until"], int(time.time() * 1000) + 29 * 86_400_000)
        st = self.state()
        self.assertNotIn(self.baby, [b["id"] for b in st["babies"]])
        gone = [d for d in st["deleted_babies"] if d["id"] == self.baby][0]
        self.assertEqual((gone["name"], gone["entries"]), ("Robin", 1))
        self.assertEqual(self.counts(), (1, 1, 1))
        # nothing can be added to it or changed in it while it is deleted
        self.assertEqual(call("POST", "/api/entries", {"baby_id": self.baby, "type": "bath", "start": T0})[0], 400)
        self.assertEqual(call("POST", "/api/import", {"baby_id": self.baby, "entries": []})[0], 400)
        self.assertEqual(call("PUT", f"/api/entries/{self.entry}", {"note": "x"})[0], 404)
        self.assertEqual(call("PUT", f"/api/babies/{self.baby}", {"name": "X"})[0], 404)
        self.assertEqual(call("PUT", f"/api/schedule/{self.baby}", {"bath": "18:00"})[0], 404)
        self.assertEqual(call("PUT", f"/api/appointments/{self.appt}", {"title": "x", "start": T0})[0], 404)
        call("DELETE", f"/api/entries/{self.entry}")
        call("DELETE", f"/api/appointments/{self.appt}")
        self.assertEqual(self.counts(), (1, 1, 1))
        # and the Home Assistant sensors leave it out
        s = sensors.Sensors(server.q, server.get_prefs, enabled=False)
        self.assertFalse([k for k in s.build() if k.startswith("sensor.robin_")])

    def test_a_deleted_baby_can_be_restored(self):
        drop_baby(self.baby)
        self.assertEqual(call("POST", f"/api/restore/{self.baby}")[0], 200)
        self.assertEqual(call("POST", f"/api/restore/{self.baby}")[0], 200)  # again: still fine
        self.assertEqual(call("POST", "/api/restore/987654")[0], 404)
        st = self.state()
        self.assertIn(self.baby, [b["id"] for b in st["babies"]])
        self.assertNotIn(self.baby, [d["id"] for d in st["deleted_babies"]])
        rows = call("GET", f"/api/entries?baby_id={self.baby}")[2]
        self.assertEqual([r["id"] for r in rows], [self.entry])
        self.assertEqual(call("PUT", f"/api/entries/{self.entry}", {"note": "back"})[0], 200)

    def test_removing_for_good_needs_a_delete_first_and_home_assistant(self):
        status, _, out = drop_baby(self.baby, forever=True)
        self.assertEqual(status, 400)          # not deleted yet
        self.assertEqual(self.counts(), (1, 1, 1))
        drop_baby(self.baby)
        self.assertEqual(drop_baby(self.baby, forever=True)[0], 200)
        self.assertEqual(self.counts(), (0, 0, 0))

    def test_deleted_babies_are_removed_after_thirty_days(self):
        drop_baby(self.baby)
        server.purge_deleted(force=True)
        self.assertEqual(self.counts(), (1, 1, 1))
        old = int(time.time() * 1000) - server.KEEP_DELETED_MS - 1000
        server.x("UPDATE babies SET deleted_at=? WHERE id=?", (old, self.baby))
        server.purge_deleted(force=True)
        self.assertEqual(self.counts(), (0, 0, 0))

    @unittest.skipUnless(shutil.which("openssl"), "needs the openssl command for a test certificate")
    def test_a_paired_phone_can_delete_and_restore_but_never_remove_for_good(self):
        direct.GUARD.fails.clear()
        direct.GUARD.blocked.clear()
        auth = {"Authorization": "Bearer " + pair("Phone for delete test")["token"]}
        self.assertEqual(call("DELETE", f"/api/babies/{self.baby}", headers=auth, tls=True)[0], 400)
        self.assertEqual(drop_baby(self.baby, forever=True, headers=auth, tls=True)[0], 403)
        self.assertEqual(drop_baby(self.baby, headers=auth, tls=True)[0], 200)
        self.assertEqual(drop_baby(self.baby, forever=True, headers=auth, tls=True)[0], 403)
        self.assertEqual(self.counts(), (1, 1, 1))
        self.assertEqual(call("POST", f"/api/restore/{self.baby}", headers=auth, tls=True)[0], 200)
        self.assertIn(self.baby, [b["id"] for b in self.state()["babies"]])


class ImportExport(unittest.TestCase):
    def setUp(self):
        self.baby = new_baby("Imp")

    def tearDown(self):
        drop_baby(self.baby)

    def imp(self, entries, baby=None):
        return call("POST", "/api/import", {"baby_id": baby or self.baby, "entries": entries})

    def test_importing_twice_adds_nothing_the_second_time(self):
        entries = [{"type": "feed", "start": T0, "data": {"method": "bottle", "amount": 100, "contents": "formula"}},
                   {"type": "sleep", "start": T0, "end": T0 + HOUR},
                   {"type": "diaper", "start": T0 + 1, "data": {"kind": "wet"}}]
        self.assertEqual(self.imp(entries)[2]["added"], 3)
        _, _, again = self.imp(entries)
        self.assertEqual((again["added"], again["duplicates"]), (0, 3))

    def test_two_different_notes_at_the_same_time_are_both_kept(self):
        _, _, out = self.imp([{"type": "note", "start": T0, "note": "first smile"},
                              {"type": "note", "start": T0, "note": "rolled over"},
                              {"type": "note", "start": T0, "note": "rolled over"}])
        self.assertEqual((out["added"], out["duplicates"]), (2, 1))

    def test_bad_rows_are_reported_and_the_rest_imported(self):
        status, _, out = self.imp([5, None, {"type": "cake", "start": T0}, {"type": "bath", "start": "x"},
                                   {"type": "feed", "start": T0, "data": {"method": "bottle", "amount": "x"}},
                                   {"type": "bath", "start": T0}])
        self.assertEqual(status, 200)
        self.assertEqual((out["added"], out["rejected"], [e["index"] for e in out["errors"]]), (1, 5, [0, 1, 2, 3, 4]))

    def test_point_entries_get_an_end_and_baby_cannot_be_overridden(self):
        other = new_baby("Other")
        self.imp([{"type": "bath", "start": T0, "baby_id": other}])
        rows = server.q("SELECT baby_id, end, created_by FROM entries WHERE baby_id IN (?,?)", (self.baby, other))
        self.assertEqual([(r["baby_id"], r["end"], r["created_by"]) for r in rows], [(self.baby, T0, "(import)")])
        drop_baby(other)

    def test_limits(self):
        self.assertEqual(self.imp([{"type": "bath", "start": T0}], baby=987654)[0], 400)
        self.assertEqual(self.imp("everything")[0], 400)
        real = server.MAX_IMPORT_ENTRIES
        server.MAX_IMPORT_ENTRIES = 2
        try:
            self.assertEqual(self.imp([{"type": "bath", "start": T0 + i} for i in range(3)])[0], 400)
        finally:
            server.MAX_IMPORT_ENTRIES = real

    def export(self):
        status, headers, text = call("GET", f"/api/export.csv?baby_id={self.baby}")
        self.assertEqual(status, 200)
        return headers, list(csv.DictReader(io.StringIO(text)))

    def test_export_reads_back_as_the_same_entries(self):
        # a sleep started by the timer has a start to the millisecond
        call("POST", "/api/entries", {"baby_id": self.baby, "type": "sleep", "start": T0 + 123, "end": T0 + HOUR + 456,
                                      "data": {"wakes": [{"start": T0 + 1000, "end": T0 + 2000}]}, "note": "nap"})
        call("POST", "/api/entries", {"baby_id": self.baby, "type": "feed", "start": T0,
                                      "data": {"method": "bottle", "amount": 88.7, "contents": "breastmilk"}})
        _, rows = self.export()
        self.assertEqual(rows[1]["start_utc"][-5:], ".123Z")

        def ms(text):
            if not text:
                return None
            d = datetime.fromisoformat(text.replace("Z", "+00:00"))
            return int(d.timestamp()) * 1000 + d.microsecond // 1000
        entries = [{"type": r["type"], "start": ms(r["start_utc"]), "end": ms(r["end_utc"]),
                    "data": json.loads(r["details"]), "note": r["note"] or None} for r in rows]
        _, _, out = self.imp(entries)
        self.assertEqual((out["added"], out["duplicates"]), (0, 2))

    def test_export_file_name_cannot_inject_a_header(self):
        call("PUT", f"/api/babies/{self.baby}", {"name": 'a\r\nSet-Cookie: x=1"; b'})
        headers, _ = self.export()
        self.assertIsNone(headers.get("Set-Cookie"))
        self.assertNotIn("\n", headers["Content-Disposition"])
        self.assertIn('filename="baby-tracker-a-set-cookie-x-1-b.csv"', headers["Content-Disposition"])

    def test_export_works_for_any_name(self):
        call("PUT", f"/api/babies/{self.baby}", {"name": "Łukasz 🍼"})
        headers, _ = self.export()
        self.assertIn("filename*=UTF-8''baby-tracker-%C5%82ukasz", headers["Content-Disposition"])

    def test_export_cells_cannot_be_formulas(self):
        call("POST", "/api/entries", {"baby_id": self.baby, "type": "note", "start": T0,
                                      "note": '=HYPERLINK("http://example.invalid","x")'})
        call("POST", "/api/entries", {"baby_id": self.baby, "type": "note", "start": T0 + 1, "note": "plain"})
        _, rows = self.export()
        self.assertEqual([r["note"][:2] for r in rows], ["'=", "pl"])


@unittest.skipUnless(shutil.which("openssl"), "needs the openssl command for a test certificate")
class PhonePort(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.baby = new_baby("Phone")
        cls.phone = pair("Mum's iPhone")
        cls.auth = {"Authorization": "Bearer " + cls.phone["token"]}

    def setUp(self):
        # wait for the server to finish with earlier connections (a cut-off one is
        # counted as a failed attempt a moment after the client has gone), then
        # forget failed attempts so each test starts unblocked
        deadline = time.time() + 5
        while DIRECT_SERVER.per_ip and time.time() < deadline:
            time.sleep(0.01)
        direct.GUARD.fails.clear()
        direct.GUARD.blocked.clear()

    tearDown = setUp

    def test_nothing_without_a_token(self):
        for method, path in (("GET", "/api/state"), ("GET", "/api/health"), ("POST", "/api/entries"),
                             ("GET", "/api/export.csv?baby_id=1"), ("GET", "/api/devices"), ("DELETE", "/api/babies/1")):
            status, headers, out = call(method, path, tls=True)
            self.assertEqual((status, out), (401, {"error": "unauthorized"}), path)
            self.setUp()
        for path in ("/app.js", "/index.html", "/style.css"):
            status, _, out = call("GET", path, tls=True)
            self.assertEqual(status, 401)
            self.assertNotIn("Baby Tracker front end", out)
            self.setUp()

    def test_wrong_tokens(self):
        for token in ("", "bt_wrong", self.phone["token"][:-1], self.phone["token"] + "x", "x" * 5000):
            status, _, _ = call("GET", "/api/health", headers={"Authorization": "Bearer " + token}, tls=True)
            self.assertEqual(status, 401)
            self.setUp()
        self.assertEqual(call("GET", "/api/health", headers={"Cookie": "bt_token=bt_wrong"}, tls=True)[0], 401)

    def test_token_works_and_entries_carry_the_phone_name(self):
        self.assertEqual(call("GET", "/api/health", headers=self.auth, tls=True)[0], 200)
        _, _, e = call("POST", "/api/entries", {"baby_id": self.baby, "type": "bath", "start": T0},
                       headers=self.auth, tls=True)
        self.assertEqual(e["created_by"], "Mum's iPhone")
        self.assertTrue(call("GET", "/api/state", headers=self.auth, tls=True)[2]["direct"])

    def test_only_a_hash_of_the_token_is_stored(self):
        with open(server.DB_PATH, "rb") as f:
            db = f.read()
        self.assertNotIn(self.phone["token"].encode(), db)
        self.assertIn(direct.token_hash(self.phone["token"]).encode(), db)
        listed = call("GET", "/api/devices")[2]
        self.assertNotIn("token", json.dumps(listed["devices"]))

    def test_sign_in_page_and_cookie(self):
        status, headers, page = call("GET", "/", tls=True)
        self.assertEqual(status, 401)
        self.assertIn("<form", page)
        # the page's one inline script is allowed by its hash, nothing else inline is
        self.assertEqual(headers["Content-Security-Policy"], direct.LOGIN_CSP)
        self.assertIn("sha256-", direct.LOGIN_CSP)
        self.assertIn(direct.LOGIN_SCRIPT, page)

        self.assertEqual(call("POST", "/auth", {"token": "bt_wrong"}, tls=True)[0], 401)
        self.assertEqual(call("POST", "/auth", {"token": ["x"]}, tls=True)[0], 401)
        self.assertEqual(call("POST", "/auth", raw=b"{}", headers={"Content-Length": "x"}, tls=True)[0], 401)
        self.setUp()
        status, headers, _ = call("POST", "/auth", {"token": self.phone["token"]}, tls=True)
        self.assertEqual(status, 200)
        cookie = headers["Set-Cookie"]
        for flag in ("HttpOnly", "Secure", "SameSite=Strict", "Path=/"):
            self.assertIn(flag, cookie)
        jar = {"Cookie": cookie.split(";")[0]}
        status, headers, page = call("GET", "/", headers=jar, tls=True)
        self.assertEqual(status, 200)
        self.assertIn('<script src="app.js">', page)
        csp = headers["Content-Security-Policy"]
        self.assertIn("script-src 'self';", csp)
        self.assertIn("frame-ancestors 'none'", csp)
        self.assertEqual(headers["X-Frame-Options"], "DENY")
        self.assertIn("max-age", headers["Strict-Transport-Security"])

    def test_removed_phone_is_signed_out_at_once(self):
        phone = pair("Old phone")
        auth = {"Authorization": "Bearer " + phone["token"]}
        self.assertEqual(call("GET", "/api/health", headers=auth, tls=True)[0], 200)
        call("DELETE", f"/api/devices/{phone['id']}")
        self.assertEqual(call("GET", "/api/health", headers=auth, tls=True)[0], 401)

    def test_pairing_is_not_reachable_from_the_phone_port(self):
        for method, path in (("GET", "/api/devices"), ("GET", "/api/devices/"), ("GET", "/api/devices?x=1"),
                             ("GET", "/api/devices;x"), ("POST", "/api/devices"), ("POST", "/api/devices/"),
                             ("DELETE", f"/api/devices/{self.phone['id']}"),
                             ("DELETE", f"/api/devices/{self.phone['id']}/")):
            body = {"name": "sneaky"} if method == "POST" else None
            status, _, out = call(method, path, body, headers=self.auth, tls=True)
            self.assertEqual(status, 403, (method, path, out))
        for path in ("/api/Devices", "/api/devices%2f", "/api//devices", "//api/devices", "/api/./devices"):
            self.assertIn(call("GET", path, headers=self.auth, tls=True)[0], (403, 404), path)
        names = [d["name"] for d in call("GET", "/api/devices")[2]["devices"]]
        self.assertNotIn("sneaky", names)
        self.assertIn("Mum's iPhone", names)

    def test_lockout_after_repeated_failures(self):
        for _ in range(direct.FAIL_LIMIT):
            self.assertEqual(call("GET", "/api/health", tls=True)[0], 401)
        # now even a valid token is ignored from this address: the connection is dropped
        with self.assertRaises((ConnectionError, ssl.SSLError, http.client.HTTPException, OSError)):
            call("GET", "/api/health", headers=self.auth, tls=True)
        self.setUp()
        self.assertEqual(call("GET", "/api/health", headers=self.auth, tls=True)[0], 200)

    def test_successful_requests_do_not_count_towards_lockout(self):
        for _ in range(direct.FAIL_LIMIT * 2):
            self.assertEqual(call("GET", "/api/health", headers=self.auth, tls=True)[0], 200)

    def test_requests_from_another_site_are_refused(self):
        jar = {"Cookie": "bt_token=" + self.phone["token"]}
        entry = {"baby_id": self.baby, "type": "bath", "start": T0 + 10}
        host = f"127.0.0.1:{DIRECT}"
        refused = [{"Sec-Fetch-Site": "cross-site"}, {"Sec-Fetch-Site": "same-site"},
                   {"Origin": "https://evil.example"}, {"Origin": "null"}]
        for extra in refused:
            status, _, out = call("POST", "/api/entries", entry, headers={**jar, **extra}, tls=True)
            self.assertEqual(status, 403, extra)
        allowed = [{}, {"Sec-Fetch-Site": "same-origin"}, {"Origin": f"https://{host}"},
                   {"Sec-Fetch-Site": "same-origin", "Origin": f"https://{host}"}]
        for extra in allowed:
            status, _, out = call("POST", "/api/entries", entry, headers={**jar, **extra}, tls=True)
            self.assertEqual(status, 201, extra)
        # the iPhone app's own requests (token in a header, not a cookie) are not a browser's
        status, _, _ = call("POST", "/api/entries", entry, headers={**self.auth, "Sec-Fetch-Site": "cross-site"}, tls=True)
        self.assertEqual(status, 201)

    def test_plain_http_is_not_served(self):
        with socket.create_connection(("127.0.0.1", DIRECT), timeout=5) as s:
            s.sendall(b"GET /api/health HTTP/1.0\r\n\r\n")
            try:
                answer = s.recv(200)
            except OSError:
                answer = b""
            self.assertNotIn(b"200", answer)

    def test_a_slow_client_is_cut_off(self):
        real = direct.HEADER_DEADLINE
        direct.HEADER_DEADLINE = 1
        started = time.time()
        try:
            raw = socket.create_connection(("127.0.0.1", DIRECT), timeout=10)
            s = ssl._create_unverified_context().wrap_socket(raw)
            try:
                s.sendall(b"GET /api/health HTTP/1.0\r\nX-Slow: ")  # never finishes its headers
                try:
                    closed = s.recv(100) == b""
                except socket.timeout:
                    closed = False
                except OSError:
                    closed = True
            finally:
                s.close()
        finally:
            direct.HEADER_DEADLINE = real
        self.assertTrue(closed)
        self.assertLess(time.time() - started, 5)


class ScanResults(unittest.TestCase):
    def test_entries_from_the_model_are_reduced_to_known_fields(self):
        out = scan_ai.clean_entries([
            {"time": "8:15", "end_time": "", "type": "bottle", "diaper": "none", "amount_oz": 4, "contents": "milk",
             "foods": [], "pouch": False, "portion": "", "raw": "8:15 4oz milk", "unsure": ""},
            {"time": "<img src=x onerror=alert(1)>" * 20, "type": "constructor", "diaper": "__proto__",
             "amount_oz": "9", "contents": {"a": 1}, "foods": ["pear", 5, None, "x" * 500, "a\nb"] + ["y"] * 50,
             "pouch": "yes", "portion": ["1/2"], "raw": "r" * 5000, "unsure": None, "extra": "dropped"},
            "not an entry", None, 7,
        ])
        self.assertEqual(len(out), 2)
        self.assertEqual(out[0]["amount_oz"], 4)
        odd = out[1]
        self.assertEqual(set(odd), set(scan_ai.SCHEMA["properties"]["entries"]["items"]["properties"]))
        self.assertEqual((odd["type"], odd["diaper"], odd["amount_oz"], odd["contents"]), ("note", "none", 0, "none"))
        self.assertEqual((odd["pouch"], odd["portion"], odd["unsure"]), (False, "", ""))
        self.assertEqual((len(odd["time"]), len(odd["raw"]), len(odd["foods"])), (10, 300, 18))
        self.assertEqual(odd["foods"][:3], ["pear", "x" * 80, "a b"])
        self.assertEqual(scan_ai.clean_entries("nope"), [])
        self.assertEqual(len(scan_ai.clean_entries([{}] * 1000)), scan_ai.MAX_ENTRIES)
        for bad in (float("nan"), float("inf"), -1, 1000, True):
            self.assertEqual(scan_ai.clean_entries([{"amount_oz": bad}])[0]["amount_oz"], 0)

    def test_only_real_images_are_sent(self):
        jpeg = base64.b64encode(b"\xff\xd8\xff\xe0" + b"0" * 20).decode()
        scan_ai.check_image(jpeg, "image/jpeg")
        for image, kind in ((jpeg, "image/png"), ("not base64!!", "image/jpeg"), (jpeg, "text/html"),
                            (base64.b64encode(b"<svg onload=alert(1)>").decode(), "image/jpeg")):
            with self.assertRaises(scan_ai.ScanError):
                scan_ai.check_image(image, kind)

    def test_scan_route_checks_its_input_and_never_returns_the_key(self):
        with open(os.path.join(TMP, "options.json"), "w") as f:
            json.dump({"anthropic_api_key": "test-key-not-real", "scan_model": "haiku"}, f)
        try:
            status, _, info = call("GET", "/api/scan")
            self.assertEqual((status, info["configured"]), (200, True))
            self.assertNotIn("test-key-not-real", json.dumps(info))
            self.assertEqual(call("POST", "/api/scan", {"baby_id": 1, "image": 5})[0], 400)
            self.assertEqual(call("POST", "/api/scan", {"baby_id": 1, "image": "aaaa", "media_type": "text/html"})[0], 400)
            if scan_ai.available():
                self.assertEqual(call("POST", "/api/scan", {"baby_id": 1, "image": "aaaa"})[0], 400)
        finally:
            os.remove(os.path.join(TMP, "options.json"))

    def test_scans_are_limited(self):
        slot = server.ScanSlot
        with slot():
            with self.assertRaises(scan_ai.ScanError) as busy:
                slot().__enter__()
            self.assertEqual(busy.exception.status, 429)
        slot.recent.clear()
        slot.recent.extend([time.time()] * server.SCANS_PER_HOUR)
        with self.assertRaises(scan_ai.ScanError):
            slot().__enter__()
        slot.recent.clear()
        slot.recent.extend([time.time() - 3700] * server.SCANS_PER_HOUR)  # over an hour ago: forgotten
        with slot():
            pass
        slot.recent.clear()

    @unittest.skipUnless(scan_ai.available(), "the anthropic package is not installed")
    def test_scan_end_to_end_against_a_stand_in_for_the_api(self):
        seen = {}

        class FakeAnthropic(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                seen["path"] = self.path
                # the SDK sends the key in one of these, depending on its version
                seen["key"] = (self.headers.get("x-api-key") or self.headers.get("Authorization") or "").replace("Bearer ", "")
                seen["body"] = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                answer = {"entries": [
                    {"time": "8:15", "end_time": "", "type": "bottle", "diaper": "none", "amount_oz": 4,
                     "contents": "formula", "foods": [], "pouch": False, "portion": "", "raw": "8:15 4oz formula", "unsure": ""},
                    {"time": "9:00", "end_time": "", "type": "note", "diaper": "none", "amount_oz": 0, "contents": "none",
                     "foods": [], "pouch": False, "portion": "", "raw": "<img src=x onerror=alert(1)>", "unsure": "",
                     "surprise": "field"}]}
                body = json.dumps({
                    "id": "msg_test", "type": "message", "role": "assistant", "model": seen["body"]["model"],
                    "content": [{"type": "text", "text": json.dumps(answer)}],
                    "stop_reason": "end_turn", "stop_sequence": None,
                    "usage": {"input_tokens": 10, "output_tokens": 20}}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        fake = ThreadingHTTPServer(("127.0.0.1", 0), FakeAnthropic)
        threading.Thread(target=fake.serve_forever, daemon=True).start()
        keep = {k: os.environ.get(k) for k in ("ANTHROPIC_BASE_URL", "NO_PROXY", "no_proxy")}
        os.environ.update(ANTHROPIC_BASE_URL=f"http://127.0.0.1:{fake.server_address[1]}",
                          NO_PROXY="127.0.0.1", no_proxy="127.0.0.1")
        with open(os.path.join(TMP, "options.json"), "w") as f:
            json.dump({"anthropic_api_key": "test-key-not-real", "scan_model": "haiku"}, f)
        server.ScanSlot.recent.clear()
        try:
            baby = new_baby("Scan")
            call("POST", "/api/entries", {"baby_id": baby, "type": "feed", "start": int(time.time() * 1000),
                                          "data": {"method": "solids", "items": [{"name": "Mango"}]}})
            image = base64.b64encode(b"\xff\xd8\xff\xe0" + b"0" * 64).decode()
            status, _, out = call("POST", "/api/scan", {"baby_id": baby, "image": image})
        finally:
            fake.shutdown()
            os.remove(os.path.join(TMP, "options.json"))
            for k, v in keep.items():
                os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        self.assertEqual(status, 200, out)
        self.assertEqual(seen["key"], "test-key-not-real")
        self.assertIn("Mango", json.dumps(seen["body"]["messages"]))       # known foods go along
        self.assertEqual([e["type"] for e in out["entries"]], ["bottle", "note"])
        self.assertNotIn("surprise", out["entries"][1])
        self.assertNotIn("test-key-not-real", json.dumps(out))


class Sensors(unittest.TestCase):
    """The numbers Home Assistant sees, around midnight and a clock change."""

    def build(self, rows, now, tz="America/New_York", settings="{}"):
        try:
            from zoneinfo import ZoneInfo
            zone = ZoneInfo(tz)
        except Exception:
            self.skipTest("no time zone data on this machine")
        entries = [dict(id=i, baby_id=1, note=None, created_by="", **r) for i, r in enumerate(rows)]

        def query(sql, args=()):
            if "FROM babies" in sql:
                return [{"id": 1, "name": "Mia", "birth": "2026-01-10", "settings": settings}]
            if "FROM appointments" in sql:
                return []
            if "json_extract(data,'$.weight')" in sql:
                return []
            rows_ = [e for e in entries]
            if "type='sleep' AND end IS NULL" in sql:
                rows_ = [e for e in rows_ if e["type"] == "sleep" and e["end"] is None]
            elif "json_extract(data,'$.method')='bottle'" in sql:
                rows_ = [e for e in rows_ if e["type"] == "feed" and e["end"] is not None and '"bottle"' in e["data"]]
            elif "type=? AND end IS NOT NULL" in sql:
                rows_ = [e for e in rows_ if e["type"] == args[1] and e["end"] is not None]
            else:  # today's entries
                mid = args[1]
                return [e for e in rows_ if e["start"] >= mid or e["end"] is None or e["end"] >= mid]
            return sorted(rows_, key=lambda e: -e["start"])[:1]

        s = sensors.Sensors(query, lambda: {"volume": "oz"}, enabled=False)
        s.tz = zone
        return s.build(int(now.replace(tzinfo=zone).timestamp() * 1000)), zone

    @staticmethod
    def at(zone, *ymdhm):
        return int(datetime(*ymdhm, tzinfo=zone).timestamp() * 1000)

    def test_a_sleep_across_midnight_counts_only_its_part_of_today(self):
        from zoneinfo import ZoneInfo
        z = ZoneInfo("America/New_York")
        rows = [dict(type="sleep", start=self.at(z, 2026, 12, 1, 22, 0), end=self.at(z, 2026, 12, 2, 6, 30), data="{}"),
                dict(type="feed", start=self.at(z, 2026, 12, 1, 23, 50), end=self.at(z, 2026, 12, 1, 23, 50),
                     data='{"method": "bottle", "amount": 120}'),
                dict(type="feed", start=self.at(z, 2026, 12, 2, 0, 10), end=self.at(z, 2026, 12, 2, 0, 10),
                     data='{"method": "bottle", "amount": 90}')]
        out, _ = self.build(rows, datetime(2026, 12, 2, 9, 0))
        self.assertEqual(out["sensor.mia_sleep_today"][0], 6.5)
        self.assertEqual(out["sensor.mia_feeds_today"][0], 1)

    def test_the_night_the_clocks_go_forward_is_an_hour_shorter(self):
        from zoneinfo import ZoneInfo
        z = ZoneInfo("America/New_York")  # 8 March 2026: 02:00 becomes 03:00
        rows = [dict(type="sleep", start=self.at(z, 2026, 3, 7, 22, 0), end=self.at(z, 2026, 3, 8, 7, 0), data="{}")]
        out, _ = self.build(rows, datetime(2026, 3, 8, 12, 0))
        self.assertEqual(out["sensor.mia_sleep_today"][0], 6.0)   # midnight to 7:00 is six real hours

    def test_the_night_the_clocks_go_back_is_an_hour_longer(self):
        from zoneinfo import ZoneInfo
        z = ZoneInfo("America/New_York")  # 1 November 2026: 02:00 happens twice
        rows = [dict(type="sleep", start=self.at(z, 2026, 10, 31, 22, 0), end=self.at(z, 2026, 11, 1, 7, 0), data="{}")]
        out, _ = self.build(rows, datetime(2026, 11, 1, 12, 0))
        self.assertEqual(out["sensor.mia_sleep_today"][0], 8.0)

    def test_odd_stored_values_do_not_stop_the_sensors(self):
        from zoneinfo import ZoneInfo
        z = ZoneInfo("America/New_York")
        t = self.at(z, 2026, 12, 2, 8, 0)
        rows = [dict(type="feed", start=t, end=t, data='{"method": "bottle", "amount": "four", "contents": 5}'),
                dict(type="feed", start=t + 1, end=t + 1, data='{"method": "solids", "kcal": {"a": 1}}'),
                dict(type="feed", start=t + 2, end=t + 2, data='not json'),
                dict(type="feed", start=t + 3, end=t + 3, data='[1, 2]'),
                dict(type="feed", start=t + 4, end=t + 4, data='{"method": "bottle", "amount": NaN}'),
                dict(type="sleep", start=t, end=None, data='{"wakes": "often"}'),
                dict(type="sleep", start=t - HOUR, end=t, data='{"wakes": [{"start": "x"}, 5, {"start": %d, "end": []}]}' % t),
                dict(type="diaper", start=t, end=t, data='{"kind": ["wet"]}')]
        out, _ = self.build(rows, datetime(2026, 12, 2, 9, 0),
                            settings='{"bath": "25:99", "rinse_after": "soon", "rinsed_at": "never"}')
        self.assertEqual(out["sensor.mia_feeds_today"][0], 5)
        self.assertEqual(out["sensor.mia_bottle_today"][0], 0)
        self.assertEqual(out["binary_sensor.mia_sleeping"][0], "on")
        json.dumps({k: v for k, v in out.items()}, allow_nan=False)  # everything can be sent to Home Assistant


if __name__ == "__main__":
    unittest.main()
