-- Sparse derived rows. A negative version records a failed attempt.
CREATE TABLE IF NOT EXISTS ai_vectors(
 asset INTEGER PRIMARY KEY REFERENCES managed(asset) ON DELETE CASCADE,
 version INTEGER NOT NULL, embedding BLOB,
 CHECK((version < 0 AND embedding IS NULL) OR (version > 0 AND embedding IS NOT NULL AND length(embedding)=512))
);
CREATE TABLE IF NOT EXISTS ai_suggestions(
 asset INTEGER REFERENCES ai_vectors(asset) ON DELETE CASCADE,
 label TEXT NOT NULL, score REAL NOT NULL, decision TEXT,
 PRIMARY KEY(asset,label)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ai_review ON ai_suggestions(label,asset) WHERE decision IS NULL;
CREATE TABLE IF NOT EXISTS ai_ocr(
 asset INTEGER PRIMARY KEY REFERENCES managed(asset) ON DELETE CASCADE,
 version INTEGER NOT NULL, confidence REAL, bytes INTEGER NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS ai_text USING fts5(body, tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS ai_clear AFTER DELETE ON ai_ocr BEGIN
 DELETE FROM ai_text WHERE rowid=old.asset;
 UPDATE preferences SET value=value+1 WHERE key='color_epoch';
END;
CREATE TRIGGER IF NOT EXISTS ai_invalidate AFTER UPDATE OF digest ON managed WHEN new.digest<>old.digest BEGIN
 DELETE FROM ai_vectors WHERE asset=new.asset;
 DELETE FROM ai_ocr WHERE asset=new.asset;
END;
PRAGMA user_version=12;
