-- Parameters only. Originals remain content addressed and immutable.
CREATE TABLE image_recipes (
 id INTEGER PRIMARY KEY,
 source INTEGER REFERENCES managed(asset) ON DELETE CASCADE,
 name TEXT NOT NULL,
 recipe TEXT NOT NULL,
 saved INTEGER NOT NULL
);
CREATE INDEX recipes_by_source ON image_recipes(source,saved);
CREATE TABLE image_lineage (
 child INTEGER PRIMARY KEY REFERENCES managed(asset) ON DELETE CASCADE,
 source INTEGER NOT NULL REFERENCES managed(asset) ON DELETE CASCADE,
 recipe TEXT NOT NULL,
 CHECK(child<>source)
);
CREATE INDEX edits_by_source ON image_lineage(source);
PRAGMA user_version=10;
