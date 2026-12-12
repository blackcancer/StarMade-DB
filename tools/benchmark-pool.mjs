/** Observe lazy expansion and session restoration with a controlled mix of clients. */
import assert from 'node:assert/strict';
import {createTestWorld, withDatabase} from '../dist/core/index.js';

const world=await createTestWorld();
try{
    for(const max of [1,2,3]){
        const start=performance.now();
        await withDatabase({...world.config,poolProfile:['bulk','balanced','map'][max-1]},async db=>{
            const pool=db.queries.getConnectionManager();
            const initial=pool.getConnectionDetails().length;
            assert.equal(pool.getStats().maxConcurrentConnections,max);
            assert.equal(initial,1);
            assert.equal(await db.count('ENTITIES'),'0');
            const firstMs=performance.now()-start;
            const lease=await pool.getConnection();
            const session=await lease.getSessionState();
            await pool.releaseConnection(lease);
            for(const clients of [1,2,4,8]){
                const waits=[];
                const begin=performance.now();
                await Promise.all(Array.from({length:clients},async()=>{
                    for(let n=0;n<8;n++){
                        const arrival=performance.now();
                        const handle=await pool.getConnection();
                        waits.push(performance.now()-arrival);
                        try{
                            assert.deepEqual(await handle.getSessionState(),session);
                            assert.equal((await handle.execute('SELECT ID FROM ENTITIES')).rows.length,0);
                        }finally{await pool.releaseConnection(handle);}
                    }
                }));
                const ms=performance.now()-begin;
                waits.sort((a,b)=>a-b);
                assert.equal(pool.queueDepth,0);
                assert.ok(pool.getStats().totalConnections<=max);
                assert.equal(waits.length,clients*8);
                console.log(JSON.stringify({max,clients,initial,firstMs,
                    expanded:pool.getConnectionDetails().length,created:pool.getStats().totalConnections,ms,perSecond:waits.length*1000/ms,
                    checkoutP95:waits[Math.ceil(waits.length*.95)-1],rss:process.memoryUsage().rss}));
            }
        });
    }
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
