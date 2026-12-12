/** @fileoverview Exact, bounded sidecar resolution in a trusted, offline snapshot directory. */
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { ConfigurationError } from '../core/errors.js';

/** The indexed identity, including replacement and in-place updates. */
function identity(stat:BigIntStats) {
    return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
}

/** Read one matching sidecar or return a reason without revealing the source directory. */
export type EntityFileResult = {status:'found';name:string;identity:string;bytes:Buffer} |
    {status:'missing'|'ambiguous'|'oversize'|'stale'};

/** Index regular files once. Call again to refresh after a snapshot changes. */
export async function indexEntityFiles(directory:string) {
    const root = await realpath(directory);
    const index = new Map<string,Map<string,BigIntStats>>();
    for (const entry of await readdir(root,{withFileTypes:true})) {
        const match = /^ENTITY_(SHIP|SPACESTATION|SHOP|FLOATINGROCK|PLAYERCHARACTER|PLAYERSTATE)_(.+)\.ent$/.exec(entry.name);
        if (!match || !entry.isFile()) continue;
        const stat = await lstat(join(root,entry.name),{bigint:true});
        const stem = entry.name.slice(0,-4);
        for (const key of [stem,stem.slice(7),match[2]!]) {
            const files = index.get(key) ?? new Map<string,BigIntStats>();
            files.set(entry.name,stat);
            index.set(key,files);
        }
    }
    return async (uid:string,maxBytes=16*1024*1024):Promise<EntityFileResult>=>{
        if (!Number.isSafeInteger(maxBytes) || maxBytes<0 || maxBytes>0x7fffffff) throw new ConfigurationError('Invalid file byte budget');
        const files = index.get(uid);
        if (!files) return {status:'missing'};
        if (files.size !== 1) return {status:'ambiguous'};
        const [[name,stat]] = files;
        if (stat.size > BigInt(maxBytes)) return {status:'oversize'};
        const path = join(root,name);
        try {
            const handle = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            try {
                const expected = identity(stat);
                if (identity(await handle.stat({bigint:true})) !== expected) return {status:'stale'};
                const bytes = Buffer.alloc(Number(stat.size));
                let offset = 0;
                while (offset < bytes.length) {
                    const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset,offset);
                    if (!bytesRead) return {status:'stale'};
                    offset += bytesRead;
                }
                if (identity(await lstat(path,{bigint:true})) !== expected) return {status:'stale'};
                return {status:'found',name,identity:expected,bytes};
            } finally {await handle.close();}
        } catch {return {status:'stale'};}
    };
}
