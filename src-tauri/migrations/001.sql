PRAGMA application_id = 1145130289;
CREATE TABLE libraries(id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE preferences(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE folders(id INTEGER PRIMARY KEY, name TEXT NOT NULL, parent INTEGER REFERENCES folders);
CREATE INDEX folder_parent ON folders(parent);
CREATE TABLE collections(id INTEGER PRIMARY KEY, name TEXT NOT NULL, rule TEXT);
CREATE TABLE assets(
 id INTEGER PRIMARY KEY, folder INTEGER REFERENCES folders, name TEXT NOT NULL, path TEXT UNIQUE NOT NULL,
 format TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL,
 added INTEGER NOT NULL, created INTEGER NOT NULL, modified INTEGER NOT NULL,
 trashed INTEGER NOT NULL DEFAULT 0, preview INTEGER
);
CREATE INDEX by_date ON assets(trashed,added DESC,id DESC);
CREATE INDEX by_name ON assets(trashed,name COLLATE NOCASE,id);
CREATE INDEX by_folder ON assets(folder,trashed,added DESC,id DESC);
CREATE INDEX by_format ON assets(format,trashed,added DESC,id DESC);
CREATE TABLE asset_collections(asset INTEGER REFERENCES assets ON DELETE CASCADE, collection INTEGER REFERENCES collections ON DELETE CASCADE, PRIMARY KEY(asset,collection)) WITHOUT ROWID;
CREATE INDEX collection_assets ON asset_collections(collection,asset);
CREATE TABLE tags(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE asset_tags(asset INTEGER REFERENCES assets ON DELETE CASCADE, tag INTEGER REFERENCES tags ON DELETE CASCADE, PRIMARY KEY(asset,tag)) WITHOUT ROWID;
CREATE INDEX tag_assets ON asset_tags(tag,asset);
CREATE TABLE favorites(asset INTEGER PRIMARY KEY REFERENCES assets ON DELETE CASCADE);
CREATE TABLE ratings(asset INTEGER PRIMARY KEY REFERENCES assets ON DELETE CASCADE, stars INTEGER NOT NULL CHECK(stars BETWEEN 1 AND 5));
CREATE TABLE metadata(asset INTEGER PRIMARY KEY REFERENCES assets ON DELETE CASCADE, description TEXT, source TEXT, extra TEXT);
CREATE TABLE thumbnails(preview INTEGER NOT NULL, edge INTEGER NOT NULL, version TEXT NOT NULL, bytes INTEGER NOT NULL, accessed INTEGER NOT NULL, PRIMARY KEY(preview,edge)) WITHOUT ROWID;
CREATE TABLE cache_usage(id INTEGER PRIMARY KEY CHECK(id=1), bytes INTEGER NOT NULL);
INSERT INTO cache_usage VALUES(1,0);
CREATE TRIGGER cache_add AFTER INSERT ON thumbnails BEGIN
 UPDATE cache_usage SET bytes=bytes+new.bytes;
END;
CREATE TRIGGER cache_remove AFTER DELETE ON thumbnails BEGIN
 UPDATE cache_usage SET bytes=bytes-old.bytes;
END;
CREATE INDEX evict ON thumbnails(accessed);
CREATE VIRTUAL TABLE search USING fts5(name,tags,description,asset UNINDEXED,prefix='2 3',tokenize='unicode61 remove_diacritics 2');
-- Generated in the same transaction as bulk asset changes. Positions are zero based.
CREATE TABLE positions(ordering TEXT NOT NULL, pos INTEGER NOT NULL, asset INTEGER NOT NULL REFERENCES assets ON DELETE CASCADE, PRIMARY KEY(ordering,pos)) WITHOUT ROWID;
CREATE INDEX asset_positions ON positions(asset);
CREATE TABLE counts(scope TEXT PRIMARY KEY, total INTEGER NOT NULL);
INSERT INTO counts VALUES ('all',0),('trash',0),('untagged',0),('favorites',0);
CREATE TRIGGER star AFTER INSERT ON favorites BEGIN
 UPDATE counts SET total=total+1 WHERE scope='favorites' AND (SELECT trashed FROM assets WHERE id=new.asset)=0;
END;
CREATE TRIGGER unstar AFTER DELETE ON favorites BEGIN
 UPDATE counts SET total=total-1 WHERE scope='favorites' AND (SELECT trashed FROM assets WHERE id=old.asset)=0;
END;
PRAGMA user_version = 1;
