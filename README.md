# Baby Tracker: a Home Assistant add-on

A mobile-first baby tracker, loosely modelled on the What to Expect tracker.
It runs on your Home Assistant Raspberry Pi, and you open it from the Home Assistant
Companion app, so it works anywhere your Home Assistant does. It also publishes
sensors to Home Assistant for dashboards and automations.

**What you can log:** nursing (a timer with left and right sides, or past feeds), bottle feeds (amount and formula, milk or mixed), pumping (amounts per side), solids
(type any foods, or pick from recently eaten ones, with a rough portion and calories), diapers (wet/dirty/both/dry plus colour), sleep and tummy time (live timers or past entries),
growth (weight/length/head), medicine, vaccines, milestones, temperature, baths and notes, plus upcoming appointments.

**What you can see:** how long since the last feed, diaper and sleep; today's totals and
calories against an age-based target; the next appointment; a day plan with naps, feeds, meals, bath and bedtime; history
grouped by day; a daily summary with 7- and 30-day averages and trend charts of feeds, diapers and
calories; and a CSV export. Units can be oz or ml,
lb or kg, in or cm, and °F or °C. You can track more than one baby, and each entry shows
which Home Assistant user logged it.

## Install

1. In Home Assistant go to **Settings → Add-ons → Add-on Store**.
2. Open the **⋮** menu (top right), pick **Repositories**, and add
   `https://github.com/kelemii/baby-tracker`.
3. **Baby Tracker** now appears in the store. Open it and click **Install**. Home Assistant
   downloads the ready-made image.
4. Click **Start**, and turn on **Show in sidebar**.
5. Open **Baby** from the sidebar, add your baby, and start logging.

If the repository is private, Home Assistant can't read it. In that case, copy the
`baby_tracker` folder into the Pi's `/addons` share (with the Samba or SSH add-on), delete the
`image:` line from its `config.yaml` so that it is built on the Pi, then use
**⋮ → Check for updates**. The add-on then appears under **Local add-ons**.

## Updating

Bump `version` in `baby_tracker/config.yaml`, push to a branch named `release/<version>` so that
GitHub builds the image, and move `main` once that has succeeded. Home Assistant offers the update
in the Add-on Store; it may take a while to notice unless you use **⋮ → Check for updates**.
Your data is kept.

**The iPhone app has a repository of its own** and shows the screens in `baby_tracker/app/static`
too, from the commit of this repository it is pinned to. A change to them reaches the add-on's web
page with the add-on's release, and the iPhone only when the app moves its pin and a new build goes
out. So release here first, then the app. The app builds from this repository, and its tests run
`baby_tracker/tests/serve_direct.py`: keep both paths, and never rewrite the history of `main`.

## Using it on your phone away from home

There are two ways in:

* **Naplet works without this add-on too:** it can keep the log on the iPhone, back it up
  to iCloud and share it with family (version 2.0).
* **The iPhone app, Naplet** (its code is in a repository of its own, which is private): a real app that connects
  straight to the add-on over HTTPS, without going through Home Assistant. Turn on
  the add-on's **Phone app access** option, pair the phone from **Settings → Phone
  app**, and reach the Pi over a VPN. [`docs/NETWORK.md`](docs/NETWORK.md) walks
  through setting that up securely on a UniFi Dream Machine (WireGuard with
  On-Demand, a separate VLAN, and what not to expose).
* **Through Home Assistant** (Ingress), as below.

By default the add-on opens no ports of its own. Home Assistant
handles the login, and the add-on only answers requests that come through Home Assistant.
So you need remote access to Home Assistant itself: **Home Assistant Cloud (Nabu Casa)**,
or your own setup such as DuckDNS or a Cloudflare tunnel. Then open **Baby** from the
sidebar of the **Companion app**, or of any browser signed in to Home Assistant. On an iPhone
you can also open it in Safari and use Share → **Add to Home Screen** for a one-tap icon.

Other caregivers sign in with their own Home Assistant user. The panel is shown to
non-admin users too; if their sidebar doesn't list **Baby**, they can turn it on from
their profile's sidebar settings.

