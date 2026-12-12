import assert from 'node:assert/strict';
import {createTestWorld, withDatabase, prefetchOne} from '../../src/core/index.js';

describe('Bounded traversal',function(){
    this.timeout(30000);
    it('shares each frontier and tracks cyclic, truncated and missing links',async()=>{
        const world=await createTestWorld();
        try{
            await world.seedFleet();
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                const tx=db.manager.getModule<any>('TransactionManager');
                const q=(sql:string)=>tx.executeTransaction((t:any)=>t.execute(sql));
                await q('ALTER TABLE ENTITIES ADD DOCKED_TO BIGINT');
                await q("INSERT INTO ENTITIES VALUES (11,'a',0,0,0,5,'node',0,10),(12,'b',0,0,0,5,'node',0,10),(13,'c',0,0,0,5,'node',0,-1),(14,'d',0,0,0,5,'node',0,15),(15,'e',0,0,0,5,'node',0,14),(16,'f',0,0,0,5,'node',0,19)");
                const trace=await db.trace(()=>db.dockingChains([11,12,13,14,16,11]));
                assert.equal(trace.queries,2);
                assert.deepEqual(trace.value.map(r=>[r.ids,r.stop]),[
                    [['11','10'],'root'],[['12','10'],'root'],[['13'],'root'],
                    [['14','15'],'cycle'],[['16'],'missing'],[['11','10'],'root']]);
                assert.notEqual(trace.value[0].ids,trace.value[5].ids);
                assert.deepEqual(await db.dockingChains([]),[]);
                assert.equal((await db.dockingChains([11],1))[0].stop,'limit');
                for(const depth of [0,1.2,129])await assert.rejects(db.dockingChains([11],depth));
                assert.deepEqual(await db.fleetHierarchy([]),[]);
                const tree=await db.trace(()=>db.fleetHierarchy([1,1,77],{perFleet:1}));
                assert.equal(tree.queries,4);
                assert.equal(tree.value[0]?.flagship?.UID,'fixture-flagship');
                assert.equal(tree.value[0]?.partial,true);
                assert.equal(tree.value[2],null);
                assert.notEqual(tree.value[0]?.flagship,tree.value[1]?.flagship);
                await q('SET DATABASE REFERENTIAL INTEGRITY FALSE');
                await q('UPDATE FLEETS SET FLAGSHIP_ID=999 WHERE ID=1');
                assert.equal((await db.fleetHierarchy([1]))[0]?.flagship,null);
            });
        }finally{await world.close();}
    });
    it('prefetches exactly one block, drains on return and propagates failures',async()=>{
        let reads=0,closed=false;
        async function* blocks(){
            try{for(let i=0;i<5;i++){reads++;yield i;}}
            finally{closed=true;}
        }
        const it=prefetchOne(blocks());
        assert.equal((await it.next()).value,0);
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(reads,2);
        await it.return(undefined);
        assert.equal(closed,true);
        const all=[];
        for await(const n of prefetchOne(blocks()))all.push(n);
        assert.deepEqual(all,[0,1,2,3,4]);
        async function* bad(){yield 1;throw new Error('failed fetch');}
        const failing=prefetchOne(bad());
        await failing.next();
        await assert.rejects(failing.next(),/failed fetch/);
        const abandoned=prefetchOne(bad());
        await abandoned.next();
        await abandoned.return(undefined);
    });
});
