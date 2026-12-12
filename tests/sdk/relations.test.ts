import assert from 'node:assert/strict';
import {createTestWorld, withDatabase} from '../../src/core/index.js';

describe('Projected relationships',function(){
    this.timeout(30000);
    it('paginates both directions, resolves account ambiguity and groups map results',async()=>{
        const world=await createTestWorld();
        try {
            await world.seedFleet();
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                const transactions=db.manager.getModule<any>('TransactionManager');
                const q=(sql:string)=>transactions.executeTransaction((tx:any)=>tx.execute(sql,[]));
                await q("INSERT INTO PLAYERS VALUES (999,'Fixture Player','X',0,0)");
                assert.equal((await db.playersNamed('Fixture Player')).length,2);
                assert.equal((await db.playersNamed('unknown')).length,0);
                assert.deepEqual(await db.sectorCounts([{x:0,y:0,z:0},{x:1,y:0,z:0},{x:0,y:0,z:0}]),['2','0','2']);
                await q('CREATE MEMORY TABLE PLAYER_MESSAGES(ID BIGINT PRIMARY KEY,SENDER VARCHAR(64),RECEIVER VARCHAR(64),TOPIC VARCHAR(64),MESSAGE VARCHAR(128),SENT BIGINT)');
                for(const [id,a,b] of [[1,'A','B'],[2,'B','A'],[3,'A','C']]) await db.queries.executeParameterizedQuery(
                    'INSERT INTO PLAYER_MESSAGES VALUES (?,?,?,?,?,?)',[id,a,b,'hello','text','9007199254740993']);
                const first=await db.conversation('A','B',{limit:1});
                assert.equal(first.rows[0].ID,'2');
                const next=await db.conversation('A','B',{limit:1,cursor:first.nextCursor});
                assert.equal(next.rows[0].ID,'1');
                assert.equal(next.hasMore,false);
                await q('CREATE MEMORY TABLE EFFECTS(ID BIGINT PRIMARY KEY,ENTITY_ID BIGINT,TYPE INTEGER)');
                await q('INSERT INTO EFFECTS VALUES (1,10,5),(2,10,5),(3,10,3)');
                assert.deepEqual(await db.effectCounts([10,99,10]),['3','0','3']);
                await q('CREATE MEMORY TABLE FTL(ID BIGINT PRIMARY KEY,FROM_X INT,FROM_Y INT,FROM_Z INT,TO_X INT,TO_Y INT,TO_Z INT,TYPE INT)');
                await q('INSERT INTO FTL VALUES (1,0,0,0,1,1,1,2),(2,2,2,2,0,0,0,3),(3,3,3,3,4,4,4,5)');
                const origin={x:0,y:0,z:0};
                assert.deepEqual((await db.routes([origin])).rows.map(r=>r.ID),['1','2']);
                await assert.rejects(()=>db.routes([]));
                await assert.rejects(()=>db.routes([{...origin,x:1.2}]));
                await q('CREATE MEMORY TABLE TRADE_NODES(ID BIGINT PRIMARY KEY,SEC_X INT,SEC_Y INT,SEC_Z INT,STATION_NAME VARCHAR(64),FACTION INT,VOLUME DOUBLE,CAPACITY DOUBLE)');
                assert.equal((await db.tradeNodes()).rows.length,0);
                await q('CREATE MEMORY TABLE SYSTEMS(ID BIGINT PRIMARY KEY,X INT,Y INT,Z INT,OWNER_UID VARCHAR(64),OWNER_FACTION INT,TYPE INT)');
                await q("INSERT INTO SYSTEMS VALUES (1,0,0,0,'NPC-3',1,0),(2,1,0,0,'pilot',2,1),(3,2,0,0,NULL,0,2),(4,3,0,0,'',0,0)");
                const stats=await db.trace(async()=>(await db.controller('SYSTEMS')).getSystemStatistics(),3);
                assert.equal(stats.queries,3);
                assert.deepEqual([stats.value.totalSystems,stats.value.ownedSystems,stats.value.npcOwnedSystems,stats.value.playerOwnedSystems],[4,2,1,1]);
                assert.equal((await db.territory()).rows.length,4);
                const params=db.manager.getModule<any>('parameterized-query');
                params.updateConfiguration({maxParametersPerQuery:2});
                await assert.rejects(()=>db.sectorCounts([origin]),/three/);
                await assert.rejects(()=>db.routes([{...origin,x:-2147483649}]));
                await assert.rejects(()=>db.routes([{...origin,x:2147483648}]));
                await assert.rejects(()=>db.routes(Array(13).fill(origin)));
            });
        } finally {await world.close();}
    });
});
