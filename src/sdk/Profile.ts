/** @fileoverview Explicit, bounded table statistics for administrative tools. */
import {ConfigurationError} from '../core/errors.js';
import type {ParameterizedQuery} from '../core/modules/query/ParameterizedQuery.js';
import {tableColumn,type TableName} from './Catalog.js';

/** Cost controls for a single table. No table data is read by the default preset. */
export interface ProfileOptions {
    /** Metadata only, exact total only, or total and selected column statistics. */
    preset?:'metadata'|'balanced'|'full';
    /** Skip frequency and distinct scans above this row count. */
    maxRows?:number;
    /** Skip top values above this many distinct non-null values. */
    maxDistinct?:number;
    /** Time limit per statement in milliseconds. */
    timeoutMs?:number;
    /** Explicitly reuse results until the relevant tables are invalidated. */
    cache?:boolean;
}

/** Validate before looking up cached results, including nonfinite inputs that JSON maps to null. */
export function profileBudget({preset='metadata',maxRows=10000,maxDistinct=10000,timeoutMs=5000}:ProfileOptions) {
    if(!['metadata','balanced','full'].includes(preset)||!Number.isSafeInteger(maxRows)||maxRows<0||
        !Number.isSafeInteger(maxDistinct)||maxDistinct<0||
        !Number.isSafeInteger(timeoutMs)||timeoutMs<1)throw new ConfigurationError('Invalid profiling budget');
    return {preset,maxRows,maxDistinct,timeoutMs};
}

/** Collect at most ten frequencies per nonbinary column and identify every skipped measurement. */
export async function collectProfile(driver:ParameterizedQuery,table:TableName,fields:readonly string[],
    {preset,maxRows,maxDistinct,timeoutMs}:ReturnType<typeof profileBudget>) {
    const read=async(sql:string)=>(await driver.execute(sql,[],{timeoutMs,exactValues:true,batchRows:true})).rows;
    const total=preset==='metadata'?null:String((await read(`SELECT COUNT(*) FROM ${table}`))[0][0]);
    const columns=[];
    for(const column of fields){
        const {type}=tableColumn(table,column);
        let source=preset!=='full'?'unavailable':type==='BLOB'?'binary':
            BigInt(total!)>BigInt(maxRows)?'row-limit':'measured';
        let distinct:string|null=null;
        let top:{value:unknown;count:string}[]=[];
        if(source==='measured'){
            distinct=String((await read(`SELECT COUNT(DISTINCT ${column}) FROM ${table}`))[0][0]);
            if(BigInt(distinct)>BigInt(maxDistinct))source='distinct-limit';
            else {
                const rows=await read(`SELECT ${column},COUNT(*) AS N FROM ${table} WHERE ${column} IS NOT NULL GROUP BY ${column} ORDER BY N DESC,${column} LIMIT 10`);
                top=rows.map(([value,n])=>({value,count:String(n)}));
            }
        }
        columns.push({column,type,source,distinct,top});
    }
    return {table,preset,total,columns};
}

/** Bounded, per-world promise storage. Removed entries cannot be reinserted by a late completion. */
export class ProfileCache {
    /** Structural metadata is independent of row mutations. */
    private structure?:Promise<unknown>;
    /** Each table has its own generation of option-specific measurements. */
    private readonly data=new Map<TableName,Map<string,Promise<unknown>>>();

    /** Detach all entries after DDL, or only affected table measurements after DML. */
    public invalidate(tables?:readonly TableName[]) {
        if(!tables){this.structure=undefined;this.data.clear();}
        else for(const table of tables)this.data.delete(table);
    }

    /** Return a detached snapshot and allow retries after a failed collection. */
    public async schema<T>(load:()=>Promise<T>):Promise<T> {
        const task=this.structure??=Promise.resolve().then(load);
        try{return structuredClone(await task) as T;}
        catch(error){if(this.structure===task)this.structure=undefined;throw error;}
    }

    /** Retain up to 32 option sets per table, with separate copies for all callers. */
    public async profile<T>(table:TableName,key:string,load:()=>Promise<T>):Promise<T> {
        const entries=this.data.get(table)??new Map<string,Promise<unknown>>();
        this.data.set(table,entries);
        let task=entries.get(key);
        if(!task){
            if(entries.size>=32) entries.delete(entries.keys().next().value!);
            task=Promise.resolve().then(load);
            entries.set(key,task);
        }
        try{return structuredClone(await task) as T;}
        catch(error){if(entries.get(key)===task)entries.delete(key);throw error;}
    }
}
