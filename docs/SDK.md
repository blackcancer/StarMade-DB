# Developing with the SDK

Use Node.js 24.x starting at 24.15.0. Reinstall native dependencies after changing Node versions.

Check your installation first, then open a world with `withDatabase()`. The
connection is read-only by default and closes when the callback completes,
even if it throws.

```sh
starmade-db doctor /srv/StarMade my_world
starmade-db schema explain FLEETS.COMMAND
starmade-db schema diff /srv/StarMade my_world FLEETS
starmade-db explore /srv/StarMade my_world 42
starmade-db binary /srv/StarMade my_world FLEETS.COMMAND 42 current
starmade-db entity /srv/StarMade my_world 9007199254740993 /tmp/review/ship.ent
```

`doctor` checks prerequisites without opening the world. It reports the JVM
and JDBC configuration, the HSQLDB driver, the world directory, and the
presence of the read helper. `schema diff` exits with code 2 if it finds
differences in columns, type families, or nullability declared by the model.

<!-- consumer-recipe: fleet -->
```typescript
import { createTestWorld, withDatabase } from 'starmade-db';

const world = await createTestWorld();
try {
    const ids = await world.seedFleet();
    await withDatabase(world.config, async db => {
        const [view] = await db.findFleets([ids.fleet], { include: ['members.entity'] });
        const first = await db.page('ENTITIES', ['ID', 'UID'], { limit: 1 });
        const next = await db.page('ENTITIES', ['ID', 'UID'], {
            limit: 1,
            cursor: first.nextCursor
        });
        console.log(view?.members, first.rows, next.rows);
    });
} finally {
    await world.close();
}
```

The HSQLDB fixture uses a synthetic subset of the schema with one player,
one faction number, two entities, and one fleet. IDs are deterministic and
configurable. Use `db.controller('FLEETS')` to access the existing controller.
`findFleets()` preserves key order and distinguishes omitted relationships
from missing results.

`select()` exposes typed columns and filters for each table. BIGINT IDs are
read as exact decimal strings. `page()` supports composite, numeric and text
keys. The cursor resumes strictly after the last returned ordering tuple.
Each page reads the current state of the database. `selectWithDiagnostics()`
reports pool wait time, JDBC time, total time, and the number of rows.
`describeSDKError(error, 'select')` extracts the error code and SQLSTATE when
available. For a Decoder error, it also reports the offset, path, field,
format, and version when available.

## Commands and SDK reads

The following commands target 2.5.2 with Decoder 2.5.2.
Run `node scripts/starmade-db.mjs` after building, or use the installed
executable from that build. Use a copy of a closed world.

```sh
starmade-db --version
starmade-db worlds /srv/StarMade
starmade-db doctor /srv/StarMade my_world --deep
starmade-db page --help
starmade-db tables /srv/StarMade my_world --json
starmade-db describe /srv/StarMade my_world FLEETS
starmade-db select /srv/StarMade my_world ENTITIES ID,UID 10
starmade-db page /srv/StarMade my_world ENTITIES ID,UID 50
starmade-db export /srv/StarMade my_world ENTITIES ID,UID 100 > entities.ndjson
starmade-db binary /srv/StarMade my_world FLEETS.COMMAND 42 --metadata
starmade-db binary /srv/StarMade my_world FLEETS.COMMAND 42 --hex --json
```

Use `--help` for the whole command list or append it to one command.
Exit status 0 indicates success, 1 indicates an invalid invocation or
operational failure, and 2 indicates a detected schema difference.
Options follow positional arguments. Use `--json` last.

The deep doctor hashes the driver located during the basic check and
runs the bridge and block helper on a disposable database. Set `HSQLDB_JAR`
explicitly to ensure the runtime resolves that same file. Basic checks remain
available with a missing native dependency. The low-level connection option
`explainReader:true` adds a reader field to materialized results. Its values
are `block`, `disabled`, `missing-helper`, `duplicate-label` and
`unsupported-layout`.

Append a returned cursor after the page size to resume. A page contains up to
1,000 rows. Export uses that number as a page size and emits one compact JSON
record per row until exhausted. Use the SDK sink below for durable checkpoints.
The optional final `--json` wraps each result in `{version:1,command,data}`.
Command failures use stderr and status 1. Schema differences use status 2.
Without a mode the binary command retains its full hex and decode output.
In the JSON envelope a missing row has state `missing` and SQL NULL has state
`null`. Metadata reads only the length. The hex view displays up to 128 bytes
and reports the omitted byte count. Both modes return null for missing rows
and a null property for SQL NULL. Treat command output as private data.

```typescript
import { StarMadeDB } from 'starmade-db';

const plan = StarMadeDB.describeSelect('ENTITIES', ['ID','UID'], {
    where: {UID:'fixture-flagship'}, orderBy:'ID', limit:10
});
console.log(plan.sql, plan.parameterTypes);
const positions = await db.selectTuples('ENTITIES', ['ID','X','Y','Z']);
const groups = await db.groupBy('FLEET_MEMBERS', 'FLEET_ID', {
    members:'count', indexSum:{sum:'LIST_INDEX'}
});
const cards = await db.fleetSummary([1, 2], {perFleet:10, total:50});
```

The offline plan uses placeholders and the default 100-parameter budget.
Tuple positions follow the supplied columns. Ordinary selects skip diagnostic
timings. Use `selectWithDiagnostics` when measuring the pool and JDBC phases.
Grouped results have a key and up to 32 aliases. Counts and numeric sums use
strings with null for an empty sum. Floating-point inputs retain driver
precision. The group limit defaults to 100. Fleet cards omit command blobs.
Missing fleets return null. Duplicate inputs receive detached copies.
A partial card may have no members when an earlier fleet consumed the scan
budget. The default limits are 100 memberships per fleet and 1,000 overall.
Use `findFleets` for full models and complete relations.

## Binary batches and atomic edits

```typescript
const field = 'FLEETS.COMMAND';
const usage = await db.binaryUsage(field);
const lengths = await db.binaryCells(field, [1,2], {mode:'metadata'});
const [first, second] = await db.binaryCells(field, [1,2], {maxBytes:65536});
const diagnostics = await db.validateBinary(field, 5, 'current');
if (first && second) {
    // Use reviewed, valid command buffers on a writable copy.
    const edits = [db.editCell(first, newFirst), db.editCell(second, newSecond)];
    console.log(edits.map(edit => edit.description));
    await db.applyEdits(edits);
}
```

All six catalogued codecs accept `metadata`, `bytes`, `revision` and `full`
(default). Input order and duplicates are preserved. Missing rows return
null. A present null cell has null properties. Bad input carries its own
diagnostic in full mode. The default 16 MiB budget counts payload bytes
including duplicate positions. It is checked after each JDBC group arrives,
so it does not cap transient driver memory. Metadata and usage avoid transferring
payloads. Validation reads pages of 32 and retains at most 1,000 samples.

An edit prepared from a full snapshot needs no extra read. The original bytes
and replacements are stored separately from editable previews. Use snapshots
and plans within their originating database callback. Atomic edits require
distinct cells. On a conflict, the transaction rolls back. Reload, review and
prepare again. A single plan's `apply()` requires auto-commit.
`diffByteRanges(before, after, maxRanges)` returns half-open runs and an exact
changed-byte count even when the displayed ranges are truncated.

## Cursor admission and export recovery

```typescript
for await (const batch of db.queries.executeStreamingQuery(
    'SELECT ID FROM ENTITIES WHERE ID > ? ORDER BY ID', 128,
    {parameters:['10'], requireCursor:true, maxQueue:4, signal:AbortSignal.timeout(30000)}
)) {
    console.log(batch.metadata.source, batch.rows.length);
}
```

A strict request rejects a connection without cursor support. Other requests
report `cursor` or `materialized` on each batch. The per-request queue cap
applies when no connection is available. Zero rejects waiting. An abort
removes a waiting borrower and stops delivery at batch boundaries. An active
JDBC call can still finish. Always close an abandoned iterator with
`return()` or break from a loop.

```typescript
const report = await db.exportRows('ENTITIES', ['ID','UID'], writeRecord, {
    format:'ndjson', limit:100, cursor:savedCursor, checkpoint:saveCursor
});
```

Provide async callbacks for the durable write and checkpoint. A token is
acknowledged only after all writes in a non-final page succeed. Persist a
separate completion marker after the method resolves. A restart can replay
an incomplete page. Use an idempotent sink and the same offline snapshot.
The report records row count, first and last row readiness in milliseconds
(null for no rows) and time awaiting the sink. NDJSON uses one LF per record.
Headerless CSV quotes all present fields, doubles internal quotes, uses CRLF
and leaves SQL NULL unquoted and empty. Values starting with a spreadsheet
formula character are preserved. Import them as text. Byte arrays use Base64,
JavaScript Dates use ISO strings and BIGINT identifiers remain decimal strings.

## Diagnose and edit a binary cell

`tryInspectBinary(field, bytes, profile)` returns decoded data or a structured
diagnostic with an error code and offset. The `binary` command includes the
SHA-256 revision in its output. It prints `null` if the row is missing or the
cell contains SQL NULL. If the codec rejects the bytes, the CLI prints the
revision and diagnostic to stderr and exits with code 1.

