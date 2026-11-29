/**
 * Entry Types Configuration - Single Source of Truth
 *
 * This file defines ALL entry types, their filters, and valid values.
 * Types are generated from this config, eliminating duplication.
 *
 * RULES:
 * 1. Filter keys in 'filters' object become the category name (e.g., 'statuses')
 * 2. 'urlKey' is what gets sent to the API (e.g., 'dumpStatuses')
 * 3. 'values' array contains all valid values for that filter
 * 4. If a value isn't in any filter's values array, it becomes a 'tag'
 */

// ============================================================================
// FILTER DEFINITION
// ============================================================================

export interface FilterConfig {
  /** API query parameter key (e.g., 'dumpStatuses') */
  urlKey: string;
  /** Display name in UI (e.g., 'Status') */
  displayName: string;
  /** All valid values for this filter. Empty array = dynamic/accepts any value */
  values: readonly string[];
}

export interface EntryTypeConfig {
  /** Singular display name */
  displayName: string;
  /** Plural display name */
  pluralName: string;
  /** Route path (e.g., 'dumps') */
  route: string;
  /** Lucide icon name */
  icon: string;
  /**
   * Whether this entry's payload carries a `duration`.
   *
   * The duration filter is a bound on that field, and an entry that measures
   * nothing cannot satisfy one — the storages exclude those rather than letting
   * them through, so offering the control on a page of exceptions or log lines
   * would give a reader a filter that can only empty the table.
   */
  measuresDuration: boolean;
  /** Filter configurations */
  filters: Record<string, FilterConfig>;
}

// ============================================================================
// ENTRY TYPES CONFIGURATION
// ============================================================================

