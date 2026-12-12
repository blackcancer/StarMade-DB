/** Compare read profiles in fresh processes; measurements are inclusive, not additive. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decoderProvenance } from '../scripts/decoder-provenance.mjs';

const [profile, directory] = process.argv.slice(2);
if (directory) {
    const start = performance.now();
    const sdk = await import('starmade-db');
    const imported = performance.now();
    const metrics = { profile, importMs: imported - start };
    const java=createRequire(import.meta.url)('java');
    const onCreated=java.onJvmCreated;
    const load=java.import;
    let firstJavaCall;
    java.import=function(...args){
        firstJavaCall??=performance.now();
        return load.apply(this,args);
    };
    java.onJvmCreated=function(...args){
        const result=onCreated.apply(this,args);
        metrics.jvmMs=performance.now()-firstJavaCall;
        const instantiate=java.newInstancePromise;
        java.newInstancePromise=async function(name,...parameters){
            const begin=performance.now();
            try{return await instantiate.call(this,name,...parameters);}
            finally{
                if(name==='org.hsqldb.jdbc.JDBCDriver')metrics.driverMs??=performance.now()-begin;
            }
        };
        return result;
    };
    /** Wrap only this disposable worker's prototypes to time initialization stages. */
    function time(Type, method, field) {
        const original = Type.prototype[method];
        assert.equal(typeof original,'function');
        Type.prototype[method] = async function (...args) {
            const begin = performance.now();
            try { return await original.apply(this,args); }
            finally { metrics[field] = (metrics[field] ?? 0) + performance.now() - begin; }
        };
    }
    time(sdk.HSQLManager,'validateWorld','worldMs');
    time(sdk.HSQLManager,'initializeModules','modulesMs');
    time(sdk.ConnectionManager,'initialize','poolInitMs');
    time(sdk.JDBCConnectionFactory,'initialize','driverSetupMs');
    time(sdk.JDBCConnectionFactory,'createConnection','connectionMs');
    const poolProfile = profile === 'minimal' ? 'minimal' : undefined;
    await sdk.withDatabase({starmadeDir:directory,worldName:'test_world',poolProfile,benchmarkStartup:true,
        logging:{level:'error',enableConsole:false,enableFile:false}}, async db => {
        const ready = performance.now();
        metrics.sdk=db.startupReport();
        assert.ok(metrics.sdk.firstQueryMs>0);
        const [row] = await db.select('ENTITIES',['ID'],{limit:1});
        assert.ok(row.ID);
        const first = performance.now();
        metrics.readyMs = ready - start;
        metrics.firstQueryMs = first - ready;
        metrics.firstRowMs = first - start;
        metrics.heapBytes = process.memoryUsage().heapUsed;
        const catalog = await db.catalog();
        assert.equal(catalog.length,16);
        metrics.catalogMs = performance.now() - first;
    });
    assert.ok(metrics.jvmMs>0&&metrics.driverMs>0,JSON.stringify(metrics));
    writeFileSync(join(directory, 'sample.json'), JSON.stringify(metrics));
    process.exit(0);
} else {
    decoderProvenance(process.cwd());
    for (let i=0;i<20;i++) {
        for (const mode of i%2 ? ['minimal','default'] : ['default','minimal']) {
            const scratch = mkdtempSync(join(tmpdir(),'sdk-start-'));
            try {
                cpSync('tests/sandbox',scratch,{recursive:true});
                const worker = spawn(process.execPath,[fileURLToPath(import.meta.url),mode,scratch],{stdio:'inherit'});
                const code = await new Promise((resolve,reject)=>worker.on('error',reject).on('close',resolve));
                assert.equal(code,0);
                console.log(JSON.stringify({...JSON.parse(readFileSync(join(scratch,'sample.json'),'utf8')),pair:i}));
            } finally { rmSync(scratch,{recursive:true,force:true}); }
        }
    }
}