`readBinaryCell()` distinguishes a missing row (`null`), a SQL NULL cell
(`revision: null`), and a cell containing bytes, even if they are corrupt.
`prepareBinaryEdit()` compares the observed revision and checks that the
candidate bytes decode with the specified profile. Review `plan.before` and
`plan.after` before calling `apply()`. The session must allow writes and use
`autoCommit: true`, the default for `autoCommit`.

```typescript
import { FleetCommandObject } from 'starmade-decoder';
import { withDatabase } from 'starmade-db';

await withDatabase({ ...world.config, connection: { readOnly: false } }, async db => {
    const field = 'FLEETS.COMMAND';
    const current = await db.readBinaryCell(field, ids.fleet);
    if (!current) return;
    const candidate = FleetCommandObject.create(BigInt(ids.fleet), 'IDLE').toBytes();
    const plan = await db.prepareBinaryEdit(field, ids.fleet, current.revision, candidate);
    console.log(plan.before.inspection, plan.after.inspection);
    await plan.apply();
});
```

The SQL write matches the key and the exact bytes, including their length.
If the cell changes or is deleted between the read and the write, `apply()`
throws `ConflictError` (`CONFLICT_ERROR`). Read the cell again to review the
edit. The revision represents the current cell contents. Identical bytes
produce the same revision, even after a rewrite. Keys accept a decimal string,
a `bigint`, or a safe JavaScript integer.

## Inspect an entity and its resources

`inspectEntity(id)` returns an `ENTITIES` projection with the UID, name, type,
sector, and faction. Pass a second argument to attach a local path or bytes
of your choice. The result retains the SQL row if the document fails to open.
In that case, the CLI returns a JSON diagnostic and exits with code 1. For a
file without a recognized extension, use the API and specify `options.format`.

```typescript
const view = await db.inspectEntity(ids.escort, {
    source: tagFile,
    options: { format: 'tag', maxInputBytes: 32_000 },
    tagPaths: { maxDepth: 12, maxNodes: 1_000 }
});
if (view?.resource?.ok && view.resource.kind === 'document') {
    console.log(view.resource.value.format, view.resource.tags);
}
```

Tag paths use indices in binary order. Unnamed tags and tags with duplicate
names each have their own address. For a custom `SERIALIZABLE` tag, pass an
extension registry in `options.tags.factories` for that operation.

`inspectEntityResource(resource)` provides the same inspection without a JDBC
connection. Choose a mode according to the data you need.

| `kind` | Input and result |
| --- | --- |
| `document` | Path or bytes for a document decoded into its Decoder model. This is the default mode. |
| `blueprint-manifest` | Directory or `.sment` archive. The result lists entities and their resources, reports scan status in `end.status`, and provides `streamRegion()` to read a listed region. |
| `blueprint-check` | Complete directory or archive. The result lists header, geometry, logic, and docking inconsistencies in `issues`. Use `references.config` to flag unknown blocks. |
| `geometry` | Region path, blueprint folder or archive. Supply a stable scope and optionally a previous revision and receiver ID for deltas. |
| `smd3-slot` | Stable `{ size, readAt }` adapter and slot number. Reads only the slot table and the selected record. An empty slot returns `value: null`. |

With Decoder 2.5.2, use `inspectEntityResource({kind:'geometry', source, scope})`
to obtain a full revision in `value` and the transfer decision in `update`.
Supply the previous value as `previous` and the receiving revision token as
`receiverId`. Change the scope when changing source or interpretation options.
A revision retains its segment buffers. Prefer `streamGeometry` for incremental
consumption. Callers own any supplied pool or cache. Cancellation rejects.

`blueprint-check` also accepts `remap: { source, target }` to suggest block
mappings by name. Each result reports whether the mapping was resolved,
missing, or had a collision. After reviewing the resolved mappings, pass
the approved entries and the archive bytes to StarMade-Decoder's
`prepareBlueprintBlockRemap()`. Review `changes`, `resources`, and
`diagnostics` before publishing.

`prepareEntityTagEdit(bytes, path, replacement, options)` previews a
replacement tag while retaining its name and type. `preparePlayerInventoryEdit()`
previews slot changes in a `player-state` document. The codec preserves the
file wrapper, and the patch rejects different bytes with `E_CONFLICT`.
For a local file, the patch works with the Decoder's `publishDocumentPatch()`.

```typescript
import { readFile } from 'node:fs/promises';
import { ItemStack, publishDocumentPatch } from 'starmade-decoder';
import { preparePlayerInventoryEdit } from 'starmade-db';

const source = await readFile(playerStateFile);
const patch = preparePlayerInventoryEdit(source, [
    { slot: 2, item: new ItemStack(2, 5, 3) }
]);
console.log(patch.changes);
publishDocumentPatch(playerStateFile, patch);
```

`inspectBlockDefinitionEdit(block, update)` shows fields before and after the
edit or returns all invalid fields. Use the Decoder's `prepareCataloguePatch()`
to prepare a batch of edits to a loaded catalogue, including block additions
and removals.

## Preview an edit

Given a clean offline snapshot, `previewWrite(snapshot, observe, edit)` runs the
edit on a temporary copy. Return a plain object or a projection from `observe`
to see the data you care about. Errors propagate to the caller, and the copy
is deleted when the operation completes. To test a constraint across multiple
writes, run the batch in `TransactionManager.executeTransaction()` and let the
error propagate from the callback to trigger a rollback.

The following example edits a disposable copy. The diff contains only the
columns requested by the observation.

```typescript
import { previewWrite } from 'starmade-db';

const edit = await previewWrite(
    world.config,
    db => db.select('FLEETS', ['ID', 'NAME'], { where: { ID: ids.fleet } }),
    async db => {
        await db.queries.executeParameterizedQuery(
            'UPDATE FLEETS SET NAME = ? WHERE ID = ?', ['New fleet', ids.fleet]
        );
    }
);
console.log(edit.before, edit.after);
```

`inspectBinary(field, bytes, profile)` returns the decoded contents.
`diffBinary(field, before, after, profile)` returns the decoded values,
hexadecimal representations, and changed offsets. Use `current` for current
contracts and `legacy-sdk` for columns encoded by older SDK versions. The
CLI explorer follows a fleet's relationships and prints a TypeScript example
you can copy.

To edit command arguments, use the Decoder's immutable model and apply the
same profile to both versions.

```typescript
import { FleetCommandObject } from 'starmade-decoder';
import { diffBinary } from 'starmade-db';

const before = FleetCommandObject.create(1n, 'IDLE', [{ kind: 'long', value: 7n }]);
const after = before.withArgs([{ kind: 'long', value: 9n }]);
const changes = diffBinary('FLEETS.COMMAND', before.toBytes(), after.toBytes(), 'current');
console.log(changes.offsets);
```

To stop a stream and return its connection to the pool, break out of the loop.

```typescript
for await (const page of db.queries.executeStreamingQuery(
    'SELECT ID, UID FROM ENTITIES ORDER BY ID', 100
)) {
    console.log(page.rows);
    break;
}
```

After changing the models, regenerate the types with `npm run build` followed
by `node scripts/generate-sdk-types.mjs`.

The [API guide](API.md) also covers batch writes and early termination of a
stream. The included examples are tested in `tests/sdk/`.

## Narrow reads and exact values

For a paged inspector, use the public package and a disposable world:

<!-- consumer-recipe: inspector -->
```typescript
import { createTestWorld, withDatabase } from 'starmade-db';

const world = await createTestWorld();
try {
    const ids = await world.seedFleet();
    await withDatabase(world.config, async db => {
        const first = await db.page('ENTITIES', ['UID'], {limit: 1});
        if (first.hasMore) {
            console.log(await db.page('ENTITIES', ['UID'], {limit: 1, cursor: first.nextCursor}));
        }
        const markers = await db.selectByIds('ENTITIES', ['X', 'Y', 'Z'], [ids.escort, ids.flagship]);
        console.log(markers, await db.inspectEntity(ids.escort));
    });
} finally {
    await world.close();
}
```

For a map, pass the visible IDs to `selectByIds` and fetch details only
on selection. It supports a single INTEGER or BIGINT key. It submits up to
100 distinct bound keys per request and returns one entry per input ID,
including independent duplicates and `null` for missing rows. It projects
only requested columns plus the internal lookup key. Pass large IDs as
decimal strings or bigint. Legacy numeric cursor keys must fit signed 64-bit bounds.

For raw reads use `db.queries.executeQuery(sql, {batchRows: true, exactValues: true})`.
The same exact mode is available in `executeStreamingQuery(sql, 100, {exactValues: true})`
and in the parameterized module's `execute(sql, params, {exactValues: true, maxRows: 100})`.
The parameterized cap defaults to zero (unlimited). Use unique result aliases.
Blocks require the Java helper; unsupported projections fall back to the cursor.
Exact mode preserves SQL NULL in primitive columns and returns DECIMAL and
NUMERIC as strings, including trailing zeros. Default raw reads retain legacy
number conversion and may collapse nullable primitives to false or zero.
Use explicit null checks and decimal arithmetic when migrating. Cached reads
are isolated by conversion mode and return detached rows and columns.

Preview observations should be serializable values. Both snapshots retain
Buffer, Map and Date values; project custom class instances to plain records
first because the serializer does not retain application prototypes.

