use super::*;

pub(super) fn parse(input: &str) -> Result<Vec<Rule>> {
    ensure!(
        input.len() <= 2048 && !input.contains('\0'),
        "Search is too long or contains an invalid character"
    );
    let mut chars = input.trim().chars().peekable();
    let mut rules = vec![];
    while chars.peek().is_some() {
        let exclude = chars.next_if_eq(&'-').is_some();
        let mut token = String::new();
        let (mut quote, mut quoted, mut split) = (false, false, None);
        while let Some(c) = chars.next() {
            match c {
                '\\' if matches!(chars.peek(), Some('"' | '\\' | ':')) => {
                    token.push(chars.next().unwrap())
                }
                '"' => {
                    quote = !quote;
                    quoted = true;
                }
                ':' if !quote && split.is_none() => {
                    split = Some(token.len());
                    token.push(c)
                }
                c if c.is_whitespace() && !quote => break,
                _ => token.push(c),
            }
        }
        while chars.next_if(|c| c.is_whitespace()).is_some() {}
        ensure!(!quote, "Close the quotation mark to finish the search");
        let mut r = if let Some(pos) = split.filter(|&i| !token[i + 1..].starts_with("//")) {
            let name = token[..pos].to_ascii_lowercase();
            let field: Field = serde_json::from_value(json!(name)).with_context(|| {
                format!("Unknown field “{name}”. Quote filenames containing a colon.")
            })?;
            ensure!(
                !matches!(field, Field::All | Field::Any),
                "Use the filter builder for groups"
            );
            let mut value = &token[pos + 1..];
            let mut op = if field == Field::Text {
                Op::Prefix
            } else {
                Op::Eq
            };
            for (symbol, operator) in [
                (">=", Op::Ge),
                ("<=", Op::Le),
                (">", Op::Gt),
                ("<", Op::Lt),
                ("=", Op::Eq),
            ] {
                if let Some(v) = value.strip_prefix(symbol) {
                    op = operator;
                    value = v;
                    break;
                }
            }
            if matches!(field, Field::Created | Field::Added | Field::Modified)
                && value.ends_with('d')
                && op == Op::Eq
            {
                op = Op::Within
            }
            if field == Field::Text && quoted {
                op = Op::Phrase
            }
            Rule {
                op,
                ..Rule::new(field, value.into())
            }
        } else {
            let mut r = Rule::new(Field::Text, token);
            r.op = if quoted {
                Op::Phrase
            } else if r.value.starts_with('*') {
                r.value = r.value.trim_matches('*').to_owned();
                Op::Contains
            } else {
                Op::Prefix
            };
            r
        };
        ensure!(
            !r.value.trim().is_empty(),
            "Enter a value after the operator"
        );
        r.exclude = exclude;
        rules.push(r);
        ensure!(rules.len() <= 32, "Use at most 32 search terms");
    }
    Ok(rules)
}

// FTS receives a quoted literal, with only our own field specifiers,
// grouping and prefix markers. User punctuation never becomes FTS syntax.
pub(super) fn literal(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

fn near(a: &[char], b: &[char]) -> bool {
    if a.len().abs_diff(b.len()) > 1 {
        return false;
    }
    let n = a.iter().zip(b).take_while(|(a, b)| a == b).count();
    if n == a.len().min(b.len()) {
        return true;
    }
    if a.len() != b.len() {
        let (short, long) = if a.len() < b.len() { (a, b) } else { (b, a) };
        return short[n..] == long[n + 1..];
    }
    a[n + 1..] == b[n + 1..]
        || n + 1 < a.len() && a[n] == b[n + 1] && a[n + 1] == b[n] && a[n + 2..] == b[n + 2..]
}
pub(super) fn term(db: &Connection, r: &Rule, fuzzy: bool) -> Result<String> {
    let mut result = literal(&r.value);
    if r.op == Op::Prefix {
        result.push('*');
        let word = r.value.to_lowercase();
        let letters = word.chars().collect::<Vec<_>>();
        if fuzzy && (4..=40).contains(&letters.len()) && letters.iter().all(|c| c.is_alphanumeric())
        {
            let prefix = letters.iter().take(2).collect::<String>();
            let mut stmt =
                db.prepare_cached("SELECT term FROM words WHERE term>=? AND term<? LIMIT 256")?;
            let mut alternatives = vec![result];
            for row in stmt.query_map(params![prefix, format!("{prefix}\u{10ffff}")], |r| {
                r.get::<_, String>(0)
            })? {
                let candidate = row?;
                if !candidate.starts_with(&word)
                    && near(&letters, &candidate.chars().collect::<Vec<_>>())
                {
                    alternatives.push(literal(&candidate));
                    if alternatives.len() == 9 {
                        break;
                    }
                }
            }
            result = format!("({})", alternatives.join(" OR "));
        }
    }
    Ok(result)
}
