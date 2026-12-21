# Reaching the tracker from outside, safely (UniFi / UDM Pro)

This guide is about letting the **Baby Tracker iPhone app** (and Home Assistant)
work away from home, without leaving your house's network open.

**Short version:** don't expose the Raspberry Pi. Expose **one UDP port on the
UDM Pro**, its built-in WireGuard VPN, and let the iPhone turn the VPN on by
itself whenever you leave home Wi-Fi. The app then talks to the Pi as if you
were at home. Optionally move the Pi to its own VLAN so that, even on the VPN,
only the two ports it needs are reachable.

| | **Plan A: WireGuard on the UDM (recommended)** | Plan B: port-forward the app's port |
|---|---|---|
| What's open to the internet | 1 UDP port on the UDM | 1 TCP port straight to the Pi |
| Does a port scan see anything? | No. WireGuard ignores every packet that isn't signed with a key you created | Yes, a TLS server answers |
| What protects you | WireGuard (small, audited, widely used) **and** the app's token | Only the add-on's own HTTPS server and token |
| If that layer had a bug | The attacker is still outside your network | The attacker is in the add-on, which has an API token for Home Assistant: your lights, locks, garage… |
| Day-to-day | The VPN switches on by itself (On-Demand). Nothing to tap | Nothing to tap |
| Works behind CGNAT? | No (see below) | No |

Plan A is the "one port, heavily limited" setup you asked about. It is just
on the UDM instead of on the Pi, and it's a better port to have open. Plan B
is documented below for completeness, with the risks spelled out.

> **Never port-forward 8123 (Home Assistant) or 22 (SSH).** Home Assistant has had
> authentication-bypass bugs (for example CVE-2023-27482), and internet-facing
> instances are scanned constantly.

---

## Step 0: check you aren't behind CGNAT

Open the UniFi Network app → **Dashboard** (or **Settings → Internet**) and note the
**WAN IP**. Compare it with what an outside "what is my IP" website shows from a
device at home.

* **Same address** → you can do Plan A (or B).
* **Different**, or the WAN IP starts with `100.64`–`100.127`, `10.`, `172.16`–`172.31`
  or `192.168.` → your ISP uses CGNAT and nothing can reach you from outside.
  Keep using **Teleport** (it works through CGNAT); the iPhone app works over
  Teleport too, you just switch Teleport on yourself.

If your home IP changes now and then (most residential lines), set up
**Dynamic DNS** under **Settings → Internet → (your WAN) → Dynamic DNS** and use
that hostname as the VPN endpoint below.

---

## Step 1 (recommended): give the Pi its own VLAN

Not strictly required for Plan A, but it means a phone on the VPN can reach only
the Pi's two ports, and it limits the damage if the Pi were ever compromised.
**Required for Plan B.**

1. **Settings → Networks → New Virtual Network**
   * Name: `Servers`, VLAN ID: e.g. `20`, subnet e.g. `192.168.20.0/24`, DHCP on.
   * Turn on **Multicast DNS (mDNS)** here *and* on your main network, so Home
     Assistant can still discover things like Chromecasts, HomeKit and printers
     across VLANs.
2. Put the Pi on it:
   * Wired: **UniFi Devices → (the switch / UDM) → Port → Port Manager**, set the
     Pi's port's **Native VLAN / Network** to `Servers`.
   * Wi-Fi: make an SSID for the `Servers` network, or skip the VLAN (use
     wired for a server if you can).
3. Reboot the Pi, then in **Client Devices → (the Pi) → Settings** set a **Fixed
   IP**, e.g. `192.168.20.10`.
4. Update anything that pointed at the old IP: the Home Assistant Companion
   app's internal URL, bookmarks, integrations that call HA.
5. In the **Zone Matrix** (the zone-based firewall screen you looked at before), **Create Zone**
   `Servers` and add the `Servers` network to it. Then set the zone matrix to
   the following. "Return traffic" (replies) is always allowed, so these rules
   are about who may *start* a connection:

| From → To | Set to | Why |
|---|---|---|
| Internal → Servers | Allow (or just TCP 8123, 8443 and 22 if you SSH in) | Your phones and laptops at home reach HA and the tracker |
| Servers → Internal | **Block**, plus an Allow for the IPs (or IoT network) HA must control | The Pi can't wander onto your laptops and phones |
| VPN → Servers | **Allow TCP 8123 and 8443 only** (custom policy, then Block All after it) | A phone on the VPN gets HA + the tracker and nothing else on the Pi |
| Servers → External | Allow | Updates, add-on images, cloud integrations |
| External → Servers | Block (default) | Nothing from the internet starts a connection to the Pi |
| Servers → Gateway | Allow DNS/DHCP (default) | Optionally block the UDM's own admin UI (TCP 443/22) from Servers |

If you keep devices that HA controls on your main (Internal) network, the
"Servers → Internal" exceptions are the fiddly part: start with Allow, confirm
everything works, then tighten it to the specific device IPs.

---

## Step 2 (Plan A): WireGuard VPN on the UDM Pro

1. **Settings → VPN → VPN Server → Create New → WireGuard.**
   * Port: the default `51820` is fine. A random high port (e.g. `49xxx`) makes
     your logs quieter but isn't real security; WireGuard is silent either way.
   * Leave the tunnel subnet as suggested.
