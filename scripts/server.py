#!/usr/bin/env python3
"""Local server for the markup mod: serves the canvas page and the images
opened in it, and hands what the person sends back to the mod as files.

Listens on 127.0.0.1 only. Every request but the page itself needs the token
written to <data>/server.json, which only this user can read, so no other page
or program can list or fetch the images.

The port and token are kept from one run to the next, and so is the list of
open images: a canvas left open finds a restarted server where the old one
was, and the marks the page keeps under that address are still there.
"""
import base64
import hashlib
import json
import os
import secrets
import subprocess
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

DATA = os.path.abspath(sys.argv[1])
WEB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web")
INFO = os.path.join(DATA, "server.json")
STATE = os.path.join(DATA, "state.json")
PREFERRED_PORT = 47633
try:
    with open(INFO) as _f:
        LAST = json.load(_f)
except (OSError, ValueError):
    LAST = {}
TOKEN = LAST.get("token") if isinstance(LAST.get("token"), str) else secrets.token_urlsafe(24)
BROWSER_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}
OTHER_TYPES = (".heic", ".heif", ".tif", ".tiff", ".bmp")
IDLE_SECONDS = 24 * 3600
# Bumped when the page or this file changes what they say to each other, so a
# newer mod replaces a server an older one left running.
VERSION = 3

lock = threading.Lock()
images = []  # {id, path, name, file, before}
verdicts = {}  # image id -> {mark id -> {status, note}}
rev = 0
last_page = {}  # session key -> when its canvas last asked for the state
last_request = time.time()

for sub in ("inbox", "out", "outbox", "cache"):
    os.makedirs(os.path.join(DATA, sub), exist_ok=True)

try:
    with open(STATE) as _f:
        _kept = json.load(_f)
    # Kept whether or not the file answers now: a cloud folder can be slow to.
    images = [one for one in _kept.get("images", []) if isinstance(one, dict) and "id" in one and "file" in one]
    verdicts = {k: v for k, v in _kept.get("verdicts", {}).items() if any(one["id"] == k for one in images)}
except (OSError, ValueError):
    pass


def keep():
    """Writes the open images down; called with the lock held."""
    with open(STATE + ".tmp", "w") as f:
        json.dump({"images": images, "verdicts": verdicts}, f)
    os.replace(STATE + ".tmp", STATE)


def plain(text):
    """A name with its unusual spaces made ordinary ones: macOS writes a narrow
    no-break space into screenshot names, which rarely survives being retyped."""
    return "".join(" " if c in "\u202f\u00a0\u2009" else c for c in str(text))


def find(path):
    """The file meant by `path`, allowing for those spaces."""
    if os.path.exists(path):
        return path
    folder = os.path.dirname(path)
    try:
        for name in os.listdir(folder):
            if plain(name) == plain(os.path.basename(path)):
                return os.path.join(folder, name)
    except OSError:
        pass
    return path


def add_path(path, before=None):
    """Registers one image file; returns its entry, or None if it is no image."""
    global rev
    path = find(os.path.realpath(os.path.expanduser(path)))
    if os.path.isdir(path):
        found = None
        for name in sorted(os.listdir(path))[:200]:
            if name.lower().endswith(tuple(BROWSER_TYPES) + OTHER_TYPES):
                found = add_path(os.path.join(path, name)) or found
        return found
    ext = os.path.splitext(path)[1].lower()
    if not os.path.isfile(path) or ext not in tuple(BROWSER_TYPES) + OTHER_TYPES:
        return None
    stat = os.stat(path)
    ident = hashlib.sha1(path.encode()).hexdigest()[:12]
    file = path
    if ext in OTHER_TYPES:
        # A format the page cannot draw: a PNG copy stands in for it.
        file = os.path.join(DATA, "cache", "%s-%d.png" % (ident, int(stat.st_mtime)))
        if not os.path.exists(file):
            done = subprocess.run(["sips", "-s", "format", "png", path, "--out", file], capture_output=True)
            if done.returncode != 0:
                return None
    with lock:
        rev += 1
        entry = {"id": ident, "path": path, "name": os.path.basename(path), "file": file, "before": before, "v": int(stat.st_mtime * 1000)}
        for i, old in enumerate(images):
            if old["id"] == ident:
                entry["before"] = before or old["before"]
                images[i] = entry
                break
        else:
            images.append(entry)
        keep()
        return entry


CLIP_IMAGE = [
    "osascript", "-e", "on run argv",
    "-e", "set f to open for access (POSIX file (item 1 of argv)) with write permission",
    "-e", "try", "-e", "write (the clipboard as «class PNGf») to f",
    "-e", "on error", "-e", "close access f", "-e", 'error "no image"', "-e", "end try",
    "-e", "close access f", "-e", "end run",
]


