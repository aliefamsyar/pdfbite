#!/usr/bin/env python3
"""Zero-dependency hardened Python static server for PDFBite."""
import http.server
import os
import socketserver
import sys
import urllib.parse

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else int(os.environ.get("PORT", "3405"))
HOST = os.environ.get("HOST", "127.0.0.1")
PUBLIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public")

CSP = (
    "default-src 'self'; "
    "script-src 'self'; "
    "worker-src 'self' blob:; "
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com data:; "
    "img-src 'self' data: blob:; "
    "connect-src 'self'; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self'; "
    "frame-ancestors 'none';"
)


class PdfBiteHandler(http.server.SimpleHTTPRequestHandler):
    server_version = "PDFBite"
    sys_version = ""

    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".mjs": "application/javascript; charset=utf-8",
        ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml",
        ".bcmap": "application/octet-stream",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PUBLIC_DIR, **kwargs)

    def end_headers(self):
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        super().end_headers()

    def do_GET(self):
        parsed = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
        if any(seg.startswith(".") for seg in parsed.split("/") if seg):
            self.send_error(404, "Not found")
            return
        super().do_GET()

    def list_directory(self, path):
        self.send_error(403, "Directory listing disabled")
        return None


if __name__ == "__main__":
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer((HOST, PORT), PdfBiteHandler) as httpd:
        suffix = "" if PORT == 80 else f":{PORT}"
        print(f"PDFBite Hardened Static Server running at http://{HOST}{suffix}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
