/** Compare the same typed query and whole-world validation with and without process reuse. */
import assert from 'node:assert/strict';
import {createReadWorker} from '../dist/sdk/ReadWorker.js';

const config={starmadeDir:'tests/sandbox',worldName:'test_world'};
let expected;
for(const reuse of [false,true]){
    const start=performance.now();
    const samples=[];
    let handle;
    try{
        for(let i=0;i<20;i++){
            const t=performance.now();
            handle??=await createReadWorker(config);
            const rows=await handle.select('ENTITIES',['ID','UID'],{orderBy:'ID',limit:1});
            assert.equal(rows.length,1);
            expected??=rows;
            assert.deepEqual(rows,expected);
            if(!reuse){await handle.close();handle=undefined;}
            samples.push(performance.now()-t);
        }
    }finally{await handle?.close();}
    console.log(JSON.stringify({reuse,ms:performance.now()-start,samples}));
}
