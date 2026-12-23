"""Runs the add-on's server from the checkout, bound to 127.0.0.1, for browser tests."""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "app"))
sys.dont_write_bytecode = True
import server
from http.server import ThreadingHTTPServer
srv = ThreadingHTTPServer(("127.0.0.1", server.PORT), server.Handler)
srv.daemon_threads = True
print("listening", flush=True)
srv.serve_forever()
