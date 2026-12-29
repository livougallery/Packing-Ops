export const DATA_PAGE_SIZE_OPTIONS = [20, 50, 100, 200, 500, 1000] as const;

export type PaginationToken = number | 'ellipsis-left' | 'ellipsis-right';

export interface PaginatedSlice<T> {
  items: T[];
  currentPage: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  startIndex: number; // 1-based inclusive (0 when empty)
  endIndex: number; // 1-based inclusive (0 when empty)
}

export function clampPageNumber(page: number, totalPages: number): number {
  const safeTotal = Math.max(1, Math.floor(totalPages || 1));
  const safePage = Math.floor(Number.isFinite(page) ? page : 1);
  return Math.min(safeTotal, Math.max(1, safePage));
}

export function paginateList<T>(
  rows: readonly T[],
  requestedPage: number,
  requestedPageSize: number
): PaginatedSlice<T> {
  const totalItems = rows.length;
  const pageSize = Math.max(1, Math.floor(requestedPageSize || 50));
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const currentPage = clampPageNumber(requestedPage, totalPages);

  if (totalItems === 0) {
    return {
      items: [],
      currentPage: 1,
      totalPages: 1,
      totalItems: 0,
      pageSize,
      startIndex: 0,
      endIndex: 0,
    };
  }

  const startZero = (currentPage - 1) * pageSize;
  const endZero = Math.min(totalItems, startZero + pageSize);

  return {
    items: rows.slice(startZero, endZero),
    currentPage,
    totalPages,
    totalItems,
    pageSize,
    startIndex: startZero + 1,
    endIndex: endZero,
  };
}

/**
 * Menghasilkan daftar tombol nomor halaman gaya POS Pancake:
 * contoh: [1, 2, 3, 4, 5, 'ellipsis-right', 160]
 * atau di tengah: [1, 'ellipsis-left', 7, 8, 9, 'ellipsis-right', 160]
 */
export function buildPaginationTokens(
  currentPage: number,
  totalPages: number
): PaginationToken[] {
  const safeTotal = Math.max(1, Math.floor(totalPages || 1));
  const current = clampPageNumber(currentPage, safeTotal);

  if (safeTotal <= 7) {
    return Array.from({ length: safeTotal }, (_, i) => i + 1);
  }

  if (current <= 4) {
    return [1, 2, 3, 4, 5, 'ellipsis-right', safeTotal];
  }

  if (current >= safeTotal - 3) {
    return [
      1,
      'ellipsis-left',
      safeTotal - 4,
      safeTotal - 3,
      safeTotal - 2,
      safeTotal - 1,
      safeTotal,
    ];
  }

  return [
    1,
    'ellipsis-left',
    current - 1,
    current,
    current + 1,
    'ellipsis-right',
    safeTotal,
  ];
}
