# StarMade-DB

TypeScript / ESM library for reading and managing StarMade’s HSQLDB data through JDBC. It provides connection pools, parameterized queries, transactions, schema analysis, caching, metrics, and table models/controllers.

Version 2.3.0 adds [external commit notifications](docs/SDK.md#observing-external-commits) and optional [live monitoring](docs/SDK.md#live-state-and-server-events). See the [companion setup](mod/README.md).

## StarMade-DB 2.5.0

Signals 0.4.0 adds [player carriers and jump range](docs/SDK.md#player-carriers-and-jump-range) to the same private feed as [per-ship Jam and Cloak monitoring](docs/SDK.md#ship-jamming-and-cloaking). The SDK includes Decoder 2.5.1, projected fleet reads, resumable
exports, geometry revisions and atomic binary edits.

**Upgrade to Node.js 22.22.2+ on 22.x, 24.15.0+ on 24.x, or 26+ before installing.** Node 24 is
recommended. Rebuild the native bridge when changing Node versions.

```sh
npm install https://github.com/blackcancer/StarMade-DB/releases/download/v2.5.0/starmade-db-2.5.0.tgz
```

The GitHub release archive bundles Decoder
and the native bridge sources. The JDK, build tools and HSQLDB driver
are still required. See the [upgrade notes](docs/API.md#reviewing-compatibility-against-v210)
and [SDK commands](docs/SDK.md#commands-and-sdk-reads).

Database codecs default to the current game contract. Select `legacy-sdk`
explicitly for data using the previous SDK interpretation. See the
[qualification and migration notes](docs/SCHEMA_VALIDATION.md#corrections-open-20260923).

See the [154-entry inventory](docs/INVENTORY.md) for implementation
status and the [benchmark results](docs/PERFORMANCE.md) for measured
tradeoffs. The [SDK examples](docs/SDK.md#reusable-projections-and-structural-snapshots)
cover structural snapshots, scoped lookups, atomic writes and offline review.
See [projected reads](docs/SDK.md#projected-relations-and-exact-totals)
for per-fleet limits, exact statistics and deferred trade items. The
[maintenance guide](docs/SDK.md#atomic-inserts-and-maintenance) covers
atomic bulk inserts, patch conflicts and resumable visibility cleanup.
For writes on a single lease, see [transaction controllers and cache policies](docs/SDK.md#transaction-controllers-and-cache-policies).
The SDK also supports [opt-in scheduling and diagnostics](docs/SDK.md#opt-in-scheduling-and-diagnostics),
[cost-limited profiling](docs/SDK.md#cost-limited-table-profiles),
[bounded read retries and graceful shutdown](docs/SDK.md#retry-and-shutdown).

The SDK includes [compact fleet rosters, sphere searches and plan inspection](docs/SDK.md#compact-reads-and-plan-inspection).
For document tools, [import starmade-db/offline](docs/SDK.md#offline-documents-without-jdbc)
to avoid starting the native bridge.

## Requirements and installation

- Node.js 22.22.2+ on 22.x, 24.15.0+ on 24.x, or 26+. The repository selects Node 24 with `.nvmrc`.
- Java with a matching JDK when the native `java` dependency must be compiled. Set `JAVA_HOME` to that JDK; a JRE alone does not provide JNI headers.
- A C/C++ compiler and Python for native dependency compilation.
- StarMade’s `hsqldb.jar`, matching the database version.
- For source builds only, the sibling `../StarMade-Decoder` checkout at tag `v2.5.1`, installed and built before installing StarMade-DB. The package uses a local `file:` dependency.

For a source build, switch to Node 24 with `nvm use` if you use nvm.
Reinstall dependencies after changing Node versions to rebuild the native Java bridge.

```bash
export JAVA_HOME=/path/to/jdk
export HSQLDB_JAR=/srv/StarMade/lib/hsqldb.jar
npm ci
```

`HSQLDB_JAR` selects the driver explicitly. The library also searches its `lib/` and `src/lib/` locations. The driver is not downloaded or bundled automatically. The npm package name and import prefix are `starmade-db`.

## Developer workflow

Use `npm run build:watch` during development. It starts TypeScript watch,
copies the generated row contracts, and recompiles the optional Java reader
when its source changes. Restart a running JVM after changing the reader.
See [SDK traversal and query budgets](docs/SDK.md#traversal-cardinality-and-diagnostics)
for filtered pages, composite keys, iterators and bounded area reads.

Start with `starmade-db doctor`, then use `withDatabase()` for a scoped,
read-only session. The [SDK guide](docs/SDK.md) demonstrates typed queries,
fleet navigation, entity inspection, disposable fixtures and revision-checked
binary edits.

The SDK adds [startup measurements and pool profiles](docs/SDK.md#startup-measurements-and-pool-profiles),
[isolated snapshot reads](docs/SDK.md#snapshot-read-worker) and
[grouped string binding](docs/SDK.md#grouped-string-binding).

## Read data

```javascript
import { HSQLManager, QueryExecutor } from 'starmade-db';

const manager = new HSQLManager({
    starmadeDir: '/path/to/StarMade',
    worldName: 'my_world',
    connection: { readOnly: true },
    modules: {
        enableConnectionFactory: true,
        enableQueryValidation: true,
        enableParameterizedQueries: true
    }
});

try {
    await manager.initialize();
    // QueryExecutor is explicitly registered; HSQLManager has no query() method.
    const queries = new QueryExecutor();
    await queries.initialize(manager);
    manager.registerModule(queries);

    const result = await queries.executeParameterizedQuery(
        'SELECT NAME FROM PLAYERS WHERE FACTION = ?', [0]
    );
    console.log(result.rows);
} finally {
    await manager.destroy();
}
```

Results contain `columns`, `rows` and timing information. JDBC may return BIGINT values as strings to preserve precision. Module identifiers include `parameterized-query`, `TransactionManager`, `schema-analyzer` and `cache-manager`.

## Models and controllers

```javascript
import { PlayersController } from 'starmade-db';

const players = new PlayersController();
await players.initialize(manager);
const page = await players.findMany({
    orderBy: 'NAME', orderDirection: 'ASC', limit: 20, offset: 0
});
console.log(page.map(player => player.getData()));
```

Controllers use SQL column names from their model schema. `orderBy` accepts a column name, not a SQL expression; direction is `ASC` or `DESC`. Pagination requires non-negative safe integers; `limit: 0` means unlimited. Update column names are checked even when model validation is disabled. Decoder-backed model helpers use ESM imports.

### Choosing an ID allocation method

Use a writable offline world and an existing sequence. For example, with
`const ids = await db.controller('ID_GEN_TABLE')`:

| Caller needs | Call | Trade-off |
|---|---|---|
| One independently allocated ID | `await ids.generateId('MINE_GEN')` | One operation per request |
| A range for one job | `await ids.generateBatchIds('MINE_GEN', {count: 100, returnIds: true})` | One reservation; unused IDs may remain after a failure |

A range contains 1–10,000 IDs. Omit `returnIds` to use only the inclusive
`startId` and `endId`. Do not combine unrelated callers into one reservation.

## Connections and transactions

Connections default to read-only. Enable writes explicitly with `connection.readOnly: false` and use a transaction for related mutations. The `TransactionManager` module must be enabled with `modules.enableParameterizedQueries: true`.

```javascript
const transactions = manager.getModule('TransactionManager');
await transactions.executeTransaction(async transaction => {
    await transaction.execute(
        'UPDATE PLAYERS SET FACTION = ? WHERE NAME = ?', [123, 'Alice']
    );
});
```

The transaction wrapper commits on success and rolls back on failure. Before releasing the connection it restores the original auto-commit, read-only and isolation settings. Explicit pool reservations prevent simultaneous borrowers from using the same session. Native pools are owned by each factory and separated by URL and configuration. Destroying a manager closes its sessions without sending a database-wide `SHUTDOWN` that would disconnect other managers. HSQLDB file locking and logging are left enabled unless explicitly configured otherwise in the supplied JDBC URL. The shared native Java bridge may keep a Node.js process alive after manager cleanup; command-line programs must manage their final process exit after all work and cleanup have completed.

## Query limits and cache

`QueryExecutor.executeQuery(sql, {timeoutMs, maxResultSize})` forwards the deadline and row limit to JDBC. A timeout requests statement cancellation and waits for the JDBC operation to settle before reusing the session; cancellation latency therefore depends on the driver. `timeoutMs: 0` disables the deadline. Streaming reads pages on demand from a JDBC cursor. See the [bulk operations guide](docs/API.md#bulk-operations-and-streaming) and the [before/after measurements](docs/PERFORMANCE.md).

Query cache keys preserve SQL literal case and whitespace and include the result limit. Mutations executed through the query executor invalidate its cache. SQL validation runs independently of metrics collection and a validator failure rejects execution. Changes made by other processes or directly through another module require explicit `queries.clearCache()`; use `enableCaching: false` when fresh external data is required.

## Analysis, metrics and limitations

The 16 table models are checked against the local schema and game source documented in
[Schema validation](docs/SCHEMA_VALIDATION.md). HSQLDB index metadata comes from
`INFORMATION_SCHEMA.SYSTEM_INDEXINFO`; composite foreign keys retain column order and
referential actions. Statistics quote metadata identifiers and preserve zero values.
Health, security and performance scores are heuristics, and some report scores are fixed
estimates: they are not a security audit or measured query benchmarks. QueryValidator's
schema validation currently reports a placeholder warning; use SchemaAnalyzer for metadata.

CacheOptimizer produces recommendations. Cache tuning suggestions do not modify configuration
automatically. MetricsCollector writes JSON, CSV and Prometheus exports to files; HTTP export
is unsupported and raises a configuration error. Generated HTML reports escape metadata.

## Tests and quality checks

```bash
npm test                 # compile and run Mocha
npm run test:coverage    # measure every src/**/*.ts file; require 100% lines/branches per file
npm run docs:check       # require descriptions for public, protected and private declarations
npm run docs:build       # regenerate the source-derived reference
npm run validate        # type check, documentation check and coverage gate
```

The runner copies `tests/sandbox` to a temporary directory. Each invocation uses a disposable database and leaves the checked-in fixture unchanged. Java integration tests require the driver and native bridge; they are part of the suite. Use `npm run test:no-build -- tests/core/audit-regressions.test.ts` for a focused run. Mocha options with values can be supplied as `--grep=pattern`.

Coverage thresholds are acceptance criteria, not a claim that a particular run passed. Inspect `coverage/index.html` and `coverage/coverage-summary.json` for the measured result. Type declaration files (`*.d.ts`) are the only source exclusion. JSDoc checks include module-level declarations and class/interface/enum members, including internal members; they check description presence, while documentation review is still needed for accuracy.

## Documentation

- [Getting started and API guide](docs/API.md)
- [Schema validation](docs/SCHEMA_VALIDATION.md)
- [Generated public API reference](docs/api/reference.md)
- [Generated internal reference](docs/api/internal.md)
- [Verification of fixes](docs/QUALITY.md)
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)

## Repository tools

`scripts/` contains the disposable test runner and the JSDoc/API documentation tools.
`tsconfig.json` builds the library with source maps; `tsconfig.prod.json` produces the
release build without maps or comments. Mocha configuration belongs to the test runner.

The maintained database explorer is `tools/StarMadeExplorer.js`:

```bash
npm run explore -- --help
npm run explore -- --table PLAYERS --verbose
npm run explore -- --export reports/schema-analysis.json --verbose
```

The explorer targets `tests/sandbox/server-database/test_world`; use it on a disposable
checkout/copy. For a different database, use the library API with an explicit path.
Generated reports, compiled Java helpers and local IDE state are not tracked.
The Visual Studio solution/project remain available as an optional editor entrypoint.
Historical SQL samples are described in [test-data/README.md](test-data/README.md);
they are not loaded by the automated test runner.
