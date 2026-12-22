//! cpg_parse: C-PARSE's native producer (BMO-154; controller decisions 171, 172).
//!
//! tree-sitter 0.27.0, web-tree-sitter 0.27.0's own runtime (spike 66 finding 3: 0.27.2 recovers
//! broken input differently), parses UTF-16 as web-tree-sitter does, so every index and column here
//! is in UTF-16 code units. A parse fills a flat node table that @cpg/parse's adapter
//! (packages/parse/src/native-node.ts) reads as SyntaxNodes. One row of STRIDE u32 per visible node,
//! in pre-order, row 0 the root; NONE marks an absent row:
//!
//!   0 kind id (low 16 bits, 0xFFFF is ERROR) | named<<16 | missing<<17 | error<<18 | extra<<19 | has_error<<20
//!   1 field id within the parent (0: none)   2 parent row   3 first child row   4 next sibling row
//!   5 start index   6 end index   7 start row   8 start column   9 end row   10 end column
//!
//! Per file, on the calling thread: `parse` (given a budget in ms, cancelled and answering 0 rows when
//! it overruns) holds the tree and returns its row count, so JS can size the table; `fill` writes
//! the rows into JS's buffer, frees the tree and returns the field overrides.
//!
//! REAL (BMO-154 units 1–2, NET-1): compiled-in python, typescript, tsx, javascript and csharp grammars, UTF-16
//! parse, flat node table, grammar facts, runtime ABI range and S-expression formatting.
use std::cell::RefCell;
use std::collections::HashMap;
use std::ops::ControlFlow;
use std::time::{Duration, Instant};

use napi::bindgen_prelude::{Error, Result, Uint32Array, Utf16String};
use napi_derive::napi;
use tree_sitter::{
    Language, Node, ParseOptions, ParseState, Parser, Point, Tree, LANGUAGE_VERSION,
    MIN_COMPATIBLE_LANGUAGE_VERSION,
};

const STRIDE: usize = 11;
const NONE: u32 = u32::MAX;

thread_local! {
    static PARSER: RefCell<Parser> = RefCell::new(Parser::new());
    static TREE: RefCell<Option<Tree>> = const { RefCell::new(None) };
}

/// The grammars compiled in, by C-PARSE LanguageId.
fn language(language_id: &str) -> Result<Language> {
    match language_id {
        "python" => Ok(tree_sitter_python::LANGUAGE.into()),
        "typescript" => Ok(tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into()),
        "tsx" => Ok(tree_sitter_typescript::LANGUAGE_TSX.into()),
        "javascript" => Ok(tree_sitter_javascript::LANGUAGE.into()),
        "csharp" => Ok(tree_sitter_c_sharp::LANGUAGE.into()),
        _ => Err(Error::from_reason(format!("unknown language '{language_id}'"))),
    }
}

/// Parses `source` as `language_id` on the thread-local parser without touching `TREE`. With a
/// `budget`, tree-sitter's progress callback cancels the parse once that long has passed since it
/// began, the parser is reset, and the answer is Ok(None); with none the parse runs to its end.
fn parse_tree(
    language_id: &str,
    source: &Utf16String,
    budget: Option<Duration>,
) -> Result<Option<Tree>> {
    let lang = language(language_id)?;
    PARSER.with(|cell| -> Result<Option<Tree>> {
        let mut parser = cell.borrow_mut();
        parser.set_language(&lang).map_err(|err| {
            Error::from_reason(format!("failed to set language '{language_id}': {err}"))
        })?;
        let units: &[u16] = &**source;
        let mut read = |i: usize, _point: Point| -> &[u16] {
            if i < units.len() {
                &units[i..]
            } else {
                &[]
            }
        };
        let began = Instant::now();
        let mut progress = |_state: &ParseState| -> ControlFlow<()> {
            match budget {
                Some(limit) if began.elapsed() >= limit => ControlFlow::Break(()),
                _ => ControlFlow::Continue(()),
            }
        };
        let options = ParseOptions::new().progress_callback(&mut progress);
        match parser.parse_utf16_le_with_options(&mut read, None, Some(options)) {
            Some(tree) => Ok(Some(tree)),
            None if budget.is_some() => {
                parser.reset();
                Ok(None)
            }
            None => Err(Error::from_reason(format!("parse returned no tree for '{language_id}'"))),
        }
    })
}

/// The LanguageIds the addon has a grammar for: `python`, `typescript`, `tsx`, `javascript` and
/// `csharp`.
#[napi]
pub fn languages() -> Vec<String> {
    vec![
        "python".to_string(),
        "typescript".to_string(),
        "tsx".to_string(),
        "javascript".to_string(),
        "csharp".to_string(),
    ]
}

