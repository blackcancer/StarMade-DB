# Verification of fixes

StarMade-DB and StarMade-Decoder include fixes for the incompatibilities
identified on September 23, 2026. The
[compatibility report](SCHEMA_VALIDATION.md#corrections-open-20260923)
details the contracts, read profiles, and limits of the verification.
The initial noncompliant result and the September 12 and 20 verification
results are retained as historical records.

The fixes address the eight findings from the initial audit and the
additional regressions uncovered while extending the tests. The
[StarMade schema validation](SCHEMA_VALIDATION.md) uses the game schema and
Java sources as references. The Java sources were consulted locally and
remain private.

## External changes and server activity (2.3.0)

On 2026-12-14, local validation with Node.js 24.24.0, JDK 24 and HSQLDB
2.3.4 passed 4,575 tests. All 96 executable TypeScript files reached 100%
lines and branches individually. The JSDoc check covered 5,684 declarations,
including private members. The package checks passed in both consumer layouts.

The separate JVM in `tests/sdk/changes.test.ts` writes to a disposable database.
Assertions cover exact keys, commit, rollback, checkpoint recovery and shutdown.
See [notification latency](PERFORMANCE.md#external-change-notifications).
The separate `mod/verify.sh` gate exercised the installed StarLoader API with
synthetic events and a Node consumer. JaCoCo 0.8.13 reported zero missed
lines or branches in both companion classes. A live multiplayer session
remains untested. No game sources or server JARs are distributed.

## Version 2.2.0

The final release candidate passed 4,567 tests on each runtime. The
release uses the same SDK source and tests. The build toolchain changed
after the candidate to support downloads on fresh machines.
All 94 executable TypeScript files reached 100% line and branch coverage
individually. JSDoc covered all 5,644 declarations including private members.
The Linux x64 checks used OpenJDK 24.0.2 and Decoder 2.5.0.

| Node | Lines | Branches | Offline installation |
|---|---:|---:|---|
| 22.12.0 | 64,955 | 11,980 | Admin and DynMap passed |
| 24.24.0 | 64,955 | 12,012 | Admin and DynMap passed |

The two candidate archives matched byte for byte. The local GitHub Packages
repack preserved all 2,725 paths. The [dependency audits](#dependency-check-12-december-2026)
reported zero findings.

## December 2026 SDK work in progress

### Final six experiments

The [final measurements](PERFORMANCE.md#final-six-decisions) cover B03,
B08, B12, H01, H03 and H04 on 12 December 2026. Four opt-in paths were
adopted. The direct byte and update probes remain benchmarks only.
The [inventory](INVENTORY.md) records 152 implementations and two
completed evaluations in the original order. No experiments remain open.

The final `npm run validate` in an isolated copy passed 4,566 tests.
All 94 executable TypeScript files individually passed the blocking
100% line and branch thresholds (64,949 lines and 12,010 branches).
JSDoc covered 5,644 of 5,644 declarations including private members.
These coverage totals exclude Java and standalone scripts. The source,
tests and compiled runtime matched the working tree. The 429-file npm
archive passed strict consumer compilation and runtime checks in both
layouts. The SDK type contracts, CLI checks and workflow lint passed
locally. No remote release or CI run was performed.

The new integration tests in `tests/sdk/experiments-next.test.ts` check
pool admission and lease reuse, anonymous timings, disposable CLI startup,
nullable strings and rollback, modified snapshots, invalid copies, queue
saturation, abort, idle expiry, rejected reads, restart and disposal.
The public and internal API references regenerated identically. Compared
with v2.1.0, the local API report lists 362 additions and 12 changes.
The only removed source declaration is RowId, which is still re-exported.
The offline package passed both Admin and DynMap checks with 2,706 files,
including actual worker reads and Decoder 2.5.0 at 969aff6.

### Follow-up on the 16 experiments

On 12 December 2026, npm run validate passed 4,561 tests after the
[follow-up](PERFORMANCE.md#follow-up-on-the-16-experiments). All 92 executable
TypeScript files individually passed the blocking 100% line and branch
thresholds. Totals were 64,665 lines, 12,028 branches and 2,605 functions.
JSDoc covered all 5,618 declarations including private members. The original
sampling test exceeded 30 seconds before bounded sample reuse and passed
in 8.50 seconds in the final suite with the same timeout and assertions.
The SDK contracts, generated references, inventory and workflow lint passed.

The 420-file npm archive passed Admin and DynMap checks, including NodeNext
and bundler compilation and natural exit after importing the offline path.
The bundled installation check verified 2,697 files and both consumer
layouts with Decoder 2.5.0 at 969aff6, Node 20.20.2 and JDK 24.0.2.
These checks ran locally. No remote publication was performed.

### Previous inventory review

On 12 December 2026, npm run validate passed 4,555 tests. All 91
executable TypeScript files reached 100% of lines and branches individually
under the blocking c8 gate. Totals were 64,474 lines, 11,820 branches and
2,581 functions. The JSDoc gate covered 5,605 of 5,605 declarations,
including private members. The TypeScript coverage figures exclude Java,
standalone scripts and probes. Strict SDK contracts, generated documentation
reproducibility, inventory order and local workflow lint checks passed.
This is a local working tree result. No publication or remote run is implied.

The final inventory review adds transaction and cache integration checks
in `tests/sdk/completion.test.ts`, negative and positive TypeScript
contracts, prepared-stream cancellation and telemetry assertions. The
[decision table](INVENTORY.md#decisions-for-the-final-35-entries) links
the public features to the [measurements](PERFORMANCE.md#final-inventory-comparisons).
The API comparison against v2.1.0 found eight changed entries, including
the expanded shared cache statistics. The RowId source declaration moved
and its SDK export remains available.

The packed consumer check verified 416 files and both layouts including
the typed transaction and lookup APIs. The offline installation check
verified 2,693 files with bundled Decoder 2.5.0 at 969aff6 under Node
20.20.2 and JDK 24.0.2. Both installations ran the deep doctor and
a synthetic fleet query. A separate local negative check initialized
the JVM with the correct driver, changed HSQLDB_JAR to an unrelated
temporary file, and confirmed a failing loaded-driver digest despite
a successful block read. The JVM kept its original driver. The system
Java runtime lacks JNI headers, so offline installation used a complete
JDK with the matching Node headers. The two Java source files reviewed
in the repository implement the project helper and its build script.
Neither the package nor the working file inventory contained game sources.

### Earlier verification

An earlier 12 December development build passed 4,545 tests with Decoder 2.5.0
and java 0.18.0 on Node 20.20.2. All 88 executable TypeScript files
individually reached 100% line and branch coverage under the blocking
c8 gate. Totals were 64,130 lines, 11,616 branches and 2,550 functions.
All 5,575 declarations passed the JSDoc check, including private members.
These totals exclude Java and standalone tools. Strict SDK type contracts
also passed. The report IDs match the original research order.

The local archive contained 404 files. Both Admin and DynMap consumer
layouts passed compilation under NodeNext and bundler resolution and
ran the new projection, transaction, inspection and cleanup assertions.
The command help and exit-code checks passed. The v2.1.0 API comparison
reports one removed source declaration for RowId. Its definition moved
to core/RowId and the SDK still re-exports the type. The comparison also
reports seven changed entries. Review the [SDK guide](SDK.md) before
upgrading. No remote CI run or release is implied.

Run `node tools/verify-generated.mjs` to check seeds 13, 4099 and
65537 against SQL after atomic inserts. The probe reduces each 26-row
duplicate-key failure to the two colliding rows and verifies rollback.
`node tools/verify-projections.mjs` confirms that the three PUBLIC
metadata queries exclude a second schema and preserve the order and
uniqueness of a composite index. Three fleet memberships share two
distinct entity keys.

The extended JDBC checks use only disposable worlds. Two concurrent
editors produced one successful update and one field conflict. A 201-key
lookup used three queries and the same budget rejected an extra read.
Trade summaries needed two queries plus one explicit item fetch. Two
separate diagnostic worlds retained independent state. Run
`node tools/verify-extended.mjs` after building.

An earlier development tree with Decoder 2.5.0 passed 4,526
tests on Node 20.20.2 with java 0.18.0. The per-file gate accepted all
86 executable TypeScript files, covering 63,638 lines and 11,288 branches.
JSDoc covered 5,546 of 5,546 declarations including private members.
The extracted archive had 396 files. The separate offline install probe
verified 2,673 paths per bundled package on each of three Node versions.

An earlier local validation with Decoder 2.5.0 passed 4,517 tests.
All 84 executable TypeScript files reached 100% lines (63,412) and
branches (11,179) individually. All 5,516 declarations passed the JSDoc
check, including private members. The packed consumer checks passed for
both layouts with 388 archive files. This covers the TypeScript SDK, not Java or benchmark scripts.

An earlier local c8 run on 12 December passed 4,487 tests with 62,322 lines
and 10,600 branches covered across 76 executable TypeScript files. The
per-file gate remained enabled. The JSDoc check covered 5,410 declarations.
The linked Decoder changed to 2.5.0 during development. These local checks
preceded the CI pin update to 2.5.0. The packaged consumer checks
also passed after the dependency change. A separate local pipeline smoke
test covered a slow sink, an aborted pipeline and a failing sink.

The [inventory](INVENTORY.md) has 154 entries including 152 implemented
and 2 evaluated proposals. Run `node scripts/check-inventory.mjs`
to check the IDs, report order and counts. This check covers the inventory
structure. Evidence for each behavior comes from tests and measurements.
References below identify changes, not release approval. A measured experiment
is not automatically a default setting.

| Inventory IDs | Implementation and evidence | Remaining limits |
|---|---|---|
| C04, F09, H09 | [Timeout, retry and shutdown](SDK.md#retry-and-shutdown). The tests hold a cursor and a transaction, refuse new work and check cleanup failures. | Only SDK-generated reads opt in. Native teardown can outlive the grace period. |
| C10, G03 | [Slow export sink](PERFORMANCE.md#export-sink-timing) and 50 concurrent missing-key reads on a snapshot. | Timing includes scheduling. Lookup coalescing is instance-local. |
| G02, I03, I05–I06 | [Table profiles](SDK.md#cost-limited-table-profiles) with exact counts, row and distinct limits, separate structural cache, scoped data invalidation and detached return values. | Per-statement timeout. External writes and direct JDBC access require explicit invalidation. |
| I11 | Performance provenance identifies monitor, connection health and fallback. Report views label missing measurements as unavailable. | Legacy numeric fields can contain placeholders. Check provenance before interpreting values. |
| L14 | Generated visibility batches use seeds 13, 4099 and 65537, compare an independent model to SQL, force rollback and check composite pagination with three projections. | Failures identify the seed and offending row or key. The generated JDBC probe shrinks injected duplicate keys to two rows. |
| C06, E07–E08 | [Traversal](SDK.md#traversal-and-optional-prefetch), grouped ancestors, missing flagships and one-block lookahead. | Prefetch waits for an outstanding fetch on early exit. |
| F03–F04, H07 | [Foreign-key and update grouping](PERFORMANCE.md#foreign-keys-and-contiguous-updates) and [health scheduling](PERFORMANCE.md#health-probe-scheduling). | Disposable probes only. |
| F07, H06 | [Window and admission experiments](PERFORMANCE.md#request-windows-and-admission). | No production scheduling policy. |
| H03, I12, J13 | [Warm process, disposable plans and revision reuse](PERFORMANCE.md#traversal-child-processes-and-archive-reuse). | Fixture-specific probes. |
| I10, J06, J09, K04 | [Report output](SDK.md#traversal-and-optional-prefetch), [semantic comparisons, previews and shareable errors](SDK.md#document-review-and-diagnostic-sharing). | Existing report formats and logs remain separate. |
| A09 | [Wall-clock checks](API.md#jdbc-wall-clock-values) over 16 combinations. | Zone-free timestamps only. |
| B03, B08, B12 | [Java bridge alternatives](PERFORMANCE.md#java-bridge-alternatives). | The [final campaign](PERFORMANCE.md#final-six-decisions) supports B03 for nullable string batches. B08 and B12 remain closed. |
| H04, H08 | [Connection expansion](PERFORMANCE.md#connection-expansion) plus transaction safety tests. | No automatic tuning. |
| D14, I02, I07, I09 | [Generated keys, named projections and structural diffs](SDK.md#reusable-projections-and-structural-snapshots) with a three-query budget. | Live-to-live diffs include generated names. Deep analyzer and model comparisons remain separate. |
| E18–E19, F01–F02, F05, F11–F12, G01 | [Atomic SDK writes](SDK.md#atomic-writes-on-a-disposable-world), two concurrent increments, conditional rename, cleanup and rollback after 105 observations. | Use tx.controller for bound projections and writes. Legacy controller instances acquire separate leases. |
| G03–G04, G08–G09 | [Snapshot lookups](SDK.md#read-only-snapshot-lookups) with abort, eviction, failures and late completion checks. | Fresh and cached policies work on writable worlds. Only snapshot mode can retain misses. |
| L05 | Six clean offline installs, two per runtime. See the [package probe](#offline-package-installation). | Local Linux x64. Remote matrix pending. |
| B07, E04, E06, H10 | [Block sizes, query shapes and exit watchdog](PERFORMANCE.md#jdbc-block-size-relationships-and-process-lifetime). | Neither child exited within 15 seconds. |
| A10, B06, B09–B11 | SMR1 version and layout checks, in-place text decoding, positional duplicate labels in exact mode and fallback diagnostics. | Oversized Java frames fail at 16 MiB. No partial cursor restart. |
| B01–B02 | [Single-lease experiment](PERFORMANCE.md#jdbc-handles-and-decoder-experiments) checks handle and layout reuse. | Capacity one with alias, schema epoch, type and session changes tested. |
| C01, C03, C05, H05 | Prepared streams, explicit cursor requirement, queue cancellation and admission limits. | Cancellation is cooperative after checkout. The stream deadline covers admission and pauses. Native preparation and cleanup may settle later. |
| C07–C10 | CSV and NDJSON sink, durable page checkpoints, readiness and sink timings. | A failed page may replay. |
| D03, D12–D13, D15 | Offline placeholder descriptions, numeric sums and counts, positional tuples and diagnostic opt-in. | No consistent timing benefit for tiny projections. |
| E01–E03, E10–E17 | Compact fleet cards, territory, station, route and conversation pages, player names, effects and sector counts, storage usage. | The legacy summary retains fixed fields. The new projection uses per-parent shares. Name search matches exact account or display names. |
| F06, F08, F10 | Unsupported RETURNING detection per controller, safe counter checks and transaction-scoped binary edits. | Numeric sequences remain restricted to safe integers. |
| G05–G07, G10 | Query executor recency, byte estimates, volatile expression bypass and bounded history. | CacheManager measures binary views and maintains recency independently of the query cache. |
| J01–J05, J07, J10, J14 | Grouped cells, immutable internal bindings, edit descriptions, changed ranges, validation and offline file lookup. | Transient JDBC block size is independent of the output budget. The optional window helper has a separate byte budget. |
| J11–J12 | [Decoder edit and pool experiments](PERFORMANCE.md#jdbc-handles-and-decoder-experiments). | Synthetic files only. |
| K05–K10, L14 | Driver hash, JDBC probe, command help and read-only routes, seeded page and projection checks. | The deep check requires the optional helper. |
| L08–L09 | Release manifest and file-list verification against the existing release. | Validation below covers a local repack. No publication. |
| A01–A02, L13 | Explicit values in row-stream-jdbc.test.ts exercise both JDBC paths, including dates, bytes, null primitives, scaled decimals and BIGINT. | Exact conversion requires opt-in. The Java helper has functional tests, not a Java coverage percentage. |
| A03–A05 | Cache ownership, preview snapshots and cursor limits are checked in row-stream-jdbc.test.ts and workflow.test.ts. | Preview observers must return serializable data. |
| B04–B05 | Regular block reads, streamed exact values and parameterized caps are exercised on HSQLDB. | Block selection remains optional. |
| D01–D02, D10, M01 | Projection descriptors, key handling, positional lookups and hasMore have workflow and compile-time checks. | Positional lookup requires one integer key. Paging supports composite keys. |
| D04–D06 | Literal searches, comparisons, ranges, IN and grouped conditions on select calls. | The same predicates apply to ordered pages. |
| A06–A08 | Signed grouped and facade keys, controller retry, concurrent closure and handle invalidation. | Use toExactJSON for signed model keys. Legacy serialization remains unchanged. |
| C02, D07–D11, K11 | Composite and text paging, typed iterators, cardinality helpers and synthetic tables. | No shared transaction across pages. |
| E05, I01, I04, I08 | Bounded viewport and grouped SDK catalog with optional totals. | The deep schema analyzer remains separate. |
| K01–K03 | Operation budgets, reader selection, payload estimates, mapping time, duration percentiles and pool snapshots. | Positional parameterized module only. |
| L01, L04 | Strict NodeNext and bundler checks on the extracted SDK use linked dependencies. The [bundled probe](#offline-package-installation) installs into isolated Admin and DynMap layouts. | Existing applications remain unchanged. |
| L03 | Clean build and live edits of both SDK declarations and Java helper verified on a disposable checkout. | Restart JVM after rebuilding Java. |
| L11 | JSDoc and API generation include generated row members. The consumer check compiles and runs the fleet, inspector and atomic recipes extracted from the guide. | Negative projection tests are in tests/sdk/types.contract.ts. |
| E09, E20 | Two trade queries and a range-allocation example with persisted sequence checks. | See [measurements](PERFORMANCE.md#local-sdk-comparison-12-december-2026). |
| K12–K13 | [Recovery actions and SDK examples](SDK.md#error-recovery). | Actual application deployments remain outside the test. |
| L06–L07, L12 | Linked revision checks, project links and raw timing samples. | Bundled candidates carry Decoder version, mode and commit. Historical published archives are unchanged. Remote workflow pending. |

The [startup experiment](PERFORMANCE.md#fresh-process-startup-profiles)
covers H01–H02 without changing module defaults. L02 adds a [standalone doctor import](PERFORMANCE.md#diagnostics-import-cost). L10 adds a local API comparison, described in the
[API guide](API.md#reviewing-compatibility-against-v210).
The [inventory](INVENTORY.md) identifies open work by report ID. See [SDK examples](SDK.md) for the public contracts.

### Offline package installation

On 12 December the native bridge java 0.16.2 failed to compile under Node
24.24.0 in the V8 indexed getter. The lockfile now selects java 0.18.0
and nan 2.30.0. The earlier Node 20 compatible build passed the following local checks
on Linux x64, with OpenJDK 24.0.2, HSQLDB 2.3.4 and Decoder 2.5.0 at
`969aff69732b0b1c003b2ed5ce828e12cc772989`.

| Node | ABI | Admin layout | DynMap layout |
|---|---:|---|---|
| 20.19.0 | 115 | Deep doctor and query passed | Deep doctor and query passed |
| 22.12.0 | 127 | Deep doctor and query passed | Deep doctor and query passed |
| 24.24.0 | 137 | Deep doctor and query passed | Deep doctor and query passed |

After building both projects, set `JAVA_HOME` to a complete JDK and set
`HSQLDB_JAR`. Run `node scripts/check-bundled.mjs` with the matching Node
headers available to node-gyp. Preparing dependencies from the two
lockfiles can require the registry. The subsequent two npm installs use
offline mode and a private empty cache. The test removes third-party
logs and Java example archives from its temporary staging area, checks the
file list and installs the bundled SDK in isolated Admin and DynMap layouts.
Both import from the package root, run `doctor --deep` and read a synthetic
fleet. The archive is disposable unless an explicit output directory is passed to the check. The two applications retain their existing
imports and deployment settings.

The installed probe records Node, ABI, architecture, JDK, Decoder revision,
dependency mode, file count and archive SHA-256. The Decoder check uses
the workflow revision and the lockfile version. Local changes to its
source, build scripts, native files, CLI, manifest, lockfile or TypeScript
configuration block timing. Rebuild before measuring because Git cannot
identify stale ignored build outputs.

### Release archive checks

The historical npm archive for v2.1.0 contains Decoder 2.3.0. Its SHA-256
matches the previous publication workflow. A local GitHub Packages repack
preserved all 2,602 paths. The manually dispatched workflow now reads
`.github/release.json`. Check the archive with `node scripts/check-release.mjs
archive.tgz pack.json` before publishing. The manifest binds version,
Decoder version, compressed SHA-256 and SHA-256 of sorted package-relative
paths joined with LF (no final newline). For a new release review the actual
path list and the dependencies before updating those values. The workflow
checks the existing prohibited file patterns independently.

### Dependency check (12 December 2026)

The stable 2.2.0 lockfile pairs node-gyp 13.2.0 with tar 8.1.7.
The older node-gyp called tar with a stream API that tar 8 no longer
accepts. This failed on GitHub Actions when the headers were downloaded,
although local header files had worked. Fresh cache checks on Node
22.22.2 and 24.24.0 downloaded headers and verified their checksums.
The supported Node range is `^22.22.2 || ^24.15.0 || >=26.0.0`.
Both stable lockfile audits returned zero findings.

The earlier 2.2.0-rc.1 candidate required Node.js 22.12.0 and used
java 0.18.0 and node-gyp 12.4.0 and pins tar 8.1.7 via npm overrides.
The previous candidate used tar 7.5.24. Its production audit reported
three high-severity packages and the full audit reported two. Both
reports traced the finding to tar. Both lockfile audits now report zero
findings (`npm audit` and `npm audit --omit=dev`, 12 December 2026).

Clean installs with strict engine checks compiled the native bridge on
Node 22.12.0 and 24.24.0. On both runtimes, node-gyp also extracted
the matching local headers from a tarball using the overridden tar
dependency. The extracted node.h matched the input byte for byte.
The offline installation check verifies the tar version inside the
installed package. This matters because a consuming project does not
inherit the SDK's root npm overrides.

## Initial audit findings

| Finding | Fix and evidence |
| --- | --- |
| The pool assigned the same connection to two borrowers concurrently | The pool reserves connections before any wait and counts pending creations toward capacity. Pool concurrency and lifecycle tests cover these guarantees. |
| The global pool ignored the requested world | Each factory owns pools keyed by URL and configuration. JDBC tests cover separate databases and managers sharing one database. |
| The pool retained transaction options | Transactions restore the original options and use native rollback. The pool invalidates completed contexts and discards sessions it cannot restore. |
| Different queries collided in the cache | Cache keys preserve the exact SQL and limits. Mutations invalidate the cache, and stale in-flight results are discarded. |
| Execution timeouts were ignored | JDBC receives the timeouts. After cancellation, the session waits for the operation to finish before it can be reused. |
| Disabling metrics also disabled SQL validation | Validation runs independently and prevents execution if the validator fails. |
| ESM models used `require` | ESM imports and deferred relationship resolution are covered by decoding and model tests. |
| The `starmade-db/interfaces` export was missing | The entry point was added. Resolution of all six package exports and their declarations was verified. |

[Controller behavior and JDBC guarantees](#controleurs-et-garanties-jdbc)
covers additional guarantees. Tests cover HSQLDB aliases, BIGINT IDs,
concurrent allocations, composite keys, JDBC errors, cancellations, and
private methods.

## Method

`npm run validate` checks types, JSDoc descriptions, and coverage of all
executable TypeScript files in `src`. The command enforces 100% line and
branch coverage **per file**. Only `.d.ts` declaration files are excluded.
The coverage thresholds are met without coverage exclusion annotations.

The JSDoc check walks module declarations and class, interface, and enum
members, including protected and private members. It verifies that each
has a description. The guides and comments were also reviewed for
accuracy. The [public](api/reference.md) and [internal](api/internal.md)
references are generated from the same declarations.

Each run uses a temporary copy of `tests/sandbox` and in-memory HSQLDB
databases. The driver is `/srv/StarMade/lib/hsqldb.jar`. The isolated JVM
startup tests run before the native bridge starts in the main test process.

## StarMade-Decoder 2.3.0 SDK integration — December 11, 2026

`npm run validate` passes with **4,476 tests** and meets the enforced
thresholds of 100% line and branch coverage in each of the **72 executable
files**, with no skipped tests. The suite runs on a working copy with
Node.js 20.20.2, OpenJDK 24.0.2, the local HSQLDB driver, and the
StarMade-Decoder `v2.3.0` archive.

| Metric | Covered / total |
| --- | ---: |
| Lines | 61,900 / 61,900 |
| Branches | 10,395 / 10,395 |
| Functions | 2,404 / 2,404 |
| Public, protected, and private JSDoc declarations | 5,208 / 5,208 |

Verification covers diagnostics for corrupt cells, BIGINT precision, two
concurrent writes for the same revision, conflicts caused by a change in
binary padding, and cache invalidation. It also covers entity and blueprint
inspection, targeted reads of SMD3 segments, operation-specific tag
extensions, and previews of inventory, tag, and catalogue edits. The SDK
TypeScript contracts compile. The per-file counts are written to
`coverage/coverage-summary.json`.

The `StarMade-DB validation` workflow runs the suite and enforces the
thresholds on pushes to `main`, tags matching `v*`, and pull requests
targeting `main`. It builds StarMade-Decoder from the commit tagged
`v2.3.0` and verifies the checksum of the HSQLDB 2.3.4 driver fetched from
Maven Central. The distribution check verifies that the tag, manifest,
and npm lockfile agree, then checks the Git and npm file inventories.

The npm audit on December 11, 2026 still reports high-severity advisories
in the JNI build chain involving `tar` 7 and its dependents. The patched
versions of `tar` require Node.js 22. Version 2.1.0 retains Node.js 20 support,
and those advisories remain open.

## Compatibility with StarMade-Decoder 2.3.0 — December 11, 2026

StarMade-DB with its SDK tools was verified against the StarMade-Decoder
`v2.3.0` archive (`1b9b8f0`) and `fast-xml-parser` 5.12.1. Its database
codecs are identical to those in 2.2.0. The Python oracle passes for Java
remote controls and zlib-compressed prices.

`npm run validate` passes with **4,469 tests**, **5,140 JSDoc declarations**,
and **100% line and branch coverage in each of the 68 executable files**
(61,524 lines and 10,284 branches). The TypeScript contract for SDK
projections also compiles. Verification uses Node.js 20.20.2, OpenJDK
24.0.2, and the local HSQLDB driver on a copy of the fixture.

## SDK developer workflows — December 11, 2026

Verification with Node.js 20.20.2, OpenJDK 24.0.2, the world's HSQLDB
driver, and StarMade-Decoder 2.2.0 passes with **4,469 tests**. Each of the
**68 executable files** reaches 100% line and branch coverage
(61,524 of 61,524 lines and 10,284 of 10,284 branches). The JSDoc check
verifies all **5,140 declarations**, including private and protected
members and generated types. The TypeScript projection contracts compile
with the expected errors for invalid filters and columns.

Verification covers the CLI, creating and closing the synthetic world,
fleet relationships, BIGINT IDs, and diagnostics and diffs for a binary
edit previewed on a copy. The package includes the executable, declarations,
and [SDK guide](SDK.md). The fixture is generated on demand from synthetic data.

## JDBC optimizations — December 11, 2026

`npm run validate` passes with **4,459 tests**. The exact counts confirm
that each of the **61 source files** meets the enforced thresholds.

| Metric | Covered / total |
| --- | ---: |
| Lines | 60,842 / 60,842 |
| Branches | 10,064 / 10,064 |
| Functions | 2,348 / 2,348 |
| Public, protected, and private JSDoc declarations | 5,031 / 5,031 |

The suite runs against an isolated StarMade-Decoder 2.2.0 package, with
Node.js 20.20.2, OpenJDK 24.0.2, and the local HSQLDB driver. The new
verification scenarios cover JDBC types, ordering and duplicates, early
cursor termination, returning connections to the pool, and rolling back
a partially failed batch. The test for 100 concurrent allocations takes
520 ms, below the five-second threshold. The package includes the
project's own JDBC helper and contains no game source code or binaries.
The [performance report](PERFORMANCE.md) provides the timings and
reproduction command.

## Compatibility with StarMade-Decoder 2.2.0 — December 11, 2026

StarMade-DB 2.0.2 (baseline `d338385`) was verified with StarMade-Decoder
`v2.2.0` (`e678f2e`). Its database codecs are identical to those at tag
`v2.0.2`. The Decoder's independent binary oracle also passes.

`npm run validate` ran with Node.js 20.20.2, OpenJDK 24.0.2, and
`/srv/StarMade/lib/hsqldb.jar` on a copy of the HSQLDB fixture. All
**4,436 tests** pass. Each of the 60 source files meets the enforced
thresholds, with 60,554 of 60,554 lines and 9,883 of 9,883 branches
covered and no new exclusions. The JSDoc check verifies all 5,008
declarations, including private and protected members. c8 writes its
reports to `coverage/` in the run directory.

## Verified results after the fixes — September 23, 2026

All **4,436 tests** pass in `npm run validate`, with none skipped.
Each of the 60 source files meets the enforced thresholds.

| Metric | Result |
| --- | --- |
| Lines | 60,554 / 60,554 — 100% |
| Branches | 9,881 / 9,881 — 100% |
| Functions | 2,331 / 2,331 — 100% |
| Public, protected, and private JSDoc declarations | 5,008 / 5,008 — 100% |

The API references were regenerated. The JDBC verification for the new
columns, the independent binary contracts, and the 13 SQL examples all
pass. The sibling Decoder repository passes 1,547 tests with none
skipped and passes its exact per-file coverage check, covering all
28,422 lines and 8,870 branches. Its JSDoc, installed package, source
boundary, and Python interoperability checks pass. The JDK reads the
corrected price data successfully, and the StarMade-3D consumer passes
its TypeScript check.

The npm package inventory was checked. It contains 285 files and no
game Java source or binaries. Both repositories shipped the fixes in
version 2.0.2. The c8 reports are in `coverage/` in each repository, and
the verification logs are in `/tmp/starmade-db-compat-20260923/`.

## Verified results — September 12, 2026

All **4,413 tests** pass in `npm run validate`, with none skipped.
The c8 measurements reach 100% in each of the 60 source files.

| Metric | Result |
| --- | --- |
| Lines | 60,461 / 60,461 — 100% |
| Branches | 9,835 / 9,835 — 100% |
| Functions | 2,322 / 2,322 — 100% |
| Public, protected, and private JSDoc declarations | 4,997 / 4,997 — 100% |

The production build (`npm run build:prod`) and final JSDoc check pass.
The full npm audit reports **0 vulnerabilities**. All six package
exports and their declaration files resolve correctly. The HTML report
is written to `coverage/index.html` and the detailed counts to
`coverage/coverage-summary.json`.

## Documented limitations

The `starmade-decoder` dependency is linked to the sibling repository.
A standalone installation requires providing that dependency. The
HSQLDB driver must match the database. JDBC streaming holds a connection
until iteration ends. Analysis scores are estimates, cache
recommendations are advisory, and exporting metrics over HTTP is
unsupported. See the [README](../README.md) and [API guide](API.md).

## Cleanup and compatibility results — September 20, 2026

Verification of the cleaned-up repository with the local Decoder 1.6.0
passes with **4,427 tests** and no skipped tests. Each of the 60 source
files meets the existing enforced thresholds of 100% line and branch
coverage.

| Metric | Result |
| --- | --- |
| Lines | 60,500 / 60,500 — 100% |
| Branches | 9,849 / 9,849 — 100% |
| Functions | 2,324 / 2,324 — 100% |
| Public, protected, and private JSDoc declarations | 4,999 / 4,999 — 100% |

The getting-started and API guides were combined in [API.md](API.md),
and the controller guarantees are grouped below. The cleanup removed
obsolete JDBC prototypes, Mocha and ts-node configurations, and the
empty TypeScript project. The test runner, both active build
configurations, the explorer, and the generated references remain in
use. IDE caches, intermediate build files, reports, and experimental
SQL data were removed from Git tracking and kept locally.

The three original binary failures were reproduced before cleanup and
fixed after an explicit scope extension. The
[binary-format evidence](SCHEMA_VALIDATION.md#decoder-compatibility--september-20-2026)
supports the new assertions for Java remote-control serialization, strict
errors on truncated data, reads of 16- and 19-byte resource cells, and
rejection of lossy conversion. The HSQLDB fixture and SQL data were
preserved as-is.

Verification on a disposable copy covered the README and API read and
transaction examples, exploration of `PLAYERS`, and a JDBC
`INSERT`/`SELECT` round trip checking the exact bytes for 16-byte resource
cells and Java remote controls. A JDK `ObjectInputStream` also read the
model's output. The public and internal references were regenerated and
local Markdown links checked. The tests run without game source files
and the repository includes none.

<a id="controleurs-et-garanties-jdbc"></a>

## Controller behavior and JDBC guarantees

This supplement describes controller behavior verified against the documented
[StarMade schema](SCHEMA_VALIDATION.md), the game Java sources consulted privately (not redistributed),
and isolated copies of the HSQLDB fixture. Tests never require writing to a running
StarMade world.

### Reads, identifiers and statistics

`findById(id, {skipCache: true})` reads the current database state without reading or
populating the controller cache. Sequence allocation uses this mode before its
compare-and-swap update.

Controller sort columns must exist in the model schema. Sort direction is `ASC` or
`DESC`; limits and offsets must be nonnegative safe integers. A zero limit means
no controller limit. Invalid options fail before cache access or SQL execution.

Computed SQL aliases use quoted lowercase names so JDBC preserves the names consumed
by controller statistics. Counts, grouped distributions and maximum identifiers are
checked against real fixture queries; JDBC uppercase column labels must not silently
turn these results into zero.

### Mutations and generated identifiers

For an auto-increment primary key omitted from `create`, when a returned record is
requested, the INSERT and identity lookup execute on the same JDBC connection before
it is released. Explicit primary keys, including zero, are preserved. BIGINT identities
returned as strings retain their exact value beyond JavaScript's safe integer range.
An unsuccessful query or unusable generated identity rejects the operation.

Nullable composite foreign keys follow SQL `MATCH SIMPLE`: if any component is null
or undefined, no parent lookup is required. StarMade's `-1` sentinel also represents
an absent reference. Fully specified references are checked against their parent.

`EffectsController.removeEffectsFromEntity`,
`PlayerMessagesController.markAllAsRead` and `VisibilityController.clearObserver`
return the affected-row count reported by JDBC, including zero.

Where a bulk operation exposes `batchSize`, it must be a positive safe integer. When their stop-on-error
option is selected, the first failure stops all subsequent batches. A bulk operation
is not automatically transactional; already completed records remain completed.

### Fleet membership and docking

Fleet membership is stored with an `ID` primary key. Composite convenience methods
resolve `(FLEET_ID, ENTITY_ID)` before changing or deleting that membership. A failed
lookup is propagated; a missing membership produces the documented missing-record
result.

Docking filters use `DOCKED_TO`, fleet membership and entity type. Stations have
`ENTITIES.TYPE = 1`. Flagship filtering compares `FLEETS.FLAGSHIP_ID` with the member's
`ENTITY_ID`; there are no `DOCKING_STATUS` or `IS_FLAGSHIP` columns.

`EntitiesController.findEntities({dockedToId})` filters children by their actual
`DOCKED_TO` parent. Dependency checks and docking-chain traversal use this relationship,
including children beyond the first 100 rows. Root, untouched and spawned predicates
remain grouped when combined with other filters.

### Coordinates and sequences

Sector coordinates are global; `(X, Y, Z)` is unique independently of `STELLAR`.
Coordinate-conflict checks preserve a zero excluded identifier. Sector protection
filters accept only documented numeric protection flags.

On HSQLDB, sequence allocation falls back to an optimistic compare-and-swap update.
An ID or range is claimed only when that update affects exactly one row. Contention
retries re-read uncached state and stop after 100 attempts. Batch sizes must be positive
safe integers and may not exceed 10,000. Concurrent allocation tests assert unique
individual IDs and disjoint ranges.
