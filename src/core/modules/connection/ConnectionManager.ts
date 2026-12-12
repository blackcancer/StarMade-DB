/**
 * @fileoverview Connection Manager Module
 * 
 * This file defines the ConnectionManager, a module responsible for managing
 * HSQLDB connections with pooling, health monitoring, and automatic recovery
 * capabilities using real JDBC connections.
 * 
 * @author InitSysRev
 * @version 1.0.0
 */

import {
    ConnectionError,
    ConnectionTimeoutError,
    PoolExhaustedError,
    ConnectionLostError,
    ConnectionRetriesExhaustedError,
    HSQLDBError,
    ConfigurationError,
    ModuleAlreadyInitializedError,
    ModuleNotInitializedError,
    isRecoverableError
} from '../../errors.js';
import { retry, debounce, resourceCleaner } from '../../utils.js';
import { createModuleLogger, type ModuleLogger } from '../logging/Logger.js';
import { JDBCConnectionFactory, type JDBCConnection, type JDBCConnectionConfig } from './JDBCConnectionFactory.js';
import type { BaseModule, HSQLManager } from '../../HSQLManager.js';
import {
    ModuleEventEmitterImpl,
    ConnectionEvent,
    ModuleEvent,
    createEventData,
    type ModuleEventEmitter,
    type ModuleEventListener
} from '../../events.js';

// Import ReconnectionManager types for coordination
import type { ReconnectionManager } from './ReconnectionManager.js';

// =============================================================================
// INTERFACES AND TYPES
// =============================================================================

/**
 * @enum {string}
 * @description Defines the possible states of a connection.
 * @readonly
 */
export enum ConnectionState {
    /** The connection is not established. */
    DISCONNECTED = 'disconnected',
    /** The connection is in the process of being established. */
    CONNECTING = 'connecting',
    /** The connection is established and ready for use. */
    CONNECTED = 'connected',
    /** The connection was lost and is attempting to reconnect. */
    RECONNECTING = 'reconnecting',
    /** The connection is in the process of being closed. */
    CLOSING = 'closing',
    /** The connection has failed and cannot be used. */
    FAILED = 'failed'
}

/**
 * @interface ConnectionConfig
 * @description Defines the configuration for the ConnectionManager.
 */
export interface ConnectionConfig {
    /** The JDBC URL for the HSQLDB database. */
    url: string;
    /** The timeout in milliseconds for establishing a connection. */
    timeoutMs: number;
    /** The maximum number of times to retry a failed connection attempt. */
    maxRetries: number;
    /** The delay in milliseconds between connection retry attempts. */
    retryDelayMs: number;
    /** A flag indicating whether connection pooling is enabled. */
    enablePooling: boolean;
    /** The maximum number of connections allowed in the pool. */
    maxPoolSize: number;
    /** The minimum number of connections to maintain in the pool. */
    minPoolSize: number;
    /** The timeout in milliseconds for idle connections before they are closed. */
    idleTimeoutMs: number;
    /** The interval in milliseconds for performing health checks on connections. */
    healthCheckIntervalMs: number;
    /** A flag indicating whether connections should be read-only. */
    readOnly: boolean;
    /** A flag indicating whether auto-commit should be enabled for connections. */
    autoCommit: boolean;
}

/**
 * @interface ConnectionHealth
 * @description Holds health status information for a single connection.
 */
export interface ConnectionHealth {
    /** A flag indicating if the connection is currently healthy. */
    isHealthy: boolean;
    /** The timestamp of the last health check. */
    lastCheck: Date;
    /** The response time in milliseconds of the last health check. */
    responseTime: number;
    /** The number of consecutive health check failures. */
    consecutiveFailures: number;
    /** An array of recent error messages from health checks. */
    errors: string[];
    /** The response time in milliseconds of the last ping operation. */
    lastPingTime?: number;
}

/**
 * @interface ConnectionStats
 * @description Provides statistics and metrics for the ConnectionManager.
 */
export interface ConnectionStats {
    /** The total number of connections ever created. */
    totalConnections: number;
    /** The number of currently active (healthy and connected) connections. */
    activeConnections: number;
    /** The number of failed connection attempts. */
    failedConnections: number;
    /** The total number of queries executed across all connections. */
    totalQueries: number;
    /** The average response time in milliseconds for operations. */
    averageResponseTime: number;
    /** The uptime of the ConnectionManager in milliseconds. */
    uptime: number;
    /** The current utilization of the connection pool as a percentage (0-100). */
    poolUtilization: number;
    /** The rate of connection failures as a percentage (0-100). */
    failureRate: number;
    /** The maximum number of concurrent connections allowed. */
    maxConcurrentConnections: number;
}

/**
 * @interface PooledJDBCConnection
 * @description Internal interface representing a connection within the pool.
 * @private
 */
interface PooledJDBCConnection {
    /** A unique identifier for the pooled connection. */
    id: string;
    /** The underlying JDBC connection instance. */
    jdbcConnection: JDBCConnection;
    /** The current state of the connection. */
    state: ConnectionState;
    /** The timestamp when the connection was created. */
    created: Date;
    /** The timestamp when the connection was last used. */
    lastUsed: Date;
    /** The number of times this connection has been used. */
    useCount: number;
    /** The health status of the connection. */
    health: ConnectionHealth;
    /** A flag indicating if the connection is currently reserved for use. */
    isReserved: boolean;
    /** True while maintenance owns the connection for a health probe. */
    isHealthChecking?: boolean;
}

/**
 * @interface TransactionSession
 * @description Represents a transaction session with a dedicated connection.
 */
interface TransactionSession {
    /** The dedicated JDBC connection for this session. */
    connection: JDBCConnection;
    /** Unique session identifier. */
    sessionId: string;
    /** When the session was created. */
    created: Date;
    /** When the session was last used. */
    lastUsed: Date;
}

// =============================================================================
// CONNECTION MANAGER CLASS
// =============================================================================

/**
 * @class ConnectionManager
 * @description Manages real JDBC connections with pooling, health monitoring,
 * and automatic recovery capabilities using JDBCConnectionFactory.
 * @implements {BaseModule}
 * @implements {ModuleEventEmitter<ConnectionEvent>}
 */
export class ConnectionManager implements BaseModule, ModuleEventEmitter<ConnectionEvent> {
    /** 
     * The name of the module.
     * @public
     * @readonly
     * @type {string}
     */
    public readonly name = 'connection-manager';
/**
 * The version of the module.
 * @public
 * @readonly
 * @type {string}
 */
    public readonly version = '1.0.0';
    /** 
     * Indicates whether the module has been initialized.
     * @public
     * @readonly
     * @type {boolean}
     */
    public get isInitialized(): boolean { return this._initialized; }

    /**
     * Whether initialization completed successfully. 
     * @private 
     * @type {boolean}
     */
    private _initialized = false;

    /** Elapsed JVM configuration and first pool creation times in milliseconds. */
    public readonly startupTimings = {factoryMs:0, poolMs:0};
    /**
     * Timestamp of the last automatic reconnection request. 
     * @private 
     * @type {number}
     */
    private lastAutoReconnectionTrigger: number = 0;
    /**
     * Minimum delay in milliseconds between automatic reconnection requests. 
     * @private 
     * @type {number}
     */
    private readonly autoReconnectionCooldown: number = 10000; // 10 seconds
    /**
     * Owning manager used to resolve configuration and module dependencies. 
     * @private 
     * @type {HSQLManager | undefined}
     */
    private manager?: HSQLManager;
    /**
     * Effective configuration applied to this instance. 
     * @private 
     * @type {ConnectionConfig | undefined}
     */
    private config?: ConnectionConfig;
    /**
     * Factory that owns the physical JDBC sessions used by this pool. 
     * @private 
     * @type {JDBCConnectionFactory | undefined}
     */
    private jdbcFactory?: JDBCConnectionFactory;
    /**
     * Connection creations in progress, counted against the maximum pool size. 
     * @private 
     * @type {Map<string, PooledJDBCConnection>}
     */
    private pendingCreations = 0;
    /** Completion signals for connection creation, awaited before factory teardown. */
    private pendingCreationCompletions = new Set<Promise<void>>();
    /** Managed JDBC connections and their reservation and health state. */
    private connectionPool: Map<string, PooledJDBCConnection> = new Map();
    /**
     * Connections assigned to active transaction sessions. 
     * @private 
     * @type {Map<string, TransactionSession>}
     */
    private transactionSessions: Map<string, TransactionSession> = new Map();
    /** Share in-flight legacy session acquisition so one ID cannot reserve multiple connections. */
    private legacySessionRequests = new Map<string, Promise<TransactionSession>>();
    /**
     * Timer that schedules connection health checks. 
     * @private 
     * @type {NodeJS.Timeout | undefined}
     */
    private healthCheckTimer?: NodeJS.Timeout;
    /**
     * Periodic timer for removing expired or idle entries. 
     * @private 
     * @type {NodeJS.Timeout | undefined}
     */
    private cleanupTimer?: NodeJS.Timeout;

