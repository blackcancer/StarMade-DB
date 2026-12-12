/** Compare payload accounting with actual retained process memory in an isolated Node process. */
import assert from 'node:assert/strict';
import {CacheManager} from '../dist/core/modules/cache/CacheManager.js';
assert.ok(global.gc,'Run with --expose-gc');
for(const kind of ['binary','map','model']){
    const cache=new CacheManager();
    cache.logger={debug(){},info(){},warn(){},error(){}};
    await cache.initialize({getConfiguration:()=>({})});
    try{
        cache.config.maxEntries=2048;
        cache.config.maxSizeBytes=64*1024*1024;
        global.gc();
        global.gc();
        const before=process.memoryUsage();
        for(let i=0;i<1024;i++){
            const data=Buffer.alloc(8192,i);
            const value=kind==='binary'?data:kind==='map'?new Map([['data',data]]):{ID:String(i),NAME:'N'+i,DATA:data};
            await cache.set(String(i),value);
        }
        global.gc();
        const after=process.memoryUsage();
        const {totalSizeBytes,totalEntries}=cache.getStats();
        assert.equal(totalEntries,1024);
        assert.ok(totalSizeBytes>=8192*1024);
        console.log(JSON.stringify({kind,totalEntries,totalSizeBytes,heap:after.heapUsed-before.heapUsed,
            external:after.external-before.external,arrayBuffers:after.arrayBuffers-before.arrayBuffers}));
    }finally{await cache.destroy();}
}
