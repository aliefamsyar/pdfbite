# PDFBite · 100% Static, Zero-npm Local PDF Editor (RailBite UI)

A Sejda-style PDF Editor & Toolkit styled after **RailBite's Bold Neo-Pop UI** — **zero `npm`**, **zero `node_modules`**, **zero cloud uploads**, **$0 forever**.

Everything (PDF.js renderer, `pdf-lib` compiler, Sample PDF generator, Signature Studio, and IndexedDB Local Vault) lives inside the static `public/` folder.

## 1. Free Local DNS (`http://pdfbite.local` — No Port Number)

1. Double-click **`setup-local-dns.bat`** once (adds `127.0.0.1 pdfbite.local` to Windows `hosts` file).
2. Double-click **`start-pdfbite-dns.bat`** (serves `public/` on port 80 with built-in Python or Node — no npm needed!) and opens **http://pdfbite.local**.

### Alternative Free Static Servers (Pick Any)
- **Python (zero npm, zero Node):** `python serve.py 3405` → `http://127.0.0.1:3405`
- **Node (zero npm):** `node server/index.js` → `http://127.0.0.1:3405`
- **Docker (Nginx on port 80, auto-restart):** `docker compose up -d` → `http://pdfbite.local`
- **Caddy (local HTTPS):** `caddy run` using included `Caddyfile`

## 2. Free Public HTTPS DNS ($0 Forever)

Because `public/` is 100% static (all PDF editing still runs **locally inside your browser** — files are never uploaded):
- **Cloudflare Pages (Free):** Drag & drop the `public/` folder → get `https://pdfbite.pages.dev` (free HTTPS DNS).
- **GitHub Pages (Free):** Push `public/` to a repo → enable Pages → get `https://<yourname>.github.io/pdfbite/`.
- **Home LAN DNS (Free):** Point `pdfbite.lan` in your router / Pi-hole / AdGuard Home to this PC's LAN IP and run `docker compose up -d` or `HOST=0.0.0.0 python serve.py 80`.
