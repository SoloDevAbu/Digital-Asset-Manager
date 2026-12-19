-- Folder relationships remain logical. No file paths are stored here.
ALTER TABLE folders ADD COLUMN color TEXT NOT NULL DEFAULT '#e4a44e';
ALTER TABLE folders ADD COLUMN icon TEXT NOT NULL DEFAULT 'folder';
ALTER TABLE folders ADD COLUMN rank REAL NOT NULL DEFAULT 0;
ALTER TABLE folders ADD COLUMN expanded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE folders ADD COLUMN uses INTEGER NOT NULL DEFAULT 0;
ALTER TABLE folders ADD COLUMN nested INTEGER NOT NULL DEFAULT 0;
UPDATE folders SET rank=id,uses=(SELECT count(*) FROM assets WHERE folder=folders.id AND trashed=0);
CREATE INDEX folder_order ON folders(parent,rank,id);
CREATE INDEX folder_title ON folders(name COLLATE NOCASE);

ALTER TABLE collections ADD COLUMN parent INTEGER REFERENCES collections;
ALTER TABLE collections ADD COLUMN rank REAL NOT NULL DEFAULT 0;
ALTER TABLE collections ADD COLUMN expanded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE collections ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE collections ADD COLUMN cover INTEGER REFERENCES assets ON DELETE SET NULL;
ALTER TABLE collections ADD COLUMN uses INTEGER NOT NULL DEFAULT 0;
UPDATE collections SET rank=id,uses=(SELECT count(*) FROM asset_collections c JOIN assets a ON a.id=c.asset
 WHERE c.collection=collections.id AND a.trashed=0);
CREATE INDEX collection_order ON collections(parent,rank,id);
CREATE INDEX collection_title ON collections(name COLLATE NOCASE);
CREATE INDEX covers ON collections(cover);

ALTER TABLE tags ADD COLUMN normalized TEXT;
ALTER TABLE tags ADD COLUMN color TEXT NOT NULL DEFAULT '#8676db';
ALTER TABLE tags ADD COLUMN category TEXT NOT NULL DEFAULT '';
ALTER TABLE tags ADD COLUMN touched INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tags ADD COLUMN uses INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX tag_prefix ON tags(normalized);
CREATE INDEX tag_group ON tags(category,normalized);
CREATE INDEX tag_popular ON tags(uses DESC,normalized);
CREATE INDEX tag_recent ON tags(touched DESC,normalized);
UPDATE tags SET uses=(SELECT count(*) FROM asset_tags t JOIN assets a ON a.id=t.asset
 WHERE t.tag=tags.id AND a.trashed=0);
DELETE FROM counts WHERE scope GLOB 'tag:*' OR scope GLOB 'folder:*';

CREATE TABLE labels(id INTEGER PRIMARY KEY,name TEXT NOT NULL,color TEXT NOT NULL,uses INTEGER DEFAULT 0 NOT NULL);
INSERT INTO labels(id,name,color) VALUES(1,'Red','#e35959'),(2,'Orange','#f38835'),(3,'Yellow','#e6b82c'),
 (4,'Green','#39ac7c'),(5,'Blue','#528beb'),(6,'Purple','#9863de'),(7,'Gray','#88909f');
CREATE TABLE asset_labels(asset INTEGER PRIMARY KEY REFERENCES assets ON DELETE CASCADE,label INTEGER NOT NULL REFERENCES labels);
CREATE INDEX by_label ON asset_labels(label);
CREATE INDEX by_rating ON ratings(stars,asset);
CREATE TABLE viewed(asset INTEGER PRIMARY KEY REFERENCES assets ON DELETE CASCADE, stamp INTEGER NOT NULL);
CREATE INDEX last_view ON viewed(stamp DESC,asset DESC);

-- Added and untagged share a stable coordinate, even across removal and restoration.
DELETE FROM positions WHERE ordering='untagged';
INSERT INTO positions SELECT 'untagged',pos,asset FROM positions p WHERE ordering='added'
 AND NOT EXISTS(SELECT 1 FROM asset_tags t WHERE t.asset=p.asset);
UPDATE counts SET total=(SELECT count(*) FROM positions WHERE ordering='untagged') WHERE scope='untagged';
INSERT INTO counts SELECT 'unrated',count(*) FROM assets a WHERE trashed=0 AND NOT EXISTS(SELECT 1 FROM ratings r WHERE r.asset=a.id);
INSERT INTO counts SELECT 'unorganized',count(*) FROM assets a WHERE trashed=0 AND folder IS NULL
 AND NOT EXISTS(SELECT 1 FROM asset_collections c WHERE c.asset=a.id);

CREATE TRIGGER org_new AFTER INSERT ON assets WHEN new.trashed=0 BEGIN
 UPDATE counts SET total=total+1 WHERE scope='unrated' OR (scope='unorganized' AND new.folder IS NULL);
 UPDATE folders SET uses=uses+1 WHERE id=new.folder;
