/** Disposable single-session experiment. Never share statement objects across concurrent requests. */
import assert from 'node:assert/strict';
import {createTestWorld, withDatabase} from '../dist/core/index.js';
import {decoderProvenance} from '../scripts/decoder-provenance.mjs';

const decoder=decoderProvenance(process.cwd());
const world=await createTestWorld();
try {
    await world.seedFleet();
    await withDatabase({...world.config,connection:{readOnly:false,maxConcurrentConnections:2}},async db=>{
        const pool=db.queries.getConnectionManager();
        const lease=await pool.getConnection();
        const session=lease.conn;
        const before=await lease.getSessionState();
        const sql='SELECT ID,UID FROM ENTITIES WHERE ID=?';
        /** A capacity-one cache scoped to one exclusive lease, with no DDL or reconnect allowed. */
        async function run(reuse,layout,count){
            let prepares=0,metadataCalls=0,handle,columns;
            const start=performance.now();
            try {
                for(let i=0;i<count;i++){
                    if(!handle){
                        handle=await session.prepareStatement(sql);
                        prepares++;
                    } else {
                        await handle.clearParameters();
                        handle.ps.clearBatchSync();
                    }
                    const key=i%2?'9007199254740993':'10';
                    await handle.setString(1,key);
                    handle.ps.setQueryTimeoutSync(5);
                    handle.ps.setMaxRowsSync(1);
                    const result=await handle.executeQuery();
                    try {
                        if(!columns||!layout){
                            columns=result.getMetaData().getAllColumnMeta();
                            metadataCalls++;
                        }
                        assert.equal(result.next(),true);
                        const row=result.fetchResult(columns);
                        assert.equal(String(row.ID),key);
                        assert.equal(row.UID,i%2?'fixture-escort':'fixture-flagship');
                        assert.equal(result.next(),false);
                    } finally {result.resultSet.closeSync();}
                    if(!reuse){await handle.ps.closePromise();handle=undefined;}
                }
            } finally {if(handle) await handle.ps.closePromise();}
            return {ms:performance.now()-start,prepares,metadataCalls};
        }
        /** A lease-local slot. A reconnect or a DDL boundary discards both cached objects. */
        async function boundaries(){
            let slot,busy=false,closed=0;
            async function discard(){
                if(slot){
                    const old=slot;
                    slot=undefined;
                    await old.handle.ps.closePromise();
                    assert.ok(old.handle.ps.isClosedSync());
                    closed++;
                }
            }
            async function checkout(conn,shape,epoch){
                assert.ok(!busy,'already checked out');
                if(slot&&(slot.conn!==conn||slot.shape!==shape||slot.epoch!==epoch))await discard();
                if(!slot)slot={conn,shape,epoch,handle:await conn.prepareStatement(shape)};
                busy=true;
                return slot;
            }
            async function read(conn,alias,epoch){
                const item=await checkout(conn,'SELECT V AS '+alias+' FROM HANDLE_TEST',epoch);
                try{
                    await assert.rejects(checkout(conn,item.shape,epoch),/already checked out/);
                    const result=await item.handle.executeQuery();
                    try{
                        item.layout??=result.getMetaData().getAllColumnMeta();
                        assert.ok(result.next());
                        const row=result.fetchResult(item.layout);
                        assert.equal(String(row[alias]),'7');
                        return item.layout;
                    }finally{result.resultSet.closeSync();}
                }finally{busy=false;}
            }
            await lease.execute('CREATE TABLE HANDLE_TEST(V INTEGER)');
            await lease.execute('INSERT INTO HANDLE_TEST VALUES(7)');
            try{
                const a=await read(session,'A',0);
                assert.equal(await read(session,'A',0),a);
                const b=await read(session,'B',0);
                assert.notEqual(a,b);
                await discard();
                await lease.execute('ALTER TABLE HANDLE_TEST ALTER COLUMN V SET DATA TYPE BIGINT');
                const c=await read(session,'B',1);
                assert.notEqual(b[0].type.name,c[0].type.name);
                const second=await pool.getConnection();
                try{
                    assert.notEqual(session,second.conn);
                    assert.notEqual(await read(second.conn,'B',1),c);
                    await discard();
                }finally{await pool.releaseConnection(second);}
                assert.equal(closed,4);
            }finally{await discard();}
        }
        try {
            await boundaries();
            const modes=[[false,false],[true,false],[true,true]];
            for(const pair of modes) await run(...pair,10);
            const samples=[];
            for(let i=0;i<5;i++){
                for(const [reuse,layout] of modes.reverse()){
                    const result=await run(reuse,layout,250);
                    assert.equal(result.prepares,reuse?1:250);
                    assert.equal(result.metadataCalls,layout?1:250);
                    samples.push({reuse,layout,...result});
                }
            }
            assert.deepEqual(await lease.getSessionState(),before);
            console.log(JSON.stringify({decoder,samples}));
        } finally {await pool.releaseConnection(lease);}
    });
} finally {await world.close();}
process.stdout.write('',()=>process.exit(0));
