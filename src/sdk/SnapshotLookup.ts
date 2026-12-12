/** @fileoverview Explicit, bounded memoization for immutable worlds. */
import { rowId, type RowId } from '../core/RowId.js';
import { ConfigurationError } from '../core/errors.js';

/** Stop waiting independently of other callers sharing the same load. */
async function waitFor<T>(task:Promise<T>,signal:AbortSignal) {
    let abort:()=>void;
    const cancelled=new Promise<never>((_,reject)=>{
        abort=()=>reject(signal.reason);
        signal.addEventListener('abort',abort,{once:true});
    });
    try {return await Promise.race([task,cancelled]);}
    finally {signal.removeEventListener('abort',abort!);}
}

/** Cache one projection and discard late results after explicit invalidation. */
export function snapshotLookup<R>(load:(id:string)=>Promise<R|null>,closed:()=>boolean,capacity:number,version:()=>number=()=>0,negative=true) {
    if(!Number.isInteger(capacity)||capacity<1||capacity>10000) throw new ConfigurationError('Invalid snapshot lookup capacity');
    type Entry={row:R|null;time:number};
    const cache=new Map<string,Entry>();
    const pending=new Map<string,Promise<Entry>>();
    let generation=version();
    const stats={hits:0,loads:0,shared:0,expired:0,evictions:0,failures:0,bypasses:0,clears:0};
    return {
        /** Report counts only. Lookup IDs and projected data are never included. */
        stats:()=>({...stats,resident:cache.size,inFlight:pending.size}),
        /** Detach pending work so it cannot repopulate cleared entries. */
        clear(){
            cache.clear();
            pending.clear();
            stats.clears++;
        },
        /** Return an independent row with its age and source. A fresh read bypasses this cache. */
        async get(value:RowId,{signal,fresh=false}:{signal?:AbortSignal;fresh?:boolean}={}) {
            if(closed()) throw new ConfigurationError('Database closed');
            signal?.throwIfAborted();
            if(version()!==generation){
                generation=version();
                cache.clear();
                pending.clear();
                stats.clears++;
            }
            const id=rowId(value);
            let source:'hit'|'fresh'|'shared'|'load';
            let entry=cache.get(id);
            if(entry && entry.row===null && performance.now()-entry.time>=100){
                cache.delete(id);
                stats.expired++;
                entry=undefined;
            }
            if(fresh){
                stats.bypasses++;
                source='fresh';
                const task=load(id);
                entry={row:await (signal?waitFor(task,signal):task),time:performance.now()};
            }else if(entry){
                source='hit';
                stats.hits++;
                cache.delete(id);
                cache.set(id,entry);
            }else{
                let task=pending.get(id);
                if(task){
                    stats.shared++;
                    source='shared';
                }else{
                    source='load';
                    stats.loads++;
                    task=load(id).then(row=>{
                        const result={row,time:performance.now()};
                        if(pending.get(id)===task && (negative || row!==null)){
                            if(cache.size>=capacity){
                                cache.delete(cache.keys().next().value!);
                                stats.evictions++;
                            }
                            cache.set(id,result);
                        }
                        return result;
                    },error=>{
                        stats.failures++;
                        throw error;
                    }).finally(()=>{if(pending.get(id)===task) pending.delete(id);});
                    pending.set(id,task);
                }
                entry=await (signal?waitFor(task,signal):task);
            }
            return {source,ageMs:performance.now()-entry.time,row:structuredClone(entry.row)};
        }
    };
}
