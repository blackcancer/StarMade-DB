import assert from 'node:assert/strict';
import { createTestWorld, withDatabase } from '../../src/core/index.js';

describe('Deterministic page traversal', function () {
    this.timeout(30000);
    it('walks composite, text and mixed nullable keys without gaps', async () => {
        const world = await createTestWorld();
        try {
            await withDatabase({...world.config, connection:{readOnly:false}}, async db => {
                for (const table of ['VISIBILITY','NPC_STATS'] as const) {
                    const coords = table === 'VISIBILITY' ? ['X','Y','Z'] : ['SYS_X','SYS_Y','SYS_Z'];
                    for (const [id,x,y,z] of [[1,-1,2,3],[1,-1,2,4],[1,-1,3,1],[1,0,1,1],[2,0,1,1]]) {
                        await db.queries.executeParameterizedQuery(`INSERT INTO ${table} (ID,${coords.join(',')}) VALUES (?,?,?,?)`,[id,x,y,z]);
                    }
                    const expected = await db.queries.executeQuery(`SELECT ID,${coords.join(',')} FROM ${table} ORDER BY ID,${coords.join(',')}`);
                    const rows = [];
                    for await (const row of db.iterate(table, ['ID', ...coords] as any, {limit:1})) rows.push(Object.values(row));
                    assert.deepEqual(rows, expected.rows);
                }
                for (const id of ['one','two','three']) {
                    await db.queries.executeParameterizedQuery('INSERT INTO ID_GEN_TABLE VALUES (?,?)',[id,1]);
                }
                const names = [];
                for await (const batch of db.batches('ID_GEN_TABLE',['ID'],{limit:2})) names.push(...batch.map(row=>row.ID));
                assert.deepEqual(names,['one','three','two']);
                const options = {limit:1, order:[{column:'TIMESTAMP', direction:'DESC'}, {column:'X'}],
                    filter:{column:'X', op:'gte',value:-1}} as const;
                await db.queries.executeQuery('UPDATE VISIBILITY SET TIMESTAMP=7 WHERE Z=3 OR Z=4');
                const first = await db.page('VISIBILITY',['Z'],options);
                assert.deepEqual(first.rows,[{Z:3}]);
                const walked = [];
                for await (const row of db.iterate('VISIBILITY',['Z'],options)) walked.push(row.Z);
                assert.deepEqual(walked,[3,4,1,1,1]);
                const cursor = first.nextCursor!;
                assert.match(cursor,/^v1\./);
                await assert.rejects(() => db.page('VISIBILITY',['Z'],{...options,filter:undefined,cursor}),/cursor/i);
                await assert.rejects(() => db.page('VISIBILITY',['Z'],{...options,cursor:'v1.bad'}),/cursor/i);
                await assert.rejects(() => db.page('VISIBILITY',['Z'],{...options,cursor:'v1.'+Buffer.from('{}').toString('base64url')}),/cursor/i);
                await assert.rejects(() => db.page('VISIBILITY',['Z'],{order:[{column:'X'},{column:'X'}]}));
                await assert.rejects(() => db.page('VISIBILITY',['Z'],{order:[{column:'X', direction:'bad' as never}]}));
                await assert.rejects(() => db.page('FLEETS',['ID'],{order:[{column:'COMMAND'}]}));
                const decoded = JSON.parse(Buffer.from(cursor.slice(3),'base64url').toString());
                for (const payload of [decoded.slice(0,-1), decoded.map((v:any,i:number)=>i?null:v),
                    [decoded[0], {}, ...decoded.slice(2)]]) {
                    const forged = 'v1.' + Buffer.from(JSON.stringify(payload)).toString('base64url');
                    await assert.rejects(() => db.page('VISIBILITY',['Z'],{...options,cursor:forged}), /cursor/i);
                }
                await assert.rejects(() => db.page('VISIBILITY',['ID'], {cursor:'VISIBILITY:1'}));
                for await (const _ of db.batches('FLEETS',['ID'])) assert.fail('Unexpected empty batch');
                const trace = await db.trace(async () => {
                    for await (const row of db.iterate('VISIBILITY',['ID'],{limit:1})) { assert.equal(row.ID,'1'); break; }
                },1);
                assert.equal(trace.queries,1);
                assert.deepEqual((await db.page('FLEETS',['ID'])).rows,[]);
            });
        } finally { await world.close(); }
    });
});
