# Security and quality review (add-on 1.13.1)

> **Since this was written (1.14.0):** three of the items under "Found but not
> fixed" have been dealt with. The certificate pin is now exclusive (item 2,
> Swift, not compiled). Deleting a baby now needs the name typed, keeps the
> baby restorable for 30 days, and can only be made permanent from inside Home
> Assistant (item 3). Watchdog has been turned on (item 7). Individual entries
> are still deleted at once, so a paired phone can still delete entries one by
> one; that is covered by "Deletes" in the rebuild notes. 1.14.0 also added
> editing entries before a CSV or scan import is saved.

December 2026. A pass over the whole repository before the iPhone app is rebuilt
as a native iCloud app, after which the add-on stays on as an optional backup
that one phone writes to over the phone port (8443).

The add-on server (`baby_tracker/app/*.py`) was treated as long-lived and
improved properly. The web UI got fixes for real bugs. The current iPhone
wrapper (`ios/`) got three small security fixes and nothing else.

**What was run and what was not.** The server changes were run locally, under
its tests on Python 3.9, 3.12 and 3.13, and inside the add-on's own Alpine
image. The web UI was driven in a phone-sized Chromium on both ports. Scanning
was run against a small stand-in for the Anthropic API on the same machine; no
real key was used. **Not run:** the add-on inside a real Home Assistant, the
image on ARM (the Pi), the `apk add` line of the Dockerfile (the Alpine package
server was not reachable from where this was done; that line is unchanged), and
the Swift changes, which are **not compiled**.

## 1. What was fixed, most serious first

### High

**1. Text in a diaper entry could run as code on the Home screen.**
The "Last diaper" card on Home put the entry's note and colour into the page as
HTML (`app.js`, `renderHome`). A note such as `<img src=x onerror=...>` ran
script for every person who opened Home. History and Plan already escaped the
same text; Home did not. Anyone who can save an entry could plant it: a family
member, a paired phone, a crafted CSV given to Import, and later whatever the
backup phone writes. On the phone port the script would run with that phone's
sign-in. Inside Home Assistant the tracker's page is served from Home
Assistant's own address, so as far as I know such a script could also act as
the signed-in Home Assistant user; I did not test that part in a real Home
Assistant.

Fixed in two layers. The text is now escaped on Home. And both ports now send a
`Content-Security-Policy` header that does not allow scripts written into the
page (`'unsafe-inline'` is gone for scripts; the sign-in page's one script is
allowed by its hash), so a missed escape somewhere else would show as text
instead of running. The phone port already had this header but with
`'unsafe-inline'`, which made it ineffective against this; the Home Assistant
port had no such header.

**2. One request could stop the add-on until someone restarted it.**
On Alpine, each request thread has a 128 KB stack, too small for Python to
notice runaway recursion in time. A request whose body was 100,000 nested `[`
ended the whole add-on process with a segmentation fault. Any paired phone, or
any Home Assistant user, could send it. The sign-in route on the phone port
could not be used for this without a token (its body is limited to 4 KB, which
is not deep enough).

Fixed: request threads get a 4 MB stack, and JSON nested more than 32 levels is
refused from the raw bytes before anything is parsed.

### Medium

**3. A baby's name could add headers to the export's response, and some names
broke Export.** The name went into the `Content-Disposition` header unchecked.
A name containing a line break added a header of the writer's choice (for
example `Set-Cookie`) to the response of whoever tapped Export. A name with
characters outside Western European ones (for example "Łukasz") made Export
fail with a dropped connection. The file name is now built from safe characters,
with the real name in the standard encoded form, and no header can contain a
line break whatever text reaches it.

**4. A value of `NaN` in an entry made the app show nothing for everyone.**
Python's JSON reader accepts `NaN` and `Infinity` and its writer writes them
back, but browsers refuse them, so `/api/state` and `/api/entries` became
unreadable until the database was edited by hand. The app's own pages never
send these; another client (such as the future native app, or a script) could.
They are now refused on the way in and read back as `null` if already stored.

