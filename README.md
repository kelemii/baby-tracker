# Baby Tracker: a Home Assistant add-on

A mobile-first baby tracker, loosely modelled on the What to Expect tracker.
It runs on your Home Assistant Raspberry Pi, and you open it from the Home Assistant
Companion app, so it works anywhere your Home Assistant does. It also publishes
sensors to Home Assistant for dashboards and automations.

**What you can log:** bottle feeds (amount and formula, breast milk or mixed), solids,
diapers (wet/dirty/both/dry plus colour), sleep and tummy time (live timers or past entries),
growth (weight/length/head), medicine, temperature, baths and notes.

**What you can see:** how long since the last feed, diaper and sleep; today's totals; history
grouped by day; a daily summary with a 7-day table; and a CSV export. Units can be oz or ml,
lb or kg, in or cm, and °F or °C. You can track more than one baby, and each entry shows
which Home Assistant user logged it.

## Install

1. In Home Assistant go to **Settings → Add-ons → Add-on Store**.
2. Open the **⋮** menu (top right), pick **Repositories**, and add
   `https://github.com/YOUR_GITHUB_USER/baby-tracker`.
3. **Baby Tracker** now appears in the store. Open it and click **Install**. The Pi builds
   the image, which takes a minute or two.
4. Click **Start**, and turn on **Show in sidebar**.
5. Open **Baby** from the sidebar, add your baby, and start logging.

If the repository is private, Home Assistant can't read it. In that case, copy the
`baby_tracker` folder into the Pi's `/addons` share (with the Samba or SSH add-on), then use
**⋮ → Check for updates**. The add-on then appears under **Local add-ons**.

## Updating

Bump `version` in `baby_tracker/config.yaml` and push. Home Assistant offers the update
in the Add-on Store; it may take a while to notice unless you use **⋮ → Check for updates**.
Your data is kept.

## Using it on your phone away from home

The add-on uses Home Assistant **Ingress**. It opens no ports of its own. Home Assistant
handles the login, and the add-on only answers requests that come through Home Assistant.
So you need remote access to Home Assistant itself: **Home Assistant Cloud (Nabu Casa)**,
or your own setup such as DuckDNS or a Cloudflare tunnel. Then open **Baby** from the
sidebar of the **Companion app**. Other caregivers sign in with their own Home Assistant user.

## Home Assistant sensors

For each baby the add-on creates these entities. The entity names use the baby's name;
for "Maya" they are:

| Entity | What it shows |
|---|---|
| `sensor.maya_last_feed` | Time of the last feed. Attributes: `type` (bottle or solids), `amount`, `unit`, `contents`, `food`, `logged_by` |
| `sensor.maya_minutes_since_feed` | Minutes since the last feed started |
| `sensor.maya_last_diaper` | Time of the last diaper. Attributes: `kind`, `color`, `logged_by` |
| `sensor.maya_minutes_since_diaper` | Minutes since the last diaper |
| `binary_sensor.maya_sleeping` | `on` while a sleep timer is running. Attributes: `since`, `last_woke` |
| `sensor.maya_minutes_awake` | Minutes since the baby last woke up (0 while asleep) |
| `sensor.maya_feeds_today` | Feeds since midnight. Attributes: `bottles`, `solids` |
| `sensor.maya_bottle_today` | Bottle volume since midnight, in your chosen unit |
| `sensor.maya_diapers_today` | Diapers since midnight. Attributes: `wet`, `dirty` |
| `sensor.maya_sleep_today` | Hours slept since midnight |

They update straight after every change and once a minute. "Today" uses your Home
Assistant time zone.

A few things to know:
- Home Assistant doesn't keep these entities across its own restarts. They come back
  within a minute.
- You can't rename them or give them areas in the UI. You can use them in dashboards,
  automations and templates.
- To turn them off, use the add-on's **Configuration** tab (`sensors: false`).
- After you rename or delete a baby, the old entities show as `unavailable` until Home
  Assistant restarts.

### Example: remind you when it's been 3 hours since a feed

```yaml
automation:
  - alias: "Baby feed reminder"
    triggers:
      - trigger: numeric_state
        entity_id: sensor.maya_minutes_since_feed
        above: 180
    conditions:
      - condition: state
        entity_id: binary_sensor.maya_sleeping
        state: "off"
    actions:
      - action: notify.mobile_app_your_phone
        data:
          title: "Feeding time?"
          message: >
            Maya's last feed was {{ states('sensor.maya_minutes_since_feed') }} minutes ago.
```

### Example: dashboard card

```yaml
type: entities
title: Maya
entities:
  - sensor.maya_last_feed
  - sensor.maya_last_diaper
  - binary_sensor.maya_sleeping
  - sensor.maya_feeds_today
  - sensor.maya_bottle_today
  - sensor.maya_diapers_today
  - sensor.maya_sleep_today
```

## Data and backups

Data lives in a SQLite file at `/data/baby_tracker.db` inside the add-on. Home Assistant
backups include it. The add-on is set to `backup: cold`, so it stops for a moment during a
backup to keep the database consistent. You can also export a CSV from **Settings** in the app.

## Running it on a computer (for development)

```
cd baby_tracker/app
DATA_DIR=./data python3 server.py     # then open http://localhost:8099
```
It needs Python 3.9+ and nothing else. Sensors are off unless it runs under Home Assistant.
