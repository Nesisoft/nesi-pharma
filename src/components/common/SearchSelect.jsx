import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Loader2, Search, X } from 'lucide-react';
import api from '@/api/client';

const PAGE_SIZE = 20;
const SEARCH_DELAY_MS = 250;

/**
 * A picker that searches on the server (GET `path` with the list contract:
 * search, page, limit), for lists too long to load whole: products,
 * suppliers, goods receipts. Shows 20 at a time with "Load more".
 *
 * It replaces <Select> with the same props: onChange gets an event-like
 * { target: { name, value, item } } (item: the chosen row, or null when
 * cleared), so handlers reading e.target.value keep working.
 *
 * - params: the endpoint's filters (e.g. { status: 'active', sort: 'name' })
 * - getOptionLabel(row): the text shown for a row (default row.name)
 * - getOptionDetail(row): a second, smaller line (optional)
 * - A value set from outside (editing a saved document) is shown by its
 *   label: from a row seen in a search, else GET `path`/:id once.
 */
export const SearchSelect = ({
  label,
  value,
  onChange,
  path,
  params = {},
  getOptionLabel = (row) => row.name,
  getOptionDetail,
  placeholder = 'Search...',
  name,
  required = false,
  disabled = false,
  error,
  clearable = true,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [labels, setLabels] = useState({});
  const containerRef = useRef(null);
  const request = useRef(0);
  const paramsKey = JSON.stringify(params);

  const remember = (list) => {
    setLabels((current) => {
      const next = { ...current };
      for (const row of list) next[row.id] = getOptionLabel(row);
      return next;
    });
  };

  // Search once typing pauses
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // The first page for the current search, while the list is open
  useEffect(() => {
    if (!open) return;
    const id = ++request.current;
    setLoading(true);
    api
      .get(path, { ...JSON.parse(paramsKey), search: search || undefined, page: 1, limit: PAGE_SIZE })
      .then((response) => {
        if (id !== request.current) return;
        const data = response?.data || [];
        setRows(data);
        setTotal(Number(response?.total ?? data.length) || 0);
        setPage(1);
        setHighlight(0);
        remember(data);
      })
      .catch(() => {
        if (id === request.current) {
          setRows([]);
          setTotal(0);
        }
      })
      .finally(() => {
        if (id === request.current) setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- remember only updates labels
  }, [open, search, path, paramsKey]);

  // The label of a value chosen elsewhere (an edited document)
  useEffect(() => {
    if (!value || labels[value] !== undefined) return undefined;
    let cancelled = false;
    api
      .get(`${path}/${value}`)
      .then((response) => {
        if (!cancelled && response?.data) remember([response.data]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- labels is a cache
  }, [value, path]);

  // Close when clicking elsewhere
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const loadMore = async () => {
    const id = ++request.current;
    setLoading(true);
    try {
      const response = await api.get(path, { ...params, search: search || undefined, page: page + 1, limit: PAGE_SIZE });
      if (id !== request.current) return;
      const data = response?.data || [];
      setRows((current) => [...current, ...data]);
      setTotal(Number(response?.total) || 0);
      setPage(page + 1);
      remember(data);
    } catch {
      // The rows shown stay; the button can be used again
    } finally {
      if (id === request.current) setLoading(false);
    }
  };

  const choose = (row) => {
    if (row) remember([row]);
    onChange?.({ target: { name, value: row ? row.id : '', item: row || null } });
    setOpen(false);
    setQuery('');
  };

  const onKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setHighlight((h) => Math.min(h + 1, Math.max(rows.length - 1, 0)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (event.key === 'Enter') {
      if (open && rows[highlight]) {
        event.preventDefault();
        choose(rows[highlight]);
      }
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  };

  const selectedLabel = value ? labels[value] ?? '' : '';
  const hasMore = rows.length < total;

  return (
    <div className="w-full" ref={containerRef}>
      {label && (
        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">
          {label} {required && <span className="text-red-500">*</span>}
        </label>
      )}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
        <input
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-label={label || placeholder}
          disabled={disabled}
          value={open ? query : selectedLabel}
          placeholder={value && !selectedLabel ? 'Loading...' : placeholder}
          onFocus={() => setOpen(true)}
          // A click opens the list too when the field already has focus
          // (after choosing a row, or Esc)
          onClick={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={onKeyDown}
          className={`w-full pl-9 pr-16 py-2.5 border rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:border-transparent ${
            error ? 'border-red-500 focus:ring-red-500' : 'border-slate-300 dark:border-slate-600 focus:ring-blue-500'
          }`}
        />
        {/* Keeps the form's "required" check, which an empty picker must fail */}
        {required && (
          <input
            tabIndex={-1}
            aria-hidden="true"
            required
            value={value || ''}
            onChange={() => {}}
            className="absolute inset-x-0 bottom-0 h-0 opacity-0 pointer-events-none"
          />
        )}
        <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
          {loading && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
          {clearable && value && !disabled && (
            <button type="button" aria-label="Clear" onClick={() => choose(null)} className="p-1 text-slate-400 hover:text-slate-600">
              <X className="w-4 h-4" />
            </button>
          )}
          <ChevronDown className="w-4 h-4 text-slate-400 pointer-events-none" />
        </div>
        {open && (
          <div
            role="listbox"
            className="absolute z-50 mt-1 w-full max-h-72 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 shadow-lg"
          >
            {rows.map((row, index) => (
              <button
                type="button"
                role="option"
                aria-selected={row.id === value}
                key={row.id}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(row)}
                className={`block w-full text-left px-3 py-2 text-sm ${
                  index === highlight ? 'bg-blue-50 dark:bg-slate-700' : ''
                } ${row.id === value ? 'font-medium' : ''} text-slate-900 dark:text-slate-100 hover:bg-blue-50 dark:hover:bg-slate-700`}
              >
                {getOptionLabel(row)}
                {getOptionDetail && <span className="block text-xs text-slate-500">{getOptionDetail(row)}</span>}
              </button>
            ))}
            {!loading && rows.length === 0 && (
              <p className="px-3 py-2 text-sm text-slate-500">{search ? 'Nothing matches' : 'Nothing to choose'}</p>
            )}
            {hasMore && (
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={loadMore}
                disabled={loading}
                className="block w-full px-3 py-2 text-sm text-blue-600 hover:bg-blue-50 dark:hover:bg-slate-700 border-t border-slate-100 dark:border-slate-700"
              >
                Load more ({total - rows.length} more)
              </button>
            )}
          </div>
        )}
      </div>
      {error && <p className="mt-1 text-sm text-red-600">{error}</p>}
    </div>
  );
};

export default SearchSelect;
