import assert from 'node:assert/strict';
import sinon from 'sinon';
import {runCLI} from '../../src/sdk/cli.js';
import {createTestWorld} from '../../src/sdk/TestWorld.js';
import {StarMadeDB} from '../../src/sdk/StarMadeDB.js';
import {FleetCommandObject} from 'starmade-decoder';

describe('Read-only command contracts',function(){
    this.timeout(60000);
    afterEach(()=>sinon.restore());
    it('validates commands before opening a world',async()=>{
        const open=sinon.spy(StarMadeDB,'open');
        const log=sinon.stub(console,'log');
        const err=sinon.stub(console,'error');
        assert.equal(await runCLI(['--version']),0);
        assert.match(log.lastCall.args[0],/^\d+\.\d+\.\d+/);
        assert.equal(await runCLI(['page','--help']),0);
        assert.match(log.lastCall.args[0],/cursor/);
        for(const args of ['explore . w invalid','entity . w 1 extra extra','binary . w FLEETS.COMMAND x',
            'page . w ENTITIES ID -1','select . w ENTITIES NAME;','describe . w UNKNOWN','tables . w --bad',
            'binary . w --hex 2','binary . w FLEETS.COMMAND 1 --wrong','schema explain FLEETS.NAME.extra','schema nonsense test','schema diff . w','select . w ENTITIES ID 0','explore . w --bad','explore . w ','schema diff . w BAD','doctor . w extra','tables . w extra','export . w ENTITIES ID,ID',
            'worlds . bogus','binary . w FLEETS.COMMAND 1 --paths=', 'binary . w FLEETS.COMMAND 1 --paths=a..b',
            'binary . w FLEETS.COMMAND 1 --paths='+'a'.repeat(257),'binary . w FLEETS.COMMAND 1 --paths='+'a,'.repeat(33),
            '--help extra','unknown --help','select . w ENTITIES ID 1001','binary . w FLEETS.COMMAND 1 bad']) {
            assert.equal(await runCLI(args.split(' ')),1,args);
        }
        assert.equal(open.callCount,0);
        assert.ok(err.called);
    });
    it('checks a disposable JDBC installation and lists worlds',async()=>{
        const world=await createTestWorld();
        const log=sinon.stub(console,'log');
        const path=[world.config.starmadeDir,world.config.worldName];
        try {
            assert.equal(await runCLI(['worlds',path[0]]),0);
            assert.deepEqual(JSON.parse(log.lastCall.args[0]),[path[1]]);
            const env={...process.env};
            try{
                process.env.JAVA_HOME='/test';
                assert.equal(await runCLI(['worlds',path[0],'--summary','--json']),0);
                const summary=JSON.parse(log.lastCall.args[0]).data;
                assert.deepEqual(summary.worlds,[path[1]]);
                assert.equal(summary.javaSource,'JAVA_HOME');
                assert.equal(summary.selected,summary.drivers.find((d:any)=>d.available).source);
                delete process.env.JAVA_HOME;
                delete process.env.HSQLDB_JAR;
                assert.equal(await runCLI(['worlds',path[0],'--summary']),0);
                assert.equal(JSON.parse(log.lastCall.args[0]).javaSource,'PATH');
            }finally{Object.assign(process.env,env);}
            assert.equal(await runCLI(['doctor',...path,'--deep']),0);
            const checks=JSON.parse(log.lastCall.args[0]);
            assert.ok(checks.some((c:any)=>c.name==='jdbc-probe'&&c.ok));
            assert.ok(checks.some((c:any)=>c.name==='driver-sha256'&&/^[a-f0-9]{64}$/.test(c.detail)));
            assert.equal(checks.find((c:any)=>c.name==='loaded-driver-sha256').detail,checks.find((c:any)=>c.name==='driver-sha256').detail);
            const open=sinon.stub(StarMadeDB,'open').rejects(Error('private-world'));
            assert.equal(await runCLI(['doctor',...path,'--deep']),1);
            assert.ok(!log.lastCall.args[0].includes('private-world'));
            open.restore();
            let probe=8;
            const acquire=sinon.stub(StarMadeDB,'open').resolves({
                close:async()=>{},queries:{getConnectionManager:()=>({
                    getConnection:async()=>({execute:async()=>({rows:[[probe]]})}),releaseConnection:async()=>{}
                })}
            } as any);
            assert.equal(await runCLI(['doctor',...path,'--deep']),1);
            probe=7;
            assert.equal(await runCLI(['doctor',...path,'--deep']),1);
            acquire.restore();
        } finally {await world.close();}
    });
    it('uses the SDK for live selections, pages and JSON lines',async()=>{
        const world=await createTestWorld();
        const log=sinon.stub(console,'log');
        const last=()=>JSON.parse(log.lastCall.args[0]);
        const path=[world.config.starmadeDir,world.config.worldName];
        const run=async(cmd:string,...args:string[])=>assert.equal(await runCLI([cmd,...path,...args]),0,cmd);
        try {
            await world.seedFleet();
            await run('tables','--json');
            assert.equal(last().version,1);
            assert.ok(last().data.includes('ENTITIES'));
            await run('describe','FLEETS');
            assert.equal(last().name,'FLEETS');
            await run('select','ENTITIES','ID,UID');
            assert.equal(last().length,2);
            await run('page','ENTITIES','ID','1');
            assert.equal(last().hasMore,true);
            await run('page','ENTITIES','ID','1',last().nextCursor);
            assert.equal(last().hasMore,false);
            log.resetHistory();
            await run('export','ENTITIES','ID','1');
            assert.equal(log.callCount,2);
            assert.equal(last().ID,'9007199254740993');
            await run('describe','SYSTEMS');
            assert.equal(last(),null);
            const field='FLEETS.COMMAND';
            await run('binary',field,'1','--metadata');
            assert.deepEqual(last(),{size:null});
            await run('binary',field,'1','--json');
            assert.equal(last().data.state,'null');
            await run('binary',field,'2','--json');
            assert.equal(last().data.state,'missing');
            await run('binary',field,'2','--hex');
            assert.equal(last(),null);
            await run('binary',field,'1','--hex');
            assert.deepEqual(last(),{hex:null});
            const command=FleetCommandObject.create(1n,'IDLE',[{kind:'string',value:'a'.repeat(300)}]).toBytes();
            await StarMadeDB.withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                await db.queries.executeParameterizedQuery('UPDATE FLEETS SET COMMAND = ? WHERE ID = ?',[command,1]);
            });
            await run('binary',field,'1','--hex','--json');
            assert.equal(last().data.hex,command.subarray(0,128).toString('hex'));
            assert.equal(last().data.omittedBytes,command.length-128);
            await run('binary',field,'1','--metadata');
            assert.equal(last().size,command.length);
            await run('binary',field,'1','--paths=commandType,fleetDbId,args,args.0.value,toString','--json');
            assert.deepEqual(last().data.paths,[
                {path:'commandType',state:'value',value:'IDLE'},{path:'fleetDbId',state:'value',value:'1'},
                {path:'args',state:'omitted'},{path:'args.0.value',state:'truncated',value:'a'.repeat(256),omitted:44},
                {path:'toString',state:'missing'}]);
            const open=sinon.stub(StarMadeDB,'open').resolves({close:async()=>{},
                readBinaryCell:async()=>({inspection:{ok:true,decoded:{a:null}}})} as any);
            await run('binary',field,'1','--paths=a');
            assert.deepEqual(last().paths,[{path:'a',state:'null'}]);
            open.restore();
        } finally {await world.close();}
    });
});
