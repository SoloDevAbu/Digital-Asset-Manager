# Offline discovery

## Finding assets

Press Ctrl/Command + F or K. Search runs after a short pause. Enter accepts the highlighted suggestion or executes the current text. Use ↑ and ↓ to navigate. Escape dismisses keyboard selection, clears the search box or closes the current dialog. Choose the gear in suggestions for search settings. Supported delays are 20, 35, 55, 100, 150 and 250 ms.

Start inside a folder or collection to search that scope. Choose **Entire library** beside the result count to broaden it. The back and forward buttons revisit locations, including searches. Recent vertical scroll offsets are kept in memory on a best-effort basis. Changing view does not clear filters. Choosing a sort takes precedence over relevance and grouping uses the selected sort within groups. Select **Best match** to return to relevance when ungrouped.

| Input | Meaning |
| --- | --- |
| `dash brand` | Both word prefixes, in any order |
| `"design system"` | Consecutive full tokens, in order |
| `*board*` | Literal filename fragment, accelerated for three or more characters |
| `name:"Dashboard #2.png"` | Whole filename, including punctuation |
| `dashboard tag:design ext:png rating:>=4` | Combine words and exact fields with AND |
| `type:image width:>=1920 height:>=1080 -tag:archived` | Exclude one tag |
| `folder:"UI Design" collection:Inspiration` | Direct members in both places |
| `nested:Design group:Brand label:red` | Include descendants, tag category and named label |
| `favorite:true added:30d` | Favorites added in the last 30 × 24 hours |
| `type:image ext:png size:>10MB` | File size above 10 × 1,048,576 bytes |
| `orientation:landscape ratio:16:9 resolution:>8MP` | Width exceeds height, ratio 16/9, over eight million pixels |
| `untagged:true screenshot` | Screenshot prefix on untagged assets |
| `unorganized:true added:<90d` | Older than 90 days, with no folder or collections |

Prefix a condition with a minus sign to exclude it. Use double quotes around spaces or a literal colon, backslash to escape a double quote, backslash or colon. Use exact filename matching for punctuation-sensitive comparisons. SQLite Unicode tokenization folds case and most Latin accents. Punctuation usually separates words. Quoted phrases match tokens rather than byte sequences. Filename highlighting marks literal positive text on mounted cards. A match solely in related data, a spelling variant or an accent-insensitive match might have no highlighted filename text.

| Fields | Values and operators |
| --- | --- |
| text, name, ext, description, source, extra | Free terms search names including extensions, tags, direct folder and collection names, descriptions, source URLs and searchable extra metadata. Explicit field values default to equality except text, which uses word prefixes. No separate notes column exists. |
| type | image, video, audio, document, font or archive, classified by extension. Use ext for formats outside the classification. |
| size, width, height, resolution, ratio, rating | =, >, >=, <, <=. Bytes or B, KB, MB, GB, TB in powers of 1024. Dimensions in pixels. Resolution in pixels or MP. Ratio as decimal or W:H. Stars 0–5 with 0 for unrated. |
| orientation | landscape, portrait, square |
| folder, nested, collection, tag, group, label | Exact names. A nested folder includes its descendants. Group means tag category. |
| favorite, untagged, unorganized | true or false |
| added, created, modified | today, yesterday, YYYY-MM-DD, or 1d through 36500d. Local day comparisons use half-open intervals ending at the next local midnight. Relative windows use elapsed seconds. |

**Advanced filters** (Ctrl/Command + Shift + F) adds contains, starts/ends with, empty, inclusive ranges and nested ALL or ANY groups. Choose Exclude to invert a leaf or a subgroup. For example, add an ANY group with two Tag conditions for UI and UX, then exclude the archived tag outside it. Zero or unavailable dimensions and dates fail positive comparisons. Use **is empty** to find unknown values. A negated condition is the complement of its positive match. Custom date ranges include the end day. Text search takes at most 32 terms, 2,048 UTF-8 bytes, 512 bytes per value. The builder limits depth and total expression size to six group levels and 80 nodes including the root.