## Composing filters

`select` and `selectWithDiagnostics` combine `where` with `filter` using AND.
Use `where` for null equality. Filter values are bound separately from SQL.

```typescript
const visible = await db.select('ENTITIES', ['ID', 'X', 'Y', 'Z'], {
    filter: { all: [
        { column: 'X', op: 'between', lower: -16, upper: 16 },
        { column: 'Y', op: 'between', lower: -16, upper: 16 },
        { column: 'Z', op: 'between', lower: -16, upper: 16 },
        { any: [
            { column: 'UID', op: 'prefix', value: 'ship_', ignoreCase: true },
            { column: 'TYPE', op: 'in', values: [1, 2] }
        ] }
    ] },
    orderBy: 'ID', limit: 100
});
```

Bounds are inclusive. Scalar operators are `eq`, `ne`, `gt`, `gte`, `lt` and `lte`.
An empty IN matches nothing. VARCHAR prefix and contains searches escape
`%`, `_` and `!` literally; use `ignoreCase` to compare with SQL UPPER.
Groups must be nonempty. The expression accepts at most eight nested levels
and 100 nodes. Parameters share the configured lookup budget (at most 100,
including equality values and LIMIT). Use selectByIds for larger ID lists.

## Backpressure and early cancellation

The row iterator can feed a Node pipeline. A slow destination pauses
consumption. Aborting stops further consumption; an in-flight JDBC page
may finish before shutdown. The example uses newline-delimited JSON and
keeps only a bounded number of projected rows in flight.

```typescript
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';

const signal = AbortSignal.timeout(30_000);
const source = Readable.from(db.iterate('ENTITIES', ['ID','UID'], {limit:100}),
    {objectMode:true, highWaterMark:1});
await pipeline(source, async function* (rows) {
    for await (const row of rows) yield JSON.stringify(row) + '\n';
}, createWriteStream('entities.ndjson', {flags:'wx'}), {signal});
```

## Error recovery

Use a constant operation name: `describeSDKError(error, 'load-entities')`.
Log only the returned fields needed for triage, such as
`{step: 'load-entities', code: 'QUERY_TIMEOUT'}`. Do not send raw SQL,
parameters, world paths or player data to a shared log.

| Code | Recovery | Retry |
|---|---|---|
| CONFIGURATION_ERROR | Check the selected world, driver and SDK options with doctor. | After correcting configuration |
| MODULE_NOT_INITIALIZED | Open the database before use and obtain the controller from the live scope. | In a new valid scope |
| VALIDATION_ERROR | Check column names, bound types, key ranges and limits. | After correcting input |
| SQL_VALIDATION_ERROR | Check the SQL shape against supported operations. | After changing the query |
| QUERY_TIMEOUT | Narrow the selection or reduce the batch size. Check transaction outcome before repeating writes. | Bounded retry for idempotent reads only |
| CONFLICT_ERROR | Reload bytes and revision, review competing edits, then prepare a new change. | Never replay an old edit blindly |
| UNKNOWN | Preserve the operation name and reproduce on a private copy. | Investigate first |

A schema notice from the explorer means that the visible table count differs
from the SDK catalog. Extra application tables can cause this; check table
names and column contracts before diagnosing a damaged world.

## Traversal, cardinality and diagnostics

The examples below run inside a `withDatabase` callback. Use `page` for one
request, `batches` to process bounded arrays, or `iterate` to process rows.
The latter two fetch the next page only on demand. No connection is held
while the caller handles a page. Separate pages do not share a transaction;
use a stable offline snapshot for reproducible exports.

```typescript
for await (const row of db.iterate('VISIBILITY', ['ID', 'X'], {
    filter: {column:'X', op:'gte', value:-10},
    order: [{column:'TIMESTAMP', direction:'DESC'}, {column:'X'}],
    limit: 50
})) {
    console.log(row.ID, row.X);
}
```

Page ordering accepts INTEGER, BIGINT and VARCHAR columns. NULLs sort last.
Missing primary key parts are appended in ascending order. New tokens are
versioned and tied to the table, ordering and filter. Treat them as opaque:
they encode key values and are neither secret nor authenticated. Changing
the projection or page size is supported. Old TABLE:integer tokens work
only for the original unfiltered single integer key order.

`maybeOne` returns null for no match; `one` requires a match. Both reject
multiple matches after fetching at most two rows. `scalar` requires one row
and returns the selected field, including SQL null. `exists` selects only the
first key; `count` returns a decimal string. Each accepts an optional filter.

```typescript
const report = await db.trace(() => db.catalog({totals:true}), 2);
console.log(report.queries, report.duplicates, report.p95Ms);
const markers = await db.viewport({x:-2,y:0,z:0,radius:8}, {entities:100,sectors:50});
console.log(markers.entities.hasMore, markers.sectors.rows);
```

The catalog lists visible, modeled PUBLIC tables in name order. By default
it reads metadata once without scanning application rows. Totals add one
statement with a scalar count per table. Viewports use inclusive cube bounds
and radius 1–48. Sector and entity limits are independent (1–1,000 each).

`trace` counts calls to the current module's positional `ParameterizedQuery.execute`
including controller reads. Raw executor calls and native transaction work are
outside this counter. The budget (0–10,000, default 10,000) rejects excess
calls before preparation. Await all child operations before returning.
Duplicates count identical SQL templates regardless of bound values.
Pool and JDBC times are cumulative; parallel calls can exceed wall time.
Percentiles use completed call durations. Queue depth and pool utilization are
end-of-operation samples. RSS and maximum event loop delay are process-wide.
The `starmade-db.query` diagnostics channel emits start/end events with the trace
ID and ordinal, without SQL or bound values. The callback result in `value`
can contain private data: do not log the entire report.

Failed controller initialization can be retried. Concurrent calls share one
attempt. Closing a facade waits for pending controllers and invalidates their
handles. Repeated close calls share one shutdown.

## Related rows and offline files

Use `db.playersNamed(name)` to return up to 1,000 exact account or display
name matches in ID order. A match can be ambiguous. Inspect the returned IDs
before selecting a player. `db.conversation(a,b,{limit:50})` returns messages
in both directions with newest first. Resume with `cursor: page.nextCursor`.
The SDK uses descending ID to break timestamp ties.

`db.routes([{x:0,y:0,z:0}])` pages links to or from up to twelve sectors.
Each link appears once even when both endpoints match. `db.sectorCounts(points)`
and `db.effectCounts(entityIds)` align exact count strings with the requested
positions, including zeros and duplicates. Use `db.territory()` and
`db.tradeNodes()` for paged markers. Fetch selected blobs separately with
`binaryCells`. All pages observe the state at query time.

```typescript
import { indexEntityFiles, inspectEntityResource } from 'starmade-db';

const resolve = await indexEntityFiles(snapshotDirectory);
const file = await resolve('ENTITY_SHIP_example', 4 * 1024 * 1024);
if (file.status === 'found') {
    const report = await inspectEntityResource({source:file.bytes});
    console.log(report.ok);
}
```

Build one index per trusted offline world directory. It only indexes regular
top-level ENTITY files with a known ship, space station, shop, floating rock,
player character or player state prefix. Use the complete filename stem, the
stem without ENTITY_ or an unambiguous suffix. There is no recursive search.
A missing, ambiguous, oversize or stale result does not contain bytes. Rebuild
the index after modifications. File identity tracks device, inode, size and
timestamps. It is not a content hash.

## Reusable projections and structural snapshots

```ts
import { diffSchema, type Projection, type TableKey } from 'starmade-db';

const marker = ['ID', 'UID'] as const satisfies Projection<'ENTITIES'>;
const key: TableKey<'ENTITIES'> = { ID: '9007199254740993' };
const rows = await db.select('ENTITIES', marker, { where: key });
const before = await db.schemaSnapshot();
const after = await db.schemaSnapshot();
const changes = diffSchema(before, after);
```

The generated keys include every part of composite keys. Regenerate them
with `node scripts/generate-sdk-types.mjs` after rebuilding the models.
The version 1 structural snapshot uses three ordered PUBLIC metadata
queries for columns, keys with FK targets, and indexes. It includes
extensions and excludes row counts and collection times. Use a stable
schema during collection. DDL between reads can produce mixed results.
The diff compares rows in the emitted format and reports changes as
removals and additions. Database-generated names are significant.

## Read-only snapshot lookups

```ts
const cards = db.snapshotLookup('ENTITIES', ['UID', 'NAME'], 256);
const card = await cards.get('10');
const uncached = await cards.get('10', { fresh: true });
console.log(card.source, card.ageMs, cards.stats());
cards.clear();
```

Use a separate lookup per projection on a read-only, immutable world.
A read-only connection cannot prevent external changes. Positive results
last until eviction or clear. Missing rows expire after 100 ms. Capacity
is 1 to 10,000 entries, with a default of 256. Each caller gets a copy.
Concurrent requests for the same key share one load. An AbortSignal
cancels that caller's wait. A fresh request bypasses this lookup without
changing its contents. Clear the lookup when changing snapshot generations.
Close releases the database and subsequent gets reject. Drop references
to the lookup to release its retained rows.

## Atomic writes on a disposable world