    /** Pending deferred attachment to the reconnection module, cancelled during teardown. */
    private reconnectionIntegrationTimer?: NodeJS.Timeout;
    /**
     * Whether destruction has started; prevents operations after resource cleanup. 
     * @private 
     * @type {boolean}
     */
    private destroyed = false;
    /**
     * Creation timestamp in milliseconds used to calculate uptime. 
     * @private 
     * @readonly
     * @type {number}
     */
    private readonly startTime = Date.now();
    /**
     * Module logger for operation context and diagnostic errors. 
     * @private 
     * @type {ModuleLogger}
     */
    private logger: ModuleLogger;
    /**
     * Emitter that dispatches this module’s lifecycle and operation events. 
     * @private 
     * @type {ModuleEventEmitterImpl<ConnectionEvent>}
     */
    private eventEmitter: ModuleEventEmitterImpl<ConnectionEvent>;
    /**
     * Accumulated operation counters and timestamps exposed through statistics. 
     * @private 
     * @type {ConnectionStats}
     */
    private stats: ConnectionStats = {
        totalConnections: 0,
        activeConnections: 0,
        failedConnections: 0,
        totalQueries: 0,
        averageResponseTime: 0,
        uptime: 0,
        poolUtilization: 0,
        failureRate: 0,
        maxConcurrentConnections: 0
    };

    /**
     * Creates a new instance of the ConnectionManager.
     */
    constructor() {
        this.logger = createModuleLogger('ConnectionManager-v1.0');
        this.eventEmitter = new ModuleEventEmitterImpl(this.logger, 'ConnectionManager');
    }

    /**
     * Initializes the connection manager. This sets up the configuration,
     * initializes the JDBC factory, creates the initial connection pool, and
     * starts monitoring and recovery processes.
     * @async
     * @param {HSQLManager} manager - The HSQLDB manager instance.
     * @returns {Promise<void>} A promise that resolves when initialization is complete.
     * @throws {ModuleAlreadyInitializedError} If the module is already initialized.
     * @throws {ConfigurationError} If the provided manager is invalid.
     * @throws {ConnectionError} If the JDBC factory or connection pool fails to initialize.
     */
    public async initialize(manager: HSQLManager): Promise<void> {
        if (this._initialized) {
            throw new ModuleAlreadyInitializedError('ConnectionManager', {
                operation: 'initialize'
            });
        }

        this.logger.info('Initializing ConnectionManager v1.0 with real JDBC connections and ReconnectionManager integration', {
            operation: 'initialize'
        });

        this.manager = manager;
        this.buildConfiguration();

        // Initialize JDBC factory
        const factoryStart = performance.now();
        await this.initializeJDBCFactory();
        this.startupTimings.factoryMs = performance.now() - factoryStart;

        // Initialize connection pool with real JDBC connections
        const poolStart = performance.now();
        await this.initializeRealPool();
        this.startupTimings.poolMs = performance.now() - poolStart;

        // Start health monitoring and cleanup
        this.startHealthMonitoring();
        this.startCleanupTimer();

        // Setup ReconnectionManager integration
        await this.setupReconnectionIntegration();

        this._initialized = true;
        resourceCleaner.register(this);

        this.logger.info('ConnectionManager v1.0 initialized successfully with ReconnectionManager integration', {
            operation: 'initialize-complete',
            poolSize: this.connectionPool.size,
            enablePooling: this.config?.enablePooling,
            autoReconnectionEnabled: this.isAutoReconnectionEnabled()
        });

        // Emit pool created event
        this.emit(ConnectionEvent.POOL_CREATED, createEventData('pool-created', {
            poolSize: this.connectionPool.size,
            maxSize: this.config?.maxPoolSize,
            minSize: this.config?.minPoolSize,
            enablePooling: this.config?.enablePooling,
            autoReconnectionEnabled: this.isAutoReconnectionEnabled()
        }, this.name));
    }

    /**
     * Checks if auto-reconnection is enabled in the HSQLManager configuration.
     * @private
     * @returns {boolean} True if auto-reconnection is enabled, false otherwise.
     */
    private isAutoReconnectionEnabled(): boolean {
        if (!this.manager) return false;

        const config = this.manager.getConfiguration();
        return config.modules.enableAutoReconnection === true;
    }

    /**
     * Sets up integration with the ReconnectionManager module by listening for its events.
     * @private
     * @async
     */
    private async setupReconnectionIntegration(): Promise<void> {
        if (this.destroyed) return;
        clearTimeout(this.reconnectionIntegrationTimer);
        if (!this.isAutoReconnectionEnabled()) {
            this.logger.debug('Auto-reconnection disabled, skipping ReconnectionManager integration', {
                operation: 'setup-reconnection-integration'
            });
            return;
        }

        // Give some time for ReconnectionManager to be initialized by HSQLManager
        this.reconnectionIntegrationTimer = setTimeout(() => {
            this.reconnectionIntegrationTimer = undefined;
            const reconnectionManager = this.manager?.getModule<ReconnectionManager>('reconnection-manager');
            if (reconnectionManager?.isInitialized) {
                this.logger.info('Setting up ReconnectionManager integration', {
                    operation: 'setup-reconnection-integration',
                    reconnectionManagerVersion: reconnectionManager.version
                });

                // Listen for reconnection success events
                reconnectionManager.on('reconnect-success' as any, () => {
                    this.logger.info('Reconnection successful, refreshing connection pool', {
                        operation: 'reconnection-success-handler'
                    });

                    // Refresh unhealthy connections after successful reconnection
                    this.refreshUnhealthyConnections().catch(error => {
                        this.logger.warn('Failed to refresh connections after reconnection', {
                            operation: 'refresh-after-reconnection-error',
                            error: error instanceof Error ? error.message : String(error)
                        });
                    });
                });

                // Listen for circuit breaker events
                reconnectionManager.on('circuit-breaker-opened' as any, () => {
                    this.logger.warn('ReconnectionManager circuit breaker opened', {
                        operation: 'circuit-breaker-opened-handler'
                    });
                });

                reconnectionManager.on('circuit-breaker-closed' as any, () => {
                    this.logger.info('ReconnectionManager circuit breaker closed', {
                        operation: 'circuit-breaker-closed-handler'
                    });
                });

                this.logger.info('ReconnectionManager integration setup complete', {
                    operation: 'setup-reconnection-integration-complete'
                });
            } else {
                this.logger.debug('ReconnectionManager not available for integration', {
                    operation: 'setup-reconnection-integration',
                    hasReconnectionManager: !!reconnectionManager,
                    isInitialized: reconnectionManager?.isInitialized
                });
            }
        }, 100); // Small delay to ensure ReconnectionManager is initialized
    }

    /**
     * Refreshes unhealthy connections in the pool, typically after a successful reconnection.
     * @private
     * @async
     * @returns {Promise<void>}
     */
    private async refreshUnhealthyConnections(): Promise<void> {
        if (this.destroyed || !this.config?.enablePooling) {
            return;
        }

        const unhealthyConnections: string[] = [];

        // Identify unhealthy connections
        for (const [connectionId, connection] of this.connectionPool.entries()) {
            if (!connection.health.isHealthy || connection.state === ConnectionState.FAILED) {
                unhealthyConnections.push(connectionId);
            }
        }

        if (unhealthyConnections.length === 0) {
            this.logger.debug('No unhealthy connections to refresh', {
                operation: 'refresh-unhealthy-connections'
            });
            return;
        }

        this.logger.info('Refreshing unhealthy connections after successful reconnection', {
            operation: 'refresh-unhealthy-connections',
            unhealthyCount: unhealthyConnections.length,
            totalConnections: this.connectionPool.size
        });

        // Close and remove unhealthy connections
        for (const connectionId of unhealthyConnections) {
            const connection = this.connectionPool.get(connectionId);
            if (connection && !connection.isReserved && !connection.isHealthChecking) {
                try {
                    await connection.jdbcConnection.close();
                    this.connectionPool.delete(connectionId);
                    this.stats.activeConnections--;

                    this.logger.debug('Removed unhealthy connection', {
                        operation: 'remove-unhealthy-connection',
                        connectionId,
                        jdbcConnectionId: connection.jdbcConnection.id
                    });
                } catch (error) {
                    this.logger.warn('Failed to close unhealthy connection during refresh', {
                        operation: 'close-unhealthy-connection-error',
                        connectionId,
                        error: error instanceof Error ? error.message : String(error)
                    });
                }
            }
        }

        // Try to create new healthy connections to maintain minimum pool size
        const currentPoolSize = this.connectionPool.size;
        const neededConnections = Math.max(0, this.config.minPoolSize - currentPoolSize);

        if (neededConnections > 0) {
            this.logger.info('Creating new connections to maintain minimum pool size', {
                operation: 'create-replacement-connections',
                neededConnections,
                currentPoolSize,
                minPoolSize: this.config.minPoolSize
            });

            const createPromises: Promise<void>[] = [];
            for (let i = 0; i < neededConnections; i++) {
                createPromises.push(
                    this.createRealPoolConnection()
                        .then(() => { })
                        .catch(error => {
                            this.logger.warn('Failed to create replacement connection', {
                                operation: 'create-replacement-connection-error',
                                error: error instanceof Error ? error.message : String(error)
                            });
                        })
                );
            }

            await Promise.allSettled(createPromises);
        }

        this.logger.info('Connection refresh completed', {
            operation: 'refresh-unhealthy-connections-complete',
            removedConnections: unhealthyConnections.length,
            newPoolSize: this.connectionPool.size
        });
    }

