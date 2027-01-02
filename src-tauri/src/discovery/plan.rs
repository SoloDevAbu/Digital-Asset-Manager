use super::*;
use parser::{literal, term};

pub struct Plan {
    pub predicate: String,
    pub ordering: Option<String>,
    pub args: Vec<String>,
    pub from: String,
}
pub fn compile(db: &Connection, q: &Query) -> Result<Plan> {
    build_plan(db, q, false)
}
pub fn catalog_plan(db: &Connection, q: &Query) -> Result<Plan> {
    build_plan(db, q, true)
}
fn build_plan(db: &Connection, q: &Query, catalog: bool) -> Result<Plan> {
    fn conjunction(rule: &Rule) -> bool {
        !rule.exclude && rule.field != Field::Any && rule.children.iter().all(conjunction)
    }
    let mut children = parser::parse(&q.text)?;
    if let Some(rule) = &q.rules {
        children.push(rule.clone());
    }
    // With a positive text constraint, probe the rating of each surviving
    // candidate instead of building a second library-wide list of ratings.
    let probe_rating = children
        .iter()
        .any(|r| r.field == Field::Text && !r.exclude);
    let mut plan = Builder {
        probe_rating,
        db,
        args: vec![],
        trash: q.scope == "trash",
        fuzzy: q.fuzzy,
        nodes: 0,
        scores: vec![],
        join: (catalog
            && children.iter().all(conjunction)
            && q.group.is_empty()
            && (q.relevance || (q.order == "added" && q.direction != "asc")))
            .then(String::new),
    };
    let predicate = plan.build(&Rule::group(children.clone()), 0)?;
    let order = if !plan.scores.is_empty()
        && q.group.is_empty()
        && (q.relevance || (q.order == "added" && q.direction != "asc"))
    {
        Some(format!("{} ASC, id DESC", plan.scores.join(" + ")))
    } else if q.relevance && q.group.is_empty() {
        children.iter().find(|r|r.field==Field::Text && !r.exclude).map(|r|{
            let s=plan.put(r.value.clone());
            let prefix=plan.put(format!("{}%",like(&r.value)));
            let tags=plan.put(format!("tags : {}*",literal(&r.value)));
            let tags_query = postings(plan.trash);
            format!("CASE WHEN name={s} COLLATE NOCASE THEN 0 WHEN name LIKE {prefix} ESCAPE '\\' THEN 1 WHEN id IN ({tags_query}{tags}) THEN 2 ELSE 3 END, added DESC,id DESC")
        })
    } else {
        None
    };
    let mut from = plan.join.unwrap_or_default();
    if !from.is_empty() {
        from.push_str(" GROUP BY asset) CROSS JOIN assets ON id=candidate");
    }
    Ok(Plan {
        predicate,
        ordering: order,
        args: plan.args,
        from,
    })
}

// A MATCH can read just the posting list. Reading the unindexed asset
// column instead forces FTS5 to fetch the full document for every hit.
// Active rowids are added positions + 1 (including negative ranks).
fn postings(trash: bool) -> &'static str {
    if trash {
        "SELECT rowid FROM archived WHERE archived MATCH "
    } else {
        "SELECT p.asset FROM search CROSS JOIN positions p ON p.ordering='added' AND p.pos=search.rowid-1 WHERE search MATCH "
    }
}

