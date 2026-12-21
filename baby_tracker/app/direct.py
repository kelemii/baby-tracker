"""Direct (phone app) listener for Baby Tracker.

Serves the same app and API as the ingress port, but without Home Assistant in
front of it, so it does its own security:

* HTTPS only (TLS 1.2+). Uses your own certificate from /ssl if configured,
  otherwise a self-signed one is generated once and its SHA-256 fingerprint is
  handed to the iPhone app when pairing, which pins it.
* Every request needs a per-phone token (256-bit random). Tokens are created
  from Settings -> Phone app inside Home Assistant; only a SHA-256 hash is
  stored. Pairing endpoints are not reachable on this port at all.
* An IP that makes 10 unauthenticated requests within 10 minutes is refused
  for an hour.
* At most 32 connections at once (8 per IP), with short socket timeouts, and
  30 seconds in all to send a request's headers with a valid token, so a slow
  or noisy client can't tie the server up.
* A request that changes something and comes from a web page on another site
  is refused, even if the browser attached the sign-in cookie.
* Inline scripts don't run (Content-Security-Policy), so text that slipped
  into the page as HTML can't run code with the phone's sign-in.
"""
import base64
import hashlib
import json
import os
import secrets
import socket
import ssl
import subprocess
import threading
import time
from http.cookies import CookieError, SimpleCookie
from http.server import ThreadingHTTPServer
from urllib.parse import urlparse

PORT = int(os.environ.get("DIRECT_PORT", "8443"))
SSL_DIR = os.environ.get("SSL_DIR", "/ssl")
COOKIE = "bt_token"
MAX_CONN, MAX_CONN_PER_IP = 32, 8
FAIL_WINDOW, FAIL_LIMIT, BLOCK_FOR = 600, 10, 3600
HEADER_DEADLINE = 30  # seconds to get from connecting to an authenticated request

# Shown in the pairing UI (via GET /api/devices on the ingress port).
INFO = {"enabled": False, "port": PORT, "pin": None, "self_signed": None, "error": None}

SECURITY_HEADERS = {
    "Strict-Transport-Security": "max-age=31536000",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
}
# {script} is 'self' for the app; the sign-in page adds the hash of its one inline script.
CSP = ("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
       "script-src {script}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")

LOGIN_SCRIPT = """document.getElementById('f').onsubmit=async(ev)=>{ev.preventDefault();
const r=await fetch('auth',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:document.getElementById('t').value.trim()})});
if(r.ok)location.replace('./');else document.getElementById('e').textContent=r.status===429?'Too many attempts. Try again later.':'That token is not valid.';};"""
LOGIN_CSP = CSP.format(script="'sha256-%s'" % base64.b64encode(hashlib.sha256(LOGIN_SCRIPT.encode()).digest()).decode())

LOGIN_HTML = """<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Baby Tracker</title>
<style>body{font:16px -apple-system,system-ui,sans-serif;max-width:26rem;margin:15vh auto;padding:0 1.2rem;color:#222;background:#f6f3ef}
input,button{font:inherit;width:100%;box-sizing:border-box;padding:.75rem;border-radius:.6rem;border:1px solid #ccc;margin-top:.6rem}
button{background:#6a5acd;color:#fff;border:0}p{color:#666}#e{color:#b00}
@media(prefers-color-scheme:dark){body{background:#16151a;color:#eee}input{background:#222;color:#eee;border-color:#444}}</style></head>
<body><h2>Baby Tracker</h2><p>Open this in the Baby Tracker iPhone app, or paste a phone token created in
Home Assistant (Baby &rarr; Settings &rarr; Phone app).</p>
<form id="f"><input id="t" type="password" autocomplete="off" placeholder="Token" required><button>Sign in</button></form><p id="e"></p>
<script>""" + LOGIN_SCRIPT + """</script>
</body></html>"""


def new_token():
    return "bt_" + secrets.token_urlsafe(32)


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