Optional typo matching applies to individual prefix words of 4–40 alphanumeric characters. It keeps the first two characters fixed and examines at most 256 vocabulary entries, expanding by up to eight one-edit alternatives. The vocabulary comes from live assets. It can miss other spellings. The browser test bridge simulates a small repeating data set. Use the native app for the complete parser, FTS and storage behavior.

## Saving, privacy and recovery

- Use the bookmark or sparkles next to results to convert a search. Folder, collection, tag, rating, label, untagged, favorite, unorganized and recent scopes can be saved. Switch to All Assets to save from Trash, Recently Viewed or the duplicate inspector. Smart folders and saved searches query live assets. They store no copies of files or membership lists.
- The sidebar + creates a definition. Name it, optionally type a group, choose an icon and color, then check the preview. The preview shows up to four filenames and the match count. The ellipsis opens rename, rule editing, movement within a group, duplication and deletion. Duplicating opens an editable copy. Deleting a definition never touches assets.
- Exact, unambiguous references bind to catalog IDs when saved. Multiple destinations with the same name remain a name predicate. Categories are text. Renames resolve on load, merges retarget linked rules, and removed targets remain marked as deleted until replaced. A deleted target matches nothing, so an exclusion against it admits all assets.
- Enter and completed suggestions remember accepted text in this library. Clear one entry with × or clear all through search preferences. History holds 10, 20, 50 or 100 distinct strings or can be switched off. Disabling clears history in the open library. The preference applies on this device. Other libraries retain their own local entries until cleared. Back/forward navigation is in-memory only. Catalog contents and queries never go to a service. A copy of the library includes its saved definitions and history.
- Leave mapped reads off on removable or network drives. The optional session switch requests a temporary read mapping of up to 1 GiB of virtual address space for a first search page. SQLite can decline it. Touched pages increase transient RSS. Losing a mapped drive can terminate the process. The connection resets the mapping after the snapshot, including interrupted queries.
- Back up a closed library before upgrading. Migration 005 builds the new indexes once and can require substantial free space for the database and WAL. **Check index** runs FTS integrity checks and checks source coverage and name consistency. **Rebuild index** reconstructs indexes from catalog records and stable positions inside a transaction, verifies before commit and advances the catalog revision. Wait for it to finish. Physical database corruption or lost source records still require a backup.

## Engineering notes

Rust owns search. The editor and parser emit the same typed leaves and recursive boolean groups. Saved format version 1 includes field, operator, string bounds, optional stable reference, exclusion and children. A compiler selects SQL fragments from enums, validates operands, escapes LIKE patterns and quotes FTS literals. Values are parameters. New searchable fields need an enum member, validated compilation, field controls, maintenance policy and a migration if persisted. See [implementation](../src-tauri/src/discovery/) and [schema](../src-tauri/migrations/005.sql).

The standard newest-first path streams ordered FTS5 rowids. For relevance it partitions matches into exact name, leading name prefix, tag and remaining matches, keeping stable date order on ties. A destination hit switches to a relational union. Advanced conditions combine indexed subqueries with a stable ID tiebreak. The catalog keeps one bounded native ordering for virtual jumps, grouping and bulk operations. Up to one million results can be addressed. The frontend requests pages of 80 with a 12-page LRU. Selection resolves half-open intervals only against the matching catalog revision and ordering. SQLite progress handlers interrupt superseded reads. The UI ignores late pages and preview replies. Broad matches, negative rules, suffixes, short fragments and unindexed metadata can cost more than selective predicates.

The existing search and archived FTS tables preserve rank coordinates. A contentless trigram index maps filename fragments to asset IDs, including Trash until purge. The places FTS table stores each folder or collection name once, keyed by signed ID. Name changes and metadata mutations queue dirty IDs in ordinary triggers. Call flush within the writer transaction. Imports batch new trigram rows, while tag edits keep the original affected-ID path. The created and pixel-count indexes supplement existing date, name, format, width, height, size, ratio, rating and reverse membership indexes.

