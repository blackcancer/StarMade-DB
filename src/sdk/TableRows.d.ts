/** @fileoverview Generated row contracts. Run node scripts/generate-sdk-types.mjs after building. */
/** Row projection types indexed by table and column name. */
export interface TableRows {
    /** Projected values in ENTITIES. */
    ENTITIES: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** UID as returned by the typed projection. */
        UID: string;
        /** X as returned by the typed projection. */
        X: number;
        /** Y as returned by the typed projection. */
        Y: number;
        /** Z as returned by the typed projection. */
        Z: number;
        /** TYPE as returned by the typed projection. */
        TYPE: number;
        /** NAME as returned by the typed projection. */
        NAME: string | null;
        /** FACTION as returned by the typed projection. */
        FACTION: number | null;
        /** CREATOR as returned by the typed projection. */
        CREATOR: string | null;
        /** LAST_MOD as returned by the typed projection. */
        LAST_MOD: string | null;
        /** SEED as returned by the typed projection. */
        SEED: string | null;
        /** TOUCHED as returned by the typed projection. */
        TOUCHED: boolean | null;
        /** LOCAL_POS as returned by the typed projection. */
        LOCAL_POS: string | null;
        /** DIM as returned by the typed projection. */
        DIM: string | null;
        /** GEN_ID as returned by the typed projection. */
        GEN_ID: number | null;
        /** DOCKED_TO as returned by the typed projection. */
        DOCKED_TO: string | null;
        /** DOCKED_ROOT as returned by the typed projection. */
        DOCKED_ROOT: string | null;
        /** SPAWNED_ONLY_IN_DB as returned by the typed projection. */
        SPAWNED_ONLY_IN_DB: boolean | null;
        /** TRACKED as returned by the typed projection. */
        TRACKED: boolean | null;
    };
    /** Projected values in PLAYERS. */
    PLAYERS: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** NAME as returned by the typed projection. */
        NAME: string;
        /** STARMADE_NAME as returned by the typed projection. */
        STARMADE_NAME: string;
        /** FACTION as returned by the typed projection. */
        FACTION: number;
        /** PERMISSION as returned by the typed projection. */
        PERMISSION: string;
    };
    /** Projected values in SECTORS. */
    SECTORS: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** X as returned by the typed projection. */
        X: number;
        /** Y as returned by the typed projection. */
        Y: number;
        /** Z as returned by the typed projection. */
        Z: number;
        /** TYPE as returned by the typed projection. */
        TYPE: number;
        /** NAME as returned by the typed projection. */
        NAME: string;
        /** ITEMS as returned by the typed projection. */
        ITEMS: string;
        /** PROTECTION as returned by the typed projection. */
        PROTECTION: number;
        /** STELLAR as returned by the typed projection. */
        STELLAR: number;
        /** TRANSIENT as returned by the typed projection. */
        TRANSIENT: boolean;
        /** LAST_REPLENISHED as returned by the typed projection. */
        LAST_REPLENISHED: string;
    };
    /** Projected values in SYSTEMS. */
    SYSTEMS: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** X as returned by the typed projection. */
        X: number;
        /** Y as returned by the typed projection. */
        Y: number;
        /** Z as returned by the typed projection. */
        Z: number;
        /** TYPE as returned by the typed projection. */
        TYPE: number;
        /** STARTTIME as returned by the typed projection. */
        STARTTIME: string | null;
        /** NAME as returned by the typed projection. */
        NAME: string | null;
        /** INFOS as returned by the typed projection. */
        INFOS: Int8Array;
        /** OWNER_UID as returned by the typed projection. */
        OWNER_UID: string | null;
        /** OWNER_FACTION as returned by the typed projection. */
        OWNER_FACTION: number;
        /** OWNER_X as returned by the typed projection. */
        OWNER_X: number;
        /** OWNER_Y as returned by the typed projection. */
        OWNER_Y: number;
        /** OWNER_Z as returned by the typed projection. */
        OWNER_Z: number;
        /** RESOURCES as returned by the typed projection. */
        RESOURCES: Int8Array;
    };
    /** Projected values in FLEETS. */
    FLEETS: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** FLAGSHIP_ID as returned by the typed projection. */
        FLAGSHIP_ID: string;
        /** PARENT_FLEET as returned by the typed projection. */
        PARENT_FLEET: string | null;
        /** NAME as returned by the typed projection. */
        NAME: string | null;
        /** OWNER as returned by the typed projection. */
        OWNER: string | null;
        /** MISSION_STRING as returned by the typed projection. */
        MISSION_STRING: string | null;
        /** COMMAND as returned by the typed projection. */
        COMMAND: Int8Array | null;
        /** FACTION_ACCESS as returned by the typed projection. */
        FACTION_ACCESS: number | null;
        /** SAVED_REMOTES as returned by the typed projection. */
        SAVED_REMOTES: Int8Array | null;
        /** COMBINED_TARGETING as returned by the typed projection. */
        COMBINED_TARGETING: boolean | null;
        /** MESSAGE_LOG as returned by the typed projection. */
        MESSAGE_LOG: string | null;
        /** COMBAT_SETTING as returned by the typed projection. */
        COMBAT_SETTING: string | null;
    };
    /** Projected values in FLEET_MEMBERS. */
    FLEET_MEMBERS: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** FLEET_ID as returned by the typed projection. */
        FLEET_ID: string;
        /** ENTITY_ID as returned by the typed projection. */
        ENTITY_ID: string;
        /** MISSION_STRING as returned by the typed projection. */
        MISSION_STRING: string | null;
        /** LIST_INDEX as returned by the typed projection. */
        LIST_INDEX: number;
        /** DOCKED_TO as returned by the typed projection. */
        DOCKED_TO: string;
        /** CARGO_CAPACITY as returned by the typed projection. */
        CARGO_CAPACITY: number;
        /** FACTION as returned by the typed projection. */
        FACTION: number;
    };
    /** Projected values in TRADE_NODES. */
    TRADE_NODES: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** SEC_X as returned by the typed projection. */
        SEC_X: number;
        /** SEC_Y as returned by the typed projection. */
        SEC_Y: number;
        /** SEC_Z as returned by the typed projection. */
        SEC_Z: number;
        /** PLAYER as returned by the typed projection. */
        PLAYER: string;
        /** STATION_NAME as returned by the typed projection. */
        STATION_NAME: string;
        /** FACTION as returned by the typed projection. */
        FACTION: number;
        /** PERMISSION as returned by the typed projection. */
        PERMISSION: string;
        /** ITEMS as returned by the typed projection. */
        ITEMS: Int8Array;
        /** VOLUME as returned by the typed projection. */
        VOLUME: number;
        /** CAPACITY as returned by the typed projection. */
        CAPACITY: number;
        /** CREDITS as returned by the typed projection. */
        CREDITS: string;
    };
    /** Projected values in EFFECTS. */
    EFFECTS: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** ENTITY_ID as returned by the typed projection. */
        ENTITY_ID: string;
        /** TYPE as returned by the typed projection. */
        TYPE: number;
        /** EFFECT_UID as returned by the typed projection. */
        EFFECT_UID: string | null;
    };
    /** Projected values in FTL. */
    FTL: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** FROM_X as returned by the typed projection. */
        FROM_X: number;
        /** FROM_Y as returned by the typed projection. */
        FROM_Y: number;
        /** FROM_Z as returned by the typed projection. */
        FROM_Z: number;
        /** FROM_X_LOC as returned by the typed projection. */
        FROM_X_LOC: number;
        /** FROM_Y_LOC as returned by the typed projection. */
        FROM_Y_LOC: number;
        /** FROM_Z_LOC as returned by the typed projection. */
        FROM_Z_LOC: number;
        /** FROM_UID as returned by the typed projection. */
        FROM_UID: string;
        /** TO_X as returned by the typed projection. */
        TO_X: number;
        /** TO_Y as returned by the typed projection. */
        TO_Y: number;
        /** TO_Z as returned by the typed projection. */
        TO_Z: number;
        /** TO_X_LOC as returned by the typed projection. */
        TO_X_LOC: number;
        /** TO_Y_LOC as returned by the typed projection. */
        TO_Y_LOC: number;
        /** TO_Z_LOC as returned by the typed projection. */
        TO_Z_LOC: number;
        /** TO_UID as returned by the typed projection. */
        TO_UID: string;
        /** TYPE as returned by the typed projection. */
        TYPE: number;
        /** PERMISSION as returned by the typed projection. */
        PERMISSION: number;
    };
    /** Projected values in MINES. */
    MINES: {
        /** ID as returned by the typed projection. */
        ID: number;
        /** OWNER as returned by the typed projection. */
        OWNER: string;
        /** FACTION as returned by the typed projection. */
        FACTION: number;
        /** HP as returned by the typed projection. */
        HP: number;
        /** COMPOSITION as returned by the typed projection. */
        COMPOSITION: string;
        /** SECTOR_X as returned by the typed projection. */
        SECTOR_X: number;
        /** SECTOR_Y as returned by the typed projection. */
        SECTOR_Y: number;
        /** SECTOR_Z as returned by the typed projection. */
        SECTOR_Z: number;
        /** LOCAL_X as returned by the typed projection. */
        LOCAL_X: number;
        /** LOCAL_Y as returned by the typed projection. */
        LOCAL_Y: number;
        /** LOCAL_Z as returned by the typed projection. */
        LOCAL_Z: number;
        /** CREATION_DATE as returned by the typed projection. */
        CREATION_DATE: string;
        /** ARMED as returned by the typed projection. */
        ARMED: boolean;
        /** ARMED_IN_SECS as returned by the typed projection. */
        ARMED_IN_SECS: number;
        /** AMMO as returned by the typed projection. */
        AMMO: number;
    };
    /** Projected values in NPC_STATS. */
    NPC_STATS: {
        /** ID as returned by the typed projection. */
        ID: number;
        /** SYS_X as returned by the typed projection. */
        SYS_X: number;
        /** SYS_Y as returned by the typed projection. */
        SYS_Y: number;
        /** SYS_Z as returned by the typed projection. */
        SYS_Z: number;
        /** FLEET_SPAWNS as returned by the typed projection. */
        FLEET_SPAWNS: number | null;
        /** ENTITY_SPAWNS as returned by the typed projection. */
        ENTITY_SPAWNS: number | null;
    };
    /** Projected values in PLAYER_MESSAGES. */
    PLAYER_MESSAGES: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** SENDER as returned by the typed projection. */
        SENDER: string;
        /** RECEIVER as returned by the typed projection. */
        RECEIVER: string;
        /** TOPIC as returned by the typed projection. */
        TOPIC: string;
        /** MESSAGE as returned by the typed projection. */
        MESSAGE: string;
        /** SENT as returned by the typed projection. */
        SENT: string;
        /** READ as returned by the typed projection. */
        READ: boolean | null;
        /** ATT_ID as returned by the typed projection. */
        ATT_ID: string | null;
    };
    /** Projected values in TRADE_HISTORY. */
    TRADE_HISTORY: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** FROM_ID as returned by the typed projection. */
        FROM_ID: string;
        /** TO_ID as returned by the typed projection. */
        TO_ID: string;
        /** FROM_OWNER as returned by the typed projection. */
        FROM_OWNER: string;
        /** TO_OWNER as returned by the typed projection. */
        TO_OWNER: string;
        /** FROM_FACTION_ID as returned by the typed projection. */
        FROM_FACTION_ID: number;
        /** TO_FACTION_ID as returned by the typed projection. */
        TO_FACTION_ID: number;
        /** TOTAL_COST as returned by the typed projection. */
        TOTAL_COST: string;
        /** DELIVERY_COST as returned by the typed projection. */
        DELIVERY_COST: string;
        /** SENT as returned by the typed projection. */
        SENT: string;
        /** RECEIVED as returned by the typed projection. */
        RECEIVED: string;
        /** VOLUME as returned by the typed projection. */
        VOLUME: number;
        /** SUCCESS as returned by the typed projection. */
        SUCCESS: boolean;
    };
    /** Projected values in VISIBILITY. */
    VISIBILITY: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** X as returned by the typed projection. */
        X: number;
        /** Y as returned by the typed projection. */
        Y: number;
        /** Z as returned by the typed projection. */
        Z: number;
        /** TIMESTAMP as returned by the typed projection. */
        TIMESTAMP: string | null;
    };
    /** Projected values in SECTORS_ITEMS. */
    SECTORS_ITEMS: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** ITEMS as returned by the typed projection. */
        ITEMS: Int8Array;
    };
    /** Projected values in ID_GEN_TABLE. */
    ID_GEN_TABLE: {
        /** ID as returned by the typed projection. */
        ID: string;
        /** ID_GEN as returned by the typed projection. */
        ID_GEN: string;
    };
}
/** Primary keys indexed by SDK table name. */
export interface TableKeys {
    /** Complete primary key for ENTITIES. */
    ENTITIES: Pick<TableRows['ENTITIES'], "ID">;
    /** Complete primary key for PLAYERS. */
    PLAYERS: Pick<TableRows['PLAYERS'], "ID">;
    /** Complete primary key for SECTORS. */
    SECTORS: Pick<TableRows['SECTORS'], "ID">;
    /** Complete primary key for SYSTEMS. */
    SYSTEMS: Pick<TableRows['SYSTEMS'], "ID">;
    /** Complete primary key for FLEETS. */
    FLEETS: Pick<TableRows['FLEETS'], "ID">;
    /** Complete primary key for FLEET_MEMBERS. */
    FLEET_MEMBERS: Pick<TableRows['FLEET_MEMBERS'], "ID">;
    /** Complete primary key for TRADE_NODES. */
    TRADE_NODES: Pick<TableRows['TRADE_NODES'], "ID">;
    /** Complete primary key for EFFECTS. */
    EFFECTS: Pick<TableRows['EFFECTS'], "ID">;
    /** Complete primary key for FTL. */
    FTL: Pick<TableRows['FTL'], "ID">;
    /** Complete primary key for MINES. */
    MINES: Pick<TableRows['MINES'], "ID">;
    /** Complete primary key for NPC_STATS. */
    NPC_STATS: Pick<TableRows['NPC_STATS'], "ID" | "SYS_X" | "SYS_Y" | "SYS_Z">;
    /** Complete primary key for PLAYER_MESSAGES. */
    PLAYER_MESSAGES: Pick<TableRows['PLAYER_MESSAGES'], "ID">;
    /** Complete primary key for TRADE_HISTORY. */
    TRADE_HISTORY: Pick<TableRows['TRADE_HISTORY'], "ID">;
    /** Complete primary key for VISIBILITY. */
    VISIBILITY: Pick<TableRows['VISIBILITY'], "ID" | "X" | "Y" | "Z">;
    /** Complete primary key for SECTORS_ITEMS. */
    SECTORS_ITEMS: Pick<TableRows['SECTORS_ITEMS'], "ID">;
    /** Complete primary key for ID_GEN_TABLE. */
    ID_GEN_TABLE: Pick<TableRows['ID_GEN_TABLE'], "ID">;
}
