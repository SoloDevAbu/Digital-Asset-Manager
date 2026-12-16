-- Store only managed asset information here. Legacy rows never authorize file removal.
CREATE TABLE managed(
 asset INTEGER PRIMARY KEY REFERENCES assets ON DELETE CASCADE,
 digest TEXT UNIQUE NOT NULL, ext TEXT NOT NULL, mime TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'ready'
);
CREATE TABLE pending(digest TEXT PRIMARY KEY, ext TEXT NOT NULL);
CREATE TABLE sequence(id INTEGER PRIMARY KEY CHECK(id=1), last_id INTEGER NOT NULL, revision INTEGER NOT NULL);
INSERT INTO sequence VALUES(1,0,0);

-- Positions are stable, including after a removal. Skip at most 511 live rows.
CREATE TABLE spans(ordering TEXT, block INTEGER, n INTEGER NOT NULL,
 PRIMARY KEY(ordering,block)) WITHOUT ROWID;
INSERT INTO spans SELECT ordering,pos>>9,count(*) FROM positions WHERE ordering!='name' GROUP BY ordering,pos>>9;
CREATE TRIGGER span_add AFTER INSERT ON positions WHEN new.ordering!='name' BEGIN
 INSERT INTO spans VALUES(new.ordering,new.pos>>9,1)
 ON CONFLICT(ordering,block) DO UPDATE SET n=n+1;
END;
CREATE TRIGGER span_remove AFTER DELETE ON positions WHEN old.ordering!='name' BEGIN
 UPDATE spans SET n=n-1 WHERE ordering=old.ordering AND block=old.pos>>9;
 DELETE FROM spans WHERE ordering=old.ordering AND block=old.pos>>9 AND n=0;
END;

CREATE VIRTUAL TABLE archived USING fts5(name,tags,description,asset UNINDEXED,pos UNINDEXED,untagged UNINDEXED,prefix='2 3');
INSERT INTO archived(rowid,name,tags,description,asset,pos,untagged)
 SELECT asset,name,tags,description,asset,-asset-1,-asset-1 FROM search
 WHERE rowid>(SELECT total FROM counts WHERE scope='all');
DELETE FROM search WHERE rowid>(SELECT total FROM counts WHERE scope='all');
-- Only the partial hour at the rolling cutoff needs an asset range count.
CREATE TABLE hours(hour INTEGER PRIMARY KEY, n INTEGER NOT NULL);
INSERT INTO hours SELECT added/3600,count(*) FROM assets WHERE trashed=0 GROUP BY added/3600;
CREATE TRIGGER hour_add AFTER INSERT ON assets WHEN new.trashed=0 BEGIN
 INSERT INTO hours VALUES(new.added/3600,1) ON CONFLICT(hour) DO UPDATE SET n=n+1;
END;
CREATE TRIGGER hour_move AFTER UPDATE OF trashed ON assets WHEN new.trashed!=old.trashed BEGIN
 INSERT INTO hours VALUES(new.added/3600,1-2*new.trashed) ON CONFLICT(hour) DO UPDATE SET n=n+excluded.n;
END;
PRAGMA user_version=2;
