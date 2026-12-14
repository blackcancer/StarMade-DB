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

const projected = await db.selectByIds('ENTITIES', ['UID'], [1n, '9007199254740993']);
const uid: string | undefined = projected[0]?.UID;
void uid;
// @ts-expect-error The internal lookup key must not leak into the projection.
projected[0]?.ID;
// @ts-expect-error Invalid ID inputs must be rejected.
await db.selectByIds('ENTITIES', ['UID'], [false]);
const more: boolean = (await db.page('ENTITIES', ['UID'])).hasMore;
void more;

await db.select('ENTITIES', ['UID'], {filter:{all:[
    {column:'ID',op:'in',values:['1','2']},
    {column:'X',op:'between',lower:-2,upper:2},
    {column:'UID',op:'prefix',value:'ship'}
]}});
// @ts-expect-error Numeric coordinates cannot be used with literal text predicates.
await db.select('ENTITIES', ['UID'], {filter:{column:'X',op:'prefix',value:'ship'}});
// @ts-expect-error Numeric coordinates require numeric bounds.
await db.select('ENTITIES', ['UID'], {filter:{column:'X',op:'between',lower:'1',upper:2}});

const typedPage = await db.page('NPC_STATS', ['ID'], {
    order: [{column:'SYS_X',direction:'DESC'}], filter:{column:'ID',op:'gte',value:1}
});
const npc: number = typedPage.rows[0].ID;
void npc;
// @ts-expect-error Hidden cursor columns do not change the result type.
typedPage.rows[0].SYS_X;
// @ts-expect-error Orders must refer to the chosen table.
await db.page('VISIBILITY', ['X'], {order:[{column:'SYS_X'}]});
const name: string | null = await db.scalar('ENTITIES','NAME');
void name;
for await (const row of db.iterate('ENTITIES', ['UID'])) {
    const value: string = row.UID;
    void value;
    // @ts-expect-error Hidden primary key does not appear in the iterator.
    row.ID;
}

const sizes = await db.binaryCells('FLEETS.COMMAND', [1], {mode:'metadata'});
const size: number | null | undefined = sizes[0]?.size;
void size;
// @ts-expect-error Metadata never carries raw bytes.
sizes[0]?.bytes;
// @ts-expect-error Only known binary columns are accepted.
await db.binaryCells('FLEETS.NAME', [1]);
const tuples = await db.selectTuples('ENTITIES',['ID','X']);
const coordinate: number = tuples.rows[0][1];
void coordinate;
// @ts-expect-error The ID tuple element is an exact decimal string.
const badId: number = tuples.rows[0][0];
const grouped = await db.groupBy('FLEET_MEMBERS','FLEET_ID',{members:'count'});
const members: string | null = grouped[0].members;
void members;
// @ts-expect-error Only requested aliases are visible.
grouped[0].undeclared;
const neighbors = await db.routes([{x:0,y:0,z:0}]);
const link: string = neighbors.rows[0].ID;
void link;
// @ts-expect-error Route summaries do not transfer the location-specific UID.
neighbors.rows[0].FROM_UID;
const territory = await db.territory();
// @ts-expect-error Territory markers omit payloads.
territory.rows[0].RESOURCES;

import type { Projection, TableKey } from '../../src/sdk/index.js';
const marker = ['ID','UID'] as const satisfies Projection<'ENTITIES'>;
const key: TableKey<'NPC_STATS'> = { ID:1, SYS_X:0, SYS_Y:0, SYS_Z:0 };
await db.select('ENTITIES',marker);
await db.select('NPC_STATS',['ID'],{where:key});
// @ts-expect-error All coordinates are required.
const missing:TableKey<'NPC_STATS'> = {ID:1};
// @ts-expect-error No non-key field belongs to an entity key.
const extra:TableKey<'ENTITIES'> = {ID:'1',NAME:'A'};
// @ts-expect-error BIGINT keys use exact strings.
const numeric:TableKey<'ENTITIES'> = {ID:1};
// @ts-expect-error Unknown projection column.
const bad = ['NAMEE'] as const satisfies Projection<'ENTITIES'>;

const retryRows = await db.selectRetryable('ENTITIES',['UID'],{where:{ID:'1'}},2);
const retriedUid:string=retryRows[0].UID;
void retriedUid;
await db.profileTable('FLEETS',['NAME','COMMAND'],{preset:'full',maxRows:100,maxDistinct:10});
db.invalidate(['FLEETS']);
// @ts-expect-error Unknown profile columns must be rejected.
await db.profileTable('FLEETS',['NO_SUCH_COLUMN']);
// @ts-expect-error Retryable reads retain the projection contract.
retryRows[0].NAME;
// @ts-expect-error Unsupported profile preset.
await db.profileTable('FLEETS',['ID'],{preset:'sample'});
// @ts-expect-error Distinct-value budgets require numbers.
await db.profileTable('FLEETS',['NAME'],{maxDistinct:'1'});

