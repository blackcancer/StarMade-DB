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
