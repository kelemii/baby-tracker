# Naplet: the iPhone app

**Since 2.0 the app works without a server.** It keeps the log in an on-phone
database (`BabyTracker/Local`), syncs it through the owner's private iCloud with
one zone per child, and shares a child with family (full access, add only or
view only). The screens are the add-on's own (`baby_tracker/app/static`), bundled
into the app. Connecting to a server, described below, is now optional.

**The screens are the same either way.** `Local/LocalScreen.swift` shows them, and only
who answers their requests differs: `Local/LocalAPI.swift` from the phone's database, or
`ServerAPI.swift`, which passes them to the paired server. The page never gets the
sign-in token. With a server the app needs a connection and keeps no copy of the log.
iCloud can be switched off in Settings, Data and backups (`CloudSync.setOn`).

* Tests for the data routes and iCloud record handling: `sh ios/tests/run.sh` (on a Mac).
* Tests for the connection to a server, against the real add-on on this Mac: `sh ios/tests/server.sh`.
  `baby_tracker/tests/serve_direct.py` is that add-on, with a setup link, also for the Simulator.
* Keep `BabyTracker/Local/LocalAPI.swift` in step with the add-on's `server.py`.
* `BabyTracker/Local/Backup.swift` saves a copy of the database on the phone once a day
  (7 daily and 5 weekly copies are kept) and can bring lost entries back from one. The
  copies never leave the phone.
* Builds installed from Xcode use iCloud's development environment; TestFlight and
  App Store builds use production. After adding a record field, run a development
  build once, then deploy the schema in CloudKit Console before uploading. A new field
  also needs a new value of `CloudSync.schemaSeed`, or the development build never
  tells iCloud about it.

A real iPhone app (SwiftUI) for the tracker. It connects **directly to the add-on
on your Raspberry Pi** over HTTPS; Home Assistant is only used once, to create
the phone's sign-in link. It shows the same tracker as in Home Assistant, plus:

* Its own icon, opens full screen straight into the tracker (no HA login).
* The sign-in token is kept in the iOS Keychain (this device only).
* Certificate pinning: when paired with the add-on's own (self-signed)
  certificate it accepts that exact certificate and no other. If the
  certificate changes, the app says so and has to be paired again.
* Pull down to refresh; refreshes when you come back to the app.
* "Can't reach the tracker" screen with Retry (e.g. VPN off).
* CSV export opens the share sheet (save to Files, AirDrop, etc.).
* A **widget** for the Home Screen and Lock Screen showing time since the last
  feed (nursing included) and diaper change (and how long the baby has been awake or asleep).

Requires iOS 17 or newer.

## 1. Server side first

Follow [`docs/NETWORK.md`](../docs/NETWORK.md) (VPN, and turning on the add-on's
**Phone app access** with a port).

## 2. Build and install (needs a Mac with Xcode)

1. Install **Xcode** from the Mac App Store (15 or newer).
2. Open `ios/BabyTracker.xcodeproj`.
3. Set your signing in a small local file (not committed), so it applies to
   both the app and the widget: copy `Config/Signing.local.xcconfig.example` to
   `Config/Signing.local.xcconfig` and fill in
   * `DEVELOPMENT_TEAM`: your team ID. Add your Apple ID under Xcode → Settings
     → Accounts if it isn't there; a free Apple ID works.
   * `BT_BUNDLE_ID`: something unique, e.g. `com.yourname.babytracker`. The
     widget uses the same ID plus `.widget`.
4. Plug in your iPhone (or pair it over Wi-Fi via Window → Devices and
   Simulators), pick it as the run destination at the top, and press **Run (⌘R)**.
5. First time only, on the iPhone:
   * **Settings → Privacy & Security → Developer Mode → On** (it restarts).
   * After installing: **Settings → General → VPN & Device Management →** your
     Apple ID → **Trust**.

**How long it lasts:** with a free Apple ID, apps you install yourself stop
opening after **7 days**; plug in and press Run again to renew (your data is on
the Pi, so nothing is lost). With the paid Apple Developer Program ($99/year) a
build lasts a year, and **TestFlight** (below) sends builds to the family's
phones without plugging them into your Mac.

If Xcode shows a build error, copy the error text and send it over. The app
was written without being able to compile it here, so the first build may need
a small fix.

### TestFlight (paid Apple Developer Program)

1. Put the paid team's ID in `DEVELOPMENT_TEAM` in `Config/Signing.local.xcconfig`,
   and a bundle ID you'll keep for good in `BT_BUNDLE_ID` (it can't be changed
   after the first upload).
2. In App Store Connect, create the app (**My Apps → + → New App**) with that
   bundle ID. Its name there is the App Store name.
3. Raise `CURRENT_PROJECT_VERSION` in `Config/Base.xcconfig` (every upload needs a
   new build number), then from the `ios` folder:

   ```
   xcodebuild -project BabyTracker.xcodeproj -scheme BabyTracker -configuration Release \
     -destination generic/platform=iOS -archivePath build/BabyTracker.xcarchive \
     -allowProvisioningUpdates archive
   xcodebuild -exportArchive -archivePath build/BabyTracker.xcarchive \
     -exportOptionsPlist Config/ExportOptions.plist -exportPath build/export \
     -allowProvisioningUpdates
   ```

   The second command uploads the build. It shows up in App Store Connect under
   **TestFlight** after Apple processes it (usually 10 to 30 minutes).
