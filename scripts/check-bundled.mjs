/** Build a disposable distribution from both lockfiles and test offline installation outside the checkout. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, existsSync, readdirSync, mkdtempSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {decoderProvenance} from './decoder-provenance.mjs';

const source = resolve('../StarMade-Decoder');
const record = decoderProvenance(process.cwd());

const root = mkdtempSync(join(tmpdir(), 'db-bundled-'));

/** Execute npm with captured output and no registry audit or funding traffic. */
function npm(cwd, args, cache) {
    return execFileSync('npm', [...args, '--no-fund', '--no-audit', ...(cache ? ['--cache', cache] : [])],
        {cwd, encoding:'utf8', maxBuffer:16*1024*1024});
}

/** Prepare dependencies without lifecycle scripts so the archive contains no host-native build. */
function prepare(from, to, cache) {
    mkdirSync(to);
    for (const file of ['package.json','package-lock.json']) cpSync(join(from,file),join(to,file));
    npm(to, ['ci','--omit=dev','--ignore-scripts'],cache);
}

/** Copy the reviewed npm file set, preserving its relative paths. */
function stage(from, to) {
    const [pack] = JSON.parse(npm(from,['pack','--dry-run','--ignore-scripts','--json']));
    for (const {path} of pack.files) cpSync(join(from,path),join(to,path));
}