const projectedFleets = await db.fleetProjection([1n], {fleet:['NAME'],member:['LIST_INDEX'],entity:['UID']});
const selected: string | undefined = projectedFleets[0]?.members[0]?.entity?.UID;
void selected;
// @ts-expect-error Hidden hydration keys must stay private.
projectedFleets[0]?.members[0]?.member.ENTITY_ID;
const stats=await db.statistics('ENTITIES',{n:'count',maxId:{max:'ID'}});
const exactCount:string=stats.n;
void exactCount;
// @ts-expect-error An empty aggregate can return null.
const requiredMaximum:string=stats.maxId;
await db.atomic(async tx=>{
    await tx.insert('VISIBILITY',['ID','X','Y','Z'],[{ID:'9223372036854775807',X:0,Y:0,Z:0}]);
    // @ts-expect-error The exact key must be text.
    await tx.insert('VISIBILITY',['ID'],[{ID:9007199254740993}]);
    // @ts-expect-error Every selected field must be supplied.
    await tx.insert('VISIBILITY',['ID','X'],[{ID:'10'}]);
});

const tracked = db.lookup('ENTITIES', ['UID'], 'cached');
const trackedUid: string | undefined = (await tracked.get(10n)).row?.UID;
void trackedUid;
// @ts-expect-error Lookup projections must omit unselected fields.
(await tracked.get(10n)).row?.NAME;
// @ts-expect-error Policies are explicit.
db.lookup('ENTITIES', ['UID'], 'automatic');
await db.atomic(async tx => {
    const fleets = tx.controller('FLEETS');
    await fleets.insert(['ID','FLAGSHIP_ID'], [{ID:'42',FLAGSHIP_ID:'10'}], ['FLAGSHIP_ID']);
    await fleets.update([{key:{ID:'42'},values:{NAME:'Courier'}}]);
    // @ts-expect-error Composite identifiers require all key columns.
    await tx.controller('VISIBILITY').delete({ID:'42'});
    // @ts-expect-error Mutations use the selected table's columns.
    await fleets.update([{key:{ID:'42'},values:{UID:'wrong'}}]);
    // @ts-expect-error Foreign key checks may only reference submitted columns.
    await fleets.insert(['ID'], [{ID:'42'}], ['FLAGSHIP_ID']);
});

const roster = await db.fleetRoster(1n);
const member: string | undefined = roster?.entityIds[0];
void member;
const sphereMarker = (await db.nearbySectors({x:0,y:0,z:0,radius:1})).rows[0];
// @ts-expect-error Compact sphere results omit the sector name.
sphereMarker.NAME;
// @ts-expect-error An explained projection must use the selected table's columns.
await db.explainSelect('FLEETS',['UID']);

import { watchChanges, watchServerSignals } from '../../src/core/index.js';
const subscription = await watchChanges({starmadeDir: '.', worldName: 'world0', tables: ['ENTITIES']}, event => {
    if (event.type === 'commit') {
        const key: string = event.changes[0].key.ID;
        void key;
    } else {
        const reason: 'gap' | 'reconnected' | 'unsupported' = event.reason;
        void reason;
    }
});
subscription.close();
await subscription.done;
await watchServerSignals('.', event => {
    // @ts-expect-error StarLoader counters can never confirm an SQL transaction.
    event.changes;
});
// @ts-expect-error Unsupported database table.
await watchChanges({starmadeDir: '.', worldName: 'world0', tables: ['UNKNOWN']}, () => {});

import { readLiveWorld, watchLiveWorld, watchServerEvents, type PlayerCarrier, type ShipStealthStatus, type ActivityCursor } from '../../src/core/index.js';
const liveOptions = {starmadeDir: '.', worldName: 'world0'};
for (const row of (await readLiveWorld(liveOptions)).rows) {
    if (row.kind === 'entity' && row.status.stealth) {
        const state: ShipStealthStatus = row.status.stealth;
        state.sourceEntityId?.toUpperCase();
        state.remainingMs?.toFixed();
        // @ts-expect-error An unknown Jam state cannot be used as a definite boolean.
        const jam: boolean = state.jam;
    }
    if (row.kind === 'player') {
        row.credits.toUpperCase();
        const carrier: PlayerCarrier | null | undefined = row.carrier;
        if (carrier) {
            carrier.id.toUpperCase();
            carrier.sectors?.toFixed();
            // @ts-expect-error Equipment may be unavailable even with a known ship.
            const distance: number = carrier.sectors;
        }
        // @ts-expect-error Player rows have no fleet order.
        row.command;
    }
}
await watchLiveWorld(liveOptions, event => {
    if (event.type === 'delta') event.changes.forEach(change => {
        if (change.type === 'update') change.before.id.toUpperCase();
    });
});
let checkpoint: ActivityCursor | undefined;
await watchServerEvents(liveOptions, batch => {
    if (batch.type !== 'gap') checkpoint = batch.cursor;
});
await watchServerEvents({...liveOptions, after: checkpoint}, () => {});
// @ts-expect-error Database identifiers must remain exact strings.
await readLiveWorld({...liveOptions, ids: [42]});
import { replayServerEvents } from '../../src/core/index.js';
for await (const chunk of replayServerEvents({...liveOptions, epoch: '00000000-0000-0000-0000-000000000000'})) {
    chunk.missing.toFixed();
    // @ts-expect-error A historical chunk has no live subscription cursor.
    chunk.cursor;
}