/// Node kind names by kind id. ERROR's id, 0xFFFF, is past the end. An unknown language is an Err.
#[napi]
pub fn kinds(language_id: String) -> Result<Vec<String>> {
    let lang = language(&language_id)?;
    Ok((0..lang.node_kind_count())
        .map(|id| lang.node_kind_for_id(id as u16).unwrap_or("").to_string())
        .collect())
}

/// Field names by field id; id 0, no field, is "". An unknown language is an Err.
#[napi]
pub fn fields(language_id: String) -> Result<Vec<String>> {
    let lang = language(&language_id)?;
    Ok((0..=lang.field_count())
        .map(|id| lang.field_name_for_id(id as u16).unwrap_or("").to_string())
        .collect())
}

/// The build-time facts of `language_id`'s compiled-in grammar, in this order: its ABI version,
/// node kind count, field count and parse state count (tree-sitter's `Language`). @cpg/parse checks
/// them against its registry before it parses with the grammar. An unknown language is an Err.
#[napi]
pub fn grammar(language_id: String) -> Result<Vec<u32>> {
    let lang = language(&language_id)?;
    Ok(vec![
        lang.abi_version() as u32,
        lang.node_kind_count() as u32,
        lang.field_count() as u32,
        lang.parse_state_count() as u32,
    ])
}

/// The grammar ABI range this tree-sitter runtime accepts, compiled in:
/// [MIN_COMPATIBLE_LANGUAGE_VERSION, LANGUAGE_VERSION].
#[napi]
pub fn abi_range() -> Result<Vec<u32>> {
    Ok(vec![MIN_COMPATIBLE_LANGUAGE_VERSION as u32, LANGUAGE_VERSION as u32])
}

/// The S-expression of the `row`-th visible node in pre-order (row 0 is the root, as in the table)
/// of `source` parsed as `language_id`: tree-sitter's `ts_node_string`, the function behind
/// web-tree-sitter's `Node.toString()`. It parses `source` again and leaves the held tree alone, so
/// it never sits between a `parse` and its `fill`. For debugging and tests: never on the hot path.
/// An unknown language is an Err; a row past the last node answers the root's.
#[napi]
pub fn sexp(language_id: String, source: Utf16String, row: u32) -> Result<String> {
    let tree = parse_tree(&language_id, &source, None)?
        .ok_or_else(|| Error::from_reason(format!("parse returned no tree for '{language_id}'")))?;
    let mut cursor = tree.walk();
    cursor.goto_descendant(row as usize);
    Ok(cursor.node().to_sexp())
}

/// Parses `source` and holds the tree (replacing one never filled); returns its row count, the
/// number of visible nodes, the root included. When the parse is still running `budget_ms` after it
/// began, tree-sitter's progress callback cancels it, the parser is reset, no tree is held (a
/// previously held, unfilled tree is dropped too) and the answer is 0. An unknown language is an Err.
#[napi]
pub fn parse(language_id: String, source: Utf16String, budget_ms: u32) -> Result<u32> {
    let budget = Duration::from_millis(u64::from(budget_ms));
    let Some(tree) = parse_tree(&language_id, &source, Some(budget))? else {
        TREE.with(|cell| *cell.borrow_mut() = None);
        return Ok(0);
    };
    let rows = u32::try_from(tree.root_node().descendant_count())
        .map_err(|_| Error::from_reason("tree row count exceeds u32"))?;
    TREE.with(|cell| *cell.borrow_mut() = Some(tree));
    Ok(rows)
}

/// Writes the held tree's rows into `table` (at least rows * STRIDE long; shorter is an Err), frees
/// the tree, and returns the field overrides as (parent row, field id, answer row or NONE) triples.
/// No held tree is an Err.
///
/// The adapter answers `childForFieldName` with the first child whose field id (column 1) matches.
/// That is tree-sitter's own `child_by_field_id` everywhere but two places (spike 66 finding 2), where
/// tree-sitter's answer is returned as an override instead:
/// - a parent with an aliased child (kind id != grammar id), for every field that child's children
///   carry: tree-sitter inherits them into the parent and may answer with a grandchild (python's
///   `match_statement.alternative` through `body: block`, an alias of `_match_block`);
/// - an ERROR parent, for every field its children carry: it has no field map, so it answers null.
#[napi]
pub fn fill(mut table: Uint32Array) -> Result<Vec<u32>> {
    // SAFETY: JS does not access `table` while this synchronous napi call runs.
    let out: &mut [u32] = unsafe { table.as_mut() };
    let tree = TREE.with(|cell| -> Result<Tree> {
        let mut slot = cell.borrow_mut();
        let need = match slot.as_ref() {
            Some(t) => t
                .root_node()
                .descendant_count()
                .checked_mul(STRIDE)
                .ok_or_else(|| Error::from_reason("table size overflows usize"))?,
            None => return Err(Error::from_reason("no tree held; call parse before fill")),
        };
        if out.len() < need {
            return Err(Error::from_reason(format!(
                "table needs at least {need} u32, got {}",
                out.len()
            )));
        }
        Ok(slot.take().expect("checked Some above"))
    })?;
    Ok(fill_table(&tree, out))
}

