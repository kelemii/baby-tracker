# Baby Tracker

Open **Baby** in the Home Assistant sidebar or the Companion app. Everything is
stored in a SQLite database in this add-on's `/data` folder, which Home Assistant
backups include. Each entry records which Home Assistant user logged it.

The add-on exposes no ports. It is only reachable through Home Assistant (Ingress),
so it uses Home Assistant's login and works wherever Home Assistant does.

## Sensors

When `sensors` is on (the default), each baby gets entities such as
`sensor.<name>_last_feed`, `sensor.<name>_minutes_since_feed`,
`sensor.<name>_last_diaper`, `binary_sensor.<name>_sleeping`,
`sensor.<name>_feeds_today`, `sensor.<name>_bottle_today`,
`sensor.<name>_diapers_today`, `sensor.<name>_sleep_today`,
`sensor.<name>_calories_today`, `sensor.<name>_last_bath`,
`sensor.<name>_next_appointment` and
`binary_sensor.<name>_bath_time` (on from bath time, 18:30 by default, until a bath is logged). They update after
every change and once a minute. See the repository README for automation examples.
