/** Compare isolated one-shot and warm read children on a single immutable fixture generation. */
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {cpSync,readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';

const directory=process.argv[2];
if(directory){
    const {withDatabase}=await import('../dist/core/index.js');
    const generation=process.argv[3];
    await withDatabase({starmadeDir:directory,worldName:'test_world',logging:{level:'error',enableConsole:false,enableFile:false}},async db=>{
        for(;;){
            const idle=setTimeout(()=>process.emit('message',{close:true}),Number(process.argv[4]));
            process.send({ready:true});
            const [request]=await once(process,'message');
            clearTimeout(idle);
            if(request.close)break;
            if(request.generation!==generation)process.send({error:'generation'});
            else if(request.stall)await new Promise(()=>setInterval(()=>{},1000));
            else process.send({row:await db.select('ENTITIES',['ID','UID'],{orderBy:'ID',limit:1})});
        }
    });
    process.exit(0);
}else{
    const original='tests/sandbox';
    const digest=()=>createHash('sha256').update(readFileSync(join(original,'server-database/test_world/index/.script'))).digest('hex');
    const generation=digest();
    let expected;
    /** Give every process its own disposable database files. No task can supply a path. */
    async function worker(tasks,stall=false,idle=false){
        assert.equal(digest(),generation);
        const dir=mkdtempSync(join(tmpdir(),'sdk-read-worker-'));
        const start=performance.now();
        cpSync(original,dir,{recursive:true});
        const child=fork(fileURLToPath(import.meta.url),[dir,generation,idle?'500':'10000'],{stdio:['ignore','ignore','inherit','ipc']});
        const exit=once(child,'exit');
        const timer=setTimeout(()=>child.kill('SIGKILL'),30000);
        const queue=[];
        let receive;
        child.on('message',message=>{
            if(receive){const resolve=receive;receive=undefined;resolve(message);}
            else queue.push(message);
        });
        const next=()=>Promise.race([queue.length?queue.shift():new Promise(resolve=>{receive=resolve;}),
            exit.then(()=>{throw new Error('Worker exited early');})]);
        try{
            assert.ok((await next()).ready);
            if(stall){
                child.send({generation,stall:true});
                setTimeout(()=>child.kill('SIGKILL'),250);
                assert.equal((await exit)[1],'SIGKILL');
                return;
            }
            child.send({generation:'stale'});
            assert.equal((await next()).error,'generation');
            assert.ok((await next()).ready);
            const samples=[];
            for(let i=0;i<tasks;i++){
                const begin=performance.now();
                child.send({generation});
                const {row}=await next();
                assert.equal(row.length,1);
                expected??=row;
                assert.deepEqual(row,expected);
                assert.ok((await next()).ready);
                samples.push(performance.now()-begin);
            }
            if(!idle)child.send({close:true});
            assert.equal((await exit)[0],0);
            console.log(JSON.stringify({tasks,ms:performance.now()-start,samples}));
        }finally{
            clearTimeout(timer);
            if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
            await exit;
            rmSync(dir,{recursive:true,force:true});
        }
    }
    await worker(0,true);
    await worker(0,false,true);
    await worker(20);
    for(let i=0;i<20;i++)await worker(1);
    assert.equal(digest(),generation);
}
