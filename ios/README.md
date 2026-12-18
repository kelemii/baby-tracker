# Baby Tracker for iPhone

A real iPhone app (SwiftUI) for the tracker. It connects **directly to the add-on
on your Raspberry Pi** over HTTPS; Home Assistant is only used once, to create
the phone's sign-in link. It shows the same tracker as in Home Assistant, plus:

* Its own icon, opens full screen straight into the tracker (no HA login).
* The sign-in token is kept in the iOS Keychain (this device only).
* Certificate pinning: it only talks to *your* server's certificate.
* Pull down to refresh; refreshes when you come back to the app.
* "Can't reach the tracker" screen with Retry (e.g. VPN off).
* CSV export opens the share sheet (save to Files, AirDrop, etc.).

Requires iOS 16 or newer.

## 1. Server side first

Follow [`docs/NETWORK.md`](../docs/NETWORK.md) (VPN, and turning on the add-on's
**Phone app access** with a port).

## 2. Build and install (needs a Mac with Xcode)

1. Install **Xcode** from the Mac App Store (15 or newer).
2. Open `ios/BabyTracker.xcodeproj`.
3. Click the **BabyTracker** project → target **BabyTracker** → **Signing &
   Capabilities**:
   * **Team:** your Apple ID (add it under Xcode → Settings → Accounts if it
     isn't listed). A free Apple ID works.
   * **Bundle Identifier:** change `com.example.babytracker` to something unique,
     e.g. `com.yourname.babytracker`.
4. Plug in your iPhone (or pair it over Wi-Fi via Window → Devices and
   Simulators), pick it as the run destination at the top, and press **Run (⌘R)**.
5. First time only, on the iPhone:
   * **Settings → Privacy & Security → Developer Mode → On** (it restarts).
   * After installing: **Settings → General → VPN & Device Management →** your
     Apple ID → **Trust**.

**How long it lasts:** with a free Apple ID, apps you install yourself stop
opening after **7 days**; plug in and press Run again to renew (your data is on
the Pi, so nothing is lost). With the paid Apple Developer Program ($99/year) a
build lasts a year, and you can send it to your partner's phone with
**TestFlight** instead of plugging their phone into your Mac.

If Xcode shows a build error, copy the error text and send it over. The app
was written without being able to compile it here, so the first build may need
a small fix.

## 3. Pair the phone

1. In Home Assistant open **Baby → Settings → Phone app**.
2. Enter the phone's name and the address it will use, e.g.
   `https://192.168.20.10:8443` (the Pi's IP and the port you set in the add-on's
   Network settings), then **Create setup link**.
3. If you're doing this on the iPhone itself, tap **Open in Baby Tracker app**.
   Otherwise **Copy setup link**, get it to the phone (AirDrop, Notes), open the
   app and tap **Paste**.

The setup link is shown once and works like a password. To sign a phone out,
press **Remove** next to it in the same screen.

## Regenerating the Xcode project

The project file is generated; if you add Swift files:

```sh
cd ios
gem install xcodeproj
ruby tools/generate_project.rb
```