class Guard:
    """Counts unauthenticated requests per IP and blocks repeat offenders."""

    def __init__(self):
        self.lock = threading.Lock()
        self.fails, self.blocked = {}, {}

    def is_blocked(self, ip):
        with self.lock:
            until = self.blocked.get(ip)
            if until and until > time.time():
                return True
            self.blocked.pop(ip, None)
            return False

    def fail(self, ip):
        now = time.time()
        with self.lock:
            if len(self.fails) > 10000:  # don't let a botnet grow this forever
                self.fails = {k: v for k, v in self.fails.items() if now - v[-1] < FAIL_WINDOW}
            if len(self.blocked) > 10000:
                self.blocked = {k: v for k, v in self.blocked.items() if v > now}
            hits = [t for t in self.fails.get(ip, []) if now - t < FAIL_WINDOW] + [now]
            if len(hits) >= FAIL_LIMIT:
                self.fails.pop(ip, None)
                self.blocked[ip] = now + BLOCK_FOR
                print(f"direct: blocked {ip} for {BLOCK_FOR // 60} min after {len(hits)} failed requests", flush=True)
            else:
                self.fails[ip] = hits

    def ok(self, ip):
        with self.lock:
            self.fails.pop(ip, None)


GUARD = Guard()


class BoundedServer(ThreadingHTTPServer):
    """Threading server with connection caps; TLS handshakes happen in the
    worker thread (with a timeout) so a slow client can't stall accept()."""
    daemon_threads = True
    request_queue_size = 64

    def __init__(self, addr, handler, ctx):
        super().__init__(addr, handler)
        self.ctx = ctx
        self.slots = threading.BoundedSemaphore(MAX_CONN)
        self.per_ip, self.ip_lock = {}, threading.Lock()

    def _take(self, ip):
        with self.ip_lock:
            if self.per_ip.get(ip, 0) >= MAX_CONN_PER_IP:
                return False
            if not self.slots.acquire(blocking=False):
                return False
            self.per_ip[ip] = self.per_ip.get(ip, 0) + 1
            return True

    def _give(self, ip):
        with self.ip_lock:
            self.slots.release()
            n = self.per_ip.get(ip, 1) - 1
            if n:
                self.per_ip[ip] = n
            else:
                self.per_ip.pop(ip, None)

    def verify_request(self, request, client_address):
        return not GUARD.is_blocked(client_address[0])

    def process_request(self, request, client_address):
        ip = client_address[0]
        if not self._take(ip):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._give(ip)
            raise

    def process_request_thread(self, request, client_address):
        try:
            request.settimeout(10)
            try:
                request = self.ctx.wrap_socket(request, server_side=True)
            except (ssl.SSLError, OSError):
                self.shutdown_request(request)
                return
            super().process_request_thread(request, client_address)
        finally:
            self._give(client_address[0])

    def handle_error(self, request, client_address):
        pass  # don't spam the log with tracebacks from dropped connections


def cookie_header(tok):
    return f"{COOKIE}={tok}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict"