try {
    const db = join(root, 'StarMade-DB');
    const decoder = join(root, 'StarMade-Decoder');
    assert.ok(record.matches && record.mode === 'linked', 'Build with the pinned Decoder checkout');
    prepare(source, decoder, process.env.DECODER_NPM_CACHE);
    prepare(process.cwd(), db);
    stage(source, decoder);
    // npm may run prepare even during a dry run. Never rebuild a shared dist directory here.
    for (const path of ['dist','docs','scripts/starmade-db.mjs','scripts/read-worker.mjs','README.md','CHANGELOG.md','LICENSE','SECURITY.md']) {
        if (path === 'docs') {
            for (const name of readdirSync('docs')) {
                if (/\.md$/.test(name) || ['api','database'].includes(name)) {
                    cpSync(join(path,name),join(db,path,name),{recursive:true});
                }
            }
        } else cpSync(path,join(db,path),{recursive:true});
    }
    const modules = join(db,'node_modules');
    // The dependency ships unrelated examples with compiled Java classes and Lucene archives.
    rmSync(join(modules,'java/examples'),{recursive:true,force:true});
    // Never ship JVM crash reports included by an upstream package.
    for (const name of readdirSync(join(modules,'java'))) {
        if (/^hs_err_pid[0-9]+\.log$/.test(name)) unlinkSync(join(modules,'java',name));
    }
    rmSync(join(modules,'is-arrayish/yarn-error.log'),{force:true});
    const target = join(modules,'starmade-decoder');
    unlinkSync(target);
    cpSync(decoder,target,{recursive:true});
    const manifest = JSON.parse(readFileSync(join(db,'package.json'),'utf8'));
    delete manifest.scripts;
    delete manifest.devDependencies;
    manifest.dependencies['starmade-decoder'] = record.version;
    manifest.bundleDependencies = Object.keys(manifest.dependencies);
    manifest.decoderBuild = {version:record.version,revision:record.revision,mode:'bundled'};
    writeFileSync(join(db,'package.json'),JSON.stringify(manifest,null,2));
    const [pack] = JSON.parse(npm(db,['pack','--ignore-scripts','--json']));
    const paths = pack.files.map(entry=>entry.path);
    const forbidden = paths.filter(path => /\.log$/i.test(path) ||
        /(?:^|\/)(?:starmade[ _-]+src|star-made[ _-]+src|org\/schema|com\/bulletphysics)(?:\/|$)/i.test(path) ||
        (/\.(?:java|jar|zip|tgz|class|node|dll|so|dylib|ent|smd[0-3]|sment|smbp[hlm]|smbmm|smskin)$/i.test(path) &&
            path !== 'dist/native/StarMadeJdbcRows.class' && !path.startsWith('node_modules/java/src-java/')));
    assert.deepEqual(forbidden,[]);
    const archive=join(db,pack.filename);
    const provenance = {node:process.version,abi:process.versions.modules,arch:process.arch,
        jdk:execFileSync('java',['--version'],{encoding:'utf8'}).split('\n')[0],
        decoder:manifest.decoderBuild,files:paths.length,sha256:createHash('sha256').update(readFileSync(archive)).digest('hex')};
    for (const layout of ['admin/runtime/db','dynmap']) {
        const cwd=join(root,layout);
        mkdirSync(cwd,{recursive:true});
        writeFileSync(join(cwd,'package.json'),'{"type":"module","private":true}');
        npm(cwd,['install','--offline','--engine-strict',archive],join(root,'empty-cache'));
        assert.ok(!existsSync(join(cwd,'node_modules/starmade-decoder')));
        const fixture = join(cwd,'server-database/fixture/index');
        mkdirSync(fixture,{recursive:true});
        writeFileSync(join(fixture,'.properties'),'version=2.3.4\n');
        const result = JSON.parse(execFileSync(process.execPath,[
            'node_modules/starmade-db/scripts/starmade-db.mjs','doctor',cwd,'fixture','--deep','--json'
        ],{cwd,encoding:'utf8',timeout:90000}));
        assert.ok(result.data.some(check=>check.name==='jdbc-probe' && check.ok));
        assert.ok(result.data.every(check=>!check.required || check.ok));
        writeFileSync(join(cwd,'probe.mjs'),`
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {HSQLManager,QueryExecutor,withDatabase,createTestWorld} from 'starmade-db';
import {createReadWorker} from 'starmade-db/worker';
const path='node_modules/starmade-db/';
const manifest=JSON.parse(readFileSync(path+'package.json'));
const decoder=JSON.parse(readFileSync(path+'node_modules/starmade-decoder/package.json'));
assert.equal(decoder.version,manifest.decoderBuild.version);
const api=await import('./'+path+'node_modules/starmade-decoder/dist/index.js');
assert.equal(api.SERVER_CONFIG_SCHEMA_SOURCE,'0.305.11#20261012_094029');
assert.equal(api.ServerConfig.fromString('').get('SHIPYARD_OVERSIZED_GRACE_MS'),3000);
assert.equal(typeof api.BlockConfig.prototype.resolveReference,'function');
const tar=JSON.parse(readFileSync(path+'node_modules/tar/package.json'));
assert.equal(tar.version,manifest.overrides.tar);
const gyp=JSON.parse(readFileSync(path+'node_modules/node-gyp/package.json'));
assert.equal(gyp.version,manifest.overrides['node-gyp']);
assert.equal(gyp.engines.node,'^22.22.2 || ^24.15.0 || >=26.0.0');
assert.equal(manifest.engines.node,'^24.15.0');
assert.ok(gyp.engines.node.split(' || ').includes(manifest.engines.node));
assert.equal(process.versions.node.split('.')[0],'24');
assert.equal(manifest.decoderBuild.revision,process.argv[2]);
const world=await createTestWorld();
try {
    await world.seedFleet();
    const worker=await createReadWorker(world.config);
    try{assert.deepEqual((await worker.fleetRoster(1)).entityIds,['10','9007199254740993']);}
    finally{await worker.close();}
    await withDatabase(world.config,async db=>{
        assert.ok(db.manager instanceof HSQLManager && db.queries instanceof QueryExecutor);
        assert.deepEqual(await db.select('FLEETS',['NAME']),[{NAME:'Fixture Fleet'}]);
    });
} finally {await world.close();}
process.exit(0);
`);
        execFileSync(process.execPath,['probe.mjs',record.revision],{cwd,stdio:'inherit',timeout:90000});
        console.log(JSON.stringify({...provenance,layout}));
    }
    // Retain the exact tested bytes only after both installations succeeded.
    if (process.argv[2]) {
        const output=resolve(process.argv[2]);
        mkdirSync(output,{recursive:true});
        cpSync(archive,join(output,pack.filename),{force:false,errorOnExist:true});
    }
} finally {
    rmSync(root,{recursive:true,force:true});
}
