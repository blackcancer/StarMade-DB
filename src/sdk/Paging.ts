/** @fileoverview Keyset paging with bound values and a stable, table-specific order. */
import { createHash } from 'node:crypto';
import { ValidationError } from '../core/errors.js';
import { rowId } from '../core/RowId.js';
import { tableColumn, tableSchema, type TableColumn, type TableName } from './Catalog.js';
import type { Filter } from './Filters.js';

/** Resume an ordered projection. Missing primary-key columns are implicit ascending tie breakers. */
export interface PageOptions<T extends TableName> {
    /** Number of visible rows per page. */
    limit?: number;
    /** Token returned by a previous call with the same filter and ordering. */
    cursor?: string;
    /** Predicate applied to every page. */
    filter?: Filter<T>;
    /** Ordered columns, with null values placed last in either direction. */
    order?: readonly {column: TableColumn<T>; direction?: 'ASC' | 'DESC'}[];
}

/** Validate caller-specified columns before rendering SQL identifiers. */
export function pageOrder<T extends TableName>(table: T, options: PageOptions<T>) {
    const order = new Map<string, string>();
    for (const {column, direction = 'ASC'} of options.order ?? []) {
        if (order.has(column) || !['ASC','DESC'].includes(direction)) {
            throw new ValidationError('order', column, 'Invalid page ordering');
        }
        order.set(column, direction);
    }
    for (const key of tableSchema(table).primaryKey) if (!order.has(key)) order.set(key, 'ASC');
    return Array.from(order, ([name, direction]) => {
        const { type } = tableColumn(table, name);
        if (!['INTEGER','BIGINT','VARCHAR'].includes(type)) throw new ValidationError('order', name, 'Unsupported sort type');
        return {name, direction, type};
    });
}

/** Bind the token to the table, effective order and filter, never the projected field list. */
export function pageIdentity<T extends TableName>(table: T, order: ReturnType<typeof pageOrder>, options: PageOptions<T>) {
    return createHash('sha256').update(JSON.stringify([table, order, options.filter])).digest('base64url');
}

/** Decode untrusted data and bind a lexicographic seek condition without embedding token text in SQL. */
export function seek(table: TableName, order: ReturnType<typeof pageOrder>, identity: string, token: string,
    legacy: boolean, parameters: unknown[]): string {
    const invalid = new ValidationError('cursor', undefined, 'Invalid cursor for this query');
    let values: unknown[];
    if (token.startsWith('v1.')) {
        let parsed;
        try { parsed = JSON.parse(Buffer.from(token.slice(3), 'base64url').toString()); }
        catch { throw invalid; }
        if (!Array.isArray(parsed) || parsed.shift() !== identity || parsed.length !== order.length) throw invalid;
        values = parsed.map((value:unknown,i:number)=>{
            const key = order[i];
            if (value === null) {
                if (tableSchema(table).primaryKey.includes(key.name)) throw invalid;
                return null;
            }
            if (key.type === 'INTEGER') {
                if (typeof value !== 'number' || !Number.isInteger(value) || value < -2147483648 || value > 2147483647) throw invalid;
                return value;
            }
            if (typeof value !== 'string') throw invalid;
            if (key.type === 'BIGINT') {
                try { return rowId(value); }
                catch { throw invalid; }
            }
            return value;
        });
    } else {
        const match = /^([A-Z_]+):(-?\d{1,19})$/.exec(token);
        if (!legacy || match?.[1] !== table) throw invalid;
        values = [rowId(match[2])];
    }
    const clauses: string[] = [];
    for (let i = 0; i < order.length; i++) {
        const value = values[i];
        if (value === null) continue;
        const prefix = order.slice(0, i).map(({name}, j) => {
            if (values[j] === null) return name + ' IS NULL';
            parameters.push(values[j]);
            return name + ' = ?';
        });
        const {name, direction} = order[i];
        parameters.push(value);
        prefix.push(`(${name} ${direction === 'ASC' ? '>' : '<'} ? OR ${name} IS NULL)`);
        clauses.push('(' + prefix.join(' AND ') + ')');
    }
    return '(' + clauses.join(' OR ') + ')';
}
