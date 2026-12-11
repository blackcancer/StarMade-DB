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
export function createRowBatchReader(metadata: Array<{ label: string; type?: { name: string } }>) {
    const labels = metadata.map(column => column.label.toLowerCase());
    const types = metadata.map(column => codes[column.type?.name ?? '']);
    if (new Set(labels).size !== labels.length || labels.includes('') || types.some(type => type === undefined)) {
        return undefined;
    }
    const format = types.join('');
    if (!format) return undefined;
    return async (resultSet: unknown, limit: number): Promise<unknown[][]> => {
        const payload = await java.callStaticMethodPromise('StarMadeJdbcRows', 'read', resultSet, format, limit);
        return decodeRowBatch(payload, format);
    };
}

/** Decode the private typed frame without coercing BIGINT strings or binary columns. */
function decodeRowBatch(payload: string, types: string): unknown[][] {
    const bytes = Buffer.from(payload, 'base64');
    const rows: unknown[][] = [];
    let offset = 0;
    while (offset < bytes.length) {
        const row: unknown[] = [];
        for (const type of types) {
            switch (type) {
                case 'i':
                    if (bytes[offset++] === 0) row.push(null);
                    else {
                        row.push(bytes.readInt32BE(offset));
                        offset += 4;
                    }
                    break;
                case 'h':
                    row.push(bytes.readInt16BE(offset));
                    offset += 2;
                    break;
                case 'b':
                    row.push(bytes[offset++] === 1);
                    break;
                case 'f':
                    row.push(bytes.readFloatBE(offset));
                    offset += 4;
                    break;
                case 'd':
                    row.push(bytes.readDoubleBE(offset));
                    offset += 8;
                    break;
                default: {
                    const length = bytes.readInt32BE(offset);
                    offset += 4;
                    if (length === -1) row.push(null);
                    else if (type === 'x') {
                        row.push(new Int8Array(bytes.buffer.slice(bytes.byteOffset + offset, bytes.byteOffset + offset + length)));
                        offset += length;
                    } else {
                        const text = Buffer.from(bytes.subarray(offset, offset + length * 2));
                        row.push(text.swap16().toString('utf16le'));
                        offset += length * 2;
                    }
                }
            }
        }
        rows.push(row);
    }
    return rows;
}
