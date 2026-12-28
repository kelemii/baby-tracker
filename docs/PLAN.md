# Feature plan

For the add-on (this repository) and the iPhone app (`naplet-ios`, private, split off after 1.25.1). Paths that start with `ios/` are in the app's repository.

One release at a time. Each one is finished, tested and reported, and the next starts only after Jeremy has approved it. Nothing goes to `main`, the Pi, a phone or TestFlight before that.

| Release | Status |
|---|---|
| 1. Nursing and pumping | Built on the branch `claude/nursing-pumping-9e151d` as add-on 1.18.0, app build 13. Waiting for approval. |
| 2. Medicine timing | Built on the branch `claude/medicine-timing`, on top of release 1, as add-on 1.19.0, app build 14. Waiting for approval. |
| 3. Vaccines and milestones | Built on the branch `claude/vaccines-milestones`, on top of release 2, as add-on 1.20.0, app build 15. Waiting for approval. |
| 4. Growth percentiles | On hold: it isn't clear that the WHO data may ship in an app. Jeremy decides. |
| 5. Doctor summary | Built on the branch `claude/doctor-summary`, on top of release 3, as add-on 1.21.0, app build 16. Waiting for approval. |
| 6. Siri and Live Activity | Built on the branch `claude/siri-live-activity`. Waiting for approval. |
| 7. App Store readiness | What needs no decision is built on the branch `claude/combined`, which holds releases 1 to 3, 5 and 6 together, as add-on 1.21.0, app build 16. Waiting for approval. |

1. **Nursing and pumping:** nursing timer with left and right sides, past-entry logging, pumping amounts per side. Separate on/off switches per child for nursing and for pumping, on by default; off hides the buttons and keeps history. Covers Home, History, Summary, day plan, feed reminders, widgets, Home Assistant sensors, CSV import and export. The calorie target cannot count nursing, so it is hidden on days that have any. New entry types, not a new `feed` method, which older builds would show as solids.
2. **Medicine timing:** "last given 2h ago", an optional "no sooner than every X hours" typed by the user, a warning if logged early, an optional reminder. Never suggest an interval. Show when the phone last synced.
3. **Vaccine records** (name, dose, date, provider, lot, notes) and dated **milestones** (pick list plus custom). No built-in vaccine schedule, no "expected by" ages.
4. **Growth percentiles** on WHO curves, ages 0 to 2. Needs optional sex and due date. First confirm the WHO data may ship in an App Store app; ask Jeremy before building if that is unclear.
5. **Doctor summary:** a shareable PDF for a date range (native share on the iPhone, print view in Home Assistant).
6. **Siri/App Intents and a Live Activity** for a running sleep or nursing timer.
7. **App Store readiness:** section 8 of `docs/REVIEW-2.0.md` in the app's repository, plus the remaining accessibility gaps.

## For every release

- Entries are a `type` plus JSON `data`, so a new kind should need no new iCloud field. If one turns out to be needed, stop and tell Jeremy first: publishing a field is permanent.
- Routes the screens use must be in both `ios/BabyTracker/Local/LocalAPI.swift` and `baby_tracker/app/server.py`.
- The iPhone app shows its own copy of the screens on a server too, so they can be newer than the add-on. When they start to use something new of the server's, raise `NEEDS` in `baby_tracker/app/static/phone.js` to that version: an older add-on is then told apart and the app says to update it. `VERSION` in `server.py` goes with `config.yaml`.
- An older add-on skips entry types it does not know, and the phone does not send skipped rows again (switching "Keep my server up to date" off and on sends everything). So each release note says: update the Pi before the phones.
- The add-on's image is built on GitHub (`.github/workflows/addon-image.yml`). Push the release to `release/<version>` first, wait for that run to succeed, then move `main`: Home Assistant looks for the image as soon as `main` names the version.
- User-facing changes get a `baby_tracker/CHANGELOG.md` entry. An add-on release raises `version` in `baby_tracker/config.yaml` and `VERSION` in `server.py`.
- The app is released after the add-on: it moves its pin (the submodule `addon`) to the new `main` here, raises `CURRENT_PROJECT_VERSION` in `ios/Config/Base.xcconfig`, and is built and uploaded from there. A change to the app alone needs no add-on version.

## How vaccines and milestones are stored

`vaccine`: `data` has `name`, `dose`, `provider`, `lot` (text) and `date`. `milestone`: `name` and `date`. The day is text ("2026-12-01") so that it is the same day in every time zone; `start` is noon of that day on the phone that logged it, for sorting only.

## How medicine limits are stored

In the child's `settings`, one key per medicine: `"med:<name>": {"hours": 6, "remind": true}`. The name is in lower case with single spaces (`medKey` in `medicine.js` and `LocalAPI.swift`, `med_key` in `server.py`). One key each, so that limits for two medicines set on two phones are both kept when iCloud merges them.

## How nursing and pumping are stored

- `nursing`: `data.turns` is a list of `{side: "left" | "right", start, end}`, times in milliseconds. `end` is null on the side in use. An entry that is running with no open turn is paused. The time nursed is the sum of the turns; without turns the sides were not noted and the whole length counts. Two phones may each leave a turn open, so readers sort the turns and end each one where the next begins.
- `pumping`: `data.left` and `data.right` in mL, or `data.amount` when only the total is known.
- The switches are `nursing` and `pumping` in the child's `settings`: true or false, and not stored means on.
