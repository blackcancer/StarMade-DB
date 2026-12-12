import {scope,dependency,publish} from '../../CacheScope.js';
import { serialize } from 'node:v8';
import { createHash, randomUUID } from 'node:crypto';
/**
 * QueryExecutor Module
 * 
 * Core query execution engine for StarMade HSQLDB operations.
 * Handles SQL query execution with connection pooling, caching,
 * performance monitoring, and error handling.
 * 
 * @author InitSysRev
 * @version 1.0.0
 */

import { BaseModule, type HSQLManager } from '../../HSQLManager.js';
import { ConnectionManager } from '../connection/ConnectionManager.js';
import { CacheManager } from '../cache/CacheManager.js';
import { PerformanceMonitor } from '../performance/PerformanceMonitor.js';
import { QueryValidator } from './QueryValidator.js';
import { ParameterizedQuery } from './ParameterizedQuery.js';
import { type JDBCConnection, type JDBCQueryResult } from '../connection/JDBCConnectionFactory.js';
import { createModuleLogger, type ModuleLogger } from '../logging/Logger.js';
import { 
    HSQLDBError, 
    ModuleNotInitializedError, 
    ConfigurationError,
    ModuleAlreadyInitializedError,
    ConcurrentQueryLimitError,
    ValidationError,
    createErrorFromJDBC
} from '../../errors.js';
import { 
    ModuleEventEmitterImpl,
    ModuleEvent, 
    QueryEvent,
    createEventData,
    type ModuleEventEmitter,
    type ModuleEventListener
} from '../../events.js';

// =============================================================================
// TYPES AND INTERFACES
// =============================================================================

/**
 * Query execution configuration
 */
export interface QueryExecutionConfig {
    /** Use bounded JVM blocks for ordinary reads when supported. Streams already use blocks. */
    batchRows?: boolean;
    /** Preserve nullable primitives and return DECIMAL/NUMERIC as text. */
    exactValues?: boolean;
    /** Query timeout in milliseconds */
    timeoutMs?: number;
    /** Additional deterministic SQL functions audited by the caller for this read. */
    cacheFunctions?: readonly string[];
    /** Enable query result caching */
    enableCaching?: boolean;
    /** Cache TTL for this query (overrides default) */
    cacheTtl?: number;
    /** Maximum result set size */
    maxResultSize?: number;
    /** Enable performance metrics collection */
    enableMetrics?: boolean;
    /** Query execution context/metadata */
    context?: Record<string, any>;
    /** Connection preference (auto, read-only, read-write) */
    connectionMode?: 'auto' | 'read-only' | 'read-write';
}

/** Cursor controls scoped to one streaming request. */
export interface StreamOptions extends QueryExecutionConfig {
    /** Positional SQL bindings. */
    parameters?: readonly unknown[];
    /** Reject connections without cursor support before executing SQL. */
    requireCursor?: boolean;
    /** One wall-clock budget for validation, pool admission, driver work and consumer pauses. */
    deadlineMs?: number;
    /** Interrupt pool waits and request cancellation of an active native cursor. */
    signal?: AbortSignal;
    /** Maximum waiting borrowers tolerated by this request. */
    maxQueue?: number;
}

/**
 * Query execution result
 */
export interface QueryExecutionResult extends JDBCQueryResult {
    /** Query execution metadata */
    metadata: {
        /** Actual execution time in milliseconds */
        executionTime: number;
        /** Whether result came from cache */
        fromCache: boolean;
        /** Cache key used (if cached) */
        cacheKey?: string;
        /** Connection used for execution */
        connectionId?: string;
        /** Query hash for tracking */
        queryHash: string;
        /** Row count (for non-SELECT queries) */
        affectedRows?: number;
        /** Streaming delivery path, omitted on regular reads. */
        source?: 'cursor' | 'materialized';
        /** Execution plan (if available) */
        executionPlan?: string;
    };
}

/**
 * Query execution statistics
 */
export interface QueryExecutionStats {
    /** Total queries executed */
    totalExecuted: number;
    /** Total execution time */
    totalExecutionTime: number;
    /** Average execution time */
    averageExecutionTime: number;
    /** Cache hit ratio */
    cacheHitRatio: number;
    /** Error rate */
    errorRate: number;
    /** Slowest queries */
    slowestQueries: Array<{
        query: string;
        executionTime: number;
        timestamp: Date;
    }>;
    /** Most frequent queries */
    frequentQueries: Array<{
        query: string;
        executionCount: number;
        totalTime: number;
        averageTime: number;
    }>;
}

/**
 * QueryExecutor configuration
 */
export interface QueryExecutorConfig {
    /** Default query timeout in milliseconds */
    defaultTimeoutMs: number;
    /** Maximum concurrent queries */
    maxConcurrentQueries: number;
    /** Enable query result caching */
    enableCaching: boolean;
    /** Default cache TTL in milliseconds */
    defaultCacheTtl: number;
    /** Maximum cached result size */
    maxCacheSize: number;
    /** Enable query performance tracking */
    enablePerformanceTracking: boolean;
    /** Enable query logging */
    enableQueryLogging: boolean;
    /** Maximum result set size */
    maxResultSize: number;
    /** Enable execution plan collection */
    enableExecutionPlan: boolean;
}

/**
 * Query cache entry
 */
interface QueryCacheEntry {
    /** Cached result */
    result: JDBCQueryResult;
    /** Cache timestamp */
    timestamp: Date;
    /** TTL in milliseconds */
    ttl: number;
    /** Query hash */
    queryHash: string;
    /** Hit count */
    hitCount: number;
    /** Result size in bytes (estimated) */
    sizeBytes: number;
}

/**
 * Query tracking entry
 */
