// Version 1 of the personal library. One independent record per note,
// collection, chapter anchor, cover, or daily activity row. Null is a tombstone.
export const FOLIO_SCHEMA = `
CREATE TABLE IF NOT EXISTS folio_records (
  key TEXT PRIMARY KEY, work_id TEXT, body TEXT, changed INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS folio_owner ON folio_records(work_id);
INSERT OR IGNORE INTO meta(key,value) VALUES ('folio.schema','1');
`;

export const MERGE_PERSONAL = `INSERT OR REPLACE INTO folio_records(key,work_id,body,changed)
 SELECT r.key,r.work_id,r.body,r.changed FROM incoming.folio_records r
 WHERE (r.work_id IS NULL OR EXISTS (SELECT 1 FROM works w WHERE w.work_id=r.work_id))
 AND NOT EXISTS (SELECT 1 FROM main.folio_records f WHERE f.key=r.key AND f.changed>=r.changed)`;

export const WRITE_PERSONAL =
  'INSERT OR REPLACE INTO folio_records(key,work_id,body,changed) VALUES (?,?,?,?)';
