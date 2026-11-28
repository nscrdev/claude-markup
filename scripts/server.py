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
VERSION = 5

lock = threading.Lock()
# Each chat has a canvas of its own: its open images, Claude's verdicts on
# their marks, and a count that moves when either changes. Keyed by the name
# the chat's mod gave its canvas page.
spaces = {}  # key -> {"images": [{id, path, name, file, before, v}], "verdicts": {image id: {mark id: {status, note}}}, "rev": n}
last_page = {}  # key -> when its canvas last asked for the state
last_request = time.time()

for sub in ("inbox", "out", "outbox", "cache"):
    os.makedirs(os.path.join(DATA, sub), exist_ok=True)

try:
    with open(STATE) as _f:
        _kept = json.load(_f)
    for _key, _one in (_kept.get("spaces") or {}).items():
        spaces[_key] = {"images": list(_one.get("images") or []), "verdicts": dict(_one.get("verdicts") or {}), "rev": 1}
    if _kept.get("images"):
        # Written before chats had canvases of their own: the first to ask takes it.
        spaces["_shared"] = {"images": list(_kept["images"]), "verdicts": dict(_kept.get("verdicts") or {}), "rev": 1}
except (OSError, ValueError, AttributeError):
    pass


def clean(key):
    return "".join(c for c in str(key or "") if c.isalnum())[:40] or "any"


def space(key):
    """The canvas of one chat; called with the lock held."""
    key = clean(key)
    if key not in spaces:
        spaces[key] = spaces.pop("_shared", None) or {"images": [], "verdicts": {}, "rev": 0}
    return spaces[key]


def keep():
    """Writes the open images down; called with the lock held."""
    with open(STATE + ".tmp", "w") as f:
        json.dump({"spaces": {k: {"images": v["images"], "verdicts": v["verdicts"]} for k, v in spaces.items() if v["images"]}}, f)
    os.replace(STATE + ".tmp", STATE)


def plain(text):
    """A name with its unusual spaces made ordinary ones: macOS writes a narrow
    no-break space into screenshot names, which rarely survives being retyped."""
    return "".join(" " if c in "\u202f\u00a0\u2009" else c for c in str(text))


def same(path):
    """A path spelled so two spellings of one file compare equal: on Windows
    `C:/a/b.png` and `c:\\a\\b.png` are the same file."""
    return os.path.normcase(os.path.normpath(plain(path)))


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


def add_path(key, path, before=None):
    """Opens one image file on a chat's canvas; returns its entry, or None if it is no image."""
    path = find(os.path.realpath(os.path.expanduser(path)))
    if os.path.isdir(path):
        found = None
        for name in sorted(os.listdir(path))[:200]:
            if name.lower().endswith(tuple(BROWSER_TYPES) + OTHER_TYPES):
                found = add_path(key, os.path.join(path, name)) or found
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
        if not os.path.exists(file) and not to_png(path, file):
            return None
    with lock:
        mine = space(key)
        images = mine["images"]
        mine["rev"] += 1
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

# Windows PowerShell 5.1 ships with every Windows and has System.Drawing and
# the clipboard; paths reach it in the environment, never in the script text.
WIN_TO_PNG = (
    "Add-Type -AssemblyName System.Drawing;"
    "$i = [System.Drawing.Image]::FromFile($env:MK_IN);"
    "try { $i.Save($env:MK_OUT, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $i.Dispose() }"
)
WIN_CLIP = (
    "Add-Type -AssemblyName System.Windows.Forms, System.Drawing;"
    "$c = [System.Windows.Forms.Clipboard];"
    "if ($c::ContainsImage()) { $i = $c::GetImage(); $i.Save($env:MK_OUT, [System.Drawing.Imaging.ImageFormat]::Png); $i.Dispose(); 'image' }"
    "elseif ($c::ContainsFileDropList()) { $c::GetFileDropList() | Select-Object -First 1 }"
    "else { exit 4 }"
)


def powershell(script, **env):
    """Runs a Windows PowerShell script with no window; its result."""
    return subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-Command", script],
        capture_output=True, text=True, env={**os.environ, **env},
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


def to_png(path, out):
    """Writes a PNG copy of an image the page cannot draw; True if it worked."""
    try:
        if sys.platform == "darwin":
            done = subprocess.run(["sips", "-s", "format", "png", path, "--out", out], capture_output=True)
        elif os.name == "nt":
            done = powershell(WIN_TO_PNG, MK_IN=path, MK_OUT=out)
        else:
            from PIL import Image  # optional elsewhere

            Image.open(path).save(out, "PNG")
            return True
    except (OSError, ImportError):
        return False
    return done.returncode == 0 and os.path.exists(out)


