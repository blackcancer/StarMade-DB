import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { FleetCommandObject, StarSystem, TradePricesObject, encodeFleetRemotes, encodeSectorItems } from 'starmade-decoder';
import { createTestWorld, type TestWorld } from '../../src/sdk/TestWorld.js';
import { StarMadeDB, describeSDKError } from '../../src/sdk/StarMadeDB.js';
import { explainColumn, compareColumns } from '../../src/sdk/Catalog.js';
import { diffBinary, inspectBinary, previewWrite } from '../../src/sdk/Preview.js';
import { QueryExecutionError } from '../../src/core/errors.js';
import { doctor } from '../../src/sdk/Doctor.js';
import { runCLI } from '../../src/sdk/cli.js';
import sinon from 'sinon';

describe('SDK developer workflow', function () {
    this.timeout(30000);
    let world: TestWorld;
    before(async () => { world = await createTestWorld(); await world.seedFleet(); });
    after(async () => { await world.close(); });

    it('uses a read-only world, shares controllers and navigates optional relations', async () => {
        await StarMadeDB.withDatabase(world.config, async db => {
            assert.equal(db.manager.getConfiguration().connection.readOnly, true);
            const [a, b] = await Promise.all([db.controller('FLEETS'), db.controller('FLEETS')]);
            assert.equal(a, b);
            const [fleet, missing] = await db.findFleets([1, 2], { include: ['members', 'members.entity'] });
            assert.equal(fleet?.members?.length, 2);
            assert.equal(fleet?.members?.[1].entity?.get('UID'), 'fixture-escort');
            assert.equal(missing, null);
            assert.equal((await db.findFleets([1]))[0]?.members, undefined);
            assert.deepEqual(await db.findFleets([2], {}), [null]);
            assert.equal((await db.findFleets([1], {include: ['members']}))[0]?.members?.[0].entity, undefined);
            assert.deepEqual(await db.findFleets([2], {include: ['members']}), [null]);
            const parameterized: any = db.manager.getModule('parameterized-query');
            const original = parameterized.execute.bind(parameterized);
            const empty = sinon.stub(parameterized, 'execute').callsFake(async (sql: any,...args: any[]) =>
                sql.includes('FROM FLEET_MEMBERS') ? {rows:[],columns:[]} : original(sql,...args));
            try { assert.deepEqual((await db.findFleets([1],{include:['members']}))[0]?.members,[]); }
            finally { empty.restore(); }
        });
    });

    it('selects and resumes precisely, rejecting invalid runtime query shapes', async () => {
        await StarMadeDB.withDatabase(world.config, async db => {
            const ids = ['9007199254740993', '1', '9007199254740993'];
            const found = await db.selectByIds('ENTITIES', ['UID'], ids);
            assert.deepEqual(found, [{UID:'fixture-escort'}, null, {UID:'fixture-escort'}]);
            assert.notEqual(found[0], found[2]);
            assert.deepEqual(await db.selectByIds('ENTITIES', ['ID'], [...Array.from({length:100}, (_, i) => i+100), ids[0]]),
                [...Array(100).fill(null), {ID:ids[0]}]);
            assert.deepEqual(await db.selectByIds('ENTITIES', ['ID'], []), []);
            await assert.rejects(() => db.selectByIds('ID_GEN_TABLE', ['ID'], [1]));
            await assert.rejects(() => db.selectByIds('VISIBILITY', ['ID'], []));
            await assert.rejects(() => db.selectByIds('ENTITIES', ['ID'], [Number.MAX_SAFE_INTEGER+1]));
            const first = await db.page('ENTITIES', ['UID'], { limit: 1 });
            assert.equal(first.hasMore, true);
            assert.deepEqual(first.rows.map(row => row.UID), ['fixture-flagship']);
            const next = await db.page('ENTITIES', ['ID', 'UID'], { limit: 1, cursor: first.nextCursor });
            assert.equal(next.hasMore, false);
            assert.deepEqual(next.rows, [{ID: '9007199254740993', UID: 'fixture-escort'}]);
            assert.equal(next.nextCursor, undefined);
            const selected = await db.selectWithDiagnostics('FLEETS', ['ID', 'COMMAND'], {where: {COMMAND: null, ID: '1'}, orderBy: 'ID', direction: 'DESC'});
            assert.deepEqual(selected.rows, [{ ID: '1', COMMAND: null }]);
            assert.ok(selected.diagnostic.poolMs >= 0);
            assert.equal(selected.diagnostic.rowCount, 1);
            assert.equal(selected.diagnostic.fromCache, false);
            await assert.rejects(() => db.select('ENTITIES', [], {limit: 1}));
            await assert.rejects(() => db.select('ENTITIES', ['ID', 'ID']));
            await assert.rejects(() => db.select('ENTITIES', ['BAD' as never]));
            await assert.rejects(() => db.select('ENTITIES', ['ID'], { direction: 'bad' as never }));
            for (const limit of [0, 1001, 1.5]) await assert.rejects(() => db.select('ENTITIES', ['ID'], {limit}));
            await assert.rejects(() => db.page('ENTITIES', ['ID'], {cursor: 'FLEETS:1'}));
            for (const cursor of ['ENTITIES:9223372036854775808', 'ENTITIES:-9223372036854775809']) {
                await assert.rejects(() => db.page('ENTITIES', ['ID'], {cursor}), /signed 64-bit/);
            }
            for (const cursor of ['ENTITIES:9223372036854775807', 'ENTITIES:-9223372036854775808']) {
                await db.page('ENTITIES', ['ID'], {cursor});
            }
            assert.deepEqual((await db.page('ID_GEN_TABLE', ['ID'])).rows, []);
            assert.ok((await db.schemaDiff('FLEETS')).some(change => change.column === 'MISSION_STRING'));
        });
    });

    it('checks boolean filters against an independent SQL projection', async () => {
        await StarMadeDB.withDatabase({starmadeDir:'./tests/sandbox',worldName:'test_world',
            logging:{level:'error',enableConsole:false,enableFile:false}}, async db => {
            const rows = await db.select('ENTITIES', ['ID'], {filter:{column:'TOUCHED',op:'eq',value:false}, orderBy:'ID',limit:10});
            const expected = await db.queries.executeQuery('SELECT ID FROM ENTITIES WHERE TOUCHED = FALSE ORDER BY ID LIMIT 10');
            assert.deepEqual(rows, expected.rows.map(([ID]) => ({ID})));
        });
    });

    it('binds typed filters with literal escaping, groups and guarded budgets', async () => {
        await StarMadeDB.withDatabase(world.config, async db => {
            const select = (filter:any) => db.select('ENTITIES', ['UID'], {filter, orderBy:'ID'});
            const expected = [{UID:'fixture-escort'}];
            const byId = {column:'ID', op:'in', values:['9007199254740993']};
            assert.deepEqual(await select(byId), expected);
            assert.equal((await select({column:'X', op:'gte',value:-2147483647})).length, 2);
            await assert.rejects(() => select({column:'TOUCHED',op:'eq',value:'false'}));
            await assert.rejects(() => select({all:Array(100).fill({...byId,values:[]})}));
            assert.deepEqual(await select({all:[byId, {any:[{column:'UID',op:'prefix',value:'fix'}, byId]}]}),expected);
            assert.deepEqual(await select({column:'UID',op:'contains',value:'ESC',ignoreCase:true}),expected);
            for (const value of ['%', '_', '!', "' OR TRUE --", 'ESC']) {
                assert.deepEqual(await select({column:'UID',op:'contains',value}),[]);
            }
            assert.deepEqual(await select({column:'ID',op:'between',lower:'11',upper:'9007199254740993'}),expected);
            assert.deepEqual(await select({...byId,values:[]}),[]);
            for (const op of ['gt','gte','lt','lte','ne','eq']) {
                const value = ['gt','gte','ne'].includes(op) ? '20' : '9007199254740993';
                const rows = await select({column:'ID',op,value});
                assert.equal(rows.length, op === 'lte' || op === 'ne' ? 2 : 1);
            }
            for (const bad of [{all:[]},{any:[]},{...byId,values:Array(100).fill('1')},
                {...byId,column:'BAD'}, {...byId,op:'bad'}, {...byId,values:[null]},
                {column:'ID',op:'between',lower:null,upper:'5'}, {column:'ID',op:'prefix',value:'1'},
                {column:'ID',op:'eq',value:1}, {column:'UID',op:'contains',value:0},
                Array.from({length:10}).reduce<any>(child => ({all:[child]}),byId)]) {
                await assert.rejects(() => select(bad));
            }
        });
    });

    it('shows a real binary edit on a copy and keeps the original files intact', async () => {
        const index = join(world.config.starmadeDir, 'server-database', world.config.worldName, 'index');
        await rm(join(index, '.log'), {force:true});
        const unchanged = await previewWrite(world.config, async () => new Map([[1, Buffer.from([1, 2])]]), async () => {});
        assert.equal(unchanged.changed, false);
        assert.ok(Buffer.isBuffer(unchanged.before.get(1)));
        const source = await readFile(join(index, '.script'));
        const observe = (db: StarMadeDB) => db.select('FLEETS', ['ID', 'COMMAND'], {where:{ID:'1'}});
        const bytes = FleetCommandObject.create(1n, 'IDLE').toBytes();
        const diff = await previewWrite(world.config, observe, async db => {
            await db.queries.executeParameterizedQuery('UPDATE FLEETS SET COMMAND = ? WHERE ID = ?', [bytes, '1']);
        });
        assert.equal(diff.changed, true);
        assert.equal(diff.before[0].COMMAND, null);
        assert.deepEqual(Buffer.from(diff.after[0].COMMAND!), bytes);
        assert.deepEqual(await readFile(join(index, '.script')), source);
        await assert.rejects(() => previewWrite({...world.config, worldName:'..'}, observe, async()=>{}));
        await writeFile(join(index, '.lck'), '');
        try { await assert.rejects(() => previewWrite(world.config, observe, async()=>{}), /offline/); }
        finally { await rm(join(index, '.lck')); }
        await assert.rejects(() => StarMadeDB.withDatabase({...world.config, worldName:'missing'}, async()=>{}));
        await assert.rejects(() => StarMadeDB.open({...world.config, modules:{enableParameterizedQueries:false}}), /requires parameterized/);
    });

    it('covers grouped limits, empty groups and cleanup after a callback failure', async () => {
        await StarMadeDB.withDatabase(world.config, async db => {
            const query: any = db.manager.getModule('parameterized-query');
            const configuration = query.getConfiguration();
            query.updateConfiguration({maxParametersPerQuery: 1});
            assert.deepEqual(await db.selectByIds('ENTITIES', ['ID'], [10, 11]), [{ID:'10'}, null]);
            query.updateConfiguration({maxParametersPerQuery: 0});
            assert.deepEqual(await db.findFleets([]), []);
            query.updateConfiguration({maxParametersPerQuery: -1});
            try { await assert.rejects(() => db.findFleets([1]), /parameter budget/); }
            finally { query.updateConfiguration(configuration); }
            const result = await db.select('ENTITIES', ['UID'], {limit: 2});
            assert.equal(result.length, 2);
            assert.deepEqual((await db.page('NPC_STATS', ['ID'])).rows, []);
            await assert.rejects(() => db.select('FLEETS', ['ID'], {where:{unknown:1} as never}));
        });
        let saved: StarMadeDB | undefined;
        await assert.rejects(() => StarMadeDB.withDatabase(world.config, async db => {
            saved = db;
            throw new Error('test callback');
        }), /test callback/);
        assert.equal(saved?.manager.getStatus().isReady, false);
    });

    it('lists diagnostics and exercises CLI routes against the same world', async () => {
        const oldJava = process.env.JAVA_HOME;
        delete process.env.JAVA_HOME;
        const checks = await doctor(world.config.starmadeDir, world.config.worldName).finally(() => {
            if (oldJava !== undefined) process.env.JAVA_HOME = oldJava;
        });
        assert.ok(checks.find(check => check.name === 'jdbc-bridge')?.ok);
        assert.ok(checks.find(check => check.name === 'world')?.ok);
        const log = sinon.stub(console, 'log');
        const err = sinon.stub(console, 'error');
        const path = [world.config.starmadeDir, world.config.worldName];
        try {
            assert.equal(await runCLI(['--help']), 0);
            assert.equal(await runCLI([]), 1);
            assert.equal(await runCLI(['schema','explain','FLEETS.COMMAND']), 0);
            assert.equal(await runCLI(['schema','explain','FLEETS.UNKNOWN']), 1);
            assert.equal(await runCLI(['doctor', ...path]), 0);
            assert.equal(await runCLI(['doctor', path[0], 'missing']), 1);
            assert.equal(await runCLI(['schema','diff', ...path, 'FLEETS']), 2);
            assert.equal(await runCLI(['explore', ...path, '1']), 0);
            assert.equal(await runCLI(['binary', ...path, 'FLEETS.COMMAND', '1']), 0);
            assert.equal(await runCLI(['binary', ...path, 'FLEETS.NAME', '1']), 1);
            const bytes = FleetCommandObject.create(1n, 'IDLE', [{kind:'long',value:9n}]).toBytes();
            const remote = encodeFleetRemotes(new Map([['door', true]]), 'java');
            await StarMadeDB.withDatabase({...world.config, connection:{readOnly:false}}, async db => {
                await db.queries.executeParameterizedQuery('UPDATE FLEETS SET COMMAND = ?, SAVED_REMOTES = ? WHERE ID = ?', [bytes, remote, '1']);
            });
            assert.equal(await runCLI(['binary', ...path, 'FLEETS.COMMAND', '1', 'invalid']), 1);
            assert.equal(await runCLI(['binary', ...path, 'FLEETS.SAVED_REMOTES', '1', 'legacy-sdk']), 0);
            assert.equal(await runCLI(['binary', ...path, 'FLEETS.COMMAND', '1', 'current']), 0);
            assert.equal(JSON.parse(log.lastCall.args[0]).hex, bytes.toString('hex'));
            const clean = sinon.stub(StarMadeDB.prototype, 'schemaDiff').resolves([]);
            try { assert.equal(await runCLI(['schema','diff', ...path, 'FLEETS']), 0); }
            finally { clean.restore(); }
            const failure = sinon.stub(StarMadeDB.prototype, 'findFleets').callsFake(async () => { throw 'unavailable'; });
            try { assert.equal(await runCLI(['explore', ...path, '1']), 1); }
            finally { failure.restore(); }
            assert.ok(log.called);
            assert.ok(err.called);
        } finally { sinon.restore(); }
    });
});

