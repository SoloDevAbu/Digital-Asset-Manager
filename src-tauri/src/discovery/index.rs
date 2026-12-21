use super::*;

pub fn install(db: &Connection) -> Result<()> {
    db.execute_batch(include_str!("../../migrations/005.sql"))?;
    db.execute_batch(include_str!("../../migrations/006.sql"))?;
    flush(db)
}
pub fn flush(db: &Connection) -> Result<()> {
    if !db
        .prepare_cached("SELECT 1 FROM discovery_dirty LIMIT 1")?
        .exists([])?
    {
        return Ok(());
    }
    db.execute_batch("
    DELETE FROM places WHERE rowid IN (SELECT CASE kind WHEN 'folder' THEN id ELSE -id END FROM discovery_dirty WHERE kind!='metadata');
    INSERT INTO places(rowid,name,kind,ref) SELECT d.id,f.name,'folder',f.id FROM discovery_dirty d CROSS JOIN folders f ON f.id=d.id WHERE d.kind='folder';
    INSERT INTO places(rowid,name,kind,ref) SELECT -d.id,c.name,'collection',c.id FROM discovery_dirty d CROSS JOIN collections c ON c.id=d.id WHERE d.kind='collection';")?;
    for (table,keys) in [
        ("search","SELECT p.pos+1 FROM discovery_dirty d CROSS JOIN positions p ON p.asset=d.id AND p.ordering='added' WHERE d.kind='metadata'"),
        ("archived","SELECT id FROM discovery_dirty WHERE kind='metadata'")
    ] {
        db.execute_batch(&format!("UPDATE {table} SET description=concat_ws(' ',(SELECT concat_ws(' ',m.description,m.source,m.extra) FROM metadata m WHERE m.asset={table}.asset),(SELECT group_concat(searchable,' ') FROM properties WHERE asset={table}.asset)) WHERE rowid IN ({keys});"))?;
    }
    db.execute("DELETE FROM discovery_dirty", [])?;
    Ok(())
}

pub(super) fn verify(db: &Connection) -> Result<()> {
    for t in ["search", "archived", "places", "name_parts"] {
        db.execute_batch(&format!("INSERT INTO {t}({t}) VALUES('integrity-check');"))?;
    }
    let stale:bool=db.query_row("
    SELECT EXISTS(SELECT 1 FROM assets a LEFT JOIN positions p ON p.asset=a.id AND p.ordering='added'
     LEFT JOIN search s ON s.rowid=p.pos+1 LEFT JOIN archived z ON z.rowid=a.id
     LEFT JOIN name_parts n ON n.rowid=a.id
     WHERE n.rowid IS NULL OR (a.trashed=0 AND (s.asset IS NOT a.id OR s.name IS NOT a.name))
       OR (a.trashed=1 AND (z.asset IS NOT a.id OR z.name IS NOT a.name)))
     OR (SELECT count(*) FROM search)+(SELECT count(*) FROM archived)<>(SELECT count(*) FROM assets)
     OR (SELECT count(*) FROM name_parts)<>(SELECT count(*) FROM assets)
     OR (SELECT count(*) FROM places)<>(SELECT count(*) FROM folders)+(SELECT count(*) FROM collections)
     OR EXISTS(SELECT 1 FROM folders f LEFT JOIN places p ON p.rowid=f.id WHERE p.name IS NOT f.name)
     OR EXISTS(SELECT 1 FROM collections c LEFT JOIN places p ON p.rowid=-c.id WHERE p.name IS NOT c.name)",[],|r|r.get(0))?;
    ensure!(!stale, "Search rows are out of sync. Rebuild the index.");
    Ok(())
}

// Never discard the last working index on a failed rebuild. Keep archived
// coordinates when available, including those of legacy positive date ranks.
pub(super) fn rebuild(db: &Connection) -> Result<()> {
    db.execute_batch("
    CREATE TEMP TABLE old_positions AS SELECT rowid AS id,pos FROM archived;
    CREATE UNIQUE INDEX temp.old_key ON old_positions(id);
    DELETE FROM search; DELETE FROM archived; DELETE FROM places;
    INSERT INTO name_parts(name_parts) VALUES('delete-all');
    INSERT INTO name_parts(rowid,name) SELECT id,name FROM assets;
    INSERT INTO places(rowid,name,kind,ref) SELECT id,name,'folder',id FROM folders;
    INSERT INTO places(rowid,name,kind,ref) SELECT -id,name,'collection',id FROM collections;
    INSERT INTO search(rowid,name,tags,description,asset)
    SELECT p.pos+1,a.name,(SELECT group_concat(t.name,' ') FROM asset_tags x JOIN tags t ON t.id=x.tag WHERE x.asset=a.id),
      concat_ws(' ',m.description,m.source,m.extra,(SELECT group_concat(searchable,' ') FROM properties WHERE asset=a.id)),a.id
    FROM positions p CROSS JOIN assets a ON a.id=p.asset LEFT JOIN metadata m ON m.asset=a.id
    WHERE p.ordering='added' AND a.trashed=0 ORDER BY p.pos;
    INSERT INTO archived(rowid,name,tags,description,asset,pos)
    SELECT a.id,a.name,(SELECT group_concat(t.name,' ') FROM asset_tags x JOIN tags t ON t.id=x.tag WHERE x.asset=a.id),
      concat_ws(' ',m.description,m.source,m.extra,(SELECT group_concat(searchable,' ') FROM properties WHERE asset=a.id)),a.id,coalesce(p.pos,-a.id-1)
    FROM assets a LEFT JOIN metadata m ON m.asset=a.id LEFT JOIN old_positions p ON p.id=a.id WHERE a.trashed=1;
    DROP TABLE old_positions;
    DELETE FROM discovery_dirty;
    UPDATE sequence SET revision=revision+1;")?;
    verify(db)
}