def from_clipboard(key):
    """Opens what the clipboard holds: a picture, or a copied image file."""
    out = os.path.join(DATA, "inbox", "clipboard-%s.png" % time.strftime("%Y%m%d-%H%M%S"))
    if os.name == "nt":
        got = powershell(WIN_CLIP, MK_OUT=out)
        said = got.stdout.strip()
        if got.returncode != 0 or not said:
            return None
        return add_path(key, out if said == "image" else said)
    if sys.platform != "darwin":
        return None
    if subprocess.run(CLIP_IMAGE + [out], capture_output=True).returncode == 0 and os.path.getsize(out) > 0:
        return add_path(key, out)
    if os.path.exists(out):
        os.remove(out)
    copied = subprocess.run(["osascript", "-e", "POSIX path of (the clipboard as «class furl»)"], capture_output=True, text=True)
    return add_path(key, copied.stdout.strip()) if copied.returncode == 0 and copied.stdout.strip() else None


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
        key = clean((query.get("s") or [""])[0])
        if url.path == "/api/ping":
            return self.reply(200, {"ok": True, "version": VERSION, "pages": 1 if time.time() - last_page.get(key, 0) < 4 else 0})
        if url.path == "/api/state":
            last_page[key] = time.time()
            with lock:
                mine = space(key)
                shown = [{k: v for k, v in one.items() if k != "file"} for one in mine["images"]]
                return self.reply(200, {"rev": mine["rev"], "images": shown, "verdicts": mine["verdicts"]})
        if url.path.startswith("/img/"):
            ident = url.path[5:]
            with lock:
                entry = next((one for one in space(key)["images"] if one["id"] == ident), None)
            if entry is None or not os.path.isfile(entry["file"]):
                return self.reply(404, {"error": "no such image"})
            kind = BROWSER_TYPES.get(os.path.splitext(entry["file"])[1].lower(), "image/png")
            with open(entry["file"], "rb") as f:
                return self.reply(200, f.read(), kind)
        return self.reply(404, {"error": "not found"})

    def do_POST(self):
        global last_request
        last_request = time.time()
        url = urlparse(self.path)
        query = parse_qs(url.query)
        if not self.allowed(query):
            return self.reply(403, {"error": "forbidden"})
        raw = self.body()
        key = clean((query.get("s") or [""])[0])
        if url.path == "/api/upload":
            # A pasted or dropped picture: kept in the inbox, then opened.
            ext = {"image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}.get(self.headers.get("Content-Type", ""), ".png")
            name = "".join(c for c in (query.get("name") or [""])[0] if c.isalnum() or c in "-_ .")[:60]
            stem = os.path.splitext(name)[0] or "pasted"
            path = os.path.join(DATA, "inbox", "%s-%s%s" % (stem, time.strftime("%Y%m%d-%H%M%S"), ext))
            with open(path, "wb") as f:
                f.write(raw)
            entry = add_path(key, path)
            return self.reply(200 if entry else 400, {"id": entry["id"]} if entry else {"error": "not an image"})
        if url.path == "/api/quit":
            # A newer server taking this one's place.
            self.reply(200, {"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        if url.path == "/api/clipboard":
            entry = from_clipboard(key)
            return self.reply(200 if entry else 400, {"id": entry["id"]} if entry else {"error": "no image on the clipboard"})
        try:
            data = json.loads(raw or b"{}")
        except ValueError:
            return self.reply(400, {"error": "bad json"})
        # The mod names its chat in the body; the page, in the address.
        if isinstance(data, dict) and data.get("session"):
            key = clean(data["session"])
        if url.path == "/api/add":
            opened, failed = [], []
            for path in data.get("paths") or []:
                entry = add_path(key, str(path), data.get("replaces"))
                (opened if entry else failed).append(str(path))
            return self.reply(200, {"opened": opened, "failed": failed})
        if url.path == "/api/remove":
            with lock:
                mine = space(key)
                mine["rev"] += 1
                mine["images"][:] = [one for one in mine["images"] if one["id"] != data.get("id")]
                mine["verdicts"].pop(str(data.get("id")), None)
                keep()
            return self.reply(200, {"ok": True})
        if url.path == "/api/clear":
            with lock:
                mine = space(key)
                mine["rev"] += 1
                mine["images"].clear()
                mine["verdicts"].clear()
                keep()
            return self.reply(200, {"ok": True})
        if url.path == "/api/resolve":
            count = 0
            with lock:
                mine = space(key)
                mine["rev"] += 1
                verdicts = mine["verdicts"]
                for one in mine["images"]:
                    if data.get("image") and same(data["image"]) not in (same(one["path"]), same(one["name"])):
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
                    entry = next((one for one in space(key)["images"] if one["id"] == item.get("id")), None)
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
    except (OSError, AttributeError):  # Windows has no setsid: the launcher detaches it
        pass
    # On Windows SO_REUSEADDR lets a second server take a port already in use,
    # so there the old server is asked to quit and the port is bound plainly.
    ThreadingHTTPServer.allow_reuse_address = os.name != "nt"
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
