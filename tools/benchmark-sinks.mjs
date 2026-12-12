/** Verify sink timing attribution and isolate slow consumers from JDBC read metrics. */
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {createTestWorld, withDatabase} from '../dist/core/index.js';

const world=await createTestWorld();
try{
    await world.seedFleet();
    await withDatabase(world.config,async db=>{
        for(let i=-1;i<7;i++){
            for(const waitMs of i%2?[0,25]:[25,0]){
                const ids=[];
                const sample=await db.trace(()=>db.exportRows('ENTITIES',['ID'],async line=>{
                    ids.push(JSON.parse(line).ID);
                    if(waitMs)await delay(waitMs);
                },{limit:1}));
                const {rows,firstRowMs,lastRowMs,consumerMs}=sample.value;
                assert.deepEqual(ids,['10','9007199254740993']);
                assert.equal(sample.queries,2);
                assert.equal(rows,2);
                assert.ok(firstRowMs>=0 && lastRowMs>=firstRowMs && consumerMs>=2*waitMs-4);
                if(i>=0)console.log(JSON.stringify({waitMs,firstRowMs,lastRowMs,consumerMs,elapsedMs:sample.elapsedMs,
                    outsideSinkMs:sample.elapsedMs-consumerMs}));
            }
        }
        const cache=db.snapshotLookup('ENTITIES',['ID']);
        const burst=await db.trace(()=>Promise.all(Array.from({length:50},()=>cache.get('404'))));
        assert.equal(burst.queries,1);
        assert.ok(burst.value.every(item=>item.row===null));
        assert.equal((await cache.get('404',{fresh:true})).source,'fresh');
        cache.clear();
        assert.equal((await cache.get('404')).source,'load');
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
