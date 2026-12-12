import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createTestWorld, withPreviews, writeJsonReport, withDatabase} from '../../src/core/index.js';

describe('Offline artifacts',function(){
    this.timeout(60000);
    it('restarts each edit from a frozen checkpoint',async()=>{
        const world=await createTestWorld();
        try{
            await world.seedFleet();
            await rm(join(world.config.starmadeDir,'server-database',world.config.worldName,'index','.log'),{force:true});
            const observe=(db:any)=>db.select('FLEETS',['NAME']);
            await withPreviews(world.config,async preview=>{
                for(const name of ['First','Second']){
                    const diff=await preview(observe,db=>db.atomic(async tx=>{
                        assert.equal((await tx.renameFleet(1,'Fixture Fleet',name)).status,'updated');
                    }));
                    assert.deepEqual(diff.before,[{NAME:'Fixture Fleet'}]);
                    assert.deepEqual(diff.after,[{NAME:name}]);
                }
            });
            assert.deepEqual(await withDatabase(world.config,observe),[{NAME:'Fixture Fleet'}]);
        }finally{await world.close();}
    });
    it('publishes complete JSON and preserves existing output on interruption',async()=>{
        const dir=await mkdtemp(join(tmpdir(),'sdk-report-'));
        const path=join(dir,'report.json');
        try{
            await writeFile(path,'original');
            const abort=new AbortController();
            async function* source(){
                yield {name:'first'};
                abort.abort();
                yield {name:'second'};
            }
            await assert.rejects(writeJsonReport(path,source(),abort.signal),/abort/i);
            assert.equal(await readFile(path,'utf8'),'original');
            await assert.rejects(writeJsonReport(path,[1n]),/BigInt/);
            await assert.rejects(writeJsonReport(path,[],abort.signal),/abort/i);
            assert.deepEqual(await readdir(dir),['report.json']);
            const rows=['a'.repeat(70000),{name:'à'},null,undefined,[1,2],new Date(0)];
            await writeJsonReport(path,rows);
            assert.deepEqual(JSON.parse(await readFile(path,'utf8')),JSON.parse(JSON.stringify(rows)));
            await writeJsonReport(path,[]);
            assert.equal(await readFile(path,'utf8'),'[]');
        }finally{await rm(dir,{recursive:true,force:true});}
    });
});