<!-- consumer-recipe: atomic -->
```ts
import { createTestWorld, withDatabase } from 'starmade-db';

const world = await createTestWorld();
try {
    await world.seedFleet();
    await withDatabase({ ...world.config, connection: { readOnly: false } }, async db => {
        await db.atomic(async tx => {
            const result = await tx.renameFleet(1, 'Fixture Fleet', 'Scout');
            if (result.status !== 'updated') throw new Error(result.status);
            await tx.incrementNPC({ ID: 1, SYS_X: 0, SYS_Y: 1, SYS_Z: 2 }, 'FLEET_SPAWNS');
            const counts = await tx.observe('42', [{ x: 1, y: 2, z: 3 }], '100');
            const rows = await tx.select('VISIBILITY', ['X', 'TIMESTAMP'], { where: { ID: '42' } });
            console.log(counts, rows);
        });
    });
} finally {
    await world.close();
}
```

Await each operation in order. Only the methods on `tx` share its
physical connection. Throw to roll back. Returning a conflict object
does not roll back earlier work. The callback runs once. Keep external
side effects outside it. A failure during commit or cache cleanup may
require checking persisted state before another attempt.

`renameFleet` distinguishes updated, unchanged, missing and conflict.
It compares nullable names and checks the length to distinguish trailing
spaces. The NPC operation increments a positive integer by the full
system key. Observation updates ignore older and equal timestamps.
They return counts for distinct coordinates in first-occurrence order,
with null for JDBC's unknown count. Writes use batches of up to 100.

Preview cleanup through `tx.expiredObservations(observer, cutoff,
{ limit, after })` on a writable copy. The cutoff is exclusive. Review
the rows and submit unchanged candidates to
`tx.removeObservations(observer, rows)`. It compares the full key and
timestamp, preserving intervening refreshes. Save the returned preview's
`next` coordinates only after commit and use them as `after` with the
same observer and cutoff. Stop when next is undefined. Each page contains
at most 1,000 observations. The default is 100. No transaction spans pages.

## Traversal and optional prefetch

`db.dockingChains(ids, maxDepth)` reads unique ancestors in waves and
returns one chain per input in the same order. The default depth is 32,
the maximum 128. Each chain reports root, missing, cycle or limit.
A null or -1 parent terminates a root. Missing and repeated IDs are
reported separately in target. `db.fleetHierarchy(ids, { perFleet, total })`
extends fleetSummary with a separate projected flagship. A missing fleet
is null. A missing flagship is null inside its fleet.

```ts
import { prefetchOne, writeJsonReport } from 'starmade-db';

for await (const batch of prefetchOne(db.batches('PLAYERS', ['ID'], { limit: 32 }))) {
    await consume(batch);
}
await writeJsonReport('players.json', db.iterate('PLAYERS', ['ID']), signal);
```

Prefetch reads at most one block ahead. Early return waits for that read
and closes the generator. Prefer ordinary iteration for frequent early
exits. The report writer accepts JSON-compatible records and replaces
the destination by a sibling rename after flushing and closing. The
private temporary file is discarded on serialization or write failure.
Cancellation is cooperative between records and before publication.
The buffer flushes at 65,536 characters or more. A single record can
exceed this size. Convert bigint values to strings first.

## Document review and diagnostic sharing

`semanticDiff(kind, before, after, profile)` accepts inventory (a pair of
player-state files), FLEETS.COMMAND or SYSTEMS.RESOURCES. It returns
decoded values, a logical change flag and both byte revisions. Inventory
items are sorted by slot. Equivalent density arrays can have different
byte lengths. Always retain the original revision for write checks.

For multiple alternatives on the same clean, offline world, call
`withPreviews(config, async preview => { ... })` and await
`preview(observe, edit)` for each alternative. It takes one private
checkpoint and starts each preview from a separate copy. Copy-on-write
is requested where supported. The source must stay offline during
checkpoint creation. Temporary copies are removed after the callback.

`shareDiagnostic(error)` returns only an allowlisted error code (UNKNOWN
otherwise) and an optional nonnegative integer offset. Use its result for
bug reports. Existing diagnostic objects and log files can include
private information and must be reviewed separately.

## Cost-limited table profiles

```ts
const columns = ['NAME', 'COMMAND'] as const;
const metadata = await db.profileTable('FLEETS', columns);
const totals = await db.profileTable('FLEETS', columns, { preset: 'balanced' });
const profile = await db.profileTable('FLEETS', columns, {
    preset: 'full', maxRows: 10_000, maxDistinct: 500, timeoutMs: 5_000, cache: true
});
```

The default metadata preset reads the model registry without issuing SQL.
Balanced adds one exact table count. Full first checks the row budget.
For each selected nonbinary field below or at the limit it measures the
distinct non-null count and up to ten most frequent non-null values,
breaking ties by value. When the exact distinct count exceeds
`maxDistinct` (default 10,000), the count remains available and the
frequency query is skipped. These values may be sensitive. Counts are decimal
strings. Unmeasured counts are null. The source distinguishes measured,
binary, row-limit, distinct-limit and unavailable. A missing measurement must not be
treated as zero. The timeout applies to each statement. A concurrent
writer can change the table between statements. Use a stable copy for
consistent reports.