    /**
     * Triggers the automatic reconnection process via the ReconnectionManager if conditions are met.
     * @private
     * @async
     * @param {string} reason - The reason for triggering the reconnection.
     * @param {any} [context={}] - Additional context for logging.
     */
    private async triggerAutoReconnection(reason: string, context: any = {}): Promise<void> {
        if (!this.isAutoReconnectionEnabled()) {
            return;
        }

        // Check cooldown to prevent spam
        const now = Date.now();
        if (now - this.lastAutoReconnectionTrigger < this.autoReconnectionCooldown) {
            this.logger.debug('Auto-reconnection request ignored due to cooldown', {
                operation: 'trigger-auto-reconnection-cooldown',
                reason,
                cooldownRemaining: this.autoReconnectionCooldown - (now - this.lastAutoReconnectionTrigger),
                context
            });
            return;
        }

        const reconnectionManager = this.manager?.getModule<ReconnectionManager>('reconnection-manager');
        if (!reconnectionManager?.isInitialized) {
            this.logger.warn('ReconnectionManager not available for auto-reconnection', {
                operation: 'trigger-auto-reconnection-unavailable',
                reason,
                hasReconnectionManager: !!reconnectionManager,
                isInitialized: reconnectionManager?.isInitialized,
                context
            });
            return;
        }

        this.lastAutoReconnectionTrigger = now;

        this.logger.warn('Triggering automatic reconnection due to connection issues', {
            operation: 'trigger-auto-reconnection',
            reason,
            context
        });

        try {
            const success = await reconnectionManager.triggerReconnection();

            if (success) {
                this.logger.info('Auto-reconnection completed successfully', {
                    operation: 'auto-reconnection-success',
                    reason
                });
            } else {
                this.logger.warn('Auto-reconnection completed but was not successful', {
                    operation: 'auto-reconnection-failed',
                    reason
                });
            }
        } catch (error) {
            this.logger.error('Auto-reconnection failed with error', {
                operation: 'auto-reconnection-error',
                reason,
                error: error instanceof Error ? error.message : String(error)
            });
        }
    }

    /**
     * Builds the connection manager's configuration from the HSQLManager's settings.
     * @private
     * @throws {ConfigurationError} If the manager reference is not set.
     */
    private buildConfiguration(): void {
        if (!this.manager) {
            throw new ConfigurationError('Manager not set', ['manager'], {
                operation: 'build-config'
            });
        }

        const managerConfig = this.manager.getConfiguration();

        this.config = {
            url: this.manager.getDatabaseUrl(),
            timeoutMs: managerConfig.connection.timeoutMs!,
            maxRetries: managerConfig.connection.maxRetries!,
            retryDelayMs: 1000,
            enablePooling: managerConfig.connection.maxConcurrentConnections! > 1 || managerConfig.connection.poolSingleConnection === true,
            maxPoolSize: Math.min(managerConfig.connection.maxConcurrentConnections!, 3), // Reduced pool size
            minPoolSize: Math.max(1, Math.min(1, managerConfig.connection.maxConcurrentConnections! / 3)), // Reduced minimum pool size
            idleTimeoutMs: 60000, // Reduced to 1 minute
            healthCheckIntervalMs: 30000, // Reduced to 30 seconds
            readOnly: managerConfig.connection.readOnly!,
            autoCommit: managerConfig.connection.autoCommit!
        };

        this.logger.debug('Configuration built for real JDBC connections with auto-reconnection support', {
            operation: 'build-config',
            config: this.config,
            autoReconnectionEnabled: this.isAutoReconnectionEnabled()
        });
    }

    /**
     * Initializes the underlying JDBC connection factory.
     * @private
     * @async
     * @throws {ConfigurationError} If the manager reference is not set.
     * @throws {ConnectionError} If the factory fails to initialize.
     */
    private async initializeJDBCFactory(): Promise<void> {
        if (!this.manager) {
            throw new ConfigurationError('Manager not set', ['manager'], {
                operation: 'jdbc-factory-init'
            });
        }

        try {
            this.jdbcFactory = new JDBCConnectionFactory();
            await this.jdbcFactory.initialize(this.manager);

            this.logger.info('JDBC Connection Factory initialized', {
                operation: 'jdbc-factory-init',
                factoryVersion: this.jdbcFactory.version
            });
        } catch (error) {
            this.logger.error('Failed to initialize JDBC factory', {
                operation: 'jdbc-factory-init-error',
                error: error instanceof Error ? error.message : String(error)
            });
            throw new ConnectionError(
                `JDBC factory initialization failed: ${error instanceof Error ? error.message : String(error)}`
            );
        }
    }

    /**
     * Initializes the connection pool with the configured minimum number of connections.
     * @private
     * @async
     * @throws {ConnectionError} If the pool fails to initialize.
     */
    private async initializeRealPool(): Promise<void> {
        if (!this.config?.enablePooling) {
            this.logger.info('Connection pooling disabled, using direct connections', {
                operation: 'pool-init'
            });
            return;
        }

        this.logger.info('Initializing real JDBC connection pool', {
            operation: 'pool-init',
            minSize: this.config.minPoolSize,
            maxSize: this.config.maxPoolSize
        });

        try {
            // Create minimum pool connections using JDBC factory
            const initPromises: Promise<void>[] = [];
            for (let i = 0; i < this.config.minPoolSize; i++) {
                initPromises.push(this.createRealPoolConnection().then(() => { }));
            }

            await Promise.all(initPromises);

            this.logger.info('Real JDBC connection pool initialized', {
                operation: 'pool-init-complete',
                actualSize: this.connectionPool.size,
                targetSize: this.config.minPoolSize
            });

        } catch (error) {
            this.logger.error('Failed to initialize real connection pool', {
                operation: 'pool-init-error',
                error: error instanceof Error ? error.message : String(error)
            });
            throw new ConnectionError(
                `Real pool initialization failed: ${error instanceof Error ? error.message : String(error)}`
            );
        }
    }

    /**
     * Creates a new pooled JDBC connection and adds it to the pool.
     * @private
     * @async
     * @returns {Promise<string>} The ID of the newly created connection.
     * @throws {ConfigurationError} If configuration or JDBC factory is not set.
     * @throws {ConnectionError} If connection creation fails.
     */
    /**
     * Register connection setup so destruction waits for its adoption or cleanup.
     * @returns Callback that releases the lifecycle barrier after setup finishes.
     * @throws ConnectionError When teardown has already started.
     */
    private beginConnectionCreation(): () => void {
        if (this.destroyed) throw new ConnectionError('Connection manager destroyed during connection creation');
        let complete!: () => void;
        const completion = new Promise<void>(resolve => { complete = resolve; });
        this.pendingCreationCompletions.add(completion);
        return () => {
            this.pendingCreationCompletions.delete(completion);
            complete();
        };
    }

