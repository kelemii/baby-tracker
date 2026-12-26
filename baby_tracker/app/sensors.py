"""Publishes Baby Tracker data to Home Assistant as sensor entities.

Uses the Supervisor's proxy to the Home Assistant Core REST API
(POST /core/api/states/<entity_id>). States set this way are not stored by
Home Assistant across restarts, so they are re-published every minute (which
also keeps the "minutes since" sensors current) and right after every change.
"""
import json
import math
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
RINSE_AFTER_MIN = 75  # default minutes after a bottle before the rinse reminder
# Talk to the Supervisor directly, never through an HTTP(S)_PROXY from the environment.
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
ML_PER_OZ = 29.5735


def slugify(name, fallback):
    s = re.sub(r"[^a-z0-9]+", "_", (name or "").lower()).strip("_")
    return s or fallback


def age_months(birth, today):
    """Completed months between a YYYY-MM-DD birth date and a date."""
    try:
        y, m, d = (int(x) for x in birth.split("-"))
    except (AttributeError, ValueError):
        return None
    months = (today.year - y) * 12 + today.month - m - (1 if today.day < d else 0)
    return max(0, months)


def kcal_target(weight_g, months):
    """Estimated energy requirement (US Institute of Medicine, 2005) for ages under 3."""
    if weight_g is None or months is None or months >= 36:
        return None
    extra = 175 if months < 3 else 56 if months < 6 else 22 if months < 12 else 20
    return round(89 * weight_g / 1000 - 100 + extra)


# One odd entry (an amount stored as text, say) must not stop every sensor from
# updating, so stored values are read through these.
def num(v, default=0.0):
    """A finite number from a stored value, else `default`."""
    if isinstance(v, bool):
        return default
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    return f if math.isfinite(f) else default


def loads(text):
    """An entry's details (or a baby's settings) as a dict, {} if unreadable."""
    try:
        v = json.loads(text or "{}", parse_constant=lambda _: None)
    except (ValueError, TypeError, RecursionError):
        return {}
    return v if isinstance(v, dict) else {}


def entry_kcal(data, prefs):
    if data.get("method") == "bottle":
        f = num(prefs.get("formula_kcal_oz"), 20) or 20
        b = num(prefs.get("breastmilk_kcal_oz"), 20) or 20
        per = b if data.get("contents") == "breastmilk" else (f + b) / 2 if data.get("contents") == "mixed" else f
        return num(data.get("amount")) / ML_PER_OZ * per
    return num(data.get("kcal"))


def wakes_of(data):
    """Night wakes inside a sleep: [{start, end}] with end None while awake now."""
    w = data.get("wakes") if isinstance(data, dict) else None
    ok = [x for x in (w if isinstance(w, list) else [])
          if isinstance(x, dict) and num(x.get("start"), None) and (x.get("end") is None or num(x["end"], None))]
    return sorted(ok, key=lambda x: x["start"])


def sleep_from(start, end, midnight, tz):
    """From when a sleep counts for the day that begins at `midnight` (local), or None.

    A night counts whole for the day it ends in, from bedtime on, and not for the
    evening it began: a sleep that starts at 7 PM or later, or from 5 PM if it runs
    past midnight. static/sleep.js has the same rule for the screens: keep them in step."""
    began = datetime.fromtimestamp(start / 1000, tz)
    next_day = (began.replace(tzinfo=None) + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0, tzinfo=tz)
    if tz is None:
        next_day = next_day.astimezone()
    next_ms = int(next_day.timestamp() * 1000)
    night = began.hour >= 19 or (began.hour >= 17 and end > next_ms)
    if night and next_ms == midnight:
        return start
    if (night and next_ms > midnight) or end <= midnight:
        return None
    return midnight


def asleep_ms(start, end, data, from_ms, to_ms):
    """Actual sleep of one entry inside [from_ms, to_ms): the span minus its wakes."""
    def overlap(a, b):
        return max(0, min(b, to_ms) - max(a, from_ms))
    total = overlap(start, end)
    for w in wakes_of(data):
        total -= overlap(max(start, w["start"]), min(end, w.get("end") or end))
    return max(0, total)