/// Records tree-sitter's own answer for (parent, field): NONE at once, else a node id that
/// `resolve_overrides` turns into a row after the walk.
fn record_override(
    parent: Node<'_>,
    parent_row: u32,
    field_id: u16,
    pending: &mut Vec<(u32, u32, usize)>,
    overrides: &mut Vec<u32>,
) {
    match parent.child_by_field_id(field_id) {
        Some(target) => pending.push((parent_row, field_id as u32, target.id())),
        None => overrides.extend_from_slice(&[parent_row, field_id as u32, NONE]),
    }
}

/// One pre-order cursor walk writes every row and collects the overrides `fill` documents.
fn fill_table(tree: &Tree, out: &mut [u32]) -> Vec<u32> {
    let mut overrides: Vec<u32> = Vec::new();
    let mut pending: Vec<(u32, u32, usize)> = Vec::new();
    let mut cursor = tree.walk();
    let mut next_row: usize = 0;
    // (parent row, last child row so far or NONE, parent node)
    let mut stack: Vec<(u32, u32, Node<'_>)> = Vec::with_capacity(64);

    loop {
        let node = cursor.node();
        let row = next_row as u32;
        next_row += 1;

        if node.kind_id() != node.grammar_id() {
            if let Some(&(parent_row, _, parent)) = stack.last() {
                let mut child_fields: Vec<u16> = Vec::new();
                let mut child_cursor = node.walk();
                let mut more = child_cursor.goto_first_child();
                while more {
                    if let Some(id) = child_cursor.field_id().map(|f| f.get()) {
                        if !child_fields.contains(&id) {
                            child_fields.push(id);
                        }
                    }
                    more = child_cursor.goto_next_sibling();
                }
                for field_id in child_fields {
                    record_override(parent, parent_row, field_id, &mut pending, &mut overrides);
                }
            }
        }

        let base = row as usize * STRIDE;
        out[base] = node.kind_id() as u32
            | (node.is_named() as u32) << 16
            | (node.is_missing() as u32) << 17
            | (node.is_error() as u32) << 18
            | (node.is_extra() as u32) << 19
            | (node.has_error() as u32) << 20;

        let field_id = cursor.field_id().map_or(0, |f| f.get());
        out[base + 1] = field_id as u32;

        if field_id != 0 {
            if let Some(&(parent_row, _, parent)) = stack.last() {
                if parent.is_error() {
                    record_override(parent, parent_row, field_id, &mut pending, &mut overrides);
                }
            }
        }

        out[base + 3] = NONE;
        out[base + 4] = NONE;
        match stack.last_mut() {
            Some((parent_row, last_child, _)) => {
                out[base + 2] = *parent_row;
                if *last_child == NONE {
                    out[*parent_row as usize * STRIDE + 3] = row;
                } else {
                    out[*last_child as usize * STRIDE + 4] = row;
                }
                *last_child = row;
            }
            None => out[base + 2] = NONE,
        }

        let start_pos = node.start_position();
        let end_pos = node.end_position();
        out[base + 5] = (node.start_byte() / 2) as u32;
        out[base + 6] = (node.end_byte() / 2) as u32;
        out[base + 7] = start_pos.row as u32;
        out[base + 8] = (start_pos.column / 2) as u32;
        out[base + 9] = end_pos.row as u32;
        out[base + 10] = (end_pos.column / 2) as u32;

        if cursor.goto_first_child() {
            stack.push((row, NONE, node));
            continue;
        }
        while !cursor.goto_next_sibling() {
            if !cursor.goto_parent() {
                resolve_overrides(tree, &pending, &mut overrides);
                return overrides;
            }
            stack.pop();
        }
    }
}

/// Appends each pending answer with its row, found by a second pre-order walk.
fn resolve_overrides(tree: &Tree, pending: &[(u32, u32, usize)], overrides: &mut Vec<u32>) {
    if pending.is_empty() {
        return;
    }
    let mut by_target: HashMap<usize, Vec<(u32, u32)>> = HashMap::with_capacity(pending.len());
    for &(parent_row, field_id, target_id) in pending {
        by_target.entry(target_id).or_default().push((parent_row, field_id));
    }

    let mut cursor = tree.walk();
    let mut row: u32 = 0;
    loop {
        if let Some(entries) = by_target.remove(&cursor.node().id()) {
            for (parent_row, field_id) in entries {
                overrides.extend_from_slice(&[parent_row, field_id, row]);
            }
            if by_target.is_empty() {
                return;
            }
        }
        row += 1;
        if cursor.goto_first_child() {
            continue;
        }
        while !cursor.goto_next_sibling() {
            if !cursor.goto_parent() {
                return;
            }
        }
    }
}
