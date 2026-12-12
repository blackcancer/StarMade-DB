/** @fileoverview Explicit pool limits and anonymous startup measurements. */
import type {HSQLManagerConfiguration} from '../core/HSQLManager.js';
import {ConfigurationError} from '../core/errors.js';
import {leanModules} from './Scheduling.js';

/** Upper bounds for lazy pool expansion. */
const limits={minimal:1,interactive:2,map:3,analytics:2,bulk:1,balanced:2};

/** Named SDK connection presets. */
export type PoolProfile=keyof typeof limits;

/** Options consumed by the SDK before manager initialization. */
export type SDKConfiguration=HSQLManagerConfiguration & {
    /** Select a pool limit, leaving explicit connection settings intact. */
    poolProfile?:PoolProfile;
    /** Time a synthetic first query and retain startup metrics. */
    benchmarkStartup?:boolean;
};

/** Durations in milliseconds. Connection and module measurements are inclusive. */
export type StartupReport={
    /** World validation time. */
    worldMs:number;
    /** Total module setup time. */
    modulesMs:number;
    /** Connection manager initialization time. */
    connectionMs:number;
    /** JDBC factory setup, including classpath configuration. */
    factoryMs:number;
    /** Initial physical connection creation. */
    poolMs:number;
    /** Time from open until the query executor is ready. */
    readyMs:number;
    /** Elapsed time of the synthetic query. */
    firstQueryMs:number;
};

/** Resolve explicit overrides before constructing a manager. */
export function managerOptions({poolProfile,benchmarkStartup,...config}:SDKConfiguration){
    if(poolProfile===undefined)return config;
    if(!Object.hasOwn(limits,poolProfile))throw new ConfigurationError('Invalid pool profile');
    return {...config,connection:{poolSingleConnection:true,maxConcurrentConnections:limits[poolProfile],...config.connection},
        modules:poolProfile==='minimal'?leanModules(config.modules):config.modules};
}
