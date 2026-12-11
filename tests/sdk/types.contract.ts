/** Compile-only checks for projections, filter types and exact IDs. */
import type { StarMadeDB } from '../../src/core/index.js';

declare const db: StarMadeDB;
const rows = await db.select('ENTITIES', ['ID', 'UID'], { where: { ID: '9007199254740993' } });
const id: string = rows[0].ID;
void id;
// @ts-expect-error An unselected column does not appear in the result.
rows[0].NAME;
// @ts-expect-error COMMAND belongs to FLEETS.
await db.select('ENTITIES', ['COMMAND']);
// @ts-expect-error BIGINT keys use strings to preserve precision.
await db.select('ENTITIES', ['ID'], { where: { ID: 9007199254740993 } });

const cell = await db.readBinaryCell('FLEETS.COMMAND', 9007199254740993n);
if (cell && cell.revision !== null) {
    const revision: string = cell.revision;
    await db.prepareBinaryEdit('FLEETS.COMMAND', 9007199254740993n, revision, cell.bytes);
}
// @ts-expect-error Only columns supported by the binary codec registry can be edited.
await db.readBinaryCell('ENTITIES.NAME', '1');
const view = await db.inspectEntity('1', { source: new Uint8Array(), options: { format: 'tag' } });
if (view?.resource?.ok && view.resource.kind === 'document' && view.resource.value.format === 'tag') {
    view.resource.value.document.root.getStruct();
}
// @ts-expect-error Targeted SMD3 inspection requires a range adapter.
await db.inspectEntity('1', { kind: 'smd3-slot', source: '/tmp/region.smd3', slot: 1 });