    /** Create and register a pooled JDBC connection, or close it if teardown wins the race. */
    private async createRealPoolConnection(reserved = false): Promise<string> {
        if (!this.config || !this.jdbcFactory) {
            throw new ConfigurationError('Configuration or JDBC factory not set', ['config', 'jdbcFactory'], {
                operation: 'create-pool-connection',
                hasConfig: !!this.config,
                hasJdbcFactory: !!this.jdbcFactory
            });
        }

        const connectionId = `pool_${Date.now()}_${Math.random().toString(36).substring(2)}`;

        this.logger.debug('Creating real JDBC pooled connection', {
            operation: 'create-pool-connection',
            connectionId
        });

        const finishCreation = this.beginConnectionCreation();
        try {
            // Create real JDBC connection using factory
            const jdbcConnection = await this.jdbcFactory.createConnectionFromManager();
            if (this.destroyed) {
                await jdbcConnection.close();
                throw new ConnectionError('Connection manager destroyed during connection creation');
            }

            const pooledConnection: PooledJDBCConnection = {
                id: connectionId,
                jdbcConnection,
                state: ConnectionState.CONNECTED,
                created: new Date(),
                lastUsed: new Date(),
                useCount: 0,
                isReserved: reserved,
                health: {
                    isHealthy: true,
                    lastCheck: new Date(),
                    responseTime: 0,
                    consecutiveFailures: 0,
                    errors: []
                }
            };

            this.connectionPool.set(connectionId, pooledConnection);
            this.stats.totalConnections++;
            this.stats.activeConnections++;

            this.logger.debug('Real JDBC pooled connection created', {
                operation: 'create-pool-connection-complete',
                connectionId,
                jdbcConnectionId: jdbcConnection.id
            });

            // Emit connection created event
            this.emit(ConnectionEvent.CONNECTED, createEventData('connection-created', {
                connectionId,
                jdbcConnectionId: jdbcConnection.id,
                poolSize: this.connectionPool.size
            }, this.name));

            return connectionId;

        } catch (error) {
            this.stats.failedConnections++;

            this.logger.error('Failed to create real JDBC pooled connection', {
                operation: 'create-pool-connection-error',
                connectionId,
                error: error instanceof Error ? error.message : String(error)
            });

            // AUTO-RECONNECTION TRIGGER: Multiple connection creation failures
            if (this.stats.failedConnections > 2) {
                await this.triggerAutoReconnection('multiple-connection-failures', {
                    failedConnections: this.stats.failedConnections,
                    totalConnections: this.stats.totalConnections
                });
            }

            throw new ConnectionError(
                `Failed to create real JDBC connection: ${error instanceof Error ? error.message : String(error)}`,
                { connectionId }
            );
        } finally {
            finishCreation();
            this.wakeLeaseWaiters();
        }
    }

    /** Active and pending checkouts, keyed by an opaque local sequence. */
    private readonly borrowers = new Map<number,{owner:string;start:number;connection?:JDBCConnection}>();
    /** Locate the current checkout without scanning unrelated waiters on every release. */
    private readonly checkoutByConnection = new Map<JDBCConnection,number>();
    /** Monotonic checkout number within this pool. */
    private checkoutNumber = 0;
    /** Peak concurrent checkouts including pending requests since the pool opened. */
    public peakDemand = 0;
    /** Stop accepting work once graceful shutdown has started. */
    private draining = false;

    /** Stop new checkouts and wait up to the grace period. Return diagnostics without SQL or user data. */
    public async drain(graceMs:number) {
        if(!Number.isSafeInteger(graceMs)||graceMs<0) throw new ConfigurationError('Invalid drain grace period');
        this.draining=true;
        const end=performance.now()+graceMs;
        while(this.borrowers.size && performance.now()<end) {
            await new Promise(resolve=>setTimeout(resolve,Math.min(10,end-performance.now())));
        }
        return [...this.borrowers].map(([checkout,{owner,start,connection}])=>({
            checkout,owner,pending:!connection,elapsedMs:performance.now()-start
        }));
    }

    /** Track pending admission and active ownership until failure or return. */
    public async getConnection({signal,maxQueue,owner='query'}: {
        signal?:AbortSignal;maxQueue?:number;owner?:'query'|'cursor'|'transaction'
    } = {}):Promise<JDBCConnection> {
        if(this.draining) throw new ConfigurationError('Connection pool is draining');
        const checkout=++this.checkoutNumber;
        const entry:{owner:string;start:number;connection?:JDBCConnection}={owner,start:performance.now()};
        this.borrowers.set(checkout,entry);
        this.peakDemand=Math.max(this.peakDemand,this.borrowers.size);
        try {
            entry.connection=await this.checkout(signal,maxQueue);
            this.checkoutByConnection.set(entry.connection,checkout);
            return entry.connection;
        }catch(error){
            this.borrowers.delete(checkout);
            throw error;
        }
    }

    /** Acquire a direct or pooled connection, subject to the queue limits. */
    private async checkout(signal?:AbortSignal,maxQueue?:number):Promise<JDBCConnection> {
        signal?.throwIfAborted();
        if (maxQueue !== undefined && (!Number.isSafeInteger(maxQueue) || maxQueue < 0)) {
            throw new ConfigurationError('Invalid connection queue limit');
        }
        if (!this._initialized || this.destroyed) {
            throw new ModuleNotInitializedError('ConnectionManager', 'get connection', {
                operation: 'get-connection',
                destroyed: this.destroyed
            });
        }

        this.logger.debug('Getting real JDBC connection', {
            operation: 'get-connection',
            pooling: this.config?.enablePooling,
            poolSize: this.connectionPool.size
        });

        if (!this.config?.enablePooling) {
            // Create direct connection
            return await this.createDirectJDBCConnection();
        }

        // Try to get a healthy connection from the pool
        const availableConnection = this.findAvailablePooledConnection();
        if (availableConnection) {
            // Reserve before awaiting validation so another borrower cannot select it.
            availableConnection.isReserved = true;
            const valid = await this.validateConnectionBeforeUse(availableConnection);
            if (this.destroyed) throw new ConnectionError('Connection manager destroyed during connection validation');
            if (valid) {
                availableConnection.lastUsed = new Date();
                availableConnection.useCount++;
                availableConnection.isReserved = true;

                this.logger.debug('Reusing pooled JDBC connection', {
                    operation: 'reuse-connection',
                    connectionId: availableConnection.id,
                    jdbcConnectionId: availableConnection.jdbcConnection.id
                });

                // Emit connection acquired event
                this.emit(ConnectionEvent.CONNECTION_ACQUIRED, createEventData('connection-acquired', {
                    connectionId: availableConnection.id,
                    jdbcConnectionId: availableConnection.jdbcConnection.id,
                    fromPool: true,
                    poolUtilization: this.getStats().poolUtilization
                }, this.name));

                return availableConnection.jdbcConnection;
            } else {
                // Connection is not valid, remove it and try to create a new one
                this.removeInvalidConnection(availableConnection);
            }
        }

        // Create new connection if pool has capacity
        if (this.connectionPool.size + Math.max(this.pendingCreations, this.pendingCreationCompletions.size) < this.config.maxPoolSize) {
            this.pendingCreations++;
            let connectionId: string;
            try {
                connectionId = await this.createRealPoolConnection(true);
            } finally {
                this.pendingCreations--;
            }
            if (this.destroyed) throw new ConnectionError('Connection manager destroyed during connection acquisition');
            const pooledConnection = this.connectionPool.get(connectionId)!;
            pooledConnection.isReserved = true;

            // Emit connection acquired event for new connections
            this.emit(ConnectionEvent.CONNECTION_ACQUIRED, createEventData('connection-acquired', {
                connectionId: pooledConnection.id,
                jdbcConnectionId: pooledConnection.jdbcConnection.id,
                fromPool: false,
                poolUtilization: this.getStats().poolUtilization
            }, this.name));

            return pooledConnection.jdbcConnection;
        }

        // Pool is full, wait for available connection
        if (maxQueue !== undefined && this.queueDepth >= maxQueue) throw new ConnectionError('Connection queue full');
        return await this.waitForAvailableJDBCConnection(signal);
    }

