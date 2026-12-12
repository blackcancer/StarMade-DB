/** @fileoverview Incremental publication for large offline reports. */
import {open,rename,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {dirname,join} from 'node:path';

/** Write JSON records to a sibling file, then replace the destination only after successful close. */
export async function writeJsonReport(path:string,rows:Iterable<unknown>|AsyncIterable<unknown>,signal?:AbortSignal) {
    const temporary=join(dirname(path),'.report-'+randomUUID());
    const file=await open(temporary,'wx',0o600);
    try {
        try {
            let buffer='[';
            let separator='';
            for await(const row of rows) {
                signal?.throwIfAborted();
                buffer+=separator+(JSON.stringify(row)??'null');
                separator=',';
                if(buffer.length>=65536){
                    await file.writeFile(buffer);
                    buffer='';
                }
            }
            await file.writeFile(buffer+']');
            await file.sync();
        } finally {await file.close();}
        signal?.throwIfAborted();
        await rename(temporary,path);
    } finally {await rm(temporary,{force:true});}
}
