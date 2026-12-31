import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  ExternalLink,
  UserCheck,
  Calendar,
  Clock,
  Smartphone,
  CheckCircle2,
  CircleDashed,
  SlidersHorizontal,
  X,
  RotateCcw,
  RefreshCw,
  AlertCircle,
  CloudUpload,
  Check,
  Package,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  OrderRow,
  OrderSource,
  PackerRole,
  PickupRecord,
  PickupStatusFilter,
  RecordingRecord,
  EMPTY_DATA_FILTER_CRITERIA,
  formatDateStringToDDMMYYYY,
  formatTimeStringToHHMM,
  sortOrderRowsByDateAndTime,
  findPickupForOrderRow,
  filterOrderRowsAdvanced,
  resolveOrderRowSource,
  formatPickupJenisLabel,
  getOrderRowStableKey,
} from '../utils/packingLogic';
import {
  findReturForOrderRow,
  type ReturRecord,
} from '../utils/returLogic';
import { SourceBadge } from './SourceBadge';
import {
  DATA_PAGE_SIZE_OPTIONS,
  buildPaginationTokens,
  paginateList,
} from '../utils/pagination';

interface DataOrderViewProps {
  orderRows: OrderRow[];
  pickupRecords: PickupRecord[];
  returRecords?: ReturRecord[];
  packerNamesList: string[];
  activePackerName: string;
  activePackerRole: PackerRole;
  onRefreshData: () => Promise<boolean>;
  realtimeHighlightedKeys?: string[];
  pendingRecordings?: RecordingRecord[];
  isUploadingQueue?: boolean;
  onRetryPendingUploads?: () => void;
  onClassifyPendingRecord?: (
    recordId: string,
    nomorOrder: string,
    nomorResi: string
  ) => void;
  onOpenReturDetail?: (returId: string) => void;
}

const formatYmdDisplay = (ymd: string): string => {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd;
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
};

const renderChecklistBadge = (statusText?: string) => {
  const clean = String(statusText || '').trim();
  if (!clean) {
    return <span className="text-neutral-400">-</span>;
  }
  const lower = clean.toLowerCase();
  const isMismatch = clean.startsWith('✗') || lower.includes('tidak sesuai');
  const isMatch =
    !isMismatch &&
    (clean.startsWith('✓') || lower.includes('sesuai')) &&
    !lower.includes('belum');
  const isPartial =
    !isMismatch && !isMatch && (clean.includes('/') || clean.startsWith('✓'));

  if (isMatch) {
    return (
      <span
        data-testid="row-product-checklist-badge"
        data-status="match"
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/12 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold whitespace-nowrap"
      >
        <Check className="w-3 h-3 stroke-[3] shrink-0" />
        <span>{clean.replace(/^✓\s*/, '') || 'Sesuai'}</span>
      </span>
    );
  }
  if (isMismatch) {
    return (
      <span
        data-testid="row-product-checklist-badge"
        data-status="mismatch"
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-500/12 border border-red-500/35 text-red-700 dark:text-red-300 text-[11px] font-bold whitespace-nowrap"
      >
        <AlertCircle className="w-3 h-3 shrink-0" />
        <span>{clean.replace(/^✗\s*/, '') || 'Tidak Sesuai'}</span>
      </span>
    );
  }
  if (isPartial) {
    return (
      <span
        data-testid="row-product-checklist-badge"
        data-status="partial"
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/12 border border-amber-500/35 text-amber-700 dark:text-amber-300 text-[11px] font-bold whitespace-nowrap"
      >
        <Check className="w-3 h-3 stroke-[2.5] shrink-0" />
        <span>{clean.replace(/^✓\s*/, '')}</span>
      </span>
    );
  }
  return (
    <span
      data-testid="row-product-checklist-badge"
      data-status="pending"
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 text-[11px] font-medium whitespace-nowrap"
    >
      <CircleDashed className="w-3 h-3 shrink-0" />
      <span>{clean.replace(/^☐\s*/, '')}</span>
    </span>
  );
};