    /**
     * Gets a connection for a transaction session - ensures same connection is used
     * @deprecated This method is no longer needed with the refactored TransactionManager v2.0
     * @async
     * @param {string} [sessionId] - Optional session identifier for transaction continuity
     * @returns {Promise<{connection: JDBCConnection, sessionId: string}>} Connection with session info
     * @throws {ModuleNotInitializedError} If the manager is not initialized.
     * @throws {ConnectionError} If creating a new connection fails.
     * @throws {ConnectionTimeoutError} If waiting for a connection times out.
     */
    public async getTransactionConnection(sessionId?: string): Promise<{ connection: JDBCConnection, sessionId: string }> {
        if (!this._initialized) {
            throw new ModuleNotInitializedError('ConnectionManager', 'get transaction connection', {
                operation: 'get-transaction-connection'
            });
        }

        this.logger.warn('getTransactionConnection is deprecated - use getConnection() directly', {
            operation: 'get-transaction-connection-deprecated',
            sessionId,
            reason: 'TransactionManager v2.0 uses simplified connection management'
        });

        const newSessionId = sessionId || `tx_legacy_${Date.now()}_${Math.random().toString(36).substring(2)}`;
        const existing = this.transactionSessions.get(newSessionId);
        if (existing) {
            existing.lastUsed = new Date();
            return { connection: existing.connection, sessionId: newSessionId };
        }
        let request = this.legacySessionRequests.get(newSessionId);
        if (!request) {
            request = this.getConnection().then(connection => {
                const session = { connection, sessionId: newSessionId, created: new Date(), lastUsed: new Date() };
                this.transactionSessions.set(newSessionId, session);
                return session;
            }).finally(() => { this.legacySessionRequests.delete(newSessionId); });
            this.legacySessionRequests.set(newSessionId, request);
        }
        const session = await request;
        return { connection: session.connection, sessionId: newSessionId };
    }

    /**
     * Releases a transaction session and its connection
     * @deprecated This method is no longer needed with the refactored TransactionManager v2.0
     * @async
     * @param {string} sessionId - The session identifier
     * @returns {Promise<void>}
     */
    public async releaseTransactionSession(sessionId: string): Promise<void> {
        this.logger.warn('releaseTransactionSession is deprecated - use releaseConnection() directly', {
            operation: 'release-transaction-session-deprecated',
            sessionId,
            reason: 'TransactionManager v2.0 uses simplified connection management'
        });

        const pending = this.legacySessionRequests.get(sessionId);
        if (pending) await pending;
        const session = this.transactionSessions.get(sessionId);
        if (session) {
            this.transactionSessions.delete(sessionId);
            await this.releaseConnection(session.connection);
        }
    }

    /**
     * Finds an available, healthy, and unreserved connection in the pool.
     * @private
     * @returns {PooledJDBCConnection | undefined} An available connection, or undefined if none is found.
     */
    private findAvailablePooledConnection(): PooledJDBCConnection | undefined {
        for (const connection of this.connectionPool.values()) {
            if (connection.state === ConnectionState.CONNECTED &&
                connection.health.isHealthy &&
                !connection.isReserved && !connection.isHealthChecking) {

                this.logger.debug('Found available pooled connection', {
                    operation: 'find-available-connection',
                    connectionId: connection.id,
                    jdbcConnectionId: connection.jdbcConnection.id,
                    useCount: connection.useCount,
                    lastUsed: connection.lastUsed
                });

                return connection;
            }
        }

        this.logger.debug('No available pooled connections found', {
            operation: 'find-available-connection',
            totalConnections: this.connectionPool.size,
            reservedConnections: Array.from(this.connectionPool.values()).filter(c => c.isReserved).length,
            healthyConnections: Array.from(this.connectionPool.values()).filter(c => c.health.isHealthy).length,
            connectedConnections: Array.from(this.connectionPool.values()).filter(c => c.state === ConnectionState.CONNECTED).length
        });

        return undefined;
    }

    /**
     * Creates a direct, non-pooled JDBC connection.
     * @private
     * @async
     * @returns {Promise<JDBCConnection>} A new direct JDBC connection.
     * @throws {ConfigurationError} If the JDBC factory is not initialized.
     * @throws {ConnectionError} If connection creation fails.
     */
    private async createDirectJDBCConnection(): Promise<JDBCConnection> {
        if (!this.jdbcFactory) {
            throw new ConfigurationError('JDBC factory not initialized', ['jdbcFactory'], {
                operation: 'create-direct-connection'
            });
        }

        const finishCreation = this.beginConnectionCreation();
        try {
            const jdbcConnection = await this.jdbcFactory.createConnectionFromManager();
            if (this.destroyed) {
                await jdbcConnection.close();
                throw new ConnectionError('Connection manager destroyed during connection creation');
            }

            this.stats.totalConnections++;
            this.stats.activeConnections++;

            this.logger.debug('Created direct JDBC connection', {
                operation: 'create-direct-connection',
                jdbcConnectionId: jdbcConnection.id
            });

            return jdbcConnection;

        } catch (error) {
            this.stats.failedConnections++;

            this.logger.error('Failed to create direct JDBC connection', {
                operation: 'create-direct-connection-error',
                error: error instanceof Error ? error.message : String(error)
            });

            // AUTO-RECONNECTION TRIGGER: Direct connection failure
            await this.triggerAutoReconnection('direct-connection-failure', {
                error: error instanceof Error ? error.message : String(error)
            });

            throw new ConnectionError(
                `Failed to create direct JDBC connection: ${error instanceof Error ? error.message : String(error)}`
            );
        } finally {
            finishCreation();
        }
    }

    /** Pending lease requests, in arrival order. */
    private readonly leaseWaiters = new Set<() => void>();

    /** Number of callers waiting for a JDBC lease. */
    public get queueDepth(): number { return this.leaseWaiters.size; }

    /** Start one replacement for queued callers when an invalid session leaves the pool. */
    private replaceForWaiters(): void {
        if (this.destroyed || !this.leaseWaiters.size || !this.config ||
            this.connectionPool.size + Math.max(this.pendingCreations, this.pendingCreationCompletions.size) >= this.config.maxPoolSize) return;
        this.pendingCreations++;
        void this.createRealPoolConnection().then(() => this.wakeLeaseWaiters(), error => {
            this.logger.warn('Failed to replace connection for queued requests', { error });
        }).finally(() => { this.pendingCreations--; });
    }

    /** Offer the oldest pending request the next available connection. */
    private wakeLeaseWaiters(): void {
        for (const waiter of this.leaseWaiters) waiter();
    }

    /** Request a lease with a deadline and wake immediately when pool capacity changes. */
    private async waitForAvailableJDBCConnection(signal?:AbortSignal): Promise<JDBCConnection> {
        const timeoutMs = this.config?.timeoutMs || 15000;
        const start = Date.now();
        return new Promise((resolve, reject) => {
            const cleanup = () => {
                clearTimeout(timer);
                signal?.removeEventListener('abort',cancel);
                this.leaseWaiters.delete(check);
            };
            const cancel = () => {
                cleanup();
                reject(signal!.reason);
                this.wakeLeaseWaiters();
            };
            const expire = () => {
                cleanup();
                this.reportStaleConnections();
                this.triggerAutoReconnection('connection-wait-timeout', {
                    timeoutMs, poolSize: this.connectionPool.size, maxPoolSize: this.config?.maxPoolSize
                }).catch(() => {});
                reject(new PoolExhaustedError(timeoutMs, this.connectionPool.size, this.config?.maxPoolSize || 0, {
                    reservedConnections: Array.from(this.connectionPool.values()).filter(c => c.isReserved).length
                }));
                this.wakeLeaseWaiters();
            };
            const check = () => {
                if (this.destroyed) {
                    cleanup();
                    reject(new ConnectionError('Connection manager destroyed while waiting'));
                    return;
                }
                if (Date.now() - start >= timeoutMs) {
                    expire();
                    return;
                }
                if (this.leaseWaiters.values().next().value !== check) return;
                const connection = this.findAvailablePooledConnection();
                if (!connection) return;
                cleanup();
                connection.lastUsed = new Date();
                connection.useCount++;
                connection.isReserved = true;
                this.emit(ConnectionEvent.CONNECTION_ACQUIRED, createEventData('connection-acquired', {
                    connectionId: connection.id, jdbcConnectionId: connection.jdbcConnection.id,
                    fromPool: true, poolUtilization: this.getStats().poolUtilization
                }, this.name));
                resolve(connection.jdbcConnection);
            };
            const timer = setTimeout(expire, timeoutMs);
            signal?.addEventListener('abort',cancel,{once:true});
            this.leaseWaiters.add(check);
            check();
        });
    }

    /**
     * Report long-running reservations without probing or reassigning their sessions.
     * The original borrower alone may release a connection while work is in progress.
     */
    private reportStaleConnections(): void {
        const now = Date.now();
        for (const connection of this.connectionPool.values()) {
            if (connection.isReserved && now - connection.lastUsed.getTime() > 45000) {
                this.logger.warn('Long-running connection reservation', {
                    operation: 'stale-reservation', connectionId: connection.id,
                    reservedForMs: now - connection.lastUsed.getTime()
                });
            }
        }
    }

