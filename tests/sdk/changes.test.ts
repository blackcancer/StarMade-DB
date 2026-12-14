import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, appendFile, rm, rename, symlink, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {Journal} from '../../src/sdk/Journal.js';
import {watchServerSignals,watchChanges, type ChangeBatch, type ChangeSubscription} from '../../src/sdk/index.js';

describe('External HSQLDB changes',function(){
    this.timeout(30000);
    let starmadeDir:string,root:string,log:string,subscription:ChangeSubscription;
    const batches:ChangeBatch[]=[];
    const options=()=>({starmadeDir,worldName:'test',tables:['ENTITIES','VISIBILITY'] as const,intervalMs:20});
    const start=async()=>{subscription=await watchChanges(options(),batch=>{batches.push(batch);});};
    async function next(){
        for(let i=0;i<250&&!batches.length;i++)await delay(20);
        assert.ok(batches.length,'missing notification');
        return batches.shift()!;
    }
    beforeEach(async()=>{
        batches.length=0;
        starmadeDir=await mkdtemp(join(tmpdir(),'sdk-changes-'));
        root=join(starmadeDir,'server-database','test','index');
        await mkdir(root,{recursive:true});
        log=join(root,'.log');
    });
    afterEach(async()=>{
        subscription?.close();
        await rm(starmadeDir,{force:true,recursive:true});
    });
    it('observes only committed keys from a separate JVM and survives checkpoint',async()=>{
        const file=join(starmadeDir,'Writer.java');
        await writeFile(file,`
import java.sql.*;
class Writer {
    public static void main(String[] args) throws Exception {
        try(Connection c=DriverManager.getConnection("jdbc:hsqldb:file:"+args[0]+"/;shutdown=true","SA","");
            Statement s=c.createStatement()){
            s.execute("SET FILES WRITE DELAY FALSE");
            s.execute("CREATE CACHED TABLE ENTITIES(UID VARCHAR(128),X INTEGER,ID BIGINT PRIMARY KEY)");
            s.execute("CREATE MEMORY TABLE PLAYERS(ID INTEGER PRIMARY KEY)");
            s.execute("CHECKPOINT");
            c.setAutoCommit(false);
            System.out.println("ready");
            java.util.Scanner input=new java.util.Scanner(System.in);
            while(input.hasNextLine()){
                s.execute(input.nextLine());
                System.out.println("done");
            }
        }
    }
}`);
        const child=spawn(join(process.env.JAVA_HOME!,'bin','java'),['-cp',process.env.HSQLDB_JAR!,file,root],{stdio:['pipe','pipe','inherit']});
        const exited=once(child,'exit');
        const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
        async function run(sql:string){
            child.stdin.write(sql+'\n');
            assert.equal((await lines.next()).value,'done');
        }
        try{
            assert.equal((await lines.next()).value,'ready');
            await start();
            const id='9007199254740993';
            const insert="INSERT INTO ENTITIES VALUES('ship, O''Brien',1,"+id+")";
            await run(insert);
            await delay(80);
            await run('ROLLBACK');
            await run('INSERT INTO PLAYERS VALUES(1)');
            await run('COMMIT');
            await delay(80);
            assert.deepEqual(batches,[]);
            await run(insert);
            await delay(80);
            assert.deepEqual(batches,[]);
            const observed=(async()=>{
                while(!(await readFile(log,'utf8')).includes(id)) await delay(1);
                return performance.now();
            })();
            const before=performance.now();
            await run('COMMIT');
            for(const type of ['insert','update','delete']){
                if(type!=='insert'){
                    await run(type==='update'?'UPDATE ENTITIES SET X=42':'DELETE FROM ENTITIES');
                    await run('COMMIT');
                }
                assert.deepEqual(await next(),{type:'commit',changes:[{table:'ENTITIES',type,key:{ID:id}}]});
                if(type==='insert'){
                    const notified=performance.now();
                    console.log('commit request / journal observation to delivery check (ms)',Math.round(notified-before),Math.round(notified-await observed));
                }
            }
            await run('CHECKPOINT');
            assert.equal((await next()).type,'resync');
            await delay(100);
            assert.ok(batches.splice(0).every(b=>b.type==='resync'));
            await run(insert);
            await run('COMMIT');
            assert.equal((await next()).type,'commit');
            subscription.close();
            await subscription.done;
            await run('DELETE FROM ENTITIES');
            await run('COMMIT');
            await delay(80);
            assert.deepEqual(batches,[]);
        }finally{child.stdin.end();await exited;}
    });
    const ddl='CREATE CACHED TABLE PUBLIC.ENTITIES(UID VARCHAR(128),POS DOUBLE ARRAY[3],ID BIGINT PRIMARY KEY)\n'+
        'CREATE MEMORY TABLE PUBLIC.VISIBILITY(ID BIGINT,X INTEGER,Y INTEGER,Z INTEGER,TIMESTAMP BIGINT,PRIMARY KEY(ID,X,Y,Z))\n';
    const row="INSERT INTO ENTITIES VALUES('ship, O''Brien',ARRAY[1,2,3],42)\n";
    const transaction=row+'COMMIT\n';
    async function init(initial=''){
        await writeFile(join(root,'.script'),ddl);
        await writeFile(log,initial);
    }
    const creation='CREATE CACHED TABLE ENTITIES(UID VARCHAR(128),POS DOUBLE ARRAY[3],ID BIGINT,primary key(ID))';
    it('recovers fresh PUBLIC layouts without replaying prior transactions',async()=>{
        await init(['/*C1*/SET SCHEMA SYSTEM_LOBS','COMMIT','/*C2*/SET SCHEMA PUBLIC',
            'SET FILES NIO SIZE 256',creation,'create index uidIndex on ENTITIES(UID)',
            'ALTER TABLE ENTITIES ADD CONSTRAINT FKC FOREIGN KEY(ID) REFERENCES PLAYERS(ID)',
            'COMMIT'].join('\r\n')+'\r\n'+transaction);
        await writeFile(join(root,'.script'),'SET DATABASE DEFAULT INITIAL SCHEMA PUBLIC\n');
        await start();
        await appendFile(log,transaction.replace('42','43'));
        assert.deepEqual(await next(),{type:'commit',changes:[{table:'ENTITIES',type:'insert',key:{ID:'43'}}]});
    });
    for(const prefix of ['SET SCHEMA PRIVATE','SET SCHEMA PUBLIC\nDROP TABLE ENTITIES',
        'SET SCHEMA PUBLIC\n'+creation]) it('rejects ambiguous bootstrap '+prefix,async()=>{
        await init(prefix+'\n'+creation+'\nCOMMIT\n');
        await writeFile(join(root,'.script'),'');
        await start();
        await appendFile(log,transaction);
        assert.equal((await next()).type,'resync');
    });
    it('validates the subscription and rejects unsafe files',async()=>{
        for(const invalid of [{starmadeDir:''},{worldName:'../test'},{worldName:'.'},{worldName:'..'},
            {tables:[]},{tables:null},{intervalMs:10.1},{intervalMs:0},{intervalMs:60001}]){
            await assert.rejects(watchChanges({...options(),...invalid} as any,()=>{}),/Invalid change/);
        }
        await assert.rejects(watchChanges({...options(),tables:['NOPE' as any]},()=>{}),/Unknown StarMade/);
        await assert.rejects(watchChanges(options(),null as any),/Invalid change/);
        await assert.rejects(start(),/ENOENT/);
        await init();
        await rm(log);
        await symlink('.script',log);
        await assert.rejects(start());
        await rm(log);
        await mkdir(log);
        await assert.rejects(start(),/regular HSQLDB/);
    });
    it('tracks split lines, numeric keys, composite deletes, net effects and selection',async()=>{
        await init(transaction);
        await start();
        await appendFile(log,'/*C3*/SET SCHEMA SYSTEM_LOBS\n'+transaction+'/*C4*/SET SCHEMA PUBLIC\n'+
            row+'ROLLBACK\n'+row+'DELETE FROM ENTITIES WHERE ID=42\nCOMMIT\n'+row+'COMM');
        await delay(80);
        assert.deepEqual(batches,[]);
        await appendFile(log,'IT\r\nINSERT INTO VISIBILITY VALUES(1,-2,3,4,0)\nCOMMIT\n'+
            'DELETE FROM VISIBILITY WHERE ID=1 AND X=-2 AND Y=3 AND Z=4\nCOMMIT\n');
        assert.deepEqual(await next(),{type:'commit',changes:[{table:'ENTITIES',type:'insert',key:{ID:'42'}}]});
        for(const type of ['insert','delete']){
            assert.deepEqual(await next(),{type:'commit',changes:[{table:'VISIBILITY',type,key:{ID:'1',X:'-2',Y:'3',Z:'4'}}]});
        }
    });
    it('signals gaps once, reattaches at EOF and detects replaced or rewritten logs',async()=>{
        await init(transaction);
        await start();
        await rename(log,log+'.old');
        assert.deepEqual(await next(),{type:'resync',reason:'gap',tables:options().tables});
        await delay(90);
        assert.deepEqual(batches,[]);
        await writeFile(log,transaction);
        assert.equal((await next() as any).reason,'reconnected');
        await writeFile(log,'');
        assert.equal((await next()).type,'resync');
        await appendFile(log,transaction);
        assert.equal((await next()).type,'commit');
        await writeFile(log,transaction.replace('42','43')+transaction);
        assert.equal((await next()).type,'resync');
        await rename(log+'.old',log);
        assert.equal((await next()).type,'resync');
        await appendFile(log,transaction);
        assert.equal((await next()).type,'commit');
    });
    it('resyncs instead of guessing at partial or unsupported transactions',async()=>{
        await init(row);
        await start();
        await appendFile(log,'COMMIT\n'+row+'/*C9*/COMMIT\nDELETE FROM ENTITIES WHERE UID=4\nCOMMIT\n'+
            'INSERT INTO ENTITIES VALUES(0,0,NULL)\nCOMMIT\nUPDATE ENTITIES SET X=12\nCOMMIT\n');
        for(let i=0;i<5;i++)assert.equal((await next() as any).reason,'unsupported');
        // Publish one checkpoint generation so polling cannot observe intermediate metadata.
        await writeFile(join(root,'.script.new'),'');
        await rename(join(root,'.script.new'),join(root,'.script'));
        assert.deepEqual(await next(),{type:'resync',reason:'reconnected',tables:options().tables});
        await appendFile(log,transaction);
        assert.equal((await next() as any).reason,'unsupported');
    });
    it('serializes consumers, closes mid-batch and reports listener failures',async()=>{
        await init();
        subscription=await watchChanges(options(),async event=>{
            batches.push(event);
            await delay(60);
            subscription.close();
        });
        await appendFile(log,transaction+transaction);
        await subscription.done;
        assert.equal(batches.length,1);
        subscription=await watchChanges({...options(),intervalMs:undefined},()=>{throw Error('listener failure');});
        await appendFile(log,transaction);
        await assert.rejects(subscription.done,/listener failure/);
        assert.equal(await readFile(log,'utf8'),transaction.repeat(3));
    });

    it('bounds unfinished lines and large transactions and recovers at commit',()=>{
        const journal=new Journal(['ENTITIES'],ddl,false);
        assert.deepEqual(journal.feed('x'.repeat(1048577)),[]);
        assert.equal(journal.feed('\nCOMMIT\n')[0].type,'resync');
        for(const text of ["'bad,1,42", "ARRAY[1,2,42", "1,2,42,4"]){
            assert.equal(journal.feed('INSERT INTO ENTITIES VALUES('+text+')\nCOMMIT\n')[0].type,'resync');
        }
        const large=Array.from({length:4097},(_,i)=>'DELETE FROM ENTITIES WHERE ID='+i+'\n').join('');
        assert.equal(journal.feed(large+'COMMIT\n')[0].type,'resync');
        assert.equal(journal.feed(transaction)[0].type,'commit');
    });
    it('keeps optional server hints separate and resets the baseline on restart',async()=>{
        const dir=join(starmadeDir,'moddata','StarMadeDB');
        const file=join(dir,'signals');
        await mkdir(dir,{recursive:true});
        await writeFile(file,'invalid');
        await assert.rejects(watchServerSignals(starmadeDir,()=>{}),/Invalid StarMade/);
        async function publish(count:string,epoch='a'){
            await writeFile(file+'.tmp','v1 '+epoch.repeat(36)+' ['+count+', 0, 0, 0, 0]');
            await rename(file+'.tmp',file);
        }
        await publish('1');
        const events:any[]=[];
        subscription=await watchServerSignals(starmadeDir,e=>{events.push(e);});
        async function event(){
            for(let i=0;i<100&&!events.length;i++)await delay(20);
            return events.shift();
        }
        await delay(175);
        assert.deepEqual(events,[]);
        await publish('9007199254740994');
        assert.deepEqual(await event(),{type:'activity',counts:{playerSector:'9007199254740993'}});
        await publish('0');
        assert.equal((await event()).reason,'reconnected');
        await publish('1','b');
        assert.equal((await event()).reason,'reconnected');
        await rm(file);
        assert.equal((await event()).reason,'gap');
        await publish('3');
        assert.equal((await event()).reason,'reconnected');
    });
});
