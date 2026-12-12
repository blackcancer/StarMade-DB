/** Compare the public transaction API with identical work issued one row at a time. */
import assert from 'node:assert/strict';
import {createTestWorld,withDatabase} from '../dist/core/index.js';

import {TransactionContext} from '../dist/core/modules/transactions/TransactionContext.js';

const world=await createTestWorld();
const prototype=TransactionContext.prototype;
const {query,executeWriteBatch}=prototype;
let checks,batches;
prototype.query=function(...args){checks++;return query.apply(this,args);};
prototype.executeWriteBatch=function(...args){batches++;return executeWriteBatch.apply(this,args);};
try{
    await world.seedFleet();
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        const rows=Array.from({length:40},(_,i)=>({ID:String(i+100),FLAGSHIP_ID:i%2?'10':'9007199254740993'}));
        const edits=rows.map(({ID},i)=>({key:{ID},values:i%10<6?{NAME:'ship'+ID}:{OWNER:'player'+ID}}));
        for(let i=-1;i<5;i++){
            for(const grouped of i%2?[true,false]:[false,true]){
                const start=performance.now();
                checks=batches=0;
                await db.atomic(async tx=>{
                    const fleets=tx.controller('FLEETS');
                    for(const group of grouped?[rows]:rows.map(row=>[row])){
                        const counts=await fleets.insert(['ID','FLAGSHIP_ID'],group,['FLAGSHIP_ID']);
                        assert.ok(counts.every(c=>c.count===1));
                    }
                    for(const group of grouped?[edits]:edits.map(edit=>[edit])){
                        assert.deepEqual(await fleets.update(group),group.map(()=>1));
                    }
                });
                const ms=performance.now()-start;
                assert.equal(checks,grouped?1:40);
                assert.equal(batches,grouped?9:80);
                const actual=await db.selectByIds('FLEETS',['ID','NAME','OWNER','FLAGSHIP_ID'],rows.map(r=>r.ID));
                actual.forEach((row,n)=>{
                    assert.equal(row.FLAGSHIP_ID,rows[n].FLAGSHIP_ID);
                    assert.deepEqual({...row,...edits[n].values},row);
                });
                await db.queries.executeQuery('DELETE FROM FLEETS WHERE ID>=100');
                assert.equal(await db.count('FLEETS'),'1');
                if(i>=0)console.log(JSON.stringify({grouped,ms,checks,batches}));
            }
        }
    });
}finally{Object.assign(prototype,{query,executeWriteBatch});await world.close();}
process.stdout.write('',()=>process.exit(0));