    /**
     * Releases a JDBC connection. If pooling is enabled, the connection is returned
     * to the pool. If pooling is disabled, the connection is closed.
     * @async
     * @param {JDBCConnection} jdbcConnection - The JDBC connection to release.
     * @returns {Promise<void>} A promise that resolves when the connection is released.
     */
    public async releaseConnection(jdbcConnection: JDBCConnection): Promise<void> {
        const owner=this.checkoutByConnection.get(jdbcConnection);
        // Detach before returning the handle. A queued borrower can receive it before release resolves.
        this.checkoutByConnection.delete(jdbcConnection);
        try {await this.returnConnection(jdbcConnection);}
        finally {if(owner)this.borrowers.delete(owner);}
    }

    /** Validate and return a borrowed connection to its physical pool. */
    private async returnConnection(jdbcConnection:JDBCConnection):Promise<void> {
        if (!jdbcConnection) {
            this.logger.warn('Attempted to release null/undefined connection', {
                operation: 'release-connection-null'
            });
            return;
        }

        if (!this.config?.enablePooling) {
            // For direct connections, just close them
            try {
                await jdbcConnection.close();
                this.stats.activeConnections--;

                // Emit disconnection event for direct connection
                this.emit(ConnectionEvent.DISCONNECTED, createEventData('connection-closed', {
                    jdbcConnectionId: jdbcConnection.id,
                    connectionType: 'direct'
                }, this.name));
            } catch (error) {
                this.logger.warn('Error closing direct connection', {
                    operation: 'release-direct-connection',
                    jdbcConnectionId: jdbcConnection.id,
                    error: error instanceof Error ? error.message : String(error)
                });
            }
            return;
        }

        // Find the pooled connection by JDBC connection ID
        let connectionFound = false;
        for (const pooledConnection of this.connectionPool.values()) {
            if (pooledConnection.jdbcConnection.id === jdbcConnection.id) {
                connectionFound = true;
                
                // Validate connection before returning to pool
                const isValid = await this.validateConnectionBeforeUse(pooledConnection);
                if (isValid) {
                    pooledConnection.lastUsed = new Date();
                    pooledConnection.isReserved = false; // This is crucial!

                    this.logger.debug('Released JDBC connection back to pool', {
                        operation: 'release-connection',
                        connectionId: pooledConnection.id,
                        jdbcConnectionId: jdbcConnection.id,
                        wasReserved: true
                    });

                    // Emit connection released event
                    this.emit(ConnectionEvent.CONNECTION_RELEASED, createEventData('connection-released', {
                        connectionId: pooledConnection.id,
                        jdbcConnectionId: jdbcConnection.id,
                        useCount: pooledConnection.useCount,
                        poolSize: this.connectionPool.size
                    }, this.name));
                } else {
                    // Connection is invalid, remove it from pool
                    this.removeInvalidConnection(pooledConnection);
                    
                    this.logger.debug('Removed invalid connection during release', {
                        operation: 'release-invalid-connection',
                        connectionId: pooledConnection.id,
                        jdbcConnectionId: jdbcConnection.id
                    });
                }
                this.wakeLeaseWaiters();
                return;
            }
        }

        if (!connectionFound) {
            this.logger.warn('Attempted to release unknown JDBC connection', {
                operation: 'release-connection-unknown',
                jdbcConnectionId: jdbcConnection.id,
                poolSize: this.connectionPool.size
            });
            
            // Try to close the unknown connection anyway to prevent leaks
            try {
                await jdbcConnection.close();
            } catch (error) {
                this.logger.debug('Error closing unknown connection', {
                    operation: 'close-unknown-connection',
                    jdbcConnectionId: jdbcConnection.id,
                    error: error instanceof Error ? error.message : String(error)
                });
            }
        }
    }

    /**
     * Starts the periodic health monitoring of connections in the pool.
     * @private
     */
    private startHealthMonitoring(): void {
        if (!this.config?.healthCheckIntervalMs) {
            return;
        }

        this.healthCheckTimer = setInterval(
            () => this.performRealHealthChecks(),
            this.config.healthCheckIntervalMs
        );

        this.logger.debug('Health monitoring started for real JDBC connections with auto-reconnection support', {
            operation: 'start-health-monitoring',
            interval: this.config.healthCheckIntervalMs,
            autoReconnectionEnabled: this.isAutoReconnectionEnabled()
        });
    }

    /**
     * Performs health checks on all connections in the pool and triggers auto-reconnection if necessary.
     * @private
     * @async
     */
    private async performRealHealthChecks(): Promise<void> {
        if (this.destroyed) {
            return;
        }

        this.logger.debug('Performing real health checks with auto-reconnection support', {
            operation: 'health-check',
            connectionCount: this.connectionPool.size
        });

        const healthPromises = Array.from(this.connectionPool.values()).map(connection =>
            this.checkRealConnectionHealth(connection).catch(error => {
                this.logger.warn('Health check failed for real JDBC connection', {
                    operation: 'health-check-error',
                    connectionId: connection.id,
                    jdbcConnectionId: connection.jdbcConnection.id,
                    error: error instanceof Error ? error.message : String(error)
                });
            })
        );

        await Promise.allSettled(healthPromises);
        this.updateRealStats();

        // Count healthy connections
        const connections = Array.from(this.connectionPool.values());
        const healthyConnections = connections.filter(conn => conn.health.isHealthy).length;
        const totalConnections = connections.length;

        // Emit health check events
        if (healthyConnections === totalConnections && totalConnections > 0) {
            this.emit(ConnectionEvent.HEALTH_CHECK_PASSED, createEventData('health-check-passed', {
                totalConnections,
                healthyConnections
            }, this.name));
        } else if (totalConnections > 0) {
            this.emit(ConnectionEvent.HEALTH_CHECK_FAILED, createEventData('health-check-failed', {
                totalConnections,
                healthyConnections,
                unhealthyConnections: totalConnections - healthyConnections
            }, this.name));

            // AUTO-RECONNECTION TRIGGER: All connections are unhealthy
            if (healthyConnections === 0 && totalConnections > 0) {
                await this.triggerAutoReconnection('all-connections-unhealthy', {
                    totalConnections,
                    healthyConnections,
                    unhealthyConnections: totalConnections - healthyConnections
                });
            }
            // AUTO-RECONNECTION TRIGGER: High failure rate (>80% unhealthy)
            else if (totalConnections > 1 && (healthyConnections / totalConnections) < 0.2) {
                await this.triggerAutoReconnection('high-failure-rate', {
                    totalConnections,
                    healthyConnections,
                    unhealthyConnections: totalConnections - healthyConnections,
                    failureRate: ((totalConnections - healthyConnections) / totalConnections * 100).toFixed(1) + '%'
                });
            }
        }
    }

    /**
     * Performs a health check on a single pooled JDBC connection.
     * @private
     * @async
     * @param {PooledJDBCConnection} connection - The connection to check.
     */
    private async checkRealConnectionHealth(connection: PooledJDBCConnection): Promise<void> {
        const startTime = Date.now();

        // Skip health check if connection is currently reserved and recently used
        if (connection.isReserved || connection.isHealthChecking) {
            // Connection is actively being used, skip health check
            return;
        }

        connection.isHealthChecking = true;
        try {
            // Use real JDBC connection ping() method
            const isHealthy = await connection.jdbcConnection.ping();

            connection.health.isHealthy = isHealthy;
            connection.health.lastCheck = new Date();
            connection.health.responseTime = Date.now() - startTime;
            connection.health.lastPingTime = connection.health.responseTime;

            if (isHealthy) {
                connection.health.consecutiveFailures = 0;
                // Only update state if not currently in use
                if (!connection.isReserved) {
                    connection.state = ConnectionState.CONNECTED;
                }
            } else {
                connection.health.consecutiveFailures++;
                this.logger.warn('JDBC connection ping failed', {
                    operation: 'ping-failed',
                    connectionId: connection.id,
                    jdbcConnectionId: connection.jdbcConnection.id,
                    consecutiveFailures: connection.health.consecutiveFailures
                });
                
                // Mark as failed if too many consecutive failures and not in use
                if (connection.health.consecutiveFailures >= 3 && !connection.isReserved) {
                    connection.state = ConnectionState.FAILED;
                }
            }

        } catch (error) {
            connection.health.isHealthy = false;
            connection.health.lastCheck = new Date();
            connection.health.consecutiveFailures++;
            connection.health.errors.push(error instanceof Error ? error.message : String(error));

            // Keep only last 10 errors
            if (connection.health.errors.length > 10) {
                connection.health.errors = connection.health.errors.slice(-10);
            }

            // Mark connection as failed if too many consecutive failures and not currently in use
            if (connection.health.consecutiveFailures >= 3 && !connection.isReserved) {
                connection.state = ConnectionState.FAILED;
                this.logger.warn('JDBC connection marked as failed', {
                    operation: 'connection-failed',
                    connectionId: connection.id,
                    jdbcConnectionId: connection.jdbcConnection.id,
                    consecutiveFailures: connection.health.consecutiveFailures
                });
            }
        } finally {
            connection.isHealthChecking = false;
            this.wakeLeaseWaiters();
        }
    }

