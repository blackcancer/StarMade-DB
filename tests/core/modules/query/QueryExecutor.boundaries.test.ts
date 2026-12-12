import {expect} from 'chai';
import {describe,it,afterEach} from 'mocha';
import sinon from 'sinon';
import {QueryExecutor} from '../../../../src/core/modules/query/QueryExecutor.js';
import {ModuleNotInitializedError,ConfigurationError} from '../../../../src/core/errors.js';

const result=(rows:any[][]=[])=>({columns:[],rows,executionTime:1});
async function rejected(fn:()=>Promise<any>, type:any=Error){let error:unknown;try{await fn();}catch(e){error=e;}expect(error).to.be.instanceOf(type);return error;}
function executor(){
    const q:any=new QueryExecutor(); q._initialized=true;
    q.logger=new Proxy({}, {get:()=>()=>{}});
    q.connectionManager={getConnection:async()=>({execute:async()=>result([[1],[2]])}),releaseConnection:async()=>{}};
    return q;
}

describe('Query executor boundaries',()=>{
    afterEach(()=>sinon.restore());
    it('requires initialized dependencies and exposes registered optional modules',async()=>{
        for(const dependency of [undefined,{isInitialized:false}]){
            const q=new QueryExecutor(); await rejected(()=>q.initialize({getModule:()=>dependency} as any)); await q.destroy();
        }
        const q=new QueryExecutor();
        await q.initialize({getModule:(name:string)=>name==='connection-manager'?{isInitialized:true}:undefined} as any);
        expect(q.getQueryValidator()).to.equal(null); expect(q.getParameterizedQuery()).to.equal(null);
        expect(q.eventNames()).to.deep.equal([]); await q.destroy();
    });
    it('rejects uninitialized batch, stream, positional and named queries',async()=>{
        const q=new QueryExecutor();
        await rejected(()=>q.executeQueries(['SELECT 1']),ModuleNotInitializedError);
        await rejected(()=>q.executeStreamingQuery('SELECT 1').next(),ModuleNotInitializedError);
        await rejected(()=>q.executeParameterizedQuery('SELECT ?',[]),ModuleNotInitializedError);
        await rejected(()=>q.executeNamedQuery('SELECT :x',{}),ModuleNotInitializedError);
    });
    it('rejects missing parameter modules and invalid streaming batch sizes',async()=>{
        const q=executor();
        await rejected(()=>q.executeParameterizedQuery('SELECT ?',[]),ConfigurationError);
        await rejected(()=>q.executeNamedQuery('SELECT :x',{}),ConfigurationError);
        for(const size of [0,-1,1.5,Infinity])await rejected(()=>q.executeStreamingQuery('SELECT 1',size).next(),ConfigurationError);
        q.connectionManager=null;
        await rejected(()=>q.getConnection()); await rejected(()=>q.releaseConnection({}));
        await q.destroy();
    });
    it('forwards positional and named parameters, deadlines, results and failures',async()=>{
        const q=executor();const calls:any[]=[];
        const execute=async(...args:any[])=>{calls.push(args);return result(args[0].startsWith('SELECT')?[[42]]:[]);};
        q.parameterizedQuery={execute,executeNamed:execute};
        for(const method of ['executeParameterizedQuery','executeNamedQuery']){
            const params=method==='executeNamedQuery'?{value:42}:[42];
            for(const sql of ['SELECT 42','UPDATE T SET X=42','SELECT '+ 'x'.repeat(120)]){
                const response=await q[method](sql,params,{timeoutMs:10});
                expect(response.rows).to.deep.equal(sql.startsWith('SELECT')?[[42]]:[]);
                expect(calls.at(-1)).to.deep.equal([sql,params,{timeoutMs:10}]);
            }
            const failure=new Error('database unavailable');
            q.parameterizedQuery[method==='executeNamedQuery'?'executeNamed':'execute']=async()=>{throw failure;};
            expect(await rejected(()=>q[method]('SELECT 42',params))).to.equal(failure);
        }
        await q.destroy();
    });
    it('invalidates cached reads around positional and named mutations',async()=>{
        const q=executor(); let value=1;
        q.connectionManager.getConnection=async()=>({execute:async()=>result([[value]])});
        q.parameterizedQuery={execute:async()=>{value++;return result();},executeNamed:async()=>{value++;return result();}};
        try{
            await q.executeQuery('SELECT X FROM T');
            await q.executeParameterizedQuery('UPDATE T SET X=?',[2]);
            expect((await q.executeQuery('SELECT X FROM T')).rows).to.deep.equal([[2]]);
            await q.executeNamedQuery('UPDATE T SET X=:x',{x:3});
            expect((await q.executeQuery('SELECT X FROM T')).rows).to.deep.equal([[3]]);
        }finally{await q.destroy();}
    });
    it('truncates oversized results and accepts empty results without caching',async()=>{
        const q=executor();
        expect((await q.executeQuery('SELECT X FROM T',{maxResultSize:1})).rows).to.deep.equal([[1]]);
        q.connectionManager.getConnection=async()=>({execute:async()=>result()});
        expect((await q.executeQuery('SELECT Y FROM T')).rows).to.deep.equal([]);
        expect(q.shouldCacheResult({})).to.equal(false); expect(q.estimateResultSize({})).to.equal(100);
        expect(q.estimateResultSize({rows:[{}]})).to.equal(1100);
        await q.destroy();
    });
    it('expires cache entries and evicts oldest entries down to the size target',async()=>{
        const q=executor();const clock=sinon.useFakeTimers();
        q.cacheResult('SELECT 1','expired',result([[1]]),10);
        await clock.tickAsync(11);expect(q.getCachedResult('SELECT 1','expired')).to.equal(null);
        q.config.maxCacheSize=2500;
        for(let i=0;i<3;i++){q.cacheResult('SELECT 1',String(i),result([[1]]),1000);await clock.tickAsync(1);}
        expect([...q.queryCache.keys()]).to.deep.equal(['2']);
        q.queryCache.set('stale',{timestamp:new Date(-10000),ttl:1});
        for(let i=0;i<1002;i++)q.queryTracking.set(String(i),{lastSeen:new Date(i)});
        q.performCleanup();expect(q.queryCache.has('stale')).to.equal(false);
        expect(q.queryTracking.size).to.equal(1000);expect(q.queryTracking.has('0')).to.equal(false);
        q.performCleanup();await q.destroy();
    });
    it('records security warnings and performance hints without skipping valid SQL',async()=>{
        const q=executor();
        q.queryValidator={validateQuery:async()=>({isValid:true,errors:[],securityIssues:['warning'],performanceHints:['index']})};
        expect((await q.executeQuery('SELECT 1')).rows).to.deep.equal([[1],[2]]);
        q.queryValidator={validateQuery:async()=>{throw 'validator offline';}};
        await rejected(()=>q.executeQuery('SELECT 1'));
        await q.destroy();
    });
    it('normalizes initialization failures and propagates destruction failures',async()=>{
        const q:any=new QueryExecutor();
        await rejected(()=>q.initialize({getModule:()=>{throw 'offline';}}));
        await q.destroy();
        const ready=executor();const failure=new Error('cache unavailable');
        const clear=sinon.stub(ready.queryCache,'clear').throws(failure);
        expect(await rejected(()=>ready.destroy())).to.equal(failure);
        clear.restore();await ready.destroy();
    });
    it('classifies read, mutation, DDL and unknown statements for statistics',()=>{
        const q=executor();
        for(const kind of ['SELECT','INSERT','UPDATE','DELETE','CREATE','DROP','ALTER'])expect(q.detectQueryType(' '+kind.toLowerCase()+' T')).to.equal(kind);
        expect(q.detectQueryType('CALL routine()')).to.equal('OTHER');
    });

    it('expires cached entries from the scheduled cleanup callback',async()=>{
        const clock=sinon.useFakeTimers();const q=executor();q.startCleanupInterval();q.cacheResult('SELECT 1','expired',result([[1]]),1);
        await clock.tickAsync(60000);expect(q.queryCache.size).to.equal(0);await q.destroy();
    });

});

