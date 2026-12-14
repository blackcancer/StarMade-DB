/** Check an actual npm archive outside the checkout with only runtime dependencies and Node types visible. */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Extract complete, explicitly marked examples only. Fragments depend on the surrounding guide.
const guide=readFileSync('docs/SDK.md','utf8');
const recipes=[...guide.matchAll(/<!-- consumer-recipe: ([a-z-]+) -->\s*```(?:ts|typescript)\n([\s\S]*?)\n```/g)];
assert.deepEqual(recipes.map(([,name])=>name),['fleet','inspector','atomic']);
const scratch = mkdtempSync(join(tmpdir(), 'db-consumer-'));
try {
    const [archive] = JSON.parse(execFileSync('npm', ['pack','--json','--pack-destination',scratch], {encoding:'utf8'}));
    const inventory = join(scratch, 'inventory.json');
    writeFileSync(inventory, JSON.stringify([archive]));
    execFileSync(process.execPath, ['scripts/check-distribution.mjs', inventory], {stdio:'inherit'});
    rmSync(inventory);
    const dependencies = Object.keys(JSON.parse(readFileSync('package.json','utf8')).dependencies);
    for (const layout of ['admin/private-runtime', 'dynmap']) {
        const cwd = join(scratch, layout);
        const modules = join(cwd,'node_modules');
        const target = join(modules,'starmade-db');
        mkdirSync(target,{recursive:true});
        mkdirSync(join(modules,'@types'));
        execFileSync('tar',['-xzf',join(scratch,archive.filename),'-C',target,'--strip-components=1']);
        for (const name of [...dependencies,'java','@types/node']) {
            symlinkSync(resolve('node_modules',name), join(modules,name),'junction');
        }
        writeFileSync(join(cwd,'package.json'),'{"type":"module"}');
        const example = `import { watchChanges, watchServerSignals, watchLiveWorld, watchServerEvents, replayServerEvents, readLiveWorld, idWindow, leanModules, admission, probeDue, shareReport, assessSchema, BulkInsertError, diffByteWindows, type TableKey, type Projection, type StructuralSnapshot, prefetchOne, semanticDiff, shareDiagnostic, writeJsonReport, diffSchema, HSQLManager, QueryExecutor, createTestWorld, withDatabase } from 'starmade-db';
import assert from 'node:assert/strict';
import { doctor } from 'starmade-db/doctor';
import {createReadWorker} from 'starmade-db/worker';
import { blueprintPreview, prepareCataloguePatch, processDocuments } from 'starmade-db/offline';
assert.equal(typeof blueprintPreview().inspect,'function');
assert.equal(typeof prepareCataloguePatch,'function');
assert.equal((await processDocuments([]).next()).done,true);
assert.equal(typeof doctor,'function');
assert.equal(typeof watchChanges,'function');
assert.equal(typeof watchServerSignals,'function');
for(const fn of [watchLiveWorld, watchServerEvents, replayServerEvents, readLiveWorld]) assert.equal(typeof fn,'function');
const world = await createTestWorld();
try {
    await world.seedFleet();
    const worker=await createReadWorker(world.config);
    try{assert.deepEqual((await worker.fleetRoster(1))?.entityIds,["10","9007199254740993"]);}
    finally{await worker.close();}
    await withDatabase(world.config, async db => {
        assert.ok(db.manager instanceof HSQLManager && db.queries instanceof QueryExecutor);
        const roster=await db.fleetRoster(1);
        assert.deepEqual(roster?.entityIds,['10','9007199254740993']);
        assert.deepEqual(await db.fleetRosters([1,999]),[roster,null]);
        assert.equal((await db.nearbySectors({x:0,y:0,z:0,radius:5})).rows.length,0);
        assert.ok((await db.explainSelect('FLEETS',['ID'])).access.length);
        const key:TableKey<'ENTITIES'>={ID:'10'};
        const projection=['UID'] as const satisfies Projection<'ENTITIES'>;
        assert.equal((await db.select('ENTITIES',projection,{where:key}))[0].UID,'fixture-flagship');
        assert.equal((await db.selectRetryable('ENTITIES',projection,{where:key}))[0].UID,'fixture-flagship');
        const profile=await db.profileTable('FLEETS',['NAME','COMMAND'],{preset:'full',cache:true});
        assert.equal(profile.columns[0].distinct,'1');
        assert.equal(profile.columns[1].source,'binary');
        db.invalidate(['FLEETS']);
        const snapshot:StructuralSnapshot=await db.schemaSnapshot();
        assert.deepEqual(diffSchema(snapshot,await db.schemaSnapshot()),[]);
        assert.deepEqual(assessSchema(snapshot,snapshot),{changes:[],narrowing:[]});
        assert.deepEqual(shareReport([Error('private')]),[{code:'UNKNOWN'}]);
        assert.equal(leanModules().enableMetricsCollection,false);
        assert.equal(probeDue(4,2,3,6,0),true);
        assert.equal(typeof idWindow,'function');
        const policy=db.lookup('ENTITIES',projection,'snapshot');
        assert.equal((await admission(1)(()=>policy.get(10n))).row?.UID,'fixture-flagship');
        assert.equal((await policy.get('10')).source,'hit');
        assert.equal(typeof db.cacheReport().generation,'number');
        const lookup=db.snapshotLookup('ENTITIES',projection);
        assert.equal((await lookup.get(10)).row?.UID,'fixture-flagship');
        assert.equal((await db.fleetHierarchy([1]))[0]?.flagship?.UID,'fixture-flagship');
        assert.equal(semanticDiff('SYSTEMS.RESOURCES',Buffer.alloc(16),Buffer.alloc(19)).changed,false);
        assert.equal(shareDiagnostic({message:'private'}).code,'UNKNOWN');
        await writeJsonReport('ids.json',prefetchOne(db.batches('ENTITIES',['ID'])));
        const [info] = await db.binaryCells('FLEETS.COMMAND',[1],{mode:'metadata'});
        assert.deepEqual(info,{size:null});
        const [card] = await db.fleetSummary([1],{perFleet:1});
        assert.equal(card?.partial,true);
        const [projected]=await db.fleetProjection([1],{fleet:['NAME'],member:['LIST_INDEX'],entity:['UID']},{perFleet:1});
        assert.deepEqual(projected?.members[0].entity,{UID:'fixture-flagship'});
        assert.deepEqual(await db.statistics('ENTITIES',{rows:'count',maxId:{max:'ID'}}),{rows:'2',maxId:'9007199254740993'});
        assert.equal((await db.inspectBundle(10,{memberships:1}))?.memberships?.rows.length,1);
        assert.equal(diffByteWindows(Buffer.of(0),Buffer.of(1)).windows[0].after,'01');
        assert.equal(typeof db.queries.cacheDecisions().hits,'number');
        const first = await db.page('ENTITIES',['UID'],{limit:1});
        assert.ok(first.hasMore);
        const view = await db.viewport({x:0,y:0,z:0,radius:1});
        assert.equal(view.entities.rows.length,2);
        assert.deepEqual(await db.drain(100),[]);
    });
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        await db.atomic(async tx=>{
            const fleets=tx.controller('FLEETS');
            await fleets.insert(['ID','FLAGSHIP_ID'],[{ID:'42',FLAGSHIP_ID:'10'}],['FLAGSHIP_ID']);
            assert.deepEqual(await fleets.update([{key:{ID:'42'},values:{NAME:'Courier'}}]),[1]);
            assert.deepEqual(await fleets.select(['NAME'],{where:{ID:'42'}}),[{NAME:'Courier'}]);
            assert.equal(await fleets.delete({ID:'42'}),1);
        });
        const columns=['ID','X','Y','Z','TIMESTAMP'] as const;
        const row={ID:'9007199254740993',X:0,Y:0,Z:0,TIMESTAMP:'10'};
        await assert.rejects(db.atomic(tx=>tx.insert('VISIBILITY',columns,[row,row],{chunkSize:1})),BulkInsertError);
        assert.equal(await db.count('VISIBILITY'),'0');
        assert.deepEqual(await db.atomic(tx=>tx.insert('VISIBILITY',columns,[row])),[{status:'reported',count:1}]);
        assert.equal((await db.cleanupVisibility(row.ID,11,{apply:true})).removed,1);
        assert.deepEqual(await db.atomic(tx=>tx.observe(1,[{x:0,y:0,z:0}],10)),[1]);
    });
} finally { await world.close(); }
process.exit(0);`;
        execFileSync(process.execPath,['--input-type=module','-e',
            "import {processDocuments} from 'starmade-db/offline'; await processDocuments([]).next()"],
            {cwd,stdio:'inherit',timeout:15000});
        writeFileSync(join(cwd,'main.ts'),example);
        const examples=recipes.map(([,name,code])=>{
            const file=name+'.ts';
            writeFileSync(join(cwd,file),code+'\n');
            return file;
        });
        for (const resolution of ['NodeNext','bundler']) {
            execFileSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--strict','--esModuleInterop','--target','ES2022',
                '--module',resolution === 'NodeNext' ? resolution : 'ESNext','--moduleResolution',resolution,'main.ts',...examples],{cwd,stdio:'inherit'});
        }
        execFileSync(process.execPath,['main.js'],{cwd,stdio:'inherit'});
        if(layout==='dynmap'){
            // Use one JVM and keep the recipe code identical to the guide.
            const calls=recipes.map(([,name])=>`await import('./${name}.js');`).join('\n');
            writeFileSync(join(cwd,'recipes.mjs'),calls+'\nprocess.exit(0);\n');
            execFileSync(process.execPath,['recipes.mjs'],{cwd,stdio:'inherit',timeout:120_000});
        }
        console.log('Checked consumer layout:',layout);
    }
} finally { rmSync(scratch,{recursive:true,force:true}); }
