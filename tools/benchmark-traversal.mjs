/** Compare serial versus grouped ancestry, then demand-driven versus prefetched reads. */
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {createTestWorld,withDatabase,prefetchOne} from '../dist/core/index.js';

const world=await createTestWorld();
try{
    await world.seedFleet();
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        await db.manager.getModule('TransactionManager').executeTransaction(async tx=>{
            await tx.execute('ALTER TABLE ENTITIES ADD DOCKED_TO BIGINT');
            await tx.execute("INSERT INTO ENTITIES SELECT X,'E'||X,0,0,0,5,'node',0,10 FROM UNNEST(SEQUENCE_ARRAY(100,131,1)) AS T(X)");
        });
        const ids=Array.from({length:32},(_,i)=>String(i+100));
        for(let i=-1;i<7;i++){
            for(const grouped of i%2?[true,false]:[false,true]){
                const result=await db.trace(async()=>{
                    if(grouped)return db.dockingChains(ids);
                    const all=[];
                    for(const id of ids)all.push(...await db.dockingChains([id]));
                    return all;
                });
                assert.equal(result.queries,grouped?2:64);
                assert.deepEqual(result.value,ids.map(id=>({ids:[id,'10'],stop:'root'})));
                if(i>=0)console.log(JSON.stringify({name:'docking',candidate:grouped,ms:result.elapsedMs,queries:result.queries}));
            }
            for(const lookahead of i%2?[false,true]:[true,false]){
                const start=performance.now();
                const blocks=db.batches('ENTITIES',['ID'],{limit:4});
                const all=[];
                for await(const rows of lookahead?prefetchOne(blocks):blocks){
                    all.push(...rows.map(row=>row.ID));
                    await delay(5);
                }
                assert.deepEqual(all,['10',...ids,'9007199254740993']);
                if(i>=0)console.log(JSON.stringify({name:'prefetch',candidate:lookahead,ms:performance.now()-start}));
            }
        }
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
