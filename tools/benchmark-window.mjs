/** Compare strict issuance with per-controller request windows on one private sequence. */
import assert from 'node:assert/strict';
import {createTestWorld, withDatabase} from '../dist/core/index.js';
import {IdGenTableController} from '../dist/tables/id-gen-table/IdGenTableController.js';

import {idWindow as windowed} from '../dist/core/index.js';
const world=await createTestWorld();
try{
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        const controllers=[new IdGenTableController(),new IdGenTableController()];
        for(const c of controllers)await c.initialize(db.manager);
        try{
            for(let i=-1;i<5;i++){
                for(const grouped of i%2?[false,true]:[true,false]){
                    const key='window-'+i+'-'+Number(grouped);
                    await controllers[0].initializeSequence(key,{startValue:0});
                    const operations=controllers.map(c=>grouped?windowed(c,key):async()=>(await c.generateId(key)).id);
                    const start=performance.now();
                    const results=await Promise.all(Array.from({length:40},async(_,index)=>{
                        const id=await operations[index%2]();
                        return {id,index,ms:performance.now()-start};
                    }));
                    const ms=performance.now()-start;
                    assert.deepEqual(results.map(r=>r.id).sort((a,b)=>a-b),Array.from({length:40},(_,i)=>i));
                    const [{ID_GEN}]=await db.select('ID_GEN_TABLE',['ID_GEN'],{where:{ID:key}});
                    assert.equal(Number(ID_GEN),40);
                    const clients=[0,1].map(n=>results.filter(r=>r.index%2===n));
                    const p95=clients.map(group=>group.map(r=>r.ms).sort((a,b)=>a-b)[18]);
                    const inversions=clients.map(group=>group.filter((r,i)=>i>0&&r.id<group[i-1].id).length);
                    if(i>=0)console.log(JSON.stringify({grouped,ms,p95,inversions,unused:Number(ID_GEN)-results.length}));
                }
            }
        }finally{for(const c of controllers)c.detach();}
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