END;
CREATE TRIGGER org_folder AFTER UPDATE OF folder ON assets WHEN new.trashed=0 AND old.folder IS NOT new.folder BEGIN
 UPDATE folders SET uses=uses-1 WHERE id=old.folder;
 UPDATE folders SET uses=uses+1 WHERE id=new.folder;
 UPDATE counts SET total=total+(new.folder IS NULL)-(old.folder IS NULL)
 WHERE scope='unorganized' AND NOT EXISTS(SELECT 1 FROM asset_collections WHERE asset=new.id);
END;
CREATE TRIGGER org_visibility AFTER UPDATE OF trashed ON assets WHEN new.trashed!=old.trashed BEGIN
 UPDATE counts SET total=total+1-2*new.trashed WHERE scope='unrated' AND NOT EXISTS(SELECT 1 FROM ratings WHERE asset=new.id);
 UPDATE counts SET total=total+1-2*new.trashed WHERE scope='unorganized' AND new.folder IS NULL
 AND NOT EXISTS(SELECT 1 FROM asset_collections WHERE asset=new.id);
 UPDATE folders SET uses=uses+1-2*new.trashed WHERE id=new.folder;
 UPDATE collections SET uses=uses+1-2*new.trashed WHERE id IN (SELECT collection FROM asset_collections WHERE asset=new.id);
 UPDATE tags SET uses=uses+1-2*new.trashed WHERE id IN (SELECT tag FROM asset_tags WHERE asset=new.id);
 UPDATE labels SET uses=uses+1-2*new.trashed WHERE id=(SELECT label FROM asset_labels WHERE asset=new.id);
END;

CREATE TRIGGER rating_add AFTER INSERT ON ratings WHEN (SELECT trashed FROM assets WHERE id=new.asset)=0 BEGIN
 UPDATE counts SET total=total-1 WHERE scope='unrated';
END;
CREATE TRIGGER rating_remove AFTER DELETE ON ratings WHEN (SELECT trashed FROM assets WHERE id=old.asset)=0 BEGIN
 UPDATE counts SET total=total+1 WHERE scope='unrated';
END;
CREATE TRIGGER member_add AFTER INSERT ON asset_collections WHEN (SELECT trashed FROM assets WHERE id=new.asset)=0 BEGIN
 UPDATE collections SET uses=uses+1 WHERE id=new.collection;
 UPDATE counts SET total=total-1 WHERE scope='unorganized' AND (SELECT folder FROM assets WHERE id=new.asset) IS NULL
 AND NOT EXISTS(SELECT 1 FROM asset_collections WHERE asset=new.asset AND collection!=new.collection);
END;
CREATE TRIGGER member_remove AFTER DELETE ON asset_collections WHEN (SELECT trashed FROM assets WHERE id=old.asset)=0 BEGIN
 UPDATE collections SET uses=uses-1 WHERE id=old.collection;
 UPDATE counts SET total=total+1 WHERE scope='unorganized' AND (SELECT folder FROM assets WHERE id=old.asset) IS NULL
 AND NOT EXISTS(SELECT 1 FROM asset_collections WHERE asset=old.asset);
END;
CREATE TRIGGER tag_add AFTER INSERT ON asset_tags WHEN (SELECT trashed FROM assets WHERE id=new.asset)=0 BEGIN
 UPDATE tags SET uses=uses+1 WHERE id=new.tag;
 DELETE FROM positions WHERE asset=new.asset AND ordering='untagged';
 UPDATE counts SET total=total-changes() WHERE scope='untagged';
END;
CREATE TRIGGER tag_remove AFTER DELETE ON asset_tags WHEN (SELECT trashed FROM assets WHERE id=old.asset)=0 BEGIN
 UPDATE tags SET uses=uses-1 WHERE id=old.tag;
 INSERT INTO positions SELECT 'untagged',pos,asset FROM positions WHERE asset=old.asset AND ordering='added'
 AND NOT EXISTS(SELECT 1 FROM asset_tags WHERE asset=old.asset);
 UPDATE counts SET total=total+changes() WHERE scope='untagged';
END;
CREATE TRIGGER label_add AFTER INSERT ON asset_labels WHEN (SELECT trashed FROM assets WHERE id=new.asset)=0 BEGIN
 UPDATE labels SET uses=uses+1 WHERE id=new.label;
END;
CREATE TRIGGER label_remove AFTER DELETE ON asset_labels WHEN (SELECT trashed FROM assets WHERE id=old.asset)=0 BEGIN
 UPDATE labels SET uses=uses-1 WHERE id=old.label;
END;

-- A single transaction per user gesture. Persist only changed values.
CREATE TABLE edits(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,applied INTEGER NOT NULL DEFAULT 1, n INTEGER NOT NULL DEFAULT 0);
CREATE TABLE deltas(edit INTEGER REFERENCES edits ON DELETE CASCADE, target INTEGER, field INTEGER, prior, updated,
 PRIMARY KEY(edit,target,field)) WITHOUT ROWID;
PRAGMA user_version=4;
