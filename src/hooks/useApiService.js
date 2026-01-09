/**
 * API Service Hooks - Phase 4: Service Abstraction
 *
 * React hooks for using the API services with loading states,
 * error handling, and automatic refresh.
 */

import { useState, useCallback, useEffect, useRef } from 'react';

/**
 * Hook for using an API service method
 * @param {Function} serviceMethod - The service method to call
 * @param {Object} options - Hook options
 * @param {boolean} options.immediate - Call immediately on mount
 * @param {Array} options.args - Arguments to pass to the method
 * @param {Array} options.deps - Dependencies for refetch
 */
export function useApiService(serviceMethod, options = {}) {
  const { immediate = false, args = [], deps = [] } = options;

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(immediate);
  const [error, setError] = useState(null);
  const mountedRef = useRef(true);

  const execute = useCallback(async (...callArgs) => {
    setLoading(true);
    setError(null);

    try {
      const result = await serviceMethod(...(callArgs.length > 0 ? callArgs : args));
      if (mountedRef.current) {
        setData(result);
        setLoading(false);
      }
      return result;
    } catch (err) {
      if (mountedRef.current) {
        setError(err.message || 'An error occurred');
        setLoading(false);
      }
      throw err;
    }
  }, [serviceMethod, ...args]);

  const refetch = useCallback(() => {
    return execute(...args);
  }, [execute, ...args]);

  useEffect(() => {
    mountedRef.current = true;
    if (immediate) {
      execute(...args);
    }
    return () => {
      mountedRef.current = false;
    };
  }, [immediate, ...deps]);

  return {
    data,
    loading,
    error,
    execute,
    refetch,
    setData,
  };
}

/**
 * Hook for list operations with pagination
 */
export function useApiList(serviceMethod, filters = {}, options = {}) {
  const { pageSize = 50, immediate = true } = options;

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(immediate);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [total, setTotal] = useState(0);

  const fetch = useCallback(async (pageNum = 1, append = false) => {
    setLoading(true);
    setError(null);

    try {
      const result = await serviceMethod({
        ...filters,
        limit: pageSize,
        offset: (pageNum - 1) * pageSize,
      });

      const newItems = Array.isArray(result) ? result : (result.data || []);

      setItems(prev => append ? [...prev, ...newItems] : newItems);
      setPage(pageNum);
      setHasMore(newItems.length === pageSize);
      setTotal(result.total || newItems.length);
      setLoading(false);

      return newItems;
    } catch (err) {
      setError(err.message || 'Failed to load items');
      setLoading(false);
      throw err;
    }
  }, [serviceMethod, filters, pageSize]);

  const loadMore = useCallback(() => {
    if (!loading && hasMore) {
      return fetch(page + 1, true);
    }
  }, [fetch, loading, hasMore, page]);

  const refresh = useCallback(() => {
    setItems([]);
    setPage(1);
    return fetch(1, false);
  }, [fetch]);

  useEffect(() => {
    if (immediate) {
      fetch(1);
    }
  }, [immediate, JSON.stringify(filters)]);

  return {
    items,
    loading,
    error,
    page,
    hasMore,
    total,
    fetch,
    loadMore,
    refresh,
    setItems,
  };
}

/**
 * Hook for CRUD operations
 */
export function useCrud(service) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const create = useCallback(async (data) => {
    setLoading(true);
    setError(null);
    try {
      const result = await service.create(data);
      setLoading(false);
      return result;
    } catch (err) {
      setError(err.message);
      setLoading(false);
      throw err;
    }
  }, [service]);

  const update = useCallback(async (id, data) => {
    setLoading(true);
    setError(null);
    try {
      const result = await service.update(id, data);
      setLoading(false);
      return result;
    } catch (err) {
      setError(err.message);
      setLoading(false);
      throw err;
    }
  }, [service]);

  const remove = useCallback(async (id) => {
    setLoading(true);
    setError(null);
    try {
      await service.remove(id);
      setLoading(false);
      return true;
    } catch (err) {
      setError(err.message);
      setLoading(false);
      throw err;
    }
  }, [service]);

  const get = useCallback(async (id) => {
    setLoading(true);
    setError(null);
    try {
      const result = await service.get(id);
      setLoading(false);
      return result;
    } catch (err) {
      setError(err.message);
      setLoading(false);
      throw err;
    }
  }, [service]);

  return {
    loading,
    error,
    create,
    update,
    remove,
    get,
  };
}

/**
 * Hook for search with debounce
 */
export function useSearch(searchMethod, options = {}) {
  const { debounceMs = 300, minLength = 2 } = options;

  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const debounceRef = useRef(null);

  const search = useCallback(async (searchTerm, ...args) => {
    if (searchTerm.length < minLength) {
      setResults([]);
      return [];
    }

    setLoading(true);
    setError(null);

    try {
      const result = await searchMethod(searchTerm, ...args);
      setResults(result);
      setLoading(false);
      return result;
    } catch (err) {
      setError(err.message);
      setLoading(false);
      throw err;
    }
  }, [searchMethod, minLength]);

  const debouncedSearch = useCallback((searchTerm, ...args) => {
    setQuery(searchTerm);

    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }

    if (searchTerm.length < minLength) {
      setResults([]);
      return;
    }

    debounceRef.current = setTimeout(() => {
      search(searchTerm, ...args);
    }, debounceMs);
  }, [search, debounceMs, minLength]);

  const clear = useCallback(() => {
    setQuery('');
    setResults([]);
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
    };
  }, []);

  return {
    query,
    results,
    loading,
    error,
    search: debouncedSearch,
    searchImmediate: search,
    clear,
    setQuery,
  };
}

/**
 * Hook for polling/sync status
 */
export function useSyncStatus(pollingService) {
  const [status, setStatus] = useState(null);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    if (!pollingService) return;

    setStatus(pollingService.getSyncStatus());

    const unsubUpdate = pollingService.onUpdate((data) => {
      setStatus(pollingService.getSyncStatus());
      setSyncing(false);
    });

    return () => {
      unsubUpdate();
    };
  }, [pollingService]);

  const syncNow = useCallback(async () => {
    if (!pollingService) return;

    setSyncing(true);
    try {
      await pollingService.syncNow();
    } finally {
      setSyncing(false);
      setStatus(pollingService.getSyncStatus());
    }
  }, [pollingService]);

  return {
    status,
    syncing,
    syncNow,
  };
}

export default {
  useApiService,
  useApiList,
  useCrud,
  useSearch,
  useSyncStatus,
};
