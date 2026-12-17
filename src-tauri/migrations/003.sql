-- Cover the workbench's alternate orderings. SQLite can scan each in reverse.
-- Cover file-size grouping in filename order without a second name index.
DROP INDEX by_name;
CREATE INDEX by_name ON assets(trashed,name COLLATE NOCASE,id,bytes);
CREATE INDEX by_modified ON assets(trashed, modified DESC, id DESC);
CREATE INDEX by_size ON assets(trashed, bytes, id);
CREATE INDEX by_width ON assets(trashed, width, id);
CREATE INDEX by_height ON assets(trashed, height, id);
CREATE INDEX by_ratio ON assets(trashed, (1.0*width/nullif(height,0)), id);
CREATE INDEX by_type ON assets(trashed, format, id);
PRAGMA user_version=3;
