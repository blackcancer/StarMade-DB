/** @fileoverview Binary cell snapshots and revision-checked edit plans. */
import { documentRevision, type DatabaseProfile } from 'starmade-decoder';
import type { BinaryField } from './Catalog.js';
import { tryInspectBinary, type BinaryInspection } from './Preview.js';

/** Snapshot of a non-null binary cell. */
export interface PopulatedBinaryCell {
    /** Independent copy of the stored bytes. */
    readonly bytes: Buffer;
    /** SHA-256 of the stored bytes. */
    readonly revision: string;
    /** Decoder outcome, including a diagnostic for malformed input. */
    readonly inspection: BinaryInspection;
}

/** Snapshot of one SQL cell. A SQL NULL has neither a byte revision nor a decode result. */
export type BinaryCell = PopulatedBinaryCell | { readonly bytes: null; readonly revision: null; readonly inspection: null };

/** Result shape for each batch projection. */
export interface BinaryModes {
    /** Server-side byte count. */
    metadata: {size:number|null};
    /** Detached bytes without hashing or decoding. */
    bytes: {bytes:Buffer|null};
    /** Digest without decoding. */
    revision: {revision:string|null};
    /** Editable, decoded snapshot. */
    full: BinaryCell;
}

/** Candidate binary edit bound to the exact cell revision read during preparation. */
export interface PreparedBinaryEdit {
    /** Field being edited. */
    readonly field: BinaryField;
    /** Exact decimal primary key. */
    readonly id: string;
    /** Current cell preview, including any decode diagnostic. */
    readonly before: BinaryCell;
    /** Candidate cell preview. */
    readonly after: PopulatedBinaryCell;
    /** Review data without the stored bytes. */
    readonly description: {profile:DatabaseProfile;expectedRevision:string|null;sizeDelta:number;recovery:string};
    /** Execute a conditional update and throw ConflictError if the cell has changed or disappeared. */
    apply(): Promise<void>;
}

/** Snapshot a present cell without sharing its storage with the caller. */
export function snapshotBinaryCell(field: BinaryField, value: Int8Array | Uint8Array, profile?: DatabaseProfile): PopulatedBinaryCell;
/** Snapshot a cell that can contain SQL NULL. */
export function snapshotBinaryCell(field: BinaryField, value: Int8Array | Uint8Array | null, profile?: DatabaseProfile): BinaryCell;
/** Detach stored bytes before decoding and hashing. */
export function snapshotBinaryCell(field: BinaryField, value: Int8Array | Uint8Array | null,
    profile?: DatabaseProfile): BinaryCell {
    if (value === null) return { bytes: null, revision: null, inspection: null };
    const bytes = Buffer.from(value);
    return { bytes, revision: documentRevision(bytes), inspection: tryInspectBinary(field, bytes, profile) };
}