def turns_of(start, end, data):
    """A nursing's turns as [(side, start, end)], in order. A side still in use ends
    at `end`, and no turn runs into the next one (two phones may have added both)."""
    t = data.get("turns") if isinstance(data, dict) else None
    ok = sorted((x for x in (t if isinstance(t, list) else [])
                 if isinstance(x, dict) and num(x.get("start"), None) and (x.get("end") is None or num(x["end"], None))),
                key=lambda x: num(x["start"]))
    out = []
    for i, x in enumerate(ok):
        a = max(start, num(x["start"]))
        b = min(end, end if x.get("end") is None else num(x["end"]))
        if i + 1 < len(ok):
            b = min(b, num(ok[i + 1]["start"]))
        out.append((x.get("side"), a, max(a, b)))
    return out


def nursed_ms(start, end, data, side=None):
    """Time spent nursing (pauses left out), in all or on one side. Without turns
    the sides weren't noted, and the whole length counts."""
    turns = turns_of(start, end, data)
    if not turns:
        return max(0, end - start) if side is None else 0
    return sum(b - a for s, a, b in turns if side is None or s == side)


def last_side(start, end, data):
    sides = [s for s, _, _ in turns_of(start, end, data) if s in ("left", "right")]
    return sides[-1] if sides else None


def pumped_ml(data):
    """What was pumped: both sides together, or the total if they weren't measured."""
    if data.get("left") is None and data.get("right") is None:
        return num(data.get("amount"))
    return num(data.get("left")) + num(data.get("right"))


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
            self._wake.wait(INTERVAL - time.time() % INTERVAL + 0.5)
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
        yesterday = midnight - 25 * 3600000  # (a day can have 25 hours)

        out = {}
        for b in self.query("SELECT * FROM babies WHERE deleted_at IS NULL ORDER BY id"):
            slug = slugify(b["name"], f"baby_{b['id']}")
            name = b["name"]
            base = {"baby": name}

            def last(type_):
                r = self.query("SELECT * FROM entries WHERE baby_id=? AND type=? AND end IS NOT NULL "
                               "AND deleted_at IS NULL ORDER BY start DESC LIMIT 1", (b["id"], type_))
                if not r:
                    return None
                d = dict(r[0])
                d["data"] = loads(d["data"])
                return d

            mins = lambda ms: None if ms is None else max(0, int((now_ms - ms) // 60000))

            # today: what started today, or started earlier and was still running at midnight.
            # Three lookups instead of one "a OR b OR c" that reads every entry of the baby.
            today = [dict(r) for r in self.query(
                "SELECT * FROM entries WHERE id IN ("
                "SELECT id FROM entries WHERE baby_id=? AND start>=? "
                "UNION SELECT id FROM entries WHERE baby_id=? AND end IS NULL "
                "UNION SELECT id FROM entries WHERE baby_id=? AND end>=?) AND deleted_at IS NULL ORDER BY start, id",
                (b["id"], midnight, b["id"], b["id"], midnight))]
            for r in today:
                r["data"] = loads(r["data"])
            started = [r for r in today if r["start"] >= midnight]
            settings = loads(b["settings"] if "settings" in b.keys() else None)

            # last feed: a bottle, solids or nursing (also one that is still going on)
            f = max([e for e in (last("feed"), last("nursing"), *(r for r in today if r["type"] == "nursing" and r["end"] is None)) if e],
                    key=lambda e: e["start"], default=None)
            fa = dict(base, friendly_name=f"{name} last feed", device_class="timestamp", icon="mdi:baby-bottle-outline")
            if f:
                nursed = f["type"] == "nursing"
                fa.update(type="nursing" if nursed else f["data"].get("method"), logged_by=f["created_by"] or None)
                if nursed:
                    span = (f["start"], f["end"] or now_ms, f["data"])
                    fa.update(minutes=round(nursed_ms(*span) / 60000), left_minutes=round(nursed_ms(*span, "left") / 60000),
                              right_minutes=round(nursed_ms(*span, "right") / 60000), last_side=last_side(*span),
                              in_progress=f["end"] is None)
                elif f["data"].get("method") == "bottle":
                    fa.update(amount=vol(num(f["data"].get("amount"), None)), unit=unit, contents=f["data"].get("contents"))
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
            running = self.query("SELECT start, data FROM entries WHERE baby_id=? AND type='sleep' AND end IS NULL "
                                 "AND deleted_at IS NULL ORDER BY start DESC LIMIT 1", (b["id"],))
            s = last("sleep")
            # a night wake in a running sleep counts as awake
            night = wakes_of(loads(running[0]["data"])) if running else []
            wake = night[-1] if night and night[-1].get("end") is None else None
            asleep = bool(running) and not wake
            sa = dict(base, friendly_name=f"{name} sleeping", icon="mdi:sleep" if asleep else "mdi:emoticon-happy-outline")
            if running:
                sa["since"] = iso(running[0]["start"], self.tz)
                sa["night_wakes"] = len(night)
            if wake:
                sa["night_wake"] = True
                sa["awake_since"] = iso(wake["start"], self.tz)
            if s:
                sa["last_woke"] = iso(s["end"], self.tz)
            out[f"binary_sensor.{slug}_sleeping"] = ("on" if asleep else "off", sa)
            awake_from = wake["start"] if wake else (s and s["end"])
            out[f"sensor.{slug}_minutes_awake"] = (0 if asleep else mins(awake_from), dict(
                base, friendly_name=f"{name} minutes awake", unit_of_measurement="min",
                state_class="measurement", icon="mdi:eye-outline"))

            # today totals
            nursings = [r for r in started if r["type"] == "nursing"]
            pumpings = [r for r in started if r["type"] == "pumping"]
            feeds = [r for r in started if r["type"] == "feed"]
            bottle_ml = sum(num(r["data"].get("amount")) for r in feeds if r["data"].get("method") == "bottle")
            diapers = [r for r in started if r["type"] == "diaper"]
            sleep_ms = 0
            for r in self.query("SELECT start, end, data FROM entries WHERE id IN ("
                                "SELECT id FROM entries WHERE baby_id=? AND start>=? "
                                "UNION SELECT id FROM entries WHERE baby_id=? AND end IS NULL "
                                "UNION SELECT id FROM entries WHERE baby_id=? AND end>=?) AND type='sleep' AND deleted_at IS NULL",
                                (b["id"], yesterday, b["id"], b["id"], midnight)):
                end = min(r["end"] or now_ms, now_ms)
                since = sleep_from(r["start"], end, midnight, self.tz)
                if since is not None:
                    sleep_ms += asleep_ms(r["start"], end, loads(r["data"]), since, now_ms)
            out[f"sensor.{slug}_feeds_today"] = (len(feeds) + len(nursings), dict(
                base, friendly_name=f"{name} feeds today", unit_of_measurement="feeds",
                state_class="measurement", icon="mdi:baby-bottle-outline",
                bottles=sum(1 for r in feeds if r["data"].get("method") == "bottle"),
                solids=sum(1 for r in feeds if r["data"].get("method") == "solids"), nursing=len(nursings)))
            # these two are there while the child has nursing or pumping switched on, or has any today
            if settings.get("nursing") is not False or nursings:
                per = lambda side=None: round(sum(nursed_ms(r["start"], r["end"] or now_ms, r["data"], side) for r in nursings) / 60000)
                latest = max(nursings, key=lambda r: r["start"], default=None)
                out[f"sensor.{slug}_nursing_today"] = (per(), dict(
                    base, friendly_name=f"{name} nursing today", unit_of_measurement="min",
                    state_class="measurement", icon="mdi:mother-nurse", times=len(nursings),
                    left=per("left"), right=per("right"),
                    last_side=latest and last_side(latest["start"], latest["end"] or now_ms, latest["data"])))
            if settings.get("pumping") is not False or pumpings:
                lp = last("pumping")
                out[f"sensor.{slug}_pumped_today"] = (vol(sum(pumped_ml(r["data"]) for r in pumpings)), dict(
                    base, friendly_name=f"{name} pumped today", unit_of_measurement=unit,
                    state_class="measurement", icon="mdi:bottle-tonic-outline", times=len(pumpings),
                    left=vol(sum(num(r["data"].get("left")) for r in pumpings)),
                    right=vol(sum(num(r["data"].get("right")) for r in pumpings)),
                    last_pumped=iso(lp and lp["start"], self.tz)))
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

            # calories
            bottle_kcal = sum(entry_kcal(r["data"], prefs) for r in feeds if r["data"].get("method") == "bottle")
            solids_kcal = sum(entry_kcal(r["data"], prefs) for r in feeds if r["data"].get("method") == "solids")
            w = self.query("SELECT start, json_extract(data,'$.weight') AS g FROM entries WHERE baby_id=? "
                           "AND type='growth' AND json_extract(data,'$.weight') IS NOT NULL "
                           "AND deleted_at IS NULL ORDER BY start DESC LIMIT 1", (b["id"],))
            # how much milk nursing gives isn't known, so a day with any has no target
            target = None if nursings else kcal_target(num(w[0]["g"], None) if w else None, age_months(b["birth"], local_now.date()))
            out[f"sensor.{slug}_calories_today"] = (round(bottle_kcal + solids_kcal), dict(
                base, friendly_name=f"{name} calories today", unit_of_measurement="kcal",
                state_class="measurement", icon="mdi:food-apple-outline",
                target=target, bottle=round(bottle_kcal), solids=round(solids_kcal),
                percent_of_target=round(100 * (bottle_kcal + solids_kcal) / target) if target else None,
                note="estimate; nursing is not counted" if nursings else "estimate"))

            # bath: on from bath time (default 18:30) until a bath is logged today
            bath_hhmm = settings.get("bath")
            if not (isinstance(bath_hhmm, str) and re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", bath_hhmm)):
                bath_hhmm = "18:30"
            bh, bm = (int(x) for x in bath_hhmm.split(":"))
            bath_at = local_now.replace(hour=bh, minute=bm, second=0, microsecond=0)
            bathed = [r for r in started if r["type"] == "bath"]
            lb = last("bath")
            out[f"binary_sensor.{slug}_bath_time"] = ("on" if local_now >= bath_at and not bathed else "off", dict(
                base, friendly_name=f"{name} bath time", icon="mdi:bathtub",
                bath_time=bath_hhmm, bathed_today=bool(bathed),
                last_bath=iso(lb and lb["start"], self.tz)))
            # bottle rinse: on from `rinse_after` minutes (default 75) after the last bottle
            # until the bottle is marked rinsed in the app or another bottle is logged
            rinse_after = int(num(settings.get("rinse_after"), 0) or RINSE_AFTER_MIN)
            lbot = self.query("SELECT start FROM entries WHERE baby_id=? AND type='feed' AND end IS NOT NULL AND deleted_at IS NULL "
                              "AND json_extract(data,'$.method')='bottle' ORDER BY start DESC LIMIT 1", (b["id"],))
            bottle_at = lbot[0]["start"] if lbot else None
            due_ms = bottle_at + rinse_after * 60000 if bottle_at is not None else None
            rinsed_at = num(settings.get("rinsed_at"), None)
            rinsed = bool(bottle_at is not None and rinsed_at and rinsed_at >= bottle_at)
            out[f"binary_sensor.{slug}_rinse_bottle"] = (
                "on" if due_ms is not None and now_ms >= due_ms and not rinsed else "off", dict(
                    base, friendly_name=f"{name} rinse bottle", icon="mdi:baby-bottle",
                    due_at=iso(due_ms, self.tz), last_bottle=iso(bottle_at, self.tz),
                    rinse_after_minutes=rinse_after, rinsed=rinsed,
                    rinsed_at=iso(rinsed_at, self.tz) if rinsed_at else None))
            # next appointment (one that started within the last hour still counts)
            nxt = self.query("SELECT * FROM appointments WHERE baby_id=? AND start>=? ORDER BY start LIMIT 1",
                             (b["id"], now_ms - 3600000))
            na = dict(base, friendly_name=f"{name} next appointment", device_class="timestamp", icon="mdi:stethoscope")
            if nxt:
                n = nxt[0]
                appt_day = datetime.fromtimestamp(n["start"] / 1000, self.tz).date()
                na.update(title=n["title"], location=n["location"], notes=n["notes"],
                          days_until=(appt_day - local_now.date()).days)
            out[f"sensor.{slug}_next_appointment"] = (iso(nxt and nxt[0]["start"], self.tz), na)
            out[f"sensor.{slug}_last_bath"] = (iso(lb and lb["start"], self.tz), dict(
                base, friendly_name=f"{name} last bath", device_class="timestamp", icon="mdi:bathtub-outline"))
        return out

    def publish(self):
        built = self.build()
        for entity_id, (state, attrs) in built.items():
            self._set(entity_id, state, attrs)
        # a baby was deleted or renamed: mark its old entities unavailable
        for gone in self._known - set(built):
            self._set(gone, "unavailable", {"friendly_name": gone.split(".", 1)[1].replace("_", " ")})
            self._known.discard(gone)
