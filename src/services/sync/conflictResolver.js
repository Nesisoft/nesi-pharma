/**
 * Conflict Resolver - Phase 6: Enterprise Sync
 *
 * Handles conflict detection and resolution strategies for offline sync.
 * Supports multiple resolution strategies: client-wins, server-wins, merge, manual.
 */

import db from '../database/db';

// Resolution strategies
export const RESOLUTION_STRATEGY = {
  CLIENT_WINS: 'client_wins',
  SERVER_WINS: 'server_wins',
  MERGE: 'merge',
  MANUAL: 'manual',
};

// Field merge strategies
export const FIELD_STRATEGY = {
  TAKE_CLIENT: 'take_client',
  TAKE_SERVER: 'take_server',
  TAKE_LATEST: 'take_latest',
  CONCATENATE: 'concatenate',
  SUM: 'sum',
  MAX: 'max',
  MIN: 'min',
};

// Default field strategies by entity type
const DEFAULT_FIELD_STRATEGIES = {
  products: {
    name: FIELD_STRATEGY.TAKE_LATEST,
    description: FIELD_STRATEGY.TAKE_LATEST,
    selling_price: FIELD_STRATEGY.TAKE_LATEST,
    cost_price: FIELD_STRATEGY.TAKE_LATEST,
    stock_quantity: FIELD_STRATEGY.TAKE_SERVER, // Server is authoritative for stock
    notes: FIELD_STRATEGY.CONCATENATE,
  },
  customers: {
    name: FIELD_STRATEGY.TAKE_LATEST,
    phone: FIELD_STRATEGY.TAKE_LATEST,
    email: FIELD_STRATEGY.TAKE_LATEST,
    address: FIELD_STRATEGY.TAKE_LATEST,
    credit_limit: FIELD_STRATEGY.TAKE_SERVER,
    balance: FIELD_STRATEGY.TAKE_SERVER, // Server is authoritative for balance
  },
  inventory: {
    quantity: FIELD_STRATEGY.TAKE_SERVER, // Server is authoritative
    reorder_level: FIELD_STRATEGY.TAKE_LATEST,
    reorder_quantity: FIELD_STRATEGY.TAKE_LATEST,
  },
  sales: {
    // Sales are append-only, conflicts should be rare
    status: FIELD_STRATEGY.TAKE_SERVER,
    notes: FIELD_STRATEGY.CONCATENATE,
  },
};

/**
 * Detect conflicts between local and server versions
 */
export const detectConflict = (localVersion, serverVersion, entityType) => {
  if (!localVersion || !serverVersion) {
    return { hasConflict: false };
  }

  const localUpdated = new Date(localVersion.updated_at || localVersion.created_at);
  const serverUpdated = new Date(serverVersion.updated_at || serverVersion.created_at);

  // No conflict if server version is older or same
  if (serverUpdated <= localUpdated) {
    return { hasConflict: false };
  }

  // Find conflicting fields
  const conflicts = [];
  const ignoredFields = ['id', 'created_at', 'updated_at', 'sync_version', 'organization_id', 'branch_id'];

  for (const key of Object.keys(serverVersion)) {
    if (ignoredFields.includes(key)) continue;

    const localValue = localVersion[key];
    const serverValue = serverVersion[key];

    if (JSON.stringify(localValue) !== JSON.stringify(serverValue)) {
      conflicts.push({
        field: key,
        localValue,
        serverValue,
      });
    }
  }

  return {
    hasConflict: conflicts.length > 0,
    conflicts,
    localUpdated,
    serverUpdated,
  };
};

/**
 * Resolve a conflict using specified strategy
 */
export const resolveConflict = (localVersion, serverVersion, entityType, strategy = RESOLUTION_STRATEGY.SERVER_WINS) => {
  switch (strategy) {
    case RESOLUTION_STRATEGY.CLIENT_WINS:
      return {
        resolved: { ...localVersion, _conflict_resolved: true, _resolution: 'client_wins' },
        strategy,
      };

    case RESOLUTION_STRATEGY.SERVER_WINS:
      return {
        resolved: { ...serverVersion, _conflict_resolved: true, _resolution: 'server_wins' },
        strategy,
      };

    case RESOLUTION_STRATEGY.MERGE:
      return {
        resolved: mergeVersions(localVersion, serverVersion, entityType),
        strategy,
      };

    case RESOLUTION_STRATEGY.MANUAL:
      return {
        resolved: null,
        requiresManual: true,
        strategy,
      };

    default:
      throw new Error(`Unknown resolution strategy: ${strategy}`);
  }
};

/**
 * Merge two versions using field-level strategies
 */
