/** @fileoverview Document operations that can run without loading JDBC or starting Java. */
import {
    BlueprintDocument, DocumentPool, documentRevision, type DocumentTask, type DocumentTaskResult
} from 'starmade-decoder';

export * from './DocumentEdits.js';
export {inspectEntityResource} from './EntityInspector.js';
export {semanticDiff} from './SemanticDiff.js';
export {shareDiagnostic,shareReport} from './Diagnostics.js';
export {indexEntityFiles} from './EntityFiles.js';
export {prepareCataloguePatch,BlockConfig,BlockDefinition,ItemStack} from 'starmade-decoder';
export type {CatalogueEdit,CatalogueChange,DocumentTask,DocumentTaskResult} from 'starmade-decoder';

/** Read tasks in input order with at most one outstanding file per worker. Close on break or abort. */
export async function* processDocuments(tasks:Iterable<DocumentTask>,
    {concurrency=2,signal}:{concurrency?:number;signal?:AbortSignal}={}):AsyncGenerator<DocumentTaskResult>{
    signal?.throwIfAborted();
    const pool=new DocumentPool(concurrency);
    /** Closing terminates unfinished workers and is idempotent in Decoder. */
    const stop=()=>{void pool.close();};
    signal?.addEventListener('abort',stop,{once:true});
    try{
        const batch:DocumentTask[]=[];
        for(const task of tasks){
            signal?.throwIfAborted();
            batch.push({...task});
            if(batch.length===concurrency){
                for(const result of await Promise.all(batch.splice(0).map(job=>pool.run(job)))){
                    signal?.throwIfAborted();
                    yield result;
                }
            }
        }
        for(const result of await Promise.all(batch.map(job=>pool.run(job)))){
            signal?.throwIfAborted();
            yield result;
        }
    }catch(error){
        signal?.throwIfAborted();
        throw error;
    }finally{
        signal?.removeEventListener('abort',stop);
        await pool.close();
    }
}

/** Decode one archive into detached tree summaries and its unchanged serialized representation. */
function summarize(bytes:Uint8Array,options?:Parameters<typeof BlueprintDocument.fromSment>[1]){
    const document=BlueprintDocument.fromSment(bytes,options);
    const entities=[];
    const pending:typeof document.root.children=[document.root];
    for(const entity of pending){
        entities.push({name:entity.name,regions:entity.segments.length,children:entity.children.length});
        pending.push(...entity.children);
    }
    return {entities,bytes:document.toBuffer()};
}

/** Keep one private preview by content revision. Custom options always request a new parse. */
export function blueprintPreview(){
    let last:{revision:string;value:ReturnType<typeof summarize>}|undefined;
    return {
        /** Release the cached archive and summary. */
        clear(){last=undefined;},
        /** Supply current bytes on every call, including after a file replacement. */
        inspect(input:Uint8Array,options?:Parameters<typeof BlueprintDocument.fromSment>[1]){
            const bytes=Buffer.from(input);
            const revision=documentRevision(bytes);
            if(!options&&last?.revision===revision){
                return {revision,reused:true,entities:structuredClone(last.value.entities),bytes:Buffer.from(last.value.bytes)};
            }
            const value=summarize(bytes,options);
            if(!options)last={revision,value:{entities:structuredClone(value.entities),bytes:Buffer.from(value.bytes)}};
            return {revision,reused:false,...value};
        }
    };
}