2. **Add Client** for each phone (one per device, e.g. "Jeremy iPhone", "Partner
   iPhone"), then **Apply Changes**. Download each client's config or show its
   QR code.
3. On the iPhone, install **WireGuard** (by WireGuard Development Team) from the
   App Store → **+** → **Create from QR code** (or import the file).
4. **Make it split-tunnel** so only home traffic goes through it (saves battery and
   speed): in the WireGuard app, **Edit** the tunnel and set **Allowed IPs** to
   just your Servers subnet, e.g. `192.168.20.0/24` (or the Pi's single IP,
   `192.168.20.10/32`, if you skipped the VLAN). If the config has a **DNS**
   line pointing at the UDM and you made it split, delete that DNS line (or add
   the UDM's IP to Allowed IPs).
   If you used Dynamic DNS, change **Endpoint** to `your-hostname:51820`.
5. **On-Demand** (the "it just works" part): in the same edit screen turn on
   **On-Demand Activation** → **Cellular** ✓ and **Wi-Fi** ✓ with **Except these
   SSIDs:** your home Wi-Fi name. Now the VPN comes up by itself whenever you
   leave home, and stays off at home.
6. The VPN lands in the UniFi **VPN** zone, which is why Step 1 limits
   VPN → Servers to TCP 8123 and 8443.

The Baby Tracker app's address is then the Pi's local address,
`https://192.168.20.10:8443`, both at home and away.

Teleport keeps working alongside this as a backup.

---

## Step 3: turn on the add-on's phone port

1. Home Assistant → **Settings → Add-ons → Baby Tracker → Configuration**:
   turn on **Phone app access** (`direct_access`).
2. Same page, **Network**: give "Phone app (HTTPS)" a port, e.g. `8443`. Leave it
   empty and the port stays closed.
3. Save, restart the add-on.
4. Open the tracker in Home Assistant → **Settings → Phone app → Add a phone**,
   enter the address from above, and open the setup link on the iPhone.
   See [`ios/README.md`](../ios/README.md) for installing the app.

What the phone port does on its own, whichever plan you use:

* **HTTPS only**, TLS 1.2+. By default it uses a self-signed certificate, and the
  setup link carries that certificate's fingerprint, so the app accepts that
  exact certificate and no other (certificate pinning). If you have a real
  certificate in `/ssl` (e.g. from the Let's Encrypt or DuckDNS add-on), set
  **Certificate file** / **Private key file** and it uses that instead.
* **Every request needs a phone token.** Tokens are 256-bit random values, shown
  once, and stored only as hashes. Remove a phone in Settings → Phone app and
  it's locked out immediately.
* Tokens can only be created from inside Home Assistant; the pairing endpoints
  don't exist on the phone port.
* **Lockout:** 10 unauthenticated requests from one IP within 10 minutes → that
  IP is ignored for an hour. (When a phone has been removed, the app notices
  the first refusal and stops asking, so it doesn't trip this by itself.)
* **Connection limits:** 32 at once, 8 per IP, with short timeouts, and 30
  seconds in all to present a valid token, so a slow or noisy client can't hog it.
* **Requests from other websites are refused.** The sign-in cookie is only sent
  by the tracker's own pages, and a request that changes something is also
  refused if the browser says it came from another site.
* **A paired phone can't destroy the log.** Deleting a baby from the phone port
  hides it and keeps it for 30 days; removing it for good before then can only
  be done from inside Home Assistant.
* Strict security headers (no framing, no sniffing, HSTS). The pages can only
  load and run the add-on's own script files: script written into a page, for
  example inside a note, does not run.

---

## Plan B: forwarding the phone port directly (if you really want it)

Only do this **after** Step 1 (Pi on its own VLAN) and Step 3.

1. Port forward, TCP only, from an external port of your choice to the Pi's IP and
   the add-on's phone port (e.g. external `8443` → `192.168.20.10:8443`). The
   location depends on your UniFi Network version:
   * 7.x / 8.x: **Settings → Firewall & Security → Port Forwarding**
   * 9.3: **Settings → Policy Table → Create New Policy → Port Forwarding**
   * 9.4: **Settings → Policy Engine → Port Forwarding**
   * 10.x: **Settings → Policy Table → Create New Policy**

   With the zone-based firewall, saving the forward creates its own
   "Allow Port Forward" rule. Don't add a second allow rule.
2. **Region blocking:** in the security / CyberSecure settings, block every country
   except where you'll actually be. This cuts out most automated scanning.
3. Turn on **Intrusion Prevention (IPS)** for the Servers network.
4. Point the app at `https://<your public IP or DDNS name>:<external port>`.

**Honest risks of Plan B:**

* The add-on's HTTPS server is a small server built on Python's standard
  library. It's careful (everything above), but it's not a battle-hardened
  server like nginx, and it's directly on the internet.
* If a bug in it were ever exploited, the attacker would be inside the add-on.
  The add-on has an API token for Home Assistant (that's how the sensors work),
  so they could control anything HA controls. The VLAN stops them reaching your
  other computers, but not HA's devices.
* Anyone can see that something is answering on that port, and can flood it to
  make it slow (it'll lock them out, but the traffic still arrives).

With Plan A none of that is reachable from the internet; the token and TLS are
a second layer, not the only one.

---

## Also worth doing

* Turn on **multi-factor authentication** for every Home Assistant user
  (your profile → Security).
* Keep Home Assistant OS, the UDM firmware and the add-on up to date.
* Use one WireGuard client and one Baby Tracker phone token **per phone**, so you
  can revoke a lost phone without touching the others. Delete its WireGuard
  client in UniFi, and remove it in Baby → Settings → Phone app.
