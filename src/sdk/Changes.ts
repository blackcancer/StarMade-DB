/** @fileoverview Opt-in, read-only HSQLDB journal subscription. */
import {lstat,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {resolve,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {ConfigurationError} from '../core/errors.js';
import {tableSchema,type TableName} from './Catalog.js';
import {Journal,type ChangeBatch} from './Journal.js';
export type {ChangeBatch,RowChange} from './Journal.js';

/** Local, trusted HSQLDB world with text logging enabled. */
export interface ChangeOptions {
    /** Root containing server-database. */
    starmadeDir:string;
    /** Single directory name. */
    worldName:string;
    /** Nonempty selection of SDK tables. */
    tables:readonly TableName[];
    /** Idle polling interval in milliseconds, default 250. */
    intervalMs?:number;
}

/** Lifecycle of a single serial subscription. */
export interface ChangeSubscription {
    /** Stop scheduling callbacks. Safe to call inside a callback or more than once. */
    close():void;
    /** Resolves after shutdown and rejects if a listener fails. */
    readonly done:Promise<void>;
}

/** Open only regular files in the trusted world. Never follow final symlinks or block on pipes. */
export async function regular(path:string){
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
        const stats=await file.stat({bigint:true});
        if(!stats.isFile()) throw new ConfigurationError('Expected regular HSQLDB file');
        return {file,stats};
    }catch(error){
        await file.close();
        throw error;
    }
}

/** Fixed-size reads avoid loading the existing log or buffering an unbounded backlog. */
async function bytes(file:Awaited<ReturnType<typeof open>>,start:number,count:number){
    const buffer=Buffer.alloc(count);
    const {bytesRead}=await file.read(buffer,0,count,start);
    return buffer.toString('latin1',0,bytesRead);
}

/** Keep only a cursor, a short continuity check and the current transaction between polls. */
class Cursor {
    /** Last observed file generation. */
    private generation='';
    /** First unread byte in the current log. */
    private offset=0;
    /** Last bytes before the cursor detect truncate-and-regrow. */
    private tail='';
    /** Decoder for the current checkpoint. */
    private journal!:Journal;
    /** Bind the observer to an index directory and immutable table selection. */
    constructor(private readonly root:string,private readonly tables:readonly TableName[]){}

    /** Attach at EOF on startup and after discontinuities. Never replay historical changes. */
    async poll(){
        const scriptPath=join(this.root,'.script');
        const script=await lstat(scriptPath,{bigint:true});
        const {file,stats}=await regular(join(this.root,'.log'));
        try{
            const generation=[stats.dev,stats.ino,script.ino,script.mtimeNs,script.size].join('/');
            const size=Number(stats.size);
            if(generation!==this.generation || size<this.offset ||
                await bytes(file,this.offset-this.tail.length,this.tail.length)!==this.tail){
                const checkpoint=await regular(scriptPath);
                try{
                    const ddl=await bytes(checkpoint.file,0,Math.min(Number(script.size),1048576));
                    const prefix=ddl.includes('CREATE CACHED TABLE PUBLIC.')?'':await bytes(file,0,Math.min(size,1048576));
                    this.tail=await bytes(file,Math.max(0,size-128),Math.min(size,128));
                    this.journal=new Journal(this.tables,ddl,size>0&&!/(?:^|\n)(?:COMMIT|ROLLBACK)\r?\n$/.test(this.tail),prefix);
                    this.offset=size;
                    this.generation=generation;
                    return [{type:'resync',reason:'reconnected',tables:this.tables}] as ChangeBatch[];
                }finally{await checkpoint.file.close();}
            }
            const chunk=await bytes(file,this.offset,Math.min(65536,size-this.offset));
            this.offset+=chunk.length;
            this.tail=(this.tail+chunk).slice(-128);
            return this.journal.feed(chunk);
        }finally{await file.close();}
    }
}

/** Subscribe at the current journal end. Await callbacks serially and report gaps before resuming. */
export async function watchChanges({starmadeDir,worldName,tables,intervalMs=250}:ChangeOptions,
    listener:(batch:ChangeBatch)=>void|Promise<void>):Promise<ChangeSubscription>{
    if(!starmadeDir||!/^[^/\\;\0]+$/.test(worldName)||worldName==='.'||worldName==='..'||
        !Array.isArray(tables)||!tables.length||!Number.isInteger(intervalMs)||intervalMs<10||
        intervalMs>60000||typeof listener!=='function') throw new ConfigurationError('Invalid change subscription');
    const selected=Object.freeze([...new Set(tables)]);
    for(const table of selected) tableSchema(table);
    const root=resolve(starmadeDir,'server-database',worldName,'index');
    let cursor=new Cursor(root,selected);
    await cursor.poll();
    return subscribe<ChangeBatch>(intervalMs,listener,()=>cursor.poll(),()=>{
        cursor=new Cursor(root,selected);
        return {type:'resync',reason:'gap',tables:selected};
    });
}

/** Server activity counter names, in wire order. */
const kinds=['playerSector','entityFaction','fleetCache','sectorUnload','worldSave'] as const;

/** Unconfirmed StarLoader activity, independent of persisted database changes. */
export type ServerSignal =
    | {type:'activity';counts:Partial<Record<typeof kinds[number],string>>}
    | {type:'resync';reason:'gap'|'reconnected'};

/** Read and validate a bounded, atomically replaced mod snapshot. */
async function snapshot(path:string){
    const {file}=await regular(path);
    try{
        const text=await bytes(file,0,256);
        if(!/^v1 [a-f0-9-]{36} \[\d{1,19}(?:, \d{1,19}){4}\]$/.test(text))
            throw new ConfigurationError('Invalid StarMade DB Signals snapshot');
        return {epoch:text.slice(3,39),values:text.slice(41,-1).split(', ').map(BigInt)};
    }finally{await file.close();}
}

/** Subscribe to the optional local mod. Establish a baseline before reporting counter deltas. */
export async function watchServerSignals(starmadeDir:string,listener:(event:ServerSignal)=>void|Promise<void>):Promise<ChangeSubscription>{
    const path=resolve(starmadeDir,'moddata','StarMadeDB','signals');
    let previous:Awaited<ReturnType<typeof snapshot>>|undefined=await snapshot(path);
    return subscribe<ServerSignal>(100,listener,async()=>{
        const current=await snapshot(path);
        const before=previous;
        previous=current;
        if(!before||before.epoch!==current.epoch||current.values.some((n,i)=>n<before.values[i]))
            return [{type:'resync',reason:'reconnected'}];
        const counts:Partial<Record<typeof kinds[number],string>>={};
        current.values.forEach((value,i)=>{
            const delta=value-before.values[i];
            if(delta) counts[kinds[i]]=String(delta);
        });
        return Object.keys(counts).length ? [{type:'activity',counts}] : [];
    },()=>{
        previous=undefined;
        return {type:'resync',reason:'gap'};
    });
}

/** Poll without overlapping callbacks. Signal one gap per uninterrupted IO outage. */
export function subscribe<T>(intervalMs:number,listener:(batch:T)=>void|Promise<void>,poll:()=>Promise<T[]>,gap:()=>T){
    const stop=new AbortController();
    const signal=stop.signal;
    const done=(async()=>{
        let disconnected=false;
        while(!signal.aborted){
            await delay(intervalMs,undefined,{signal}).catch(()=>undefined);
            if(signal.aborted) break;
            let batches:T[];
            try{
                batches=await poll();
                disconnected=false;
            }catch{
                if(disconnected) continue;
                disconnected=true;
                batches=[gap()];
            }
            for(const batch of batches){
                if(signal.aborted) break;
                await listener(batch);
            }
        }
    })();
    done.catch(()=>stop.abort());
    return {close:()=>stop.abort(),done};
}
