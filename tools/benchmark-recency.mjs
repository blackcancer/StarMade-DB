/** Compare a full LRU cache under alternating hit and admission pressure. */
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const roots=process.argv.slice(2);
assert.equal(roots.length,2);
for(let sample=-1;sample<7;sample++){
    for(const root of sample%2?roots:roots.slice().reverse()){
        const {CacheManager}=await import(pathToFileURL(resolve(root,'dist/core/modules/cache/CacheManager.js')));
        const cache=new CacheManager();
        cache.logger={debug(){},info(){},warn(){},error(){}};
        await cache.initialize({getConfiguration:()=>({})});
        try {
            cache.config.maxEntries=4096;
            for(let i=0;i<4096;i++)await cache.set(String(i),i);
            const latencies=[];
            for(let i=0;i<400;i++){
                const start=performance.now();
                assert.equal(await cache.get('0'),0);
                await cache.set(String(4096+i),i);
                latencies.push(performance.now()-start);
            }
            assert.equal(await cache.has('400'),false);
            assert.equal(await cache.has('401'),true);
            assert.equal(cache.getStats().totalEntries,4096);
            const sorted=latencies.slice().sort((a,b)=>a-b);
            if(sample>=0)console.log(JSON.stringify({variant:roots.indexOf(root),sample,p50:sorted[199],p95:sorted[379],latencies}));
        }finally{await cache.destroy();}
    }
}
