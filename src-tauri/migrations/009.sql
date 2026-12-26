-- Sparse derived data. Opening a catalog never reads a managed font.
CREATE TABLE font_faces(
 asset INTEGER PRIMARY KEY REFERENCES managed ON DELETE CASCADE,
 version INTEGER NOT NULL,
 family TEXT COLLATE NOCASE, style TEXT COLLATE NOCASE,
 weight INTEGER, variable INTEGER, mono INTEGER,
 designer TEXT COLLATE NOCASE, manufacturer TEXT COLLATE NOCASE,
 details TEXT
);
CREATE INDEX font_family ON font_faces(family,weight,style);
CREATE INDEX font_weight ON font_faces(weight);
CREATE INDEX font_style ON font_faces(style);
CREATE INDEX font_variable ON font_faces(variable);
CREATE INDEX font_mono ON font_faces(mono);
CREATE INDEX font_designer ON font_faces(designer);
CREATE INDEX font_manufacturer ON font_faces(manufacturer);
CREATE TABLE font_scripts(
 asset INTEGER REFERENCES font_faces ON DELETE CASCADE,
 script TEXT COLLATE NOCASE, PRIMARY KEY(asset,script)
) WITHOUT ROWID;
CREATE INDEX font_script_lookup ON font_scripts(script,asset);
CREATE TRIGGER font_identity AFTER UPDATE OF digest,ext ON managed BEGIN
 DELETE FROM font_faces WHERE asset=new.asset;
END;
PRAGMA user_version=9;
