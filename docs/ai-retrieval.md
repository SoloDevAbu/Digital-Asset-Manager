# Exact INT8 retrieval

[Local AI](local-ai.md) stores one 512-byte signed embedding per indexed image. The installed encoder and its preprocessing determine the version. Retrieval on a mixed catalog uses only the requested positive version. A failed attempt is a negative version and has no searchable bytes.

## How a search works

1. Start a read transaction on the search connection. For a broad search, scan the vector table in primary-key order. Probe the Trash index once and skip the exclusion subquery if it is empty. For narrower searches, compile the ordinary scope, format, text and smart rules in SQLite. Explicit Trash searches retain their own scope. Apply the source and optional fingerprint exclusions before scoring.
2. Borrow each eligible BLOB until the next SQLite step. Compute the query norm once. The signed integer dot product and squared lengths each fit within 8,388,608, so both the original float accumulation and the integer calculation are exact. Runtime AVX2 on x86-64 widens to 16-bit lanes and accumulates in 32 bits. The portable integer loop handles other CPUs. Round the *distance* to float32 before converting to the displayed score, matching sqlite-vec 0.1.9. A zero norm cannot pass the threshold.
3. Keep at most twice the requested count of ID and score pairs (up to 2,000 pairs, about 32 KiB). At capacity, partition on descending score then descending asset ID. Keep the best half and raise the inclusive floor to its worst score. Later ties can still displace earlier rows. Load names and preview keys only for winners. Broad searches can send provisional results from 8,192 eligible rows before finishing the same snapshot. Final ranking visits every eligible row.
4. SQLite's existing progress hook can interrupt the scan and SQL filters. The session ticket also guards provisional and final publication. A concurrent commit becomes visible on the next search. A digest change invalidates the vector, permanent removal cascades, and restore makes the stored vector eligible again. Clear, retry, interrupted indexing and rebuild use existing catalog transactions and WAL recovery. There is no separate graph, startup scan, migration or vector cache to invalidate. No embedding table is transferred to the WebView.

## Release controls

Run in an isolated checkout environment with free space for the generated 500K library and WAL.

```bash
cargo test --locked --manifest-path src-tauri/Cargo.toml --bin digital-asset-manager ai::
cargo test --release --locked --manifest-path src-tauri/Cargo.toml --bin digital-asset-manager vector_profile -- --ignored --test-threads=1 --nocapture
```

The [synthetic profile](../src-tauri/src/ai/tests.rs) appends deterministic INT8 rows to a fresh disk-backed library. It keeps the original five top-80 requests at each size and verifies every broad result against sqlite-vec, now a test dependency. Before those five requests a separate deterministic direction is ranked on a newly opened SQLite connection, repeated on that connection and checked against the oracle. The first timer includes opening and configuration. Filesystem pages may be warm. The five constant query vectors differ only in magnitude and have the same cosine direction. The reference uses one full SQL ranking without the provisional split. Each request also searches Favorites with one member per 100 assets and checks result count and membership. Both query paths have warm filesystem pages after generation. Timings include SQLite and Rust result construction. The provisional timer stops at the Rust callback. Model load, query encoding, IPC, painting and thumbnail delivery are separate costs.

## HNSW experiment

A separate Python experiment built a USearch cosine graph from 500,000 synthetic 512-dimensional INT8 vectors in SQLite. Two threads added batches of 5,000 in asset order with connectivity 8 and construction expansion 32. Reading, building and saving took 187.2 seconds. The graph file added 298,589,232 bytes (285 MiB) alongside SQLite. Process RSS grew from 38.8 to 381.6 MiB during construction. After freeing the builder, RSS was 111.5 MiB on reopening the graph as a memory map and 356.9 MiB after searches for up to 1,000 candidates.

For each of 20 queries (NumPy `default_rng(14)`, uniform signed INT8), one search thread retrieved as many candidates as the search expansion. NumPy reranked those candidates using the original vectors in RAM. The full scan and reranker both sorted by float32 cosine distance, then descending asset ID. Recall@K is the mean fraction of the exact top K recovered for each query.

| Candidates and search expansion | Median search including rerank | Recall@10 | Recall@100 |
| ---: | ---: | ---: | ---: |
| 100 | 2.79 ms | 0.5% | 0.6% |
| 1,000 | 12.88 ms | 8.0% | 6.55% |
| 10,000 | 151.96 ms | 37.5% | 37.2% |

Even the widest search missed most exact neighbors on this workload. These warm, unfiltered timings exclude loading the original vectors into RAM and fetching asset details. The Rust profile uses different queries and returns complete results, so the timings cannot establish an application speedup. This single graph configuration and synthetic distribution leave recall on real image embeddings, other graph settings and filtered searches unmeasured.

## Why retain an exact scan

The catalog already owns the transaction log and validates each managed digest. Adding an HNSW graph alongside it would require persistent model and library identities, an atomic generation swap, a journal or reconciliation after crashes, deletion handling, rebuild space and an exact fallback for stale or highly selective scopes. Post-filtering a fixed number of global candidates can return fewer than K results even when enough eligible matches exist. Exact reranking cannot recover an omitted candidate. Restricting the exact evaluation to SQLite's eligible set retains deterministic scores, ties and full filter semantics. Large unfiltered workloads still read roughly 293 MB of pages per query at 500K. Cold or fragmented storage, large Trash sets, expensive filters and non-AVX2 processors may be slower.

The production path uses the project's existing Rust and bytemuck (Zlib, MIT or Apache-2.0) with rusqlite (MIT) and bundled SQLite (public domain). The reference extension [sqlite-vec](https://github.com/asg017/sqlite-vec) is MIT or Apache-2.0. The benchmark-only [USearch](https://github.com/unum-cloud/usearch) and its NumKong dependency use Apache-2.0. These permissive terms allow commercial use subject to the applicable notices and conditions. Neither a graph runtime nor a Python package is added to the installer.
