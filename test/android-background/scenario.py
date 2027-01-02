"""Run only in the fresh CI emulator, with the offline APK from build.sh."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import time

PACKAGE = "org.fanfolio.v6preview"
BASE = "/data/user/0/" + PACKAGE
FILES = BASE + "/files"
ROOT = Path(os.environ["RUNNER_TEMP"])
LIBRARY = Path(__file__).resolve().parents[1] / "android-upgrade/library.py"
SCENARIO = sys.argv[1]


def adb(*args, check=True):
    result = subprocess.run(["adb", *args], text=True, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, timeout=30)
    if check and result.returncode:
        print(result.stdout)
        result.check_returncode()
    return result.stdout.strip()


def shell(*args, **kwargs):
    return adb("shell", *args, **kwargs)


def events():
    lines = shell("cat", FILES + "/download-diagnostics/current.jsonl", check=False)
    return [json.loads(line) for line in lines.splitlines() if line.startswith("{") and line.endswith("}")]


def wait(event, timeout=75, after=0, **fields):
    names = (event,) if isinstance(event, str) else event
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        records = events()
        for i, record in enumerate(records[after:], start=after):
            if record["event"] in names and all(record["data"].get(k) == v for k, v in fields.items()):
                print("Observed", record["event"], fields, "pid", record["pid"], flush=True)
                return i + 1
        time.sleep(1)
    raise AssertionError((event, fields, "not seen after", after))


def start_reader():
    shell("am", "start", "-W", "-n", PACKAGE + "/org.fanfolio.MainActivity")
    for attempt in range(6):
        shell("rm", "-f", "/data/local/tmp/reader.xml")
        shell("uiautomator", "dump", "/data/local/tmp/reader.xml", check=False)
        if "The second lantern is lit" in shell("cat", "/data/local/tmp/reader.xml", check=False):
            print("Reader displays the saved second chapter", flush=True)
            return
    with (ROOT / "reader.png").open("wb") as image:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=image, check=True, timeout=20)
    from xml.etree import ElementTree
    nodes = ElementTree.fromstring(shell("cat", "/data/local/tmp/reader.xml"))
    raise AssertionError(("Active chapter missing", [(n.get("text"), n.get("bounds")) for n in nodes.iter("node") if n.get("text")]))


def install():
    if not (os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("ANDROID_SERIAL") == "emulator-5554"
            and shell("getprop", "ro.kernel.qemu") == "1" and adb("emu", "avd", "name").splitlines()[0] == "folio-background"
            and SCENARIO in ("renderer", "process", "discovery")):
        sys.exit("Dedicated offline emulator required")
    adb("root")
    adb("wait-for-device")
    shell("input", "keyevent", "82")
    apk = ROOT / "offline.apk"
    adb("install", "-g", str(apk))
    path = ROOT / "seed.db"
    subprocess.run([sys.executable, LIBRARY, "seed", path, "Original shelf" if SCENARIO == "discovery" else "Recovery Bay", apk], check=True)
    db = sqlite3.connect(path)
    queue = [{"author": "Fixture", "part": "works", "state": "running", "workIds": ["1", "2"],
              "total": 2, "open": False, "historyComplete": True}]
    if SCENARIO != "discovery":
        db.execute("INSERT INTO meta VALUES ('queue',?)", (json.dumps(queue),))
    db.commit()
    db.close()
    uid = int(shell("stat", "-c", "%u", BASE))
    assert uid >= 10000
    shell("mkdir", "-p", FILES)
    adb("push", str(path), FILES + "/archive.db")
    shell("touch", FILES + "/" + SCENARIO)
    if SCENARIO == "discovery":
        shell("touch", FILES + "/session")
    shell("chown", "-R", f"{uid}:{uid}", FILES)
    shell("restorecon", "-RF", FILES)


def verify():
    snapshot = ROOT / "result.db"
    shell("am", "force-stop", PACKAGE)
    adb("pull", FILES + "/archive.db", str(snapshot))
    if shell("test -s " + FILES + "/archive.db-wal && echo yes || echo no") == "yes":
        adb("pull", FILES + "/archive.db-wal", str(snapshot) + "-wal")
    db = sqlite3.connect(snapshot.as_uri() + "?mode=ro", uri=True)
    assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    job, = json.loads(db.execute("SELECT value FROM meta WHERE key='queue'").fetchone()[0])
    print("Persisted job", job)
    assert job["state"] == "done" and job["added"] == 2 and not job.get("failed")
    assert not job.get("workIds")
    saved = db.execute("SELECT work_id,number,text FROM chapters WHERE work_id IN ('1','2') ORDER BY work_id").fetchall()
    assert saved == [("1", 1, "Saved chapter 1."), ("2", 1, "Saved chapter 2.")], saved
    assert db.execute("SELECT count(*) FROM chapter_versions").fetchone() == (0,)
    db.close()
    subprocess.run([sys.executable, LIBRARY, "workspace", snapshot, "Recovery Bay"], check=True)


def run():
    start_reader()
    wait("foreground_started", paused=False)
    wait("wake_acquired", held=True)
    wait("fixture_request", number=1)
    shell("am", "send-trim-memory", PACKAGE, "RUNNING_CRITICAL")
    wait("trim_memory", 10, level=15)
    shell("input", "keyevent", "KEYCODE_HOME")
    stopped = wait("activity_stop", 15)
    shell("touch", FILES + "/proceed")
    first = wait("queue_progress", 30, stopped, added=1)
    second = wait("fixture_request", 165, first, number=2)
    reopened = False
    if SCENARIO == "renderer":
        wait("fixture_renderer_termination", 15, second, requested=True)
        lost = wait("renderer_gone", 15, second)
    else:
        wait("fixture_process_exit", 10, second)
        lost = wait("service_command", 65, second, restart=True)
        decision = wait(("foreground_started", "foreground_denied"), 15, lost)
        result = events()[decision - 1]
        if result["event"] == "foreground_denied":
            # Some Android 15 builds refuse a sticky restart. Only an explicit
            # platform refusal may take this path. A stalled worker still fails.
            assert result["data"]["exceptionClass"] == "android.app.ForegroundServiceStartNotAllowedException"
            lost = wait("service_destroy", 15, decision)
            journal = events()
            assert not any(r["event"] in ("activity_resume", "wake_acquired", "fixture_request")
                           for r in journal[second:])
            print("Android denied the background restart. Reopening the app to continue the saved queue.")
            reopened = True
            start_reader()
            wait("foreground_started", 30, lost, paused=False)
    wait("js_ready", 60, lost)
    final = wait("queue_progress", 165, lost, added=2)
    wait("wake_released", 35, final)
    wait("service_destroy", 35, final)
    journal = events()
    assert sum(r["event"] == "activity_resume" for r in journal[stopped:]) == int(reopened)
    assert sum(r["event"] == "foreground_denied" for r in journal) == int(reopened)
    assert not any(r["event"] in ("fixture_unexpected_request", "uncaught_exception", "watchdog_interrupted",
                                  "js_error", "js_rejection") for r in journal)
    requests = [r["data"]["number"] for r in journal if r["event"] == "fixture_request"]
    assert requests == [1, 2, 2], requests
    assert (journal[first - 1]["pid"] != journal[final - 1]["pid"]) == (SCENARIO == "process")
    if reopened:
        print("Both works completed after reopening. Only the interrupted request repeated.")
    else:
        print("Both works completed in background. Only the interrupted request repeated.")
        start_reader()
    verify()


def discovery():
    sys.path.insert(0, str(LIBRARY.parent))
    from documents import tap, find, prepare, settings

    def launch():
        shell("am", "start", "-W", "-n", PACKAGE + "/org.fanfolio.MainActivity")

    shell("wm", "size", "1400x2400")
    shell("wm", "density", "240")
    prepare("places.db", True, apk=ROOT / "offline.apk")
    launch()
    find("Original shelf")
    tap("Explore")
    tap("AO3")
    find("Signed in to AO3")
    settings()
    tap("Transfer preview reading data")
    tap("places.db")
    find("Original shelf")
    wait("library_import_done")
    tap("Explore")
    tap("AO3")
    find("Signed in to AO3")
    tap("Search AO3")
    wait("fixture_discovery", search=True, signed=True, offline=False)
    find("Harbour lights")
    tap("Read")
    # Let the regular request clock run between the search and the work.
    wait("fixture_discovery", 110, search=False, signed=True, offline=False)
    find("The keeper lights the lamp.")

    # Android delivers a work link to the existing reader activity. Hold the
    # response until the progress sheet is visible, then check the real details.
    shell("am", "start", "-W", "-a", "android.intent.action.VIEW", "-d",
          "https://archiveofourown.org/works/790", "-n", PACKAGE + "/org.fanfolio.MainActivity")
    find("Downloading story")
    shell("touch", FILES + "/open-link")
    find("Across the water")
    find("1 chapter saved on this device")
    tap("Back")
    find("The keeper lights the lamp.")
    shell("am", "force-stop", PACKAGE)
    shell("touch", FILES + "/offline")
    launch()
    find("The keeper lights the lamp.")
    tap("Back")
    tap("Settings")
    tap("Archive account")
    tap("Sign out")
    find("Sign in")
    shell("am", "force-stop", PACKAGE)
    shell("rm", FILES + "/offline")
    launch()
    find("Original shelf")
    tap("Explore")
    tap("AO3")
    find("Public works")
    tap("Search AO3")
    wait("fixture_discovery", 110, search=True, signed=False, offline=False)
    find("No matching works found.")
    assert len([r for r in events() if r["event"] == "fixture_discovery"]) == 4
    print("Signed-in search, restricted download, offline cold start and signed-out search passed")


install()
try:
    if SCENARIO == "discovery":
        discovery()
    else:
        run()
except Exception:
    for item in events()[-80:]:
        print(item["event"], item["pid"], item["data"])
    print(shell("logcat", "-b", "crash", "-d", "-t", "40", check=False))
    raise