## Home Assistant sensors

For each baby the add-on creates these entities. The entity names use the baby's name;
for "Maya" they are:

| Entity | What it shows |
|---|---|
| `sensor.maya_last_feed` | Time of the last feed. Attributes: `type` (`bottle`, `solids` or `nursing`), `amount`, `unit`, `contents`, `food`, `logged_by`; for nursing `minutes`, `left_minutes`, `right_minutes`, `last_side`, `in_progress` |
| `sensor.maya_minutes_since_feed` | Minutes since the last feed started |
| `sensor.maya_last_diaper` | Time of the last diaper. Attributes: `kind`, `color`, `logged_by` |
| `sensor.maya_minutes_since_diaper` | Minutes since the last diaper |
| `binary_sensor.maya_sleeping` | `on` while a sleep timer is running and the baby isn't in a night wake. Attributes: `since`, `last_woke`, `night_wakes` (count tonight), `night_wake` and `awake_since` (during a wake) |
| `sensor.maya_minutes_awake` | Minutes since the baby last woke up, including a night wake (0 while asleep) |
| `sensor.maya_feeds_today` | Feeds since midnight, nursing included. Attributes: `bottles`, `solids`, `nursing` |
| `sensor.maya_nursing_today` | Minutes of nursing since midnight, pauses left out. Attributes: `times`, `left`, `right`, `last_side`. Not there while Nursing is switched off for the baby and none was logged today |
| `sensor.maya_pumped_today` | Volume pumped since midnight, in your chosen unit. Attributes: `times`, `left`, `right`, `last_pumped`. Not there while Pumping is switched off and none was logged today |
| `sensor.maya_bottle_today` | Bottle volume since midnight, in your chosen unit |
| `sensor.maya_diapers_today` | Diapers since midnight. Attributes: `wet`, `dirty` |
| `sensor.maya_sleep_today` | Hours actually slept today, last night included from bedtime on (night wakes left out). A sleep that starts at 7 PM or later counts for the next day |
| `sensor.maya_calories_today` | Estimated calories since midnight. Attributes: `target`, `percent_of_target` (both empty on a day with nursing, which can't be counted), `bottle`, `solids` |
| `binary_sensor.maya_bath_time` | Turns `on` at bath time each day (18:30 unless you change it on the Plan tab) and back `off` once a bath is logged that day. If a bath is already logged earlier that day, it stays `off`. Attributes: `bath_time`, `bathed_today`, `last_bath` |
| `binary_sensor.maya_rinse_bottle` | Turns `on` 1 h 15 min after the last bottle feed (change the delay on the Plan tab → Plan settings), as a reminder to rinse the bottle. It goes back `off` when you tap **Done** on the Home screen card, or when the next bottle is logged (which starts the countdown again). Solids don't affect it. Attributes: `due_at`, `last_bottle`, `rinse_after_minutes`, `rinsed`, `rinsed_at` |
| `sensor.maya_last_bath` | Time of the last bath |
| `sensor.maya_next_appointment` | Time of the next appointment. Attributes: `title`, `location`, `notes`, `days_until` |

They update straight after every change and at the start of every minute. "Today" uses your Home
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

### Example: bath-time reminder

```yaml
automation:
  - alias: "Baby bath time"
    triggers:
      - trigger: state
        entity_id: binary_sensor.maya_bath_time
        to: "on"
    actions:
      - action: notify.mobile_app_your_phone
        data:
          title: "Bath time"
          message: "It's time for Maya's bath."
```

### Example: bottle-rinse reminder

```yaml
automation:
  - alias: "Rinse the bottle"
    triggers:
      - trigger: state
        entity_id: binary_sensor.maya_rinse_bottle
        to: "on"
    actions:
      - action: notify.mobile_app_your_phone
        data:
          title: "Rinse the bottle"
          message: "It's been 1 h 15 min since Maya's last bottle."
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
  - sensor.maya_calories_today
  - binary_sensor.maya_bath_time
  - binary_sensor.maya_rinse_bottle
```

## Sleep and night wakes

Start a sleep with the timer; while it runs, **Awake** and **Back asleep** on its Home
card mark a night wake without ending the sleep. If you couldn't log a wake when it
happened, tap the running sleep: under **Night wakes** you can add a wake with the times it
really happened, change the **Woke** or **Back asleep** time of any wake, or remove one.
Leave **Back asleep** unset while the baby is still awake. A sleep that has ended is edited
from History, where its wakes can be changed the same way. Totals and the Home Assistant
sensors count time actually asleep.

Stopped a sleep by mistake, or the baby went back down? Open the latest sleep in History
and tap **Resume this sleep** (shown while no other sleep is running). If it was stopped a
few minutes ago it simply carries on; otherwise you choose whether the baby slept through
the gap or woke, in which case the gap is logged as a night wake.

## Nursing and pumping

- **Nursing:** tap **Nursing** on Home, then **Start left** or **Start right**. The form says which
  side the last one ended on. While it runs, the card on Home shows the total and each side: tap
  the other side to switch, or the side in use to pause. Pauses don't count. **Stop** ends it.
  To log one afterwards, enter the start and the minutes on each side.
- **Pumping:** an amount for each side, or only the total, with an optional length.
- Nursing counts as a feed: in the totals, for the plan's next feed and for the feed reminder.
  Pumping doesn't, and what was pumped isn't added to any feed or to the calories.
- **Switching them off:** both are on for every baby. **Settings → Edit** (next to the baby) has a
  switch for each. Off hides the button on Home for that baby, for everyone who uses the log. What
  was logged stays in History and in the totals.

## Medicine

- Home shows each medicine given in the last day: how long ago, the dose and who logged it.
  The form shows the same for the medicine you name. The dose is never filled in for you.
- **No sooner than every … hours** is optional and yours to type, from the label or your doctor.
  The app never suggests a number. It is kept per baby and medicine, for everyone who uses the log.
  When a dose is logged sooner than that, before or after another one, the app asks first; you can
  still log it.
- **Remind when that time has passed** sends a notification from the iPhone app. It says how long
  it has been, not that a dose is due.
- Next to the times it says how fresh they are: when the iPhone last heard from iCloud, or when
  the screen last reached the server. A dose logged on another phone after that isn't there yet,
  so the app can't warn about it.

## Quick options

Touch and hold (or right-click) a large button on Home to log something for now with one more
tap: a recent bottle, a common food with its last portion and calories, a wet or dirty diaper,
or the start of a sleep or nursing. **Undo** takes it back. Under **Settings → Quick options**
you can pick two bottles and up to 10 foods yourself; that is kept per child and is the same for
everyone who uses the log.

## Calories

- **Bottles** use the calories per fl oz under **Settings → Calories**. The default is 20 kcal
  per fl oz for both formula and milk; check your formula's label.
- **Solids**: type each food and tap the closest portion (1 tsp up to ½ cup / 4 oz; these are
  estimates). Tick **Choose from recent foods** to pick from what was eaten in the last 30 days,
  most eaten this week first, with how many times each was eaten this week. Calories fill in from
  the last time the food was logged (scaled to the portion), or else from the food list under
  **Settings → Calories → Solid foods**. If neither has calories, you're asked to add them, but
  you don't have to. Calories for a solids entry are saved with it and count toward the day's
  total, so later edits to the food list don't change past days.
- **Nursing** isn't counted, because the amount of milk isn't known. On a day with any nursing
  the total is bottles and solids only, and no target is shown.
- **The daily target** uses the US Institute of Medicine (2005) estimated energy requirement
  for ages under 3: 89 × weight in kg − 100, plus 175 (0–2 months), 56 (3–5 months),
  22 (6–11 months) or 20 (12–35 months). It uses the latest weight logged in Growth, so log a
  weight regularly.

All calorie numbers are estimates. Your pediatrician's advice comes first.

## Day plan

The **Plan** tab lays out today: naps, feeds (with a diaper change), solid meals, bath and
bedtime.

- **When the day starts:** the end of the overnight sleep (a sleep of 2 hours or more that
  ends between 4 AM and noon). If none is logged, it uses the first feed or diaper change
  after 4 AM. You can also set the time yourself with **Change**.
- **The plan** uses typical ranges for the baby's age: time awake between naps, nap length,
  number of naps, time between feeds and solid meals per day. Change any of them, and the
  bedtime and bath time, with **Adjust plan settings**. Leave a box empty to go back to the
  age default.
- Entries you log are matched to the plan and ticked off. **Up next** shows when the next
  feed and nap are due, counted from what actually happened. Tap a plan item to log it.

## Vaccines and milestones

Both are under **More** on Home, each with its own list.

- **Vaccines:** name, dose, date, provider, lot number and a note. **Save, and add another from
  this visit** keeps the day and the provider. The app has no vaccine schedule and doesn't say
  what is due. Keep the official record too.
- **Milestones:** pick one from the list or type your own, with the date it happened. The list
  shows how old the baby was. The app doesn't say when anything is expected.
- They have a day, not a time. In History they are under that day, with the **Other** filter.

## Appointments

Add appointments from **More → Appointments**, or by tapping the **Next appointment** card on
the Home screen. Each has a title (quick picks such as Checkup and Vaccines), a date and time,
where or with whom, and notes. The Home screen shows the next upcoming one; the card turns
amber when it's less than 2 days away. An appointment still counts as "next" until an hour
after its start time. Appointments on today's date also appear in the day plan. The list keeps
past appointments too.

## Doctor summary

**Summary → Summary for the doctor**, also in the list of appointments. Choose the days (the last
7, 14 or 30, since the last visit in your appointments, or any two dates up to a year apart) and
what to include, look at the preview, then share or print it.

- In the iPhone app, **Share PDF** opens the share sheet. The PDF is made on the phone.
- In a browser, **Print or save as PDF** opens the print window. The Home Assistant app may not
  be able to print; open Home Assistant in a web browser then.
- It has averages per day for feeding, diapers and sleep, a table by day (by week for more than a
  month), growth with the last measurement before the period, temperatures, medicines, vaccines
  and milestones. Averages count only complete days with something of that kind logged, and say
  how many those were.
- Notes people wrote are left out unless you tick them, each time.
- It lists what was logged and doesn't judge it. Pumping, calories and baths aren't in it.

## Importing data

**Settings → Import** reads a CSV file into any baby. It shows a preview first: how many
entries of each kind, which rows it will skip, and any rows it can't read (by row number).
From there, **Review and edit** lists every entry, grouped by day. Untick the ones you
don't want, and tap any entry to open it in the same form History uses and change anything
about it (time, amount, foods, calories, kind, note). Nothing is saved until you press
**Import**. For a large file you can skip the list with **Import all now, without
reviewing**.
Entries that are already there are skipped, so importing the same file twice is safe.
(Two entries count as the same when their type, start time and details match; for notes the
text has to match too.) One file can hold up to 100,000 entries. If the add-on can't accept
some rows, the message after importing says how many were rejected.

It understands two formats:

1. **The import template**, [`baby_tracker/app/static/import-template.csv`](baby_tracker/app/static/import-template.csv).
   You can also download it from the Import screen. Each row is one event:

   | Column | Meaning |
   |---|---|
   | `type` | `feed` (or `bottle`, `formula`, `solids`), `nursing` (or `breastfeeding`), `pumping`, `diaper`, `sleep` (or `nap`), `tummy`, `growth`, `medicine`, `vaccine`, `milestone`, `temp`, `bath`, `note` |
   | `start` | `2026-12-01 08:15`, `12/1/2026 8:15 AM`, or ISO with a time zone. Without a zone it is read as the phone's local time. You can also use separate `date` and `time` columns |
   | `end` | For sleep, tummy time, nursing and pumping: a full date and time, or just a time such as `04:10` (taken as the next day if it is earlier than the start) |
   | `duration_min` | Instead of `end` |
   | `amount`, `unit` | Bottle or pumped amount (`oz`/`ml`), weight (`8 lb 4 oz`, or a number plus `lb`/`kg`/`g`), temperature (`F`/`C`), medicine dose |
   | `subtype` | Bottle: `formula`, `breast milk` or `mixed`. Solids: `solids`. Nursing or pumping: `left` or `right` (with both sides in `details`: the side that was last). Vaccine: the dose, e.g. `1st`. Diaper: `wet`, `dirty`, `mixed` (or `both`) or `dry` |
   | `details` | Solid food eaten, diaper colour, the name of a medicine, vaccine or milestone, or both sides of a nursing (minutes) or pumping (amounts): `left 10 right 8` |
   | `length`, `head` | Growth, e.g. `21 in` or `53 cm` |
   | `note` | Free text |
   | `provider`, `lot` | Vaccine only, optional |

   A `feed` row with the subtype `breast`, `left` or `right` is read as nursing. A bottle of breast
   milk stays a bottle.

2. **This app's own Export CSV**, so you can restore a backup or move a baby's log to
   another install. Times in the export are in UTC, to the millisecond. A note that starts
   with `=`, `+`, `-` or `@` has an apostrophe in front of it in the file, so that a
   spreadsheet shows it as text rather than running it as a formula; Import removes the
   apostrophe again. The export holds the entries only, not appointments or settings; Home
   Assistant's backups hold everything.

### Moving over from What to Expect

The What to Expect app has no export feature, so there's no file to import directly.
Two ways to get your history out:
- **Screenshots:** scroll through the tracker history, take screenshots, and have them
  turned into a CSV in the template format (Claude can do this), then import it.
- **Data access request:** ask What to Expect for a copy of your data through
  https://dsar.whattoexpect.com. What it sends back, and whether it includes the tracker
  logs, is up to them.

## Pet feeding reminder

**Settings → Pet** sets a morning feeding time and the pet's name (clear the time to turn
it off). From 3 hours before that time, Home shows a **Feed …** card; tap **Fed** and it's
gone for the day, on every phone. The iPhone app also sends a notification at that time and
again an hour later unless the pet was marked fed that day (switch it off per phone under
**Notifications on this phone**).

