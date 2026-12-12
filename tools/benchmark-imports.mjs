/** Compare the diagnostics subpath to the root and inspect native module loads in fresh processes. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {decoderProvenance} from '../scripts/decoder-provenance.mjs';

const entry=process.argv[2];
if (entry) {
    const require=createRequire(import.meta.url);
    const start=performance.now();
    const sdk=await import(entry);
    const ms=performance.now()-start;
    const loaded=Object.keys(require.cache).some(path=>/[\\/]node_modules[\\/](java|nodejs-jdbc)[\\/]/.test(path));
    if(entry==='starmade-db/doctor'){
        assert.equal(typeof sdk.doctor,'function');
        assert.equal(loaded,false);
    } else if(entry==='starmade-db/offline'){
        assert.equal(typeof sdk.processDocuments,'function');
        assert.equal(loaded,false);
    } else assert.equal(typeof sdk.HSQLManager,'function');
    process.stdout.write(JSON.stringify({entry,ms,loaded}),()=>{if(entry==='starmade-db')process.exit(0);});
} else {
    decoderProvenance(process.cwd());
    for(let pair=-1;pair<15;pair++){
        const entries=['starmade-db','starmade-db/doctor','starmade-db/offline'];
        for(const target of pair%2 ? entries : entries.reverse()){
            const value=execFileSync(process.execPath,[fileURLToPath(import.meta.url),target],
                {encoding:'utf8',timeout:15000});
            const sample=JSON.parse(value);
            assert.equal(sample.entry,target);
            if(pair>=0)console.log(JSON.stringify({pair,...sample}));
        }
    }
}
