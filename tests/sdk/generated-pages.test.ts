import assert from 'node:assert/strict';
import {createTestWorld, withDatabase} from '../../src/core/index.js';

describe('Seeded projection and cursor properties',function(){
    this.timeout(30000);
    it('matches an independent ordering oracle and rejects incorrect typed keys before executing',async()=>{
        const world=await createTestWorld();
        try {
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                let seed=127;
                const sample=()=>seed=(Math.imul(seed,1664525)+1013904223)>>>0;
                const rows=Array.from({length:31},(_,i)=>({ID:String(9007199254740993n+BigInt(i)),X:sample()%5-2,NAME:'ship'+sample()%6}));
                for(const row of rows) await db.queries.executeParameterizedQuery(
                    'INSERT INTO SECTORS (ID,X,NAME) VALUES (?,?,?)',[row.ID,row.X,row.NAME]);
                for(const limit of [1,2,7,31,32]) {
                    const order=[{column:'X',direction:'DESC'},{column:'NAME'}] as const;
                    const expected=rows.slice().sort((a,b)=>b.X-a.X || a.NAME.localeCompare(b.NAME) || Number(BigInt(a.ID)-BigInt(b.ID)));
                    const actual=[];
                    for await(const batch of db.batches('SECTORS',['ID','X','NAME'],{limit,order})) actual.push(...batch);
                    assert.deepEqual(actual,expected);
                    const ids=Array.from({length:limit},()=>rows[sample()%rows.length].ID);
                    assert.deepEqual(await db.selectByIds('SECTORS',['ID','X','NAME'],ids),ids.map(id=>rows.find(r=>r.ID===id)));
                }
                const order=[{column:'X'},{column:'NAME'}] as const;
                const cursor=(await db.page('SECTORS',['ID'],{limit:1,order})).nextCursor!;
                const [key,x,name,id]=JSON.parse(Buffer.from(cursor.slice(3),'base64url').toString());
                for(const args of [[key,x,name,'9223372036854775808'],[key,x,name,'bad'],[key,x,name,null],[key,x,123,id],
                    [key,'1',name,id],[key,1.25,name,id],[key,2147483648,name,id],[key,-2147483649,name,id]]) {
                    const forged='v1.'+Buffer.from(JSON.stringify(args)).toString('base64url');
                    await assert.rejects(()=>db.trace(()=>db.page('SECTORS',['ID'],{order,cursor:forged}),0),/cursor/i);
                }
            });
        }finally{await world.close();}
    });
});

describe('Generated visibility batches', function () {
    this.timeout(60000);
    it('round-trips duplicates and reordered timestamps through generated projections and composite pages', async () => {
        const world = await createTestWorld();
        try {
            await withDatabase({...world.config, connection: {readOnly: false}}, async db => {
                for (const seed of [13, 4099, 65537]) {
                    let state = seed;
                    const sample = () => state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
                    const id = String(9007199254740993n + BigInt(seed));
                    const expected = new Map<string, {X: number, Y: number, Z: number, TIMESTAMP: string}>();
                    for (const time of [12, 8, 12, 19]) {
                        const points = Array.from({length: 105}, () => ({
                            x: sample() % 5 - 2, y: sample() % 3 - 1, z: sample() % 7 - 3
                        }));
                        const seen = new Set<string>();
                        const counts = [];
                        for (const {x, y, z} of points) {
                            const key = JSON.stringify([x, y, z]);
                            if (seen.has(key)) continue;
                            seen.add(key);
                            const update = Number(expected.get(key)?.TIMESTAMP ?? -1) < time;
                            counts.push(Number(update));
                            if (update) expected.set(key, {X: x, Y: y, Z: z, TIMESTAMP: String(time)});
                        }
                        const result = await db.atomic(tx => tx.observe(id, points, time));
                        const keys = [...seen];
                        assert.equal(result.length, keys.length, 'seed ' + seed + ', time ' + time);
                        for (const [index, count] of counts.entries()) {
                            assert.equal(result[index], count, JSON.stringify({seed, time, key: keys[index]}));
                        }
                    }
                    const rows = [...expected.values()].sort((a,b) => a.X-b.X || a.Y-b.Y || a.Z-b.Z);
                    const sql = await db.queries.executeParameterizedQuery(
                        'SELECT X,Y,Z,TIMESTAMP FROM VISIBILITY WHERE ID=? ORDER BY X,Y,Z', [id]);
                    assert.deepEqual(sql.rows, rows.map(row => Object.values(row)), 'SQL oracle for seed ' + seed);
                    await assert.rejects(db.atomic(async tx => {
                        await tx.observe(id, [{x: 100, y: 200, z: 300}], 50);
                        throw new Error('forced rollback');
                    }), /forced rollback/);
                    for (const fields of [['X','Y','Z','TIMESTAMP'], ['TIMESTAMP','X'], ['Z']] as const) {
                        const actual = [];
                        const limit = 3 + sample() % 20;
                        for await (const batch of db.batches('VISIBILITY', fields, {
                            limit, filter: {column: 'ID', op: 'eq', value: id}
                        })) {
                            assert.ok(batch.length > 0 && batch.length <= limit);
                            actual.push(...batch);
                        }
                        assert.equal(actual.length, rows.length, 'seed ' + seed + ', limit ' + limit);
                        for (const [index, row] of rows.entries()) {
                            assert.deepEqual(actual[index], Object.fromEntries(fields.map(k => [k, row[k]])),
                                JSON.stringify({seed, limit, index, fields, row}));
                        }
                    }
                }
            });
        } finally {
            await world.close();
        }
    });
});