Cache reuse is explicit. Each world keeps up to 32 profile configurations
per table and one separate structural snapshot when requested through
`db.schemaSnapshot({ cache: true })`. Each call returns its own copy.
The SDK tracks writes through the query executor, parameterized module,
transaction manager and controllers on the same manager. Writes made through
other managers, external writers or a raw connection need explicit
invalidation. Call `db.invalidate(['FLEETS'])` for known dependencies and
`db.invalidate()` after DDL, uncertain outcomes or changes involving
triggers, views or cascades. See [cache policies](#transaction-controllers-and-cache-policies).

## Retry and shutdown

```ts
const ships = await db.selectRetryable('ENTITIES', ['ID', 'UID'], {
    where: { TYPE: 5 }, limit: 20
}, 2);
```

The last argument counts the initial read. The default is two attempts
and the maximum is three. Only a QueryExecutionError with SQLSTATE 40001
is retried. The same compiled projection and copied bindings are used
after a 10 ms then 20 ms delay. No write, commit or user callback is
replayed. The lower-level transaction manager retains its own existing
retry policy.

For graceful shutdown, first stop scheduling work and call
`await db.drain(5000)`. This permanently stops new pool checkouts.
Pending requests and current leases can finish. A nonempty result
identifies overdue checkouts by number, owner, pending status and elapsed
milliseconds. Finish or cancel their owners before calling `db.close()`.
Draining does not forcibly interrupt a transaction, and the grace period
does not bound native teardown. If a scoped callback and cleanup both
fail, the original callback error is propagated.

At the JDBC layer, set `onCancellation` in the execution options to
observe timeout handling. A timeout requests cancellation and drains
the outstanding driver promise before the checkout can be returned.
A final confirmed state requires a driver cancellation SQLSTATE (57014).
Completed means the driver returned despite the timeout. Unknown means
no cancellation confirmation was available. A write timeout carries
`context.writeOutcome` set to unknown. Check the persisted state before
taking any further action. Cooperative stream AbortSignal checks are
separate from native timeout cancellation.

## Projected relations and exact totals

These examples use Decoder 2.5.2. Use a
disposable world to try them. Call `world.seedDiagnostics()` once on a
new world instead of `seedFleet()` to include malformed cells, a large
credit balance and composite visibility keys.

```typescript
const cards = await db.fleetProjection([1, 2, 1, 404], {
    fleet: ['NAME'], member: ['LIST_INDEX'], entity: ['UID']
}, {perFleet: 5, total: 10});
const stats = await db.statistics('ENTITIES', {
    rows: 'count', smallest: {min: 'ID'}, largest: {max: 'ID'}
});
const market = await db.tradeSummary({limit: 20});
const items = await market.loadItems();
```

Cards preserve request order. Missing parents yield null and duplicate
parents receive independent copies. A member can have a null entity.
Join keys and page sort keys stay private unless selected. The budget
counts memberships across distinct parents. The loader allocates shares
to parents and revisits incomplete groups, then loads distinct entities.
Inspect `partial` before treating a group as complete. With fewer slots
than parents, some groups may remain unread. The returned array still
costs memory proportional to duplicate requests. A skewed distribution
can require extra queries. Existing `fleetSummary` keeps its fixed shape.

`statistics` accepts 1–32 aliases and an optional third filter. Counts
are decimal strings. Sum, min and max accept numeric columns and return
strings or null. Floating-point columns retain their database precision.
`tradeSummary` combines a station page with global totals. Only calling
`loadItems()` fetches and inspects the page's item cells. Close the
database after the deferred call. Related reads can see intervening writes.

- `db.adjacency(points)` returns incoming and outgoing lists in input
  order. A self-link occurs in both lists. Reads use groups of 12 points
  and pages of 500 routes. The final lists are materialized.
- `db.effectSummary(ids)` groups by entity and registered UID category.
  Missing effects yield a zero total. Unrecognized UIDs count as UNKNOWN.
- `db.resolvePlayers(names)` checks exact NAME and STARMADE_NAME values
  and returns all matches with missing, unique or ambiguous status.
- `model.toExactJSON()` returns an object whose present BIGINT fields
  are signed decimal strings. Unsafe numeric inputs are rejected. Use it
  explicitly before JSON serialization. Existing `toJSON()` is unchanged.

## Atomic inserts and maintenance

```typescript
const result = await db.atomic(async tx => {
    const outcomes = await tx.insert('VISIBILITY', ['ID','X','Y','Z','TIMESTAMP'], [
        {ID: '9007199254740993', X: 2, Y: 7, Z: 5, TIMESTAMP: '1234'}
    ], {chunkSize: 100});
    const rows = await tx.select('VISIBILITY', ['TIMESTAMP'], {
        where: {ID: '9007199254740993', X: 2, Y: 7, Z: 5}
    });
    return {outcomes, rows};
});
```

Use a writable offline world and await each operation. Insert fields must
match the projection exactly. The SDK copies bindings before execution and
binds BIGINTs without rounding. The full input and results are held in
memory. Chunk size ranges from 1 to 1,000. Database constraints apply.
This low-level operation bypasses controller defaults and hooks.

A reported count belongs to its input position. JDBC SUCCESS_NO_INFO
yields `{status:'unknown'}`. Only use the outcomes after the outer
promise resolves. A driver failure raises `BulkInsertError` with the
zero-based half-open range `[start,end)` of the uncertain chunk.
A rejected insert makes the transaction fail even when the callback catches
the rejection. An optional `signal` is checked at chunk boundaries.
Cancellation cannot revoke a commit already in progress. Existing
controller batch methods keep their separate error handling.

`tx.patchFleet(id, expected, replacement)` requires the same nonempty
subset of NAME and OWNER on each side. It compares nulls and trailing
spaces, writes changed columns and reports updated, unchanged, missing
or conflict with field names. NPC spawn counters use a single MERGE on
the faction and three system coordinates. Increments must be positive
signed 32-bit integers. Use an explicit update for other adjustments.

`db.cleanupVisibility(observer, cutoff, {limit, after})` previews one
ordered chunk on a writable database. Pass `apply:true` to reselect and
delete eligible observations in a transaction. The cutoff is exclusive.
Save `next` after commit and pass it as `after` to resume. Stop when it
is absent. Preview and application are separate reads. For an exact
reviewed set use `tx.removeObservations(observer, reviewedRows)` to check
the stored timestamps. Review unknown counts before reporting removals.

## Inspection and bounded output

```sh
starmade-db worlds /srv/StarMade --summary --json
starmade-db binary /srv/StarMade my_world FLEETS.COMMAND 42 --paths=commandType,args.0.kind --json
```

The installation summary lists local paths and driver candidates in
startup order. It reads no world data. An already running JVM retains its
classpath. Treat the output as local configuration information.
The paths option uses the current codec and decodes the whole cell, then
returns up to 32 own-property paths with dot-separated names or indexes.
It omits nested objects, marks missing and null values, and truncates
strings after 256 UTF-16 code units. Use `--metadata` to avoid loading
bytes, `--hex` for the first 128 bytes or `current` for full output.

`db.inspectBundle(id, {lookup, memberships: 10, maxBytes: 1048576,
tagPaths: {maxDepth: 8, maxNodes: 500}})` accepts a lookup from
`await indexEntityFiles(directory)`. Missing or unreadable files preserve
the entity and requested membership page. A found file has a name,
identity and independent inspection outcome. Check both status and
inspection before accessing decoded data. The default file cap is 16 MiB.

`diffByteWindows(before, after, maxBytes, maxRanges)` scans both inputs
and reports the exact changed byte count. Defaults allow 256 byte
positions per side and 100 ranges. Ends are exclusive. Use
`for await (const report of db.validateFields(fields, 10, 'current'))`
to collect error counts and bounded diagnostic samples per distinct field.

## Reading performance traces

`db.trace(task, budget)` counts positional parameterized statements and
rejects an excess query before it starts. The `starmade-db.query` channel
publishes an operation ID and ordinal. Completion events include the
reader selection when available, rows and estimated payload bytes.
Binary views contribute their byte length, strings their UTF-8 length,
booleans one byte and other non-null scalars eight. This estimate excludes
JVM and object overhead. `mappingMs` measures SDK object projection.
Pool and JDBC timings accumulate across calls and can overlap. Export
sink time is available separately as `consumerMs`.

`db.queries.cacheDecisions()` reports cumulative hits, misses, bypasses,
expirations, admissions, evictions, invalidations, resident entries and
estimated bytes. Raw SELECT caching conservatively bypasses comments,
multiple statements, quoted identifiers, volatile expressions and unknown
functions. Only add an uppercase function name to `cacheFunctions` after
checking its determinism and session independence. Keep caching disabled
when other writers may change the result. A snapshot lookup has separate
statistics and requires immutable data.

Pass `deadlineMs` to `executeStreamingQuery` for one elapsed-time budget
starting on first iteration. It includes admission and consumer pauses.
An optional AbortSignal can end the same operation earlier. A paused
generator observes expiry on resumption. Always close an abandoned iterator.
Native cancellation is cooperative and cleanup can exceed the deadline.

## Transaction controllers and cache policies

Within an open writable database, use the controller supplied by the
transaction. It shares the session with the other operations in the callback.

```ts
await db.atomic(async tx => {
    const fleets = tx.controller('FLEETS');
    await fleets.insert(['ID', 'FLAGSHIP_ID'], [
        { ID: '42', FLAGSHIP_ID: '10' }
    ], ['FLAGSHIP_ID']);
    const counts = await fleets.update([
        { key: { ID: '42' }, values: { NAME: 'Courier' } }
    ]);
    if (counts[0] !== 1) throw new Error('Expected exactly one fleet');
    const rows = await fleets.select(['NAME'], { where: { ID: '42' } });
    if (rows[0]?.NAME !== 'Courier') throw new Error('Unexpected name');
});
```

The optional third insert argument checks single-column references in
groups of 100 distinct values. Nulls and the parent fleet sentinel -1 are
skipped. SQL constraints remain authoritative. Updates group adjacent
operations with identical fields, up to 1,000 per JDBC call. A repeated key
retains its position. A null count means that JDBC reported success without
a count. A failed batch aborts the transaction even if its exception is
caught inside the callback. Inspect the half-open input range on
`BulkInsertError` when the driver cannot identify one failed item.
Use `fleets.delete({ ID: '42' })` inside the transaction for a keyed delete.
Do not retain a transaction controller after the callback returns.

```ts
const cards = db.lookup('ENTITIES', ['UID', 'NAME'], 'cached', 128);
const { row, ageMs, source } = await cards.get('9007199254740993');
const entities = await db.controller('ENTITIES');
const current = await entities.lookupById('fresh').get(10n);
const counters = { world: db.cacheReport(), cards: cards.stats() };
```

Both lookup APIs require one integer primary key. Use decimal strings or
bigints for signed 64-bit values outside JavaScript's safe integer range.
Unsafe numbers fail validation. Legacy JSON preserves safe numeric values.
Use `model.toExactJSON()` for decimal strings throughout BIGINT columns.

| Policy | Positive rows | Missing rows |
|---|---|---|
| fresh | Bypass the lookup on every call | Never retain |
| cached | Coalesce and keep detached rows until eviction or invalidation | Share the current load only |
| snapshot | Same as cached, requires a read-only immutable world | Retain for at most 100 ms |

The returned source identifies a load, shared load, hit or fresh request.
Inspect lookup loads, bypasses, expirations, clears, failures and evictions
separately from query counters and shared cache statistics. A generation
change makes old keys unreachable. Old entries may count toward occupancy
until eviction. A read already in flight can finish with the earlier value
but cannot populate the new generation. A rollback leaves the generation
unchanged. Joins and ambiguous dependencies follow all observed writes.

`db.catalog({ totals: true })` uses one metadata query followed by one
count query per group of up to 16 visible modeled tables. Compare two
versioned captures with `assessSchema(before, after)`. Review all changes
including key composition, index order and defaults. The narrower column
list flags removed columns, newly required values, shorter lengths, reduced
fractional or integral capacity and type changes other than integer widening.
It is a conservative review aid. It does not apply migrations.

## Opt-in scheduling and diagnostics

Import these functions from `starmade-db`. Pass `leanModules(overrides)`
as the modules option to disable relationship analysis, advanced caching
and metric collection unless explicitly requested. Test later module needs
before adopting this profile.

```ts
const permit = admission(2);
const pages = await Promise.all(scans.map(scan => permit(scan)));
const sequences = await db.controller('ID_GEN_TABLE');
const allocate = idWindow(sequences, 'MINE_GEN', 2);
const ids = await Promise.all([allocate(), allocate()]);
```

Share one admission function among bulk callers. Keep interactive reads
outside that queue. Share one allocator per sequence and writable
controller. It batches waiting requests in FIFO order, up to 10,000 per
reservation, and adds a delay of 0 to 1,000 ms. Sequence values remain
safe integers. A successful reservation can outlive a disconnected caller.

`probeDue(tick, slot, slots, interval, lastSuccess)` is a scheduling helper
for a caller-managed health loop. Use nonnegative integer ticks, a zero-based
slot and an interval at least as large as the number of slots. Zero marks
an unobserved connection. Record successful use and successful probes.
The helper changes no pool timers. Keep checkout validation enabled.

`shareReport(errors, log)` returns sanitized diagnostics and can emit the
same JSON through a supplied logger. It retains only recognized codes and
nonnegative safe offsets. Raw exceptions, normal application logs and
installation summaries can contain private information.

`starmade-db doctor <directory> <world> --deep` hashes the selected JAR
and the actual JVM driver code source, then compares their SHA-256 values.
It verifies the block reader on a disposable fixture. Restart the JVM
after changing a driver or rebuilding the native bridge or reader. The
basic doctor remains usable without starting the JVM.

## Compact reads and plan inspection

Use these helpers when only the fleet name and ordered entity IDs are needed.
They omit member details, binary commands and message logs.

```ts
const roster = await db.fleetRoster('1', 20);
const list = await db.fleetRosters(['1', '2', '1'], 20);
const nearby = await db.nearbySectors({ x: 0, y: 0, z: 0, radius: 5 }, 50);
const plan = await db.explainSelect('ENTITIES', ['UID'], { where: { ID: '10' } });
```

- A missing fleet yields null. A fleet with no members has an empty
  `entityIds` array. The list preserves input order and returns independent
  objects for duplicates. The member order is LIST_INDEX followed by ID.
- `fleetRosters` requires a read-only world and at most 100 input IDs.
  It performs one execution per distinct ID with a single statement,
  metadata layout and connection lease. Use a stable snapshot. A lease
  alone does not provide a consistent view across concurrent changes.
  The timeout applies to each execution and fetch. Keep groups short
  when other requests need pool capacity. Use `fleetProjection` for wide
  fields, entity details or global member budgets.
- `nearbySectors` returns ID, X, Y and Z ordered by squared distance,
  then ID. Coordinates and radius are signed 32-bit integers with a
  nonnegative radius. The inclusive box narrows candidates before the
  decimal distance predicate. The SQL limit applies after this predicate.
  Both roster and sphere reads default to 100 results and accept 1 to
  1,000. Check `hasMore` for truncation.
- `explainSelect` reports the modeled table and recognized HSQLDB access
  strategies such as FULL SCAN or INDEX PRED. The generated plan uses
  unbound placeholders. No caller values or raw plan text are returned.
  An empty access list means no recognized markers. This helper never
  creates indexes. Compare plans on replicas with representative writes.
  Both plan inspection and grouped rosters use a dedicated lease outside
  the positional query trace.
- For a buffered parameterized read use
  `query.execute(sql, params, { batchRows: true, blockSize: 2048 })`.
  Here query is the ParameterizedQuery module. The block size defaults
  to 256 and accepts 1 to 4,096. It limits one fetch. Use maxRows for
  the total result. The 16 MiB frame ceiling and stream limits still apply.

## Offline documents without JDBC

For file-only tools import the offline subpath directly. This avoids
loading the native database bridge. The root entry point still loads it.

```ts
import { readFile } from 'node:fs/promises';
import { blueprintPreview, processDocuments } from 'starmade-db/offline';

const preview = blueprintPreview();
const ship = preview.inspect(await readFile('Ship.sment'));
console.log(ship.revision, ship.entities);
preview.clear();

for await (const result of processDocuments([
    { path: 'player.ent', format: 'player-state', operation: 'validate',
      maxInputBytes: 1048576 }
], { concurrency: 1 })) {
    console.log(result.ok ? result.format : result.diagnostic.code);
}
```

A preview retains one archive and its tree summary. Read the current
bytes on every inspection. Identical revisions reuse private serialized
bytes and return independent copies. Passing options, including custom
factories, bypasses the cache. Use clear to release the retained value.
The caller must bound the size of the source and allow memory for copies.

The async iterator starts at most one batch at a time, defaults to two
workers and accepts 1 to 32. It yields results in input order. A codec
failure appears as a diagnostic. Iterator errors and cancellation reject.
Pass an AbortSignal in the signal option to terminate outstanding work.
Breaking the loop closes the pool. Tasks use built-in factories and run
outside the database. Keep file operations out of transaction callbacks.

For multiple inventory edits use one `preparePlayerInventoryEdit` call.
The offline entry also exports `BlockConfig`, `BlockDefinition`,
`ItemStack` and Decoder's `prepareCataloguePatch`. Submit changes in
order and set an explicit edit budget as the third argument. Apply a
catalogue patch to its matching BlockConfig revision. Review the
returned changes before saving any file.

When relationship data sampling is enabled, one discovery retains up to
64 successful column samples. Later discoveries always resample. Values
within a discovery can represent different instants on a changing world.
Use a stable replica if cross-column consistency is required.

## Startup measurements and pool profiles

Pass `benchmarkStartup: true` to `StarMadeDB.open` or `withDatabase` to
issue one synthetic SELECT before handing the database to the caller.
`db.startupReport()` returns an immutable object with anonymous timings
in milliseconds, or `undefined` when disabled. `readyMs` runs from open
through query registration. `worldMs` and `modulesMs` are included in
that duration. `modulesMs` includes `connectionMs`, which includes
`factoryMs` (JDBC setup) and `poolMs` (initial connections).
`firstQueryMs` is separate. Use the fresh-process benchmark for import,
JVM boot and driver construction, which can overlap connection creation.

`starmade-db doctor <directory> <world> --benchmark --json` measures
opening a disposable fixture after fixture creation has warmed the JVM.
It accepts the usual positional arguments for CLI compatibility and
does not open the named world. Use plain doctor to check that installation,
or `--deep` for driver and JDBC checks.

| Optional poolProfile | Maximum leases | Intended workload |
|---|---:|---|
| minimal | 1 | Serial reads with lean modules |
| bulk | 1 | Serialized imports with normal modules |
| interactive, balanced, analytics | 2 | Mixed demand |
| map | 3 | Concurrent spatial reads |

Explicit connection and module settings take precedence. Omitting the profile preserves
the historical configuration. Named profiles set
`connection.poolSingleConnection` to true so a limit of one reserves
and reuses a single session. Without that flag a legacy limit of one
selects direct connections and does not serialize concurrent checkouts.
After a representative workload, inspect `db.recommendPoolConfig()`.
It reports reserved connections, current waiters, peak concurrent checkout
requests (including pending requests) and a suggested limit from one to
three. Review the suggestion against throughput and tail latency before
using it on the next open. It never resizes an active pool.

## Snapshot read worker

Use this for repeated isolated reads of a **trusted, offline, immutable**
world. Import the worker entry to keep the Java bridge out of the parent.

```ts
import {createReadWorker} from 'starmade-db/worker';

const worker = await createReadWorker({
    starmadeDir: '/snapshots/StarMade', worldName: 'archive',
    capacity: 16, idleMs: 30000, timeoutMs: 30000
});
try {
    const rows = await worker.select('ENTITIES', ['ID', 'UID'], {limit: 10});
    const fleet = await worker.fleetRoster(1);
    console.log(worker.revision, worker.stats(), rows.length, fleet?.entityIds.length);
} finally {
    await worker.close();
}
```

The handle pins a SHA-256 digest of names, structure, file lengths and
contents under the world directory. It rejects links and lock files,
verifies the private copy before launching a child, and rechecks the
source before and after each read. A changed snapshot requires a new
handle. Keep the source offline throughout. These checks cannot provide
an atomic filesystem snapshot or secure an untrusted HSQLDB script.
Allow temporary disk space for a full copy per active handle and two
full source scans per request. Prefer one scoped database for trusted
in-process work on large worlds.

The defaults are shown above. Capacity includes the active request.
Calls run serially. The deadline includes queue time. Pass an AbortSignal
as the fourth argument to select or third to fleetRoster. Cancellation
rejects the caller immediately. Disk operations already in progress may
finish during cleanup. Failure or cancellation of active work discards
the child without replay. Idle expiry also discards it. The next valid
read starts a new process. Always await close to cancel outstanding work,
disconnect the child and remove its copy. A parent crash can leave a
temporary copy under the system temporary directory.

## Grouped string binding

Inside an existing TransactionManager transaction, use the following
option for rectangular batches containing only strings and SQL nulls.

```ts
await tx.executeWriteBatch({
    sql: 'UPDATE ENTITIES SET NAME = ? WHERE ID = ?',
    parameterSets: [['Scout', '9007199254740993'], ['Tug', '42']],
    groupedStrings: true
});
```

The option validates every row before execution and transfers the flattened
array to the packaged Java helper in one binding call. Keep batches small
enough for both copies of the input. The regular binder handles validated
values if the helper was unavailable at JVM setup. The statement timeout,
transaction rollback, row-count checks and 1–1000 row limit still apply.
Omit the flag for mixed types, dates, buffers and numeric setters.

## Observing external commits

Available since 2.3.0. No subscription runs by default.
Use a trusted local server directory with plain HSQLDB 2.3.4 file logging.
The observer opens the existing `index/.script` and `index/.log` for reading.
It never connects to the live database, acquires a JDBC lock, installs triggers
or modifies game files. Start it while the journal is present.

```js
import { watchChanges } from 'starmade-db';

const subscription = await watchChanges({
    starmadeDir: '/srv/StarMade',
    worldName: 'world0',
    tables: ['ENTITIES', 'PLAYERS', 'FLEETS', 'SECTORS'],
    intervalMs: 250
}, batch => {
    if (batch.type === 'resync') {
        console.warn('Refresh these tables from a consistent copy', batch.tables, batch.reason);
        return;
    }
    for (const { table, type, key } of batch.changes) {
        console.log(table, type, key);
    }
});
process.once('SIGINT', () => subscription.close());
await subscription.done;
```

- Start at the current end of the journal. Build an initial view separately.
  Use these events to invalidate cached rows. Rebuild from a consistent snapshot
  when indicated. Never open a second file database on an active world.
- A `commit` contains the net effect on selected keys up to one visible COMMIT
  record. SQL rollback discards the batch. A delete and insert on the same
  key yields `update`. Moving a key produces separate delete and insert entries.
  Numeric keys are decimal strings, including all components of composite keys.
  No column values are sent. A movement and a faction change can both appear
  as an ENTITIES update.
- On `gap`, mark the view stale. On `reconnected` (including a changed checkpoint,
  rotation or detected truncation), refresh the selected tables. The observer
  resumes from the new end. `unsupported` means a transaction was ambiguous,
  exceeded the decoder limits or contained an unsupported layout such as a
  string key. Refresh those tables too. A gap can span multiple transactions.
- The first MiB of the checkpoint supplies column order. Before a new
  world's first checkpoint, the observer can also read up to the first MiB
  of the log at attachment to recover initial PUBLIC cached table definitions.
  It does not replay old transactions. Missing or ambiguous layouts can still
  trigger `unsupported`. Each poll reads up
  to 64 KiB of new data and checks up to 128 preceding bytes. The decoder
  bounds partial records at 1 MiB and transactions at 4,096 distinct keys.
  Poll every 10–60,000 ms. Listeners run serially and apply backpressure.
  A listener error stops delivery and rejects `done`. Call `close()` as often
  as needed and await `done` outside the callback to finish shutdown.
- This is best-effort cache invalidation. Log buffering, large backlogs,
  rotation, unobserved rewrites with identical tails and disabled logging
  can delay or hide changes. A visible commit does not guarantee a disk
  flush. Reconcile periodically for correctness. Encrypted journals and
  in-memory game changes are outside the journal reader's scope.

## Optional StarLoader activity

The separate [server mod](../mod/README.md)
provides aggregated activity before a database commit may be visible.
Start the reader after the first snapshot exists.

```js
import { watchServerSignals } from 'starmade-db';

const signals = await watchServerSignals('/srv/StarMade', event => {
    if (event.type === 'activity') console.log(event.counts);
    else console.warn('Reset activity baseline', event.reason);
});
process.once('SIGINT', () => signals.close());
await signals.done;
```

Each nonzero counter delta is a decimal string. The possible fields are
`playerSector`, `entityFaction`, `fleetCache`, `sectorUnload` and `worldSave`.
The SDK polls every 100 ms. It reports source failures once and resets
its baseline on recovery, epoch change or counter decrease. An unchanged
file can mean an idle or stopped server. These hints carry no row IDs and
a later listener can still cancel a proposed change. Use `watchChanges`
for persisted row keys. Never infer a commit from a save or a mod signal.

## Live state and server events

Build the [optional companion](../mod/README.md) from this checkout and
launch a dedicated test server with `-server` and the JVM option
`-Dstarmadedb.live=true`. Client and single-player sessions cannot activate
the companion. Use a trusted local service and the actual world directory
name. The SDK opens no database connection for these three APIs.

```js
import { readLiveWorld, watchLiveWorld, watchServerEvents } from 'starmade-db';

const source = { starmadeDir: '/srv/StarMade', worldName: 'world0' };
const selection = { ...source, kinds: ['player', 'entity', 'fleet'] };
const initial = await readLiveWorld(selection);
console.log('Loaded resources', initial.rows.length);

const state = await watchLiveWorld(selection, event => {
    if (event.type === 'gap') return console.warn('Invalidate the view');
    if (event.type === 'snapshot') return console.log('Replace view', event.rows.length);
    for (const change of event.changes) {
        if (change.type !== 'update') continue;
        const { before, after } = change;
        if (before.kind === 'player' && after.kind === 'player' && before.health !== after.health)
            console.log('Health changed');
        if (before.kind === 'fleet' && after.kind === 'fleet' && before.command !== after.command)
            console.log('New fleet order');
    }
});
const activity = await watchServerEvents({
    ...source, topics: ['trade.buy', 'trade.sell', 'entity.overheat', 'inventory.full']
}, batch => {
    if (batch.type === 'gap') return console.warn('Source unavailable');
    if (batch.type === 'reset') console.warn('Reconcile before applying retained events');
    for (const event of batch.events) console.log(event.at, event.topic);
});
process.once('SIGINT', () => { state.close(); activity.close(); });
await Promise.all([state.done, activity.done]);
```

### Scope and recovery

- Each sample carries `world`, session `epoch`, sample number `seq` and Unix
  milliseconds `at`. Key rows by world, kind and decimal string `id`. Keep IDs
  and credits as strings to preserve all 64 bits. Never use a runtime ID as
  a database key. The server may still have temporary IDs at callback time.
- Use `kinds`, `ids` and `sector: [x,y,z]` together. Sector matches the current
  sector, faction home or fleet target. Empty lists disable filtering.
  The first sample, skipped sample, new session or recovery produces a full
  `snapshot`. Apply `delta.changes` with `enter.after`, `update.before/after`
  and `leave.before`. Leaving a view may mean unloading or crossing a filter
  boundary. Sampling misses transient states and excludes unloaded objects.
- `readLiveWorld` rejects missing or invalid data. Subscriptions signal
  `gap` on failure, including stale, stopped, oversized or wrong-world files.
  Drop cached views. The default `staleMs` is 15000. Polling defaults to
  250 ms (`intervalMs` from 20 to 5000). Samples are limited to 32,768 rows
  and 8 MiB including events. Consumers read the entire local file. Filters
  provide no access control. Listeners run serially and errors reject `done`.
- `watchServerEvents` delivers up to 1,024 retained events in order. Persist
  `batch.cursor` (world, epoch, event id) **after** successful processing.
  Pass it as `after` on restart. A `reset` means the cursor fell outside the
  window or session. Rebuild from current state and treat retained events
  as potentially overlapping. Deduplicate by world, epoch and event id.
  The cursor advances even for batches with no matching topics. Use an
  independent checkpoint for each filter. Event IDs and sample numbers differ.
  Final events can be lost before a sample reaches disk. Use independent
  durable storage for audit records.
- Treat callbacks as observations. A later listener can cancel an action.
  A permission check does not prove access or a permission change. Use
  `watchChanges` and periodic authoritative reads to reconcile persisted data.

### Server health and optional details

Select `kinds: ['server']` for the singleton row with ID `"0"`. A sector
filter excludes this row. Heap used, committed and maximum are in bytes.
`uptimeMs` is JVM uptime. `sampleIntervalMs` measures elapsed time between
successful samples with a monotonic clock and starts at zero. It includes
scheduler delays. `shutdownSeconds` is the raw server shutdown setting.
These changing values can generate updates even in an empty world.

Player `access` reports admin, creative and god mode flags, faction rank
and the exact permission mask. A faction's `roles` array holds decimal
permission masks by rank index. `admin.lists` reports initial list sizes
and subsequent size changes. Entries can be expired or replaced without a
size change. The counters cannot establish who was banned or by whom.

With `-Dstarmadedb.inventory=true`, player `inventory` maps item type strings
to decimal totals including sub-stacks. An empty object means no stacks.
An absent field means the inventory was not sampled. Compare the union of
keys across samples. Treat special game count values separately. With
`-Dstarmadedb.edits=true`, block and logic callbacks include individual
structure indices. A large build can exhaust the live replay window.
Direct shop purchases and sales in 0.304.7 changed the player's credits and
inventory without emitting `trade.buy` or `trade.sell`. Watch both fields for
balance changes. A delta alone cannot identify a trade or its counterparty.

With `-Dstarmadedb.industry=true`, `factory.output` reports item type and
quantity for the identified inventory and its holder’s runtime ID. Treat it
as a production observation. The game also calls the listener for remaining
ingredients. The observer only accepts objects from the recipe's output
arrays. Group output by session epoch, holder `runtimeId` and `inventory`.
Two players can have the same personal refinery inventory index. The
holder runtime ID differs from a persistent player database ID. A personal
refinery can run before the player's spawn callback. These events cannot
establish resource consumption, subsequent transfer or persistence. This option uses the two-method factory
listener contract verified with the 0.304.7 and 0.305.11 game libraries.
Recheck that interface on game upgrades.

### Player carriers and jump range

StarMade-DB 2.5.2 and Signals 0.4.0 expose a private observation to the existing
version 1 player row. Enable live collection on the dedicated server.
Use the player database ID as a string and verify the world and account
before making any route available to that player.

```ts
import { readLiveWorld, type PlayerCarrier } from 'starmade-db';

async function transport(starmadeDir: string, worldName: string, playerId: string) {
    const frame = await readLiveWorld({
        starmadeDir, worldName, kinds: ['player'], ids: [playerId], staleMs: 5000
    });
    const row = frame.rows[0];
    if (row?.kind !== 'player') return;
    const carrier: PlayerCarrier | null | undefined = row.carrier;
    return { at: frame.at, carrier };
}
```

| Player field | Interpretation |
| --- | --- |
| Missing `carrier` | Older feed or projection without this field |
| `carrier: null` | No confirmed ship, including free flight or a transfer |
| `carrier: {id: "42", sectors: null}` | Root ship confirmed, range unknown |
| `carrier: {id: "42", sectors: 0}` | Known zero range |
| `carrier: {id: "42", sectors: 27}` | Nominal range of 27 sectors |

The root ID is a nonnegative decimal Java long. Keep it as a string.
Range is a nonnegative Java int. Check charge, cooldown and restrictions
separately before assuming the ship can jump. Validate the root against
the same world and apply access and visibility rules before disclosing it.

Use `watchLiveWorld` for player updates, including carrier and range changes.
Clear cached data on a null or missing field, leave, gap, read error or expiry.
Replace the full view on a recovery snapshot. The SDK defaults to 15 seconds.
For route planning set `staleMs: 5000` and expire cached entries from `at`
even if no new events arrive. Keep both the file and any relay private.
Preserve the original timestamp, world and nulls when projecting player rows.
No additional companion, file or event subscription is required.

### Ship jamming and cloaking

Companion 0.3.0 adds `status.stealth` to sampled ships when
`-Dstarmadedb.live=true`. No fleet or extra flag is required. The observer
asks the engine about each ship without a viewer. The flags describe the
effective ship state, including docking inheritance. They cannot establish
whether a particular player can see the ship or its indicator. Keep this
feed private and apply viewer-specific visibility before serving map data.

```ts
import {readLiveWorld, watchServerEvents, type ShipStealthStatus} from 'starmade-db';

const source = {starmadeDir: '/srv/StarMade', worldName: 'my_world'};
const snapshot = await readLiveWorld({...source, kinds: ['entity']});
for (const row of snapshot.rows) {
    if (row.kind !== 'entity' || !row.status.stealth) continue;
    const state: ShipStealthStatus = row.status.stealth;
    console.log(snapshot.world, row.id, snapshot.at, state.jam, state.cloak);
}
const subscription = await watchServerEvents({
    ...source, topics: ['entity.jamming', 'entity.cloaking']
}, batch => {
    if (batch.type !== 'events') return console.warn('Refresh ship state', batch.type);
    for (const {topic, fields} of batch.events) {
        console.log(topic, fields.entityId, fields.active);
    }
});
// On shutdown call subscription.close() and await subscription.done.
```

- `jam` and `cloak` are independent booleans. Null means the ship or its root
  is loading or could not be sampled. Older companions and non-ship rows
  omit `stealth`. Equipment, a saved RSTLTH activation and fleet orders
  cannot establish the current effects.
- `inherited` identifies a different reactor root. `sourceEntityId` is the
  decimal database ID of the resolved source, including the ship itself
  when standalone. The ID can be null before persistence. Legacy docking
  can combine multiple sources, so both attribution fields can be null.
- `remainingMs` is the positive reactor time left at the sample. Null means
  no usable countdown. The timestamp plus the duration is an estimate.
  A revealing action can stop effects early. Refresh at expiry and treat a
  stale feed, gap or missing ship as unknown. Follow frame freshness even
  if no ship delta arrives. The default `staleMs` is 15,000.
- The first known sample establishes a baseline. Each change between
  consecutive known samples of the same loaded instance emits a topic
  with string fields `entityId` and `active` (`"true"` or `"false"`).
  Loading, disappearance, a changed runtime ID or a failed sample resets
  that baseline. Effects shorter than a sampling interval can be missed.
  Use `watchLiveWorld` for current state and reconcile from a new snapshot
  on reset. Deduplicate archived events by world, epoch and event ID.

### Reading saved events

With `-Dstarmadedb.archive=true` the companion writes independent JSON chunks.
Use the epoch from the live snapshot or a previous checkpoint. A scan lists
files once, reads in numeric event order and rejects malformed or overlapping
chunks. Store the end ID only after processing the returned events.

```js
import { readLiveWorld, replayServerEvents } from 'starmade-db';

const source = { starmadeDir: '/srv/StarMade', worldName: 'world0' };
const { epoch } = await readLiveWorld(source);
for await (const batch of replayServerEvents({ ...source, epoch, after: 0 })) {
    if (batch.missing) console.warn('Missing IDs', batch.missing);
    console.log('Through', batch.end, 'events', batch.events.length);
}
```

`missing` counts skipped IDs since the requested checkpoint or preceding
batch. `dropped` counts producer evictions for the entire saved chunk.
These counts can overlap. A missing tail cannot be detected until a later
chunk arrives. Repeat scans with the previous end ID and deduplicate by
world, epoch and event ID when combining archived and live events. The
archive stores callbacks only. Keep snapshots separately if needed.

### Monitoring coverage

The following matrix covers every current SDK model. The database column
lists candidates for journal invalidation and periodic rereads. For a broad
subscription pass `tables: Object.keys(ModelClasses)` in JavaScript. Reconcile
on resync even if a callback never arrived.

| Domain | Sample or signal | Database tables | Limits and consumer action |
| --- | --- | --- | --- |
| Structures | Entity type, UID, runtime ID, sector, local position, faction, docked flag, block count, overheating, optional HP and max HP, ship Jam and Cloak | `ENTITIES` | DynMap should reread dimensions and docking parent. Enable edits for block indices and logic connections. |
| Players | Sector, faction, health, credits, kills, deaths, ping, access flags, faction rank, root carrier, nominal jump range and lifecycle | `PLAYERS` | Admin should resolve names privately and refresh account data separately. |
| Territory | Loaded sectors, active state, protection, system claims, planet generation | `SECTORS`, `SYSTEMS` | Reread system ownership and resources. No full terrain stream. |
| Fleets | Cached fleet members in order, current command and target, attacks | `FLEETS`, `FLEET_MEMBERS` | Refresh route details and unloaded members. Orders can change twice between samples. |
| Economy | Buy and sell observations, total and delivery cost | `TRADE_NODES`, `TRADE_HISTORY` | Refresh price lists and trade history before accounting. |
| Items | Optional player inventory totals, pickup, failed pickup and metadata insertion | `SECTORS_ITEMS` | The table contains free sector items. Sampled stocks cannot identify every transfer. |
| Factions and NPCs | Home ID and sector, member count, role masks, NPC and open flags, relations and diplomacy | `NPC_STATS` | Resolve offline rosters and names separately. |
| Visibility | No direct feed | `VISIBILITY` | Apply each viewer's permissions before sending map data. |
| Infrastructure | No dedicated row feed | `EFFECTS`, `FTL`, `MINES` | Refresh affected overlays after commits. |
| Messaging | No message content exported | `PLAYER_MESSAGES` | Restrict even metadata to authorized services. |
| Database internals | No direct feed | `ID_GEN_TABLE` | Refresh only for database maintenance. |

These are integration recommendations for Admin and DynMap. The SDK does
not activate subscriptions in either application. Use operational tooling for
disk space, individual tick latency, logs, backups and configuration.
Use separate authorized sources for moderator actions and complete access
policies. A fresh sample alone cannot prove that every subsystem is healthy.

### Server event catalog

Each event has a numeric `id`, Unix milliseconds `at`, a `topic` and a string
map `fields`. Missing callback objects can yield only `incomplete: "true"`.
Ignore unfamiliar topics and fields for forward compatibility. The shipyard
state is a build-specific label. PRE and POST are separate observations.

| Topics | Fields |
| --- | --- |
| `player.join`, `player.spawn`, `player.death`, `blueprint.request` | playerId |
| `player.leave`, `player.leaveFaction` | playerId, faction |
| `player.damage` | playerId, amount |
| `player.sector` | playerId, fromRuntimeId, toRuntimeId |
| `player.joinFaction` | playerId, from, to |
| `inventory.pickup` | playerId, item, count, phase |
| `inventory.full` | playerId, item, count |
| `inventory.putMeta` | item, slot (inventory index) |
| `faction.create` | faction |
| `faction.relation` | from, to, previous, relation |
| `npc.action` | diplomacyId, points |
| `npc.reaction` | diplomacyId, index |
| `system.claim` | systemId, faction (0 when unclaimed) |
| `trade.buy`, `trade.sell` | buyerId, sellerId, total, delivery |
| `fleet.load`, `fleet.unload` | fleetId |
| `fleet.attacked` | fleetId, entityId |
| `entity.spawn`, `entity.load`, `entity.unload`, `entity.overheat` | entityId |
| `entity.jamming`, `entity.cloaking` | entityId, active (boolean string) |
| `entity.jump` | entityId, x, y, z (destination) |
| `entity.reboot` | entityId, fast |
| `entity.faction` | runtimeId, from, to |
| `entity.blocks` | entityId, added, removed (per sample, -1 ID can aggregate overflow) |
| `block.access` | entityId, owner, visitor, allowed |
| `shipyard.state` | entityId, state |
| `sector.generate` | sectorId, systemId, type |
| `planet.create` | sectorId, type |
| `sector.unload` | sectorId |
| `world.save` | phase |
| `block.add`, `block.remove` | entityId, item, index, orientation |
| `logic.connect`, `logic.disconnect` | entityId, from, to, item |
| `admin.lists` | admins, blockedNames, blockedAccounts, blockedIps, allowedNames, allowedAccounts, allowedIps |
| `factory.output` | runtimeId, inventory, item, count |
