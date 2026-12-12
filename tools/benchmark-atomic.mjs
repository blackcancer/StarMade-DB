/** Compare equal snapshot reads and observation writes on a private fixture. */
import assert from 'node:assert/strict';
import {createTestWorld, withDatabase} from '../dist/core/index.js';

const world=await createTestWorld();
/** Alternate measurements to reduce order effects and verify results in both modes. */
async function compare(name,baseline,candidate){
    const modes=[baseline,candidate];
    for(let i=-1;i<7;i++){
        for(const operation of modes.reverse()){
            const start=performance.now();
            const metrics=await operation(i);
            if(i>=0)console.log(JSON.stringify({name,candidate:operation===candidate,ms:performance.now()-start,...metrics}));
        }
    }
}
try{
    await world.seedFleet();
    await withDatabase(world.config,async db=>{
        const lookup=db.snapshotLookup('ENTITIES',['UID']);
        /** All readers must receive independent results, including the first cold hit. */
        async function read(shared){
            lookup.clear();
            const report=await db.trace(()=>Promise.all(Array.from({length:50},async()=>shared?
                (await lookup.get(10)).row:(await db.selectByIds('ENTITIES',['UID'],[10]))[0])));
            assert.equal(report.queries,shared?1:50);
            assert.equal(new Set(report.value).size,50);
            for(const result of report.value)assert.equal(result.UID,'fixture-flagship');
            return {queries:report.queries};
        }
        await compare('50 concurrent reads',()=>read(false),()=>read(true));
    });
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        const points=Array.from({length:100},(_,x)=>({x,y:1,z:-2}));
        /** Reuse one transaction on both paths and check the same row count and timestamp. */
        async function write(id,grouped,i){
            const time=i+10;
            return db.atomic(async tx=>{
                const counts=[];
                if(grouped)counts.push(...await tx.observe(id,points,time));
                else for(const point of points)counts.push(...await tx.observe(id,[point],time));
                assert.deepEqual(counts,points.map(()=>1));
                const rows=await tx.select('VISIBILITY',['X','TIMESTAMP'],{where:{ID:String(id)},orderBy:'X',limit:100});
                assert.deepEqual(rows,points.map(({x})=>({X:x,TIMESTAMP:String(time)})));
                return {batches:grouped?1:100};
            });
        }
        await compare('100 observations',i=>write(1,false,i),i=>write(2,true,i));
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
