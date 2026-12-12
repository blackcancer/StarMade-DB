/** Measure validation traffic using real disposable JDBC sessions and a simulated freshness clock. */
import assert from 'node:assert/strict';
import {createTestWorld, withDatabase} from '../dist/core/index.js';

import {probeDue} from '../dist/core/index.js';
const world=await createTestWorld();
try{
    await withDatabase({...world.config,connection:{maxConcurrentConnections:3}},async db=>{
        const pool=db.queries.getConnectionManager();
        for(const staggered of [false,true]){
            const leases=await Promise.all([0,1,2].map(()=>pool.getConnection()));
            const success=[0,0,0];
            const probes=[0,0,0];
            let failedAt,detectedAt,reads=0,validationSQL=0;
            const originals=leases.map(lease=>lease.execute);
            for(const [i,lease] of leases.entries())lease.execute=function(sql,...args){
                if(sql.includes('SYSTEM_USERS'))validationSQL++;
                return originals[i].call(this,sql,...args);
            };
            try{
                for(let tick=0;tick<=24;tick++){
                    if(tick===7){
                        await leases[2].close();
                        failedAt=tick;
                    }
                    if(tick%2===0){
                        const rows=(await leases[0].execute('SELECT ID FROM ENTITIES')).rows;
                        assert.deepEqual(rows,[]);
                        success[0]=tick;
                        reads++;
                    }
                    for(const [i,lease] of leases.entries()){
                        if(i===2&&detectedAt!==undefined)continue;
                        const due=staggered?probeDue(tick,i,3,6,success[i]):tick%6===0;
                        if(!due)continue;
                        probes[i]++;
                        const healthy=await lease.ping();
                        if(!healthy){
                            assert.equal(i,2);
                            detectedAt=tick;
                        }else success[i]=tick;
                    }
                }
                assert.equal(reads,13);
                assert.ok(detectedAt>=failedAt&&detectedAt-failedAt<=6);
                console.log(JSON.stringify({staggered,reads,probes,validationSQL,detectionTicks:detectedAt-failedAt}));
            }finally{for(const [i,lease] of leases.entries()){lease.execute=originals[i];await pool.releaseConnection(lease);}}
        }
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
