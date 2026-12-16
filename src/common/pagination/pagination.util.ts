import { PaginatedResult } from '../interceptors/response-envelope.interceptor';

export function buildPaginatedResult<T>(
  items: T[],
  total: number,
  page: number,
  pageSize: number,
): PaginatedResult<T> {
  const safePageSize = Math.max(1, Math.min(100, pageSize));
  const safePage = Math.max(1, page);
  const totalPages = total === 0 ? 0 : Math.ceil(total / safePageSize);
  return {
    items,
    page: safePage,
    pageSize: safePageSize,
    total,
    totalPages,
  };
}

export function getPaginationSkipTake(page: number, pageSize: number): { skip: number; take: number } {
  const safePageSize = Math.max(1, Math.min(100, pageSize));
  const safePage = Math.max(1, page);
  return {
    skip: (safePage - 1) * safePageSize,
    take: safePageSize,
  };
}