4. Family members join as **internal testers**: add them under **Users and
   Access** (any role, such as Customer Support), then to the internal testing
   group. Internal builds need no review. They install the **TestFlight** app
   and accept the invite; builds last 90 days.

A new bundle ID is a new app on the phone: pair it again (Home Assistant →
Baby Tracker → Phone app access), then delete the old copy.

## 3. Pair the phone

1. In Home Assistant open **Baby → Settings → Phone app**.
2. Enter the phone's name and the address it will use, e.g.
   `https://192.168.20.10:8443` (the Pi's IP and the port you set in the add-on's
   Network settings), then **Create setup link**.
3. If you're doing this on the iPhone itself, tap **Open in Naplet**.
   Otherwise **Copy setup link**, get it to the phone (AirDrop, Notes), open the
   app and tap **Paste**.

The setup link is shown once and works like a password. To sign a phone out,
press **Remove** next to it in the same screen.

If the app is already paired and a setup link is opened, it asks before
switching to the server in that link. Say yes only to a link you just created.

### Keeping the server up to date from a phone that has its own log

A phone that uses Naplet on its own (the log on the iPhone and in iCloud) can
send a paired server a copy of every change: **Settings > Data and backups >
Keep my server up to date**. It sends what is logged on the phone and what
arrives from other phones through iCloud, whenever the app is open and can
reach the server; otherwise the changes wait. It goes one way (the server only
takes in), deletes arrive as "recently deleted", and the add-on must be 1.17.0
or newer. If the phone is not paired yet, open a setup link on it and choose
**Keep the log here and update** the server.

## The widget

Long-press the Home Screen (or Lock Screen → Customize) → **+** / **Add
Widgets** → **Naplet** → **Since last**. It comes in small and medium
Home Screen sizes and two Lock Screen styles.

* The widget fetches from your Pi itself with the app's setup, about every
  15 minutes (iOS decides exactly when), and immediately when you leave the
  app. The "time since" keeps counting every minute in between.
* Away from home it needs the VPN like the app does; WireGuard On-Demand
  covers it. If the Pi can't be reached it keeps showing the last known times,
  with a small no-Wi-Fi symbol.
* It shows the first baby. Entries logged on another phone appear at the
  next refresh.

## Siri and the Live Activity

* Say "Log a bottle in Naplet", "Start sleep in Naplet" and so on, or build your
  own in the Shortcuts app: bottles, diapers, pumping, and starting and stopping
  sleep and nursing. With several children Siri asks which one. What is switched
  off for a child (nursing, pumping) is refused.
* A running nursing, and a sleep that started between 7 PM and 6 AM (unless changed), show on the
  Lock Screen and in the Dynamic Island, with the child's name. Nursing has buttons
  to change sides or stop. A sleep has **Awake**, which logs a night wake, and then
  **Back asleep**; it is ended in the app or with Siri, so a stray touch can't.
* What shows there is set in the app under Settings, Reminders, for each phone: sleep
  and nursing on or off, and the times a sleep has to start between. The 7 PM rule for
  which day a sleep counts for is separate and stays as it is.
* iOS ends a Live Activity 8 hours after it was started. Opening the app or tapping
  Awake or Back asleep starts a new one if the last is over an hour old, so for a
  sleep it stays for at least 7 hours after that. With neither for 8 hours it stops;
  open the app to get it back. The timer itself always goes on.
* If someone stops the timer on another phone, it changes here the next time this
  app runs.

## Notifications

The app sends its own reminders (local notifications, so no Apple push service
or paid developer account is needed). iOS asks once whether to allow them:
when you first switch a reminder on, tap **Allow** in Settings, or join a log
someone shares with you. It also asks when you open the app on a new iPhone if you
had notifications before, and when a medicine reminder someone else switched on
applies to this iPhone.
Turn each one on or off in the app under **Settings → Reminders →
Notifications on this phone**:

* **Rinse the bottle**: 1 h 15 min after each bottle (Plan settings → Rinse
  bottle after), unless you tap Done on the Home screen card first.
* **Bath time**: every day at bath time, skipped on days a bath is logged.
* **Next feed** (off by default): the Plan's feed interval after the last bottle
  or nursing.
* **Medicine**: when a limit someone typed ("no sooner than every X hours") has
  passed since the last dose, for medicines with the reminder on. This one comes
  for every child; the others are for the child that is open in the app.

The phone schedules them from what it last saw. Anything logged in the app is
picked up straight away; something logged on another phone or in Home
Assistant is picked up when this app next opens or gets a background refresh
from iOS, so for those use the Home Assistant sensors instead.

## Regenerating the Xcode project

The project file is generated; if you add Swift files:

```sh
cd ios
gem install xcodeproj
ruby tools/generate_project.rb
```
