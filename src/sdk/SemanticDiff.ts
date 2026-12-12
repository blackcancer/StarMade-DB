/** @fileoverview Compare decoded business values without changing source revisions. */
import {isDeepStrictEqual} from 'node:util';
import {decodeFleetCommand, decodeSystemResources, documentRevision, openDocument, type DatabaseProfile} from 'starmade-decoder';
import {ConfigurationError} from '../core/errors.js';

/** Normalize stack order and omit parser state and backing storage. */
function inventory(data:Uint8Array) {
    return openDocument(data,{format:'player-state'}).document.inventory.items
        .map(({slot,type,count,meta,group})=>({slot,type,count,meta,group}))
        .sort((a,b)=>a.slot-b.slot);
}

/** Compare logical contents and retain both exact revisions for conditional writes. */
export function semanticDiff(kind:'inventory'|'FLEETS.COMMAND'|'SYSTEMS.RESOURCES',a:Uint8Array,b:Uint8Array,
    profile:DatabaseProfile='current') {
    const beforeRevision=documentRevision(a),afterRevision=documentRevision(b);
    function compare<K extends typeof kind,T>(kind:K,decode:(input:Uint8Array)=>T) {
        const before=decode(a),after=decode(b);
        return {kind,beforeRevision,afterRevision,before,after,changed:!isDeepStrictEqual(before,after)};
    }
    switch(kind){
        case 'inventory':return compare(kind,inventory);
        case 'FLEETS.COMMAND':return compare(kind,data=>decodeFleetCommand(data,profile));
        case 'SYSTEMS.RESOURCES':return compare(kind,decodeSystemResources);
        default:throw new ConfigurationError('Unsupported semantic diff');
    }
}
