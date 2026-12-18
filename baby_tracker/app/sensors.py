"""Publishes Baby Tracker data to Home Assistant as sensor entities.

Uses the Supervisor's proxy to the Home Assistant Core REST API
(POST /core/api/states/<entity_id>). States set this way are not stored by
Home Assistant across restarts, so they are re-published every minute (which
also keeps the "minutes since" sensors current) and right after every change.
"""
import json
import os
import re
import threading
import time
import urllib.request
from datetime import datetime, timedelta, timezone

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None

SUPERVISOR_URL = os.environ.get("SUPERVISOR_URL", "http://supervisor")
TOKEN = os.environ.get("SUPERVISOR_TOKEN")
INTERVAL = 60
# Talk to the Supervisor directly, never through an HTTP(S)_PROXY from the environment.
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
ML_PER_OZ = 29.5735


def slugify(name, fallback):
    s = re.sub(r"[^a-z0-9]+", "_", (name or "").lower()).strip("_")
    return s or fallback


def iso(ms, tz):
    return datetime.fromtimestamp(ms / 1000, tz).isoformat(timespec="seconds") if ms else None


class Sensors:
    def __init__(self, query, get_prefs, enabled=True):
        self.query = query
        self.get_prefs = get_prefs
        self.enabled = enabled and bool(TOKEN)
        self.tz = timezone.utc
        self._wake = threading.Event()
        self._known = set()

    # ---------------------------------------------------------------- plumbing
    def start(self):
        if not self.enabled:
            reason = "disabled in add-on options" if TOKEN else "not running under Home Assistant"
            print(f"Home Assistant sensors: off ({reason})", flush=True)
            return
        threading.Thread(target=self._loop, daemon=True).start()

    def poke(self):
        """Ask for an immediate update (called after every change)."""
        if self.enabled:
            self._wake.set()

    def _request(self, method, path, body=None):
        req = urllib.request.Request(
            SUPERVISOR_URL + path, method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
        with _opener.open(req, timeout=10) as r:
            return json.loads(r.read() or b"null")

    def _load_timezone(self):
        try:
            name = self._request("GET", "/core/api/config").get("time_zone")
            if name and ZoneInfo:
                self.tz = ZoneInfo(name)
        except Exception as e:  # keep UTC, try again next round
            print(f"Home Assistant sensors: could not read time zone ({e})", flush=True)
            return False
        return True

    def _loop(self):
        print("Home Assistant sensors: on", flush=True)
        have_tz = False
        failures = 0
        while True:
            try:
                have_tz = have_tz or self._load_timezone()
                self.publish()
                failures = 0
            except Exception as e:
                failures += 1
                if failures in (1, 10) or failures % 60 == 0:
                    print(f"Home Assistant sensors: update failed ({e})", flush=True)
            self._wake.wait(INTERVAL)
            self._wake.clear()
            time.sleep(0.3)  # let bursts of changes settle

    def _set(self, entity_id, state, attrs):
        self._request("POST", f"/core/api/states/{entity_id}",
                      {"state": "unknown" if state is None else state, "attributes": attrs})
        self._known.add(entity_id)

    # ---------------------------------------------------------------- content
    def build(self, now_ms=None):
        """Return {entity_id: (state, attributes)} for every baby."""
        now_ms = now_ms or int(time.time() * 1000)
        prefs = self.get_prefs()
        oz = prefs.get("volume") == "oz"
        unit = "oz" if oz else "mL"
        vol = lambda ml: None if ml is None else (round(ml / ML_PER_OZ, 1) if oz else round(ml))
        local_now = datetime.fromtimestamp(now_ms / 1000, self.tz)
        midnight = int(local_now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)

        out = {}
        for b in self.query("SELECT * FROM babies ORDER BY id"):
            slug = slugify(b["name"], f"baby_{b['id']}")
            name = b["name"]
            base = {"baby": name}

            def last(type_):
                r = self.query("SELECT * FROM entries WHERE baby_id=? AND type=? AND end IS NOT NULL "
                               "ORDER BY start DESC LIMIT 1", (b["id"], type_))
                if not r:
                    return None
                d = dict(r[0])
                d["data"] = json.loads(d["data"] or "{}")
                return d

            mins = lambda ms: None if ms is None else max(0, int((now_ms - ms) // 60000))

            # last feed
            f = last("feed")
            fa = dict(base, friendly_name=f"{name} last feed", device_class="timestamp", icon="mdi:baby-bottle-outline")
            if f:
                fa.update(type=f["data"].get("method"), logged_by=f["created_by"] or None)
                if f["data"].get("method") == "bottle":
                    fa.update(amount=vol(f["data"].get("amount")), unit=unit, contents=f["data"].get("contents"))
                elif f["data"].get("food"):
                    fa["food"] = f["data"]["food"]
            out[f"sensor.{slug}_last_feed"] = (iso(f and f["start"], self.tz), fa)
            out[f"sensor.{slug}_minutes_since_feed"] = (mins(f and f["start"]), dict(
                base, friendly_name=f"{name} minutes since feed", unit_of_measurement="min",
                state_class="measurement", icon="mdi:timer-sand"))

            # last diaper
            d = last("diaper")
            da = dict(base, friendly_name=f"{name} last diaper", device_class="timestamp", icon="mdi:human-baby-changing-table")
            if d:
                da.update(kind=d["data"].get("kind"), color=d["data"].get("color"), logged_by=d["created_by"] or None)
            out[f"sensor.{slug}_last_diaper"] = (iso(d and d["start"], self.tz), da)
            out[f"sensor.{slug}_minutes_since_diaper"] = (mins(d and d["start"]), dict(
                base, friendly_name=f"{name} minutes since diaper", unit_of_measurement="min",
                state_class="measurement", icon="mdi:timer-sand"))

            # sleep
            asleep = self.query("SELECT start FROM entries WHERE baby_id=? AND type='sleep' AND end IS NULL "
                                "ORDER BY start DESC LIMIT 1", (b["id"],))
            s = last("sleep")
            sa = dict(base, friendly_name=f"{name} sleeping", icon="mdi:sleep" if asleep else "mdi:emoticon-happy-outline")
            if asleep:
                sa["since"] = iso(asleep[0]["start"], self.tz)
            if s:
                sa["last_woke"] = iso(s["end"], self.tz)
            out[f"binary_sensor.{slug}_sleeping"] = ("on" if asleep else "off", sa)
            out[f"sensor.{slug}_minutes_awake"] = (0 if asleep else mins(s and s["end"]), dict(
                base, friendly_name=f"{name} minutes awake", unit_of_measurement="min",
                state_class="measurement", icon="mdi:eye-outline"))

            # today totals
            today = [dict(r) for r in self.query(
                "SELECT * FROM entries WHERE baby_id=? AND (start>=? OR end IS NULL OR end>=?)",
                (b["id"], midnight, midnight))]
            for r in today:
                r["data"] = json.loads(r["data"] or "{}")
            started = [r for r in today if r["start"] >= midnight]
            feeds = [r for r in started if r["type"] == "feed"]
            bottle_ml = sum(float(r["data"].get("amount") or 0) for r in feeds if r["data"].get("method") == "bottle")
            diapers = [r for r in started if r["type"] == "diaper"]
            sleep_ms = sum(max(0, min(r["end"] or now_ms, now_ms) - max(r["start"], midnight))
                           for r in today if r["type"] == "sleep")
            out[f"sensor.{slug}_feeds_today"] = (len(feeds), dict(
                base, friendly_name=f"{name} feeds today", unit_of_measurement="feeds",
                state_class="measurement", icon="mdi:baby-bottle-outline",
                bottles=sum(1 for r in feeds if r["data"].get("method") == "bottle"),
                solids=sum(1 for r in feeds if r["data"].get("method") == "solids")))
            out[f"sensor.{slug}_bottle_today"] = (vol(bottle_ml), dict(
                base, friendly_name=f"{name} bottle today", unit_of_measurement=unit,
                state_class="measurement", icon="mdi:cup-water"))
            out[f"sensor.{slug}_diapers_today"] = (len(diapers), dict(
                base, friendly_name=f"{name} diapers today", unit_of_measurement="diapers",
                state_class="measurement", icon="mdi:human-baby-changing-table",
                wet=sum(1 for r in diapers if r["data"].get("kind") in ("wet", "mixed")),
                dirty=sum(1 for r in diapers if r["data"].get("kind") in ("dirty", "mixed"))))
            out[f"sensor.{slug}_sleep_today"] = (round(sleep_ms / 3600000, 1), dict(
                base, friendly_name=f"{name} sleep today", unit_of_measurement="h",
                state_class="measurement", icon="mdi:sleep"))
        return out

    def publish(self):
        built = self.build()
        for entity_id, (state, attrs) in built.items():
            self._set(entity_id, state, attrs)
        # a baby was deleted or renamed: mark its old entities unavailable
        for gone in self._known - set(built):
            self._set(gone, "unavailable", {"friendly_name": gone.split(".", 1)[1].replace("_", " ")})
            self._known.discard(gone)
