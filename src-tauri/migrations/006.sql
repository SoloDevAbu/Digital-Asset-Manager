-- Sparse, library-local additions. Existing assets and indexed text need no backfill.
CREATE TABLE original_names(asset INTEGER PRIMARY KEY REFERENCES assets ON DELETE CASCADE, filename TEXT NOT NULL);
CREATE TABLE fields(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
 kind TEXT NOT NULL, options TEXT NOT NULL, rank INTEGER NOT NULL, hidden INTEGER NOT NULL);
CREATE TABLE properties(asset INTEGER REFERENCES assets ON DELETE CASCADE, key TEXT NOT NULL,
 field INTEGER REFERENCES fields ON DELETE CASCADE, value TEXT NOT NULL, searchable TEXT NOT NULL,
 PRIMARY KEY(asset,key)) WITHOUT ROWID;
CREATE INDEX property_values ON properties(key,searchable COLLATE NOCASE,asset);
CREATE INDEX field_members ON properties(field,asset) WHERE field IS NOT NULL;
CREATE TRIGGER property_add AFTER INSERT ON properties BEGIN
 INSERT OR IGNORE INTO discovery_dirty VALUES('metadata',new.asset); END;
CREATE TRIGGER property_change AFTER UPDATE ON properties BEGIN
 INSERT OR IGNORE INTO discovery_dirty VALUES('metadata',new.asset); END;
CREATE TRIGGER property_remove AFTER DELETE ON properties BEGIN
 INSERT OR IGNORE INTO discovery_dirty VALUES('metadata',old.asset); END;
PRAGMA user_version=6;
