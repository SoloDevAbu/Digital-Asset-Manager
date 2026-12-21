-- Sparse, versioned derived data. No migration-time reads of assets or originals.
CREATE TABLE color_analysis(
 asset INTEGER PRIMARY KEY REFERENCES assets ON DELETE CASCADE,
 version INTEGER NOT NULL, stamp TEXT NOT NULL,
 brightness INTEGER, saturation INTEGER, gray INTEGER, warmth INTEGER
);
CREATE INDEX color_brightness ON color_analysis(version,brightness);
CREATE INDEX color_saturation ON color_analysis(version,saturation);
CREATE INDEX color_gray ON color_analysis(version,gray);
CREATE INDEX color_warmth ON color_analysis(version,warmth);
CREATE TABLE swatches(
 asset INTEGER NOT NULL REFERENCES color_analysis ON DELETE CASCADE,
 slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 7),
 rgb INTEGER NOT NULL, share INTEGER NOT NULL CHECK(share BETWEEN 0 AND 10000),
 l INTEGER NOT NULL, a INTEGER NOT NULL, b INTEGER NOT NULL,
 cell INTEGER NOT NULL,
 PRIMARY KEY(asset,slot)
) WITHOUT ROWID;
CREATE INDEX color_cells ON swatches(cell,l,a,b,share);
CREATE TRIGGER color_invalidate AFTER UPDATE OF version ON color_analysis WHEN old.version<>new.version BEGIN
 DELETE FROM swatches WHERE asset=new.asset;
END;
CREATE TABLE color_queue(asset INTEGER PRIMARY KEY REFERENCES managed(asset) ON DELETE CASCADE);
CREATE TRIGGER queue_image AFTER INSERT ON managed WHEN new.mime LIKE 'image/%' BEGIN
 INSERT OR IGNORE INTO color_queue VALUES(new.asset);
END;
INSERT INTO preferences VALUES('color_epoch','0');
PRAGMA user_version=7;
