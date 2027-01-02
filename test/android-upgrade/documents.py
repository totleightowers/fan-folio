"""Exercise the signed Preview's system picker with two synthetic libraries."""
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time
from xml.etree import ElementTree

PREVIEW = "org.fanfolio.v6preview"
ROOT = Path(os.environ["RUNNER_TEMP"])
FIXTURE = Path(__file__).with_name("library.py")


def adb(*args):
    return subprocess.check_output(["adb", *args], text=True, timeout=30).strip()


def shell(*args):
    return adb("shell", *args)


def screen():
    # The emulator can reclaim the inspector during a cold WebView start.
    # Retry only the read, never the tap or the import.
    deadline = time.monotonic() + 40
    while True:
        try:
            # A null accessibility root can return success without updating
            # the dump. Never act on the previous screen during a transition.
            xml = shell("file=/data/local/tmp/display.xml; : > $file; "
                        "uiautomator dump $file >/dev/null && cat $file")
            if xml:
                break
        except subprocess.CalledProcessError as error:
            if error.returncode != 137:
                raise
        if time.monotonic() >= deadline:
            raise AssertionError("Android accessibility tree still unavailable after 40 seconds")
        time.sleep(2)
    nodes = ElementTree.fromstring(xml)
    return [(label.strip(), node.get("bounds")) for node in nodes.iter("node")
            for label in (node.get("text"), node.get("content-desc")) if label]


