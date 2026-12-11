# Developing with the SDK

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
read as exact decimal strings. `page()` works on tables with a single numeric
primary key, and the cursor resumes strictly after the last returned key.
Each page reads the current state of the database. `selectWithDiagnostics()`
reports pool wait time, JDBC time, total time, and the number of rows.
`describeSDKError(error, 'select')` extracts the error code and SQLSTATE when
available. For a Decoder error, it also reports the offset, path, field,
format, and version when available.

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
| `smd3-slot` | Stable `{ size, readAt }` adapter and slot number. Reads only the slot table and the selected record. An empty slot returns `value: null`. |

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
