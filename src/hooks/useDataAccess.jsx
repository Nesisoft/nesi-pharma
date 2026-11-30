/**
 * Data Access Hook - Tier-Based Data Access
 *
 * Provides React hooks and context for tier-aware data access.
 * Automatically handles caching based on subscription tier.
 */

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import {
  initializeDataAccess,
  getDataAccessConfig,
  onDataAccessChange,
  DATA_ACCESS_MODE,
  PROFESSIONAL_MODE,
  setProfessionalMode,
} from '@/config/dataAccess';
import { dataServices } from '@/services/dataService';
import { useAuth } from '@/hooks/useAuth';

// Context for data access state
const DataAccessContext = createContext(null);

/**
 * Data Access Provider - Wraps app to provide data access context
 */
export function DataAccessProvider({ children }) {
  const { organizationId, isAuthenticated } = useAuth();
  const [config, setConfig] = useState(getDataAccessConfig());
  // The organization whose data access was set up, and whose set-up finished
  // (well or not): loading and initialized are worked out from them
  const [initializedFor, setInitializedFor] = useState(null);
  const [settledFor, setSettledFor] = useState(null);
  const signedIn = Boolean(isAuthenticated && organizationId);
  const isInitialized = signedIn && initializedFor === organizationId;
  const isLoading = signedIn && settledFor !== organizationId;

  // Initialize data access when authenticated
  useEffect(() => {
    if (!isAuthenticated || !organizationId) return undefined;
    let current = true;
    initializeDataAccess(organizationId)
      .then((newConfig) => {
        if (!current) return;
        setConfig(newConfig);
        setInitializedFor(organizationId);
      })
      .catch(() => {
        // Not initialized; the app keeps working against the API
      })
      .finally(() => {
        if (current) setSettledFor(organizationId);
      });
    return () => {
      current = false;
    };
  }, [isAuthenticated, organizationId]);

  // Listen for config changes
  useEffect(() => {
    const unsubscribe = onDataAccessChange((newConfig) => {
      setConfig(newConfig);
    });
    return unsubscribe;
  }, []);

  const value = {
    ...config,
    isInitialized,
    isLoading,
    isCachingEnabled: false, // No caching - all API-only
    services: dataServices,
  };

  return (
    <DataAccessContext.Provider value={value}>
      {children}
    </DataAccessContext.Provider>
  );
}

/**
 * Hook to access data access configuration
 */
export function useDataAccess() {
  const context = useContext(DataAccessContext);
  if (!context) {
    throw new Error('useDataAccess must be used within a DataAccessProvider');
  }
  return context;
}

/**
 * Hook to check if caching is enabled
 */
export function useIsCachingEnabled() {
  const { isCachingEnabled } = useDataAccess();
  return isCachingEnabled;
}

/**
 * Hook to get current tier
 */
export function useTier() {
  const { tier } = useDataAccess();
  return tier;
}

/**
 * Hook to get a specific data service
 */
export function useDataService(serviceName) {
  const { services } = useDataAccess();
  return services[serviceName] || null;
}

/**
 * Hook for data fetching with automatic tier-aware handling
 */
export function useData(serviceName, fetchFn, dependencies = []) {
  const service = useDataService(serviceName);
  const [data, setData] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchData = useCallback(async () => {
    if (!service) return;

    setIsLoading(true);
    setError(null);

    try {
      const result = await fetchFn(service);
      setData(result);
    } catch (err) {
      console.error(`Error fetching ${serviceName}:`, err);
      setError(err);
    } finally {
      setIsLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's dependencies decide when it loads again
  }, [service, ...dependencies]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  return {
    data,
    isLoading,
    error,
    refetch: fetchData,
  };
}

/**
 * Hook for CRUD operations with automatic tier-aware handling
 */
export function useCrud(serviceName) {
  const service = useDataService(serviceName);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);

  const execute = useCallback(async (operation, ...args) => {
    if (!service || !service[operation]) {
      throw new Error(`Operation ${operation} not found on service ${serviceName}`);
    }

    setIsLoading(true);
    setError(null);

    try {
      const result = await service[operation](...args);
      return result;
    } catch (err) {
      console.error(`Error in ${serviceName}.${operation}:`, err);
      setError(err);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [service, serviceName]);

  return {
    list: useCallback((params) => execute('list', params), [execute]),
    get: useCallback((id) => execute('get', id), [execute]),
    create: useCallback((data) => execute('create', data), [execute]),
    update: useCallback((id, data) => execute('update', id, data), [execute]),
    remove: useCallback((id) => execute('remove', id), [execute]),
    search: useCallback((params) => execute('search', params), [execute]),
    isLoading,
    error,
  };
}

/**
 * Hook for list data with pagination
 */
export function useList(serviceName, params = {}) {
  const service = useDataService(serviceName);
  const [data, setData] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [totalCount, setTotalCount] = useState(0);

  const fetchList = useCallback(async (fetchParams = params) => {
    if (!service) return;

    setIsLoading(true);
    setError(null);

    try {
      const result = await service.list(fetchParams);
      setData(Array.isArray(result) ? result : []);

      // Try to get count if available
      if (service.count) {
        try {
          const count = await service.count(fetchParams);
          setTotalCount(count);
        } catch {
          setTotalCount(result.length);
        }
      } else {
        setTotalCount(result.length);
      }
    } catch (err) {
      console.error(`Error fetching list for ${serviceName}:`, err);
      setError(err);
      setData([]);
    } finally {
      setIsLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- loads again when the params' contents change, not their identity
  }, [service, JSON.stringify(params)]);

  useEffect(() => {
    fetchList();
  }, [fetchList]);

  return {
    data,
    isLoading,
    error,
    totalCount,
    refetch: fetchList,
  };
}

/**
 * Hook for professional mode management
 */
export function useProfessionalMode() {
  const { tier, professionalMode, organizationId } = useDataAccess();

  const setMode = useCallback(async (mode) => {
    if (tier !== 'professional') {
      throw new Error('Professional mode can only be set for professional tier');
    }
    await setProfessionalMode(mode, organizationId);
  }, [tier, organizationId]);

  return {
    isProfessional: tier === 'professional',
    mode: professionalMode,
    isLocal: professionalMode === PROFESSIONAL_MODE.LOCAL,
    isOnline: professionalMode === PROFESSIONAL_MODE.ONLINE,
    setMode,
    MODES: PROFESSIONAL_MODE,
  };
}

export default {
  DataAccessProvider,
  useDataAccess,
  useIsCachingEnabled,
  useTier,
  useDataService,
  useData,
  useCrud,
  useList,
  useProfessionalMode,
};