**Second feeding** in the same place takes a number of hours, for example 12. Once the first
feeding is marked fed, a **Feed … again** card comes up that many hours later (it shows from
3 hours before, so it can be marked early), and the iPhone app sends a notification then and
an hour later. It counts from when **Fed** was tapped, not from the morning time. If nobody
marks it, the card stays until the next morning's card takes over. Leave the field empty for
one feeding a day.

## Scanning handwritten notes (optional)

**Settings → Scan handwritten notes** turns a photo of a paper log (for example one a
sitter kept) into entries. Claude, Anthropic's AI model, reads the photo; you check every
entry before anything is saved.

**Setup (once):**
1. At [console.anthropic.com](https://console.anthropic.com), create an account (it is
   separate from a claude.ai account), add some prepaid credit under Billing and create an
   API key. You can set a monthly spend limit there too.
2. In Home Assistant, open this add-on's **Configuration** tab, paste the key into
   **Anthropic API key**, save and restart the add-on.

**Using it:** take or choose a photo of one day's page. After about half a minute you get a
list of entries with what was written under each. Entries Claude wasn't sure about are
marked in amber, with what it wasn't sure of (e.g. "portion could be 1/2"), and so are foods
with no calories saved. Pick the day the notes are for (Today, Yesterday or another day),
untick any entries you don't want, and tap an entry to open it in its usual form and change
anything about it. **Aa** next to an entry retypes it the way it is written on paper
("5oz milk", "nap to 11:15"), which is the quick way to turn a misread line into a different
kind of entry. Then **Import**. Importing the same page twice skips repeats.

