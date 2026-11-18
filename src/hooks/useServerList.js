import { useCallback, useEffect, useRef, useState } from 'react';
import api from '@/api/client';
import { fetchAllRows } from '@/services/export';

// Back-office lists show 50 rows per page (the list endpoints allow up to 100)
export const LIST_PAGE_SIZE = 50;
const SEARCH_DELAY_MS = 300;

/**
 * One page of a server list: GET `path` with the list contract
 * (backend/src/utils/listQuery.js), so search, filters, sorting and paging
 * all happen on the server and cover every row, not only the ones loaded.
 *
 * - params: the endpoint's filters ({ status, category_id, period, ... }).
 *   Empty values ('', null, undefined) are left out by the API client. A
 *   change of filters or search goes back to page 1 (in the same render, so
 *   no request is made for the old page).
 * - The search box (searchTerm / setSearchTerm) asks the server once typing
 *   pauses.
 * - An answer to an older request is ignored, so a slow page can't replace
 *   a newer one.
 * - enabled: false (e.g. no permission, or the feature is off) loads nothing.
 * - mapRow: shape each row as the page needs it.
 *
 * Returns { rows, total, page, setPage, pageSize, searchTerm, setSearchTerm,
 * search, loading, error, reload, fetchAll, pagerProps } (pagerProps for
 * <Pager />; fetchAll for <ExportButton fetchRows={...} />).
 */
export function useServerList(path, { params = {}, pageSize = LIST_PAGE_SIZE, enabled = true, mapRow } = {}) {
	const [searchTerm, setSearchTerm] = useState('');
	const [search, setSearch] = useState('');
	const [rows, setRows] = useState([]);
	const [total, setTotal] = useState(0);
	const [loading, setLoading] = useState(Boolean(enabled));
	const [error, setError] = useState(null);
	const request = useRef(0);
	const mapRef = useRef(mapRow);
	mapRef.current = mapRow;

	// The page belongs to one set of filters and search: another set starts at 1
	const paramsKey = JSON.stringify(params);
	const queryKey = `${paramsKey}|${search}`;
	const queryKeyRef = useRef(queryKey);
	queryKeyRef.current = queryKey;
	const [pageState, setPageState] = useState({ key: queryKey, page: 1 });
	const page = pageState.key === queryKey ? pageState.page : 1;
	const setPage = useCallback((next) => setPageState({ key: queryKeyRef.current, page: next }), []);

	useEffect(() => {
		const timer = setTimeout(() => setSearch(searchTerm.trim()), SEARCH_DELAY_MS);
		return () => clearTimeout(timer);
	}, [searchTerm]);

	const load = useCallback(async () => {
		const id = ++request.current;
		if (!enabled) {
			setLoading(false);
			return;
		}
		setLoading(true);
		setError(null);
		try {
			const response = await api.get(path, {
				...JSON.parse(paramsKey),
				search: search || undefined,
				page,
				limit: pageSize,
			});
			if (id !== request.current) return;
			const data = Array.isArray(response?.data) ? response.data : [];
			setRows(mapRef.current ? data.map(mapRef.current) : data);
			setTotal(Number(response?.total ?? data.length) || 0);
		} catch (err) {
			if (id !== request.current) return;
			setError(err);
			setRows([]);
			setTotal(0);
		} finally {
			if (id === request.current) setLoading(false);
		}
	}, [path, paramsKey, search, page, pageSize, enabled]);

	useEffect(() => {
		load();
	}, [load]);

	// Every row matching the current filters and search, for an export
	const fetchAll = useCallback(
		() => fetchAllRows(path, { ...JSON.parse(paramsKey), search: search || undefined }, { mapRow: mapRef.current }),
		[path, paramsKey, search]
	);

	return {
		rows,
		total,
		page,
		setPage,
		pageSize,
		searchTerm,
		setSearchTerm,
		search,
		loading,
		error,
		reload: load,
		fetchAll,
		pagerProps: { page, limit: pageSize, total, onPageChange: setPage, disabled: loading },
	};
}

export default useServerList;
