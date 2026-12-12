/** @fileoverview Ordered native inserts for a single transaction. */
import {ConfigurationError} from '../core/errors.js';
import {rowId} from '../core/RowId.js';
import type {TransactionContext} from '../core/modules/transactions/TransactionContext.js';
import {tableColumn,tableSchema,type TableName,type TableColumn} from './Catalog.js';
import type {TableRows} from './TableRows.js';

/** The submitted chunk may have partially executed. No prefix is a committed result. */
export class BulkInsertError extends Error {
    /** Preserve the driver error and the half-open interval of uncertain outcomes. */
    constructor(/** First index submitted in the failed chunk. */ readonly start:number,
        /** First unsubmitted index. */ readonly end:number,
        /** Original driver or cancellation error. */ cause:unknown){
        super('Atomic write failed at input range ['+start+', '+end+')',{cause});
    }
}

/** Check the complete shape and copy mutable binary bindings before the first await. */
export async function insertRows<T extends TableName,C extends TableColumn<T>>(
    tx:TransactionContext,table:T,columns:readonly C[],rows:readonly Pick<TableRows[T],C>[],
    {chunkSize=100,signal}:{chunkSize?:number;signal?:AbortSignal}={}
){
    tableSchema(table);
    if(!columns.length || new Set(columns).size!==columns.length || !Number.isInteger(chunkSize) || chunkSize<1 || chunkSize>1000)
        throw new ConfigurationError('Invalid insert columns or chunk size');
    const fields=columns.map(name=>tableColumn(table,name));
    const sql='INSERT INTO '+table+' ('+fields.map(field=>field.name).join(',')+') VALUES ('+fields.map(()=>'?').join(',')+')';
    const sets=rows.map(row=>{
        if(Object.keys(row).length!==fields.length)throw new ConfigurationError('Unexpected insert fields');
        return fields.map(field=>{
            const key=field.name as C;
            const value=row[key];
            if(!Object.hasOwn(row,key)||value===undefined)throw new ConfigurationError('Missing insert field');
            if(value===null)return null;
            if(field.type==='BIGINT')return rowId(value as string);
            if(ArrayBuffer.isView(value))return Buffer.from(new Uint8Array(value.buffer,value.byteOffset,value.byteLength));
            return value;
        });
    });
    const results=[];
    for(let start=0;start<sets.length;start+=chunkSize){
        signal?.throwIfAborted();
        const parameterSets=sets.slice(start,start+chunkSize);
        try{
            const counts=await tx.executeWriteBatch({sql,parameterSets});
            for(const count of counts)results.push(count===-2?{status:'unknown' as const}:{status:'reported' as const,count});
        }catch(error){throw new BulkInsertError(start,start+parameterSets.length,error);}
        signal?.throwIfAborted();
    }
    return results;
}
