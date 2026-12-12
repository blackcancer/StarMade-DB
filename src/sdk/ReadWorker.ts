/** @fileoverview Serial read-only JDBC child pinned to a trusted offline world. */
import {fork,type ChildProcess} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createReadStream} from 'node:fs';
import fs,{lstat,mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {SelectOptions,StarMadeDB} from './StarMadeDB.js';
import type {TableName,TableColumn} from './Catalog.js';
import type {TableRows} from './TableRows.js';
import type {RowId} from '../core/RowId.js';

/** Bounded lifetime and admission settings for a trusted offline snapshot. */
export interface WorkerOptions {
    /** Directory containing server-database. */
    starmadeDir:string;
    /** Single directory name. */
    worldName:string;
    /** Maximum admitted tasks including the running task. */
    capacity?:number;
    /** Expire the idle child after this interval. */
    idleMs?:number;
    /** Total deadline including queue time. */
    timeoutMs?:number;
}

/** Hash every directory entry and stream file contents with length framing. */
async function revision(root:string){
    const hash=createHash('sha256');
    async function visit(path:string,name:string){
        const stat=await lstat(path);
        if(stat.isDirectory()){
            hash.update(JSON.stringify(['dir',name]));
            for(const item of (await readdir(path)).sort())await visit(join(path,item),name+'/'+item);
        }else{
            if(!stat.isFile()||name.endsWith('.lck'))throw new Error('Expected an unlocked offline world without links');
            hash.update(JSON.stringify(['file',name,stat.size]));
            for await(const bytes of createReadStream(path))hash.update(bytes);
        }
    }
    await visit(root,'');
    return hash.digest('hex');
}

/** One child and one private copy per active generation. */
class Session {
    /** Private child state, released together after exit. */
    private live?:{child:ChildProcess;ended:AbortController;dispose:()=>Promise<void>};
    /** Lifetime count including replacements. */
    starts=0;
    /** Whether the session still owns a child. */
    get running(){return Boolean(this.live);}
    /** Stop and disconnect the child before removing its private database. */
    async stop(){
        const live=this.live;
        this.live=undefined;
        await live?.dispose();
    }
    /** Verify the offline source around each read and the private copy before launch. */
    async request(root:string,digest:string,task:unknown,signal:AbortSignal){
        if(await revision(root)!==digest)throw new Error('Snapshot changed');
        if(!this.live){
            const dir=await mkdtemp(join(tmpdir(),'starmade-read-'));
            try{
                const target=join(dir,'server-database','snapshot');
                await fs.cp(root,target,{recursive:true});
                if(await revision(target)!==digest)throw new Error('Snapshot changed during copy');
                signal.throwIfAborted();
                const child=fork(new URL('../../scripts/read-worker.mjs',import.meta.url),[dir],{
                    execArgv:[],serialization:'advanced',stdio:['ignore','ignore','ignore','ipc']
                });
                const ended=new AbortController();
                const exit=new Promise<void>(done=>{
                    child.once('error',done.bind(null,undefined));
                    child.once('disconnect',()=>{
                        ended.abort(new Error('Read worker exited'));
                        done();
                    });
                });
                child.on('error',error=>ended.abort(error));
                this.starts++;
                this.live={child,dispose:async()=>{
                    child.kill('SIGKILL');
                    await exit;
                    child.unref();
                    await rm(dir,{recursive:true,force:true});
                },ended};
                await once(child,'message',{signal:AbortSignal.any([signal,ended.signal])});
            }catch(error){
                await this.stop();
                await rm(dir,{recursive:true,force:true});
                throw error;
            }
        }
        const {child,ended}=this.live;
        const wait=AbortSignal.any([signal,ended.signal]);
        wait.throwIfAborted();
        child.send({task});
        const [response]=await once(child,'message',{signal:wait});
        if(response.failed)throw new Error('Read worker rejected request');
        if(await revision(root)!==digest)throw new Error('Snapshot changed during read');
        return response.value;
    }
}

/** Start a lazy read worker. Close it before discarding the handle. */
export async function createReadWorker({starmadeDir,worldName,capacity=16,idleMs=30000,timeoutMs=30000}:WorkerOptions){
    if(!/^[^/\\;\0]+$/.test(worldName)||worldName==='.'||worldName==='..'||
        ![capacity,idleMs,timeoutMs].every(n=>Number.isSafeInteger(n)&&n>0&&n<=2147483647))
        throw new RangeError('Invalid read worker configuration');
    const root=resolve(starmadeDir,'server-database',worldName);
    const digest=await revision(root);
    const session=new Session();
    const closed=new AbortController();
    let pending=0,completed=0;
    let tail=Promise.resolve();
    let idle:NodeJS.Timeout;
    async function run<T>(task:unknown,signal?:AbortSignal):Promise<T>{
        closed.signal.throwIfAborted();
        if(pending>=capacity)throw new Error('Read worker queue full');
        const input=structuredClone(task);
        const deadline=AbortSignal.timeout(timeoutMs);
        const cancel=AbortSignal.any(signal?[signal,deadline,closed.signal]:[deadline,closed.signal]);
        cancel.throwIfAborted();
        clearTimeout(idle);
        pending++;
        const result=tail.then(async()=>{
            cancel.throwIfAborted();
            try{
                const value=await session.request(root,digest,input,cancel);
                cancel.throwIfAborted();
                completed++;
                return value;
            }catch(error){
                await session.stop();
                throw error;
            }
        });
        tail=result.then(()=>{},()=>{}).then(()=>{
            pending--;
            if(!pending&&!closed.signal.aborted)idle=setTimeout(()=>{tail=session.stop();},idleMs);
        });
        return new Promise<T>((accept,reject)=>{
            const abort=()=>reject(cancel.reason);
            cancel.addEventListener('abort',abort,{once:true});
            result.finally(()=>cancel.removeEventListener('abort',abort)).then(accept,reject);
        });
    }
    return {
        /** Stable SHA-256 revision of the original directory. */
        revision:digest,
        /** Counters without world names or queries. */
        stats(){return {pending,completed,starts:session.starts,running:session.running};},
        /** Read a typed projection using the SDK query validator. */
        select<T extends TableName,C extends TableColumn<T>>(table:T,columns:readonly C[],options:SelectOptions<T>={},signal?:AbortSignal){
            return run<Array<Pick<TableRows[T],C>>>(['select',table,columns,options],signal);
        },
        /** Read a bounded fleet roster. */
        fleetRoster(id:RowId,limit=100,signal?:AbortSignal){
            return run<Awaited<ReturnType<StarMadeDB['fleetRoster']>>>(['fleetRoster',id,limit],signal);
        },
        /** Cancel all admitted work, disconnect the child and discard its database copy. */
        async close(){
            closed.abort(new Error('Read worker closed'));
            clearTimeout(idle);
            await tail;
            await session.stop();
        }
    };
}
