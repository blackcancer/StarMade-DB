/** @fileoverview Canonical signed JDBC identifiers. */
import { ValidationError } from './errors.js';

/** An exact SQL BIGINT represented as a decimal string, bigint, or safe integer. */
export type RowId = string | bigint | number;

/** Validate a key and normalize its signed decimal representation without rounding. */
export function rowId(input: RowId): string {
    const candidate = typeof input === 'bigint' || Number.isSafeInteger(input) ? String(input) : input;
    if (typeof candidate === 'string' && /^-?\d{1,19}$/.test(candidate)) {
        const key = BigInt(candidate);
        if (key >= -(1n << 63n) && key < (1n << 63n)) return key.toString();
    }
    throw new ValidationError('id', input, 'Expected a signed 64-bit exact integer ID');
}
