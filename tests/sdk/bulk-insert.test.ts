import assert from 'node:assert/strict';
import {BulkInsertError,createTestWorld,withDatabase} from '../../src/core/index.js';
import {insertRows} from '../../src/sdk/BulkInsert.js';

describe('Atomic insert contracts',function(){
    this.timeout(60000);
    const columns=['ID','X','Y','Z','TIMESTAMP'] as const;
    const rows=Array.from({length:5},(_,X)=>({ID:'9007199254740993',X,Y:0,Z:0,TIMESTAMP:null}));
    it('never promotes an unknown driver count and observes cancellation between chunks',async()=>{
        const controller=new AbortController();
        const tx:any={executeWriteBatch:async()=>{controller.abort();return Int32Array.of(-2);}};
        assert.deepEqual(await insertRows(tx,'VISIBILITY',columns,[rows[0]]),[{status:'unknown'}]);
        await assert.rejects(insertRows(tx,'VISIBILITY',columns,rows,{signal:controller.signal}),{name:'AbortError'});
        const other=new AbortController();
        tx.executeWriteBatch=async()=>{other.abort();return Int32Array.of(1);};
        await assert.rejects(insertRows(tx,'VISIBILITY',columns,rows,{chunkSize:1,signal:other.signal}),{name:'AbortError'});
        for(const chunkSize of [0,1.2,1001])await assert.rejects(insertRows(tx,'VISIBILITY',columns,rows,{chunkSize}));
        for(const fields of [[],['ID','ID'],['BAD']])await assert.rejects(insertRows(tx,'VISIBILITY',fields as any,[]));
        for(const row of [{},{...rows[0],Z:undefined},{...rows[0],extra:1},{...rows[0],ID:2**53}])
            await assert.rejects(insertRows(tx,'VISIBILITY',columns,[row as any]));
        const bytes=Uint8Array.of(1,2,3);
        tx.executeWriteBatch=async({parameterSets}:any)=>{
            bytes.fill(0);
            assert.deepEqual(parameterSets,[[Buffer.of(2,3)]]);
            return Int32Array.of(1);
        };
        await insertRows(tx,'FLEETS',['COMMAND'],[{COMMAND:bytes.subarray(1) as any}]);
    });
    it('rolls back earlier chunks on a duplicate even if caught inside the callback',async()=>{
        const world=await createTestWorld();
        try{
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                for(const index of [2,4]){
                    const batch=rows.slice();
                    batch[index]=rows[0];
                    await assert.rejects(db.atomic(async tx=>{
                        await tx.insert('VISIBILITY',columns,batch,{chunkSize:2}).catch(()=>undefined);
                    }),e=>e instanceof BulkInsertError && e.start===index && e.end===Math.min(index+2,5));
                    assert.equal(await db.count('VISIBILITY'),'0');
                }
                const counts=await db.atomic(async tx=>{
                    const result=await tx.insert('VISIBILITY',columns,rows,{chunkSize:2});
                    assert.equal((await tx.select('VISIBILITY',['X'])).length,5);
                    return result;
                });
                assert.deepEqual(counts,rows.map(()=>({status:'reported',count:1})));
                assert.equal(await db.count('VISIBILITY'),'5');
            });
        }finally{await world.close();}
    });
});
