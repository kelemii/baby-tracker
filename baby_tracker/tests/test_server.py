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
import re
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


class Version(unittest.TestCase):
    """The iPhone app brings its own screens and asks the add-on how old it is."""
    ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")

    def test_it_is_the_one_in_the_add_on(self):
        with open(os.path.join(self.ROOT, "config.yaml"), encoding="utf-8") as f:
            listed = next(line.split('"')[1] for line in f if line.startswith("version:"))
        self.assertEqual(server.VERSION, listed)
        self.assertEqual(call("GET", "/api/health")[2], {"ok": True, "version": listed})
        self.assertEqual(call("GET", "/api/state")[2]["version"], listed)

    def test_the_screens_do_not_need_a_later_one(self):
        with open(os.path.join(self.ROOT, "app", "static", "phone.js"), encoding="utf-8") as f:
            needs = re.search(r"NEEDS = '([\d.]+)', OLDEST = '([\d.]+)'", f.read()).groups()
        as_numbers = [tuple(map(int, v.split("."))) for v in (*needs, server.VERSION)]
        self.assertLessEqual(as_numbers[1], as_numbers[0])
        self.assertLessEqual(as_numbers[0], as_numbers[2])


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


class NursingAndPumping(unittest.TestCase):
    def setUp(self):
        self.baby = new_baby()

    def post(self, **entry):
        return call("POST", "/api/entries", {"baby_id": self.baby, "start": T0, **entry})

    def test_a_nursing_runs_switches_sides_and_ends(self):
        status, _, e = self.post(type="nursing", end=None, data={"turns": [{"side": "left", "start": T0, "end": None}]})
        self.assertEqual((status, e["end"]), (201, None))
        state = call("GET", f"/api/state?baby_id={self.baby}")[2]
        self.assertEqual([a["id"] for a in state["active"]], [e["id"]])
        self.assertIsNone(state["last"]["nursing"])
        turns = [{"side": "left", "start": T0, "end": T0 + 60000}, {"side": "right", "start": T0 + 60000, "end": T0 + 90000}]
        status, _, e = call("PUT", f"/api/entries/{e['id']}", {"end": T0 + 90000, "data": {"turns": turns}, "seen": e["updated_at"]})
        self.assertEqual((status, e["data"]["turns"]), (200, turns))
        state = call("GET", f"/api/state?baby_id={self.baby}")[2]
        self.assertEqual((state["active"], state["last"]["nursing"]["id"]), ([], e["id"]))

    def test_pumping_is_an_amount_not_a_timer(self):
        status, _, e = self.post(type="pumping", end=None, data={"left": 60, "right": 75.5})
        self.assertEqual((status, e["end"], e["data"]), (201, T0, {"left": 60, "right": 75.5}))
        self.assertEqual(call("GET", f"/api/state?baby_id={self.baby}")[2]["last"]["pumping"]["id"], e["id"])
        self.assertEqual(self.post(type="pumping", end=T0 + HOUR, data={"amount": 100})[0], 201)

    def test_bad_details_are_refused(self):
        bad = [("nursing", {"turns": "left"}), ("nursing", {"turns": [5]}), ("nursing", {"turns": [{"side": "left"}]}),
               ("nursing", {"turns": [{"side": ["left"], "start": T0}]}), ("nursing", {"turns": [{"side": "x" * 11, "start": T0}]}),
               ("nursing", {"turns": [{"side": "left", "start": T0, "end": "later"}]}), ("nursing", {"turns": [{"start": T0}] * 101}),
               ("nursing", {"turns": [{"side": "left", "start": T0 // 1000}]}),
               ("pumping", {"left": -1}), ("pumping", {"right": 5001}), ("pumping", {"amount": "lots"}), ("pumping", {"left": True})]
        for type_, data in bad:
            with self.subTest(type=type_, data=str(data)[:60]):
                self.assertEqual(self.post(type=type_, data=data)[0], 400)

    def test_switching_one_off_for_a_child(self):
        put = lambda body: call("PUT", f"/api/schedule/{self.baby}", body)
        mine = lambda: [b for b in call("GET", "/api/state")[2]["babies"] if b["id"] == self.baby][0]["settings"]
        self.assertNotIn("nursing", mine())  # on until switched off
        self.assertEqual(put({"nursing": False, "naps": 3})[0], 200)
        self.assertEqual(mine(), {"nursing": False, "naps": 3})
        for v in ("no", 0, 1, [False]):
            with self.subTest(v=v):
                self.assertEqual(put({"pumping": v})[0], 400)
        self.assertEqual(self.post(type="nursing", end=T0 + 1000)[0], 201)  # another phone may still log one
        put({"nursing": None})
        self.assertEqual(mine(), {"naps": 3})

    def test_quick_options(self):
        put = lambda body: call("PUT", f"/api/schedule/{self.baby}", body)
        two = [{"amount": 118.294, "contents": "formula"}, {"amount": 90, "contents": "breastmilk"}]
        status, _, out = put({"quick_bottles": two, "quick_solids": [" Banana ", "Peas"]})
        self.assertEqual((status, out["quick_bottles"], out["quick_solids"]), (200, two, ["Banana", "Peas"]))
        self.assertEqual(put({"quick_solids": "recent"})[2]["quick_solids"], "recent")
        for k, v in [("quick_bottles", bad) for bad in ([], two + two[:1], "x", {}, [7], [{"contents": "formula"}], [{"amount": 0, "contents": "formula"}],
                                                        [{"amount": True, "contents": "formula"}], [{"amount": 90, "contents": "tea"}], [{"amount": 90, "contents": []}])] + [
                    ("quick_solids", bad) for bad in ("common", [], [" "], [5], ["x"] * 11, ["x" * 201], {}, 7, True)]:
            with self.subTest(k=k, v=v):
                self.assertEqual(put({k: v})[0], 400)
        self.assertEqual(put({"quick_bottles": None, "quick_solids": None})[2], {})

    def test_the_last_solids(self):
        last = lambda: call("GET", f"/api/state?baby_id={self.baby}")[2]["last"]
        self.assertIsNone(last()["solids"])
        e = self.post(type="feed", data={"method": "solids", "food": "Peas"})[2]
        self.post(type="feed", start=T0 + HOUR, end=T0 + HOUR, data={"method": "bottle", "amount": 90, "contents": "formula"})
        self.assertEqual(last()["solids"]["id"], e["id"])
        self.assertNotEqual(last()["bottle"]["id"], e["id"])

    def test_export_reads_back_as_the_same_entries(self):
        rows = [dict(type="nursing", start=T0, end=T0 + 90000, data={"turns": [{"side": "left", "start": T0, "end": T0 + 90000}]}),
                dict(type="pumping", start=T0 + HOUR, end=T0 + HOUR + 60000, data={"left": 60, "right": 75})]
        for r in rows:
            self.post(**r)
        text = call("GET", f"/api/export.csv?baby_id={self.baby}")[2]
        got = list(csv.DictReader(io.StringIO(text.lstrip("\ufeff"))))
        self.assertEqual([(r["type"], json.loads(r["details"])) for r in got], [(r["type"], r["data"]) for r in rows])
        out = call("POST", "/api/import", {"baby_id": self.baby, "entries": rows})[2]
        self.assertEqual((out["added"], out["duplicates"]), (0, 2))


class MedicineTiming(unittest.TestCase):
    def setUp(self):
        self.baby = new_baby()

    def dose(self, name, start, **data):
        return call("POST", "/api/entries", {"baby_id": self.baby, "type": "medicine", "start": start, "data": {"name": name, **data}})[2]

    def state(self):
        return call("GET", f"/api/state?baby_id={self.baby}")[2]

    def put(self, body):
        return call("PUT", f"/api/schedule/{self.baby}", body)

    def test_the_last_dose_of_each_medicine(self):
        now = server.now_ms()
        self.dose("Tylenol", now - 5 * HOUR, dose="2 ml")
        last = self.dose(" TYLENOL  ", now - 2 * HOUR, dose="2.5 ml")
        gone = self.dose("Tylenol", now - HOUR)
        call("DELETE", f"/api/entries/{gone['id']}")
        self.dose("Vitamin  D", now - 3 * HOUR)
        self.dose("Old one", now - 31 * 24 * HOUR)
        call("POST", "/api/entries", {"baby_id": self.baby, "type": "medicine", "start": now, "data": {}})  # no name
        got = self.state()["medicines"]
        self.assertEqual([(m["key"], m["name"], m["dose"]) for m in got], [("tylenol", "TYLENOL", "2.5 ml"), ("vitamin d", "Vitamin  D", None)])
        self.assertEqual((got[0]["id"], got[0]["start"]), (last["id"], now - 2 * HOUR))

    def test_a_limit_is_kept_per_medicine(self):
        self.assertEqual(self.put({"med:tylenol": {"hours": 6, "remind": True}, "naps": 3})[0], 200)
        self.assertEqual(self.put({"med:vitamin d": {"hours": 0.5}})[2],
                         {"med:tylenol": {"hours": 6, "remind": True}, "naps": 3, "med:vitamin d": {"hours": 0.5, "remind": False}})
        self.assertEqual(self.put({"med:tylenol": None})[2], {"naps": 3, "med:vitamin d": {"hours": 0.5, "remind": False}})

    def test_bad_limits_are_refused(self):
        for k, v in (("med:", {"hours": 6}), ("med:Tylenol", {"hours": 6}), ("med: a", {"hours": 6}), ("med:" + "x" * 201, {"hours": 6}),
                     ("med:a", 6), ("med:a", {}), ("med:a", {"hours": "6"}), ("med:a", {"hours": 0}), ("med:a", {"hours": 337}),
                     ("med:a", {"hours": True}), ("med:a", {"hours": 6, "remind": "yes"})):
            with self.subTest(k=k[:20], v=v):
                self.assertEqual(self.put({k: v})[0], 400)
        self.assertEqual(self.put({f"med:m{i}": {"hours": 6} for i in range(101)})[0], 400)
        self.assertEqual(self.state()["babies"][-1]["settings"] if self.state()["babies"][-1]["id"] == self.baby else {}, {})


class VaccinesAndMilestones(unittest.TestCase):
    def setUp(self):
        self.baby = new_baby()

    def post(self, **entry):
        return call("POST", "/api/entries", {"baby_id": self.baby, "start": T0, **entry})

    def test_they_are_saved_and_come_back_from_the_export(self):
        rows = [dict(type="vaccine", start=T0, end=T0, note="left leg",
                     data={"name": "MMR", "dose": "1st", "date": "2026-03-14", "provider": "Main St", "lot": "A1"}),
                dict(type="milestone", start=T0 + 1, end=T0 + 1, data={"name": "First smile", "date": "2026-03-14"})]
        for r in rows:
            status, _, e = self.post(**r)
            self.assertEqual((status, e["data"], e["end"]), (201, r["data"], r["start"]))
        self.assertEqual([e["type"] for e in call("GET", f"/api/entries?baby_id={self.baby}&from=0&type=vaccine")[2]], ["vaccine"])
        got = list(csv.DictReader(io.StringIO(call("GET", f"/api/export.csv?baby_id={self.baby}")[2])))
        self.assertEqual([json.loads(r["details"]) for r in got], [r["data"] for r in rows])
        out = call("POST", "/api/import", {"baby_id": self.baby, "entries": rows})[2]
        self.assertEqual((out["added"], out["duplicates"]), (0, 2))

    def test_bad_details_are_refused(self):
        for type_, data in (("vaccine", {"name": 5}), ("vaccine", {"name": "x" * 201}), ("vaccine", {"lot": ["a"]}), ("vaccine", {"provider": {}}),
                            ("vaccine", {"dose": 2}), ("vaccine", {"date": "14/3/2026"}), ("milestone", {"date": 20260314}), ("milestone", {"name": []})):
            with self.subTest(type=type_, data=str(data)[:40]):
                self.assertEqual(self.post(type=type_, data=data)[0], 400)

    def test_a_phone_can_send_them(self):
        p = Mirror.next_id = Mirror.next_id + 2
        b = {"id": p, "name": f"Mirror {p}", "birth": None, "created_at": T0, "settings": {}, "deleted_at": None, "changed": True}
        e = {"id": p + 1, "baby_id": p, "type": "vaccine", "start": T0, "end": T0, "data": {"name": "MMR", "date": "2026-03-14"}, "note": None,
             "created_by": "Mum", "created_at": T0, "updated_at": T0, "deleted_at": None}
        Mirror.next_id += 1
        out = call("POST", "/api/mirror", {"babies": [b], "entries": [e]})[2]
        self.assertEqual((out["entries"], out["skipped"]), (1, []))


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

    def test_single_timer(self):
        """A timer started with "single" is refused while one of its kind runs."""
        baby = call("POST", "/api/babies", {"name": "Single"})[2]["id"]
        def start(type_="sleep", **more):
            return call("POST", "/api/entries", {"baby_id": baby, "type": type_, "start": T0, "end": None, **more})
        got = []
        threads = [threading.Thread(target=lambda: got.append(start(single=True)[0])) for _ in range(8)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        self.assertEqual(sorted(got), [201] + [409] * 7)
        self.assertEqual(start("nursing", single=True)[0], 201)  # another kind
        self.assertEqual(start()[0], 201)  # without it, as before
        self.assertEqual(start(single=True, end=T0 + 1000)[0], 201)  # not a running one
        for e in call("GET", f"/api/state?baby_id={baby}")[2]["active"]:
            call("DELETE", f"/api/entries/{e['id']}")
        self.assertEqual(start(single=True)[0], 201)  # a deleted one doesn't count

    def test_settings_changed_by_two_phones_at_once_are_both_kept(self):
        baby = call("POST", "/api/babies", {"name": "Two phones"})[2]["id"]
        before = call("GET", "/api/state")[2]["prefs"]

        def lost(path, stored, keys, value, rounds=60):
            """Two phones each change a setting of their own; how often one of them was lost."""
            n = 0
            for i in range(rounds):
                gate, got = threading.Barrier(len(keys)), []

                def save(k):
                    gate.wait()
                    got.append(call("PUT", path, {k: value(i)})[0])
                threads = [threading.Thread(target=save, args=(k,)) for k in keys]
                [t.start() for t in threads]
                [t.join() for t in threads]
                self.assertEqual(got, [200] * len(keys))
                now = stored()
                n += any(now.get(k) != value(i) for k in keys)
            return n

        plan = lambda: next(b for b in call("GET", "/api/state")[2]["babies"] if b["id"] == baby)["settings"]
        self.assertEqual(lost(f"/api/schedule/{baby}", plan, ["med:iron", "med:tylenol", "med:vitamin d"],
                              lambda i: {"hours": i + 1, "remind": True}), 0, "plan settings lost")
        self.assertEqual(lost("/api/prefs", lambda: call("GET", "/api/state")[2]["prefs"], ["formula_kcal_oz", "breastmilk_kcal_oz"],
                              lambda i: 10 + i % 20), 0, "preferences lost")
        # a refused change stores nothing and doesn't hold up the next one
        self.assertEqual(call("PUT", f"/api/schedule/{baby}", {"naps": 3, "bath": "25:00"})[0], 400)
        self.assertNotIn("naps", plan())
        self.assertEqual(call("PUT", "/api/prefs", {"volume": "ml", "formula_kcal_oz": 999})[0], 400)
        self.assertEqual(call("PUT", "/api/prefs", {k: before[k] for k in ("formula_kcal_oz", "breastmilk_kcal_oz")})[2], before)
        self.assertEqual(call("PUT", "/api/schedule/999999", {"naps": 3})[0], 404)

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


class Mirror(unittest.TestCase):
    """A phone sends its log (POST /api/mirror) and the add-on keeps a copy. Rows
    carry the phone's own ids, which are stored as `uid`."""

    SALT = 77
    next_id = 5_000_000_000_000_000  # like a phone's random ids; never looks like a copied row's

    def pid(self):
        Mirror.next_id += 1
        return Mirror.next_id

    def copied(self, server_id):
        """The id a phone gives a row it copied from this server."""
        return (self.SALT << 32) | server_id

    def send(self, **batch):
        status, _, out = call("POST", "/api/mirror", batch)
        self.assertEqual(status, 200, out)
        return out

    def counts(self, out):
        return (out["babies"], out["entries"], out["appointments"], out["kept"], out["skipped"])

    def row(self, table, uid):
        r = server.q(f"SELECT * FROM {table} WHERE uid=?", (uid,), one=True)
        return dict(r) if r else None

    def everything(self):
        return [[tuple(r) for r in server.q(f"SELECT * FROM {t} ORDER BY 1")]
                for t in ("babies", "entries", "appointments", "settings")]

    def baby(self, **extra):
        """A baby as a phone sends it, with a name no other test uses."""
        p = self.pid()
        return {"id": p, "name": f"Mirror {p}", "birth": None, "created_at": T0, "settings": {},
                "deleted_at": None, "changed": True, **extra}

    def entry(self, baby, **extra):
        return {"id": self.pid(), "baby_id": baby["id"], "type": "note", "start": T0, "end": T0, "data": {},
                "note": None, "created_by": "Mum", "created_at": T0, "updated_at": T0, "deleted_at": None, **extra}

    def appt(self, baby, **extra):
        return {"id": self.pid(), "baby_id": baby["id"], "start": T0 + 24 * HOUR, "title": "Checkup", "location": None,
                "notes": None, "created_by": "Mum", "created_at": T0, "updated_at": T0, **extra}

    def test_a_new_baby_arrives_with_its_entries_and_an_appointment(self):
        b = self.baby(birth="2026-03-14", settings={"bath": "18:45", "naps": 3})
        bottle = self.entry(b, type="feed", data={"method": "bottle", "amount": 120}, created_at=T0 + 5, updated_at=T0 + 9)
        diaper = self.entry(b, type="diaper", start=T0 + 1, end=None, data={"kind": "wet"}, created_by="Dad\n")
        sleep = self.entry(b, type="sleep", start=T0 + 2, end=None, data={"wakes": []}, created_by=None)
        a = self.appt(b, location=" Clinic ", notes="bring the red book")
        out = self.send(babies=[b], entries=[bottle, diaper, sleep], appointments=[a])
        self.assertEqual(out, {"ok": True, "babies": 1, "entries": 3, "appointments": 1, "kept": 0, "skipped": []})
        # the screens get the rows, each with the phone's id for it
        state = call("GET", "/api/state")[2]
        mine = [x for x in state["babies"] if x["uid"] == b["id"]][0]
        self.assertEqual((mine["name"], mine["birth"], mine["created_at"], mine["settings"]),
                         (b["name"], "2026-03-14", T0, {"bath": "18:45", "naps": 3}))
        rows = {r["uid"]: r for r in call("GET", f"/api/entries?baby_id={mine['id']}")[2]}
        self.assertEqual(set(rows), {bottle["id"], diaper["id"], sleep["id"]})
        got = rows[bottle["id"]]
        self.assertEqual((got["data"], got["created_by"], got["created_at"], got["updated_at"], got["end"]),
                         ({"method": "bottle", "amount": 120}, "Mum", T0 + 5, T0 + 9, T0))
        self.assertEqual((rows[diaper["id"]]["end"], rows[diaper["id"]]["created_by"]), (T0 + 1, "Dad"))  # not a timer
        self.assertEqual((rows[sleep["id"]]["end"], rows[sleep["id"]]["created_by"]), (None, None))       # still running
        appts = call("GET", f"/api/appointments?baby_id={mine['id']}")[2]
        self.assertEqual([(x["uid"], x["title"], x["location"], x["notes"], x["created_by"]) for x in appts],
                         [(a["id"], "Checkup", "Clinic", "bring the red book", "Mum")])
        self.assertEqual([x["uid"] for x in call("GET", f"/api/state?baby_id={mine['id']}")[2]["active"]], [sleep["id"]])

    def test_sending_the_same_batch_again_changes_nothing(self):
        b = self.baby(settings={"bedtime": "19:00"})
        batch = dict(salt=self.SALT, babies=[b], appointments=[self.appt(b)], entries=[
            self.entry(b, type="feed", data={"method": "bottle", "amount": 90}),
            self.entry(b, start=T0 + 1, end=T0 + 1, note="first smile", deleted_at=server.now_ms())])
        self.assertEqual(self.counts(self.send(**batch)), (1, 2, 1, 0, []))
        before = self.everything()
        for _ in range(2):
            self.assertEqual(self.counts(self.send(**batch)), (0, 0, 0, 0, []))
        self.assertEqual(self.everything(), before)
        # and from several phones at the same moment
        b2 = self.baby()
        batch = dict(babies=[b2], entries=[self.entry(b2, start=T0 + i, end=T0 + i) for i in range(20)],
                     appointments=[self.appt(b2)])
        threads = [threading.Thread(target=lambda: self.send(**batch)) for _ in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        here = self.row("babies", b2["id"])["id"]
        self.assertEqual(server.q("SELECT COUNT(*) AS n FROM babies WHERE name=?", (b2["name"],), one=True)["n"], 1)
        self.assertEqual(server.q("SELECT COUNT(*) AS n FROM entries WHERE baby_id=?", (here,), one=True)["n"], 20)
        self.assertEqual(server.q("SELECT COUNT(*) AS n FROM appointments WHERE baby_id=?", (here,), one=True)["n"], 1)

    def test_the_newer_version_of_an_entry_or_appointment_wins(self):
        b = self.baby()
        e = self.entry(b, note="a", updated_at=T0 + 10)
        a = self.appt(b, title="Checkup", updated_at=T0 + 10)
        self.send(babies=[b], entries=[e], appointments=[a])
        # a phone that is behind sends what it still has
        out = self.send(entries=[dict(e, note="old", updated_at=T0 + 5)], appointments=[dict(a, title="Old", updated_at=T0 + 5)])
        self.assertEqual(self.counts(out), (0, 0, 0, 2, []))
        self.assertEqual((self.row("entries", e["id"])["note"], self.row("appointments", a["id"])["title"]), ("a", "Checkup"))
        # one without a time of its last change counts as never changed since it was made
        self.assertEqual(self.send(entries=[dict(e, note="older", updated_at=None)])["kept"], 1)
        out = self.send(entries=[dict(e, type="diaper", start=T0 + 7, end=T0 + 7, data={"kind": "wet"}, note="new",
                                      created_by="Dad", updated_at=T0 + 20, created_at=T0 + 3)],
                        appointments=[dict(a, title="Vaccines", start=T0 + 48 * HOUR, location="Clinic", updated_at=T0 + 20)])
        self.assertEqual(self.counts(out), (0, 1, 1, 0, []))
        got = self.row("entries", e["id"])
        self.assertEqual((got["type"], got["start"], got["end"], got["data"], got["note"], got["created_by"], got["updated_at"]),
                         ("diaper", T0 + 7, T0 + 7, '{"kind": "wet"}', "new", "Dad", T0 + 20))
        self.assertEqual(got["created_at"], T0)  # when it was made never changes
        got = self.row("appointments", a["id"])
        self.assertEqual((got["title"], got["start"], got["location"], got["updated_at"]),
                         ("Vaccines", T0 + 48 * HOUR, "Clinic", T0 + 20))
        # a phone keeps 0 for a time it never had: that is no time, not a mistake
        z = self.entry(b, start=T0 + 30, end=T0 + 30, created_at=0, updated_at=0)
        self.assertEqual(self.counts(self.send(babies=[dict(b, created_at=0, changed=False)], entries=[z])), (0, 1, 0, 0, []))
        self.assertEqual(self.row("entries", z["id"])["created_at"], self.row("entries", z["id"])["updated_at"])
        self.assertGreater(self.row("entries", z["id"])["created_at"], 0)
        self.assertEqual(self.counts(self.send(entries=[z])), (0, 0, 0, 1, []))
        # the same moment: the phone's version is taken
        self.assertEqual(self.send(entries=[dict(e, note="same moment", updated_at=T0 + 20)])["entries"], 1)
        self.assertEqual(self.row("entries", e["id"])["note"], "same moment")
        # changed here since (in Home Assistant): the phone's copy no longer replaces it
        here = self.row("entries", e["id"])["id"]
        self.assertEqual(call("PUT", f"/api/entries/{here}", {"note": "edited here"})[0], 200)
        self.assertEqual(self.send(entries=[dict(e, note="same moment", updated_at=T0 + 20)])["kept"], 1)
        self.assertEqual(self.row("entries", e["id"])["note"], "edited here")

    def test_a_delete_arrives_and_a_restore_brings_the_entry_back(self):
        b = self.baby()
        e = self.entry(b, type="feed", data={"method": "bottle", "amount": 60})
        self.send(babies=[b], entries=[e])
        here = self.row("babies", b["id"])["id"]
        listed = lambda extra="": [r["uid"] for r in call("GET", f"/api/entries?baby_id={here}{extra}")[2]]  # noqa: E731
        self.assertEqual(listed(), [e["id"]])
        gone_at = server.now_ms()
        self.assertEqual(self.send(entries=[dict(e, deleted_at=gone_at, updated_at=T0 + 1)])["entries"], 1)
        self.assertEqual((listed(), listed("&deleted=1")), ([], [e["id"]]))
        self.assertIsNone(call("GET", f"/api/state?baby_id={here}")[2]["last"]["bottle"])
        self.assertEqual(self.send(entries=[dict(e, updated_at=T0 + 2)])["entries"], 1)
        self.assertEqual((listed(), listed("&deleted=1")), ([e["id"]], []))
        self.assertEqual(server.q("SELECT COUNT(*) AS n FROM entries WHERE baby_id=?", (here,), one=True)["n"], 1)

    def test_a_baby_is_only_changed_when_the_phone_says_it_changed(self):
        b = self.baby(birth="2026-03-14", settings={"naps": 2})
        self.send(babies=[b])
        here = self.row("babies", b["id"])["id"]
        call("PUT", f"/api/schedule/{here}", {"bath": "18:00"})
        later = dict(b, name=b["name"] + " Jr", birth=None, settings={"naps": 4}, deleted_at=server.now_ms())
        # sent along so that its entries can be placed: nothing about it is touched
        out = self.send(babies=[dict(later, changed=False)], entries=[self.entry(b)])
        self.assertEqual(self.counts(out), (0, 1, 0, 0, []))
        got = self.row("babies", b["id"])
        self.assertEqual((got["name"], got["birth"], got["settings"], got["deleted_at"]),
                         (b["name"], "2026-03-14", '{"naps": 2, "bath": "18:00"}', None))
        # changed: renamed, and deleted on the phone
        self.assertEqual(self.send(babies=[later])["babies"], 1)
        got = self.row("babies", b["id"])
        self.assertEqual((got["name"], got["birth"], got["settings"], got["deleted_at"], got["created_at"]),
                         (later["name"], None, '{"naps": 4}', later["deleted_at"], T0))
        self.assertIn(here, [d["id"] for d in call("GET", "/api/state")[2]["deleted_babies"]])
        # entries for a deleted baby are still stored, for when it is brought back
        self.assertEqual(self.send(entries=[self.entry(b, start=T0 + 1, end=T0 + 1)])["entries"], 1)
        self.assertEqual(self.send(babies=[dict(later, deleted_at=None)])["babies"], 1)
        self.assertEqual(len(call("GET", f"/api/entries?baby_id={here}")[2]), 2)
        # a baby sent without settings keeps the ones it has
        self.send(babies=[dict(later, deleted_at=None, name="Mirror plain %d" % b["id"], settings=None)])
        self.assertEqual(self.row("babies", b["id"])["settings"], '{"naps": 4}')

    def test_plan_settings_of_the_wrong_shape_are_left_out(self):
        b = self.baby(settings={"bath": "25:99", "bedtime": ["19:30"], "rinse_after": "soon", "rinsed_at": "never",
                                "wake_today": "early", "naps": 3, "feed_interval": "180", "solid_meals": None,
                                "nap_min": 100000, "from_a_newer_app": {"a": [1]}})
        self.assertEqual(self.counts(self.send(babies=[b])), (1, 0, 0, 0, []))
        mine = [x for x in call("GET", "/api/state")[2]["babies"] if x["uid"] == b["id"]][0]
        self.assertEqual(mine["settings"], {"naps": 3, "feed_interval": 180, "from_a_newer_app": {"a": [1]}})
        s = sensors.Sensors(server.q, server.get_prefs, enabled=False)
        json.dumps(s.build(), allow_nan=False)
        # settings that are no object at all, or far too large: the baby is not stored
        for bad in ("naps=3", [1], {"blob": "x" * 30_000}):
            b2 = self.baby(settings=bad)
            out = self.send(babies=[b2], entries=[self.entry(b2)])
            self.assertEqual([(k["kind"], k["id"]) for k in out["skipped"]], [("babies", b2["id"]), ("entries", out["skipped"][1]["id"])])
            self.assertIsNone(self.row("babies", b2["id"]))

    def test_nursing_pumping_and_their_switches_arrive(self):
        b = self.baby(settings={"nursing": False, "pumping": "off"})
        running = self.entry(b, type="nursing", end=None, data={"turns": [{"side": "left", "start": T0, "end": None}]})
        pumped = self.entry(b, type="pumping", data={"left": 60, "right": 75})
        self.assertEqual(self.counts(self.send(babies=[b], entries=[running, pumped])), (1, 2, 0, 0, []))
        self.assertIsNone(self.row("entries", running["id"])["end"])
        self.assertEqual(json.loads(self.row("babies", b["id"])["settings"]), {"nursing": False})

    def test_medicine_limits_arrive_and_bad_ones_are_left_out(self):
        b = self.baby(settings={"med:tylenol": {"hours": 6, "remind": True}, "med:x": {"hours": "soon"}, "med:Y": {"hours": 6}})
        self.send(babies=[b])
        self.assertEqual(json.loads(self.row("babies", b["id"])["settings"]), {"med:tylenol": {"hours": 6, "remind": True}})

    def test_rows_copied_from_here_are_found_by_the_time_they_were_made(self):
        one, two = new_baby("Mirror copied A"), new_baby("Mirror copied B")
        made = lambda table, i: server.q(f"SELECT created_at FROM {table} WHERE id=?", (i,), one=True)["created_at"]  # noqa: E731
        add = lambda **e: call("POST", "/api/entries", {"baby_id": one, "type": "note", "start": T0, **e})[2]  # noqa: E731
        e1, e2, e3 = add(note="one"), add(note="two"), add(note="three")
        appt = lambda title: call("POST", "/api/appointments", {"baby_id": one, "title": title, "start": T0})[2]  # noqa: E731
        a1, a2, a3, a4 = appt("A1"), appt("A2"), appt("A3"), appt("A4")
        count = lambda table: server.q(f"SELECT COUNT(*) AS n FROM {table}", one=True)["n"]  # noqa: E731
        before = (count("babies"), count("entries"), count("appointments"))
        b = {"id": self.copied(one), "name": "Mirror copied A2", "created_at": made("babies", one), "changed": True}
        entry = lambda e, **extra: {"id": self.copied(e["id"]), "baby_id": b["id"], "type": "note", "start": T0, "end": T0,  # noqa: E731
                                    "data": {}, "created_at": e["created_at"], "updated_at": e["updated_at"] + 1, **extra}
        out = self.send(salt=self.SALT, babies=[
            b,
            # this id here now belongs to another baby than the one the phone copied
            {"id": self.copied(two), "name": "Mirror copied C", "created_at": made("babies", two) + 1, "changed": True},
        ], entries=[
            entry(e1, note="one, edited on the phone"),
            entry(e2, note="not the same row", created_at=e2["created_at"] + 1),
        ], appointments=[
            {"id": self.copied(a1["id"]), "baby_id": b["id"], "title": "A1 moved", "start": T0 + HOUR,
             "created_at": a1["created_at"], "updated_at": a1["updated_at"] + 1},
        ], gone_appointments=[
            {"id": self.copied(a2["id"]), "created_at": a2["created_at"]},
            {"id": self.copied(a3["id"]), "created_at": a3["created_at"] + 1},
            self.copied(a4["id"]),  # no time it was made: not enough to remove a row
        ])
        self.assertEqual(self.counts(out), (2, 2, 1, 0, []))
        self.assertEqual((count("babies"), count("entries"), count("appointments")),
                         (before[0] + 1, before[1] + 1, before[2] - 1))
        row = lambda table, i: dict(server.q(f"SELECT * FROM {table} WHERE id=?", (i,), one=True))  # noqa: E731
        self.assertEqual((row("babies", one)["name"], row("babies", one)["uid"]), ("Mirror copied A2", b["id"]))
        self.assertEqual((row("babies", two)["name"], row("babies", two)["uid"]), ("Mirror copied B", None))
        self.assertEqual((row("entries", e1["id"])["note"], row("entries", e1["id"])["uid"]),
                         ("one, edited on the phone", self.copied(e1["id"])))
        self.assertEqual((row("entries", e2["id"])["note"], row("entries", e2["id"])["uid"]), ("two", None))
        self.assertEqual(self.row("entries", self.copied(e2["id"]))["note"], "not the same row")
        self.assertEqual((row("appointments", a1["id"])["title"], row("appointments", a1["id"])["start"]), ("A1 moved", T0 + HOUR))
        left = [r["id"] for r in server.q("SELECT id FROM appointments WHERE baby_id=? ORDER BY id", (one,))]
        self.assertEqual(left, [a1["id"], a3["id"], a4["id"]])
        # without the salt (or with another phone's), an id that happens to fit means nothing
        out = self.send(salt=self.SALT + 1, entries=[entry(e3, note="three, edited")])
        self.assertEqual(self.counts(out), (0, 1, 0, 0, []))
        self.assertEqual((row("entries", e3["id"])["note"], row("entries", e3["id"])["uid"]), ("three", None))
        # the rows found this way are now known by their phone ids, salt or not
        out = self.send(entries=[entry(e1, note="again", updated_at=e1["updated_at"] + 2)])
        self.assertEqual(self.counts(out), (0, 1, 0, 0, []))
        self.assertEqual(row("entries", e1["id"])["note"], "again")

    def test_what_is_already_here_is_taken_over_not_doubled(self):
        name = f"Mirror Twin {self.pid()}"
        here = new_baby(name)
        add = lambda **e: call("POST", "/api/entries", {"baby_id": here, **e})[2]  # noqa: E731
        bottle = add(type="feed", start=T0, data={"method": "bottle", "amount": 120, "contents": "formula"})
        note = add(type="note", start=T0, note="first smile")
        a = call("POST", "/api/appointments", {"baby_id": here, "title": "Checkup", "start": T0 + HOUR})[2]
        b = self.baby(name=name.upper(), changed=False)
        newer = bottle["updated_at"] + 1
        twin = self.entry(b, type="feed", data={"contents": "formula", "amount": 120, "method": "bottle"}, updated_at=newer)
        again = dict(twin, id=self.pid())  # the phone really has two of these
        other_note = self.entry(b, note="rolled over")
        same_note = self.entry(b, note="first smile", updated_at=note["updated_at"] - 1)
        out = self.send(babies=[b], entries=[twin, again, other_note, same_note],
                        appointments=[self.appt(b, title="Checkup", start=T0 + HOUR, updated_at=a["updated_at"] + 1, notes="n")])
        self.assertEqual(self.counts(out), (0, 3, 1, 1, []))
        self.assertEqual(self.row("babies", b["id"])["id"], here)
        self.assertEqual(self.row("babies", b["id"])["name"], name)  # looked up only
        self.assertEqual(self.row("entries", twin["id"])["id"], bottle["id"])
        self.assertEqual(self.row("entries", same_note["id"])["id"], note["id"])
        rows = server.q("SELECT type, note FROM entries WHERE baby_id=? ORDER BY id", (here,))
        self.assertEqual([(r["type"], r["note"]) for r in rows],
                         [("feed", None), ("note", "first smile"), ("feed", None), ("note", "rolled over")])
        self.assertEqual([(r["id"], r["notes"]) for r in call("GET", f"/api/appointments?baby_id={here}")[2]], [(a["id"], "n")])
        # a baby deleted on the phone never takes over one in use here with the same name
        name2 = f"Mirror Twin {self.pid()}"
        live = new_baby(name2)
        gone = self.baby(name=name2, deleted_at=server.now_ms())
        self.assertEqual(self.send(babies=[gone])["babies"], 1)
        self.assertNotEqual(self.row("babies", gone["id"])["id"], live)
        self.assertIsNone(server.q("SELECT deleted_at FROM babies WHERE id=?", (live,), one=True)["deleted_at"])
        # nor does a deleted entry: the second copy of a doubled entry, deleted on the
        # phone, must not delete the copy that was kept here
        kept = call("POST", "/api/entries", {"baby_id": live, "type": "diaper", "start": T0, "data": {"kind": "wet"}})[2]
        b2 = self.baby(name=name2, changed=False)
        double = self.entry(b2, type="diaper", data={"kind": "wet"}, deleted_at=server.now_ms(), updated_at=server.now_ms())
        self.assertEqual(self.send(babies=[b2], entries=[double])["entries"], 1)
        self.assertNotEqual(self.row("entries", double["id"])["id"], kept["id"])
        self.assertEqual([e["id"] for e in call("GET", f"/api/entries?baby_id={live}")[2]], [kept["id"]])

    def test_a_row_that_fails_its_checks_is_skipped_and_the_rest_stored(self):
        b = self.baby()
        good = self.entry(b, type="diaper", data={"kind": "wet"})
        bad = [self.entry(b, type="cake"),
               self.entry(b, type="feed", data={"method": "bottle", "amount": "lots"}),
               self.entry(b, start=T0 // 1000),
               self.entry(b, end=T0 - 1),
               self.entry(b, created_by=["Mum"]),
               self.entry(b, updated_at="yesterday"),
               self.entry(b, deleted_at=5)]
        stray = self.entry({"id": self.pid()})
        odd = self.baby(name="  ")
        bad_appt = [self.appt(b, title=""), self.appt(b, start="soon"), self.appt(odd)]
        out = self.send(babies=[b, odd, "a baby", dict(self.baby(), id=0)],
                        entries=[bad[0], good, *bad[1:], stray, 5, dict(good, id="7"), dict(good, id=2 ** 53), dict(good, id=1.5),
                                 dict(self.entry(b), baby_id="x")],
                        appointments=[self.appt(b), *bad_appt])
        self.assertEqual(self.counts(out)[:4], (1, 1, 1, 0))
        self.assertEqual([(k["kind"], k["id"]) for k in out["skipped"] if k["kind"] == "babies"],
                         [("babies", None), ("babies", None), ("babies", odd["id"])])
        errors = {k["id"]: k["error"] for k in out["skipped"] if k["id"]}
        self.assertEqual([errors[e["id"]] for e in bad], [
            "invalid type", "amount must be a number between 0 and 5000", "start must be a time in milliseconds",
            "end is before start", "created_by must be text", "updated_at must be an integer",
            "deleted_at must be a time in milliseconds"])
        self.assertEqual((errors[stray["id"]], errors[odd["id"]]), ("unknown baby", "name is required"))
        self.assertEqual([errors[a["id"]] for a in bad_appt],
                         ["title is required", "start must be an integer", "unknown baby"])
        self.assertEqual(len([k for k in out["skipped"] if k["kind"] == "entries"]), len(bad) + 6)
        self.assertEqual(len([k for k in out["skipped"] if k["kind"] == "entries" and k["id"] is None]), 4)
        here = self.row("babies", b["id"])["id"]
        self.assertEqual([r["uid"] for r in call("GET", f"/api/entries?baby_id={here}")[2]], [good["id"]])
        self.assertEqual(len(call("GET", f"/api/appointments?baby_id={here}")[2]), 1)

    def test_text_the_database_cannot_hold_costs_only_its_own_row(self):
        b = self.baby()
        good, broken = self.entry(b, note="fine"), self.entry(b, start=T0 + 1, end=T0 + 1)
        a = self.appt(b)
        body = json.dumps({"babies": [b], "entries": [dict(broken, note="HALF"), good],
                           "appointments": [dict(a, title="HALF"), self.appt(b, title="Dentist")]})
        # half of an emoji, as a note cut off in the middle of one arrives
        status, _, out = call("POST", "/api/mirror", raw=body.replace("HALF", "half \\ud83d").encode())
        self.assertEqual((status, self.counts(out)[:4]), (200, (1, 1, 1, 0)))
        self.assertEqual(out["skipped"], [{"kind": "entries", "id": broken["id"], "error": "could not be stored"},
                                          {"kind": "appointments", "id": a["id"], "error": "could not be stored"}])
        self.assertEqual(self.row("entries", good["id"])["note"], "fine")
        self.assertIsNone(self.row("entries", broken["id"]))
        # nothing of such a row stays behind, not even its tie to a row that was already here
        here = self.row("babies", b["id"])["id"]
        twin = call("POST", "/api/entries", {"baby_id": here, "type": "bath", "start": T0 + 2})[2]
        body = json.dumps({"entries": [self.entry(b, type="bath", start=T0 + 2, end=T0 + 2, created_by="HALF",
                                                  updated_at=twin["updated_at"] + 1)]})
        status, _, out = call("POST", "/api/mirror", raw=body.replace("HALF", "half \\ud83d").encode())
        self.assertEqual((status, self.counts(out)[:4], len(out["skipped"])), (200, (0, 0, 0, 0), 1))
        after = server.q("SELECT uid, created_by, updated_at FROM entries WHERE id=?", (twin["id"],), one=True)
        self.assertEqual(tuple(after), (None, twin["created_by"], twin["updated_at"]))

    def test_an_appointment_deleted_on_a_phone_is_removed(self):
        b = self.baby()
        keep, drop = self.appt(b, title="Keep"), self.appt(b, title="Drop")
        self.send(babies=[b], appointments=[keep, drop])
        out = self.send(gone_appointments=[drop["id"], self.pid()])  # one never sent here is nothing to remove
        self.assertEqual(self.counts(out), (0, 0, 0, 0, []))
        self.assertIsNone(self.row("appointments", drop["id"]))
        self.assertEqual(self.row("appointments", keep["id"])["title"], "Keep")
        self.assertEqual(self.counts(self.send(gone_appointments=[drop["id"]])), (0, 0, 0, 0, []))
        # sent and deleted in one batch: gone
        both = self.appt(b, title="Both")
        self.send(appointments=[both], gone_appointments=[both["id"]])
        self.assertIsNone(self.row("appointments", both["id"]))

    def test_household_settings_and_foods_arrive_and_bad_ones_are_skipped(self):
        was = server.get_prefs()
        self.addCleanup(server.x, "DELETE FROM settings WHERE key='foods'")
        self.addCleanup(call, "PUT", "/api/prefs", {"volume": was["volume"], "pet_name": was.get("pet_name", ""),
                                                   "formula_kcal_oz": was["formula_kcal_oz"]})
        other = "ml" if was["volume"] == "oz" else "oz"
        foods = [{"id": "m1", "name": "Mango\n", "unit": "tbsp", "kcal": "10"}]
        out = self.send(prefs={"volume": other, "pet_name": "Rex", "formula_kcal_oz": 22}, foods=foods)
        self.assertEqual(self.counts(out), (0, 0, 0, 0, []))
        state = call("GET", "/api/state")[2]
        self.assertEqual((state["prefs"]["volume"], state["prefs"]["pet_name"], state["prefs"]["formula_kcal_oz"]),
                         (other, "Rex", 22))
        self.assertEqual(state["prefs"]["weight"], was["weight"])  # what wasn't sent stays
        self.assertEqual(state["foods"], [{"id": "m1", "name": "Mango", "unit": "tbsp", "kcal": 10}])
        # the same checks as the Settings screen; one failing takes nothing else with it
        b = self.baby()
        out = self.send(babies=[b], prefs={"volume": was["volume"], "formula_kcal_oz": 99}, foods=[{"name": "x", "unit": "tbsp"}])
        self.assertEqual(self.counts(out)[:4], (1, 0, 0, 0))
        self.assertEqual(out["skipped"], [{"kind": "foods", "id": None, "error": "x: calories must be a number"},
                                          {"kind": "prefs", "id": None, "error": "formula_kcal_oz should be between 5 and 40"}])
        for prefs, foods in (("ml", "all of them"), ([1], {"name": "x"})):
            self.assertEqual([k["kind"] for k in self.send(prefs=prefs, foods=foods)["skipped"]], ["foods", "prefs"])
        state = call("GET", "/api/state")[2]
        self.assertEqual((state["prefs"]["volume"], state["prefs"]["formula_kcal_oz"], len(state["foods"])), (other, 22, 1))
        self.assertEqual(call("PUT", "/api/prefs", {"formula_kcal_oz": 99})[0], 400)
        self.assertEqual(call("PUT", "/api/foods", {"foods": [{"name": "x", "unit": "tbsp"}]})[0], 400)

    def test_limits_and_malformed_batches(self):
        b = self.baby()
        for bad in ({"entries": {}}, {"babies": "all"}, {"appointments": 5}, {"gone_appointments": {"id": 1}},
                    {"babies": [{}] * 51}, {"entries": [{}] * 1001}, {"appointments": [{}] * 1001},
                    {"gone_appointments": [1] * 1001},
                    {"gone_appointments": [0]}, {"gone_appointments": [2 ** 53]}, {"gone_appointments": ["5"]},
                    {"gone_appointments": [1.5]}, {"gone_appointments": [True]}, {"gone_appointments": [None]},
                    {"gone_appointments": [{"id": 5, "created_at": "then"}]}, {"gone_appointments": [{"created_at": T0}]},
                    {"salt": 0}, {"salt": 2 ** 20}, {"salt": "7"}, {"salt": 1.5}, {"salt": True}):
            status, _, out = call("POST", "/api/mirror", {"babies": [b], **bad})
            self.assertEqual(status, 400, bad if len(str(bad)) < 80 else list(bad))
            self.assertIn("error", out)
        self.assertIsNone(self.row("babies", b["id"]))  # a refused batch stores nothing
        self.assertEqual(call("POST", "/api/mirror", raw=b"[1]")[0], 400)
        self.assertEqual(call("POST", "/api/mirror", raw=b"{not json")[0], 400)
        self.assertEqual(call("POST", "/api/mirror", raw=b" " * 4_000_001)[0], 413)
        self.assertEqual(call("GET", "/api/mirror")[0], 404)
        # as much as is allowed goes through (larger than other requests may be)
        out = self.send(babies=[{}] * 50, entries=[{}] * 1000, appointments=[{}] * 1000,
                        gone_appointments=[1] * 1000, salt=2 ** 20 - 1)
        self.assertEqual((self.counts(out)[:4], len(out["skipped"])), ((0, 0, 0, 0), 2050))
        status, _, out = call("POST", "/api/mirror", raw=b'{"entries": []' + b" " * 2_000_000 + b"}")
        self.assertEqual((status, out["ok"]), (200, True))
        self.assertEqual(self.counts(self.send()), (0, 0, 0, 0, []))
        self.assertEqual(self.counts(self.send(babies=None, entries=None, prefs=None, foods=None, salt=None)), (0, 0, 0, 0, []))

    def test_a_batch_is_stored_whole_or_not_at_all(self):
        b = self.baby()
        batch = dict(babies=[b], entries=[self.entry(b)], appointments=[self.appt(b)], prefs={"pet_name": "Rex"})
        before = self.everything()
        real = server.merge_prefs
        server.merge_prefs = lambda *a: 1 / 0  # something goes wrong after the rows went in
        try:
            status, _, out = call("POST", "/api/mirror", batch)
        finally:
            server.merge_prefs = real
        self.assertEqual((status, out), (500, {"error": "internal error"}))
        self.assertEqual(self.everything(), before)
        self.assertEqual(call("GET", "/api/health")[0], 200)
        self.addCleanup(call, "PUT", "/api/prefs", {"pet_name": server.get_prefs().get("pet_name", "")})
        self.assertEqual(self.counts(self.send(**batch)), (1, 1, 1, 0, []))  # and the phone's next try goes in

    def test_an_older_database_gets_the_new_column_and_rows_are_found_by_it(self):
        for table in ("babies", "entries", "appointments"):
            self.assertIn("uid", [r[1] for r in server._db.execute(f"PRAGMA table_info({table})")])
            plan = " ".join(r[3] for r in server._db.execute(f"EXPLAIN QUERY PLAN SELECT * FROM {table} WHERE uid=?", (1,)))
            self.assertIn(f"ux_{table}_uid", plan)
        # rows made here have none, and any number of them can be without
        one, two = new_baby("Mirror none A"), new_baby("Mirror none B")
        self.assertEqual([x["uid"] for x in call("GET", "/api/state")[2]["babies"] if x["id"] in (one, two)], [None, None])
        with self.assertRaises(server.sqlite3.IntegrityError):
            b = self.baby()
            self.send(babies=[b])
            server.x("UPDATE babies SET uid=? WHERE id=?", (b["id"], one))

    @unittest.skipUnless(shutil.which("openssl"), "needs the openssl command for a test certificate")
    def test_a_paired_phone_sends_its_log_under_the_names_on_the_rows(self):
        direct.GUARD.fails.clear()
        direct.GUARD.blocked.clear()
        b = self.baby()
        e = self.entry(b, created_by="Grandma")
        self.assertEqual(call("POST", "/api/mirror", {"babies": [b], "entries": [e]}, tls=True)[0], 401)
        direct.GUARD.fails.clear()
        auth = {"Authorization": "Bearer " + pair("Phone for mirror test")["token"]}
        status, _, out = call("POST", "/api/mirror", {"babies": [b], "entries": [e]}, headers=auth, tls=True)
        self.assertEqual((status, self.counts(out)), (200, (1, 1, 0, 0, [])))
        self.assertEqual(self.row("entries", e["id"])["created_by"], "Grandma")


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
                return [e for e in rows_ if (e["start"] >= args[1] or e["end"] is None or e["end"] >= args[4])
                        and (e["type"] == "sleep" or "type='sleep'" not in sql)]
            return sorted(rows_, key=lambda e: -e["start"])[:1]

        s = sensors.Sensors(query, lambda: {"volume": "oz"}, enabled=False)
        s.tz = zone
        return s.build(int(now.replace(tzinfo=zone).timestamp() * 1000)), zone

    @staticmethod
    def at(zone, *ymdhm):
        return int(datetime(*ymdhm, tzinfo=zone).timestamp() * 1000)

    def test_last_night_counts_from_bedtime_on(self):
        from zoneinfo import ZoneInfo
        z = ZoneInfo("America/New_York")
        rows = [dict(type="sleep", start=self.at(z, 2026, 12, 1, 22, 0), end=self.at(z, 2026, 12, 2, 6, 30), data="{}"),
                dict(type="feed", start=self.at(z, 2026, 12, 1, 23, 50), end=self.at(z, 2026, 12, 1, 23, 50),
                     data='{"method": "bottle", "amount": 120}'),
                dict(type="feed", start=self.at(z, 2026, 12, 2, 0, 10), end=self.at(z, 2026, 12, 2, 0, 10),
                     data='{"method": "bottle", "amount": 90}')]
        out, _ = self.build(rows, datetime(2026, 12, 2, 9, 0))
        self.assertEqual(out["sensor.mia_sleep_today"][0], 8.5)
        self.assertEqual(out["sensor.mia_feeds_today"][0], 1)

    def test_the_night_the_clocks_go_forward_is_an_hour_shorter(self):
        from zoneinfo import ZoneInfo
        z = ZoneInfo("America/New_York")  # 8 March 2026: 02:00 becomes 03:00
        rows = [dict(type="sleep", start=self.at(z, 2026, 3, 7, 22, 0), end=self.at(z, 2026, 3, 8, 7, 0), data="{}")]
        out, _ = self.build(rows, datetime(2026, 3, 8, 12, 0))
        self.assertEqual(out["sensor.mia_sleep_today"][0], 8.0)   # 22:00 to 7:00 is eight real hours

    def test_the_night_the_clocks_go_back_is_an_hour_longer(self):
        from zoneinfo import ZoneInfo
        z = ZoneInfo("America/New_York")  # 1 November 2026: 02:00 happens twice
        rows = [dict(type="sleep", start=self.at(z, 2026, 10, 31, 22, 0), end=self.at(z, 2026, 11, 1, 7, 0), data="{}")]
        out, _ = self.build(rows, datetime(2026, 11, 1, 12, 0))
        self.assertEqual(out["sensor.mia_sleep_today"][0], 10.0)

    def test_which_day_a_sleep_counts_for(self):
        from zoneinfo import ZoneInfo
        z = ZoneInfo("America/New_York")
        d = lambda day, h, m=0: self.at(z, 2026, 12, day, h, m)
        def hours(now, *sleeps):
            rows = [dict(type="sleep", start=a, end=b, data=json.dumps({"wakes": w[0]} if w else {})) for a, b, *w in sleeps]
            return self.build(rows, datetime(2026, 12, *now))[0]["sensor.mia_sleep_today"][0]
        # a night in two parts, the first over before midnight; a nap; and this evening's, which is tomorrow's
        day = [(d(1, 19, 30), d(1, 21)), (d(1, 21, 30), d(2, 6)), (d(2, 13), d(2, 14)), (d(2, 19), None)]
        self.assertEqual(hours((2, 22), *day), 1.5 + 8.5 + 1)
        self.assertEqual(hours((3, 1), *day), 6)
        self.assertEqual(hours((1, 23), *day[:1]), 0)
        # a bit before 7: tomorrow's only once it runs past midnight
        self.assertEqual(hours((1, 23), (d(1, 18, 30), None)), 4.5)
        self.assertEqual(hours((2, 1), (d(1, 18, 30), None)), 6.5)
        self.assertEqual(hours((2, 1), (d(1, 18, 30), d(1, 23, 30))), 0)
        # begun in the small hours: that day's; a timer forgotten since the afternoon is split at midnight
        self.assertEqual(hours((2, 9), (d(2, 2), d(2, 6))), 4)
        self.assertEqual(hours((2, 9), (d(1, 14), d(2, 6))), 6)
        # a wake before midnight is left out as well
        self.assertEqual(hours((2, 9), (d(1, 20), d(2, 6), [{"start": d(1, 22), "end": d(1, 23)}])), 9)

    def nursing_day(self, settings="{}", running=False):
        from zoneinfo import ZoneInfo
        z = ZoneInfo("America/New_York")
        t = self.at(z, 2026, 12, 2, 8, 0)
        m = 60000
        turns = [{"side": "left", "start": t, "end": t + 10 * m}, {"side": "right", "start": t + 12 * m, "end": t + 20 * m}]
        rows = [dict(type="feed", start=t - HOUR, end=t - HOUR, data='{"method": "bottle", "amount": 120, "contents": "formula"}'),
                dict(type="nursing", start=t, end=t + 20 * m, data=json.dumps({"turns": turns})),
                dict(type="pumping", start=t + 30 * m, end=t + 30 * m, data='{"left": 59.147, "right": 29.5735}'),
                dict(type="pumping", start=t + 40 * m, end=t + 40 * m, data='{"amount": 29.5735}')]
        if running:
            rows.append(dict(type="nursing", start=t + HOUR - 5 * m, end=None,
                             data=json.dumps({"turns": [{"side": "left", "start": t + HOUR - 5 * m, "end": None}]})))
        return self.build(rows, datetime(2026, 12, 2, 9, 0), settings=settings)[0]

    def test_nursing_counts_as_a_feed_and_pumping_does_not(self):
        out = self.nursing_day()
        state, a = out["sensor.mia_feeds_today"]
        self.assertEqual((state, a["bottles"], a["nursing"]), (2, 1, 1))
        a = out["sensor.mia_last_feed"][1]
        self.assertEqual((a["type"], a["minutes"], a["left_minutes"], a["right_minutes"], a["last_side"], a["in_progress"]),
                         ("nursing", 18, 10, 8, "right", False))
        state, a = out["sensor.mia_nursing_today"]
        self.assertEqual((state, a["times"], a["left"], a["right"], a["last_side"]), (18, 1, 10, 8, "right"))
        state, a = out["sensor.mia_pumped_today"]
        self.assertEqual((state, a["times"], a["left"], a["right"]), (4, 2, 2, 1))
        json.dumps(out, allow_nan=False)

    def test_a_nursing_that_is_going_on_is_the_last_feed(self):
        out = self.nursing_day(running=True)
        a = out["sensor.mia_last_feed"][1]
        self.assertEqual((a["minutes"], a["last_side"], a["in_progress"]), (5, "left", True))
        self.assertEqual(out["sensor.mia_nursing_today"][0], 23)

    def test_a_day_with_nursing_has_no_calorie_target(self):
        a = self.nursing_day()["sensor.mia_calories_today"][1]
        self.assertEqual((a["target"], a["percent_of_target"]), (None, None))
        self.assertIn("nursing", a["note"])

    def test_the_two_sensors_go_when_switched_off_unless_there_is_something_today(self):
        off = '{"nursing": false, "pumping": false}'
        self.assertIn("sensor.mia_nursing_today", self.nursing_day(settings=off))
        out = self.build([], datetime(2026, 12, 2, 9, 0), settings=off)[0]
        self.assertFalse({"sensor.mia_nursing_today", "sensor.mia_pumped_today"} & set(out))
        self.assertIn("sensor.mia_nursing_today", self.build([], datetime(2026, 12, 2, 9, 0))[0])

    def test_two_sides_left_open_by_two_phones_are_not_counted_twice(self):
        turns = {"turns": [{"side": "right", "start": 1000 + T0}, {"side": "left", "start": T0}, 5, {"side": "left"}]}
        self.assertEqual(sensors.nursed_ms(T0, T0 + 5000, turns), 5000)
        self.assertEqual(sensors.nursed_ms(T0, T0 + 5000, turns, "left"), 1000)
        self.assertEqual(sensors.last_side(T0, T0 + 5000, turns), "right")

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
                dict(type="nursing", start=t, end=None, data='{"turns": [{"start": "x"}, 5, {"start": %d, "end": [], "side": {}}]}' % t),
                dict(type="nursing", start=t, end=t, data='{"turns": 7}'), dict(type="pumping", start=t, end=t, data='{"left": "a", "amount": []}'),
                dict(type="diaper", start=t, end=t, data='{"kind": ["wet"]}')]
        out, _ = self.build(rows, datetime(2026, 12, 2, 9, 0),
                            settings='{"bath": "25:99", "rinse_after": "soon", "rinsed_at": "never"}')
        self.assertEqual(out["sensor.mia_feeds_today"][0], 7)
        self.assertEqual(out["sensor.mia_bottle_today"][0], 0)
        self.assertEqual(out["binary_sensor.mia_sleeping"][0], "on")
        json.dumps({k: v for k, v in out.items()}, allow_nan=False)  # everything can be sent to Home Assistant


if __name__ == "__main__":
    unittest.main()
