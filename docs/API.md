# StarMade-DB API guide

This guide describes the current source API. Package version is declared in
[package.json](../package.json); historical releases are in [CHANGELOG.md](../CHANGELOG.md).

StarMade-DB 2.2.0 includes [compact fleet rosters, sphere searches and plan inspection](SDK.md#compact-reads-and-plan-inspection).
For document tools, [import starmade-db/offline](SDK.md#offline-documents-without-jdbc)
to avoid starting the native bridge.

The 2.5.0 SDK exports [PlayerCarrier](SDK.md#player-carriers-and-jump-range).
Player rows in both live readers expose `carrier?: PlayerCarrier | null`.

## Change subscriptions

Use [watchChanges](SDK.md#observing-external-commits) for committed database keys and [watchServerSignals](SDK.md#optional-starloader-activity) for aggregated server activity. Both return a handle with `close()` and `done`.

The [live monitoring guide](SDK.md#live-state-and-server-events) covers one-shot reads with `readLiveWorld`, filtered snapshots and deltas with `watchLiveWorld`, and replay with `watchServerEvents`. The latter two use the same subscription handle. Use `replayServerEvents` for saved chunks from a single session.

StarMade-DB 2.4.0 exports [ShipStealthStatus](SDK.md#ship-jamming-and-cloaking)
for entity rows from companion 0.3.0. Use the same live readers for fleet
members and independent ships.

## Transaction and cache changes in 2.2.0

Use [transaction controllers](SDK.md#transaction-controllers-and-cache-policies)
for projected reads, single-column reference checks and ordered writes
on one lease. The same section explains manager-local invalidation,
lookup policies, schema comparisons and BIGINT handling.
[Scheduling and diagnostics](SDK.md#opt-in-scheduling-and-diagnostics)
covers reservation windows, bulk admission, probe timing, module flags,
redacted reports and the loaded JDBC driver digest.

## Projected reads and maintenance

The [projection guide](SDK.md#projected-relations-and-exact-totals) covers
fleet relation budgets, route adjacency, name collisions, effects and exact
totals. The [transaction guide](SDK.md#atomic-inserts-and-maintenance)
covers native inserts, guarded fleet changes and visibility cleanup.
See [bounded output](SDK.md#inspection-and-bounded-output) for Decoder
2.5.0 inspection, validation and CLI field selection.

JDBC SMR1 blocks stop between rows once the encoded frame reaches 1 MiB.
A single row may cross this target. The frame, including its header and
row count, must fit in 16 MiB. The Java helper raises SQLSTATE 22001
on overflow. Size limits apply to the binary frame before Base64, not to
driver memory or the whole result. The SDK continues after a short
byte-limited block and rejects malformed frames without replaying the
cursor. Rebuild the helper and restart Java after upgrading.

## Profiling and lifecycle controls

Use [table profiles](SDK.md#cost-limited-table-profiles) to select columns
and control the cost of counting and grouping. Use `db.invalidate(tables)`
after external changes to known tables and `db.invalidate()` after DDL.
The returned `source` tells callers whether a statistic was measured.

[Retry and shutdown](SDK.md#retry-and-shutdown) covers `db.selectRetryable`,
`db.drain`, JDBC cancellation events and unknown write outcomes.
`db.exportRows` reports `firstRowMs`, `lastRowMs` and `consumerMs`.
The first two measure time from export start to delivery. A slow sink
delays the next row. See the [sink measurements](PERFORMANCE.md#export-sink-timing).

## Prepare the environment

Follow [installation requirements](../README.md#requirements-and-installation). Set
`JAVA_HOME` to a JDK when compiling the native bridge and `HSQLDB_JAR` to the game driver,
for example `/srv/StarMade/lib/hsqldb.jar`. This checkout also requires its sibling
`StarMade-Decoder` project at `v2.5.1`, installed and built. Use an isolated
database copy for development and tests.

## Reference and exports

The generated [public reference](api/reference.md) lists exported declarations and public
members. The [internal reference](api/internal.md) covers internal declarations, including
protected and private members. Both are generated from JSDoc by `npm run docs:build`.

Import runtime classes from `starmade-db`. Supported subpaths are `starmade-db/core`,
`starmade-db/hsql-manager`, `starmade-db/modules`, `starmade-db/interfaces` and
`starmade-db/errors`. `interfaces` provides TypeScript type exports.

The SDK can read binary cells with structured diagnostics, apply edits against
an observed revision, and inspect an entity alongside a caller-selected
resource using StarMade-Decoder 2.5.1. See the [SDK guide](SDK.md).

### Diagnostics without importing the bridge

```typescript
import { doctor } from 'starmade-db/doctor';
const checks = await doctor('tests/sandbox', 'test_world');
console.log(checks.filter(check => !check.ok));
```

This subpath loads the bridge only when checking it. Import it independently
of the root package to diagnose a missing JVM. On the local Node 20 and
Decoder 2.5.0 setup, the median import cost over seven fresh processes
was 15.30 ms versus 406.86 ms for the full root. This excludes running
the checks and opening a database.

## Manager and modules

Create `HSQLManager` with `starmadeDir`, `worldName`, connection settings and module flags;
then await `initialize()`. Always await `destroy()` when finished. Configuration snapshots
are independent of the manager's internal state.

`getModule(name)` uses each module's exact registered name. Common names include `connection-manager`,
`parameterized-query`, `TransactionManager`, `query-validator`, `schema-analyzer`,
`cache-manager` and `performance-monitor`. A requested module may be absent when its flag
is disabled; check before calling it. `QueryExecutor` is initialized and registered explicitly.
See the complete [setup example](../README.md#read-data).

## Query execution

The [commands and SDK examples](SDK.md#commands-and-sdk-reads)
cover read projections and aggregation. See [cursor admission](SDK.md#cursor-admission-and-export-recovery)
for prepared streaming. The private SMR1 frame carries the layout and a row
count. Rebuild the Java helper and restart the JVM when upgrading. A corrupt
frame rejects the read without restarting a partially consumed cursor.
Exact block reads preserve duplicate aliases by position. Legacy reads retain
the existing label-based fallback.

The executor tracks up to 1,000 recently used statement hashes. Cache hits
refresh eviction order without renewing TTL. Byte accounting estimates row
payloads, not total process RSS. Known session functions, sequence reads,
locking selects and volatile expressions bypass caching. Use `enableCaching:
false` for other statements with external or session-dependent behavior.

See [typed filters](SDK.md#composing-filters) for nested predicates and
[narrow reads](SDK.md#narrow-reads-and-exact-values) for positional ID
lookup, pagination and the opt-in exact JDBC conversion contract.
Regular queries accept `batchRows` and `exactValues`. Streams already
request blocks where supported. Pass `maxRows` to `ParameterizedQuery.execute`
to cap JDBC results. The regular executor uses `maxResultSize`.

- `QueryExecutor.executeQuery(sql, options)` executes SQL without parameters.
- `executeParameterizedQuery(sql, parameters, options)` binds positional `?` placeholders.
- `executeNamedQuery(sql, parameters, options)` binds `:name` placeholders.
- `executeStreamingQuery(...)` reads pages on demand from a leased JDBC cursor.
- `ParameterizedQuery.executeBatch(...)` reports success/failure per row; it does not make the batch atomic.

Result rows are arrays, accompanied by column metadata. BIGINT values may be strings.
`ParameterizedQuery` exposes affected-row counts for mutations. Do not derive mutation
counts from returned rows. Bound values remain literal data; SQL identifiers must come from
trusted schema definitions. Statement caches store preparation metadata, not live JDBC statements.
`ParameterizedQuery.execute(sql, values, {returnGeneratedIdentity: true})` reads HSQLDB
`IDENTITY()` on the insertion session and exposes `generatedIdentity` without loss of
BIGINT precision; use this option for identity-generating inserts.

Query deadlines cancel and then drain JDBC work before session reuse. Cache freshness,
streaming behavior and validator limitations are described in the
[README](../README.md#query-limits-and-cache).

## Controllers and models

```javascript
import { HSQLManager, PlayersController } from 'starmade-db';

const manager = new HSQLManager({
    starmadeDir: '/path/to/StarMade',
    worldName: 'my_world',
    connection: { readOnly: true },
    modules: { enableConnectionFactory: true, enableParameterizedQueries: true }
});
try {
    await manager.initialize();
    const players = new PlayersController();
    await players.initialize(manager);
    const page = await players.findMany({
        orderBy: 'NAME', orderDirection: 'ASC', limit: 20, offset: 0
    });
    console.log(page.map(player => player.getData()));
} finally {
    await manager.destroy();
}
```

Use exact SQL column names in controller options. Table schemas and game-source evidence
are indexed by [SCHEMA_VALIDATION.md](SCHEMA_VALIDATION.md). A missing lookup returns
`null`; a database failure should be handled as an error. BIGINT values returned by JDBC
can be strings to preserve precision.


Controllers require `await controller.initialize(manager)`. Base operations include
`findById`, `findMany`, `create`, `update` and `delete`. `findById(id, {skipCache: true})`
reads current database state without reading or writing the controller cache. `findMany`
also accepts `skipCache`, ordering and pagination options. Sort columns must exist in the
model schema, direction is `ASC` or `DESC`, and pagination values are non-negative safe
integers. A zero limit means no limit.

Models expose schema definitions, validation, field accessors and serialization. Private
validation and relationship serialization are included in coverage. Table-specific behavior
and its game-source evidence are documented in [SCHEMA_VALIDATION.md](SCHEMA_VALIDATION.md)
and the linked table documents. Prefer generated signatures over historical examples when
checking exact optional arguments.

## Transactions and analysis

Enable writes explicitly with `connection: {readOnly: false}`. Once initialized:

```javascript
const transactions = manager.getModule('TransactionManager');
if (!transactions) throw new Error('Enable modules.enableParameterizedQueries');
await transactions.executeTransaction(async transaction => {
    await transaction.execute(
        'UPDATE PLAYERS SET FACTION = ? WHERE NAME = ?', [123, 'Alice']
    );
});
```

The callback commits on success and rolls back on failure. Keep related queries on its
transaction context. A standalone batch is not automatically a transaction. HSQLDB's
locking mode can make concurrent writers wait; never wait for another writer that needs
a lock held by the current transaction.


Enable `modules.enableParameterizedQueries` to load the transaction manager. Use
`executeTransaction(callback)` for a commit-on-success, rollback-on-failure unit of work.
Execute transaction SQL through the supplied context so it uses the reserved session.
Cleanup restores session settings; a session that cannot be restored is discarded.
`rollbackAllTransactions()` waits for JDBC rollbacks and reports aggregate failures.
The legacy `forceCleanupAllTransactions()` clears tracking and invalidates contexts only;
it does not roll back or return JDBC sessions. Use the asynchronous rollback operation
for normal cleanup.

`SchemaAnalyzer` reads metadata and computes statistics. `RelationshipAnalyzer` evaluates
relationships, including composite nullable references. `DatabaseReporter` formats their
results. Scores include estimates and are not proof of security or measured performance.
Cache optimization recommendations are advisory; HTTP metric export is unsupported.

## Development checks

See the [contribution guide](../CONTRIBUTING.md) for focused tests, the full coverage gate,
and regeneration of both API references.

## Binary database compatibility

The default `current` profile targets StarMade-Open `e5a3b49d8`: 24 fleet commands,
10 sector types, five planet types and zlib-wrapped trade prices. SQL `SectorType`
and `SystemType` use the game ordinals; the erroneous `WORMHOLE`/`NEBULA` labels
have been removed. Do not reuse old numeric enum literals.

`decodeCommand(profile?)`, `decodeStarSystem(profile?)`, `encodeInfos(entries, profile?)`
and `TradeNodesModel.decodeItems(profile?)` accept `current` or `legacy-sdk`.
The legacy profile preserves **SDK 2.0.1** ordinals and raw-DEFLATE prices; it is not
a certification of an older game release. Binary cells do not identify their profile.
Decoder business objects retain their profile across edits and serialization.
`TradeNodesModel.encodeItems(rawPrices, profile?)` uses the selected profile for raw
structures; a business object uses its own profile.

```javascript
const command = fleet.decodeCommand('current');
const oldCommand = oldFleet.decodeCommand('legacy-sdk');
const prices = tradeNode.decodeItems('current');
if (prices) tradeNode.encodeItems(prices.withSellOrder(259, 2, 500));
```

`FleetsModel.decodeCommand()` returns `null` for absent/empty data and throws
`DecodeError` for malformed nonempty bytes. `encodeRemotes()` writes the Java
ObjectOutputStream database representation for records, Maps and FleetRemotesObject
inputs. Reading also accepts network-format remotes; an incomplete recovered object
cannot be written back.

`SystemsModel` reads both 16-byte current and 19-byte extended resource cells.
`encodeResources(resources, resourceSize = 16)` and
`encodeStarSystem(system, resourceSize = 16)` default to the supplied fixture/game schema.
Pass `19` only for a database column supporting that width. Writing nonzero extended
resources to a 16-byte column throws before changing the stored cell; values are never
silently truncated. No database migration is performed by these helpers.

Absent resource cells remain distinct from zero-filled cells: `decodeResources()`
and the decoded system's `resources` return empty arrays when the cell is absent.

`FleetsModel` provides `get/setCombinedTargeting()` and `get/setMessageLog()`;
`FleetMembersModel` provides `get/setCargoCapacity()`. The controllers support
sorting and updating their SQL columns on a database containing the new schema.
Cargo must be finite, the targeting flag boolean or null, and the message at most
4096 characters containing a JSON array of strings (empty string/null is also accepted).
Each game message string encodes a JSON object with timestamp, type and description.
An omitted column remains undefined on an in-memory model;
read the created row to observe database defaults.

Fleet membership mutations use `{fleetId, entityId}`, not the membership's `ID`.
Incomplete keys are rejected before any row lookup. The library does not add the
new columns to existing worlds: schema migration belongs to the game/operator.

The [schema validation notes](SCHEMA_VALIDATION.md#compatibilite-open-20260923)
record the audit, corrections and independent format evidence.

## Bulk operations and streaming

Controllers with a single integer primary key support
`findByIds([id1, id2, id1])`. It returns one model or `null` per input,
preserves duplicates and order, and accepts exact decimal strings or
`bigint` values for BIGINT keys. It reads through bound parameters without
using the model cache. Inputs exceeding the parameter budget are split
into queries that may observe different snapshots.

`QueryExecutor.executeStreamingQuery(sql, batchSize, options)` keeps one
connection leased until iteration ends. Consume it using `for await`
or call `return()` when stopping manually. Each page contains at most
the requested size, with a native page limit of 1,000 rows. The total
`maxResultSize` applies to the whole stream. The optional helper moves
bounded pages from JDBC to Node in one call. Without the helper, the
cursor still advances on demand using standard driver getters. Custom
connections without a cursor use the materialized compatibility path.

Use `tx.executeWriteBatch({ sql, parameterSets })` inside
`TransactionManager.executeTransaction()` for up to 1,000 parameter sets
on one prepared DML statement. The return value is an `Int32Array` of JDBC
update counts. `-2` means the driver succeeded without reporting a count.
Let failures propagate out of the callback so the transaction manager
rolls back partial writes. The existing `executeBatch()` retains its
per-statement result and error contract.

A JDK with source-file launch support (Java 11+) can compile the optional
row reader during `npm run build`. The output is compatible with Java 8+
and contains independent JDBC code. The build falls back to the standard
driver when a compiler is unavailable. The helper is installed before
JVM startup and enforces a 16 MiB per-frame limit.

## Reviewing compatibility against v2.1.0

Version 2.2.0 supports Node.js 22.22.2+ on 22.x, 24.15.0+ on 24.x, or 26+.
Upgrade Node 20 applications before upgrading the SDK. Reinstall dependencies
with the selected runtime in each deployment layout. Do not copy native
modules built for a different Node ABI.

StarMade-DB 2.2.0 bundles Decoder 2.5.0 and Java bridge 0.18.0.
Rebuild native dependencies for the target Node ABI. Source builds require
the matching sibling Decoder checkout. Use a disposable snapshot for
migration tests. The new worker, startup probe, pool presets and grouped
binding are opt-in. See the [SDK guide](SDK.md#startup-measurements-and-pool-profiles).

Regenerate the references, then run `node scripts/api-diff.mjs v2.1.0`.
The comparator reports file-qualified declarations, entry points, error
literals and the manager defaults block. It is a review aid rather than a
structural compatibility proof. The row contract checker now includes nested
members, so many apparent additions are documentation coverage changes.

- `RowId` moved to a shared module but remains re-exported by the facade.
- `close()` still returns Promise<void>. Calls now share one teardown.
- `page()` accepts more key types and returns `hasMore`. Treat the token as
  opaque. The new implementation accepts the original numeric format, but
  old versions cannot decode new tokens. Finish or discard outstanding
  cursors before downgrading. Review consumers parsing tokens before release.
- The raw conversion default remains unchanged. Exact reads require opt-in.

### Typed keys, snapshots and writes

See the [SDK examples](SDK.md#reusable-projections-and-structural-snapshots)
for `Projection<T>`, `TableKey<T>`, `StructuralSnapshot`, `diffSchema`,
`db.schemaSnapshot()` and `db.snapshotLookup()`. The structural snapshot
is distinct from the existing deep analyzer report. Writable worlds also
support [db.atomic and WriteSession](SDK.md#atomic-writes-on-a-disposable-world).

### JDBC wall-clock values

For HSQLDB columns without a time zone, both exact readers expose DATE as
`YYYY-MM-DD`, TIME as `HH:mm:ss` and TIMESTAMP as a date, space and time
with the driver's fractional part. SQL NULL remains null. Treat these
strings as local calendar values. No UTC offset or indication of the
first or second occurrence of a repeated hour is included. Do not infer
a unique instant from the string alone. TIME uses the JDBC Time getter
and does not promise fractional seconds. A JavaScript Date parameter
is bound separately as ISO text.

The local probe runs `tools/benchmark-time.mjs` with TZ set to UTC
and Europe/Paris in separate processes. Both readers agreed with
independent expected values at the spring boundary and during and
after the repeated autumn hour, including six fractional digits for
TIMESTAMP. Nonexistent local times and zone-bearing SQL types are
outside this check.
