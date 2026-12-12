/** Check competing editors, bounded projections and independent fixture lifetimes on real JDBC. */
import assert from 'node:assert/strict';
import {createTestWorld,withDatabase} from '../dist/core/index.js';
const worlds=[];
try{
    for(let i=0;i<2;i++)worlds.push(await createTestWorld());
    assert.notEqual(worlds[0].config.starmadeDir,worlds[1].config.starmadeDir);
    await Promise.all(worlds.map(world=>world.seedDiagnostics()));
    await withDatabase({...worlds[0].config,connection:{readOnly:false}},async db=>{
        const edits=await Promise.all(['One','Two'].map(NAME=>db.atomic(tx=>tx.patchFleet(1,{NAME:'Fixture Fleet'},{NAME}))));
        assert.deepEqual(edits.map(e=>e.status).sort(),['conflict','updated']);
        assert.deepEqual(edits.find(e=>e.status==='conflict').fields,['NAME']);
        const winner=(await db.one('FLEETS',['NAME'])).NAME;
        assert.equal(winner,['One','Two'][edits.findIndex(e=>e.status==='updated')]);
        const ids=Array.from({length:201},(_,i)=>i);
        const load=()=>db.selectByIds('ENTITIES',['UID'],ids);
        const trace=await db.trace(load,3);
        assert.equal(trace.queries,3);
        await assert.rejects(db.trace(async()=>{
            await load();
            await db.selectByIds('ENTITIES',['UID'],[10]);
        },3),/budget/);
        const summary=await db.trace(()=>db.tradeSummary(),2);
        assert.equal(summary.queries,2);
        assert.equal(summary.value.totals.credits,'9007199254740993');
        assert.equal((await db.trace(summary.value.loadItems,1)).queries,1);
        console.log(JSON.stringify({edits,lookupQueries:trace.queries,summaryQueries:summary.queries}));
    });
    await withDatabase(worlds[1].config,async db=>{
        assert.equal((await db.one('FLEETS',['NAME'])).NAME,'Fixture Fleet');
        const cache=db.snapshotLookup('ENTITIES',['UID']);
        const storm=await db.trace(()=>Promise.all(Array.from({length:50},()=>cache.get(888))),1);
        assert.equal(storm.queries,1);
        assert.equal(storm.value[0].row,null);
        assert.equal((await cache.get(888,{fresh:true})).source,'fresh');
    });
}finally{await Promise.all(worlds.map(world=>world.close()));}
process.stdout.write('',()=>process.exit(0));