**5. Bad input ended in dropped connections and tracebacks instead of an
error.** An entry for a baby that doesn't exist, a number too large for the
database, a malformed `Content-Length`: each raised an unhandled exception. Any
`TypeError` inside a handler was reported as "404 bad route", which is how
Import answered a file with one odd row. Every route now checks what it is
sent and answers 400 with a reason; an unexpected error is logged with a
traceback and answered with 500; routes are looked up in a table with the
number of path parts checked. Entry details are checked per type (a bottle's
amount is a number, a solids entry's foods are a list of named foods, and so
on) with a size limit, because the app, the sensors and the widget all read
those fields without checking again.

**6. One odd stored entry stopped every Home Assistant sensor.** A bottle whose
amount was stored as text made the sensor update raise an error, and no sensor
for any baby updated until the entry was fixed. Stored values are now read
defensively.

**7. iPhone app: opening a link could silently re-pair the phone.** Any app or
web page can open a `babytracker://pair?...` link. If the phone was already
paired, the app contacted the server named in the link and, if it answered,
replaced the saved setup with it and loaded that server's page. The app now
asks first and names both servers. *(Swift, not compiled.)*

**8. What the model returns from a scan was passed to the browser unchecked.**
The browser side did escape it, so I found no way to run code through it, but
an answer of an unexpected shape could break the review screen. The add-on now
keeps only the expected fields, with the expected kind of value and capped
lengths and counts; refuses to send anything that is not a real image of the
stated type; and runs one scan at a time, at most 30 an hour, so a mistake or a
lost phone cannot run up a bill.

**9. Data that was lost, doubled or shifted.**
- Import kept only one of two notes written at the same time.
- An exported file imported back into the same baby added every sleep that had
  been started with the timer a second time (the export rounded times to the
  second, the timer stores milliseconds).
- A baby's age in days was one day short between the spring and autumn clock
  changes.
- On the day of a clock change, scanned and retyped times were an hour off, an
  overnight sleep imported with only an end time could be an hour off, and the
  Plan could leave out an appointment late in the evening.
- Import read a date that doesn't exist (31 February) as another day (3 March).
- An entry of any type could be saved without an end and then showed as "in
  progress" for good. Only sleep and tummy time can be running now.
- If a baby was deleted on one phone, a phone that still had it selected got an
  empty, partly broken app. The server now falls back to the first baby.

**10. Phone port (8443).** Sign-in itself held up: tokens are random, stored
only as hashes, checked on every request, revocable at once, and the pairing
routes are not reachable from that port (now enforced by the resolved route
rather than by comparing the URL's text). Added:
- A request that changes something and that a browser says came from another
  website is refused. The cookie was already `SameSite=Strict`; this is a
  second check.
- A connection has 30 seconds to present a valid token. Before, sending one
  byte every few seconds kept a connection, and one of the 32 slots, open
  indefinitely.
- When a phone is removed in Home Assistant, its open page kept asking every
  20 seconds. By the lockout rule (10 refusals in 10 minutes) that gets the
  phone's network address locked out for an hour within a few minutes, which
  also blocks pairing it again; I read this from the code and did not wait it
  out. The page now says the phone was signed out and stops.
- A body over the size limit is answered with "too large" reliably.

**11. The image could differ from one build to the next.** It was built from
`python:3.12-alpine` (wherever that tag pointed that day) and
`anthropic>=2.23,<3` with unpinned dependencies. The base image is now named by
digest, and the SDK and everything it needs are listed with exact versions and
file hashes and installed with hash checking, from ready-built packages only.

### Low

- The exported CSV now guards cells that a spreadsheet would run as a formula
  (a leading apostrophe; Import takes it off again).
- iPhone app: the page-to-app bridge now also checks the port, and a downloaded
  file's name is reduced to its last part. *(Swift, not compiled.)*
- Stored values put into the Settings page's attributes are escaped; a stored
  diaper colour can no longer break opening the diaper form; History no longer
  fails on an unknown diaper kind.
- The add-on's log records when a phone is paired or removed and when a baby is
  deleted (who did it and how many entries went), since that deletion cannot be
  undone in the app.

## 2. Found but not fixed, and why

1. **The phone's token is also kept in the web view's cookie store** (a
   one-year cookie), which, unlike the Keychain copy, is part of device
   backups. Fixing it means changing how the wrapper signs the page in, which I
   cannot test without a device, and the native app will have no web view. Left
   for the rebuild.
2. **The certificate pin is not exclusive.** If the pinned certificate does not
   match, the app falls back to the system's normal checks, so a certificate
   from a public authority for the same host name would be accepted. Changing
   it would break phones when the server moves from the self-signed certificate
   to a real one. The app's `Info.plist` also allows arbitrary loads (needed
   for the pinned self-signed certificate today). Both are notes for the
   rebuild.