const mergeVersions = (localVersion, serverVersion, entityType) => {
  const fieldStrategies = DEFAULT_FIELD_STRATEGIES[entityType] || {};
  const merged = { ...serverVersion }; // Start with server as base

  for (const [field, strategy] of Object.entries(fieldStrategies)) {
    const localValue = localVersion[field];
    const serverValue = serverVersion[field];

    if (localValue === undefined && serverValue === undefined) continue;

    merged[field] = mergeField(localValue, serverValue, strategy, localVersion, serverVersion);
  }

  merged._conflict_resolved = true;
  merged._resolution = 'merge';

  return merged;
};

/**
 * Merge a single field using specified strategy
 */
const mergeField = (localValue, serverValue, strategy, localVersion, serverVersion) => {
  switch (strategy) {
    case FIELD_STRATEGY.TAKE_CLIENT:
      return localValue;

    case FIELD_STRATEGY.TAKE_SERVER:
      return serverValue;

    case FIELD_STRATEGY.TAKE_LATEST:
      const localUpdated = new Date(localVersion.updated_at || 0);
      const serverUpdated = new Date(serverVersion.updated_at || 0);
      return localUpdated > serverUpdated ? localValue : serverValue;

    case FIELD_STRATEGY.CONCATENATE:
      if (!localValue) return serverValue;
      if (!serverValue) return localValue;
      if (localValue === serverValue) return localValue;
      return `${serverValue}\n---\n${localValue}`;

    case FIELD_STRATEGY.SUM:
      return (Number(localValue) || 0) + (Number(serverValue) || 0);

    case FIELD_STRATEGY.MAX:
      return Math.max(Number(localValue) || 0, Number(serverValue) || 0);

    case FIELD_STRATEGY.MIN:
      return Math.min(Number(localValue) || 0, Number(serverValue) || 0);

    default:
      return serverValue;
  }
};

/**
 * Apply resolved conflict to local database
 */
export const applyResolution = async (entityType, entityId, resolvedData) => {
  const table = db[entityType];
  if (!table) {
    throw new Error(`Unknown entity type: ${entityType}`);
  }

  await table.put({
    ...resolvedData,
    id: entityId,
    _synced: true,
    _conflict_resolved_at: new Date().toISOString(),
  });

  return resolvedData;
};

/**
 * Get all unresolved conflicts
 */
export const getUnresolvedConflicts = async () => {
  // This would query the sync_queue for items with CONFLICT status
  const conflicts = await db.sync_queue
    .where('status')
    .equals('conflict')
    .toArray();

  return conflicts.map(item => ({
    ...item,
    data: JSON.parse(item.data || '{}'),
    metadata: JSON.parse(item.metadata || '{}'),
  }));
};

/**
 * Create a conflict diff for UI display
 */
export const createConflictDiff = (localVersion, serverVersion, entityType) => {
  const detection = detectConflict(localVersion, serverVersion, entityType);

  if (!detection.hasConflict) {
    return { hasConflict: false };
  }

  const fieldStrategies = DEFAULT_FIELD_STRATEGIES[entityType] || {};

  return {
    hasConflict: true,
    entityType,
    entityId: localVersion.id,
    localUpdated: detection.localUpdated,
    serverUpdated: detection.serverUpdated,
    fields: detection.conflicts.map(c => ({
      ...c,
      suggestedStrategy: fieldStrategies[c.field] || FIELD_STRATEGY.TAKE_SERVER,
    })),
    suggestedResolution: RESOLUTION_STRATEGY.MERGE,
  };
};

/**
 * Batch resolve conflicts with a single strategy
 */
export const batchResolve = async (conflicts, strategy) => {
  const results = [];

  for (const conflict of conflicts) {
    try {
      const localData = JSON.parse(conflict.data || '{}');
      const serverData = JSON.parse(conflict.metadata || '{}').server_version;

      if (!serverData) {
        results.push({ id: conflict.id, success: false, error: 'No server version' });
        continue;
      }

      const { resolved } = resolveConflict(
        localData,
        serverData,
        conflict.entity_type,
        strategy
      );

      if (resolved) {
        await applyResolution(conflict.entity_type, conflict.entity_id, resolved);

        // Mark conflict as resolved in queue
        await db.sync_queue.update(conflict.id, {
          status: 'completed',
          processed_at: new Date().toISOString(),
        });

        results.push({ id: conflict.id, success: true, resolved });
      } else {
        results.push({ id: conflict.id, success: false, error: 'Manual resolution required' });
      }
    } catch (error) {
      results.push({ id: conflict.id, success: false, error: error.message });
    }
  }

  return results;
};

export default {
  RESOLUTION_STRATEGY,
  FIELD_STRATEGY,
  detectConflict,
  resolveConflict,
  applyResolution,
  getUnresolvedConflicts,
  createConflictDiff,
  batchResolve,
};
