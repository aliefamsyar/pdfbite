#!/usr/bin/env python3
"""Zero-dependency Python static server for PDFBite (supports .mjs MIME type)."""
import http.server
import os
import socketserver
import sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else int(os.environ.get("PORT", "3405"))
HOST = os.environ.get("HOST", "127.0.0.1")
PUBLIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public")


class PdfBiteHandler(http.server.SimpleHTTPRequestHandler):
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


if __name__ == "__main__":
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer((HOST, PORT), PdfBiteHandler) as httpd:
        suffix = "" if PORT == 80 else f":{PORT}"
        print(f"PDFBite (Zero-npm Python) running at http://{HOST}{suffix}")
        print(f"Serving static folder: {PUBLIC_DIR}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
