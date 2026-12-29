//! Each bin intersection is a superset of the exact sphere. Numeric SQL
//! constants below are bounded integers computed here, never raw user input.
use super::*;
use crate::color::{cell, lab, VERSION};
fn color_field(r: &Rule) -> bool {
    matches!(
        r.field,
        Field::Color
            | Field::Dominant
            | Field::Palette
            | Field::Grayscale
            | Field::Temperature
            | Field::Brightness
            | Field::Saturation
            | Field::Indexed
            | Field::Ocr
    ) || r.children.iter().any(color_field)
}
pub fn revision(db: &Connection, q: &Query, revision: i64) -> Result<i64> {
    if q.rules.as_ref().is_some_and(color_field)
        || (q.text.contains(':') && parser::parse(&q.text)?.iter().any(color_field))
    {
        let epoch: i64 = db.query_row(
            "SELECT CAST(value AS INTEGER) FROM preferences WHERE key='color_epoch'",
            [],
            |r| r.get(0),
        )?;
        return Ok(-1 - revision - epoch);
    }
    Ok(revision)
}
pub fn match_rule(
    r: &Rule,
    cmp: &str,
    scores: &mut Vec<String>,
    join: Option<&mut String>,
) -> Result<String> {
    use Field::*;
    let mut join = join;
    let v = r.value.trim();
    let percent = |s: &str| {
        s.parse::<u32>()
            .ok()
            .filter(|n| *n <= 100)
            .context("Enter a percentage from 0 to 100")
    };
    let by = |test: String| {
        format!("id IN (SELECT asset FROM color_analysis WHERE version={VERSION} AND {test})")
    };
    ensure!(
        r.op == Op::Eq || matches!(r.field, Brightness | Saturation),
        "Use equals for this color condition"
    );
    let result = match r.field {
        Indexed => match v {
            "true" => by("1".into()),
            "false" => {
                format!("id NOT IN (SELECT asset FROM color_analysis WHERE version IN ({VERSION},-{VERSION}))")
            }
            "failed" => {
                format!("id IN (SELECT asset FROM color_analysis WHERE version=-{VERSION})")
            }
            _ => bail!("Choose true, false or failed"),
        },
        Grayscale => by(format!(
            "gray={}",
            match v {
                "true" => 1,
                "false" => 0,
                _ => bail!("Use true or false"),
            }
        )),
        Temperature => by(format!(
            "warmth={}",
            match v {
                "warm" => 1,
                "cool" => -1,
                "neutral" => 0,
                _ => bail!("Choose warm, cool or neutral"),
            }
        )),
        Brightness | Saturation => {
            ensure!(!cmp.is_empty(), "Choose a percentage comparison");
            let low = percent(v)?;
            let col = if r.field == Brightness {
                "brightness"
            } else {
                "saturation"
            };
            let mut pred = format!("{col} {cmp} {low}");
            if r.op == Op::Between {
                let high = percent(&r.end)?;
                ensure!(high >= low, "Check the range");
                pred.push_str(&format!(" AND {high}"));
            }
            by(pred)
        }
        Color | Dominant | Palette => {
            let (tol, cover) = if r.end.is_empty() {
                (6, 0)
            } else {
                let (d, c) = r
                    .end
                    .split_once(',')
                    .context("Expected tolerance and coverage")?;
                (percent(d)?, percent(c)?)
            };
            ensure!(tol <= 25, "Tolerance must be 0 to 25");
            let radius = tol as i32 * 10;
            let mut clauses = vec![];
            for value in v.split(',') {
                ensure!(
                    clauses.len() < 8 && (r.field == Palette || clauses.is_empty()),
                    "Choose up to eight palette colors"
                );
                let (hex, weight) = if let Some((h, w)) = value.split_once('@') {
                    ensure!(r.field == Palette, "Unexpected coverage");
                    (
                        h,
                        w.parse::<u32>()
                            .ok()
                            .filter(|n| *n <= 10000)
                            .context("Invalid weight")?,
                    )
                } else {
                    (value, 10000)
                };
                let hex = hex
                    .strip_prefix('#')
                    .filter(|v| v.len() == 6 && v.bytes().all(|c| c.is_ascii_hexdigit()))
                    .context("Enter a six-digit HEX color such as #2563EB")?;
                let rgb = u32::from_str_radix(hex, 16)?;
                let [l, a, b] = lab(rgb);
                let mut cells = vec![];
                for i in (a - radius).div_euclid(50)..=(a + radius).div_euclid(50) {
                    for j in (b - radius).div_euclid(50)..=(b + radius).div_euclid(50) {
                        cells.push(cell(i * 50, j * 50).to_string());
                    }
                }
                let dist = format!("((l-({l}))*(l-({l}))+(a-({a}))*(a-({a}))+(b-({b}))*(b-({b})))");
                let slot = if r.field == Dominant {
                    " AND slot=0"
                } else {
                    ""
                };
                let test = if radius == 0 {
                    format!("rgb={rgb}")
                } else {
                    format!("{dist}<={}", radius * radius)
                };
                let filter = format!("share>={} {slot} AND {test}", cover * 100);
                let bounds = format!(
                    "cell IN ({}) AND l BETWEEN {} AND {} AND {filter}",
                    cells.join(","),
                    l - radius,
                    l + radius
                );
                let cost = format!("{dist}+abs(share-{weight})*0.1");
                // In a conjunction the first positive color can drive the join.
                // Group matching index entries once instead of rereading up to
                // eight rows per hit. OR and exclusion retain membership semantics.
                if let Some(from) = join.as_deref_mut().filter(|f| f.is_empty() && !r.exclude) {
                    *from=format!("(SELECT asset AS candidate, min({cost}) AS distance FROM swatches INDEXED BY color_cells WHERE {bounds}");
                    clauses.push("1".to_string());
                    scores.push(format!("{weight}*distance"));
                } else {
                    let membership = format!(
                        "IN (SELECT asset FROM swatches INDEXED BY color_cells WHERE {bounds})"
                    );
                    if let Some(from) = join.as_deref_mut() {
                        // Intersect before grouping, sorting and fetching assets.
                        // This also avoids re-reading rejected candidates.
                        from.push_str(&format!(" AND asset {membership}"));
                        clauses.push("1".to_string());
                    } else {
                        clauses.push(format!("id {membership}"));
                    }
                    if !r.exclude {
                        ensure!(scores.len() < 16, "Use at most sixteen color targets");
                        scores.push(format!("{weight} * coalesce((SELECT min({cost}) FROM swatches WHERE asset=assets.id AND {filter}),1000000)"));
                    }
                }
            }
            clauses.join(" AND ")
        }
        _ => unreachable!(),
    };
    Ok(if r.exclude && r.field != Indexed {
        format!("{} AND NOT ({result})", by("1".into()))
    } else if r.exclude {
        format!("NOT ({result})")
    } else {
        format!("({result})")
    })
}
