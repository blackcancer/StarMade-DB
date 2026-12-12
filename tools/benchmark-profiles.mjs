/** Compare uncached metadata, cold profiles and scoped invalidation on a disposable world. */
import assert from 'node:assert/strict';
import {createTestWorld, withDatabase} from '../dist/core/index.js';

const world=await createTestWorld();
try {
    await world.seedFleet();
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        const manager=db.manager.getModule('TransactionManager');
        await manager.executeTransaction(async tx=>{
            await tx.execute("INSERT INTO ENTITIES SELECT X,'E'||X,0,0,0,5,'node',0 FROM UNNEST(SEQUENCE_ARRAY(100,4099,1)) AS T(X)");
        });
        const measure=async(cache,scoped)=>{
            db.invalidate();
            const run=async()=>{
                const schema=await db.schemaSnapshot({cache});
                const entities=await db.profileTable('ENTITIES',['NAME','TYPE'],{preset:'full',cache});
                const fleet=await db.profileTable('FLEETS',['NAME','COMMAND'],{preset:'full',cache});
                return {schema,entities,fleet};
            };
            const first=await run();
            assert.equal(first.entities.total,'4002');
            assert.equal(first.entities.columns[0].top[0].count,'4000');
            assert.equal(first.fleet.columns[1].source,'binary');
            const trace=await db.trace(async()=>{
                for(let i=0;i<5;i++){
                    if(scoped)db.invalidate(['FLEETS']);
                    else db.invalidate();
                    assert.deepEqual(await run(),first);
                }
            });
            assert.equal(trace.queries,scoped&&cache?15:55);
            return {cache,scoped,ms:trace.elapsedMs,queries:trace.queries};
        };
        for(let i=-1;i<7;i++){
            const variants=[[false,false],[true,false],[true,true]];
            for(const [cache,scoped] of i%2?variants:variants.reverse()){
                const sample=await measure(cache,scoped);
                if(i>=0)console.log(JSON.stringify(sample));
            }
        }
        const high=await db.trace(()=>db.profileTable('ENTITIES',['UID'],{preset:'full',maxDistinct:100}));
        assert.equal(high.queries,2);
        assert.equal(high.value.columns[0].source,'distinct-limit');
        assert.equal(high.value.columns[0].distinct,'4002');
        assert.deepEqual(high.value.columns[0].top,[]);
        const blocked=await db.trace(()=>db.profileTable('ENTITIES',['NAME','TYPE'],{preset:'full',maxRows:100}));
        assert.equal(blocked.queries,1);
        assert.ok(blocked.value.columns.every(column=>column.source==='row-limit'));
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