3. **Any paired phone can delete a baby and all its entries for good.** That is
   how the feature works today and it has a confirmation step, so I left it.
   For a backup, it is the wrong property: see the rebuild notes.
4. **Lockout is per network address.** Phones that reach the Pi through one
   shared address (a reverse proxy, some VPN setups) share one lockout. Fine
   for the VPN plan in `docs/NETWORK.md`, where each phone has its own address.
5. **Phone tokens never expire.** They are revocable and shown with their last
   use. Expiry would sign working phones out; not changed.
6. **The add-on runs as root inside its container, has no AppArmor profile, and
   holds a Home Assistant API token** (for the sensors). `docs/NETWORK.md`
   already says what that means if the port is exposed. Changing any of it
   needs testing inside Home Assistant.
7. **Nothing restarts the add-on if it stops.** Turning on **Watchdog** on the
   add-on's page in Home Assistant is worth doing.
8. **Export holds entries only**, not appointments, the food list or settings,
   and imported entries show "(import)" as who logged them. Home Assistant's
   backups hold everything.
9. **An export made before this version**, imported into the same baby, still
   doubles timer-started sleeps (the file only has seconds).
10. **The two system packages in the image (`tzdata`, `openssl`) are not pinned
    to versions.** Alpine removes old package versions from its servers, so
    pinning them breaks builds later. The base image they are installed onto is
    pinned.
11. **Scanning on 32-bit ARM (`armv7`):** one of the SDK's dependencies has no
    ready-built package for it, so scanning will show as unavailable there. I
    believe that was already the case (it would have needed a Rust compiler),
    but did not check. The Pi here is 64-bit, where all files exist.
12. **The web UI has no automated tests.** The browser checks below were
    scripts run by hand and are not in the repository.

## 3. Changes you may notice

In the app:
- A diaper note or colour containing `<...>` shows as written, on Home too.
- Baby's age (while shown in days or weeks) is one day more than before during
  summer time. The old number was wrong.
- Import: two different notes at the same time are both imported; the message
  afterwards counts rows the add-on rejected; dates that don't exist are listed
  as unreadable; one file can hold 100,000 entries and 32 MB (was 50 MB).
- Export: times are written to the millisecond (`...T08:15:00.000Z`); a note or
  name starting with `=`, `+`, `-` or `@` has an apostrophe in front in the
  file; the file name uses only plain letters, digits and dashes on older
  browsers.
- On the day of a clock change, scanned times and the Plan's "day starts after
  4 AM" rule follow the clock.
- An entry other than sleep or tummy time can no longer be left "in progress".
- Scan: a second scan while one is being read, or a 31st within an hour, is
  refused with a message.
- Phone app, after its phone is removed in Home Assistant: one message, then no
  more refreshing.
- A phone that had a since-deleted baby selected switches to the first baby.
- Names (baby, pet, phone, food) lose control characters such as line breaks.
- iPhone app (next build): a setup link opened on an already paired phone asks
  before switching.