fn like(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

fn number(field: Field, raw: &str) -> Result<f64> {
    let s = raw.trim().to_ascii_lowercase();
    let (mut value, mut scale) = (s.as_str(), 1.);
    if field == Field::Size {
        for (unit, power) in [("kb", 1), ("mb", 2), ("gb", 3), ("tb", 4), ("b", 0)] {
            if let Some(n) = s.strip_suffix(unit) {
                value = n.trim();
                scale = 1024_f64.powi(power);
                break;
            }
        }
    }
    if field == Field::Resolution {
        if let Some(n) = s.strip_suffix("mp") {
            value = n.trim();
            scale = 1e6
        }
    }
    if field == Field::Ratio {
        if let Some((a, b)) = s.split_once(':') {
            value = a;
            scale = 1. / b.parse::<f64>().context("Use a ratio such as 16:9")?
        }
    }
    let n = value
        .parse::<f64>()
        .context("Enter a number with a supported unit")?
        * scale;
    ensure!(n.is_finite() && (0.0..=9e18).contains(&n), "Invalid number");
    ensure!(
        field != Field::Rating || (n <= 5. && n.fract() == 0.),
        "Rating must be from 0 to 5"
    );
    Ok(n)
}
fn positive(s: &str) -> Result<bool> {
    match s.to_ascii_lowercase().as_str() {
        "true" | "yes" | "1" => Ok(true),
        "false" | "no" | "0" => Ok(false),
        _ => bail!("Choose true or false"),
    }
}
pub(super) fn relation(field: Field) -> Option<&'static str> {
    match field {
        Field::Folder | Field::Nested => Some("folders"),
        Field::Tag => Some("tags"),
        Field::Collection => Some("collections"),
        Field::Label => Some("labels"),
        _ => None,
    }
}
struct Builder<'a> {
    db: &'a Connection,
    probe_rating: bool,
    args: Vec<String>,
    trash: bool,
    fuzzy: bool,
    nodes: usize,
    scores: Vec<String>,
    join: Option<String>,
}
impl Builder<'_> {
    fn put(&mut self, s: String) -> &'static str {
        self.args.push(s);
        "?"
    }
    fn build(&mut self, r: &Rule, depth: usize) -> Result<String> {
        use Field::*;
        self.nodes += 1;
        ensure!(
            depth <= 7 && self.nodes <= 80,
            "Use at most six nested groups and 80 conditions"
        );
        ensure!(
            r.value.len() <= 512
                && r.end.len() <= 120
                && !r.value.contains('\0')
                && !r.end.contains('\0'),
            "Invalid or oversized filter"
        );
        let v = r.value.trim();
        let field = r.field;
        if matches!(field, All | Any) {
            ensure!(
                r.op == Op::Eq && !r.children.is_empty() && r.id.is_none(),
                "Add a condition to each group"
            );
            let parts = r
                .children
                .iter()
                .map(|c| self.build(c, depth + 1))
                .collect::<Result<Vec<_>>>()?;
            let join = if field == All { " AND " } else { " OR " };
            return Ok(format!(
                "{}({})",
                if r.exclude { "NOT " } else { "" },
                parts.join(join)
            ));
        }
        ensure!(
            r.children.is_empty()
                && (r.id.is_none()
                    || field == Custom
                    || relation(field).is_some() && r.op == Op::Eq),
            "Invalid rule structure"
        );
        ensure!(
            r.op == Op::Empty || !v.is_empty() || r.id.is_some(),
            "Enter a value for {field:?}"
        );
        let cmp = match r.op {
            Op::Eq => "=",
            Op::Gt => ">",
            Op::Ge => ">=",
            Op::Lt => "<",
            Op::Le => "<=",
            Op::Between => "BETWEEN",
            _ => "",
        };
        let sql = match field {
            All | Any => unreachable!(),
            Color | Dominant | Palette | Grayscale | Temperature | Brightness | Saturation
            | Indexed => return chroma::match_rule(r, cmp, &mut self.scores, self.join.as_mut()),
            Text => {
                ensure!(
                    matches!(r.op, Op::Prefix | Op::Phrase | Op::Contains | Op::Eq),
                    "Choose a text match"
                );
                if r.op == Op::Contains || !v.chars().any(char::is_alphanumeric) {
                    self.pattern("name", v, Op::Contains)?
                } else {
                    let expr = term(self.db, r, self.fuzzy)?;
                    self.args.extend([expr.clone(), expr.clone(), expr]);
                    let postings = postings(self.trash);
                    format!("id IN ({postings}?
                        UNION ALL SELECT a.id FROM places p CROSS JOIN assets a ON a.folder=p.ref WHERE places MATCH ? AND p.kind='folder'
                        UNION ALL SELECT m.asset FROM places p CROSS JOIN asset_collections m ON m.collection=p.ref WHERE places MATCH ? AND p.kind='collection')")
                }
            }
            Ocr => {
                ensure!(r.op == Op::Eq, "Use equals for OCR");
                self.put(literal(v));
                "id IN (SELECT rowid FROM ai_text WHERE ai_text MATCH ?)".to_owned()
            }
            Notes | Author | Copyright | License | Custom => {
                let key = match field {
                    Custom => format!(
                        "c{}",
                        r.id.filter(|n| *n > 0).context("Choose a custom field")?
                    ),
                    _ => format!("{field:?}").to_lowercase(),
                };
                self.put(key);
                if r.op == Op::Empty {
                    "id NOT IN (SELECT asset FROM properties WHERE key=?)".into()
                } else {
                    let pred = self.pattern("searchable", v, r.op)?;
                    format!("id IN (SELECT asset FROM properties WHERE key=? AND {pred})")
                }
            }
            Name | Description | Source | Extra => {
                let col = match field {
                    Name => "name",
                    Source => "source",
                    Extra => "extra",
                    _ => "description",
                };
                let pred = self.pattern(col, v, r.op)?;
                if field == Name {
                    pred
                } else if r.op == Op::Empty {
                    format!("id NOT IN (SELECT asset FROM metadata WHERE NOT ({pred}))")
                } else {
                    format!("id IN (SELECT asset FROM metadata WHERE {pred})")
                }
            }
            Family | Style | Designer | Manufacturer | Script => {
                let column = match field {
                    Family => "family",
                    Style => "style",
                    Designer => "designer",
                    Manufacturer => "manufacturer",
                    _ => "script",
                };
                let pred = self.pattern(column, v, r.op)?;
                if field == Script {
                    format!("id IN (SELECT asset FROM font_scripts JOIN font_faces USING(asset) WHERE version=1 AND {pred})")
                } else {
                    format!("id IN (SELECT asset FROM font_faces WHERE version=1 AND {pred})")
                }
            }
            Character => {
                ensure!(r.op == Op::Eq, "Choose a character or Unicode code point");
                let cp = if v.chars().count() == 1 {
                    v.chars().next().unwrap()
                } else {
                    v.strip_prefix("U+")
                        .or_else(|| v.strip_prefix("u+"))
                        .and_then(|s| u32::from_str_radix(s, 16).ok())
                        .and_then(char::from_u32)
                        .context("Enter one character or U+0041")?
                };
                self.put((cp as u32).to_string());
                "id IN (SELECT asset FROM font_faces WHERE version=1 AND EXISTS(SELECT 1 FROM json_each(details,'$.ranges') WHERE CAST(? AS INTEGER) BETWEEN json_extract(value,'$[0]') AND json_extract(value,'$[1]')))".into()
            }
            Variable | Mono => {
                ensure!(r.op == Op::Eq, "Choose true or false");
                let col = if field == Variable {
                    "variable"
                } else {
                    "mono"
                };
                self.put(i32::from(positive(v)?).to_string());
                format!("id IN (SELECT asset FROM font_faces WHERE version=1 AND {col}=?)")
            }
            Weight => {
                ensure!(!cmp.is_empty(), "Choose a weight comparison");
                let weight = |s: &str| {
                    s.parse::<u16>()
                        .ok()
                        .filter(|n| (1..=1000).contains(n))
                        .context("Use a font weight from 1 to 1000")
                };
                let low = weight(v)?;
                self.put(low.to_string());
                let mut pred = format!("weight {cmp} ?");
                if r.op == Op::Between {
                    let high = weight(&r.end)?;
                    ensure!(low <= high, "Invalid weight range");
                    self.put(high.to_string());
                    pred.push_str(" AND ?");
                }
                format!("id IN (SELECT asset FROM font_faces WHERE version=1 AND {pred})")
            }
            Ext => self.pattern(
                "format",
                &v.trim_start_matches('.').to_ascii_uppercase(),
                r.op,
            )?,
            Type => {
                ensure!(r.op == Op::Eq, "Use equals for type");
                let formats = match v.to_ascii_lowercase().as_str() {
                    "image" => {
                        "JPG JPEG PNG GIF TIFF TIF WEBP AVIF HEIC HEIF BMP ICO SVG RAW DNG PSD"
                    }
                    "video" => "MP4 MOV AVI WEBM MKV M4V",
                    "audio" => "MP3 WAV AAC FLAC M4A OGG",
                    "document" => "PDF TXT MD DOC DOCX RTF",
                    "font" => "TTF OTF WOFF WOFF2",
                    "archive" => "ZIP RAR 7Z TAR GZ",
                    _ => bail!("Type must be image, video, audio, document, font or archive"),
                };
                self.put(serde_json::to_string(
                    &formats.split_whitespace().collect::<Vec<_>>(),
                )?);
                "format IN (SELECT value FROM json_each(?))".into()
            }
            Rating | Size | Width | Height | Resolution | Ratio => {
                let col = match field {
                    Size => "bytes",
                    Width => "width",
                    Height => "height",
                    Resolution => "(width*height)",
                    Ratio => "(1.0*width/nullif(height,0))",
                    _ => "stars",
                };
                let valid = match field {
                    Width => "width>0",
                    Height => "height>0",
                    Resolution | Ratio => "width>0 AND height>0",
                    _ => "1",
                };
                if r.op == Op::Empty {
                    if field == Rating {
                        "id NOT IN (SELECT asset FROM ratings)".into()
                    } else {
                        format!("NOT ({valid})")
                    }
                } else {
                    ensure!(!cmp.is_empty(), "Choose a numeric comparison");
                    let low = number(field, v)?;
                    self.put(low.to_string());
                    let mut pred = format!("{col} {cmp} CAST(? AS REAL)");
                    let mut matches_zero = match r.op {
                        Op::Eq | Op::Ge | Op::Between => low == 0.,
                        Op::Le => true,
                        Op::Lt => low > 0.,
                        _ => false,
                    };
                    if r.op == Op::Between {
                        let high = number(field, &r.end)?;
                        ensure!(high >= low, "The upper bound must follow the lower bound");
                        matches_zero = low == 0.;
                        self.put(high.to_string());
                        pred.push_str(" AND CAST(? AS REAL)");
                    }
                    if field == Rating {
                        if matches_zero {
                            format!("id NOT IN (SELECT asset FROM ratings WHERE NOT ({pred}))")
                        } else if self.probe_rating {
                            format!(
                                "EXISTS(SELECT 1 FROM ratings WHERE asset=assets.id AND {pred})"
                            )
                        } else {
                            format!("id IN (SELECT asset FROM ratings WHERE {pred})")
                        }
                    } else {
                        format!("({valid} AND {pred})")
                    }
                }
            }
            Orientation => {
                ensure!(r.op == Op::Eq, "Use equals for orientation");
                let op = match v.to_ascii_lowercase().as_str() {
                    "portrait" => "<",
                    "landscape" => ">",
                    "square" => "=",
                    _ => bail!("Choose landscape, portrait or square"),
                };
                format!("(width>0 AND height>0 AND width{op}height)")
            }
            Added | Created | Modified => {
                let col = match field {
                    Added => "added",
                    Created => "created",
                    _ => "modified",
                };
                self.date(col, r)?
            }
            Favorite | Untagged | Unorganized => {
                ensure!(r.op == Op::Eq, "Use equals for this property");
                let pred=match field{
                    Favorite=>"id IN (SELECT asset FROM favorites)",
                    Untagged if self.trash=>"id NOT IN (SELECT asset FROM asset_tags)",
                    Untagged=>"id IN (SELECT asset FROM positions WHERE ordering='untagged')",
                    _=>"folder IS NULL AND NOT EXISTS(SELECT 1 FROM asset_collections WHERE asset=assets.id)"
                };
                format!("{}({pred})", if positive(v)? { "" } else { "NOT " })
            }
            Folder | Nested | Collection | Tag | Group | Label => self.organization(r)?,
        };
        Ok(if r.exclude {
            format!("NOT ({sql})")
        } else {
            format!("({sql})")
        })
    }
    fn pattern(&mut self, col: &str, value: &str, op: Op) -> Result<String> {
        if op == Op::Empty {
            return Ok(format!("coalesce({col},'')=''"));
        }
        if op == Op::Eq {
            self.put(value.into());
            return Ok(if col == "format" {
                "format=?".into()
            } else if value.is_ascii() {
                format!("{col}=? COLLATE NOCASE")
            } else {
                format!("fold({col})=fold(?)")
            });
        }
        if col == "name" && op == Op::Contains && value.chars().count() >= 3 {
            self.put(literal(value));
            return Ok("id IN (SELECT rowid FROM name_parts WHERE name_parts MATCH ?)".into());
        }
        let s = like(value);
        let arg = match op {
            Op::Starts => format!("{s}%"),
            Op::Ends => format!("%{s}"),
            Op::Contains => format!("%{s}%"),
            _ => bail!("Choose a text operator"),
        };
        self.put(arg.to_lowercase());
        let column = if value.is_ascii() {
            col.to_string()
        } else {
            format!("fold({col})")
        };
        Ok(format!("{column} LIKE ? ESCAPE '\\'"))
    }
    fn organization(&mut self, r: &Rule) -> Result<String> {
        use Field::*;
        let f = r.field;
        if r.op == Op::Empty {
            return Ok(match f{
                Folder|Nested=>"folder IS NULL",Collection=>"id NOT IN (SELECT asset FROM asset_collections)",
                Tag if self.trash=>"id NOT IN (SELECT asset FROM asset_tags)",
                Tag=>"id IN (SELECT asset FROM positions WHERE ordering='untagged')",
                Group=>"id NOT IN (SELECT x.asset FROM asset_tags x JOIN tags t ON t.id=x.tag WHERE t.category!='')",
                _=>"id NOT IN (SELECT asset FROM asset_labels)"
            }.into());
        }
        let table = relation(f).unwrap_or("tags");
        let select = if let Some(id) = r.id {
            if id == 0 {
                return Ok("0".into());
            }
            ensure!(id > 0, "Invalid reference");
            self.put(id.to_string());
            "SELECT CAST(? AS INTEGER)".into()
        } else {
            let pred = if f == Tag && r.op == Op::Eq {
                self.put(crate::library::clean_name(&r.value).to_lowercase());
                "normalized=?".to_string()
            } else {
                self.pattern(
                    if f == Group { "category" } else { "name" },
                    r.value.trim(),
                    r.op,
                )?
            };
            format!("SELECT id FROM {table} WHERE {pred}")
        };
        Ok(match f{
            Folder=>format!("folder IS NOT NULL AND folder IN ({select})"),
            Nested=>format!("folder IS NOT NULL AND folder IN (WITH RECURSIVE branch(id) AS ({select} UNION SELECT f.id FROM folders f JOIN branch b ON f.parent=b.id) SELECT id FROM branch)"),
            Collection=>format!("id IN (SELECT asset FROM asset_collections WHERE collection IN ({select}))"),
            Label=>format!("id IN (SELECT asset FROM asset_labels WHERE label IN ({select}))"),
            _=>format!("id IN (SELECT asset FROM asset_tags WHERE tag IN ({select}))")
        })
    }
    fn date(&mut self, col: &str, r: &Rule) -> Result<String> {
        let raw = r.value.as_str();
        if r.op == Op::Empty {
            return Ok(format!("{col}<=0"));
        }
        if r.op == Op::Within || raw.ends_with('d') {
            let days = raw
                .trim_end_matches('d')
                .parse::<u32>()
                .context("Use a whole number of days, for example 7d")?;
            ensure!((1..=36500).contains(&days), "Use between 1 and 36,500 days");
            let cmp = match r.op {
                Op::Lt => "<",
                Op::Le => "<=",
                Op::Gt => ">",
                Op::Ge | Op::Within | Op::Eq => ">=",
                _ => bail!("Invalid relative date"),
            };
            self.put(format!("-{days} days"));
            return Ok(format!(
                "({col}>0 AND {col}{cmp}unixepoch('now',?) AND {col}<=unixepoch('now'))"
            ));
        }
        let boundary = |s: &str| -> Result<(i64, i64)> {
            let date: String = match s {
                "today" | "yesterday" => self.db.query_row(
                    "SELECT date('now','localtime',?)",
                    [if s == "today" { "+0 days" } else { "-1 day" }],
                    |row| row.get(0),
                )?,
                _ => s.to_string(),
            };
            let (start,end):(i64,i64)=self.db.query_row("SELECT unixepoch(?1,'utc'),unixepoch(?1,'+1 day','utc') WHERE length(?1)=10 AND date(?1,'+0 days')=?1",[date],|row|Ok((row.get(0)?,row.get(1)?))).context("Use today, yesterday or a valid YYYY-MM-DD date")?;
            Ok((start, end))
        };
        let (a, b) = boundary(raw)?;
        let pred = match r.op {
            Op::Eq | Op::Between => {
                let upper = if r.op == Op::Between {
                    boundary(&r.end)?.1
                } else {
                    b
                };
                ensure!(a < upper, "Choose an end date on or after the start");
                self.args.extend([a.to_string(), upper.to_string()]);
                format!("{col}>=? AND {col}<?")
            }
            Op::Gt | Op::Ge | Op::Lt | Op::Le => {
                self.put(
                    if matches!(r.op, Op::Gt | Op::Le) {
                        b
                    } else {
                        a
                    }
                    .to_string(),
                );
                format!(
                    "{col}{}?",
                    if matches!(r.op, Op::Gt | Op::Ge) {
                        ">="
                    } else {
                        "<"
                    }
                )
            }
            _ => bail!("Choose a date comparison"),
        };
        Ok(format!("({col}>0 AND {pred})"))
    }
}

