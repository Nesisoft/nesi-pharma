import { v4 as uuidv4 } from 'uuid';

/**
 * Generate a UUID
 */
export function generateId() {
  return uuidv4();
}

/**
 * Get current ISO timestamp
 */
export function now() {
  return new Date().toISOString();
}

/**
 * Format a successful response
 */
export function successResponse(data, timestamp = null) {
  return {
    success: true,
    data,
    timestamp: timestamp || now()
  };
}

/**
 * Format an error response
 */
export function errorResponse(code, message) {
  return {
    success: false,
    error: { code, message }
  };
}

/**
 * Format a paginated response
 */
export function paginatedResponse(data, total, page, limit) {
  return {
    success: true,
    data,
    total,
    page,
    limit,
    timestamp: now()
  };
}

/**
 * Parse pagination parameters from query string
 */
export function parsePagination(query) {
  const page = Math.max(1, parseInt(query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 50));
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

/**
 * Generate a reference number with prefix
 * Format: PREFIX-YYYY-NNNN
 */
export async function generateReferenceNumber(db, table, column, prefix, organizationId) {
  const year = new Date().getFullYear();
  const pattern = `${prefix}-${year}-%`;

  const lastRecord = await db(table)
    .where('organization_id', organizationId)
    .where(column, 'like', pattern)
    .orderBy(column, 'desc')
    .first();

  let nextNumber = 1;
  if (lastRecord && lastRecord[column]) {
    const match = lastRecord[column].match(/-(\d+)$/);
    if (match) {
      nextNumber = parseInt(match[1]) + 1;
    }
  }

  return `${prefix}-${year}-${String(nextNumber).padStart(4, '0')}`;
}
