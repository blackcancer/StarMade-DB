/** Compare single-row and native bulk writes with identical transaction and projection semantics. */
import assert from 'node:assert/strict';
import {createTestWorld,withDatabase} from '../dist/core/index.js';
const world=await createTestWorld();
try{
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        const columns=['ID','X','Y','Z','TIMESTAMP'];
        let id=9007199254740993n;
        for(let i=-1;i<7;i++){
            for(const chunkSize of i%2?[1,100]:[100,1]){
                const ID=String(id++);
                const rows=Array.from({length:250},(_,X)=>({ID,X,Y:0,Z:0,TIMESTAMP:'888'}));
                const start=performance.now();
                const outcomes=await db.atomic(tx=>tx.insert('VISIBILITY',columns,rows,{chunkSize}));
                const ms=performance.now()-start;
                assert.deepEqual(outcomes,rows.map(()=>({status:'reported',count:1})));
                const actual=await db.queries.executeParameterizedQuery(
                    'SELECT ID,X,Y,Z,TIMESTAMP FROM VISIBILITY WHERE ID=? ORDER BY X',[ID]);
                assert.deepEqual(actual.rows,rows.map(row=>Object.values(row)));
                if(i>=0)console.log(JSON.stringify({i,chunkSize,ms}));
            }
        }
        const original=await db.count('VISIBILITY');
        const signal=new AbortController();
        const transaction=db.atomic(async tx=>{
            await tx.insert('VISIBILITY',columns,[{ID:'1',X:0,Y:0,Z:0,TIMESTAMP:'123'}]);
            signal.abort();
            await tx.insert('VISIBILITY',columns,[{ID:'2',X:0,Y:0,Z:0,TIMESTAMP:'123'}],{signal:signal.signal});
        });
        await assert.rejects(transaction,{name:'AbortError'});
        assert.equal(await db.count('VISIBILITY'),original);
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
