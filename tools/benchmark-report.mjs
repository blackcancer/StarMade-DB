/** Compare complete JSON publication, verify the output and inject ENOSPC on an isolated file handle. */
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,open,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {writeJsonReport} from '../dist/sdk/Report.js';
const directory=await mkdtemp(join(tmpdir(),'sdk-report-'));
const path=join(directory,'rows.json');
const mode=process.argv[2];
assert.ok(['eager','incremental'].includes(mode));
function* rows(){
    for(let i=0;i<100000;i++)yield {id:String(i),text:'α'.repeat(100)};
}
try{
    const start=performance.now();
    if(mode==='eager')await writeFile(path,JSON.stringify([...rows()]));
    else await writeJsonReport(path,rows());
    const ms=performance.now()-start;
    const peakKiB=process.resourceUsage().maxRSS;
    const data=await readFile(path);
    const parsed=JSON.parse(data);
    assert.equal(parsed.length,100000);
    for(const row of rows())assert.deepEqual(parsed[Number(row.id)],row);
    const sha256=createHash('sha256').update(data).digest('hex');
    console.log(JSON.stringify({mode,ms,peakKiB,sha256,bytes:data.length}));
    if(mode==='incremental'){
        const handle=await open(path,'r');
        const proto=Object.getPrototypeOf(handle);
        await handle.close();
        const original=proto.writeFile;
        let calls=0;
        try{
            proto.writeFile=async function(...args){
                if(++calls===2)throw Object.assign(Error('no space'),{code:'ENOSPC'});
                return original.apply(this,args);
            };
            await assert.rejects(writeJsonReport(path,rows()),{code:'ENOSPC'});
        }finally{proto.writeFile=original;}
        assert.deepEqual(await readdir(directory),['rows.json']);
        assert.deepEqual(await readFile(path),data);
    }
}finally{await rm(directory,{recursive:true,force:true});}
