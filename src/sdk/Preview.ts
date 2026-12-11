/** @fileoverview Run edits on a disposable snapshot and inspect business and byte-level changes. */
import { cp, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
 * Only plain database files are copied. The observation can be a row, query or related model projection.
 */
export async function previewWrite<T>(
    snapshot: Pick<HSQLManagerConfiguration, 'starmadeDir' | 'worldName'>,
    observe: (db: StarMadeDB) => Promise<T>,
    edit: (db: StarMadeDB) => Promise<void>
): Promise<PreviewDiff<T>> {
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
            if (file.isFile()) await cp(join(source, file.name), join(target, file.name));
        }
        return await StarMadeDB.withDatabase({
            starmadeDir: directory, worldName: snapshot.worldName, connection: { readOnly: false },
            logging: { level: 'error', enableConsole: false, enableFile: false }
        }, async db => {
            const before = structuredClone(await observe(db));
            await edit(db);
            const after = await observe(db);
            return { before, after, changed: !isDeepStrictEqual(before, after) };
        });
    } finally { await rm(directory, { recursive: true, force: true }); }
}
