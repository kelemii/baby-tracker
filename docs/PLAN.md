# Feature plan

One release at a time. Each one is finished, tested and reported, and the next starts only after Jeremy has approved it. Nothing goes to `main`, the Pi, a phone or TestFlight before that.

| Release | Status |
|---|---|
| 1. Nursing and pumping | Built on the branch `claude/nursing-pumping-9e151d` as add-on 1.18.0, app build 13. Waiting for approval. |
| 2 to 7 | Not started |

1. **Nursing and pumping:** nursing timer with left and right sides, past-entry logging, pumping amounts per side. Separate on/off switches per child for nursing and for pumping, on by default; off hides the buttons and keeps history. Covers Home, History, Summary, day plan, feed reminders, widgets, Home Assistant sensors, CSV import and export. The calorie target cannot count nursing, so it is hidden on days that have any. New entry types, not a new `feed` method, which older builds would show as solids.
2. **Medicine timing:** "last given 2h ago", an optional "no sooner than every X hours" typed by the user, a warning if logged early, an optional reminder. Never suggest an interval. Show when the phone last synced.
3. **Vaccine records** (name, dose, date, provider, lot, notes) and dated **milestones** (pick list plus custom). No built-in vaccine schedule, no "expected by" ages.
4. **Growth percentiles** on WHO curves, ages 0 to 2. Needs optional sex and due date. First confirm the WHO data may ship in an App Store app; ask Jeremy before building if that is unclear.
5. **Doctor summary:** a shareable PDF for a date range (native share on the iPhone, print view in Home Assistant).
6. **Siri/App Intents and a Live Activity** for a running sleep or nursing timer.
7. **App Store readiness:** section 8 of [REVIEW-2.0.md](REVIEW-2.0.md), plus the remaining accessibility gaps.

## For every release

- Entries are a `type` plus JSON `data`, so a new kind should need no new iCloud field. If one turns out to be needed, stop and tell Jeremy first: publishing a field is permanent.
- Routes the screens use must be in both `ios/BabyTracker/Local/LocalAPI.swift` and `baby_tracker/app/server.py`.
- An older add-on skips entry types it does not know, and the phone does not send skipped rows again (switching "Keep my server up to date" off and on sends everything). So each release note says: update the Pi before the phones.
- User-facing changes get a `baby_tracker/CHANGELOG.md` entry. A release raises `version` in `baby_tracker/config.yaml` and `CURRENT_PROJECT_VERSION` in `ios/Config/Base.xcconfig`.

## How nursing and pumping are stored

- `nursing`: `data.turns` is a list of `{side: "left" | "right", start, end}`, times in milliseconds. `end` is null on the side in use. An entry that is running with no open turn is paused. The time nursed is the sum of the turns; without turns the sides were not noted and the whole length counts. Two phones may each leave a turn open, so readers sort the turns and end each one where the next begins.
- `pumping`: `data.left` and `data.right` in mL, or `data.amount` when only the total is known.
- The switches are `nursing` and `pumping` in the child's `settings`: true or false, and not stored means on.