It reads times in order through the day (a smaller time means afternoon), joins words that
wrap onto the next line, expands shorthand (brocc, spin, pb, pee/poop) and prefers the
spelling of foods you've logged before. Calories are filled in from your food list and past
entries, as in the Solids form.

**Cost and privacy:** with the default model, **sonnet**, a scan costs about 2–3¢. The
**Scan model** option can be set to **haiku** (about 0.1¢), which makes more mistakes and
flags fewer of them. The photo is shrunk on the phone and sent to Anthropic only when you
scan; it isn't stored by the add-on. Along with it go the names of foods logged in the last
few months, which help with spelling. The key stays in the add-on and is never sent to
phones. One scan runs at a time and at most 30 in an hour, so a mistake (or a lost phone)
can't run up a bill.

**iPhone app:** the app version installed before this feature can't use the camera from
this screen, so choose **Photo Library** there (take the photo with the Camera app first).
The next build of the app adds camera access.

## Deleting a baby

**Settings → Babies → Edit → Delete** asks you to type the baby's name. The baby and
everything logged for them then disappear from the app and from Home Assistant's sensors,
but are kept for 30 days. During that time **Settings → Babies → Recently deleted →
Restore** brings everything back; right after deleting there is also an **Undo**. After 30
days they are removed for good. **Remove now**, which removes them for good straight away,
is only offered inside Home Assistant: the iPhone app's own connection can delete and
restore, but can never destroy the log.

