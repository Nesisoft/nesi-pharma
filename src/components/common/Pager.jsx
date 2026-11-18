import React from 'react';
import { Button } from './Button';

/**
 * Pages of a server-side list ({ data, total, page, limit } from the list
 * endpoints, backend/src/utils/listQuery.js): "Showing 51-100 of 230" and
 * Previous / Next. Shows nothing for an empty list, and no buttons when
 * everything fits on one page.
 */
export const Pager = ({ page, limit, total, onPageChange, disabled = false }) => {
  if (!total) return null;
  const pages = Math.max(1, Math.ceil(total / limit));
  const first = (page - 1) * limit + 1;
  const last = Math.min(page * limit, total);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-4 mt-4 border-t border-slate-200 dark:border-slate-700 text-sm">
      <span className="text-slate-600 dark:text-slate-300">
        Showing {first}-{last} of {total}
      </span>
      {pages > 1 && (
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={disabled || page <= 1} onClick={() => onPageChange(page - 1)}>
            Previous
          </Button>
          <span className="text-slate-600 dark:text-slate-300">
            Page {page} of {pages}
          </span>
          <Button size="sm" variant="outline" disabled={disabled || page >= pages} onClick={() => onPageChange(page + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
};

export default Pager;