Saved definitions use discoveries and reverse discovery_links. Sidebar pages request at most 12 counts in a single compound query, delayed and coalesced on revision changes. Collapsed sections do no count work. Rule previews and counts run on independent WAL snapshots. Relative rules refresh on demand and at minute boundaries while active or in the open sidebar page. This gives rolling windows up to one minute of display lag. History is bounded by recency and keeps frequency on each entry. Search settings use local webview storage. No worker service or background indexer is required.

### Alternatives and license review

SQLite FTS5, its trigram tokenizer and fts5vocab already ship with rusqlite. Keeping one transaction boundary avoids maintaining a separate Tantivy index and coordinating its commit, rollback and recovery with SQLite. A full fuzzy-search engine or general string-distance package such as strsim would still need indexed candidate selection. The limited one-edit check after vocabulary lookup needs no new package. Neither candidate ships.

Only the existing MIT-licensed rusqlite functions feature was enabled for Unicode lowercase normalization. SQLite and FTS5 are public domain. No dependency versions, lock entries or transitive license choices changed. Review with `pnpm licenses list --prod --json` and `cargo metadata --locked --offline --manifest-path src-tauri/Cargo.toml --format-version 1`. The existing commercial redistribution obligations continue. Preserve applicable MIT, ISC, BSD, Apache, Unicode and other notices and disclaimers, include the [codec notices](../src-tauri/IMPORT-NOTICES.txt), comply with source and modification terms for covered files and apply platform WebView terms. For distributed MPL-2.0 components, keep their notices and make the covered source, including any modifications, available to recipients under MPL-2.0. Provide a way to obtain it. The lockfile includes cssparser, cssparser-macros, dtoa-short, option-ext and selectors under those terms. See [inventory](architecture.md#direct-dependencies-and-licenses) and [imports](imports.md). Fixture images, test scripts and profiling hooks stay out of production.

## Regression lab

Follow the [performance lab](performance.md) for release toolchains, the Linux sampler and launcher. Use new output directories. CI checks correctness, bounds, payloads and EXPLAIN plans. Compare elapsed times on the same hardware without a competing build.

```sh
pnpm build
cargo build --release --locked --manifest-path src-tauri/Cargo.toml --features custom-protocol,bench-ui --bin digital-asset-manager --example fixtures
for n in 100000 500000; do
  DAM_ORG_FIXTURE=1 DAM_SEARCH_FIXTURE=1 src-tauri/target/release/examples/fixtures "/tmp/Search-$n" "$n" photos
  DAM_SEARCH_BENCH=1 python scripts/measure.py "/tmp/Search-$n"
  DAM_MAPPED=1 DAM_SEARCH_BENCH=1 python scripts/measure.py "/tmp/Search-$n"
done
src-tauri/target/release/examples/fixtures /tmp/SearchImport 1000 photos
DAM_SEARCH_BENCH=1 DAM_TEST_SOURCE=/tmp/Samples python scripts/measure.py /tmp/SearchImport
```

For a sustained memory test, set `DAM_SEARCH_BENCH=soak` in the 500K sampler command and allow at least 600 seconds in the launcher. The same WebView runs five consecutive blocks of twelve cycles with no restart, then settles for 15 seconds. Compare the RSS and PSS of `typing`, `typing-2` through `typing-5` and `recovery`. The organization benchmark separately accounts for indexing the 20,000 generated destinations before timing any tag assignment.

The database workload adds 1,024 smart folders, up to 2.43 million tag assignments, twenty samples per query, a final-page jump, select-all, cancellation, a 10K metadata edit and a transactional rebuild. IPC size is the serialized JSON byte count before transport framing. The WebView workload measures input through the animation frame following a matching rendered tile, including debounce. It reports suggestions, rapid typing, repeated text and filter transitions, frame intervals over 25 ms and a recovery period. A frame callback is a display proxy. Thumbnail completion is separate. The sampler includes the application and WebView children. Keep raw timings and the exact build and machine context with the pull request.