describe('SDK catalogue and binary tools', () => {
    it('reports drift, foreign keys and safe diagnostic fields', () => {
        assert.match(explainColumn('FLEETS','COMMAND').layout!, /decodeCommand/);
        assert.ok(explainColumn('FLEET_MEMBERS','FLEET_ID').relations.length);
        const differences = compareColumns('FLEETS', [{name:'ID',type:'VARCHAR',nullable:true}, {name:'EXTRA',type:'INTEGER',nullable:true}]);
        assert.deepEqual(differences.filter(d=>d.column==='ID').map(d=>d.property), ['type','nullable']);
        assert.ok(differences.some(d=>d.property==='extra'));
        assert.throws(() => explainColumn('NOPE' as never, 'ID'));
        assert.equal(describeSDKError(new QueryExecutionError('SELECT 1','error',[],'42000'),'select').sqlState,'42000');
        assert.equal(describeSDKError(Object.assign(Error('decode'),{code:'E_FORMAT'}),'decode').code,'E_FORMAT');
        assert.equal(describeSDKError(Error('private'),'other').code,'UNKNOWN');
        assert.equal(describeSDKError('private','other').code,'UNKNOWN');
        assert.equal(describeSDKError(Object.assign(Error('driver'),{code:12}),'other').code,'UNKNOWN');
    });
    it('decodes supported formats and reports exact changed byte offsets', () => {
        const before = FleetCommandObject.create(1n, 'IDLE').toBytes();
        const after = FleetCommandObject.create(1n, 'MOVE_FLEET').toBytes();
        const difference = diffBinary('FLEETS.COMMAND', before, after, 'current');
        assert.ok(difference.offsets.length);
        assert.equal(difference.offsets.length, before.filter((byte,i)=>byte!==after[i]).length);
        const system = StarSystem.empty();
        inspectBinary('SYSTEMS.INFOS', system.infosToBytes());
        inspectBinary('SYSTEMS.RESOURCES', system.resourcesToBytes());
        inspectBinary('TRADE_NODES.ITEMS', TradePricesObject.empty(1n).toBytes());
        inspectBinary('SECTORS_ITEMS.ITEMS', encodeSectorItems([]));
        inspectBinary('FLEETS.SAVED_REMOTES', encodeFleetRemotes(new Map([['door',true]]),'java'));
        assert.throws(() => inspectBinary('unknown' as never, before));
    });

    it('removes a fixture directory when its initial JDBC setup fails', async () => {
        const { JDBCConnectionFactory } = await import('../../src/core/modules/connection/JDBCConnectionFactory.js');
        const initialize = sinon.stub(JDBCConnectionFactory.prototype, 'initialize').rejects(Error('setup failed'));
        try { await assert.rejects(createTestWorld(), /setup failed/); }
        finally { initialize.restore(); }
    });

    it('diagnoses unavailable Java and native paths without opening a world', async () => {
        const previousJava = process.env.JAVA_HOME;
        const previousPath = process.env.PATH;
        const previousJar = process.env.HSQLDB_JAR;
        const previousLoader = process.env.LD_LIBRARY_PATH;
        const cwd = sinon.stub(process, 'cwd').returns('/nonexistent');
        delete process.env.JAVA_HOME;
        delete process.env.PATH;
        delete process.env.HSQLDB_JAR;
        delete process.env.LD_LIBRARY_PATH;
        try {
            const checks = await doctor('/nonexistent', 'world');
            assert.equal(checks.find(check=>check.name==='java')?.ok,false);
            assert.equal(checks.find(check=>check.name==='hsqldb-jar')?.ok,false);
        } finally {
            cwd.restore();
            for (const [key,value] of [['JAVA_HOME',previousJava],['PATH',previousPath],['HSQLDB_JAR',previousJar],['LD_LIBRARY_PATH',previousLoader]]) {
                if (value === undefined) delete process.env[key!];
                else process.env[key!] = value;
            }
        }
    });
});