interface QueryTrackingEntry {
    /** SQL query */
    query: string;
    /** Query hash */
    hash: string;
    /** Execution count */
    executionCount: number;
    /** Total execution time */
    totalTime: number;
    /** Last execution time */
    lastExecutionTime: number;
    /** First seen timestamp */
    firstSeen: Date;
    /** Last seen timestamp */
    lastSeen: Date;
    /** Error count */
    errorCount: number;
}

// =============================================================================
// QUERYEXECUTOR CLASS
// =============================================================================

/**
 * QueryExecutor - Core SQL query execution engine
 * 
 * Features:
 * - Connection pooling integration
 * - Query result caching
 * - Performance monitoring
 * - Error handling and recovery
 * - Query tracking and statistics
 * - Event emission for metrics
 */
export class QueryExecutor implements BaseModule, ModuleEventEmitter<ModuleEvent | QueryEvent> {
    /** Stable module identifier used when registering and looking up the module. */
    public readonly name = 'query-executor';
    /** Version of this module implementation. */
    public readonly version = '1.0.0';
    /** Whether initialization completed and the module is available for use. */
    public get isInitialized(): boolean { return this._initialized; }

    /** Whether initialization completed successfully. */
    private _initialized = false;
    /** Owning manager used to resolve configuration and module dependencies. */
    private manager?: HSQLManager;
    /** Module logger for operation context and diagnostic errors. */
    private logger: ModuleLogger | null = null;
    /** Emitter that dispatches this module’s lifecycle and operation events. */
    private eventEmitter: ModuleEventEmitterImpl<ModuleEvent | QueryEvent>;
    /** Connection pool module used to borrow and release JDBC sessions. */
    private connectionManager: ConnectionManager | null = null;
    /** Cache module used to store and invalidate shared results. */
    private cacheManager: CacheManager | null = null;
    /** Performance module that receives query and operation measurements. */
    private performanceMonitor: PerformanceMonitor | null = null;
    /** Validator used to check SQL before execution. */
    private queryValidator: QueryValidator | null = null;
    /** Module responsible for validating and binding parameterized statements. */
    private parameterizedQuery: ParameterizedQuery | null = null;

    // Configuration
    /** Effective configuration applied to this instance. */
    private config: QueryExecutorConfig = {
        defaultTimeoutMs: 30000,
        maxConcurrentQueries: 10,
        enableCaching: true,
        defaultCacheTtl: 300000, // 5 minutes
        maxCacheSize: 100 * 1024 * 1024, // 100MB
        enablePerformanceTracking: true,
        enableQueryLogging: false,
        maxResultSize: 50000, // 50K rows max
        enableExecutionPlan: false
    };

    // Internal state
    /** Invalidation epoch preventing in-flight reads from repopulating an obsolete cache. */
    private cacheGeneration = 0;
    /** Aggregate outcomes for this executor, independent of result and query contents. */
    private readonly decisions = {hits:0,misses:0,bypasses:0,expired:0,admitted:0,evicted:0,invalidations:0};
    /** Cached query results indexed by exact SQL and result options. */
    private queryCache = new Map<string, QueryCacheEntry>();
    /** Estimated resident bytes, updated on every insertion and removal. */
    private residentBytes = 0;
    /** Total failed calls, independent of bounded tracking history. */
    private failures = 0;
    /** Cache hits since initialization, including entries since evicted. */
    private hits = 0;

    /** Tracked query execution records. */
    private queryTracking = new Map<string, QueryTrackingEntry>();
    /** In-flight executions indexed by a unique invocation identifier. */
    private activeQueries = new Set<string>();
    /** Aggregated query execution statistics. */
    private queryStats: QueryExecutionStats = {
        totalExecuted: 0,
        totalExecutionTime: 0,
        averageExecutionTime: 0,
        cacheHitRatio: 0,
        errorRate: 0,
        slowestQueries: [],
        frequentQueries: []
    };

    /** Timer that periodically removes expired tracking and cache entries. */
    private cleanupInterval: NodeJS.Timeout | null = null;

    // =============================================================================
    // CONSTRUCTOR
    // =============================================================================

    /**
     * Create a new QueryExecutor instance
     */
    constructor() {
        this.logger = createModuleLogger('QueryExecutor');
        this.eventEmitter = new ModuleEventEmitterImpl(this.logger, 'QueryExecutor');

        // Initialize event listeners for both module and query events
        this.eventEmitter.initializeEvents([
            ...Object.values(ModuleEvent),
            ...Object.values(QueryEvent)
        ]);
    }

    // =============================================================================
    // LIFECYCLE METHODS
    // =============================================================================

    /**
     * Initialize QueryExecutor with HSQLManager
     */
    public async initialize(manager: HSQLManager): Promise<void> {
        if (this._initialized) {
            throw new ModuleAlreadyInitializedError('QueryExecutor', {
                operation: 'initialize'
            });
        }

        if (!manager) {
            throw new ConfigurationError('Manager parameter is required for QueryExecutor initialization');
        }

        try {
            this.manager = manager;
            
            // Initialize logger
            this.logger = createModuleLogger(this.name);
            this.logger.info('Initializing QueryExecutor...');

            // Auto-discover ConnectionManager (required)
            this.connectionManager = manager.getModule<ConnectionManager>('connection-manager') || null;
            if (!this.connectionManager || !this.connectionManager.isInitialized) {
                throw new ConfigurationError('ConnectionManager is required but not found or not initialized');
            }

            // Auto-discover optional modules
            this.cacheManager = manager.getModule<CacheManager>('cache-manager') || null;
            this.performanceMonitor = manager.getModule<PerformanceMonitor>('performance-monitor') || null;
            this.queryValidator = manager.getModule<QueryValidator>('query-validator') || null;
            this.parameterizedQuery = manager.getModule<ParameterizedQuery>('parameterized-query') || null;

            // Start cleanup interval
            this.startCleanupInterval();

            this._initialized = true;
            this.logger.info('QueryExecutor initialized successfully');

            // Emit initialization event
            this.emit(ModuleEvent.INITIALIZED, createEventData('query-executor-initialized', {
                module: this.name,
                version: this.version,
                config: this.config,
                hasCache: !!this.cacheManager,
                hasPerformanceMonitor: !!this.performanceMonitor,
                hasQueryValidator: !!this.queryValidator,
                hasParameterizedQuery: !!this.parameterizedQuery
            }, this.name));

        } catch (error) {
            this.logger?.error('Failed to initialize QueryExecutor', { error });
            throw new HSQLDBError(
                `Failed to initialize ${this.name}: ${error instanceof Error ? error.message : String(error)}`,
                'INIT_ERROR'
            );
        }
    }