export const ENTRY_TYPES = {
  // ─────────────────────────────────────────────────────────────────────────
  // REQUEST
  // ─────────────────────────────────────────────────────────────────────────
  request: {
    displayName: 'Request',
    pluralName: 'Requests',
    route: 'requests',
    icon: 'Globe',
    measuresDuration: true,
    filters: {
      methods: {
        urlKey: 'methods',
        displayName: 'Method',
        values: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'GRAPHQL'],
      },
      statuses: {
        urlKey: 'statuses',
        displayName: 'Status',
        values: [], // Dynamic - any HTTP status code
      },
      paths: {
        urlKey: 'paths',
        displayName: 'Path',
        values: [], // Dynamic
      },
      controllers: {
        urlKey: 'controllers',
        displayName: 'Controller',
        values: [], // Dynamic
      },
      hostnames: {
        urlKey: 'hostnames',
        displayName: 'Hostname',
        values: [], // Dynamic
      },
      ips: {
        urlKey: 'ips',
        displayName: 'IP',
        values: [], // Dynamic
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // QUERY
  // ─────────────────────────────────────────────────────────────────────────
  query: {
    displayName: 'Query',
    pluralName: 'Queries',
    route: 'queries',
    icon: 'Database',
    measuresDuration: true,
    filters: {
      types: {
        urlKey: 'queryTypes',
        displayName: 'Type',
        values: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE'],
      },
      sources: {
        urlKey: 'sources',
        displayName: 'Source',
        values: ['typeorm', 'prisma', 'mongodb', 'sequelize', 'knex', 'mikro-orm', 'drizzle'],
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // EXCEPTION
  // ─────────────────────────────────────────────────────────────────────────
  exception: {
    displayName: 'Exception',
    pluralName: 'Exceptions',
    route: 'exceptions',
    icon: 'AlertTriangle',
    measuresDuration: false,
    filters: {
      names: {
        urlKey: 'names',
        displayName: 'Name',
        values: [], // Dynamic - exception names
      },
      methods: {
        urlKey: 'methods',
        displayName: 'Method',
        values: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
      },
      paths: {
        urlKey: 'paths',
        displayName: 'Path',
        values: [], // Dynamic
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // LOG
  // ─────────────────────────────────────────────────────────────────────────
  log: {
    displayName: 'Log',
    pluralName: 'Logs',
    route: 'logs',
    icon: 'FileText',
    measuresDuration: false,
    filters: {
      levels: {
        urlKey: 'levels',
        displayName: 'Level',
        values: ['log', 'error', 'warn', 'debug', 'verbose', 'fatal', 'info'],
      },
      contexts: {
        urlKey: 'contexts',
        displayName: 'Context',
        values: [], // Dynamic
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // EVENT
  // ─────────────────────────────────────────────────────────────────────────
  event: {
    displayName: 'Event',
    pluralName: 'Events',
    route: 'events',
    icon: 'Zap',
    measuresDuration: true,
    filters: {
      names: {
        urlKey: 'eventNames',
        displayName: 'Event',
        values: [], // Dynamic
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // JOB
  // ─────────────────────────────────────────────────────────────────────────
  job: {
    displayName: 'Job',
    pluralName: 'Jobs',
    route: 'jobs',
    icon: 'Briefcase',
    measuresDuration: true,
    filters: {
      names: {
        urlKey: 'jobNames',
        displayName: 'Job',
        values: [], // Dynamic - job names
      },
      statuses: {
        urlKey: 'jobStatuses',
        displayName: 'Status',
        values: ['waiting', 'active', 'completed', 'failed', 'delayed', 'paused', 'stuck'],
      },
      queues: {
        urlKey: 'queues',
        displayName: 'Queue',
        values: [], // Dynamic
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // SCHEDULE
  // ─────────────────────────────────────────────────────────────────────────
  schedule: {
    displayName: 'Schedule',
    pluralName: 'Schedule',
    route: 'schedule',
    icon: 'Clock',
    measuresDuration: true,
    filters: {
      names: {
        urlKey: 'scheduleNames',
        displayName: 'Task',
        values: [], // Dynamic - task names
      },
      statuses: {
        urlKey: 'scheduleStatuses',
        displayName: 'Status',
        values: ['started', 'completed', 'failed', 'skipped', 'running'],
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // CACHE
  // ─────────────────────────────────────────────────────────────────────────
  cache: {
    displayName: 'Cache',
    pluralName: 'Cache',
    route: 'cache',
    icon: 'HardDrive',
    measuresDuration: true,
    filters: {
      operations: {
        urlKey: 'cacheOperations',
        displayName: 'Operation',
        values: ['get', 'set', 'del', 'clear', 'has', 'reset', 'mget', 'mset'],
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // MAIL
  // ─────────────────────────────────────────────────────────────────────────
  mail: {
    displayName: 'Mail',
    pluralName: 'Mail',
    route: 'mail',
    icon: 'Mail',
    measuresDuration: true,
    filters: {
      statuses: {
        urlKey: 'mailStatuses',
        displayName: 'Status',
        values: ['sent', 'failed', 'pending', 'queued', 'delivered', 'bounced', 'error'],
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // HTTP CLIENT
  // ─────────────────────────────────────────────────────────────────────────
  'http-client': {
    displayName: 'HTTP Client',
    pluralName: 'HTTP Client',
    route: 'http-client',
    icon: 'Globe',
    measuresDuration: true,
    filters: {
      methods: {
        urlKey: 'methods',
        displayName: 'Method',
        values: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
      },
      statuses: {
        urlKey: 'statuses',
        displayName: 'Status',
        values: [], // Dynamic - any HTTP status
      },
      hostnames: {
        urlKey: 'hostnames',
        displayName: 'Hostname',
        values: [], // Dynamic
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // REDIS
  // ─────────────────────────────────────────────────────────────────────────
  redis: {
    displayName: 'Redis',
    pluralName: 'Redis',
    route: 'redis',
    icon: 'Database',
    measuresDuration: true,
    filters: {
      commands: {
        urlKey: 'redisCommands',
        displayName: 'Command',
        values: ['GET', 'SET', 'DEL', 'HGET', 'HSET', 'HDEL', 'HGETALL', 'LPUSH', 'RPUSH', 'LPOP', 'RPOP', 'LRANGE', 'SADD', 'SREM', 'SMEMBERS', 'ZADD', 'ZRANGE', 'ZREM', 'EXPIRE', 'TTL', 'KEYS', 'SCAN', 'PING', 'INFO', 'INCR', 'DECR', 'MGET', 'MSET', 'PUBLISH', 'SUBSCRIBE'],
      },
      statuses: {
        urlKey: 'redisStatuses',
        displayName: 'Status',
        values: ['success', 'failed', 'error', 'timeout'],
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // MODEL
  // ─────────────────────────────────────────────────────────────────────────
  model: {
    displayName: 'Model',
    pluralName: 'Models',
    route: 'models',
    icon: 'Box',
    measuresDuration: true,
    filters: {
      actions: {
        urlKey: 'modelActions',
        displayName: 'Action',
        values: ['find', 'findOne', 'findMany', 'create', 'update', 'delete', 'save', 'remove', 'count', 'aggregate', 'upsert', 'createMany', 'updateMany', 'deleteMany'],
      },
      entities: {
        urlKey: 'entities',
        displayName: 'Entity',
        values: [], // Dynamic
      },
      sources: {
        urlKey: 'modelSources',
        displayName: 'Source',
        values: ['typeorm', 'prisma', 'mongoose', 'sequelize', 'mikro-orm', 'drizzle'],
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // NOTIFICATION
  // ─────────────────────────────────────────────────────────────────────────
  notification: {
    displayName: 'Notification',
    pluralName: 'Notifications',
    route: 'notifications',
    icon: 'Bell',
    measuresDuration: true,
    filters: {
      types: {
        urlKey: 'notificationTypes',
        displayName: 'Type',
        values: ['email', 'sms', 'push', 'socket', 'webhook', 'slack', 'telegram', 'discord'],
      },
      statuses: {
        urlKey: 'notificationStatuses',
        displayName: 'Status',
        values: ['sent', 'failed', 'pending', 'delivered', 'read', 'error', 'queued'],
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // VIEW
  // ─────────────────────────────────────────────────────────────────────────
  view: {
    displayName: 'View',
    pluralName: 'Views',
    route: 'views',
    icon: 'Layout',
    measuresDuration: true,
    filters: {
      formats: {
        urlKey: 'viewFormats',
        displayName: 'Format',
        values: ['html', 'json', 'xml', 'pdf', 'csv', 'text', 'markdown'],
      },
      statuses: {
        urlKey: 'viewStatuses',
        displayName: 'Status',
        values: ['rendered', 'error', 'failed', 'cached', 'success'],
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // COMMAND
  // ─────────────────────────────────────────────────────────────────────────
  command: {
    displayName: 'Command',
    pluralName: 'Commands',
    route: 'commands',
    icon: 'Terminal',
    measuresDuration: true,
    filters: {
      statuses: {
        urlKey: 'commandStatuses',
        displayName: 'Status',
        // What a command is recorded with since 0.21, once it settles. An
        // `executing` entry from before is still shown, and its badge links.
        values: ['completed', 'failed'],
      },
      names: {
        urlKey: 'commandNames',
        displayName: 'Command',
        values: [], // Dynamic
      },
      // The @nestjs/cqrs bus it went through; no kind is a command.
      kinds: {
        urlKey: 'commandKinds',
        displayName: 'Kind',
        values: ['command', 'query', 'event'],
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // GATE
  // ─────────────────────────────────────────────────────────────────────────
  gate: {
    displayName: 'Gate',
    pluralName: 'Gates',
    route: 'gates',
    icon: 'Shield',
    measuresDuration: true,
    filters: {
      names: {
        urlKey: 'gateNames',
        displayName: 'Gate',
        values: [], // Dynamic
      },
      results: {
        urlKey: 'gateResults',
        displayName: 'Result',
        values: ['allowed', 'denied'],
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // BATCH
  // ─────────────────────────────────────────────────────────────────────────
  batch: {
    displayName: 'Batch',
    pluralName: 'Batches',
    route: 'batches',
    icon: 'Layers',
    measuresDuration: true,
    filters: {
      operations: {
        urlKey: 'batchOperations',
        displayName: 'Operation',
        values: ['insert', 'update', 'delete', 'upsert', 'sync'],
      },
      statuses: {
        urlKey: 'batchStatuses',
        displayName: 'Status',
        values: ['pending', 'processing', 'completed', 'failed', 'partial', 'cancelled'],
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // DUMP
  // ─────────────────────────────────────────────────────────────────────────
  dump: {
    displayName: 'Dump',
    pluralName: 'Dumps',
    route: 'dumps',
    icon: 'HardDrive',
    measuresDuration: true,
    filters: {
      operations: {
        urlKey: 'dumpOperations',
        displayName: 'Operation',
        values: ['export', 'import', 'backup', 'restore', 'migrate', 'sync'],
      },
      formats: {
        urlKey: 'dumpFormats',
        displayName: 'Format',
        values: ['json', 'csv', 'xml', 'sql', 'yaml', 'binary', 'xlsx'],
      },
      statuses: {
        urlKey: 'dumpStatuses',
        displayName: 'Status',
        values: ['pending', 'completed', 'failed', 'error', 'success', 'cancelled', 'running'],
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // GRAPHQL
  // ─────────────────────────────────────────────────────────────────────────
  graphql: {
    displayName: 'GraphQL',
    pluralName: 'GraphQL',
    route: 'graphql',
    icon: 'Hexagon',
    measuresDuration: true,
    filters: {
      operationTypes: {
        urlKey: 'operationTypes',
        displayName: 'Type',
        values: ['query', 'mutation', 'subscription'],
      },
      operationNames: {
        urlKey: 'operationNames',
        displayName: 'Operation',
        values: [], // Dynamic
      },
      statuses: {
        urlKey: 'statuses',
        displayName: 'Status',
        values: [], // Dynamic - any HTTP status
      },
      ips: {
        urlKey: 'ips',
        displayName: 'IP',
        values: [], // Dynamic
      },
      // Note: hasErrors and hasN1 are boolean filters handled via URL params directly,
      // not through the filter config (similar to slow/resolved in other pages)
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // MESSAGE
  // ─────────────────────────────────────────────────────────────────────────
  message: {
    displayName: 'Message',
    pluralName: 'Messages',
    route: 'messages',
    icon: 'Send',
    measuresDuration: true,
    filters: {
      statuses: {
        urlKey: 'messageStatuses',
        displayName: 'Status',
        values: ['completed', 'failed'],
      },
      transports: {
        urlKey: 'messageTransports',
        displayName: 'Transport',
        values: ['tcp', 'redis', 'nats', 'mqtt', 'rmq', 'kafka', 'grpc'],
      },
      patterns: {
        urlKey: 'messagePatterns',
        displayName: 'Pattern',
        values: [], // Dynamic
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // WEBSOCKET
  // ─────────────────────────────────────────────────────────────────────────
  websocket: {
    displayName: 'WebSocket',
    pluralName: 'WebSockets',
    route: 'websockets',
    icon: 'Plug',
    measuresDuration: true,
    filters: {
      statuses: {
        urlKey: 'websocketStatuses',
        displayName: 'Status',
        values: ['completed', 'failed'],
      },
      events: {
        urlKey: 'websocketEvents',
        displayName: 'Event',
        values: [], // Dynamic
      },
      gateways: {
        urlKey: 'gateways',
        displayName: 'Gateway',
        values: [], // Dynamic
      },
    },
  },
} as const;

// ============================================================================
// TYPE GENERATION
// ============================================================================

/** All entry type keys */
export type EntryTypeName = keyof typeof ENTRY_TYPES;

/** Route names (plural forms used in URLs) */
export type ListType =
  | 'requests' | 'queries' | 'exceptions' | 'logs' | 'events'
  | 'jobs' | 'cache' | 'mail' | 'schedule' | 'http-client'
  | 'redis' | 'models' | 'notifications' | 'views' | 'commands'
  | 'gates' | 'batches' | 'dumps' | 'graphql' | 'messages' | 'websockets';

/** Generate all possible URL keys from the config */
type ExtractUrlKeys<T> = T extends { filters: infer F }
  ? F extends Record<string, { urlKey: infer U }>
    ? U
    : never
  : never;

type AllUrlKeys = ExtractUrlKeys<typeof ENTRY_TYPES[keyof typeof ENTRY_TYPES]>;

/** All valid filter URL keys */
export type FilterUrlKey = AllUrlKeys | 'tags' | 'search' | 'path' | 'requestId';

/** All category names used in filters (like 'types', 'operations', 'statuses') */
export type FilterCategory =
  | 'methods' | 'statuses' | 'paths' | 'controllers' | 'hostnames' | 'ips'
  | 'types' | 'sources' | 'names' | 'levels' | 'contexts'
  | 'queues' | 'operations' | 'commands' | 'formats'
  | 'actions' | 'entities' | 'results' | 'kinds'
  | 'operationTypes' | 'operationNames'
  | 'transports' | 'patterns' | 'events' | 'gateways';

/**
 * Filter type for ClickableBadge navigation.
 *
 * Includes all URL keys, category names, and 'tag' for custom tags.
 *
 * IMPORTANT: When using ClickableBadge in detail views, always use CATEGORY NAMES
 * (e.g., 'statuses', 'operations'), NOT URL keys (e.g., 'dumpStatuses', 'dumpOperations').
 * The URL key mapping is handled automatically by useEntryFilters based on the listType.
 *
 * @example
 * // CORRECT - uses category name
 * <ClickableBadge listType="dumps" filterType="statuses" filterValue="completed" />
 *
 * // WRONG - uses URL key directly (avoid this!)
 * <ClickableBadge listType="dumps" filterType="dumpStatuses" filterValue="completed" />
 */
export type FilterType = FilterUrlKey | FilterCategory | 'tag';

// ============================================================================
// ROUTE MAPPING
// ============================================================================

/** Map route to entry type name */
const ROUTE_TO_TYPE: Record<string, EntryTypeName> = {
  requests: 'request',
  queries: 'query',
  exceptions: 'exception',
  logs: 'log',
  events: 'event',
  jobs: 'job',
  schedule: 'schedule',
  cache: 'cache',
  mail: 'mail',
  'http-client': 'http-client',
  redis: 'redis',
  models: 'model',
  notifications: 'notification',
  views: 'view',
  commands: 'command',
  gates: 'gate',
  batches: 'batch',
  dumps: 'dump',
  graphql: 'graphql',
  messages: 'message',
  websockets: 'websocket',
};

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Get entry type config by route or type name
 */
export function getEntryConfig(routeOrType: string): EntryTypeConfig | undefined {
  // Try direct match first
  if (routeOrType in ENTRY_TYPES) {
    return ENTRY_TYPES[routeOrType as EntryTypeName];
  }
  // Try route mapping
  const typeName = ROUTE_TO_TYPE[routeOrType];
  if (typeName) {
    return ENTRY_TYPES[typeName];
  }
  return undefined;
}

/**
 * Validate that all required configs exist - call in dev mode
 */
export function validateConfig(): string[] {
  const errors: string[] = [];

  for (const [typeName, config] of Object.entries(ENTRY_TYPES)) {
    if (!config.displayName) errors.push(`${typeName}: missing displayName`);
    if (!config.route) errors.push(`${typeName}: missing route`);
    if (!config.filters) errors.push(`${typeName}: missing filters`);
    if (typeof config.measuresDuration !== 'boolean') {
      errors.push(`${typeName}: missing measuresDuration`);
    }

    for (const [filterName, filter] of Object.entries(config.filters)) {
      if (!filter.urlKey) errors.push(`${typeName}.${filterName}: missing urlKey`);
      if (!filter.displayName) errors.push(`${typeName}.${filterName}: missing displayName`);
    }
  }

  return errors;
}

// ============================================================================
// ALIASES (for backwards compatibility)
// ============================================================================

/** Alias for getEntryConfig */
export const getEntryTypeConfig = getEntryConfig;

// Run validation in development (Vite provides import.meta.env)
if (import.meta.env?.DEV) {
  const errors = validateConfig();
  if (errors.length > 0) {
    console.error('[entryTypes] Configuration errors:', errors);
  }
}
