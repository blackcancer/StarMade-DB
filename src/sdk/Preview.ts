/** @fileoverview Run edits on a disposable snapshot and inspect business and byte-level changes. */
import {constants} from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serialize, deserialize } from 'node:v8';
import { isDeepStrictEqual } from 'node:util';
import { ConfigurationError } from '../core/errors.js';
import type { HSQLManagerConfiguration } from '../core/HSQLManager.js';
import { StarMadeDB } from './StarMadeDB.js';
import { decoderErrorLocation, type SDKDecodeDiagnostic } from './Diagnostics.js';
import type { BinaryField } from './Catalog.js';
import {
    DecodeError, decodeFleetCommand, decodeFleetRemotes, decodeSectorItems, decodeSystemInfos,
    decodeSystemResources, decodeTradeNodeItems, type DatabaseProfile
} from 'starmade-decoder';

export type { BinaryField } from './Catalog.js';

/** Inspect a binary column without mutating its bytes. */
export function inspectBinary(field: BinaryField, bytes: Int8Array | Uint8Array, profile: DatabaseProfile = 'current') {
    const data = Buffer.from(bytes);
    switch (field) {
        case 'FLEETS.COMMAND': return decodeFleetCommand(data, profile);
        case 'FLEETS.SAVED_REMOTES': return decodeFleetRemotes(data);
        case 'SYSTEMS.INFOS': return decodeSystemInfos(data, { profile });
        case 'SYSTEMS.RESOURCES': return decodeSystemResources(data);
        case 'TRADE_NODES.ITEMS': return decodeTradeNodeItems(data, profile);
        case 'SECTORS_ITEMS.ITEMS': return decodeSectorItems(data);
        default: throw new ConfigurationError('Unsupported binary field');
    }
}

/** Result of decoding a known SQL column, including the location of malformed data. */
export type BinaryInspection =
    | { readonly ok: true; readonly decoded: ReturnType<typeof inspectBinary> }
    | { readonly ok: false; readonly diagnostic: SDKDecodeDiagnostic };

/** Inspect a binary column and report malformed data as a structured diagnostic. */
export function tryInspectBinary(field: BinaryField, bytes: Int8Array | Uint8Array,
    profile?: DatabaseProfile): BinaryInspection {
    try { return { ok: true, decoded: inspectBinary(field, bytes, profile) }; }
    catch (error) {
        if (!(error instanceof DecodeError)) throw error;
        return { ok: false, diagnostic: decoderErrorLocation(error, field) };
    }
}

/** Difference between two values read from the preview world. */
export interface PreviewDiff<T> {
    /** Value before the edit. */
    before: T;
    /** Value after the edit. */
    after: T;
    /** Whether the two values differ. */
    changed: boolean;
}

/** Decode both binary revisions and describe their exact byte differences. */
export function diffBinary(field: BinaryField, before: Int8Array | Uint8Array, after: Int8Array | Uint8Array,
    profile: DatabaseProfile = 'current') {
    const oldBytes = Buffer.from(before);
    const newBytes = Buffer.from(after);
    const offsets: number[] = [];
    for (let offset = 0; offset < Math.max(oldBytes.length, newBytes.length); offset++) {
        if (oldBytes[offset] !== newBytes[offset]) offsets.push(offset);
    }
    return { before: inspectBinary(field, oldBytes, profile), after: inspectBinary(field, newBytes, profile),
        beforeHex: oldBytes.toString('hex'), afterHex: newBytes.toString('hex'), offsets };
}

/** Preview an edit on a caller-supplied offline world snapshot.
 * Observe serializable data, not class instances: V8 snapshots preserve Buffers, Maps and Dates but discard custom prototypes.
 * Only plain database files are copied. The observation can be a row, query or related model projection.
 */
