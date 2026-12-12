/** Observe natural process termination with and without a JVM-backed read. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const mode=process.argv[2];
if(mode){
    const start=performance.now();
    const {createTestWorld,withDatabase}=await import(({offline:'starmade-db/offline',java:'java',jdbc:'nodejs-jdbc'})[mode]??'starmade-db');
    const imported=performance.now();
    const phases={importMs:imported-start};
    if(mode==='read'){
        const world=await createTestWorld();
        try{
            const ready=performance.now();
            await withDatabase(world.config,async db=>{
                const opened=performance.now();
                phases.openMs=opened-ready;
                assert.equal(Number(await db.count('ENTITIES')),0);
                phases.firstReadMs=performance.now()-opened;
            });
        }finally{await world.close();}
    }
    console.log(JSON.stringify({mode,...phases,closedMs:performance.now()-start,resources:process.getActiveResourcesInfo()}));
}else{
    for(const mode of ['offline','java','jdbc','import','read']){
        const start=performance.now();
        const child=spawn(process.execPath,[fileURLToPath(import.meta.url),mode],{stdio:['ignore','pipe','inherit']});
        let data='',expired=false;
        child.stdout.on('data',chunk=>{data+=chunk;});
        const timer=setTimeout(()=>{expired=true;child.kill('SIGKILL');},15000);
        const [code,signal]=await new Promise((resolve,reject)=>{
            child.once('error',reject);
            child.once('close',(code,signal)=>resolve([code,signal]));
        }).finally(()=>clearTimeout(timer));
        const report=JSON.parse(data.trim().split('\n').at(-1));
        assert.equal(report.mode,mode);
        console.log(JSON.stringify({...report,wallMs:performance.now()-start,expired,code,signal}));
        if(mode==='offline')assert.equal(expired,false);
        if(!expired) assert.equal(code,0);
    }
}