    /**
     * Starts the periodic cleanup of idle connections in the pool.
     * @private
     */
    private startCleanupTimer(): void {
        if (!this.config?.idleTimeoutMs) {
            return;
        }

        this.cleanupTimer = setInterval(
            () => this.cleanupIdleConnections(),
            this.config.idleTimeoutMs / 2 // Check twice as often as timeout
        );
        if (typeof this.cleanupTimer.unref === 'function') {
            this.cleanupTimer.unref();
        }

        this.logger.debug('Cleanup timer started for idle connections', {
            operation: 'start-cleanup',
            idleTimeout: this.config.idleTimeoutMs
        });
    }

    /**
     * Closes idle connections in the pool to maintain the minimum pool size.
     * @private
     * @async
     */
    private async cleanupIdleConnections(): Promise<void> {
        if (this.destroyed || !this.config) return;
        const idleThreshold = Date.now() - this.config.idleTimeoutMs;
        for (const [connectionId, connection] of this.connectionPool) {
            if (connection.isReserved || connection.isHealthChecking) continue;
            const failed = connection.state === ConnectionState.FAILED;
            const idle = connection.lastUsed.getTime() < idleThreshold;
            if (!failed && (!idle || this.connectionPool.size <= this.config.minPoolSize)) continue;

            // Remove before awaiting physical close so a borrower cannot select it.
            this.connectionPool.delete(connectionId);
            connection.state = ConnectionState.CLOSING;
            this.stats.activeConnections = Math.max(0, this.stats.activeConnections - 1);
            try {
                await connection.jdbcConnection.close();
                connection.state = ConnectionState.DISCONNECTED;
                this.emit(ConnectionEvent.DISCONNECTED, createEventData('connection-idle-closed', {
                    connectionId,
                    jdbcConnectionId: connection.jdbcConnection.id,
                    reason: failed ? 'failed-connection' : 'idle-timeout'
                }, this.name));
            } catch (error) {
                connection.state = ConnectionState.FAILED;
                this.logger.warn('Failed to close an evicted JDBC connection', {
                    operation: 'cleanup-idle-error', connectionId,
                    error: error instanceof Error ? error.message : String(error)
                });
            }
        }
        this.updateRealStats();
    }

    /**
     * Updates the internal statistics object with the latest data from the connection pool.
     * @private
     */
    private updateRealStats(): void {
        const totalConnections = this.connectionPool.size;
        const activeConnections = Array.from(this.connectionPool.values())
            .filter(conn => conn.state === ConnectionState.CONNECTED && conn.health.isHealthy).length;
        const failedConnections = Array.from(this.connectionPool.values())
            .filter(conn => conn.state === ConnectionState.FAILED).length;

        this.stats.activeConnections = activeConnections;
        this.stats.uptime = Date.now() - this.startTime;
        this.stats.maxConcurrentConnections = this.config?.maxPoolSize || 0;
        this.stats.poolUtilization = this.config?.maxPoolSize ?
            (totalConnections / this.config.maxPoolSize) * 100 : 0;
        this.stats.failureRate = totalConnections > 0 ?
            (failedConnections / totalConnections) * 100 : 0;

        // Calculate average response time from health checks
        const healthyConnections = Array.from(this.connectionPool.values())
            .filter(conn => conn.health.isHealthy && conn.health.lastPingTime);

        if (healthyConnections.length > 0) {
            this.stats.averageResponseTime = healthyConnections
                .reduce((sum, conn) => sum + conn.health.lastPingTime!, 0) / healthyConnections.length;
        }
    }

    /**
     * Gets a snapshot of the current connection statistics.
     * @returns {ConnectionStats} The current connection statistics.
     */
    public getStats(): ConnectionStats {
        this.updateRealStats();
        return { ...this.stats };
    }

    /**
     * Gets detailed information about each connection currently in the pool.
     * @returns {Array<object>} An array of objects, each containing details for one connection.
     */
    public getConnectionDetails(): Array<{
        id: string;
        jdbcConnectionId: string;
        state: ConnectionState;
        created: Date;
        lastUsed: Date;
        useCount: number;
        isReserved: boolean;
        health: ConnectionHealth;
    }> {
        return Array.from(this.connectionPool.values()).map(conn => ({
            id: conn.id,
            jdbcConnectionId: conn.jdbcConnection.id,
            state: conn.state,
            created: conn.created,
            lastUsed: conn.lastUsed,
            useCount: conn.useCount,
            isReserved: conn.isReserved,
            health: { ...conn.health }
        }));
    }

    /**
     * Forces all currently reserved connections to be released back to the pool.
     * This is intended for debugging and recovery scenarios.
     * @warning This can disrupt active operations and should be used with caution.
     */
    public forceReleaseAllConnections(): void {
        for (const connection of this.connectionPool.values()) {
            if (connection.isReserved) {
                connection.isReserved = false;
                connection.lastUsed = new Date();

                this.logger.debug('Force released reserved connection', {
                    operation: 'force-release',
                    connectionId: connection.id,
                    jdbcConnectionId: connection.jdbcConnection.id
                });
            }
        }
    }

    /**
     * Gets a comprehensive set of debugging information about the connection pool's state.
     * @returns {object} An object containing detailed debugging information.
     */
    public getPoolDebugInfo(): {
        totalConnections: number;
        reservedConnections: number;
        availableConnections: number;
        healthyConnections: number;
        connectedConnections: number;
        details: Array<{
            id: string;
            jdbcId: string;
            state: ConnectionState;
            isReserved: boolean;
            isHealthy: boolean;
            useCount: number;
            lastUsed: Date;
        }> ;
    } {
        const connections = Array.from(this.connectionPool.values());

        return {
            totalConnections: connections.length,
            reservedConnections: connections.filter(c => c.isReserved).length,
            availableConnections: connections.filter(c => !c.isReserved && c.health.isHealthy && c.state === ConnectionState.CONNECTED).length,
            healthyConnections: connections.filter(c => c.health.isHealthy).length,
            connectedConnections: connections.filter(c => c.state === ConnectionState.CONNECTED).length,
            details: connections.map(c => ({
                id: c.id,
                jdbcId: c.jdbcConnection.id,
                state: c.state,
                isReserved: c.isReserved,
                isHealthy: c.health.isHealthy,
                useCount: c.useCount,
                lastUsed: c.lastUsed
            }))
        };
    }

    /**
     * Tests all connections in the pool by pinging them and returns the results.
     * @async
     * @returns {Promise<object>} A promise that resolves with a detailed test result object.
     * @throws {ModuleNotInitializedError} If the manager is not initialized.
     */
    public async testAllConnections(): Promise<{
        totalTested: number;
        healthyConnections: number;
        failedConnections: number;
        details: Array<{
            connectionId: string;
            jdbcConnectionId: string;
            isHealthy: boolean;
            responseTime?: number;
            error?: string;
        }> ;
    }> {
        const results = {
            totalTested: 0,
            healthyConnections: 0,
            failedConnections: 0,
            details: [] as Array<{
                connectionId: string;
                jdbcConnectionId: string;
                isHealthy: boolean;
                responseTime?: number;
                error?: string;
            }>
        };

        this.logger.info('Testing all JDBC connections', {
            operation: 'test-all-connections',
            totalConnections: this.connectionPool.size
        });

        for (const connection of this.connectionPool.values()) {
            results.totalTested++;
            const startTime = Date.now();

            try {
                const isHealthy = await connection.jdbcConnection.ping();
                const responseTime = Date.now() - startTime;

                results.details.push({
                    connectionId: connection.id,
                    jdbcConnectionId: connection.jdbcConnection.id,
                    isHealthy,
                    responseTime
                });

                if (isHealthy) {
                    results.healthyConnections++;
                } else {
                    results.failedConnections++;
                }
            } catch (error) {
                results.failedConnections++;
                results.details.push({
                    connectionId: connection.id,
                    jdbcConnectionId: connection.jdbcConnection.id,
                    isHealthy: false,
                    error: error instanceof Error ? error.message : String(error)
                });
            }
        }

        this.logger.info('Connection testing completed', {
            operation: 'test-all-connections-complete',
            results
        });

        return results;
    }