describe('Strict cursor requests',()=>{
    it('reports fallback and rejects it on demand',async()=>{
        const q=executor();
        const run=sinon.stub().resolves(result([[1]]));
        q.connectionManager.getConnection=async()=>({execute:run});
        await rejected(()=>q.executeStreamingQuery('SELECT 1',1,{requireCursor:true}).next(),ConfigurationError);
        expect(run.called).to.equal(false);
        for await(const page of q.executeStreamingQuery('SELECT ?',1,{parameters:[1]})){
            expect(page.metadata.source).to.equal('materialized');
            expect(page.rows).to.deep.equal([[1]]);
        }
        expect(run.firstCall.args[1]).to.deep.equal([1]);
        await q.destroy();
    });
});

describe('Bounded cache and query history',()=>{
    it('uses recency, binary byte lengths, all rows and stable read policies',async()=>{
        const q=executor();
        expect(q.estimateResultSize(result([[new Int8Array([-1,0])],['abc']]))).to.equal(1008);
        expect(q.estimateResultSize(result([[new Map([['a','bc']])]]))).to.be.at.least(1006);
        for(const sql of ['SELECT RAND ( )','SELECT CURRENT_USER','SELECT NEXT VALUE FOR S','SELECT SESSION_ID()',
            'SELECT 1 FOR UPDATE','SELECT LOCALTIME','SELECT IDENTITY()','SELECT UUID ( )']) expect(q.canCacheQuery(sql),sql).to.equal(false);
        q.config.maxCacheSize=3000;
        for (const id of ['A','B']) q.cacheResult('SELECT 1',id,result([[1]]),10000);
        q.getCachedResult('SELECT 1','A');
        q.cacheResult('SELECT 1','C',result([[1]]),10000);
        expect([...q.queryCache.keys()]).to.deep.equal(['A','C']);
        q.cacheResult('SELECT 1','A',result([[1]]),10000);
        expect([...q.queryCache.keys()]).to.deep.equal(['C','A']);
        for(let i=0;i<1000;i++) q.queryTracking.set(String(i),{executionCount:1,totalTime:1,errorCount:0});
        q.updateQueryStats('SELECT 0','0',1,false);
        q.updateQueryStats('SELECT 1000','1000',1,false);
        expect(q.queryTracking.size).to.equal(1000);
        expect(q.queryTracking.has('1')).to.equal(false);
        expect(q.queryTracking.has('0')).to.equal(true);
        await q.destroy();
    });
});

