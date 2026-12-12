/** @fileoverview Opt-in admission and range allocation for bursts of independent requests. */
import {ConfigurationError} from '../core/errors.js';
import type {IdGenTableController} from '../tables/id-gen-table/IdGenTableController.js';

/** Serialize FIFO range reservations, requesting only the number of waiting clients. */
export function idWindow(controller:Pick<IdGenTableController,'generateBatchIds'>,key:string,delayMs=2){
    if(!Number.isInteger(delayMs)||delayMs<0||delayMs>1000)throw new ConfigurationError('Invalid reservation window');
    const queue:{resolve:(id:number)=>void;reject:(reason:unknown)=>void}[]=[];
    let active=false;
    /** Reserve consecutive ranges without overlapping flushes. */
    async function flush(){
        while(queue.length){
            const group=queue.splice(0,10000);
            try{
                const {ids}=await controller.generateBatchIds(key,{count:group.length,returnIds:true});
                if(ids?.length!==group.length)throw new ConfigurationError('Incomplete reservation');
                group.forEach(({resolve},index)=>resolve(ids[index]));
            }catch(error){for(const request of group)request.reject(error);}
        }
        active=false;
    }
    return ()=>new Promise<number>((resolve,reject)=>{
        queue.push({resolve,reject});
        if(!active){active=true;setTimeout(flush,delayMs);}
    });
}

/** Bound bulk scans independently of interactive work, handing permits to waiters in order. */
export function admission(limit:number){
    if(!Number.isSafeInteger(limit)||limit<1)throw new ConfigurationError('Invalid admission limit');
    const queue:Array<()=>void>=[];
    let free=limit;
    return async <T>(task:()=>Promise<T>)=>{
        if(free)free--;
        else await new Promise<void>(resolve=>queue.push(resolve));
        try{return await task();}
        finally{
            const next=queue.shift();
            if(next)next();else free++;
        }
    };
}

/** Return a lean module configuration while honoring explicit overrides. */
export function leanModules(overrides:Partial<import('../core/HSQLManager.js').HSQLManagerConfiguration['modules']>={}){
    return {enableRelationshipAnalysis:false,enableAdvancedCaching:false,enableMetricsCollection:false,...overrides};
}

/** Stagger the first idle probe, then bound the interval since any successful use. */
export function probeDue(tick:number,slot:number,slots:number,interval:number,lastSuccess:number){
    if(![tick,slot,slots,interval,lastSuccess].every(Number.isSafeInteger)||
       slot<0||slot>=slots||interval<slots||lastSuccess<0||lastSuccess>tick)
        throw new ConfigurationError('Invalid probe schedule');
    return lastSuccess===0 ? tick>=Math.floor(interval*slot/slots) : tick-lastSuccess>=interval;
}