describe('SDK developer tool failure modes', () => {
    it('reports driver load failure and an optional reader missing during installation', async () => {
        const module = (await import('node:module')).default as any;
        const original = module._load;
        const load = sinon.stub(module, '_load').callsFake((id: unknown, ...args: unknown[]) => {
            if (id === 'nodejs-jdbc') throw Error('missing bridge');
            return original.call(module, id, ...args);
        });
        const filesystem = (await import('node:fs')).default;
        const { syncBuiltinESMExports } = await import('node:module');
        const originalExists = filesystem.existsSync;
        const exists = sinon.stub(filesystem, 'existsSync').callsFake(path =>
            String(path).endsWith('StarMadeJdbcRows.class') ? false : originalExists(path));
        syncBuiltinESMExports();
        const cwd = process.env.JAVA_HOME;
        process.env.JAVA_HOME = '/nonexistent';
        const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
        Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'win32' });
        try {
            const checks = await doctor('/nonexistent','missing');
            assert.equal(checks.find(check => check.name === 'jdbc-bridge')?.ok, false);
            assert.equal(checks.find(check => check.name === 'row-reader')?.ok, false);
        } finally {
            Object.defineProperty(process, 'platform', platformDescriptor);
            load.restore();
            exists.restore();
            syncBuiltinESMExports();
            if (cwd === undefined) delete process.env.JAVA_HOME;
            else process.env.JAVA_HOME = cwd;
        }
    });
});
