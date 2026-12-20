# Baby Tracker

Open **Baby** in the Home Assistant sidebar or the Companion app. Everything is
stored in a SQLite database in this add-on's `/data` folder, which Home Assistant
backups include. Each entry records which Home Assistant user logged it.

By default the add-on exposes no ports. It is only reachable through Home Assistant
(Ingress), so it uses Home Assistant's login and works wherever Home Assistant does.

## Phone app access (optional)

**Phone app access** turns on a second, HTTPS-only listener for the Baby Tracker
iPhone app, so the phone doesn't go through Home Assistant. To use it:

1. On the add-on's **Configuration** tab, turn on **Phone app access**, and under
   **Network** give "Phone app (HTTPS)" a port
   (e.g. 8443). With no port set, nothing is exposed.
2. Restart, then in the tracker open **Settings → Phone app** and add a phone. Open
   the setup link on the iPhone.

Every request on that port needs a phone token (created only from inside Home
Assistant, stored hashed, revocable). An IP that makes 10 unauthenticated requests
in 10 minutes is ignored for an hour. A self-signed certificate is generated
automatically and pinned by the app; to use your own, put it in `/ssl` and set
**Certificate file** and **Private key file** (e.g. `fullchain.pem`, `privkey.pem`).

(If you edit the configuration as YAML, these options are called `direct_access`,
`direct_certfile` and `direct_keyfile`.)

Reach this port over a VPN rather than forwarding it to the internet. See
`docs/NETWORK.md` in the repository for a UniFi walkthrough.

## Sensors

When `sensors` is on (the default), each baby gets entities such as
`sensor.<name>_last_feed`, `sensor.<name>_minutes_since_feed`,
`sensor.<name>_last_diaper`, `binary_sensor.<name>_sleeping`,
`sensor.<name>_feeds_today`, `sensor.<name>_bottle_today`,
`sensor.<name>_diapers_today`, `sensor.<name>_sleep_today`,
`sensor.<name>_calories_today`, `sensor.<name>_last_bath`,
`sensor.<name>_next_appointment` and
`binary_sensor.<name>_bath_time` (on from bath time, 18:30 by default, until a bath is logged) and
`binary_sensor.<name>_rinse_bottle` (on 1 h 15 min after the last bottle, until you tap Done in the app or log another bottle). They update after
every change and once a minute. See the repository README for automation examples.