    /**
     * Destroy QueryExecutor and cleanup resources
     */
    public async destroy(): Promise<void> {
        if (!this._initialized) {
            return; // Already destroyed or never initialized
        }

        this.logger?.info('Destroying QueryExecutor...');

        try {
            // Stop cleanup interval
            if (this.cleanupInterval) {
                clearInterval(this.cleanupInterval);
                this.cleanupInterval = null;
            }

            // Clear caches and tracking
            this.residentBytes = this.failures = this.hits = 0;
            this.queryCache.clear();
            this.queryTracking.clear();
            this.activeQueries.clear();

            // Reset statistics
            this.queryStats = {
                totalExecuted: 0,
                totalExecutionTime: 0,
                averageExecutionTime: 0,
                cacheHitRatio: 0,
                errorRate: 0,
                slowestQueries: [],
                frequentQueries: []
            };

            // Clear module references
            this.connectionManager = null;
            this.cacheManager = null;
            this.performanceMonitor = null;
            this.queryValidator = null;
            this.parameterizedQuery = null;

            this._initialized = false;
            this.logger?.info('QueryExecutor destroyed successfully');

            // Emit destruction event
            this.emit(ModuleEvent.DESTROYED, {
                module: this.name,
                version: this.version
            });

        } catch (error) {
            this.logger?.error('Error during QueryExecutor destruction', { error });
            throw error;
        } finally {
            this.logger = null;
        }
    }

    // =============================================================================
    // QUERY EXECUTION METHODS
    // =============================================================================

    /**
     * Execute a SQL query
     */
    public async executeQuery(
        sql: string, 
        config?: QueryExecutionConfig
    ): Promise<QueryExecutionResult> {
        if (!this._initialized) {
            throw new ModuleNotInitializedError('QueryExecutor', 'executeQuery');
        }

        if (!sql || typeof sql !== 'string') {
            throw new ConfigurationError('SQL query is required and must be a string');
        }

        const executionConfig = { ...this.config, ...config };
        const queryHash = this.generateQueryHash(JSON.stringify([sql, executionConfig.maxResultSize, Boolean(executionConfig.exactValues),scope(this.manager).version(dependency(sql))]));
        const executionId = randomUUID();
        const cacheGeneration = this.cacheGeneration;
        const startTime = Date.now();

        this.logger?.debug('Executing query', { 
            sql: sql.substring(0, 100) + (sql.length > 100 ? '...' : ''),
            queryHash,
            config: executionConfig 
        });

        try {
            await this.validateQuery(sql);

            // Check concurrent query limit
            if (this.activeQueries.size >= executionConfig.maxConcurrentQueries) {
                throw new ConcurrentQueryLimitError(
                    executionConfig.maxConcurrentQueries,
                    this.activeQueries.size
                );
            }

            // Add to active queries
            this.activeQueries.add(executionId);

            // Check cache first (if enabled)
            const eligible = executionConfig.enableCaching && this.canCacheQuery(sql, executionConfig.cacheFunctions);
            if (!eligible) this.decisions.bypasses++;
            if (eligible) {
                const cachedResult = this.getCachedResult(sql, queryHash);
                if (cachedResult) {
                    this.activeQueries.delete(executionId);
                    this.updateQueryStats(sql, queryHash, Date.now() - startTime, true);
                    
                    return {
                        ...structuredClone(cachedResult.result),
                        metadata: {
                            executionTime: Date.now() - startTime,
                            fromCache: true,
                            cacheKey: queryHash,
                            queryHash: queryHash,
                            affectedRows: cachedResult.result.rows.length
                        }
                    };
                }
            }

            // Execute query
            const result = await this.executeWithCacheInvalidation(sql, () => this.executeQueryInternal(sql, executionConfig),false);
            const executionTime = Date.now() - startTime;

            // Cache result if applicable
            if (cacheGeneration === this.cacheGeneration && eligible && this.shouldCacheResult(result)) {
                this.cacheResult(sql, queryHash, result, executionConfig.cacheTtl || executionConfig.defaultCacheTtl);
            }

            // Update statistics
            this.updateQueryStats(sql, queryHash, executionTime, false);

            // Emit query executed event
            this.emit(QueryEvent.QUERY_COMPLETED, {
                sql: sql.substring(0, 200),
                queryHash,
                executionTime,
                fromCache: false,
                rowCount: result.rows?.length || 0,
                success: true
            });

            // Record performance metrics
            if (this.performanceMonitor) {
                this.performanceMonitor.recordMetric({
                    type: 'QUERY_TIME' as any,
                    value: executionTime,
                    unit: 'ms',
                    timestamp: new Date(),
                    source: this.name,
                    context: {
                        queryType: this.detectQueryType(sql),
                        queryHash,
                        cached: false
                    }
                });
            }

            return {
                ...result,
                metadata: {
                    executionTime,
                    fromCache: false,
                    queryHash: queryHash,
                    connectionId: 'auto',
                    affectedRows: result.rows?.length || 0
                }
            };

        } catch (error) {
            this.activeQueries.delete(executionId);
            const executionTime = Date.now() - startTime;
            
            this.logger?.error('Query execution failed', { 
                sql: sql.substring(0, 100),
                queryHash,
                executionTime,
                error 
            });

            // Update error statistics
            this.updateQueryStats(sql, queryHash, executionTime, false, true);

            // Emit query error event
            this.emit(QueryEvent.QUERY_FAILED, {
                sql: sql.substring(0, 200),
                queryHash,
                executionTime,
                error: (error as Error).message,
                success: false
            });

            if (error instanceof HSQLDBError) throw error;
            throw createErrorFromJDBC(sql, error, undefined, {
                queryHash,
                executionTime,
                operation: 'executeQuery'
            });
        } finally {
            this.activeQueries.delete(executionId);
        }
    }