## Data and backups

Data lives in a SQLite file at `/data/baby_tracker.db` inside the add-on. Home Assistant
backups include it. The add-on is set to `backup: cold`, so it stops for a moment during a
backup to keep the database consistent. You can also export a CSV from **Settings** in the app.

If the family logs in the iPhone app on its own (the log on the phones and in iCloud), a
paired phone can keep this database up to date with what the phones log: see "Keeping the
server up to date" in [ios/README.md](ios/README.md).

A deleted entry is kept for 30 days and can be brought back from **History > Recently
deleted**. The iPhone app used on its own (without this add-on) also saves a copy of its
log on the phone every day: **Settings > Data and backups > Backups on this iPhone**.

## Running it on a computer (for development)

```
cd baby_tracker/app
DATA_DIR=./data python3 server.py     # then open http://localhost:8099
```
It needs Python 3.9+ and nothing else. Sensors are off unless it runs under Home Assistant.
(Scanning also needs `pip install -r baby_tracker/requirements.txt`.)

Tests for the server (sign-in on the phone port, input checks, import and export, scan
results, sensors) use only the standard library:

```
python3 -m unittest discover -s baby_tracker/tests
```

Tests that drive the screens in a browser against the real server (they need Node and
Playwright with Chromium):

```
node baby_tracker/tests/browser/ui.test.js       # two phones on one entry, double taps, long histories
node baby_tracker/tests/browser/bin.test.js      # Undo and Recently deleted
node baby_tracker/tests/browser/backup.test.js   # the iPhone app's backup screens
node baby_tracker/tests/browser/flow.test.js     # Home's Log buttons, the bottle and diaper forms, closing a half-filled form, Settings
node baby_tracker/tests/browser/quick.test.js    # holding a large Log button: quick options, and their settings
node baby_tracker/tests/browser/nursing.test.js  # nursing and pumping: the timer, past entries, the switches, Summary, plan, CSV
node baby_tracker/tests/browser/medicine.test.js # last given, the limit someone typed, the question when a dose is sooner
node baby_tracker/tests/browser/records.test.js  # vaccine records and milestones
node baby_tracker/tests/browser/scan.test.js     # scanning asks before a photo is sent to Anthropic
node baby_tracker/tests/browser/source.test.js   # the iPhone app with the log on a server or on the phone, an older add-on, the iCloud switch
node baby_tracker/tests/browser/notify.test.js   # when the iPhone app is told to ask for notifications (the app stood in for)
node baby_tracker/tests/browser/doctor.test.js   # the doctor summary: what it counts, notes, the print view
node baby_tracker/tests/browser/dial.test.js     # the time dials: drags, flicks, a second swipe on a turning dial, taps, a mouse wheel
node baby_tracker/tests/browser/a11y.test.js     # screen reader and keyboard use; AXE_CORE=<folder of axe-core> adds an axe run, THEME=dark the dark colours
```
