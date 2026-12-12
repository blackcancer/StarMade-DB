/** @fileoverview Shared atomic NPC counter updates for controllers and write sessions. */
import {ConfigurationError} from './errors.js';
import type {TransactionContext} from './modules/transactions/TransactionContext.js';

/** Check a StarMade integer key or coordinate before sending it to the driver. */
export function integer(value:number) {
    if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
        throw new ConfigurationError('Expected a signed 32-bit integer');
    return value;
}

/** Add to a single counter identified by the faction and all three system coordinates. */
export async function incrementNPC(tx:TransactionContext,key:{ID:number;SYS_X:number;SYS_Y:number;SYS_Z:number},
    counter:'FLEET_SPAWNS'|'ENTITY_SPAWNS',amount:number) {
    if(!['FLEET_SPAWNS','ENTITY_SPAWNS'].includes(counter)||integer(amount)<1)
        throw new ConfigurationError('Invalid NPC increment');
    const args=[key.ID,key.SYS_X,key.SYS_Y,key.SYS_Z].map(integer);
    return tx.execute(`MERGE INTO NPC_STATS N USING (VALUES(CAST(? AS INTEGER),CAST(? AS INTEGER),
        CAST(? AS INTEGER),CAST(? AS INTEGER),CAST(? AS INTEGER),CAST(? AS INTEGER))) AS S(I,X,Y,Z,F,E)
        ON N.ID=S.I AND N.SYS_X=S.X AND N.SYS_Y=S.Y AND N.SYS_Z=S.Z
        WHEN MATCHED THEN UPDATE SET ${counter}=COALESCE(N.${counter},0)+S.${counter==='FLEET_SPAWNS'?'F':'E'}
        WHEN NOT MATCHED THEN INSERT (ID,SYS_X,SYS_Y,SYS_Z,FLEET_SPAWNS,ENTITY_SPAWNS)
        VALUES(S.I,S.X,S.Y,S.Z,S.F,S.E)`,
        [...args,counter==='FLEET_SPAWNS'?amount:0,counter==='ENTITY_SPAWNS'?amount:0]);
}