// Preserve the Phase 3 rank path: merge sorted FTS date coordinates rather
// than joining every match back to the assets table. Only one viewport page
// will fetch card data. Relevance tiers preserve the original order on ties.
pub fn quick_ranks(db: &Connection, q: &Query) -> Result<Vec<i64>> {
    #[cfg(feature = "bench-ui")]
    let start = std::time::Instant::now();
    let rules = parser::parse(&q.text)?;
    ensure!(!rules.is_empty(), "Enter a search term");
    let mut terms = Vec::new();
    let mut places = false;
    for r in &rules {
        let t = term(db, r, q.fuzzy)?;
        places |= db
            .prepare_cached("SELECT 1 FROM places WHERE places MATCH ? LIMIT 1")?
            .exists([&t])?;
        terms.push(t);
    }
    #[cfg(feature = "bench-ui")]
    let parsed = start.elapsed();
    let all = terms.join(" AND ");
    let read = |expr: &str| -> Result<Vec<i64>> {
        let mut stmt = db.prepare_cached(crate::catalog::SEARCH)?;
        let rows = stmt.query_map(params![expr, i64::MAX], |r| r.get(0))?;
        let out = rows.take(1000001).collect::<rusqlite::Result<Vec<_>>>()?;
        ensure!(out.len() <= 1000000, "Narrow the search");
        Ok(out)
    };
    let mut ids = if places {
        let plan = compile(
            db,
            &Query {
                relevance: false,
                ..q.clone()
            },
        )?;
        let mut stmt=db.prepare_cached(&format!("SELECT p.pos FROM (SELECT id FROM assets WHERE trashed=0 AND {}) a CROSS JOIN positions p ON p.asset=a.id AND p.ordering='added' ORDER BY p.pos LIMIT 1000001",plan.predicate))?;
        let ids = stmt
            .query_map(params_from_iter(plan.args), |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        ensure!(ids.len() <= 1000000, "Narrow the search");
        ids
    } else {
        read(&all)?
    };
    #[cfg(feature = "bench-ui")]
    if std::env::var_os("DAM_TRACE").is_some() {
        println!(
            "RANK parse_places_us={} candidates_us={}",
            parsed.as_micros(),
            (start.elapsed() - parsed).as_micros()
        );
    }
    if q.relevance && ids.len() > 1 {
        let phrase = rules
            .iter()
            .map(|r| r.value.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        let mut stmt=db.prepare_cached("SELECT p.pos FROM assets a CROSS JOIN positions p ON p.asset=a.id AND p.ordering='added' WHERE a.trashed=0 AND a.name=? COLLATE NOCASE ORDER BY p.pos")?;
        let exact = stmt
            .query_map([&phrase], |row| row.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let starts = read(&format!("name : ^{}*", literal(&phrase)))?;
        // When every result is in the first non-exact tier, no tag
        // posting can change its rank. Avoid traversing that FTS list.
        if exact.is_empty() && starts == ids {
            return Ok(ids);
        }
        let tags = read(&format!("tags : ({all})"))?;
        if exact.is_empty() && starts.is_empty() && (tags.is_empty() || tags == ids) {
            return Ok(ids);
        }
        let mut buckets: [Vec<i64>; 4] = Default::default();
        let mut tiers = [exact.as_slice(), starts.as_slice(), tags.as_slice()];
        for id in ids.drain(..) {
            let mut which = 3;
            for (i, t) in tiers.iter_mut().enumerate() {
                while t.first().is_some_and(|&n| n < id) {
                    *t = &t[1..]
                }
                if t.first() == Some(&id) {
                    which = i;
                    break;
                }
            }
            buckets[which].push(id);
        }
        for part in buckets {
            ids.extend(part)
        }
    }
    Ok(ids)
}
