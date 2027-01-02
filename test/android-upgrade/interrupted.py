"""Stop the signed app during a real picker copy, before SQLite opens it."""
import sqlite3
import subprocess

from documents import PREVIEW, ROOT, find, prepare, settings, setup, shell, snapshot, start_fresh, tap, verify

setup()
prepare("shelf.db", False)
prepare("large.db", True, padding=128 * 1024 * 1024)
start_fresh("shelf.db")
settings()
tap("Import library")
find("large.db")

# Watch on the emulator. A round trip through the host for each poll could
# miss the entire copy. Require evidence that only part of the file arrived.
stage = f"/data/user/0/{PREVIEW}/files/incoming.db"
pid = int(shell("pidof", PREVIEW))
watch = f"""
    while [ ! -s {stage} ]; do sleep 0.01; done
    kill -STOP {pid} && stat -c %s {stage}
"""
with subprocess.Popen(["adb", "shell", "timeout 35 sh -c '" + watch + "'"], stdout=subprocess.PIPE, text=True) as watcher:
    try:
        tap("large.db")
        size = int(watcher.communicate(timeout=40)[0])
    finally:
        watcher.kill()
        shell("am", "force-stop", PREVIEW)
total = (ROOT / "large.db").stat().st_size
assert 0 < size < total, (size, total)
print("Interrupted after", size, "of", total, "bytes")
shell("am", "start", "-W", "-n", PREVIEW + "/org.fanfolio.MainActivity")
find("Original shelf")
shell("test ! -e " + stage)
db = sqlite3.connect(snapshot("after-stop.db"))
assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
assert db.execute("SELECT chapter,offset FROM reading").fetchall() == [(2, 123)]
assert db.execute("SELECT key FROM folio_records WHERE key LIKE 'note:%'").fetchall() == [("note:kept",)]
db.close()

shell("am", "start", "-W", "-n", PREVIEW + "/org.fanfolio.MainActivity")
find("Original shelf")
settings()
tap("Transfer preview reading data")
tap("large.db")
find("Original shelf")
verify(snapshot("retried.db"))