    /**
     * Execute multiple queries in sequence
     */
    public async executeQueries(
        queries: string[],
        config?: QueryExecutionConfig
    ): Promise<QueryExecutionResult[]> {
        if (!this._initialized) {
            throw new ModuleNotInitializedError('QueryExecutor', 'executeQueries');
        }

        if (!Array.isArray(queries) || queries.length === 0) {
            throw new ConfigurationError('Queries array is required and must not be empty');
        }

        const results: QueryExecutionResult[] = [];
        
        for (const sql of queries) {
            const result = await this.executeQuery(sql, config);
            results.push(result);
        }

        return results;
    }

    /**
     * Execute a query with streaming results (for large result sets)
     */
    public async* executeStreamingQuery(
        sql: string,
        batchSize: number = 1000,
        config?: StreamOptions
    ): AsyncGenerator<QueryExecutionResult, void, unknown> {
        if (!this._initialized) {
            throw new ModuleNotInitializedError('QueryExecutor', 'executeStreamingQuery');
        }

        if (!Number.isSafeInteger(batchSize) || batchSize <= 0) {
            throw new ConfigurationError('Streaming batch size must be a positive safe integer', ['batchSize']);
        }
        if (typeof sql !== 'string' || !/^\s*(SELECT|WITH|SHOW|VALUES|TABLE|EXPLAIN)\b/i.test(sql)) {
            throw new ConfigurationError('Streaming requires a result-producing SQL statement');
        }
        const {signal:caller,parameters = [],requireCursor,maxQueue,deadlineMs} = config ?? {};
        if (deadlineMs !== undefined && (!Number.isSafeInteger(deadlineMs) || deadlineMs<1 || deadlineMs>2147483647))
            throw new ConfigurationError('Invalid stream deadline');
        const timer = deadlineMs === undefined ? undefined : AbortSignal.timeout(deadlineMs);
        const signal = timer && caller ? AbortSignal.any([timer,caller]) : timer ?? caller;
        const expires=deadlineMs===undefined?Infinity:performance.now()+deadlineMs;
        /** Enforce elapsed time even while synchronous conversion delays the abort timer. */
        const checkDeadline=()=>{
            signal?.throwIfAborted();
            if(performance.now()>=expires)throw new DOMException('Stream deadline exceeded','TimeoutError');
        };
        checkDeadline();
        await this.validateQuery(sql);
        checkDeadline();
        const executionConfig = { ...this.config, ...config };
        if (this.activeQueries.size >= executionConfig.maxConcurrentQueries) {
            throw new ConcurrentQueryLimitError(executionConfig.maxConcurrentQueries, this.activeQueries.size);
        }
        const executionId = randomUUID();
        const queryHash = this.generateQueryHash(JSON.stringify([sql, executionConfig.maxResultSize, Boolean(executionConfig.exactValues)]));
        const start = Date.now();
        this.activeQueries.add(executionId);
        let connection: JDBCConnection | undefined;
        let rowCount = 0;
        try {
            connection = await this.getConnection(executionConfig.connectionMode,{signal,maxQueue});
            checkDeadline();
            if (requireCursor && !connection.stream) throw new ConfigurationError('This connection has no cursor');
            const options = {
                timeoutMs: executionConfig.timeoutMs ?? executionConfig.defaultTimeoutMs,
                maxRows: executionConfig.maxResultSize,
                ...(signal ? {signal} : {}),
                ...(parameters.length ? {parameters} : {}),
                ...(executionConfig.exactValues ? {exactValues: true} : {})
            };
            const batches = connection.stream
                ? connection.stream(sql, batchSize, options)
                : this.sliceResult(await connection.execute(sql, [...parameters], options), batchSize, options.maxRows);
            for await (const batch of batches) {
                checkDeadline();
                rowCount += batch.rows.length;
                yield {
                    ...batch,
                    metadata: { source:connection.stream ? 'cursor' : 'materialized', executionTime: Date.now() - start, fromCache: false, queryHash, affectedRows: batch.rows.length }
                };
                checkDeadline();
            }
            checkDeadline();
            const elapsed = Date.now() - start;
            this.updateQueryStats(sql, queryHash, elapsed, false);
            this.emit(QueryEvent.QUERY_COMPLETED, {
                sql: sql.substring(0, 200), queryHash, executionTime: elapsed, fromCache: false, rowCount, success: true
            });
        } catch (error) {
            this.updateQueryStats(sql, queryHash, Date.now() - start, false, true);
            checkDeadline();
            if (error instanceof HSQLDBError) throw error;
            throw createErrorFromJDBC(sql, error);
        } finally {
            this.activeQueries.delete(executionId);
            if (connection) await this.releaseConnection(connection);
        }
    }

