"""Repair a duplicate and a standalone import in the disposable Android emulator."""
import json
import os
import sqlite3
import subprocess
import sys
from documents import ROOT, PREVIEW, FIXTURE, adb, shell, settings, tap, find


def seed(apk):
    path = ROOT / "shelf.db"
    subprocess.run([sys.executable, FIXTURE, "seed", path, "Original shelf", apk], check=True)
    db = sqlite3.connect(path)
    db.execute("UPDATE works SET source='ao3',in_bookmarks=1")
    for old, target in (("epub-one", "345"), ("epub-two", "678")):
        pages = [
            f'<h3><a href="https://archiveofourown.org/works/{target}">Bay</a> by Writer</h3><p>Chapters: 2/2</p>',
            '<div class="notes module"><h3>Notes:</h3><p>Thanks for reading.</p></div>',
            *[f'<div id="chapter-{i}"><h3 class="title">Chapter {i}</h3><!--main content-->'
              f'<div class="userstuff module"><p>Lantern {i}</p></div></div>' for i in (1, 2)],
            '<div id="work_endnotes"><p>Closing note.</p></div>',
        ]
        db.execute("""INSERT INTO works(work_id,title,authors,chapter_count,source,has_text)
            VALUES (?,'Bay','["Writer"]',5,'epub',1)""", (old,))
        for number, html in enumerate(pages, 1):
            db.execute("INSERT INTO chapters(work_id,number,html,text) VALUES (?,?,?,'oldspine')",
                       (old, number, html))
        db.execute("INSERT INTO reading(work_id,chapter,offset,chapters_read) VALUES (?,?,42,0)",
                   (old, 1 if target == "345" else 4))
        db.execute("INSERT INTO reading_visits VALUES (?,?, '2026-01-02')", (old, old))
        db.execute("INSERT INTO folio_records VALUES (?,?,?,1)", ("note:" + old, old, json.dumps(
            {"workId": old, "ch": 4, "text": "Beacon"})))
    db.execute("INSERT INTO folio_records VALUES ('collection:1',NULL,?,1)",
               (json.dumps({"key": "1", "name": "Saved", "ids": ["345", "epub-one", "epub-two"]}),))
    db.execute("INSERT INTO chapter_fts(chapter_fts) VALUES('rebuild')")
    db.commit()
    db.close()
    # Model an existing Preview library. The separate documents scenario
    # covers the system file picker, which repair never needs.
    base = "/data/user/0/" + PREVIEW
    uid = int(shell("stat", "-c", "%u", base))
    assert uid >= 10000
    files = base + "/files"
    shell("mkdir", "-p", files)
    adb("push", str(path), files + "/archive.db")
    shell("chown", "-R", f"{uid}:{uid}", files)
    shell("restorecon", "-RF", files)


def verify():
    shell("am", "force-stop", PREVIEW)
    source = "/data/user/0/" + PREVIEW + "/files/archive.db"
    path = ROOT / "fixed.db"
    adb("pull", source, str(path))
    if shell("test -s " + source + "-wal && echo yes || echo no") == "yes":
        adb("pull", source + "-wal", str(path) + "-wal")
    db = sqlite3.connect(path)
    assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    assert db.execute("SELECT work_id,chapter_count,in_bookmarks FROM works ORDER BY 1").fetchall() == [
        ("345", 2, 1), ("678", 2, 0)]
    assert db.execute("SELECT work_id,chapter,offset FROM reading ORDER BY 1").fetchall() == [
        ("345", 2, 123), ("678", 2, 42)]
    assert db.execute("SELECT work_id FROM reading_visits ORDER BY 1").fetchall() == [
        ("345",), ("345",), ("678",)]
    assert db.execute("SELECT DISTINCT text FROM chapters WHERE work_id='345'").fetchall() == [
        ("A quiet afternoon.",)]
    assert db.execute("SELECT count(*) FROM chapter_fts WHERE chapter_fts MATCH 'oldspine'").fetchone() == (0,)
    assert db.execute("SELECT count(*) FROM chapter_fts WHERE chapter_fts MATCH 'lantern'").fetchone() == (2,)
    versions = db.execute("SELECT text FROM chapter_versions WHERE work_id='345' ORDER BY number").fetchall()
    assert len(versions) == 2 and 'Thanks for reading.' in versions[0][0] and 'Closing note.' in versions[1][0]
    items = {k: json.loads(v) for k, v in db.execute("SELECT key,body FROM folio_records WHERE body IS NOT NULL")}
    assert items["collection:1"]["ids"] == ["345", "678"]
    for name, work in (("one", "345"), ("two", "678")):
        note = items["note:epub-" + name]
        assert note["workId"] == work and note["ch"] == 2
    db.close()
    print("Verified chapters, versions, progress, visits, notes, collection and search index")


if __name__ == "__main__":
    if not (os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("ANDROID_SERIAL") == "emulator-5554"
            and shell("getprop", "ro.kernel.qemu") == "1" and adb("emu", "avd", "name").splitlines()[0] == "folio-upgrade"):
        sys.exit("Dedicated emulator required")
    apk = ROOT / "preview.apk"
    adb("root")
    adb("wait-for-device")
    shell("input", "keyevent", "82")
    adb("install", "-g", str(apk))
    shell("wm", "size", "1400x2400")
    shell("wm", "density", "240")
    seed(apk)
    shell("am", "start", "-W", "-n", PREVIEW + "/org.fanfolio.MainActivity")
    find("Original shelf")
    settings()
    tap("Repair EPUBs")
    find("2 repaired")
    tap("Repair EPUBs")
    find("No matching EPUBs need repair.")
    verify()
