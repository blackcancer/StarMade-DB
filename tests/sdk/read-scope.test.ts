import assert from 'node:assert/strict';
import sinon from 'sinon';
import {createTestWorld, withDatabase} from '../../src/core/index.js';

describe('Snapshot lookups',function(){
    this.timeout(30000);
    it('coalesces reads, isolates callers and expires negative entries',async()=>{
        const world=await createTestWorld();
        try{
            await world.seedFleet();
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                assert.throws(()=>db.snapshotLookup('ENTITIES',['UID']),/read-only/);
            });
            await withDatabase(world.config,async db=>{
                assert.throws(()=>db.snapshotLookup('ENTITIES',['UID'],0),/capacity/);
                assert.throws(()=>db.snapshotLookup('ENTITIES',['UID'],1.2),/capacity/);
                assert.throws(()=>db.snapshotLookup('ENTITIES',['UID'],10001),/capacity/);
                const columns=['UID'] as ['UID'];
                const lookup=db.snapshotLookup('ENTITIES',columns,2);
                columns.pop();
                const signal=new AbortController();
                const first=await db.trace(async()=>{
                    const cancelled=lookup.get(10,{signal:signal.signal});
                    const others=Promise.all(Array.from({length:50},()=>lookup.get('010')));
                    signal.abort();
                    await assert.rejects(cancelled,/abort/i);
                    await assert.rejects(lookup.get(10,{signal:signal.signal}),/abort/i);
                    return others;
                });
                assert.equal(first.queries,1);
                first.value[0].row!.UID='changed';
                assert.equal(first.value[1].row!.UID,'fixture-flagship');
                assert.equal((await lookup.get(10)).source,'hit');
                assert.equal((await lookup.get(10,{fresh:true})).source,'fresh');
                assert.equal((await lookup.get(10,{fresh:true,signal:new AbortController().signal})).source,'fresh');
                assert.equal((await lookup.get(999)).row,null);
                assert.equal((await lookup.get(999)).source,'hit');
                await new Promise(resolve=>setTimeout(resolve,150));
                assert.equal((await lookup.get(999)).source,'load');
                await lookup.get(123);
                assert.equal(lookup.stats().evictions,1);
                assert.equal(lookup.stats().shared,50);
                assert.equal(lookup.stats().expired,1);
                const pending=lookup.get(9999);
                lookup.clear();
                await pending;
                assert.equal(lookup.stats().resident,0);
                const stub=sinon.stub(db,'selectByIds').rejects(new Error('offline'));
                await assert.rejects(lookup.get(42,{signal:new AbortController().signal}),/offline/);
                stub.restore();
                assert.equal((await lookup.get(42,{signal:new AbortController().signal})).source,'load');
                assert.equal(lookup.stats().failures,1);
                const other=db.snapshotLookup('ENTITIES',['ID']);
                await other.get(10);
                await db.close();
                await assert.rejects(other.get(10),/closed/);
            });
        }finally{await world.close();}
    });
});
