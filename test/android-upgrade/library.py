"""Build a synthetic library from the old APK's own schema and verify an upgrade."""
import json
import sqlite3
import sys
import zipfile
from pathlib import Path

mode, database, title, *source = sys.argv[1:]
path = Path(database)
if mode == "seed":
    if path.exists():
        raise FileExistsError(path)
    with zipfile.ZipFile(source[0]) as apk:
        schema = apk.read("assets/web/schema.sql").decode()
    db = sqlite3.connect(path)
    db.executescript(schema)
    db.execute("PRAGMA journal_mode=DELETE")
    db.execute("""INSERT INTO works(work_id,title,authors,summary,words,chapter_count,has_text,complete)
        VALUES ('345',?,'["Writer"]','A saved story.',2000,2,1,1)""", (title,))
    for number in (1, 2):
        db.execute("""INSERT INTO chapters(work_id,number,title,html,text,words)
            VALUES ('345',?,?, '<p>A quiet afternoon.</p>', 'A quiet afternoon.',1000)""",
                   (number, f"Page {number}"))
    db.execute("""INSERT INTO reading(work_id,chapter,offset,chapters_read,chapter_count,opened_at,updated_at)
        VALUES ('345',2,123,1,2,'2026-01-01','2026-01-01')""")
    db.execute("INSERT INTO reading_visits VALUES ('first','345','2026-01-01')")
    if title == 'Preview Orchard':
        db.execute("INSERT INTO folio_records VALUES ('note:1','345',?,1)",
                   (json.dumps({"text": "Saved in preview"}),))
    if title == 'Recovery Bay':
        db.execute("""INSERT INTO works(work_id,title,authors,words,chapter_count,has_text,complete)
            VALUES ('456','Pinned work','["Writer"]',1000,1,1,1)""")
        db.execute("""INSERT INTO chapters(work_id,number,html,text,words)
            VALUES ('456',1,'<p>Pinned copy.</p>','Pinned copy.',1000)""")
        db.execute("""UPDATE chapters SET html='<p>The second lantern is lit.</p>', text='The second lantern is lit.'
            WHERE work_id='345' AND number=2""")
        db.execute("UPDATE reading SET offset=0")
        workspace = {
            "active": "345", "reading": True, "closed": [],
            "tabs": [
                {"id": "456", "chapter": 1, "pin": True, "back": [], "forward": []},
                {"id": "345", "chapter": 2, "visit": "first", "back": [], "forward": []},
            ],
        }
        db.execute("INSERT INTO folio_records VALUES ('workspace',NULL,?,1)", (json.dumps(workspace),))
    db.execute("INSERT INTO chapter_fts(chapter_fts) VALUES('rebuild')")
    db.commit()
elif mode == "workspace":
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    data, changed = db.execute("SELECT body, changed FROM folio_records WHERE key='workspace'").fetchone()
    saved = json.loads(data)
    assert changed > 1, "the reader never persisted its workspace"
    assert saved["active"] == "345" and saved["reading"]
    assert [tab["id"] for tab in saved["tabs"]] == ["456", "345"]
    assert saved["tabs"][0]["pin"] and saved["tabs"][1]["chapter"] == 2
    assert db.execute("SELECT work_id,chapter FROM reading").fetchall() == [("345", 2)]
    assert db.execute("SELECT id FROM reading_visits").fetchall() == [("first",)]
    print("Verified the active chapter, pinned background tab, order and visit after Android restart")
elif mode == "check":
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    assert db.execute("SELECT title FROM works").fetchall() == [(title,)]
    assert db.execute("SELECT number, text FROM chapters ORDER BY number").fetchall() == [
        (1, "A quiet afternoon."), (2, "A quiet afternoon.")]
    assert db.execute("SELECT chapter, offset, chapters_read FROM reading").fetchall() == [(2, 123, 1)]
    assert db.execute("SELECT id FROM reading_visits").fetchall() == [("first",)]
    if source == ['v3']:
        assert not db.execute("SELECT name FROM sqlite_master WHERE name='folio_records'").fetchone()
    else:
        assert db.execute("SELECT value FROM meta WHERE key='folio.schema'").fetchone() == ("1",)
        note = db.execute("SELECT body FROM folio_records WHERE key='note:1'").fetchone()
        if title == 'Preview Orchard':
            assert json.loads(note[0])['text'] == 'Saved in preview'
        else:
            assert note is None
    print(f"Verified {title} after upgrade step")
else:
    raise ValueError(mode)
db.close()
