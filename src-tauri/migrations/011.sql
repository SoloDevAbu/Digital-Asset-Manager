-- Board and item IDs are independent from asset IDs. Remove links, never assets.
CREATE TABLE boards(
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
 favorite INTEGER NOT NULL DEFAULT 0, modified INTEGER NOT NULL, opened INTEGER NOT NULL,
 items INTEGER NOT NULL DEFAULT 0 CHECK(items BETWEEN 0 AND 20000),
 used INTEGER NOT NULL DEFAULT 0 CHECK(used BETWEEN 0 AND 33554432),
 revision INTEGER NOT NULL DEFAULT 0, background TEXT NOT NULL DEFAULT '#f5f3ee',
 viewport TEXT NOT NULL DEFAULT '{}', thumbnail TEXT NOT NULL DEFAULT '',
 cover INTEGER REFERENCES assets(id) ON DELETE SET NULL
);
CREATE INDEX board_recent ON boards(opened DESC,id);
CREATE INDEX board_modified ON boards(modified DESC,id);
CREATE INDEX board_cover ON boards(cover);
CREATE TABLE board_items(
 board INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
 uid TEXT NOT NULL, layer INTEGER NOT NULL, payload TEXT NOT NULL,
 asset INTEGER REFERENCES assets(id) ON DELETE SET NULL,
 font INTEGER REFERENCES assets(id) ON DELETE SET NULL,
 PRIMARY KEY(board,uid)
) WITHOUT ROWID;
CREATE INDEX board_layers ON board_items(board,layer,uid);
CREATE INDEX board_assets ON board_items(asset);
CREATE INDEX board_fonts ON board_items(font);
CREATE TRIGGER board_add AFTER INSERT ON board_items BEGIN
 UPDATE boards SET items=items+1, used=used+length(CAST(new.payload AS BLOB)) WHERE id=new.board;
END;
CREATE TRIGGER board_change AFTER UPDATE OF payload ON board_items BEGIN
 UPDATE boards SET used=used+length(CAST(new.payload AS BLOB))-length(CAST(old.payload AS BLOB)) WHERE id=new.board;
END;
CREATE TRIGGER board_remove AFTER DELETE ON board_items BEGIN
 UPDATE boards SET items=items-1, used=used-length(CAST(old.payload AS BLOB)) WHERE id=old.board;
END;
PRAGMA user_version=11;
