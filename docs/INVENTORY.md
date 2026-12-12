# SDK opportunity inventory

This tracks the 154 entries in the local 2.1.0 research report in report
order. Descriptions refer to the original proposal and baseline, including
historical observations. See [verification](QUALITY.md#december-2026-sdk-work-in-progress)
for scope limits and [measurements](PERFORMANCE.md) for before-and-after results.

| State | Count | Meaning |
|---|---:|---|
| Implemented | 152 | Available in the working tree or documented recipe. No release implied. |
| Partial | 0 | A subset of the required behavior is present. |
| Evaluated | 2 | Completed comparison or prototype with a documented decision. These experiments do not enable new defaults. |
| Experiment | 0 | Probe pending qualification. |
| Open | 0 | No dedicated implementation or qualifying measurement yet. |

## Decisions for the final 35 entries

See the [SDK guide](SDK.md#transaction-controllers-and-cache-policies) for
public contracts and [measurements](PERFORMANCE.md#final-inventory-comparisons)
for results, trade-offs and reproduction. The original proposal text is
preserved below. Six experiments initially became opt-in SDK features. The
[follow-up](PERFORMANCE.md#follow-up-on-the-16-experiments) transferred ten
more into [compact reads](SDK.md#compact-reads-and-plan-inspection) and
[offline tools](SDK.md#offline-documents-without-jdbc). The [final comparison](PERFORMANCE.md#final-six-decisions)
adopted four more options and closed B08 and B12 without runtime changes.

| IDs | Outcome and scope |
|---|---|
| A06 | Signed, exact BIGINT input and cache keys, including composite keys. JSON preserves legacy safe numbers. |
| B01–B02, B07 | One statement and layout per grouped roster call. Explicit buffered block size with the existing default. |
| B03 | Opt-in nullable string binding for prepared write batches. |
| B08, B12 | Retain Base64 and the regular update path. Both alternatives were slower. |
| C03 | Absolute stream budget with cooperative cancellation and cleanup, including blocked conversion and paused consumers. |
| E04, E06 | Compact roster join and exact bounded sphere query. Keep split hydration for wide parents. |
| F01, F03–F04, F07 | Transaction controllers, optional reference checks, contiguous batches and opt-in FIFO reservations. |
| G01–G02, G04, G08–G09 | Shared write generations and explicit lookup policies, snapshot-only negative caching and detached counters. External writes require explicit invalidation. |
| H10 | The offline entry avoids JDBC and exits naturally. The root still loads the native bridge. |
| H01, H03–H04 | Optional startup measurements, isolated snapshot reads and named pool profiles with peak demand guidance. |
| H02, H06–H07 | Opt-in module flags, bulk permits and a probe schedule for callers that maintain successful-use timestamps. |
| I04, I07, I11 | Count reuse, bounded totals, structural review and measurement provenance. |
| I12 | Access strategies for validated projections. Leave deployment indexes to the operator. |
| J11–J13 | Decoder 2.5.0 grouped catalogue edits, ordered file workers and single-revision blueprint previews. |
| K04–K05 | Allowlisted diagnostic output and comparison of configured and JVM-loaded driver artifacts on a disposable database. |

## A. Fidelity and isolation

| ID | State | Original opportunity |
|---|---|---|
| A01 | Implemented | Preserve SQL NULL for BOOLEAN, DOUBLE and SMALLINT. Both modes returned `false, 0, null, 0` for four NULLs including INTEGER. Extend presence encoding and the fallback. |
| A02 | Implemented | Offer exact DECIMAL/NUMERIC as text with scale; `12345678901234567.89` became `12345678901234568` in both modes. |
| A03 | Implemented | Isolate cached result ownership on insertion and hits. Changing `a.rows[0][0]` changed a later hit on identical SQL to `mutated`. |
| A04 | Implemented | Snapshot both sides of preview consistently; no-op bytes `[1,2]` became Uint8Array vs Buffer and `changed:true`. |
| A05 | Implemented | Reuse the signed 64-bit bound check for page cursors; a 19-digit token can exceed BIGINT. |
| A06 | Implemented | Define a single exact ID conversion contract across facade, models, JSON and lookup keys. BIGINT text survived probe 1. |
| A07 | Implemented | Remove only the failed controller initialization promise from the registry. |
| A08 | Implemented | Close the facade once, settle pending initialization and reject reuse of retained controllers. |
| A09 | Implemented | Specify DATE, TIME and TIMESTAMP transport instead of relying on implicit JVM formatting. |
| A10 | Implemented | Version and validate the private frame; reject malformed sizes or type layouts with location. |

## B. JDBC round trips and transfer

| ID | State | Original opportunity |
|---|---|---|
| B01 | Implemented | Prototype a bounded prepared statement cache per physical connection. The parameter cache does not by itself reuse a JDBC handle. |
| B02 | Implemented | Cache result layouts for stable prepared projections; avoid repeated metadata calls. |
| B03 | Implemented | Combine repeated parameter binding calls in one JVM operation for hot statements. |
| B04 | Implemented | Make bounded row blocks selectable on the regular executor after A01–A02. |
| B05 | Implemented | Expose a row cap through the parameterized module, with the same semantics as ordinary queries. |
| B06 | Implemented | Cap row blocks by encoded bytes as well as row count. |
| B07 | Implemented | Tune block size with time-to-first-page and throughput profiles. |
| B08 | Evaluated | Compare direct byte transfer against Base64 framing through the actual Node/Java bridge. |
| B09 | Implemented | Reduce UTF-16 conversion copies; compare in-place swapping on a private range with existing decoding. |
| B10 | Implemented | Add a positional fast reader for aliased or duplicate labels where the result API preserves positions. |
| B11 | Implemented | Expose why a fast reader was skipped: missing class, unsupported type, duplicate label, explicit opt-out. |
| B12 | Evaluated | Benchmark statement execution without unused metadata on write-only paths. |

## C. Streams, cancellation and exports

| ID | State | Original opportunity |
|---|---|---|
| C01 | Implemented | Add prepared streaming with bound values, rather than requiring hand-built SQL for the cursor. |
| C02 | Implemented | Expose `iterate` and `batches` on typed projections using the same validators as select. |
| C03 | Implemented | Thread AbortSignal and a single absolute deadline through pool wait, prepare, run, fetch and mapping. |
| C04 | Implemented | Distinguish cancellation requested, cancellation confirmed and an operation still draining. |
| C05 | Implemented | Add a strict cursor-required option and report materialized fallback. |
| C06 | Implemented | Offer one-block prefetch for throughput, keeping demand-driven reads as default. |
| C07 | Implemented | Provide Node Readable and pipeline recipes with backpressure and abort. |
| C08 | Implemented | Stream NDJSON and CSV exports with explicit null, ID, date and binary policies. |
| C09 | Implemented | Resume an interrupted export from the last acknowledged unique key. |
| C10 | Implemented | Expose first-row, last-row and consumer wait times independently. |

## D. Typed SDK and pagination

| ID | State | Original opportunity |
|---|---|---|
| D01 | Implemented | Resolve types once per projection and reuse column descriptors during mapping. |
| D02 | Implemented | Compile validated projections once for paging instead of validating and rebuilding visible rows twice. |
| D03 | Implemented | Skip diagnostic timings and envelope allocation when callers only request rows. |
| D04 | Implemented | Add typed comparisons, ranges and bounded IN predicates using bound values. |
| D05 | Implemented | Add literal contains/prefix search with explicit case behavior and escaping. |
| D06 | Implemented | Add nested all/any predicate groups with depth and parameter budgets. |
| D07 | Implemented | Extend keyset pagination to compound primary keys and strings. |
| D08 | Implemented | Carry filters and multi-column ordering into pages, appending a unique tie breaker. |
| D09 | Implemented | Version cursor tokens with table, filter fingerprint, direction, key types and order. |
| D10 | Implemented | Add `hasMore` using one extra row, with exact totals optional, including the Admin view path. |
| D11 | Implemented | Add typed `one`, `maybeOne`, `exists`, `count` and scalar reads sharing a narrow projection. |
| D12 | Implemented | Add allowlisted grouped aggregates and typed aliases for common reports. |
| D13 | Implemented | Expose a read-only query description: selected fields, parameter types, caps and ordering. |
| D14 | Implemented | Add reusable named projections and typed key objects inferred from the catalog. |
| D15 | Implemented | Offer positional rows plus a column descriptor for transformation-heavy consumers. |

## E. Relationships, spatial queries and table workflows

| ID | State | Original opportunity |
|---|---|---|
| E01 | Implemented | Add field selection per fleet, member and entity level, avoiding `SELECT *` including binary fields. |
| E02 | Implemented | Add per-parent and global relation limits with explicit continuation or partial markers. |
| E03 | Implemented | Group members as each chunk arrives and deduplicate entity IDs before hydration. |
| E04 | Implemented | Compare projected joins with existing split loading by fan-out and selected width. |
| E05 | Implemented | Add a bounded viewport API for sector and entity projections with independent caps and explicit truncation. |
| E06 | Implemented | Compare axis-aligned prefilters and exact squared-distance predicates for sphere searches. |
| E07 | Implemented | Batch docking traversals for many entities by frontier with shared ancestor memoization. |
| E08 | Implemented | Provide a bounded hierarchy view sharing the relation loader instead of separate bespoke traversals. |
| E09 | Implemented | Combine TRADE_HISTORY scalar statistics into one conditional aggregate plus the top-factions query. |
| E10 | Implemented | Combine SYSTEMS ownership counts in one pass and add a compact territory projection. |
| E11 | Implemented | Add a batched route adjacency query across origin and destination sectors. |
| E12 | Implemented | Add grouped per-entity effect summaries without materializing every effect. |
| E13 | Implemented | Add player lookup by mixed account, game and display names with explicit disambiguation. |
| E14 | Implemented | Add bidirectional conversation pagination using a stable timestamp and unique tie breaker. |
| E15 | Implemented | Return grouped sector counts for map overlays instead of loading all individual records. |
| E16 | Implemented | Add cell-length and occupancy summaries so storage analysis can skip unnecessary decoding. |
| E17 | Implemented | Offer trade node summaries with item content opt-in and deferred decoding. |
| E18 | Implemented | Exercise atomic increments by full NPC key and replace read-modify-write where needed. |
| E19 | Implemented | Add idempotent multi-sector observation updates for one observer. |
| E20 | Implemented | Show range reservation beside single ID allocation in onboarding, with a decision table for callers. |

## F. Write safety and throughput

| ID | State | Original opportunity |
|---|---|---|
| F01 | Implemented | Expose a transaction-bound SDK facade for projections and controller writes. |
| F02 | Implemented | Add an explicit atomic bulk mode backed by existing native batches. Keep stop-on-error and partial-success contracts separate. |
| F03 | Implemented | Preload distinct foreign keys per batch on the transaction connection. |
| F04 | Implemented | Group compatible write shapes while preserving order where statements depend on each other. |
| F05 | Implemented | Expose per-item batch outcomes, including unknown affected counts and partial execution. |
| F06 | Implemented | Detect support for UPDATE RETURNING once per driver instead of repeatedly attempting an unsupported form. |
| F07 | Implemented | Offer an explicit short-window range allocator for high contention on one sequence. |
| F08 | Implemented | Guard sequence arithmetic at safe integer boundaries and document exact representation for larger counters. |
| F09 | Implemented | Add bounded retries only for classified transient failures on replayable operations. |
| F10 | Implemented | Offer multi-cell conditional edits inside one transaction, distinct from current auto-commit CAS. |
| F11 | Implemented | Add conditional scalar patches with field-level conflict details and no-op detection. |
| F12 | Implemented | Make large cleanup operations previewable in chunks with progress and a resumable key. |

## G. Cache behavior

| ID | State | Original opportunity |
|---|---|---|
| G01 | Implemented | Coordinate invalidation across query, controller and schema caches on successful writes. |
| G02 | Implemented | Replace broad clears with table or key generations when dependencies are known. |
| G03 | Implemented | Coalesce concurrent identical misses within one session and consistency scope. |
| G04 | Implemented | Offer explicit fresh, cached, and snapshot read policies across facade and controllers. |
| G05 | Implemented | Use constant-time recency updates rather than scanning candidates on each eviction. |
| G06 | Implemented | Account for actual byte views, strings, Maps and model data when admitting entries. |
| G07 | Implemented | Make cacheability explicit for volatile, session-dependent or unknown SQL. |
| G08 | Implemented | Add very short negative caching for stable snapshot lookups only. |
| G09 | Implemented | Provide per-layer cache explanations and counters for misses, bypasses, expiry, admission and invalidation. |
| G10 | Implemented | Bound query tracking cardinality separately from result storage. |

## H. Startup, connection pool and shutdown

| ID | State | Original opportunity |
|---|---|---|
| H01 | Implemented | Break startup into import, JVM, driver, world validation, connections, modules and first usable query. |
| H02 | Implemented | Add a minimal read profile using current module flags; lazily initialize expensive optional modules if justified. |
| H03 | Implemented | Prototype a warm read worker for repeated Admin tasks on an immutable snapshot. |
| H04 | Implemented | Tune initial connection count and lazy expansion against observed demand. |
| H05 | Implemented | Expose queue depth limits, overload errors and cancellation handles at checkout. |
| H06 | Implemented | Separate bulk scan and interactive admission budgets. |
| H07 | Implemented | Tune health-check frequency with last successful use and staggered probes. |
| H08 | Implemented | Verify connection state restoration before handing it to the next borrower. |
| H09 | Implemented | Add leak attribution and draining shutdown with a bounded grace period. |
| H10 | Implemented | Add a process-exit probe without forced `process.exit` to separate native handles from SDK timers. |

## I. Schema analysis and reports

| ID | State | Original opportunity |
|---|---|---|
| I01 | Implemented | Fetch PUBLIC column metadata once for all requested tables and group by table and ordinal. |
| I02 | Implemented | Group index, constraint and FK metadata reads by schema rather than repeatedly fetching both relationship directions. |
| I03 | Implemented | Provide clearly named metadata-only, balanced and full-statistics presets using existing switches. |
| I04 | Implemented | Reuse count results across analysis steps and batch Admin totals via bounded UNION ALL chunks. |
| I05 | Implemented | Budget expensive DISTINCT and top-frequency calculations by type, cardinality and requested columns. |
| I06 | Implemented | Cache structural and statistical snapshots separately; invalidate based on schema, options and world identity. |
| I07 | Implemented | Extend schema drift checks to all tables, key composition, FK targets, length, precision, scale, defaults and indexes. |
| I08 | Implemented | Expose a light catalog of real tables, columns, allowed operations and optional totals. |
| I09 | Implemented | Produce a versioned deterministic schema snapshot and stable JSON diff for CI. |
| I10 | Implemented | Write large reports incrementally and publish the finished file atomically. |
| I11 | Implemented | Separate measured metrics from defaults in reports and attach provenance to recommendations. |
| I12 | Implemented | Collect and compare plans for viewport, conversation, memberships and name lookup on disposable replicas only. |

## J. Binary cells, documents and previews

| ID | State | Original opportunity |
|---|---|---|
| J01 | Implemented | Add metadata, bytes, revision and full inspection modes so callers do not always hash and decode. |
| J02 | Implemented | Group binary reads by table and column with ID and byte budgets. |
| J03 | Implemented | Reuse a privately owned byte snapshot for hashing and decoding instead of copying at each boundary. |
| J04 | Implemented | Allow preparing edits from a previously read immutable revision without another read. |
| J05 | Implemented | Add bounded binary diffs with ranges, total changed bytes and hex windows on demand. |
| J06 | Implemented | Add semantic typed diffs for inventory, fleet commands and resources alongside byte diffs. |
| J07 | Implemented | Add an optional resource resolver for known entity filename variants; build one index per snapshot. |
| J08 | Implemented | Return an entity inspection bundle with selected related rows, file identity, tag paths and independent errors. |
| J09 | Implemented | Add a reusable offline preview session with isolated checkpoints and filesystem copy-on-write where supported. |
| J10 | Implemented | Add edit descriptions with field, profile, expected revision, size change and conflict recovery instructions. |
| J11 | Implemented | Benchmark Decoder 2.4 grouped inventory and catalog operations against the current SDK wrappers. |
| J12 | Implemented | Prototype a bounded DocumentPool for independent file work, outside JDBC and transaction ownership. |
| J13 | Implemented | Evaluate immutable revision reuse and unchanged archive payload reuse for repeated blueprint inspections. |
| J14 | Implemented | Add streaming validation of known binary fields with per-code counts and sampled error locations. |

## K. Observability, CLI and developer ergonomics

| ID | State | Original opportunity |
|---|---|---|
| K01 | Implemented | Add optional query lifecycle events with trace ID, phase timings, row count, bytes and fast-path reason. |
| K02 | Implemented | Expose a per-operation query counter, duplicate-shape detector and budget assertion for tests. |
| K03 | Implemented | Collect normalized latency percentiles, event-loop delay, RSS, pool occupancy and queue depth in one snapshot. |
| K04 | Implemented | Redact SQL values, binary payloads, player fields and local paths in shareable diagnostics. |
| K05 | Implemented | Add `doctor --deep` to verify actual JVM loading, JAR identity, bridge ABI and fast reader invocation on a throwaway database. |
| K06 | Implemented | Add version, help per command, explicit option validation and consistent exit codes. |
| K07 | Implemented | Version CLI JSON envelopes and provide compact output with explicit truncation and omission markers. |
| K08 | Implemented | Add binary output choices for metadata, limited hex, selected paths or explicit full decode. |
| K09 | Implemented | Provide read-only `tables`, `describe`, `select`, `page` and `export` commands backed by validated SDK options. |
| K10 | Implemented | Add `worlds` discovery and an installation summary with resolved paths and selected configuration sources. |
| K11 | Implemented | Extend test-world recipes beyond fleets to composite keys, malformed blobs, large IDs and competing writers. |
| K12 | Implemented | Add a common error guide mapping stable codes to recovery actions, retryability and diagnostic examples. |
| K13 | Implemented | Document one working recipe per consumer: paged Admin inspector, DynMap bounds and entity details. |

## L. Integration, packaging and continuous validation

| ID | State | Original opportunity |
|---|---|---|
| L01 | Implemented | Test `import { HSQLManager, QueryExecutor } from 'starmade-db'` in both consumers before adding exports. |
| L02 | Implemented | Add `./catalog`, `./doctor` or `./testing` subpaths only where finer import boundaries help. |
| L03 | Implemented | Align watch mode with builds that copy declarations and compile the optional Java helper. |
| L04 | Implemented | Test the packed consumer with strict TypeScript NodeNext and bundler resolution, including a run without `skipLibCheck`. |
| L05 | Implemented | Validate the supported Node floor and other maintained deployment versions against the actual native bridge. |
| L06 | Implemented | Stamp Decoder version, revision and dependency mode in development, CI and release provenance. |
| L07 | Implemented | Reconcile repository, bug tracker and package links with the canonical owner. Local origin and release URL use `blackcancer`; manifest uses `InitSysRev`. |
| L08 | Implemented | Replace one-version publication constants with a verified release manifest for subsequent versions. |
| L09 | Implemented | Compare the actual final archive file list with approved paths, including bundled dependencies and generated docs. |
| L10 | Implemented | Generate a deterministic public API diff against the prior release. |
| L11 | Implemented | Extend documentation quality checks to generated row declarations and runnable English examples. |
| L12 | Implemented | Add a dedicated benchmark workflow with machine-readable raw samples and environment metadata. |
| L13 | Implemented | Add independent row fidelity oracles for the JVM helper and fallback, including binary, date and numeric boundaries. |
| L14 | Implemented | Generate property-based round trips for pages, projections and batches from synthetic catalog data. |

## M. Additional measured query opportunities

| ID | State | Original opportunity |
|---|---|---|
| M01 | Implemented | Provide grouped, projected ID lookups alongside existing full-model `findByIds`. For 190 ordered distinct IDs, 190 point reads in groups of four took **353.186 / 503.288 ms** versus **19.367 / 45.550 ms** for two IN statements (100 + 90), **18.24×** by median. |
| M02 | Implemented | Turn the aggregate pattern into a reusable statistics helper after E09. Five parallel scalar queries took **15.123 / 42.414 ms** versus **6.596 / 15.838 ms** in one request on 58 trades, **2.29×** by median. |