describe('Stream lifecycle budgets',()=>{
    it('applies the same deadline to admission and consumer pauses',async()=>{
        const q=executor();
        for(const deadlineMs of [0,1.1,2147483648])await rejected(()=>q.executeStreamingQuery('SELECT 1',1,{deadlineMs}).next(),ConfigurationError);
        const controller=new AbortController();
        const iterator=q.executeStreamingQuery('SELECT 1',1,{deadlineMs:25,signal:controller.signal});
        expect((await iterator.next()).value.rows).to.deep.equal([[1]]);
        await new Promise(resolve=>setTimeout(resolve,35));
        const error:any=await rejected(()=>iterator.next(),DOMException);
        expect(error.name).to.equal('TimeoutError');
        let observed=false;
        q.connectionManager.getConnection=async({signal}:any)=>{
            await new Promise(resolve=>setTimeout(resolve,30));
            observed=signal.aborted;
            return {execute:async()=>result()};
        };
        await rejected(()=>q.executeStreamingQuery('SELECT 1',1,{deadlineMs:10}).next(),DOMException);
        expect(observed).to.equal(true);
        await q.destroy();
    });
});

describe('Conservative SQL result caching',()=>{
    it('isolates caller-approved functions and explains misses without values',async()=>{
        const q=executor();
        const sql="SELECT NORMALIZE_NAME('secret')";
        try{
            for(const text of ['SELECT CURRENT SCHEMA','SELECT NEXT /*a*/ VALUE FOR S','SELECT X --x','SELECT "Func"()','SELECT 1;SELECT 2','SELECT SESSION_USER'])
                expect(q.canCacheQuery(text,['SESSION_USER'])).to.equal(false);
            for(let i=0;i<2;i++)expect((await q.executeQuery(sql,{cacheFunctions:['NORMALIZE_NAME']})).metadata.fromCache).to.equal(i===1);
            expect((await q.executeQuery(sql)).metadata.fromCache).to.equal(false);
            expect(q.cacheDecisions()).to.include({hits:1,misses:1,admitted:1,bypasses:1,resident:1});
            expect(JSON.stringify(q.cacheDecisions())).not.to.include('secret');
            q.clearCache();
            expect(q.cacheDecisions()).to.include({invalidations:1,resident:0,bytes:0});
        }finally{await q.destroy();}
    });
});

it('rejects a synchronously delayed page before the event loop delivers the timer',async()=>{
    const q=executor();
    q.connectionManager.getConnection=async()=>({async *stream(){
        const end=performance.now()+12;
        while(performance.now()<end){ /* simulate blocking row conversion */ }
        yield result();
    }});
    const error:any=await rejected(()=>q.executeStreamingQuery('SELECT 1',1,{deadlineMs:5}).next(),DOMException);
    expect(error.name).to.equal('TimeoutError');
    await q.destroy();
});

it('retains a cursor failure when the stream is still within its deadline',async()=>{
    const q=executor();
    const failure=new ConfigurationError('mapping');
    q.connectionManager.getConnection=async()=>({async *stream(){throw failure;}});
    const cause=await rejected(()=>q.executeStreamingQuery('SELECT 1',1,{deadlineMs:5000}).next(),ConfigurationError);
    expect(cause).to.equal(failure);
    await q.destroy();
});