For anything else that talks to the API:
- Bad values get `400` with a reason where they used to be accepted or to drop
  the connection: times outside the years 2000 to 2100 (in milliseconds),
  details over 20 KB or with fields of the wrong kind, a note that isn't text,
  a birth date that isn't `YYYY-MM-DD`, an unknown baby, `NaN`/`Infinity`,
  JSON nested more than 32 deep. Oversized bodies get `413`, bugs get `500`.
- `PUT /api/babies/<id>` for a baby that doesn't exist answers `404` (was
  `200`). `POST /api/babies` returns `settings` as an object (was a string).
- `POST /api/import` also returns `rejected` and lists at most 200 errors.
- `GET /api/entries` treats a `limit` below 1 as 1 (a negative limit used to
  mean no limit).
- Every response carries `Content-Security-Policy`, `X-Content-Type-Options`
  and `Referrer-Policy`.
- The add-on's log has new lines for pairing, removing a phone, deleting a baby
  and unexpected errors.

## 4. Notes for the native iCloud rebuild

**The server as a backup that one phone writes to.**
- *Identity.* Entries are numbered by the server, and saving the same entry
  twice creates two. A backup needs an ID the phone chooses (the CloudKit
  record name) and a "create or replace by ID" route, so that a retry after a
  lost connection is harmless. Only Import removes repeats today, by matching
  type, start and details.
- *Deletes.* Deleting is immediate and permanent, for entries and for whole
  babies. For a backup, record deletions (keep the row, mark it deleted) so the
  phone can replay them and a faulty or lost phone cannot erase the copy.
- *Restore.* There is no route that returns everything, or everything changed
  since a time. `GET /api/entries` returns at most 10,000 rows per call, per
  baby, and nothing returns appointments history, the food list and settings
  together. Rows already carry `updated_at`.
- *Who logged it.* On the phone port `created_by` is the paired phone's name.
  When one phone writes for the whole family, every entry will carry that
  phone's name unless the route accepts the real author.
- *Home Assistant sensors* read this database. Once phones write to iCloud and
  one phone copies changes over, the sensors are only as fresh as that phone's
  last sync, and iOS limits background work.
- *Limits a client must respect:* 1 MB per request (32 MB and 100,000 entries
  for import), 20 KB of details per entry, notes cut at 2,000 characters, times
  in milliseconds between 2000 and 2100, only sleep and tummy time without an
  end, JSON at most 32 levels deep. `clean_data()` in `server.py` is the
  definition of what each entry type's details may hold; unknown extra fields
  are kept.
- *Lockout.* Ten requests without a valid token from one address in ten minutes
  block that address for an hour. A native client must stop on the first `401`
  (app, widget and background refresh all count) and ask to be paired again.

**On the phone.**
- Keep the token where it is now: Keychain, this device only, shared with the
  widget through the access group. Decide on purpose whether the backup token
  should ever sync through iCloud; I would keep it per device.
- Make the certificate pin exclusive (when a pin is stored, accept only that
  certificate), and drop `NSAllowsArbitraryLoads` once there is no web view;
  `NSAllowsLocalNetworking` should be enough for a server on the home network,
  but check that against the pinned self-signed certificate.
- A custom link scheme can be opened by anything. Never let a link replace a
  working setup without asking (fixed in the wrapper; keep it).
- Do day arithmetic with `Calendar`, never by adding 86,400 seconds. Every
  clock-change bug found here was `midnight + N hours`. Store times in UTC and
  work out "today" in the device's calendar.
- Treat text from the server, from other family members' records and from scan
  results as untrusted text. SwiftUI's `Text` does that by default; the risk
  returns with `AttributedString` from Markdown or any web view.
- Swift's `JSONEncoder` refuses `NaN` and `Infinity` by default; leave that on.
- Scanning: the API key lives in the add-on, not on phones, which is the right
  place. If scanning must work without the add-on, the key needs another home;
  it must not ship inside the app. Wherever the model's answer is read, check
  it field by field, and keep the review-before-saving step: that step, not the
  model, is what stops a wrong reading.

