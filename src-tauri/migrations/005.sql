-- Keep date-ranked FTS rowids stable. Display names for logical destinations
-- live once per node so renaming a branch is independent of its member count.
CREATE VIRTUAL TABLE places USING fts5(name,kind UNINDEXED,ref UNINDEXED,
    prefix='2 3',tokenize='unicode61 remove_diacritics 2');
INSERT INTO places(rowid,name,kind,ref) SELECT id,name,'folder',id FROM folders;
INSERT INTO places(rowid,name,kind,ref) SELECT -id,name,'collection',id FROM collections;

-- No extra filename copy. Explicit *substring* terms use this smaller index.
CREATE VIRTUAL TABLE name_parts USING fts5(name,content='',contentless_delete=1,tokenize='trigram');
INSERT INTO name_parts(rowid,name) SELECT id,name FROM assets;
CREATE VIRTUAL TABLE words USING fts5vocab(search,'row');
CREATE INDEX by_created ON assets(trashed,created,id);
CREATE INDEX by_pixels ON assets(trashed,(width*height),id);


-- Queue changes in ordinary tables. With trusted_schema off, virtual-table
-- writes stay in the enclosing Rust transaction rather than in triggers.
CREATE TABLE discovery_dirty(kind TEXT,id INTEGER,PRIMARY KEY(kind,id)) WITHOUT ROWID;
CREATE TRIGGER changed_folder AFTER UPDATE OF name ON folders BEGIN
 INSERT OR IGNORE INTO discovery_dirty VALUES('folder',new.id); END;
CREATE TRIGGER created_folder AFTER INSERT ON folders BEGIN
 INSERT OR IGNORE INTO discovery_dirty VALUES('folder',new.id); END;
CREATE TRIGGER deleted_folder AFTER DELETE ON folders BEGIN
 INSERT OR IGNORE INTO discovery_dirty VALUES('folder',old.id); END;
CREATE TRIGGER changed_collection AFTER UPDATE OF name ON collections BEGIN
 INSERT OR IGNORE INTO discovery_dirty VALUES('collection',new.id); END;
CREATE TRIGGER created_collection AFTER INSERT ON collections BEGIN
 INSERT OR IGNORE INTO discovery_dirty VALUES('collection',new.id); END;
CREATE TRIGGER deleted_collection AFTER DELETE ON collections BEGIN
 INSERT OR IGNORE INTO discovery_dirty VALUES('collection',old.id); END;
CREATE TRIGGER metadata_new AFTER INSERT ON metadata
 WHEN EXISTS(SELECT 1 FROM positions WHERE asset=new.asset AND ordering='added')
 OR EXISTS(SELECT 1 FROM assets WHERE id=new.asset AND trashed=1) BEGIN
 INSERT OR IGNORE INTO discovery_dirty VALUES('metadata',new.asset); END;
CREATE TRIGGER metadata_change AFTER UPDATE ON metadata BEGIN
 INSERT OR IGNORE INTO discovery_dirty VALUES('metadata',new.asset); END;
CREATE TRIGGER metadata_removed AFTER DELETE ON metadata BEGIN
 INSERT OR IGNORE INTO discovery_dirty VALUES('metadata',old.asset); END;
INSERT OR IGNORE INTO discovery_dirty SELECT 'metadata',asset FROM metadata
 WHERE coalesce(source,'')<>'' OR coalesce(extra,'')<>'';

CREATE TABLE discoveries(
 id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK(kind IN ('smart','saved')),
 name TEXT NOT NULL, category TEXT NOT NULL, icon TEXT NOT NULL,color TEXT NOT NULL,
 position INTEGER NOT NULL,version INTEGER NOT NULL,rule TEXT NOT NULL
);
CREATE INDEX discovery_order ON discoveries(kind,category,position,id);
CREATE TABLE discovery_links(
 kind TEXT, target INTEGER, owner INTEGER REFERENCES discoveries ON DELETE CASCADE,
 PRIMARY KEY(kind,target,owner)) WITHOUT ROWID;
CREATE INDEX links_owner ON discovery_links(owner);
CREATE TABLE search_history(query TEXT PRIMARY KEY,hits INTEGER NOT NULL,stamp INTEGER NOT NULL);
CREATE INDEX history_recent ON search_history(stamp DESC);
PRAGMA user_version=5;
