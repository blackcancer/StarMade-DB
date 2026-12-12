/** Compare the real Java bridge on a fixed statement and non-sensitive bytes. */
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {createTestWorld, withDatabase} from '../dist/core/index.js';

const java=createRequire(import.meta.url)('java');
const classes=mkdtempSync(join(tmpdir(),'sdk-probe-'));
/** Compare equivalent operations after warm-up and retain raw samples. */
async function compare(name,repeats,base,candidate){
    const modes=[base,candidate];
    for(let i=-1;i<7;i++){
        for(const operation of modes.reverse()){
            const start=performance.now();
            for(let j=0;j<repeats;j++)await operation(j);
            if(i>=0)console.log(JSON.stringify({name,candidate:operation===candidate,repeats,
                ms:performance.now()-start,peakKiB:process.resourceUsage().maxRSS}));
        }
    }
}
try {
    execFileSync('java',['scripts/CompileJdbcRows.java','-d',classes,'scripts/CompileJdbcRows.java']);
    java.classpath.push(classes);
    const world=await createTestWorld();
    try{
        const call=(method,...args)=>java.callStaticMethodPromise('CompileJdbcRows$JdbcProbe',method,...args);
        const expected=Buffer.alloc(65536);
        for(let i=0;i<expected.length;i++)expected[i]=i;
        const held=Buffer.from(await call('direct'));
        await compare('64 KiB payload',8,
            async()=>assert.deepEqual(Buffer.from(await call('encoded'),'base64'),expected),
            async()=>assert.deepEqual(Buffer.from(await call('direct')),expected));
        assert.deepEqual(held,expected);
        await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
            const pool=db.queries.getConnectionManager();
            const lease=await pool.getConnection();
            try{
                const session=lease.conn;
                const sql='VALUES(CAST(? AS BIGINT),CAST(? AS VARBINARY(8)),CAST(? AS VARCHAR(16)))';
                const short=await session.prepareStatement('VALUES(CAST(? AS BIGINT))');
                try{
                    await short.setString(1,'42');
                    await assert.rejects(async()=>short.setString(2,'00'));
                    await assert.rejects(async()=>call('bind',short.ps,'42','00',null),/Parameter 2/);
                }finally{await short.ps.closePromise();}
                let groupedCalls=0,individualCalls=0;
                const handle=await session.prepareStatement(sql);
                /** Verify positional binding, exact decimal IDs, signed bytes and SQL null. */
                async function bind(grouped,i){
                    const args=[i%2?'9007199254740993':'-3','0080FF',i%2?null:'sample'];
                    if(grouped){groupedCalls++;await call('bind',handle.ps,...args);}
                    else for(const [index,value] of args.entries()){individualCalls++;await handle.setString(index+1,value);}
                    const result=await handle.executeQuery();
                    try{
                        const rs=result.resultSet;
                        assert.ok(rs.nextSync());
                        assert.equal(rs.getStringSync(1),args[0]);
                        assert.deepEqual(Buffer.from(rs.getBytesSync(2)),Buffer.from(args[1],'hex'));
                        assert.equal(rs.getStringSync(3),args[2]);
                    }finally{result.resultSet.closeSync();}
                }
                try{await compare('bind three values',40,i=>bind(false,i),i=>bind(true,i));}
                finally{await handle.ps.closePromise();}
                assert.equal(groupedCalls,320);
                assert.equal(individualCalls,960);
                for(const width of [5,10,25,50,100]){
                    const columns=Array.from({length:width},(_,i)=>'C'+i);
                    const table='BIND'+width;
                    await lease.execute('CREATE TABLE '+table+'('+columns.map(c=>c+' VARCHAR(32)').join(',')+')');
                    const insert='INSERT INTO '+table+' VALUES('+columns.map(()=>'?').join(',')+')';
                    const sets=Array.from({length:20},(_,i)=>columns.map((c,j)=>j===i%width?null:c+'é-'+i));
                    /** Include statement setup and binding, checking all stored rows outside the timer. */
                    async function batch(group){
                        const counts=await lease.executeWriteBatch(insert,sets,group);
                        assert.deepEqual(Array.from(counts),sets.map(()=>1));
                    }
                    await compare('batch '+width,1,()=>batch(false),()=>batch(true));
                    const actual=(await lease.execute('SELECT * FROM '+table)).rows;
                    assert.deepEqual(actual,Array.from({length:16},()=>sets).flat());
                }
                await lease.execute('CREATE TABLE PROBE_WRITE(ID INTEGER PRIMARY KEY)');
                await lease.execute('INSERT INTO PROBE_WRITE VALUES(1)');
                const duplicate='INSERT INTO PROBE_WRITE VALUES(1)';
                await assert.rejects(()=>lease.execute(duplicate));
                const rejected=await session.prepareStatement(duplicate);
                try{await assert.rejects(()=>rejected.ps.executeUpdatePromise(),/constraint/i);}
                finally{await rejected.ps.closePromise();}
                await lease.execute('INSERT INTO CUSTOM_EXTENSION VALUES(0)');
                const update='UPDATE CUSTOM_EXTENSION SET ID=ID+1';
                await compare('update only',30,async()=>{
                    assert.equal((await lease.execute(update)).rowsAffected,1);
                },async()=>{
                    const statement=await session.prepareStatement(update);
                    try{
                        statement.ps.setQueryTimeoutSync(5);
                        assert.equal(await statement.ps.executeUpdatePromise(),1);
                    }finally{await statement.ps.closePromise();}
                });
                assert.equal((await lease.execute('SELECT ID FROM CUSTOM_EXTENSION')).rows[0][0],480);
            }finally{await pool.releaseConnection(lease);}
        });
    }finally{await world.close();}
}finally{rmSync(classes,{recursive:true,force:true});}
process.stdout.write('',()=>process.exit(0));
