/** @fileoverview Compile bounded, typed predicates into SQL and positional bindings. */
import { ValidationError } from '../core/errors.js';
import { tableColumn, type TableColumn, type TableName } from './Catalog.js';
import type { TableRows } from './TableRows.js';

/** Supported scalar operations. Only values from this map enter SQL. */
const comparisons = new Map([
    ['eq', '='], ['ne', '<>'], ['gt', '>'], ['gte', '>='], ['lt', '<'], ['lte', '<=']
]);

/** Operations for one non-null scalar type. Use where for IS NULL. */
type Condition<V> =
    | { op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'; value: V }
    | { op: 'between'; lower: V; upper: V }
    | { op: 'in'; values: readonly V[] }
    | (V extends string ? { op: 'contains' | 'prefix'; value: string; ignoreCase?: boolean } : never);

/** A typed scalar predicate or a nonempty AND/OR group. */
export type Filter<T extends TableName> = {
    [K in TableColumn<T>]: { column: K } & Condition<NonNullable<TableRows[T][K]>>
}[TableColumn<T>] | { all: readonly Filter<T>[] } | { any: readonly Filter<T>[] };

/** Compile one expression with a shared budget, reserving room for LIMIT. */
export function compileFilter<T extends TableName>(table: T, filter: Filter<T>, params: unknown[], budget: number): string {
    let count = 0;
    function visit(node: Filter<T>, depth: number): string {
        if (depth > 8 || ++count > 100) throw new ValidationError('filter', depth, 'Filter too complex');
        if ('all' in node || 'any' in node) {
            const children = 'all' in node ? node.all : node.any;
            if (!children.length) throw new ValidationError('filter', depth, 'Empty group');
            return '(' + children.map(child => visit(child, depth + 1)).join('all' in node ? ' AND ' : ' OR ') + ')';
        }
        const { name, type } = tableColumn(table, node.column);
        const bind = (value: unknown) => {
            if (params.length + 1 >= budget) throw new ValidationError('filter', budget, 'Too many parameters');
            const expected = ['INTEGER', 'DOUBLE', 'DECIMAL'].includes(type) ? 'number' : type === 'BOOLEAN' ? 'boolean' : 'string';
            if (typeof value !== expected) throw new ValidationError('filter', name, 'Unexpected value type');
            params.push(value);
            return '?';
        };
        if (node.op === 'in') return node.values.length ? `${name} IN (${node.values.map(bind).join(', ')})` : '1 = 0';
        if (node.op === 'between') return `${name} BETWEEN ${bind(node.lower)} AND ${bind(node.upper)}`;
        if (node.op === 'contains' || node.op === 'prefix') {
            if (type !== 'VARCHAR' || typeof node.value !== 'string') throw new ValidationError('filter', name, 'Expected VARCHAR');
            const literal = node.value.replace(/[!%_]/g, '!$&');
            bind((node.op === 'contains' ? '%' : '') + literal + '%');
            return (node.ignoreCase ? `UPPER(${name}) LIKE UPPER(?)` : `${name} LIKE ?`) + " ESCAPE '!'";
        }
        const operator = comparisons.get(node.op);
        if (!operator) throw new ValidationError('filter', name, 'Unknown comparison');
        return `${name} ${operator} ${bind(node.value)}`;
    }
    return visit(filter, 0);
}