def find(label, tap=False):
    # Match visible text even when WebView includes the button's subtitle.
    navigated = False
    for attempt in range(6):
        rows = screen()
        for text, bounds in sorted(rows, key=lambda row: row[0].casefold() != label.casefold()):
            if re.match(re.escape(label) + r"(?:$|[\s,])", text, re.I):
                x1, y1, x2, y2 = map(int, re.findall(r"-?\d+", bounds))
                if x2 <= x1 or y2 <= y1:
                    continue
                if tap:
                    shell("input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))
                print("Tapped" if tap else "Observed", label, flush=True)
                return
        if not navigated and label.endswith((".db", ".png")):
            labels = [text for text, _ in rows]
            if "Downloads" in labels and "Settings" not in labels:
                find("Downloads", tap=True)
                navigated = True
            elif "Show roots" in labels:
                find("Show roots", tap=True)
                find("Downloads", tap=True)
                navigated = True
        time.sleep(0.6)
    raise AssertionError((label, rows))


def tap(text):
    find(text, tap=True)


def prepare(name, incoming, apk=ROOT / "beta2.apk", padding=0):
    path = ROOT / name
    subprocess.run([sys.executable, FIXTURE, "seed", path, "Other library" if incoming else "Original shelf",
                    apk], check=True)
    db = sqlite3.connect(path)
    if padding:
        db.execute("CREATE TABLE padding (bytes BLOB)")
        db.execute("INSERT INTO padding VALUES (zeroblob(?))", (padding,))
    queue = [{"author": "Fixture", "part": "works", "state": "paused",
              "workIds": ["790" if incoming else "789"], "total": 1, "open": False, "historyComplete": True}]
    db.execute("INSERT INTO meta VALUES ('queue',?)", (json.dumps(queue),))
    if incoming:
        db.execute("UPDATE reading SET chapter=1,offset=456,chapters_read=0,updated_at='2026-02-01'")
        db.execute("INSERT INTO reading_visits VALUES ('second','345','2026-02-01')")
        db.execute("UPDATE chapters SET html='<p>Replacement</p>', text='Replacement'")
        db.execute("INSERT INTO chapter_fts(chapter_fts) VALUES('rebuild')")
        db.execute("INSERT INTO folio_records VALUES ('note:added','345',?,2)",
                   (json.dumps({"text": "Transferred note", "ch": 1}),))
        db.execute("INSERT INTO folio_records VALUES ('anchor:345','345',?,2)",
                   (json.dumps({"chapter": 1, "y": 456, "at": 1769904000000}),))
    else:
        db.execute("INSERT INTO folio_records VALUES ('note:kept','345',?,1)",
                   (json.dumps({"text": "Original note", "ch": 2}),))
    db.execute("INSERT INTO meta(key,value) VALUES ('test-local',?)", (name,))
    db.commit()
    db.close()
    publish(path)


def publish(path):
    name = path.name
    adb("push", str(path), "/sdcard/Download/" + name)
    shell("am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
          "-d", "file:///sdcard/Download/" + name)


def verify(path):
    db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
    assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    assert db.execute("SELECT title FROM works").fetchall() == [("Original shelf",)]
    assert db.execute("SELECT DISTINCT text FROM chapters").fetchall() == [("A quiet afternoon.",)]
    assert db.execute("SELECT chapter,offset FROM reading").fetchall() == [(1, 456)]
    assert db.execute("SELECT id FROM reading_visits ORDER BY id").fetchall() == [("first",), ("second",)]
    assert db.execute("SELECT value FROM meta WHERE key='test-local'").fetchone() == ("shelf.db",)
    job, = json.loads(db.execute("SELECT value FROM meta WHERE key='queue'").fetchone()[0])
    assert job["state"] == "paused" and job["workIds"] == ["789"], job
    records = {key: json.loads(body) for key, body in db.execute("SELECT key,body FROM folio_records WHERE body IS NOT NULL")}
    assert records["note:kept"]["text"] == "Original note"
    assert records["note:added"]["text"] == "Transferred note"
    assert records["anchor:345"]["y"] == 456
    db.close()
    print("Checked text, notes, position, visits, paused download and local metadata in", path.name, flush=True)


def start_fresh(document):
    shell("pm", "clear", PREVIEW)
    shell("pm", "grant", PREVIEW, "android.permission.POST_NOTIFICATIONS")
    shell("am", "start", "-W", "-n", PREVIEW + "/org.fanfolio.MainActivity")
    tap("Import your library")
    tap(document)
    find("Original shelf")


def settings():
    tap("Settings")
    tap("Library & backup")


def snapshot(name):
    path = ROOT / name
    shell("am", "force-stop", PREVIEW)
    source = "/data/user/0/" + PREVIEW + "/files/archive.db"
    adb("pull", source, str(path))
    if shell("test -s " + source + "-wal && echo yes || echo no") == "yes":
        adb("pull", source + "-wal", str(path) + "-wal")
    return path


def setup(apk=ROOT / "beta2.apk"):
    if not (os.environ.get("GITHUB_ACTIONS") == "true"
            and os.environ.get("ANDROID_SERIAL") == "emulator-5554"
            and shell("getprop", "ro.kernel.qemu") == "1"
            and adb("emu", "avd", "name").splitlines()[0] == "folio-upgrade"):
        sys.exit("This test only runs on the dedicated disposable emulator")
    adb("root")
    adb("wait-for-device")
    shell("input", "keyevent", "82")
    adb("install", "-r", "-g", str(apk))
    shell("wm", "size", "1400x2400")
    shell("wm", "density", "240")


if __name__ == "__main__":
    setup()
    prepare("shelf.db", False)
    prepare("places.db", True)
    start_fresh("shelf.db")
    for repeat in range(2):
        settings()
        tap("Transfer preview reading data")
        tap("places.db")
        find("Original shelf")
    settings()
    tap("Back up library")
    find("Save")
    shell("input", "keyevent", "KEYCODE_BACK")
    if any(text.casefold() == 'save' for text, _ in screen()):
        shell("input", "keyevent", "KEYCODE_BACK")
    find("Backup cancelled.")
    tap("Back up library")
    tap("Save")
    find("Backed up.")
    backup = shell("ls /sdcard/Download/fanfolio-*.db")
    assert re.fullmatch(r"/sdcard/Download/fanfolio-[\d-]+\.db", backup), backup
    adb("pull", backup, str(ROOT / "export.db"))
    verify(ROOT / "export.db")
    start_fresh(Path(backup).name)
    verify(snapshot("restored.db"))