    /** Adapt a third-party connection that only exposes materialized results. */
    private *sliceResult(result: JDBCQueryResult, batchSize: number, maxRows: number): Generator<JDBCQueryResult> {
        const rows = result.rows.slice(0, maxRows);
        for (let i = 0; i < rows.length; i += batchSize) {
            yield { ...result, rows: rows.slice(i, i + batchSize) };
        }
    }

    /** Apply identical SQL validation to streaming and materialized queries. */
    private async validateQuery(sql: string): Promise<void> {
        // Validate query if QueryValidator is available
        if (this.queryValidator) {
            try {
                const validationResult = await this.queryValidator.validateQuery(sql);

                if (!validationResult.isValid) {
                    const errors = validationResult.errors.map(e => e.message).join('; ');
                    throw new ValidationError(
                        'query_validation',
                        sql.substring(0, 100),
                        errors,
                        `Query validation failed: ${errors}`,
                        { validationResult }
                    );
                }

                // Log security issues as warnings
                if (validationResult.securityIssues.length > 0) {
                    this.logger?.warn('Query security issues detected', {
                        sql: sql.substring(0, 100),
                        securityIssues: validationResult.securityIssues
                    });
                }

                // Log performance hints
                if (validationResult.performanceHints.length > 0) {
                    this.logger?.debug('Query performance hints', {
                        sql: sql.substring(0, 100),
                        performanceHints: validationResult.performanceHints
                    });
                }
            } catch (validationError) {
                this.logger?.warn('Query validation failed; execution rejected', {
                    sql: sql.substring(0, 100),
                    validationError: validationError instanceof Error ? validationError.message : String(validationError)
                });
                throw validationError;
            }
        }
    }

    /**
     * Execute a parameterized query (safer alternative to regular executeQuery)
     */
    public async executeParameterizedQuery(
        sql: string,
        parameters: any[],
        config?: QueryExecutionConfig
    ): Promise<QueryExecutionResult> {
        if (!this._initialized) {
            throw new ModuleNotInitializedError('QueryExecutor', 'executeParameterizedQuery');
        }

        if (!this.parameterizedQuery) {
            throw new ConfigurationError('ParameterizedQuery module required for parameterized queries');
        }

        const startTime = Date.now();
        const queryHash = this.generateQueryHash(sql + JSON.stringify(parameters));

        this.logger?.debug('Executing parameterized query', { 
            sql: sql.substring(0, 100) + (sql.length > 100 ? '...' : ''),
            parameterCount: parameters.length,
            queryHash
        });

        try {
            // Execute using ParameterizedQuery module
            const result = await this.executeWithCacheInvalidation(sql, () => this.parameterizedQuery!.execute(sql, parameters, {
                timeoutMs: config?.timeoutMs
            }));

            const executionTime = Date.now() - startTime;

            // Update statistics
            this.updateQueryStats(sql, queryHash, executionTime, false);

            // Emit query completed event
            this.emit(QueryEvent.QUERY_COMPLETED, {
                sql: sql.substring(0, 200),
                queryHash,
                executionTime,
                fromCache: false,
                rowCount: result.rows?.length || 0,
                success: true,
                parameterized: true
            });

            // Convert ParameterizedQuery result to QueryExecutionResult
            return {
                columns: result.columns,
                rows: result.rows,
                executionTime,
                metadata: {
                    executionTime,
                    fromCache: false,
                    queryHash,
                    connectionId: 'parameterized',
                    affectedRows: result.rows?.length || 0
                }
            };

        } catch (error) {
            const executionTime = Date.now() - startTime;
            
            this.logger?.error('Parameterized query execution failed', { 
                sql: sql.substring(0, 100),
                parameterCount: parameters.length,
                queryHash,
                executionTime,
                error 
            });

            // Update error statistics
            this.updateQueryStats(sql, queryHash, executionTime, false, true);

            // Emit query error event
            this.emit(QueryEvent.QUERY_FAILED, {
                sql: sql.substring(0, 200),
                queryHash,
                executionTime,
                error: (error as Error).message,
                success: false,
                parameterized: true
            });

            throw error;
        }
    }

    /**
     * Execute a named parameter query
     */
    public async executeNamedQuery(
        sql: string,
        parameters: Record<string, any>,
        config?: QueryExecutionConfig
    ): Promise<QueryExecutionResult> {
        if (!this._initialized) {
            throw new ModuleNotInitializedError('QueryExecutor', 'executeNamedQuery');
        }

        if (!this.parameterizedQuery) {
            throw new ConfigurationError('ParameterizedQuery module not available for named parameter queries');
        }

        const startTime = Date.now();
        const queryHash = this.generateQueryHash(sql + JSON.stringify(parameters));

        this.logger?.debug('Executing named parameter query', { 
            sql: sql.substring(0, 100) + (sql.length > 100 ? '...' : ''),
            parameterNames: Object.keys(parameters),
            queryHash
        });

        try {
            // Execute using ParameterizedQuery module
            const result = await this.executeWithCacheInvalidation(sql, () => this.parameterizedQuery!.executeNamed(sql, parameters, {
                timeoutMs: config?.timeoutMs
            }));

            const executionTime = Date.now() - startTime;

            // Update statistics
            this.updateQueryStats(sql, queryHash, executionTime, false);

            // Emit query completed event
            this.emit(QueryEvent.QUERY_COMPLETED, {
                sql: sql.substring(0, 200),
                queryHash,
                executionTime,
                fromCache: false,
                rowCount: result.rows?.length || 0,
                success: true,
                parameterized: true,
                namedParameters: true
            });

            // Convert ParameterizedQuery result to QueryExecutionResult
            return {
                columns: result.columns,
                rows: result.rows,
                executionTime,
                metadata: {
                    executionTime,
                    fromCache: false,
                    queryHash,
                    connectionId: 'parameterized',
                    affectedRows: result.rows?.length || 0
                }
            };

        } catch (error) {
            const executionTime = Date.now() - startTime;
            
            this.logger?.error('Named parameter query execution failed', { 
                sql: sql.substring(0, 100),
                parameterNames: Object.keys(parameters),
                queryHash,
                executionTime,
                error 
            });

            // Update error statistics
            this.updateQueryStats(sql, queryHash, executionTime, false, true);

            // Emit query error event
            this.emit(QueryEvent.QUERY_FAILED, {
                sql: sql.substring(0, 200),
                queryHash,
                executionTime,
                error: (error as Error).message,
                success: false,
                parameterized: true,
                namedParameters: true
            });

            throw error;
        }
    }

