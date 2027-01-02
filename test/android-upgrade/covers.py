"""Exercise the Android image chooser and inspect the cover saved by WebView."""
import base64
import json
import re
import sqlite3
import struct
import zlib

from documents import PREVIEW, ROOT, find, prepare, publish, setup, shell, snapshot, start_fresh, tap


def large_png():
    # A 12 MP image that compresses well and needs no external photo or codec.
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", 4096, 3072, 8, 2, 0, 0, 0)
    row = b"\0" + b"\x62\xaa\xff" * 2048 + b"\x10\x99\x75" * 2048
    path = ROOT / "cover.png"
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
                     + chunk(b"IDAT", zlib.compress(row * 3072)) + chunk(b"IEND", b""))
    publish(path)


def saved_cover(name):
    db = sqlite3.connect(snapshot(name))
    row = db.execute("SELECT body FROM folio_records WHERE key='cover:345'").fetchone()
    db.close()
    return json.loads(row[0]) if row and row[0] else None


def open_actions():
    tap("Actions for Original shelf")


setup()
prepare("shelf.db", False)
large_png()
start_fresh("shelf.db")
tap("Library")
open_actions()
tap("Choose cover image")
find("cover.png")
shell("input", "keyevent", "KEYCODE_BACK")
open_actions()
tap("Choose cover image")
tap("cover.png")
find("Actions for Original shelf")
open_actions()
find("Restore illustrated cover")
uri = saved_cover("with-cover.db")
prefix, data = uri.split(",", 1)
assert prefix == "data:image/jpeg;base64"
jpeg = base64.b64decode(data, validate=True)
frame = re.search(rb"\xff[\xc0\xc2]..\x08(.{4})", jpeg, re.S)
assert frame and struct.unpack(">HH", frame[1]) == (540, 360)
shell("am", "start", "-W", "-n", PREVIEW + "/org.fanfolio.MainActivity")
find("Original shelf")
tap("Library")
open_actions()
tap("Restore illustrated cover")
find("Actions for Original shelf")
assert saved_cover("reset.db") is None
print("Cancelled, selected a 12 MP cover, checked the 360×540 JPEG, reopened and reset it")