def from_clipboard():
    """Opens what the clipboard holds: a picture, or a copied image file."""
    out = os.path.join(DATA, "inbox", "clipboard-%s.png" % time.strftime("%Y%m%d-%H%M%S"))
    if subprocess.run(CLIP_IMAGE + [out], capture_output=True).returncode == 0 and os.path.getsize(out) > 0:
        return add_path(out)
    if os.path.exists(out):
        os.remove(out)
    copied = subprocess.run(["osascript", "-e", "POSIX path of (the clipboard as «class furl»)"], capture_output=True, text=True)
    return add_path(copied.stdout.strip()) if copied.returncode == 0 and copied.stdout.strip() else None


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def reply(self, code, body=b"", kind="application/json"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def allowed(self, query):
        host = (self.headers.get("Host") or "").split(":")[0]
        if host not in ("127.0.0.1", "localhost"):
            return False
        given = self.headers.get("X-Token") or (query.get("t") or [""])[0]
        return secrets.compare_digest(given, TOKEN)

    def body(self):
        return self.rfile.read(int(self.headers.get("Content-Length") or 0))

    def do_GET(self):
        global last_request
        last_request = time.time()
        url = urlparse(self.path)
        query = parse_qs(url.query)
        if url.path == "/":
            with open(os.path.join(WEB, "index.html"), "rb") as f:
                return self.reply(200, f.read(), "text/html; charset=utf-8")
        if not self.allowed(query):
            return self.reply(403, {"error": "forbidden"})
        if url.path == "/api/ping":
            key = (query.get("s") or [""])[0]
            return self.reply(200, {"ok": True, "version": VERSION, "pages": 1 if time.time() - last_page.get(key, 0) < 4 else 0})
        if url.path == "/api/state":
            last_page[(query.get("s") or [""])[0]] = time.time()
            with lock:
                shown = [{k: v for k, v in one.items() if k != "file"} for one in images]
                return self.reply(200, {"rev": rev, "images": shown, "verdicts": verdicts})
        if url.path.startswith("/img/"):
            ident = url.path[5:]
            with lock:
                entry = next((one for one in images if one["id"] == ident), None)
            if entry is None or not os.path.isfile(entry["file"]):
                return self.reply(404, {"error": "no such image"})
            kind = BROWSER_TYPES.get(os.path.splitext(entry["file"])[1].lower(), "image/png")
            with open(entry["file"], "rb") as f:
                return self.reply(200, f.read(), kind)
        return self.reply(404, {"error": "not found"})

    def do_POST(self):
        global rev, last_request
        last_request = time.time()
        url = urlparse(self.path)
        query = parse_qs(url.query)
        if not self.allowed(query):
            return self.reply(403, {"error": "forbidden"})
        raw = self.body()
        if url.path == "/api/upload":
            # A pasted or dropped picture: kept in the inbox, then opened.
            ext = {"image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}.get(self.headers.get("Content-Type", ""), ".png")
            name = "".join(c for c in (query.get("name") or [""])[0] if c.isalnum() or c in "-_ .")[:60]
            stem = os.path.splitext(name)[0] or "pasted"
            path = os.path.join(DATA, "inbox", "%s-%s%s" % (stem, time.strftime("%Y%m%d-%H%M%S"), ext))
            with open(path, "wb") as f:
                f.write(raw)
            entry = add_path(path)
            return self.reply(200 if entry else 400, {"id": entry["id"]} if entry else {"error": "not an image"})
        if url.path == "/api/quit":
            # A newer server taking this one's place.
            self.reply(200, {"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        if url.path == "/api/clipboard":
            entry = from_clipboard()
            return self.reply(200 if entry else 400, {"id": entry["id"]} if entry else {"error": "no image on the clipboard"})
        try:
            data = json.loads(raw or b"{}")
        except ValueError:
            return self.reply(400, {"error": "bad json"})
        if url.path == "/api/add":
            opened, failed = [], []
            for path in data.get("paths") or []:
                entry = add_path(str(path), data.get("replaces"))
                (opened if entry else failed).append(str(path))
            return self.reply(200, {"opened": opened, "failed": failed})
        if url.path == "/api/remove":
            with lock:
                rev += 1
                images[:] = [one for one in images if one["id"] != data.get("id")]
                verdicts.pop(str(data.get("id")), None)
                keep()
            return self.reply(200, {"ok": True})
        if url.path == "/api/clear":
            with lock:
                rev += 1
                images.clear()
                verdicts.clear()
                keep()
            return self.reply(200, {"ok": True})
        if url.path == "/api/resolve":
            count = 0
            with lock:
                rev += 1
                for one in images:
                    if data.get("image") and plain(data["image"]) not in (plain(one["path"]), plain(one["name"])):
                        continue
                    for mark in data.get("marks") or []:
                        if isinstance(mark, dict) and isinstance(mark.get("mark"), int) and mark.get("status") in ("working", "done", "skipped"):
                            verdicts.setdefault(one["id"], {})[str(mark["mark"])] = {"status": mark["status"], "note": str(mark.get("note") or "")[:300]}
                            count += 1
                keep()
            return self.reply(200, {"count": count})
        if url.path == "/api/send":
            # What the person marked: each picture written out, and one message
            # left in the outbox for the mod of the session that asked.
            lines = []
            stamp = time.strftime("%Y%m%d-%H%M%S")
            items = data.get("images") or []
            for n, item in enumerate(items, 1):
                with lock:
                    entry = next((one for one in images if one["id"] == item.get("id")), None)
                if entry is None:
                    continue
                lines.append("%d. %s (%sx%s)" % (n, entry["name"], item.get("w"), item.get("h")))
                lines.append("   original: %s" % entry["path"])
                png = str(item.get("png") or "")
                if png.startswith("data:image/png;base64,"):
                    stem = "".join(c if c.isalnum() or c in "-_." else "-" for c in os.path.splitext(entry["name"])[0])[:60] or "image"
                    out = os.path.join(DATA, "out", "%s-marked-%s-%d.png" % (stem, stamp, n))
                    with open(out, "wb") as f:
                        f.write(base64.b64decode(png.split(",", 1)[1]))
                    lines.append("   annotated: %s" % out)
                if item.get("crop"):
                    lines.append("   the annotated PNG is cropped to %s: the part I mean" % item["crop"])
                for mark in item.get("marks") or []:
                    lines.append("   - %s" % str(mark)[:600])
            if not lines and not str(data.get("message") or "").strip():
                return self.reply(400, {"error": "nothing to send"})
            head = "Markup on %d image%s. Read each annotated PNG to see my marks. Coordinates are pixels in the original image, from its top-left corner." % (len(items), "" if len(items) == 1 else "s")
            tail = "As you act on a mark, report it with the mcp__markup__resolve tool (the original path, the mark number, and done or skipped). To show me a new version of an image, call mcp__markup__open with `replaces` set to the original path."
            parts = [str(data.get("message") or "").strip()] + ([head] + lines + [tail] if lines else [])
            text = "\n".join(p for p in parts if p)
            key = "".join(c for c in str(data.get("session") or "any") if c.isalnum())[:40] or "any"
            name = "%s-%d.json" % (key, int(time.time() * 1000))
            tmp = os.path.join(DATA, "outbox", "." + name)
            with open(tmp, "w") as f:
                json.dump({"text": text, "mode": "fill" if data.get("mode") == "fill" else "submit"}, f)
            os.replace(tmp, os.path.join(DATA, "outbox", name))
            return self.reply(200, {"ok": True})
        return self.reply(404, {"error": "not found"})


def bind():
    """The last run's port if it can be had, so an open canvas finds this one."""
    last = LAST.get("port")
    if isinstance(last, int):
        try:
            ask = urllib.request.Request("http://127.0.0.1:%d/api/quit" % last, data=b"{}", headers={"X-Token": TOKEN}, method="POST")
            urllib.request.urlopen(ask, timeout=1).read()
            time.sleep(0.4)
        except OSError:
            pass
    for port in ([last] if isinstance(last, int) else []) + [PREFERRED_PORT, 0]:
        for _ in range(5):
            try:
                return ThreadingHTTPServer(("127.0.0.1", port), Handler)
            except OSError:
                time.sleep(0.2)
    raise SystemExit(1)


def main():
    try:
        os.setsid()  # outlives the shell that started it
    except OSError:
        pass
    ThreadingHTTPServer.allow_reuse_address = True
    server = bind()
    server.daemon_threads = True
    info = INFO
    fd = os.open(info + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump({"port": server.server_address[1], "token": TOKEN, "pid": os.getpid(), "version": VERSION}, f)
    os.replace(info + ".tmp", info)

    def watch():
        while time.time() - last_request < IDLE_SECONDS:
            time.sleep(60)
        server.shutdown()

    threading.Thread(target=watch, daemon=True).start()
    server.serve_forever()


if __name__ == "__main__":
    main()
