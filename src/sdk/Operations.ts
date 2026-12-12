/** @fileoverview Retry policy for SDK-generated read-only operations. */
import {ConfigurationError, QueryExecutionError} from '../core/errors.js';
import {setTimeout as delay} from 'node:timers/promises';

/** Replay only a known serialization failure. Never wrap a user callback or a commit. */
export async function retryRead<T>(read:()=>Promise<T>,attempts:number):Promise<T> {
    if(!Number.isInteger(attempts)||attempts<1||attempts>3) throw new ConfigurationError('Expected 1 to 3 attempts');
    for(let n=1;;n++){
        try {return await read();}
        catch(error){
            if(!(error instanceof QueryExecutionError)||error.sqlState!=='40001'||n>=attempts) throw error;
            await delay(n*10);
        }
    }
}