    // =============================================================================
    // INTERNAL EXECUTION METHODS
    // =============================================================================

    /**
     * Internal query execution logic
     */
    private async executeQueryInternal(
        sql: string,
        config: QueryExecutionConfig & QueryExecutorConfig
    ): Promise<JDBCQueryResult> {
        const connection = await this.getConnection(config.connectionMode);
        
        try {
            const result = await connection.execute(sql, [], {
                timeoutMs: config.timeoutMs ?? config.defaultTimeoutMs,
                maxRows: config.maxResultSize,
                ...(config.exactValues ? {exactValues: true} : {}),
                ...(config.batchRows ? {batchRows: true} : {})
            });

            // Check result size limits
            if (result.rows && result.rows.length > config.maxResultSize) {
                this.logger?.warn('Query result exceeds maximum size limit', {
                    rowCount: result.rows.length,
                    maxResultSize: config.maxResultSize
                });
                
                // Truncate results if needed
                result.rows = result.rows.slice(0, config.maxResultSize);
            }

            return result;

        } finally {
            await this.releaseConnection(connection);
        }
    }

    /**
     * Get database connection
     */
    private async getConnection(mode?: 'auto' | 'read-only' | 'read-write', admission?: Pick<StreamOptions,'signal'|'maxQueue'>): Promise<JDBCConnection> {
        if (!this.connectionManager) {
            throw new HSQLDBError('ConnectionManager not available', 'CONNECTION_MANAGER_UNAVAILABLE');
        }

        // For now, use default connection acquisition
        // In future, we could implement read-only vs read-write preference
        return await this.connectionManager.getConnection(admission && {...admission,owner:'cursor'});
    }

    /**
     * Release database connection
     */
    private async releaseConnection(connection: JDBCConnection): Promise<void> {
        if (!this.connectionManager) {
            throw new HSQLDBError('ConnectionManager not available', 'CONNECTION_MANAGER_UNAVAILABLE');
        }

        await this.connectionManager.releaseConnection(connection);
    }

    // =============================================================================
    // CACHING METHODS
    // =============================================================================

    /**
     * Invalidate dependent reads after successful mutations.
     * @param sql Statement used to conservatively identify read-only operations.
     * @param execute Operation that owns execution and connection release.
     * @returns The operation result with its original error preserved on failure.
     */
    private async executeWithCacheInvalidation<T>(sql: string, execute: () => Promise<T>, delegated=true): Promise<T> {
        const mutates = !/^\s*(SELECT|VALUES|TABLE|SHOW|EXPLAIN)\b/i.test(sql);
        const result=await execute();
        if(mutates){
            if(!delegated)publish(this.manager,sql);
            if(!this.manager)this.clearCache();
        }
        return result;
    }