## 5. How each fix was checked

"Before" means the unchanged code from `main`, run the same way.

| Fix | Before | After |
|---|---|---|
| 1. Code in a diaper note | In Chromium, a note `<img src=x onerror=...>` set a marker variable on Home: the script ran | The note shows as text; no element is created. With only the header in place (before the escaping fix) the browser reported the script as blocked |
| 1. Nothing else injects | — | 48 steps through every tab, every entry's edit form, every add form, the time picker, appointments, foods, baby forms, Import, Scan and its fix dialog, with the same hostile text in every text field (names, notes, foods, colours, appointment fields, pet name, phone name, user name, CSV cells, the stand-in model's answer): nothing injected, no script errors, no blocked scripts, no failed requests |
| 2. Nested request | The server from `main`, inside the add-on image: process ended, exit code 139 | Same request: `400`, server still running. Test added |
| 3. Export header and names | `curl` showed a second header line taken from the baby's name; "Łukasz" gave a dropped connection and a `UnicodeEncodeError` in the log | One header line; both names download. Tests added |
| 4. `NaN` | Saved, and `/api/entries` was then not valid JSON for a strict reader | Refused with `400`; a `NaN` already in the database reads back as `null`. Tests added |
| 5. Bad input | Dropped connections and tracebacks for an unknown baby, a huge number, a bad `Content-Length`; `404 bad route` for an import with one odd row | `400` with a reason for 17 kinds of bad entry and 6 kinds of malformed request; `500` and a log line for a planted bug, after which the server answers normally. Tests added |
| 6. Sensors | The sensor code from `main` raised `TypeError` on a bottle whose amount is text | Sensors build with eight kinds of odd stored value. Test added |
| 7, low: iPhone | Read from the code | **Not compiled or run.** Reviewed by reading only |
| 8. Scan | Read from the code | The stand-in API returned hostile and odd fields; the route returned only the expected ones; the review screen showed them as text. Tests added (one needs the SDK installed) |
| 9. Two notes | Import added 1 of 2 | Adds both. Test added |
| 9. Export then import | Re-importing an export added the timer-started sleep again | Adds nothing; into another baby it restores notes without the apostrophe. Checked through the app's own import code in Chromium, and by a test |
| 9. Clock changes | In Chromium set to New York time: age "2 weeks, 4 days" for a baby born 1 March, on 20 March; a scanned "8:15" at 9:15 AM on 8 March and 7:15 AM on 1 November; an 11:30 PM appointment missing from the Plan on 1 November | "2 weeks, 5 days"; 8:15 AM on both days; appointment present. Sensor totals across midnight and both clock changes: tests added (these were already right) |
| 9. 31 February | Read as 3 March | Listed as unreadable in the Import preview |
| 9. Running entries | A diaper saved without an end stayed running | Saved with end = start. Test added |
| 10. Phone port | — | Tests: no token, wrong tokens, token and cookie sign-in, cookie flags, removed phone, thirteen ways of asking for the pairing routes, lockout, requests from another site, plain HTTP, a client that never finishes its headers. In Chromium: sign-in page (wrong and right token), a write from the page, and the signed-out message followed by no further requests |
| 11. Image | — | Built from the pinned base on x86-64 with the hash-checked install (all 16 packages installed), `import anthropic` works, and the tests pass inside it. The `apk add` line was skipped in that build (package server not reachable), so the 12 phone-port tests, which need `openssl`, were skipped there. For 64-bit ARM, all 16 pinned files download with matching hashes; **the image itself was not built or run on ARM** |

The server tests are in `baby_tracker/tests/test_server.py` (47 tests, standard
library only) and passed 90 runs out of 90 across Python 3.9, 3.12 and 3.13:

```
python3 -m unittest discover -s baby_tracker/tests
```
