/** @fileoverview Manager-local cache generations shared by reads, controllers and transactions. */
import {ConfigurationError} from './errors.js';

/** One generation per written table and one aggregate generation for joins. */
class Scope {
    /** Epoch of the last unknown mutation. */
    global=0;
    /** Number of observed mutations. */
    writes=0;
    /** Table epochs, reset on schema changes. */
    readonly tables=new Map<string,number>();
    /** Last relevant write for a read dependency. */
    version(table?:string){
        return table ? this.tables.get(table)??this.global : this.writes;
    }
    /** Publish only after a successful operation. */
    change(table?:string){
        this.writes++;
        if(table)this.tables.set(table,this.writes);
        else{this.global=this.writes;this.tables.clear();}
    }
}
/** Weak ownership lets discarded managers release all associated counters. */
const scopes=new WeakMap<object,Scope>();

/** Get the manager generation, using an unshared scope for detached modules. */
export function scope(manager?:object){
    if(!manager)return new Scope();
    let value=scopes.get(manager);
    if(!value){value=new Scope();scopes.set(manager,value);}
    return value;
}

/** Infer only simple single-table reads. Joins, subqueries and ambiguous SQL depend on all writes. */
export function dependency(sql:string){
    const text=sql.toUpperCase();
    if(/JOIN|\(\s*SELECT\b|;|--|\/\*|\bWITH\b|\bUNION\b/.test(text))return undefined;
    const matches=[...text.matchAll(/\bFROM\s+([A-Z_]\w*)\b/g)];
    if(matches.length!==1||/\bFROM\s+\w+\s*(?:\.|(?:\w+\s*)?,)/.test(text))return undefined;
    return matches[0][1];
}

/** Resolve plain DML targets. Unknown statements invalidate all dependency groups. */
export function changedTable(sql:string){
    return /^\s*(?:INSERT\s+INTO|MERGE\s+INTO|UPDATE|DELETE\s+FROM)\s+([A-Z_]\w*)\b(?!\s*\.)/i.exec(sql)?.[1].toUpperCase();
}

/** Identify non-mutating SDK statements. */
export function writes(sql:string){
    return !/^\s*(SELECT|VALUES|TABLE|SHOW|EXPLAIN)\b/i.test(sql);
}

/** Apply a write to all caches owned by the same manager. */
export function publish(manager:object|undefined,sql:string){
    if(writes(sql))scope(manager).change(changedTable(sql));
}

/** Explicit consistency selection shared by facade and controller reads. */
export type ReadPolicy='fresh'|'cached'|'snapshot';


/** Validate explicit cache policies before a read. */
export function checkPolicy(policy:ReadPolicy,readOnly:boolean){
    if(!['fresh','cached','snapshot'].includes(policy)||policy==='snapshot'&&!readOnly)
        throw new ConfigurationError('Invalid policy or writable snapshot');
}
