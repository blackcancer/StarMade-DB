/** @fileoverview Decode bounded JDBC row blocks using the legacy wrapper's column representations. */
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';

/** Native Java bridge used by nodejs-jdbc. */
const java = createRequire(import.meta.url)('java');

/** Map nodejs-jdbc's column types to the JVM transfer codes. */
const codes: Partial<Record<string, string>> = {
    Int: 'i', Short: 'h', Boolean: 'b', Float: 'f', Double: 'd', BigDecimal: 'd',
    Bytes: 'x', Date: 'D', Time: 'T', Timestamp: 'S', String: 's'
};

/** Build a decoder for a compatible result shape, or let the driver read a complex projection. */
export function createRowBatchReader(metadata: Array<{ label: string; type?: { name: string } }>, exact = false) {
    const labels = metadata.map(column => column.label.toLowerCase());
    const types = metadata.map(column => {
        const name = column.type?.name ?? '';
        if (exact && name === 'BigDecimal') return 's';
        const code = codes[name];
        if (exact && code === 'd') return 'R';
        return exact && code && 'hbf'.includes(code) ? code.toUpperCase() : code;
    });
    if ((!exact && new Set(labels).size !== labels.length) || labels.includes('') || types.some(type => type === undefined)) {
        return undefined;
    }
    const format = types.join('');
    if (!format) return undefined;
    return async (resultSet: unknown, limit: number): Promise<unknown[][]> => {
        const payload = await java.callStaticMethodPromise('StarMadeJdbcRows', 'read', resultSet, format, limit);
        return decodeRowBatch(payload, format, limit);
    };
}

/** A byte-limited short frame may still have a live cursor. Do not retain decoded pages. */
const byteLimited = new WeakSet<unknown[][]>();

/** A short page ends the cursor unless Java stopped at its byte budget. */
export function finalPage(rows:unknown[][],limit:number) {
    return rows.length < limit && !byteLimited.has(rows);
}

/** Decode the private typed frame without coercing BIGINT strings or binary columns. */
export function decodeRowBatch(payload: string, types: string, limit: number): unknown[][] {
    if (!Number.isSafeInteger(limit) || limit < 1 || !/^[ihbfdsxDTSHBFR]+$/.test(types))
        throw new Error('Invalid JDBC block layout or limit');
    if (payload.length > 22369624 || payload.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(payload))
        throw new Error('Invalid JDBC block size or encoding');
    const frame = Buffer.from(payload, 'base64');
    if (frame.length > 16777216 || /=[^=]|===/.test(payload))
        throw new Error('Invalid JDBC block size or padding');
    const header = Buffer.from('SMR1' + types);
    if (frame.length < header.length + 4 || !frame.subarray(0, header.length).equals(header)) {
        throw new Error('Invalid JDBC block header or layout. Rebuild the Java helper and restart the JVM.');
    }
    const count = frame.readUInt32BE(frame.length - 4);
    if (count > limit) throw new Error('Invalid JDBC block row count');
    const bytes = frame.subarray(header.length, -4);
    const rows: unknown[][] = [];
    let offset = 0;
    /** Read a strict boolean marker or reject a corrupt frame. */
    function flag(): boolean {
        const value = bytes.readUInt8(offset++);
        if (value > 1) throw new Error('Invalid flag');
        return value === 1;
    }
    for (let index = 0; index < count; index++) {
        const row: unknown[] = [];
        try {
            for (const type of types) {
                const nullable = 'HBFR'.includes(type);
                if ((nullable || type === 'i') && !flag()) {
                    row.push(null);
                    continue;
                }
                switch (type === 'R' ? 'd' : nullable ? type.toLowerCase() : type) {
                    case 'i': row.push(bytes.readInt32BE(offset)); offset += 4; break;
                    case 'h': row.push(bytes.readInt16BE(offset)); offset += 2; break;
                    case 'b': row.push(flag()); break;
                    case 'f': row.push(bytes.readFloatBE(offset)); offset += 4; break;
                    case 'd': row.push(bytes.readDoubleBE(offset)); offset += 8; break;
                    default: {
                        const length = bytes.readInt32BE(offset);
                        offset += 4;
                        if (length === -1) {
                            row.push(null);
                            break;
                        }
                        const size = type === 'x' ? length : length * 2;
                        if (length < 0 || size > bytes.length - offset) throw new Error('Invalid length');
                        const data = bytes.subarray(offset, offset + size);
                        row.push(type === 'x' ? new Int8Array(data) : data.swap16().toString('utf16le'));
                        offset += size;
                    }
                }
            }
        } catch (cause) {
            throw new Error(`Invalid JDBC block length or value at row ${index}, column ${row.length}`, {cause});
        }
        rows.push(row);
    }
    if (offset !== bytes.length) throw new Error('Unexpected trailing JDBC data');
    if(frame.length-4 >= 1024*1024 && count>0)byteLimited.add(rows);
    return rows;
}

/** Explain why a projection would take the legacy reader without advancing its cursor. */
export function readerReason(metadata:Array<{label:string;type?:{name:string}}>,enabled:boolean,available:boolean,exact:boolean) {
    if (!enabled) return 'disabled';
    if (!available) return 'missing-helper';
    const names = metadata.map(column=>column.label.toLowerCase());
    if (!exact && new Set(names).size !== names.length) return 'duplicate-label';
    return createRowBatchReader(metadata,exact) ? 'block' : 'unsupported-layout';
}