export async function previewWrite<T>(
    snapshot: Pick<HSQLManagerConfiguration, 'starmadeDir' | 'worldName'>,
    observe: (db: StarMadeDB) => Promise<T>,
    edit: (db: StarMadeDB) => Promise<void>
): Promise<PreviewDiff<T>> {
    return withCopy(snapshot, async copy => {
        return await StarMadeDB.withDatabase({
            ...copy, connection: { readOnly: false },
            logging: { level: 'error', enableConsole: false, enableFile: false }
        }, async db => {
            const before = deserialize(serialize(await observe(db)));
            await edit(db);
            const after = deserialize(serialize(await observe(db)));
            return { before, after, changed: !isDeepStrictEqual(before, after) };
        });
    });
}

/** Run independent previews from a frozen offline copy, using reflinks where supported. */
export async function withPreviews<R>(
    snapshot: Pick<HSQLManagerConfiguration,'starmadeDir'|'worldName'>,
    run:(preview:<T>(observe:(db:StarMadeDB)=>Promise<T>,edit:(db:StarMadeDB)=>Promise<void>)=>Promise<PreviewDiff<T>>)=>Promise<R>
) {
    return withCopy(snapshot,copy=>run((observe,edit)=>previewWrite(copy,observe,edit)));
}

/** Copy plain database files into a unique directory and clean it on success or failure. */
async function withCopy<R>(snapshot:Pick<HSQLManagerConfiguration,'starmadeDir'|'worldName'>,
    run:(copy:Pick<HSQLManagerConfiguration,'starmadeDir'|'worldName'>)=>Promise<R>) {
    if (!/^[\w.-]+$/.test(snapshot.worldName) || snapshot.worldName === '.' || snapshot.worldName === '..') {
        throw new ConfigurationError('Invalid world snapshot name');
    }
    const source = join(snapshot.starmadeDir, 'server-database', snapshot.worldName, 'index');
    const entries = await readdir(source, { withFileTypes: true });
    if (entries.some(file => file.name === '.lck' || file.name === '.log' || file.isSymbolicLink())) {
        throw new ConfigurationError('Preview requires a clean offline world snapshot');
    }
    const directory = await mkdtemp(join(tmpdir(), 'starmade-preview-'));
    const target = join(directory, 'server-database', snapshot.worldName, 'index');
    try {
        await mkdir(target, { recursive: true });
        for (const file of entries) {
            if (file.isFile()) await copyFile(join(source, file.name), join(target, file.name), constants.COPYFILE_FICLONE);
        }
        return await run({starmadeDir:directory,worldName:snapshot.worldName});
    } finally { await rm(directory, { recursive: true, force: true }); }
}

/** Count differences with at most maxRanges half-open runs, without copying the inputs. */
export function diffByteRanges(before: Uint8Array, after: Uint8Array, maxRanges = 100) {
    if (!Number.isSafeInteger(maxRanges) || maxRanges < 0 || maxRanges > 10000) {
        throw new ConfigurationError('Invalid binary range limit');
    }
    const ranges: Array<{start:number; end:number}> = [];
    let changedBytes = 0;
    let truncated = false;
    const length = Math.max(before.length, after.length);
    for (let i = 0; i < length;) {
        if (before[i] === after[i]) { i++; continue; }
        const start = i;
        while (i < length && before[i] !== after[i]) i++;
        changedBytes += i - start;
        if (ranges.length < maxRanges) ranges.push({start, end:i});
        else truncated = true;
    }
    return {changedBytes, ranges, truncated};
}

/** Show at most maxBytes changed byte positions per side across all retained ranges. */
export function diffByteWindows(before:Uint8Array,after:Uint8Array,maxBytes=256,maxRanges=100) {
    if(!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>65536)
        throw new ConfigurationError('Invalid hex budget');
    const {changedBytes,ranges}=diffByteRanges(before,after,maxRanges);
    const windows=[];
    let used=0;
    for(const range of ranges){
        if(used===maxBytes)break;
        const start=range.start;
        const end=Math.min(range.end,start+maxBytes-used);
        const hex=(data:Uint8Array)=>Buffer.from(data.subarray(start,end)).toString('hex');
        windows.push({start,end,before:hex(before),after:hex(after)});
        used+=end-start;
    }
    return {changedBytes,windows,truncated:used<changedBytes};
}
