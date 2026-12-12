import {admission} from '../dist/core/index.js';
/** Compare shared admission and a bounded bulk lane using the existing checkout API. */
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {createTestWorld,withDatabase} from '../dist/core/index.js';

const world=await createTestWorld();
try{
    await world.seedFleet();
    await withDatabase({...world.config,connection:{maxConcurrentConnections:3}},async db=>{
        const pool=db.queries.getConnectionManager();
        /** Borrow for a single operation, always returning the handle on failure. */
        async function run(bulk){
            const start=performance.now();
            const lease=await pool.getConnection();
            try{
                if(bulk){
                    for await(const block of lease.stream('SELECT ID FROM ENTITIES',1)){
                        assert.equal(block.rows.length,1);
                        await delay(8);
                    }
                }else assert.equal((await lease.execute('SELECT UID FROM ENTITIES WHERE ID=10')).rows[0][0],'fixture-flagship');
            }finally{await pool.releaseConnection(lease);}
            return performance.now()-start;
        }
        for(let i=-1;i<5;i++){
            for(const lanes of i%2?[2,9]:[9,2]){
                const start=performance.now();
                const bulk=[];
                const permit=admission(lanes);
                const scans=Array.from({length:9},()=>permit(async()=>{bulk.push(await run(true));}));
                await delay(3);
                const reads=await Promise.all(Array.from({length:12},()=>run(false)));
                const done=performance.now()-start;
                await Promise.all(scans);
                assert.equal(bulk.length,9);
                assert.equal(pool.queueDepth,0);
                if(i>=0)console.log(JSON.stringify({lanes,ms:performance.now()-start,interactiveMs:done,p95:Math.max(...reads),bulk,reads}));
            }
        }
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