    /**
     * Check if query can be cached
     */
    private canCacheQuery(sql: string, extra: readonly string[] = []): boolean {
        if (!/^\s*SELECT\b/i.test(sql) || /--|\/\*|;|"/.test(sql)) return false;
        if (/\b(?:CURRENT(?:_[A-Z_]+)?|LOCALTIME(?:STAMP)?|SESSION_USER|SYSTEM_USER|USER|SYSDATE|SYSTIMESTAMP|TODAY|NOW|RAND|RANDOM|UUID|IDENTITY|SESSION_ID|ROWNUM)\b|\bNEXT\s+VALUE\s+FOR\b|\bFOR\s+UPDATE\b/i.test(sql)) return false;
        for (const match of sql.matchAll(/([\w$]+)\s*\(/g)) {
            const name=match[1].toUpperCase();
            if (!/^(?:SELECT|IN|WHERE|AND|OR|NOT|EXISTS|VALUES|FROM|AS|COUNT|MIN|MAX|AVG|SUM|COALESCE|CAST|LOWER|UPPER|ABS)$/.test(name)
                && !extra.includes(name)) return false;
        }
        return true;
    }

    /** Explain cumulative query-cache decisions without disclosing keys, SQL or values. */
    public cacheDecisions() {
        return {...this.decisions,resident:this.queryCache.size,bytes:this.residentBytes};
    }

    /**
     * Check if result should be cached
     */
    private shouldCacheResult(result: JDBCQueryResult): boolean {
        // Don't cache empty results
        if (!result.rows || result.rows.length === 0) {
            return false;
        }

        // Don't cache very large results
        const estimatedSize = this.estimateResultSize(result);
        return estimatedSize < this.config.maxCacheSize / 10; // Max 10% of cache per query
    }

    /**
     * Get cached result
     */
    private getCachedResult(sql: string, queryHash: string): QueryCacheEntry | null {
        const cacheEntry = this.queryCache.get(queryHash);
        
        if (!cacheEntry) {
            this.decisions.misses++;
            return null;
        }

        // Check TTL
        const now = Date.now();
        const age = now - cacheEntry.timestamp.getTime();
        
        if (age > cacheEntry.ttl) {
            this.decisions.expired++;
            this.decisions.misses++;
            this.residentBytes -= cacheEntry.sizeBytes;
            this.queryCache.delete(queryHash);
            return null;
        }

        // Update hit count
        this.decisions.hits++;
        cacheEntry.hitCount++;
        this.queryCache.delete(queryHash);
        this.queryCache.set(queryHash,cacheEntry);
        
        return cacheEntry;
    }

    /**
     * Cache query result
     */
    private cacheResult(
        sql: string, 
        queryHash: string, 
        result: JDBCQueryResult, 
        ttl: number
    ): void {
        const sizeBytes = this.estimateResultSize(result);
        
        const cacheEntry: QueryCacheEntry = {
            result: structuredClone(result),
            timestamp: new Date(),
            ttl,
            queryHash,
            hitCount: 0,
            sizeBytes
        };

        this.residentBytes += sizeBytes - (this.queryCache.get(queryHash)?.sizeBytes ?? 0);
        this.queryCache.delete(queryHash);
        this.decisions.admitted++;
        this.queryCache.set(queryHash, cacheEntry);

        // Enforce cache size limits
        this.enforceCacheLimits();
    }

    /**
     * Enforce cache size limits
     */
    private enforceCacheLimits(): void {
        const totalSize = this.residentBytes;
        if (totalSize > this.config.maxCacheSize) {
            const entries = this.queryCache.entries();
            let removedSize = 0;
            const targetRemoval = totalSize - this.config.maxCacheSize * 0.8; // Remove to 80% capacity

            for (const [key, entry] of entries) {
                this.queryCache.delete(key);
                this.decisions.evicted++;
                removedSize += entry.sizeBytes;
                this.residentBytes -= entry.sizeBytes;
                
                if (removedSize >= targetRemoval) {
                    break;
                }
            }

            this.logger?.debug('Cache size limit enforced', {
                totalSize,
                removedSize,
                remainingEntries: this.queryCache.size
            });
        }
    }

    // =============================================================================
    // UTILITY METHODS
    // =============================================================================

    /**
     * Generate query hash for caching/tracking
     */
    private generateQueryHash(sql: string): string {
        return createHash('sha256').update(sql).digest('hex');
    }

    /**
     * Detect query type from SQL
     */
    private detectQueryType(sql: string): string {
        const trimmed = sql.trim().toUpperCase();
        
        if (trimmed.startsWith('SELECT')) return 'SELECT';
        if (trimmed.startsWith('INSERT')) return 'INSERT';
        if (trimmed.startsWith('UPDATE')) return 'UPDATE';
        if (trimmed.startsWith('DELETE')) return 'DELETE';
        if (trimmed.startsWith('CREATE')) return 'CREATE';
        if (trimmed.startsWith('DROP')) return 'DROP';
        if (trimmed.startsWith('ALTER')) return 'ALTER';
        
        return 'OTHER';
    }

    /**
     * Estimate result size in bytes
     */
    private estimateResultSize(result: JDBCQueryResult): number {
        if (!result.rows || result.rows.length === 0) {
            return 100; // Base size
        }

        let size = 1000;
        for (const row of result.rows) {
            if (!Array.isArray(row)) size += 100;
            else for (const cell of row) {
                if (ArrayBuffer.isView(cell)) size += cell.byteLength;
                else if (cell instanceof Map) size += serialize(cell).byteLength;
                else size += String(cell).length * 2;
            }
        }
        return size;
    }

    /**
     * Update query statistics
     */
    private updateQueryStats(
        sql: string,
        queryHash: string,
        executionTime: number,
        fromCache: boolean,
        isError: boolean = false
    ): void {
        // Update global stats
        this.queryStats.totalExecuted++;
        this.queryStats.totalExecutionTime += executionTime;
        this.queryStats.averageExecutionTime = this.queryStats.totalExecutionTime / this.queryStats.totalExecuted;

        // Update cache hit ratio
        if (fromCache) this.hits++;
        this.queryStats.cacheHitRatio = this.hits / this.queryStats.totalExecuted;

        // Update tracking entry
        let tracking = this.queryTracking.get(queryHash);
        if (!tracking) {
            tracking = {
                query: sql.substring(0, 200),
                hash: queryHash,
                executionCount: 0,
                totalTime: 0,
                lastExecutionTime: 0,
                firstSeen: new Date(),
                lastSeen: new Date(),
                errorCount: 0
            };
        }
        this.queryTracking.delete(queryHash);
        this.queryTracking.set(queryHash,tracking);
        if (this.queryTracking.size > 1000) this.queryTracking.delete(this.queryTracking.keys().next().value!);

        tracking.executionCount++;
        tracking.totalTime += executionTime;
        tracking.lastExecutionTime = executionTime;
        tracking.lastSeen = new Date();

        if (isError) {
            tracking.errorCount++;
            this.failures++;
        }

        // Update slowest queries
        this.updateSlowestQueries(sql, executionTime);
        
        // Update frequent queries
        this.updateFrequentQueries();
        
        // Update error rate
        this.queryStats.errorRate = this.failures / this.queryStats.totalExecuted * 100;
    }

    /**
     * Update slowest queries list
     */
    private updateSlowestQueries(sql: string, executionTime: number): void {
        this.queryStats.slowestQueries.push({
            query: sql.substring(0, 200),
            executionTime,
            timestamp: new Date()
        });

        // Keep only top 10 slowest
        this.queryStats.slowestQueries.sort((a, b) => b.executionTime - a.executionTime);
        this.queryStats.slowestQueries = this.queryStats.slowestQueries.slice(0, 10);
    }

    /**
     * Update frequent queries list
     */
    private updateFrequentQueries(): void {
        const queries = Array.from(this.queryTracking.values())
            .map(entry => ({
                query: entry.query,
                executionCount: entry.executionCount,
                totalTime: entry.totalTime,
                averageTime: entry.totalTime / entry.executionCount
            }))
            .sort((a, b) => b.executionCount - a.executionCount)
            .slice(0, 10);

        this.queryStats.frequentQueries = queries;
    }

    /**
     * Start cleanup interval for cache and tracking
     */
    private startCleanupInterval(): void {
        this.cleanupInterval = setInterval(() => {
            this.performCleanup();
        }, 60000); // Cleanup every minute
    }

    /**
     * Perform cleanup of expired cache entries and old tracking data
     */
    private performCleanup(): void {
        const now = Date.now();

        // Clean expired cache entries
        let expiredCount = 0;
        for (const [key, entry] of this.queryCache.entries()) {
            const age = now - entry.timestamp.getTime();
            if (age > entry.ttl) {
                this.queryCache.delete(key);
                this.residentBytes -= entry.sizeBytes;
                this.decisions.expired++;
                expiredCount++;
            }
        }

        // Clean old tracking entries (keep last 1000 unique queries)
        if (this.queryTracking.size > 1000) {
            const entries = Array.from(this.queryTracking.entries())
                .sort((a, b) => a[1].lastSeen.getTime() - b[1].lastSeen.getTime());

            const toRemove = entries.slice(0, this.queryTracking.size - 1000);
            for (const [key] of toRemove) {
                this.queryTracking.delete(key);
            }
        }

        if (expiredCount > 0) {
            this.logger?.debug('Cleanup completed', {
                expiredCacheEntries: expiredCount,
                cacheSize: this.queryCache.size,
                trackingSize: this.queryTracking.size
            });
        }
    }

    // =============================================================================
    // PUBLIC GETTERS AND UTILITIES
    // =============================================================================

    /**
     * Get query execution statistics
     */
    public getStatistics(): QueryExecutionStats {
        return { ...this.queryStats };
    }

    /**
     * Get current configuration
     */
    public getConfiguration(): QueryExecutorConfig {
        return { ...this.config };
    }

    /**
     * Update configuration
     */
    public updateConfiguration(config: Partial<QueryExecutorConfig>): void {
        this.config = { ...this.config, ...config };
        
        this.logger?.info('Configuration updated', { config });
        
        this.emit(ModuleEvent.CONFIG_UPDATED, {
            module: this.name,
            config: this.config
        });
    }

    /**
     * Clear query cache
     */
    public clearCache(): void {
        this.decisions.invalidations++;
        this.cacheGeneration++;
        this.residentBytes = 0;
        const size = this.queryCache.size;
        this.queryCache.clear();
        
        this.logger?.info('Query cache cleared', { entriesRemoved: size });
        
        this.emit(ModuleEvent.STATUS_CHANGED, {
            module: this.name,
            status: 'cache-cleared',
            entriesRemoved: size
        });
    }

    /**
     * Get cache statistics
     */
    public getCacheStats(): {
        size: number;
        totalSize: number;
        hitRatio: number;
        entries: Array<{ key: string; hitCount: number; size: number; age: number }>;
    } {
        const now = Date.now();
        const entries = Array.from(this.queryCache.entries()).map(([key, entry]) => ({
            key,
            hitCount: entry.hitCount,
            size: entry.sizeBytes,
            age: now - entry.timestamp.getTime()
        }));

        const totalSize = entries.reduce((sum, entry) => sum + entry.size, 0);


        return {
            size: this.queryCache.size,
            totalSize,
            hitRatio: this.queryStats.cacheHitRatio,
            entries
        };
    }

    /**
     * Get connection manager instance
     */
    public getConnectionManager(): ConnectionManager | null {
        return this.connectionManager;
    }

    /**
     * Get cache manager instance
     */
    public getCacheManager(): CacheManager | null {
        return this.cacheManager;
    }

    /**
     * Get performance monitor instance
     */
    public getPerformanceMonitor(): PerformanceMonitor | null {
        return this.performanceMonitor;
    }

    /**
     * Get query validator instance
     */
    public getQueryValidator(): QueryValidator | null {
        return this.queryValidator;
    }

    /**
     * Get parameterized query instance
     */
    public getParameterizedQuery(): ParameterizedQuery | null {
        return this.parameterizedQuery;
    }

    // =============================================================================
    // EVENT EMITTER INTERFACE IMPLEMENTATION
    // =============================================================================

    /**
     * Add event listener
     */
    public on(event: ModuleEvent | QueryEvent, listener: ModuleEventListener<ModuleEvent | QueryEvent>): void {
        this.eventEmitter.on(event, listener);
    }

    /**
     * Add one-time event listener
     */
    public once(event: ModuleEvent | QueryEvent, listener: ModuleEventListener<ModuleEvent | QueryEvent>): void {
        this.eventEmitter.once(event, listener);
    }

    /**
     * Remove event listener
     */
    public off(event: ModuleEvent | QueryEvent, listener: ModuleEventListener<ModuleEvent | QueryEvent>): void {
        this.eventEmitter.off(event, listener);
    }

    /**
     * Emit event
     */
    public emit(event: ModuleEvent | QueryEvent, data?: any): void {
        this.eventEmitter.emit(event, data);
    }

    /**
     * Remove all listeners for an event or all events
     */
    public removeAllListeners(event?: ModuleEvent | QueryEvent): void {
        this.eventEmitter.removeAllListeners(event);
    }

    /**
     * Get listener count for an event
     */
    public listenerCount(event: ModuleEvent | QueryEvent): number {
        return this.eventEmitter.listenerCount(event);
    }

    /**
     * Get all events that have listeners
     */
    public eventNames(): (ModuleEvent | QueryEvent)[] {
        return this.eventEmitter.eventNames();
    }
}