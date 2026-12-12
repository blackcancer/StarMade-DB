/** @fileoverview Row encodings and checkpoint options for bounded offline exports. */
import type { TableName } from './Catalog.js';
import type { PageOptions } from './Paging.js';
import { ConfigurationError } from '../core/errors.js';

/** Keyset export options. CSV has no header. */
export interface ExportOptions<T extends TableName> extends PageOptions<T> {
    /** One record per write, defaulting to newline-delimited JSON. */
    format?: 'ndjson'|'csv';
    /** Stop before querying or before writing another row. */
    signal?: AbortSignal;
    /** Persist the next token after the destination has acknowledged a whole non-final page. */
    checkpoint?: (cursor:string)=>Promise<void>;
}

/** Encode scalar JDBC values, preserving empty text, nulls and large integers. */
export function encodeExportRow(row:Record<string,unknown>,format:'ndjson'|'csv'):string {
    const values = Object.entries(row).map(([name,value])=>[name,
        value instanceof Int8Array || value instanceof Uint8Array ? Buffer.from(value).toString('base64') :
        value instanceof Date ? value.toISOString() : typeof value === 'bigint' ? String(value) : value]);
    if (format === 'ndjson') return JSON.stringify(Object.fromEntries(values))+'\n';
    if (format !== 'csv') throw new ConfigurationError('Invalid export format');
    return values.map(([,value])=>value === null ? '' : '"'+String(value).replaceAll('"','""')+'"').join(',')+'\r\n';
}
