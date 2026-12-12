/** Replay a generated failure and reduce it to a deletion-minimal input on a disposable world. */
import assert from 'node:assert/strict';
import {BulkInsertError,createTestWorld,withDatabase} from '../dist/core/index.js';

async function minimize(rows,fails){
    let sample=rows;
    for(let width=Math.ceil(rows.length/2);width>0;width=Math.floor(width/2)){
        for(let i=0;i<sample.length;){
            const candidate=sample.slice(0,i).concat(sample.slice(i+width));
            if(candidate.length && await fails(candidate)){
                sample=candidate;
                i=0;
            }else i+=width;
        }
    }
    return sample;
}

const world=await createTestWorld();
try{
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        for(const seed of [13,4099,65537]){
            let state=seed;
            const sample=()=>state=(Math.imul(state,1664525)+1013904223)>>>0;
            const id=String(BigInt(seed)+9007199254740993n);
            const columns=['ID','X','Y','Z','TIMESTAMP'];
            const input=Array.from({length:25},(_,i)=>({ID:id,X:i-12,Y:sample()%17,Z:sample()%7,
                TIMESTAMP:i%3===0?null:String(BigInt(id)+BigInt(i))}));
            const limit=1+sample()%9;
            const chunkSize=1+sample()%7;
            const projection=['TIMESTAMP','Z','Y'].slice(0,1+sample()%3);
            // Roll back successful probes as well as duplicate-key injections.
            const rollback=Error('end probe');
            async function duplicate(rows){
                try{
                    await db.atomic(async tx=>{
                        await tx.insert('VISIBILITY',columns,rows,{chunkSize});
                        throw rollback;
                    });
                    assert.fail('Unexpected commit');
                }catch(error){
                    if(error===rollback)return false;
                    if(!(error instanceof BulkInsertError))throw error;
                    return true;
                }
            }
            const invalid=[...input,input[seed%input.length]];
            assert.ok(await duplicate(invalid));
            const reduced=await minimize(invalid,duplicate);
            assert.equal(reduced.length,2);
            assert.deepEqual(reduced[0],reduced[1]);
            assert.equal(await db.count('VISIBILITY',{column:'ID',op:'eq',value:id}),'0');
            async function verify(rows){
                await db.atomic(tx=>tx.insert('VISIBILITY',columns,rows,{chunkSize}));
                try{
                    const raw=await db.queries.executeParameterizedQuery(
                        'SELECT '+projection.join(',')+' FROM VISIBILITY WHERE ID=? ORDER BY X,Y,Z',[id]);
                    const actual=[];
                    for await(const page of db.batches('VISIBILITY',projection,{limit,filter:{column:'ID',op:'eq',value:id}}))
                        actual.push(...page.map(row=>projection.map(key=>row[key])));
                    assert.deepEqual(actual,raw.rows);
                    assert.deepEqual(actual,rows.map(row=>projection.map(key=>row[key])));
                }finally{await db.queries.executeParameterizedQuery('DELETE FROM VISIBILITY WHERE ID=?',[id]);}
            }
            try{await verify(input);}
            catch(error){
                const minimal=await minimize(input,async rows=>{
                    try{await verify(rows);return false;}catch(candidate){return candidate.code===error.code;}
                });
                throw new Error(JSON.stringify({seed,chunkSize,limit,projection,minimal}),{cause:error});
            }
            console.log(JSON.stringify({seed,limit,chunkSize,projection,reduced:reduced.length}));
        }
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
