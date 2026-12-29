//! Queries use typed leaf predicates or bounded boolean groups. SQL identifiers
//! are selected here, never supplied by a client.
mod chroma;
mod index;
mod parser;
pub use chroma::revision;
mod plan;
mod saved;
use crate::catalog::Query;
use anyhow::{bail, ensure, Context, Result};
pub use index::{flush, install};
pub use plan::{catalog_plan, compile, quick_ranks};
use rusqlite::{params, params_from_iter, Connection};
pub use saved::{dispatch, repair_links};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Field {
    All,
    Any,
    Text,
    Name,
    Type,
    Ext,
    Size,
    Width,
    Height,
    Resolution,
    Ratio,
    Orientation,
    Folder,
    Nested,
    Collection,
    Tag,
    Group,
    Label,
    Rating,
    Favorite,
    Untagged,
    Unorganized,
    Added,
    Created,
    Modified,
    Description,
    Source,
    Extra,
    Notes,
    Ocr,
    Author,
    Copyright,
    License,
    Custom,
    Family,
    Style,
    Weight,
    Variable,
    Mono,
    Designer,
    Manufacturer,
    Script,
    Character,
    Color,
    Dominant,
    Palette,
    Grayscale,
    Temperature,
    Brightness,
    Saturation,
    Indexed,
}
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Op {
    #[default]
    Eq,
    Contains,
    Starts,
    Ends,
    Empty,
    Gt,
    Ge,
    Lt,
    Le,
    Between,
    Within,
    Prefix,
    Phrase,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub field: Field,
    #[serde(default)]
    pub op: Op,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub end: String,
    #[serde(default)]
    pub exclude: bool,
    #[serde(default)]
    pub id: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<Rule>,
}
impl Rule {
    fn new(field: Field, value: String) -> Self {
        Self {
            field,
            op: Op::Eq,
            value,
            end: String::new(),
            id: None,
            exclude: false,
            children: vec![],
        }
    }
    fn group(children: Vec<Rule>) -> Self {
        Self {
            children,
            ..Self::new(Field::All, String::new())
        }
    }
}
#[cfg(test)]
mod tests;

pub(crate) fn reusable_text(text: &str) -> bool {
    !text.contains(':')
        || parser::parse(text).is_ok_and(|rules| {
            rules
                .iter()
                .all(|r| !matches!(r.field, Field::Added | Field::Modified | Field::Created))
        })
}