export const DataOrderView: React.FC<DataOrderViewProps> = ({
  orderRows,
  pickupRecords,
  returRecords = [],
  packerNamesList,
  activePackerName,
  activePackerRole,
  onRefreshData,
  realtimeHighlightedKeys = [],
  pendingRecordings = [],
  isUploadingQueue = false,
  onRetryPendingUploads,
  onClassifyPendingRecord,
  onOpenReturDetail,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [pickupFilter, setPickupFilter] = useState<PickupStatusFilter>('all');
  const [filterPanelOpen, setFilterPanelOpen] = useState(false);

  const [packerFilter, setPackerFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [nomorResiFilter, setNomorResiFilter] = useState('');
  const [nomorOrderFilter, setNomorOrderFilter] = useState('');
  const [sumberFilter, setSumberFilter] = useState<'all' | OrderSource>('all');

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showRefreshTooltip, setShowRefreshTooltip] = useState(false);
  const [refreshToast, setRefreshToast] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const highlightedKeySet = useMemo(
    () => new Set(realtimeHighlightedKeys),
    [realtimeHighlightedKeys]
  );

  const showToast = (type: 'success' | 'error', message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setRefreshToast({ type, message });
    toastTimerRef.current = window.setTimeout(
      () => {
        setRefreshToast(null);
        toastTimerRef.current = null;
      },
      type === 'error' ? 3500 : 2600
    );
  };

  const handleRefreshClick = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    setShowRefreshTooltip(false);

    const scrollContainer = rootRef.current?.closest('main') as HTMLElement | null;
    const savedScrollTop = scrollContainer ? scrollContainer.scrollTop : null;
    const savedTableScrollLeft = tableScrollRef.current
      ? tableScrollRef.current.scrollLeft
      : null;

    const startedAt = Date.now();
    let ok = false;
    try {
      ok = await onRefreshData();
    } catch {
      ok = false;
    }

    const elapsed = Date.now() - startedAt;
    if (elapsed < 280) {
      await new Promise((resolve) => window.setTimeout(resolve, 280 - elapsed));
    }

    setIsRefreshing(false);
    if (ok) {
      showToast('success', 'Data diperbarui');
    } else {
      showToast('error', 'Gagal memuat, periksa koneksi');
    }

    window.requestAnimationFrame(() => {
      if (scrollContainer && savedScrollTop !== null) {
        scrollContainer.scrollTop = savedScrollTop;
      }
      if (tableScrollRef.current && savedTableScrollLeft !== null) {
        tableScrollRef.current.scrollLeft = savedTableScrollLeft;
      }
    });
  };

  const handleRefreshPointerDown = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
    }
    longPressTimerRef.current = window.setTimeout(() => {
      setShowRefreshTooltip(true);
    }, 380);
  };

  const handleRefreshPointerUpOrLeave = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    window.setTimeout(() => setShowRefreshTooltip(false), 900);
  };

  const isAdmin = activePackerRole === 'Admin';
  const cleanActivePacker = activePackerName.trim().toLowerCase();

  // Scope per peran: Admin melihat semua baris; Packer hanya melihat baris miliknya
  const roleScopedRows = useMemo(() => {
    if (isAdmin) return orderRows;
    return orderRows.filter((row) => {
      const rowPacker = (row.namaPacker || '').trim().toLowerCase();
      return rowPacker === cleanActivePacker;
    });
  }, [orderRows, isAdmin, cleanActivePacker]);

  // Gabungkan daftar nama packer dari server & baris yang ada untuk dropdown filter
  const availablePackers = useMemo(() => {
    const set = new Set<string>();
    for (const name of packerNamesList) {
      const clean = name.trim();
      if (clean) set.add(clean);
    }
    for (const row of roleScopedRows) {
      const clean = (row.namaPacker || '').trim();
      if (clean && clean !== '-') set.add(clean);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }, [packerNamesList, roleScopedRows]);

  const sortedRows = useMemo(() => {
    return sortOrderRowsByDateAndTime(roleScopedRows, true);
  }, [roleScopedRows]);

  const pickupCounts = useMemo(() => {
    let pickedUp = 0;
    for (const row of sortedRows) {
      if (findPickupForOrderRow(row, pickupRecords)) {
        pickedUp += 1;
      }
    }
    return {
      total: sortedRows.length,
      pickedUp,
      notPickedUp: sortedRows.length - pickedUp,
    };
  }, [sortedRows, pickupRecords]);

  const activeAdvancedFilterCount = useMemo(() => {
    let count = 0;
    if (packerFilter) count += 1;
    if (dateFrom || dateTo) count += 1;
    if (nomorResiFilter.trim()) count += 1;
    if (nomorOrderFilter.trim()) count += 1;
    if (sumberFilter !== 'all') count += 1;
    return count;
  }, [
    packerFilter,
    dateFrom,
    dateTo,
    nomorResiFilter,
    nomorOrderFilter,
    sumberFilter,
  ]);

  const filteredRows = useMemo(() => {
    return filterOrderRowsAdvanced(sortedRows, pickupRecords, {
      ...EMPTY_DATA_FILTER_CRITERIA,
      searchTerm,
      packer: isAdmin ? packerFilter : '',
      dateFrom,
      dateTo,
      nomorResi: nomorResiFilter,
      nomorOrder: nomorOrderFilter,
      sumber: sumberFilter,
      pickupStatus: pickupFilter,
    });
  }, [
    sortedRows,
    pickupRecords,
    searchTerm,
    isAdmin,
    packerFilter,
    dateFrom,
    dateTo,
    nomorResiFilter,
    nomorOrderFilter,
    sumberFilter,
    pickupFilter,
  ]);

  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('packbukti_data_page_size_v1') || '50');
      if ((DATA_PAGE_SIZE_OPTIONS as readonly number[]).includes(saved)) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return 50;
  });

  useEffect(() => {
    setCurrentPage(1);
  }, [
    searchTerm,
    packerFilter,
    dateFrom,
    dateTo,
    nomorResiFilter,
    nomorOrderFilter,
    sumberFilter,
    pickupFilter,
    pageSize,
  ]);

  const paginated = useMemo(
    () => paginateList(filteredRows, currentPage, pageSize),
    [filteredRows, currentPage, pageSize]
  );

  const paginationTokens = useMemo(
    () => buildPaginationTokens(paginated.currentPage, paginated.totalPages),
    [paginated.currentPage, paginated.totalPages]
  );

  const handleChangePage = (nextPage: number) => {
    const safeNext = Math.min(paginated.totalPages, Math.max(1, nextPage));
    setCurrentPage(safeNext);
    if (tableScrollRef.current) {
      tableScrollRef.current.scrollTop = 0;
    }
  };

  const handleChangePageSize = (nextSize: number) => {
    setPageSize(nextSize);
    setCurrentPage(1);
    try {
      localStorage.setItem('packbukti_data_page_size_v1', String(nextSize));
    } catch {
      // ignore storage errors
    }
  };

  const handleResetFilters = () => {
    setPackerFilter('');
    setDateFrom('');
    setDateTo('');
    setNomorResiFilter('');
    setNomorOrderFilter('');
    setSumberFilter('all');
  };

  const handleResetAll = () => {
    setSearchTerm('');
    setPickupFilter('all');
    handleResetFilters();
  };

  const activeChips: Array<{ id: string; label: string; onRemove: () => void }> =
    [];
  if (isAdmin && packerFilter) {
    activeChips.push({
      id: 'packer',
      label: `Packer: ${packerFilter}`,
      onRemove: () => setPackerFilter(''),
    });
  }
  if (dateFrom || dateTo) {
    const label =
      dateFrom && dateTo
        ? dateFrom === dateTo
          ? `Tanggal: ${formatYmdDisplay(dateFrom)}`
          : `Tanggal: ${formatYmdDisplay(dateFrom)} – ${formatYmdDisplay(dateTo)}`
        : dateFrom
        ? `Dari: ${formatYmdDisplay(dateFrom)}`
        : `Sampai: ${formatYmdDisplay(dateTo)}`;
    activeChips.push({
      id: 'date',
      label,
      onRemove: () => {
        setDateFrom('');
        setDateTo('');
      },
    });
  }
  if (nomorResiFilter.trim()) {
    activeChips.push({
      id: 'resi',
      label: `Resi: ${nomorResiFilter.trim()}`,
      onRemove: () => setNomorResiFilter(''),
    });
  }
  if (nomorOrderFilter.trim()) {
    activeChips.push({
      id: 'order',
      label: `Order: ${nomorOrderFilter.trim()}`,
      onRemove: () => setNomorOrderFilter(''),
    });
  }
  if (sumberFilter !== 'all') {
    activeChips.push({
      id: 'sumber',
      label: `Sumber: ${sumberFilter}`,
      onRemove: () => setSumberFilter('all'),
    });
  }

  return (
    <div
      ref={rootRef}
      data-testid="data-order-view"
      className="w-full flex flex-col gap-3.5"
    >
      {/* Panel Antrean Upload Tertahan / Gagal / Menunggu Jenis Nomor */}
      {pendingRecordings.length > 0 && (
        <div
          data-testid="pending-uploads-banner"
          className="rounded-2xl border border-amber-400/60 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/35 p-3.5 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <CloudUpload className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-bold text-amber-950 dark:text-amber-100">
                  {pendingRecordings.length} rekaman belum selesai tersinkron ke Drive & Spreadsheet
                </p>
              </div>
            </div>
            {onRetryPendingUploads && (
              <button
                type="button"
                data-testid="retry-pending-uploads-btn"
                disabled={isUploadingQueue}
                onClick={onRetryPendingUploads}
                className="h-8 px-3 rounded-lg bg-orange-600 hover:bg-orange-500 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isUploadingQueue ? 'animate-spin' : ''}`}
                />
                <span>{isUploadingQueue ? 'Mengunggah...' : 'Kirim Ulang Sekarang'}</span>
              </button>
            )}
          </div>

          <div className="space-y-1.5">
            {pendingRecordings.slice(0, 5).map((rec) => {
              const codeLabel =
                rec.nomorOrder || rec.nomorResi || rec.scannedCode || rec.fileName;
              const statusLabel = rec.awaitingTypeSelection
                ? 'Menunggu pilih jenis nomor'
                : rec.uploadStatus === 'failed'
                ? 'Gagal unggah'
                : rec.uploadStatus === 'uploading'
                ? 'Sedang mengunggah...'
                : 'Menunggu antrean';
              return (
                <div
                  key={rec.id}
                  data-testid="pending-upload-item"
                  className="rounded-xl bg-white/90 dark:bg-neutral-900/90 border border-amber-300/60 dark:border-amber-500/30 px-3 py-2 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono font-bold text-neutral-900 dark:text-white truncate">
                      {codeLabel}
                    </span>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded shrink-0 ${
                        rec.uploadStatus === 'failed'
                          ? 'bg-red-100 dark:bg-red-500/20 text-red-700 dark:text-red-300'
                          : 'bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300'
                      }`}
                    >
                      {statusLabel}
                    </span>
                  </div>
                  {rec.errorMessage && (
                    <p
                      data-testid="pending-upload-error"
                      className="text-[11px] text-red-700 dark:text-red-300 leading-snug"
                    >
                      {rec.errorMessage}
                    </p>
                  )}
                  {rec.awaitingTypeSelection && onClassifyPendingRecord && (
                    <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                      <button
                        type="button"
                        data-testid="pending-select-order-btn"
                        onClick={() =>
                          onClassifyPendingRecord(
                            rec.id,
                            rec.scannedCode || codeLabel,
                            ''
                          )
                        }
                        className="h-8 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 text-orange-700 dark:text-orange-300 font-bold text-[11px] cursor-pointer"
                      >
                        Simpan sbg Nomor Order
                      </button>
                      <button
                        type="button"
                        data-testid="pending-select-resi-btn"
                        onClick={() =>
                          onClassifyPendingRecord(
                            rec.id,
                            '',
                            rec.scannedCode || codeLabel
                          )
                        }
                        className="h-8 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-bold text-[11px] cursor-pointer"
                      >
                        Simpan sbg Nomor Resi
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Baris Kontrol Utama: Pencarian Ringkas + Tombol Filter + Tombol Refresh + Status Pickup */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
        {/* Kiri: Kolom Cari + Tombol Filter + Tombol Ikon Segarkan (sebaris di desktop & HP) */}
        <div
          data-testid="data-search-filter-group"
          className="flex items-center gap-2 w-full lg:w-auto"
        >
          <div className="relative flex-1 min-w-0 sm:flex-none sm:w-64 lg:w-72">
            <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              data-testid="search-data-packing-input"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Cari order, resi, packer..."
              className="w-full h-10 bg-white dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-800 focus:border-orange-500 rounded-xl pl-9 pr-8 text-xs text-neutral-900 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-500 focus:outline-none transition-colors"
            />
            {searchTerm && (
              <button
                type="button"
                aria-label="Hapus pencarian"
                onClick={() => setSearchTerm('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 flex items-center justify-center cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            data-testid="data-filter-toggle-btn"
            aria-expanded={filterPanelOpen}
            onClick={() => setFilterPanelOpen((prev) => !prev)}
            className={`h-10 px-3 sm:px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
              filterPanelOpen || activeAdvancedFilterCount > 0
                ? 'bg-orange-500 border-orange-500 text-white'
                : 'bg-white dark:bg-neutral-900 border-neutral-300 dark:border-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Filter</span>
            {activeAdvancedFilterCount > 0 && (
              <span
                data-testid="data-filter-active-count"
                className="ml-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-white/25 text-white text-[10px] font-bold flex items-center justify-center"
              >
                {activeAdvancedFilterCount}
              </span>
            )}
          </button>

          {/* Tombol Ikon Segarkan tepat di sebelah kanan Filter */}
          <div className="relative group shrink-0">
            <button
              type="button"
              data-testid="data-refresh-btn"
              aria-label="Segarkan"
              title="Segarkan"
              disabled={isRefreshing}
              onClick={() => void handleRefreshClick()}
              onMouseEnter={() => setShowRefreshTooltip(true)}
              onMouseLeave={() => setShowRefreshTooltip(false)}
              onPointerDown={handleRefreshPointerDown}
              onPointerUp={handleRefreshPointerUpOrLeave}
              onPointerCancel={handleRefreshPointerUpOrLeave}
              className="h-10 w-10 rounded-xl border border-neutral-300 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <RefreshCw
                data-testid="data-refresh-icon"
                className={`w-4 h-4 ${
                  isRefreshing ? 'animate-spin text-orange-500' : ''
                }`}
              />
            </button>

            <span
              data-testid="data-refresh-tooltip"
              role="tooltip"
              className={`pointer-events-none absolute right-0 -bottom-7 px-2 py-0.5 rounded-md bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 text-[10px] font-semibold whitespace-nowrap shadow-md transition-opacity z-30 ${
                showRefreshTooltip
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              Segarkan
            </span>
          </div>
        </div>

        {/* Kanan: Tab Filter Status Pickup */}
        <div
          data-testid="pickup-status-filter-bar"
          className="flex items-center gap-1.5 flex-wrap"
        >
          {(
            [
              {
                id: 'all' as PickupStatusFilter,
                label: 'Semua',
                count: pickupCounts.total,
              },
              {
                id: 'picked_up' as PickupStatusFilter,
                label: 'Sudah di-pickup',
                count: pickupCounts.pickedUp,
              },
              {
                id: 'not_picked_up' as PickupStatusFilter,
                label: 'Belum di-pickup',
                count: pickupCounts.notPickedUp,
              },
            ] as const
          ).map((item) => {
            const active = pickupFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`filter-pickup-${item.id}`}
                onClick={() => setPickupFilter(item.id)}
                className={`h-9 px-3 rounded-xl text-xs font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                  active
                    ? 'bg-orange-500 border-orange-500 text-white'
                    : 'bg-white dark:bg-neutral-900 border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                }`}
              >
                <span>{item.label}</span>
                <span
                  className={`font-mono text-[10px] px-1.5 py-0.5 rounded-md ${
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400'
                  }`}
                >
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Panel Filter Multi-Kriteria */}
      {filterPanelOpen && (
        <div
          data-testid="data-filter-panel"
          className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4 shadow-sm space-y-3.5"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-300">
              Filter Data Packing
            </h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="data-filter-reset-btn"
                onClick={handleResetFilters}
                className="h-8 px-2.5 rounded-lg text-xs font-semibold text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
              <button
                type="button"
                aria-label="Tutup panel filter"
                onClick={() => setFilterPanelOpen(false)}
                className="w-8 h-8 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            {/* 1. Nama Packer (hanya dapat dipilih untuk Admin; Packer terkunci ke dirinya sendiri) */}
            {isAdmin && (
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="filter-packer-select"
                  className="text-[11px] font-semibold text-neutral-500 dark:text-neutral-400"
                >
                  Nama Packer
                </label>
                <select
                  id="filter-packer-select"
                  data-testid="filter-packer-select"
                  value={packerFilter}
                  onChange={(e) => setPackerFilter(e.target.value)}
                  className="h-9 bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 rounded-lg px-2.5 text-xs text-neutral-900 dark:text-white focus:outline-none"
                >
                  <option value="">Semua Packer</option>
                  {availablePackers.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* 2. Tanggal Dari */}
            <div className="flex flex-col gap-1">
              <label
                htmlFor="filter-date-from"
                className="text-[11px] font-semibold text-neutral-500 dark:text-neutral-400"
              >
                Dari Tanggal
              </label>
              <input
                id="filter-date-from"
                data-testid="filter-date-from-input"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="h-9 bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 rounded-lg px-2.5 text-xs text-neutral-900 dark:text-white focus:outline-none"
              />
            </div>

            {/* 3. Tanggal Sampai */}
            <div className="flex flex-col gap-1">
              <label
                htmlFor="filter-date-to"
                className="text-[11px] font-semibold text-neutral-500 dark:text-neutral-400"
              >
                Sampai Tanggal
              </label>
              <input
                id="filter-date-to"
                data-testid="filter-date-to-input"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="h-9 bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 rounded-lg px-2.5 text-xs text-neutral-900 dark:text-white focus:outline-none"
              />
            </div>

            {/* 4. Nomor Resi */}
            <div className="flex flex-col gap-1">
              <label
                htmlFor="filter-resi-input"
                className="text-[11px] font-semibold text-neutral-500 dark:text-neutral-400"
              >
                Nomor Resi
              </label>
              <input
                id="filter-resi-input"
                data-testid="filter-resi-input"
                type="text"
                value={nomorResiFilter}
                onChange={(e) => setNomorResiFilter(e.target.value)}
                placeholder="Contoh: SPXID..."
                className="h-9 bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 rounded-lg px-2.5 text-xs font-mono text-neutral-900 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none"
              />
            </div>

            {/* 5. Nomor Order */}
            <div className="flex flex-col gap-1">
              <label
                htmlFor="filter-order-input"
                className="text-[11px] font-semibold text-neutral-500 dark:text-neutral-400"
              >
                Nomor Order
              </label>
              <input
                id="filter-order-input"
                data-testid="filter-order-input"
                type="text"
                value={nomorOrderFilter}
                onChange={(e) => setNomorOrderFilter(e.target.value)}
                placeholder="Contoh: 261126..."
                className="h-9 bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 rounded-lg px-2.5 text-xs font-mono text-neutral-900 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none"
              />
            </div>

            {/* 6. Sumber (Shopee / TikTok / Lainnya) */}
            <div className="flex flex-col gap-1">
              <label
                htmlFor="filter-sumber-select"
                className="text-[11px] font-semibold text-neutral-500 dark:text-neutral-400"
              >
                Sumber
              </label>
              <select
                id="filter-sumber-select"
                data-testid="filter-sumber-select"
                value={sumberFilter}
                onChange={(e) =>
                  setSumberFilter(e.target.value as 'all' | OrderSource)
                }
                className="h-9 bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 rounded-lg px-2.5 text-xs text-neutral-900 dark:text-white focus:outline-none"
              >
                <option value="all">Semua Sumber</option>
                <option value="Shopee">Shopee</option>
                <option value="TikTok">TikTok</option>
                <option value="Lainnya">Lainnya</option>
              </select>
            </div>
          </div>
        </div>
      )}

      {/* Chip Filter Aktif */}
      {activeChips.length > 0 && (
        <div
          data-testid="active-filter-chips"
          className="flex items-center gap-1.5 flex-wrap"
        >
          {activeChips.map((chip) => (
            <span
              key={chip.id}
              data-testid={`active-filter-chip-${chip.id}`}
              className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg bg-orange-500/12 dark:bg-orange-500/15 border border-orange-500/30 text-orange-700 dark:text-orange-300 text-xs font-semibold"
            >
              <span>{chip.label}</span>
              <button
                type="button"
                aria-label={`Hapus filter ${chip.label}`}
                onClick={chip.onRemove}
                className="w-4 h-4 rounded hover:bg-orange-500/20 flex items-center justify-center cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
          <button
            type="button"
            data-testid="clear-all-filters-chip-btn"
            onClick={handleResetAll}
            className="text-xs font-semibold text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white px-2 py-1 cursor-pointer"
          >
            Reset semua
          </button>
        </div>
      )}

      {/* Ringkasan Jumlah Hasil */}
      <div className="flex items-center justify-between gap-2 flex-wrap text-xs text-neutral-500 dark:text-neutral-400">
        <span data-testid="data-results-summary">
          {filteredRows.length > 0 ? (
            <>
              Menampilkan{' '}
              <strong className="text-neutral-900 dark:text-white font-bold tabular-nums">
                {paginated.startIndex}–{paginated.endIndex}
              </strong>{' '}
              dari{' '}
              <strong className="text-neutral-900 dark:text-white font-bold tabular-nums">
                {filteredRows.length}
              </strong>{' '}
              data packing
              {filteredRows.length !== sortedRows.length
                ? ` (total ${sortedRows.length})`
                : ''}
            </>
          ) : (
            <>
              Menampilkan{' '}
              <strong className="text-neutral-900 dark:text-white font-bold">
                0
              </strong>{' '}
              dari {sortedRows.length} data packing
            </>
          )}
        </span>
        <span
          data-testid="data-page-indicator"
          className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 tabular-nums"
        >
          Halaman {paginated.currentPage} dari {paginated.totalPages}
        </span>
      </div>

      {/* TAMPILAN MOBILE (< md): Kartu Ringkas */}
      <div className="md:hidden space-y-2.5">
        {paginated.items.length === 0 ? (
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl px-4 py-10 text-center text-neutral-500 dark:text-neutral-400 text-xs">
            Tidak ada data packing yang cocok.
          </div>
        ) : (
          paginated.items.map((row, idx) => {
            const formattedDate = formatDateStringToDDMMYYYY(row.tanggalPacking);
            const formattedJam = formatTimeStringToHHMM(row.jamPacking);
            const pickup = findPickupForOrderRow(row, pickupRecords);
            const rowSource = resolveOrderRowSource(row);
            const rowKey = getOrderRowStableKey(row);
            const isRealtimeHighlighted = highlightedKeySet.has(rowKey);

            return (
              <div
                key={`card-${row.nomorOrder}-${row.nomorResi}-${idx}`}
                data-testid="data-packing-mobile-card"
                data-realtime-highlighted={isRealtimeHighlighted ? 'true' : undefined}
                className={`rounded-xl p-3.5 space-y-2.5 shadow-xs border transition-colors duration-700 ${
                  isRealtimeHighlighted
                    ? 'bg-orange-50 dark:bg-orange-500/15 border-orange-500 ring-1 ring-orange-500/35'
                    : 'bg-white dark:bg-neutral-900 border-neutral-200 dark:border-neutral-800'
                }`}
              >
                {/* Header Kartu: Order + Resi + Sumber + Status Pickup */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-neutral-400">
                        Order
                      </span>
                      <SourceBadge source={rowSource} />
                    </div>
                    <div className="font-mono font-bold text-orange-600 dark:text-orange-400 text-xs break-all">
                      {row.nomorOrder || '-'}
                    </div>
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-400 pt-0.5">
                      Resi
                    </div>
                    <div className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 text-xs break-all">
                      {row.nomorResi || '-'}
                    </div>
                  </div>

                  <div className="flex flex-col items-end gap-1.5 shrink-0">
                    {pickup ? (
                      <span
                        data-testid="row-pickup-status-picked"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/12 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        <span>Sudah di-pickup</span>
                      </span>
                    ) : (
                      <span
                        data-testid="row-pickup-status-unpicked"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-500 dark:text-neutral-400 text-[10px] font-semibold"
                      >
                        <CircleDashed className="w-3 h-3" />
                        <span>Belum di-pickup</span>
                      </span>
                    )}

                    {row.linkVideo && (
                      <a
                        href={row.linkVideo}
                        target="_blank"
                        rel="noreferrer"
                        title="Bukti packing"
                        aria-label={`Bukti packing ${row.nomorOrder || row.nomorResi || ''}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-orange-500/10 border border-orange-500/30 text-orange-600 dark:text-orange-400 text-[11px] font-semibold whitespace-nowrap"
                      >
                        <span>Bukti packing</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    )}
                  </div>
                </div>

                {(row.product || row.ceklisProduk) && (
                  <div
                    data-testid="mobile-card-product-row"
                    className="flex items-start justify-between gap-2 pt-2 border-t border-neutral-100 dark:border-neutral-800 text-[11px]"
                  >
                    <div className="flex items-start gap-1.5 min-w-0 text-neutral-700 dark:text-neutral-200">
                      <Package className="w-3.5 h-3.5 text-orange-500 shrink-0 mt-0.5" />
                      <span className="font-medium leading-snug break-words">
                        {row.product || '-'}
                      </span>
                    </div>
                    <div className="shrink-0">
                      {renderChecklistBadge(row.ceklisProduk)}
                    </div>
                  </div>
                )}

                {/* Metadata: Packer, Tanggal, Jam, Perangkat */}
                <div className="flex items-center flex-wrap gap-x-3 gap-y-1 pt-2 border-t border-neutral-100 dark:border-neutral-800 text-[11px] text-neutral-500 dark:text-neutral-400">
                  <span className="inline-flex items-center gap-1 font-medium text-neutral-700 dark:text-neutral-200">
                    <UserCheck className="w-3 h-3 text-emerald-500" />
                    {row.namaPacker || '-'}
                  </span>
                  <span className="inline-flex items-center gap-1 font-mono">
                    <Calendar className="w-3 h-3 text-neutral-400" />
                    {formattedDate || '-'}
                  </span>
                  <span className="inline-flex items-center gap-1 font-mono">
                    <Clock className="w-3 h-3 text-neutral-400" />
                    {formattedJam || '-'}
                  </span>
                  {row.perangkat && (
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Smartphone className="w-3 h-3 text-neutral-400" />
                      {row.perangkat}
                    </span>
                  )}
                </div>

                {pickup && (
                  <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-emerald-700 dark:text-emerald-300 font-mono">
                    <span>
                      Pickup (
                      {formatPickupJenisLabel(
                        pickup.nomorResi || row.nomorResi,
                        pickup.nomorOrder || row.nomorOrder,
                        pickup.jenisPickup
                      )}
                      ): {pickup.waktuPickup}
                    </span>
                    {pickup.jenisPickup === 'Instant' && pickup.videoUrl && (
                      <a
                        href={pickup.videoUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="underline font-sans font-semibold"
                      >
                        Video Pickup
                      </a>
                    )}
                  </div>
                )}

                {(() => {
                  const retur = findReturForOrderRow(row, returRecords);
                  if (!retur) return null;
                  const pCount = retur.photos?.length || 0;
                  const hasVid = Boolean(retur.localVideoUrl || retur.videoUrl);
                  return (
                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-neutral-100 dark:border-neutral-800 text-[11px]">
                      <span className="text-neutral-600 dark:text-neutral-300 font-medium">
                        Retur: {pCount} foto{hasVid ? ' · Video' : ''}
                      </span>
                      {onOpenReturDetail && (
                        <button
                          type="button"
                          onClick={() => onOpenReturDetail(retur.id)}
                          className="text-orange-600 dark:text-orange-400 font-semibold hover:underline cursor-pointer"
                        >
                          Lihat Bukti Retur
                        </button>
                      )}
                    </div>
                  );
                })()}
              </div>
            );
          })
        )}
      </div>

      {/* TAMPILAN DESKTOP & TABLET (>= md): Tabel Penuh Lebar Layar */}
      <div className="hidden md:flex flex-col bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl overflow-hidden shadow-xs">
        <div ref={tableScrollRef} className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-neutral-100 dark:bg-neutral-950 border-b border-neutral-200 dark:border-neutral-800">
              <tr className="text-neutral-500 dark:text-neutral-400 text-[11px] uppercase tracking-wider">
                <th className="py-3 px-1.5 font-bold whitespace-nowrap">
                  Nomor Order
                </th>
                <th className="py-3 px-1.5 font-bold whitespace-nowrap">
                  Nomor Resi
                </th>
                <th
                  data-testid="col-header-product"
                  className="py-3 px-1.5 font-bold whitespace-nowrap"
                >
                  Product
                </th>
                <th
                  data-testid="col-header-ceklis-produk"
                  className="py-3 px-1.5 font-bold whitespace-nowrap"
                >
                  Ceklis Produk
                </th>
                <th className="py-3 px-1.5 font-bold whitespace-nowrap">
                  Sumber
                </th>
                <th className="py-3 px-1.5 font-bold whitespace-nowrap">
                  Packer
                </th>
                <th className="py-3 px-1.5 font-bold whitespace-nowrap">
                  Tanggal
                </th>
                <th className="py-3 px-1.5 font-bold whitespace-nowrap">
                  Jam
                </th>
                <th className="py-3 px-1.5 font-bold whitespace-nowrap">
                  Perangkat
                </th>
                <th
                  data-testid="col-header-bukti-packing"
                  className="py-3 px-1.5 font-bold whitespace-nowrap"
                >
                  Bukti Packing
                </th>
                <th className="py-3 px-1.5 font-bold whitespace-nowrap">
                  Status Pickup
                </th>
                <th className="py-3 px-1.5 font-bold whitespace-nowrap">
                  Waktu Pickup
                </th>
                <th className="py-3 px-1.5 font-bold whitespace-nowrap">
                  Bukti Retur
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200/80 dark:divide-neutral-800/80 text-xs">
              {paginated.items.length === 0 ? (
                <tr>
                  <td
                    colSpan={13}
                    className="py-12 text-center text-neutral-500 dark:text-neutral-400"
                  >
                    Tidak ada data packing yang cocok.
                  </td>
                </tr>
              ) : (
                paginated.items.map((row, idx) => {
                  const formattedDate = formatDateStringToDDMMYYYY(
                    row.tanggalPacking
                  );
                  const formattedJam = formatTimeStringToHHMM(row.jamPacking);
                  const pickup = findPickupForOrderRow(row, pickupRecords);
                  const rowSource = resolveOrderRowSource(row);
                  const rowKey = getOrderRowStableKey(row);
                  const isRealtimeHighlighted = highlightedKeySet.has(rowKey);

                  return (
                    <tr
                      key={`${row.nomorOrder}-${row.nomorResi}-${idx}`}
                      data-testid="data-packing-table-row"
                      data-realtime-highlighted={
                        isRealtimeHighlighted ? 'true' : undefined
                      }
                      className={`transition-colors duration-700 ${
                        isRealtimeHighlighted
                          ? 'bg-orange-500/15 dark:bg-orange-500/20 ring-1 ring-inset ring-orange-500/40'
                          : 'hover:bg-neutral-50 dark:hover:bg-neutral-800/40'
                      }`}
                    >
                      <td className="py-2.5 px-1.5 font-mono font-bold text-orange-600 dark:text-orange-400 whitespace-nowrap">
                        {row.nomorOrder || '-'}
                      </td>
                      <td className="py-2.5 px-1.5 font-mono font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                        {row.nomorResi || '-'}
                      </td>
                      <td
                        data-testid="data-packing-product-cell"
                        title={row.product || ''}
                        className="py-2.5 px-1.5 max-w-[185px] text-neutral-800 dark:text-neutral-200"
                      >
                        {row.product ? (
                          <span className="font-medium line-clamp-2 leading-snug">
                            {row.product}
                          </span>
                        ) : (
                          <span className="text-neutral-400">-</span>
                        )}
                      </td>
                      <td
                        data-testid="data-packing-ceklis-cell"
                        className="py-2.5 px-1.5 whitespace-nowrap"
                      >
                        {renderChecklistBadge(row.ceklisProduk)}
                      </td>
                      <td className="py-2.5 px-1.5 whitespace-nowrap">
                        <SourceBadge source={rowSource} size="sm" />
                      </td>
                      <td className="py-2.5 px-1.5 whitespace-nowrap">
                        {row.namaPacker ? (
                          <span className="font-medium text-neutral-800 dark:text-neutral-200">
                            {row.namaPacker}
                          </span>
                        ) : (
                          <span className="text-neutral-400">-</span>
                        )}
                      </td>
                      <td className="py-2.5 px-1.5 font-mono text-neutral-700 dark:text-neutral-300 whitespace-nowrap">
                        {formattedDate || '-'}
                      </td>
                      <td
                        data-testid="data-packing-jam-cell"
                        className="py-2.5 px-1.5 font-mono text-neutral-700 dark:text-neutral-300 whitespace-nowrap"
                      >
                        {formattedJam || '-'}
                      </td>
                      <td className="py-2.5 px-1.5 font-mono text-neutral-600 dark:text-neutral-400 whitespace-nowrap">
                        {row.perangkat || '-'}
                      </td>
                      <td className="py-2.5 px-1.5 whitespace-nowrap">
                        {row.linkVideo ? (
                          <a
                            href={row.linkVideo}
                            target="_blank"
                            rel="noreferrer"
                            title="Bukti packing"
                            aria-label={`Lihat bukti packing ${row.nomorOrder || row.nomorResi || ''}`}
                            className="inline-flex items-center gap-1 text-orange-600 dark:text-orange-400 hover:underline font-semibold"
                          >
                            <span>Lihat</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <span className="text-neutral-400">-</span>
                        )}
                      </td>
                      <td className="py-2.5 px-1.5 whitespace-nowrap">
                        {pickup ? (
                          <span
                            data-testid="row-pickup-status-picked"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/12 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>
                              Sudah (
                              {formatPickupJenisLabel(
                                pickup.nomorResi || row.nomorResi,
                                pickup.nomorOrder || row.nomorOrder,
                                pickup.jenisPickup
                              )}
                              )
                            </span>
                          </span>
                        ) : (
                          <span
                            data-testid="row-pickup-status-unpicked"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-500 dark:text-neutral-400 text-[11px] font-medium"
                          >
                            <CircleDashed className="w-3 h-3" />
                            <span>Belum</span>
                          </span>
                        )}
                      </td>
                      <td
                        data-testid="row-pickup-waktu-cell"
                        className="py-2.5 px-1.5 font-mono text-neutral-700 dark:text-neutral-300 whitespace-nowrap"
                      >
                        <div className="flex items-center gap-1.5">
                          <span>{pickup ? pickup.waktuPickup : '-'}</span>
                          {pickup &&
                            pickup.jenisPickup === 'Instant' &&
                            pickup.videoUrl && (
                              <a
                                href={pickup.videoUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-0.5 text-orange-600 dark:text-orange-400 hover:underline font-sans font-semibold text-[11px]"
                              >
                                <span>Video</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                        </div>
                      </td>
                      <td className="py-2.5 px-1.5 whitespace-nowrap">
                        {(() => {
                          const retur = findReturForOrderRow(row, returRecords);
                          if (!retur) {
                            return <span className="text-neutral-400">-</span>;
                          }
                          const pCount = retur.photos?.length || 0;
                          const hasVid = Boolean(retur.localVideoUrl || retur.videoUrl);
                          return (
                            <button
                              type="button"
                              data-testid={`data-row-retur-btn-${retur.id}`}
                              onClick={() => onOpenReturDetail?.(retur.id)}
                              className="inline-flex items-center gap-1 text-orange-600 dark:text-orange-400 hover:underline font-semibold cursor-pointer tabular-nums"
                            >
                              <span>
                                {pCount} Foto{hasVid ? ' · Video' : ''}
                              </span>
                            </button>
                          );
                        })()}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pagination Bar gaya POS Pancake */}
      <div
        data-testid="data-pagination-bar"
        className="flex flex-wrap items-center justify-between sm:justify-end gap-2 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl px-3 py-2.5 shadow-xs"
      >
        <div className="flex items-center gap-1 flex-wrap">
          <button
            type="button"
            data-testid="data-pagination-prev"
            aria-label="Halaman sebelumnya"
            disabled={paginated.currentPage <= 1}
            onClick={() => handleChangePage(paginated.currentPage - 1)}
            className="h-8 w-8 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          {paginationTokens.map((token, tIdx) => {
            if (token === 'ellipsis-left' || token === 'ellipsis-right') {
              return (
                <span
                  key={`${token}-${tIdx}`}
                  className="h-8 min-w-[26px] px-1 inline-flex items-center justify-center text-xs font-semibold text-neutral-400 dark:text-neutral-500 select-none"
                >
                  •••
                </span>
              );
            }
            const isActive = token === paginated.currentPage;
            return (
              <button
                key={`page-${token}`}
                type="button"
                data-testid={`data-pagination-page-${token}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => handleChangePage(token)}
                className={`h-8 min-w-[32px] px-2 rounded-lg text-xs font-semibold tabular-nums transition-colors cursor-pointer ${
                  isActive
                    ? 'border border-orange-500 bg-orange-500/12 text-orange-600 dark:text-orange-400 font-bold'
                    : 'border border-transparent text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                }`}
              >
                {token}
              </button>
            );
          })}

          <button
            type="button"
            data-testid="data-pagination-next"
            aria-label="Halaman berikutnya"
            disabled={paginated.currentPage >= paginated.totalPages}
            onClick={() => handleChangePage(paginated.currentPage + 1)}
            className="h-8 w-8 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center">
          <select
            aria-label="Jumlah data per halaman"
            data-testid="data-pagination-page-size"
            value={pageSize}
            onChange={(e) => handleChangePageSize(Number(e.target.value))}
            className="h-8 bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 rounded-lg px-2.5 text-xs font-semibold text-neutral-800 dark:text-neutral-200 focus:outline-none cursor-pointer"
          >
            {DATA_PAGE_SIZE_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt} / halaman
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Notifikasi Toast Singkat Hasil Refresh */}
      {refreshToast && (
        <div
          data-testid="data-refresh-toast"
          data-toast-type={refreshToast.type}
          role="status"
          aria-live="polite"
          className={`fixed bottom-20 lg:bottom-6 right-4 z-50 px-3.5 py-2 rounded-xl border text-xs font-semibold shadow-lg inline-flex items-center gap-2 transition-all ${
            refreshToast.type === 'error'
              ? 'bg-red-600 border-red-500 text-white'
              : 'bg-neutral-900 dark:bg-neutral-100 border-neutral-800 dark:border-neutral-200 text-white dark:text-neutral-900'
          }`}
        >
          {refreshToast.type === 'error' ? (
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 dark:text-emerald-600 shrink-0" />
          )}
          <span>{refreshToast.message}</span>
        </div>
      )}
    </div>
  );
};