    /**
     * Destroys the connection manager, closing all connections and cleaning up resources.
     * @async
     * @returns {Promise<void>} A promise that resolves when destruction is complete.
     */
    public async destroy(): Promise<void> {
        if (this.destroyed) {
            return;
        }

        this.logger.info('Destroying ConnectionManager and all JDBC connections', {
            operation: 'destroy',
            connectionsToClose: this.connectionPool.size,
            transactionSessionsToClose: this.transactionSessions.size
        });

        this.destroyed = true;
        this.wakeLeaseWaiters();
        this._initialized = false; // Reset initialization flag IMMEDIATELY to prevent new operations

        // Stop timers
        clearTimeout(this.reconnectionIntegrationTimer);
        this.reconnectionIntegrationTimer = undefined;
        if (this.healthCheckTimer) {
            clearInterval(this.healthCheckTimer);
            this.healthCheckTimer = undefined;
        }

        if (this.cleanupTimer) {
            clearInterval(this.cleanupTimer);
            this.cleanupTimer = undefined;
        }

        // Late creation must close its result before the owning factory is destroyed.
        await Promise.all(this.pendingCreationCompletions);

        // Close all real JDBC connections SYNCHRONOUSLY to ensure proper shutdown
        const closePromises = Array.from(this.connectionPool.values()).map(connection =>
            this.closeRealConnection(connection).catch(error => {
                this.logger.warn('Failed to close JDBC connection during destroy', {
                    operation: 'destroy-connection-error',
                    connectionId: connection.id,
                    jdbcConnectionId: connection.jdbcConnection.id,
                    error: error instanceof Error ? error.message : String(error)
                });
            })
        );

        // Wait for ALL connections to close before continuing
        await Promise.allSettled(closePromises);
        this.connectionPool.clear();
        this.transactionSessions.clear();

        // Emit pool destroyed event
        this.emit(ConnectionEvent.POOL_DESTROYED, createEventData('pool-destroyed', {
            connectionsDestroyed: closePromises.length
        }, this.name));

        // Closing a manager must not shut down sessions owned by other managers.
        // HSQLDB's shutdown=true URL closes file databases on the last session.
        if (this.jdbcFactory) {
            // Now destroy the JDBC factory
            try {
                await this.jdbcFactory.destroy();
            } catch (error) {
                this.logger.warn('Failed to destroy JDBC factory', {
                    operation: 'destroy-factory-error',
                    error: error instanceof Error ? error.message : String(error)
                });
            }
        }

        // Cleanup event emitter
        this.eventEmitter.destroy();

        resourceCleaner.unregister(this);

        this.logger.info('ConnectionManager destroyed successfully', {
            operation: 'destroy-complete',
            uptime: Date.now() - this.startTime
        });
    }

    /**
     * Closes a single pooled JDBC connection.
     * @private
     * @async
     * @param {PooledJDBCConnection} connection - The connection to close.
     * @returns {Promise<void>}
     * @throws {Error} If closing the connection fails.
     */
    private async closeRealConnection(connection: PooledJDBCConnection): Promise<void> {
        connection.state = ConnectionState.CLOSING;

        try {
            await connection.jdbcConnection.close();
            connection.state = ConnectionState.DISCONNECTED;
            this.stats.activeConnections--;

            this.logger.debug('Real JDBC connection closed', {
                operation: 'close-connection',
                connectionId: connection.id,
                jdbcConnectionId: connection.jdbcConnection.id
            });

        } catch (error) {
            this.logger.error('Failed to close real JDBC connection', {
                operation: 'close-connection-error',
                connectionId: connection.id,
                jdbcConnectionId: connection.jdbcConnection.id,
                error: error instanceof Error ? error.message : String(error)
            });
            throw error;
        }
    }

    /**
     * Gets the underlying JDBC connection factory instance.
     * @returns {JDBCConnectionFactory | undefined} The JDBC factory, or undefined if not initialized.
     */
    public getJDBCFactory(): JDBCConnectionFactory | undefined {
        return this.jdbcFactory;
    }

    /**
     * Adds an event listener for a connection event.
     * @param {ConnectionEvent} event - The event to listen for.
     * @param {ModuleEventListener<ConnectionEvent>} listener - The callback function.
     */
    public on(event: ConnectionEvent, listener: ModuleEventListener<ConnectionEvent>): void {
        this.eventEmitter.on(event, listener);
    }

    /**
     * Adds a one-time event listener for a connection event.
     * @param {ConnectionEvent} event - The event to listen for.
     * @param {ModuleEventListener<ConnectionEvent>} listener - The callback function.
     */
    public once(event: ConnectionEvent, listener: ModuleEventListener<ConnectionEvent>): void {
        this.eventEmitter.once(event, listener);
    }

    /**
     * Removes an event listener for a connection event.
     * @param {ConnectionEvent} event - The event to stop listening to.
     * @param {ModuleEventListener<ConnectionEvent>} listener - The listener to remove.
     */
    public off(event: ConnectionEvent, listener: ModuleEventListener<ConnectionEvent>): void {
        this.eventEmitter.off(event, listener);
    }

    /**
     * Emits an event to all registered listeners.
     * @param {ConnectionEvent} event - The event to emit.
     * @param {any} [data] - The data payload for the event.
     */
    public emit(event: ConnectionEvent, data?: any): void {
        this.eventEmitter.emit(event, data);
    }

    /**
     * Removes all listeners for a specific connection event, or all listeners if no event is specified.
     * @param {ConnectionEvent} [event] - The event to remove listeners from.
     */
    public removeAllListeners(event?: ConnectionEvent): void {
        this.eventEmitter.removeAllListeners(event);
    }

    /**
     * Gets the number of listeners for a specific connection event.
     * @param {ConnectionEvent} event - The event to count listeners for.
     * @returns {number} The number of listeners.
     */
    public listenerCount(event: ConnectionEvent): number {
        return this.eventEmitter.listenerCount(event);
    }

    /**
     * Gets an array of all connection event names that have listeners.
     * @returns {ConnectionEvent[]} An array of event names.
     */
    public eventNames(): ConnectionEvent[] {
        return this.eventEmitter.eventNames();
    }

    /**
     * Validates a connection before returning it to ensure it's still usable.
     * @private
     * @async
     * @param {PooledJDBCConnection} connection - The connection to validate.
     * @returns {Promise<boolean>} True if the connection is valid, false otherwise.
     */
    private async validateConnectionBeforeUse(connection: PooledJDBCConnection): Promise<boolean> {
        try {
            // Quick validation: check if the connection is still active
            if (!connection.jdbcConnection.isActive) {
                this.logger.debug('Connection inactive, removing from pool', {
                    operation: 'validate-connection',
                    connectionId: connection.id,
                    jdbcConnectionId: connection.jdbcConnection.id
                });
                return false;
            }

            // For critical operations, perform a lightweight ping
            const isHealthy = await connection.jdbcConnection.ping();
            if (!isHealthy) {
                this.logger.debug('Connection ping failed, removing from pool', {
                    operation: 'validate-connection',
                    connectionId: connection.id,
                    jdbcConnectionId: connection.jdbcConnection.id
                });
                return false;
            }

            // Update health status
            connection.health.isHealthy = true;
            connection.health.lastCheck = new Date();
            connection.health.consecutiveFailures = 0;

            return true;
        } catch (error) {
            this.logger.warn('Connection validation failed', {
                operation: 'validate-connection',
                connectionId: connection.id,
                jdbcConnectionId: connection.jdbcConnection.id,
                error: error instanceof Error ? error.message : String(error)
            });
            return false;
        }
    }

    /**
     * Removes an invalid connection from the pool.
     * @private
     * @param {PooledJDBCConnection} connection - The connection to remove.
     */
    private removeInvalidConnection(connection: PooledJDBCConnection): void {
        this.logger.debug('Removing invalid connection from pool', {
            operation: 'remove-invalid-connection',
            connectionId: connection.id,
            jdbcConnectionId: connection.jdbcConnection.id
        });

        try {
            // Mark as failed and close
            connection.state = ConnectionState.FAILED;
            connection.health.isHealthy = false;
            const jdbc = connection.jdbcConnection;
            (jdbc.discard ? jdbc.discard() : jdbc.close()).catch(error => {
                this.logger.debug('Error closing invalid connection', {
                    operation: 'close-invalid-connection',
                    connectionId: connection.id,
                    error: error instanceof Error ? error.message : String(error)
                });
            });
        } catch (error) {
            this.logger.debug('Error during connection removal', {
                operation: 'remove-invalid-connection-error',
                connectionId: connection.id,
                error: error instanceof Error ? error.message : String(error)
            });
        }

        // Remove from pool
        this.connectionPool.delete(connection.id);
        this.stats.activeConnections--;
        this.stats.failedConnections++;
        this.replaceForWaiters();
    }
}