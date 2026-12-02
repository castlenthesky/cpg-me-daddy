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
//! Per file, on the calling thread: `parse` holds the tree and returns its row count, so JS can size
//! the table; `fill` writes the rows into JS's buffer, frees the tree and returns the field overrides.
//!
//! SEAT (sprint 67 RED): every export fails until the implementation lands.
use napi::bindgen_prelude::{Error, Result, Uint32Array, Utf16String};
use napi_derive::napi;

fn seat() -> Error {
    Error::from_reason("SEAT: cpg_parse lands with BMO-154 unit 1")
}

/// The LanguageIds the addon has a grammar for: `python` (unit 1).
#[napi]
pub fn languages() -> Vec<String> {
    Vec::new()
}

/// Node kind names by kind id. ERROR's id, 0xFFFF, is past the end. An unknown language is an Err.
#[napi]
pub fn kinds(language_id: String) -> Result<Vec<String>> {
    let _ = language_id;
    Err(seat())
}

/// Field names by field id; id 0, no field, is "". An unknown language is an Err.
#[napi]
pub fn fields(language_id: String) -> Result<Vec<String>> {
    let _ = language_id;
    Err(seat())
}

/// Parses `source` and holds the tree (replacing one never filled); returns its row count, the
/// number of visible nodes, the root included. An unknown language is an Err.
#[napi]
pub fn parse(language_id: String, source: Utf16String) -> Result<u32> {
    let _ = (language_id, source);
    Err(seat())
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
pub fn fill(table: Uint32Array) -> Result<Vec<u32>> {
    let _ = table;
    Err(seat())
}