def make_handler(Base, q, x):
    class DirectHandler(Base):
        direct = True
        timeout = 20
        device = None
        set_cookie = None
        csp = CSP.format(script="'self'")
        watchdog = None

        # A client gets HEADER_DEADLINE seconds from connecting to having sent a
        # request with a valid token. The 20-second socket timeout alone would let
        # one byte every few seconds hold a connection (and its slot) open for good.
        def setup(self):
            super().setup()
            self.watchdog = threading.Timer(HEADER_DEADLINE, self.hang_up)
            self.watchdog.daemon = True
            self.watchdog.start()

        def hang_up(self):
            try:
                self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

        def finish(self):
            self.watchdog.cancel()
            super().finish()

        def user(self):
            return self.device["name"] if self.device else ""

        def allowed(self):  # replaces the ingress IP check; auth happens in dispatch
            return True

        def security_headers(self):
            return dict(SECURITY_HEADERS, **{"Content-Security-Policy": self.csp})

        def end_headers(self):
            if self.set_cookie:
                self.send_header("Set-Cookie", self.set_cookie)
                self.set_cookie = None
            super().end_headers()

        def token(self):
            """(token, came from the cookie)"""
            auth = self.headers.get("Authorization", "")
            if auth.startswith("Bearer "):
                return auth[7:].strip(), False
            try:
                c = SimpleCookie(self.headers.get("Cookie", ""))
            except CookieError:
                return "", False
            return (c[COOKIE].value, True) if COOKIE in c else ("", False)

        def cross_site(self):
            """True when a web page on another site sent this request. Browsers say
            where a request came from; the cookie is also SameSite=Strict, so this
            is a second check, not the only one."""
            site = self.headers.get("Sec-Fetch-Site")
            if site:
                return site not in ("same-origin", "none")
            origin = self.headers.get("Origin")
            if not origin:
                return False  # not a browser (or an old one): SameSite covers it
            return urlparse(origin).netloc.lower() != (self.headers.get("Host") or "").lower()

        def lookup(self, token):
            if not token or len(token) > 100:
                return None
            row = q("SELECT id, name, last_used FROM devices WHERE token_hash=?", (token_hash(token),), one=True)
            if row is None:
                return None
            now = int(time.time() * 1000)
            if not row["last_used"] or now - row["last_used"] > 60_000:
                x("UPDATE devices SET last_used=?, last_ip=? WHERE id=?", (now, self.client_address[0], row["id"]))
            return dict(row)

        def refuse(self, status, body, ctype):
            self.close_connection = True
            self.send_text(body, status, ctype, {"Cache-Control": "no-store"})

        def dispatch(self, method):
            ip = self.client_address[0]
            if GUARD.is_blocked(ip):
                return self.refuse(429, '{"error": "too many attempts"}', "application/json")
            path = urlparse(self.path).path.rstrip("/") or "/"
            if path == "/auth" and method == "post":
                return self.login(ip)
            token, from_cookie = self.token()
            dev = self.lookup(token)
            if dev is None:
                GUARD.fail(ip)
                if method == "get" and not path.startswith("/api/"):
                    self.csp = LOGIN_CSP
                    return self.refuse(401, LOGIN_HTML, "text/html; charset=utf-8")
                return self.refuse(401, '{"error": "unauthorized"}', "application/json")
            GUARD.ok(ip)
            self.watchdog.cancel()
            if from_cookie and method != "get" and self.cross_site():
                return self.refuse(403, '{"error": "cross-site request refused"}', "application/json")
            self.device = dev
            if path == "/" and method == "get" and not from_cookie:
                # the iPhone app opens the page with a Bearer header; hand WebKit the
                # cookie too, so the page's own requests are signed in
                self.set_cookie = cookie_header(token)
            # (routes that only exist inside Home Assistant are refused in Base.dispatch)
            super().dispatch(method)

        def login(self, ip):
            try:
                n = int(self.headers.get("Content-Length") or 0)
                tok = json.loads(self.rfile.read(n)).get("token", "") if 0 < n <= 4096 else ""
            except (ValueError, AttributeError, RecursionError):
                tok = ""
            if not isinstance(tok, str) or self.lookup(tok) is None:
                GUARD.fail(ip)
                return self.refuse(401, '{"error": "invalid token"}', "application/json")
            GUARD.ok(ip)
            self.send_text('{"ok": true}', 200, "application/json",
                           {"Set-Cookie": cookie_header(tok), "Cache-Control": "no-store"})

    return DirectHandler


def cert_files(opts, data_dir):
    """Your own cert from /ssl if both files are set, else a self-signed one."""
    cert, key = (opts.get("direct_certfile") or "").strip(), (opts.get("direct_keyfile") or "").strip()
    if cert and key:
        return os.path.join(SSL_DIR, cert), os.path.join(SSL_DIR, key), False
    d = os.path.join(data_dir, "direct_tls")
    cert, key = os.path.join(d, "cert.pem"), os.path.join(d, "key.pem")
    if not (os.path.isfile(cert) and os.path.isfile(key)):
        os.makedirs(d, mode=0o700, exist_ok=True)
        subprocess.run(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
                        "-nodes", "-days", "3650", "-subj", "/CN=Baby Tracker", "-keyout", key, "-out", cert],
                       check=True, capture_output=True)
        os.chmod(key, 0o600)
        print("direct: generated a self-signed certificate", flush=True)
    return cert, key, True


def fingerprint(cert_path):
    with open(cert_path) as f:
        pem = f.read()
    first = pem[: pem.index("-----END CERTIFICATE-----") + 25]
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert(first)).hexdigest()


def start(Base, q, x, opts, data_dir):
    try:
        cert, key, self_signed = cert_files(opts, data_dir)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(cert, key)
        srv = BoundedServer(("0.0.0.0", PORT), make_handler(Base, q, x), ctx)
    except Exception as e:  # keep the ingress UI running and show the problem there
        INFO.update(enabled=False, error=str(e))
        print(f"direct: not started: {e}", flush=True)
        return None
    INFO.update(enabled=True, pin=fingerprint(cert), self_signed=self_signed, error=None)
    threading.Thread(target=srv.serve_forever, daemon=True, name="direct").start()
    print(f"direct: phone app listener on :{PORT} (https)", flush=True)
    return srv
