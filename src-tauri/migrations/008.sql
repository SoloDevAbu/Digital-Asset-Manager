-- Share color_queue for import work. No startup scan or backfill.
CREATE TABLE fingerprints(
 asset INTEGER PRIMARY KEY REFERENCES managed ON DELETE CASCADE,
 version INTEGER NOT NULL, stamp TEXT NOT NULL,
 bits BLOB CHECK(length(bits)=16), rgb INTEGER
);
CREATE INDEX fingerprint_version ON fingerprints(version,asset) WHERE bits IS NOT NULL;
CREATE TABLE dismissed(
 anchor INTEGER REFERENCES managed ON DELETE CASCADE,
 member INTEGER REFERENCES managed ON DELETE CASCADE,
 PRIMARY KEY(anchor,member), CHECK(anchor<member)
) WITHOUT ROWID;
CREATE INDEX dismissed_member ON dismissed(member,anchor);
CREATE TABLE prevented(
 id INTEGER PRIMARY KEY, asset INTEGER REFERENCES managed ON DELETE CASCADE,
 filename TEXT NOT NULL, checked INTEGER NOT NULL
);
CREATE INDEX prevented_asset ON prevented(asset);
CREATE TABLE verified(asset INTEGER PRIMARY KEY REFERENCES managed ON DELETE CASCADE, stamp TEXT NOT NULL);
CREATE TRIGGER reset_identity AFTER UPDATE OF digest,ext ON managed BEGIN
 DELETE FROM fingerprints WHERE asset=new.asset;
 DELETE FROM verified WHERE asset=new.asset;
 DELETE FROM dismissed WHERE anchor=new.asset OR member=new.asset;
 DELETE FROM prevented WHERE asset=new.asset;
 INSERT OR IGNORE INTO color_queue SELECT new.asset WHERE new.mime LIKE 'image/%';
END;
PRAGMA user_version=8;
