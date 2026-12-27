"""Runs the add-on from the checkout with its phone port, both on 127.0.0.1 only, for
tests of the iPhone app and for the Simulator. Ports: PORT and DIRECT_PORT. Prints a
setup link for a phone it pairs, then "listening"."""
import os, sys
from urllib.parse import quote
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app"))
sys.dont_write_bytecode = True
import direct
import server
from http.server import ThreadingHTTPServer


class Local(direct.BoundedServer):
    def __init__(self, addr, handler, ctx):
        super().__init__(("127.0.0.1", addr[1]), handler, ctx)


direct.BoundedServer = Local
if direct.start(server.Handler, server.q, server.x, {}, server.DATA_DIR) is None:
    sys.exit(1)
token = direct.new_token()
server.x("INSERT INTO devices (name, token_hash, created_by, created_at) VALUES (?,?,?,?)",
         ("Test phone", direct.token_hash(token), "test", server.now_ms()))
print("babytracker://pair?url=%s&token=%s&pin=%s" % (quote(f"https://127.0.0.1:{direct.PORT}", safe=""), token, direct.INFO["pin"]), flush=True)
srv = ThreadingHTTPServer(("127.0.0.1", server.PORT), server.Handler)
srv.daemon_threads = True
print("listening", flush=True)
srv.serve_forever()
