import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Video,
  PackageCheck,
  RotateCcw,
  FileSpreadsheet,
  CloudUpload,
  Smartphone,
  AlertTriangle,
  X,
} from 'lucide-react';
import {
  AppSettings,
  MatchedOrder,
  OrderRow,
  PolaNomorRow,
  DaftarPerangkatRow,
  PickupRecord,
  PickupScanEvaluation,
  RecordingRecord,
  PackerSession,
  LogKejadianEntry,
  normalizePackerRole,
  buildDriveFolderPath,
  buildDriveOrderFolderName,
  buildVideoFileName,
  enrichOrderRowsWithRecordings,
  upsertDataPackingRowAfterUpload,
  swapRecordingRecordType,
  evaluatePickupScan,
  detectPickupFallbackCategory,
  buildInstantPickupRecord,
  buildPickupVideoFileName,
  detectOrderSource,
  detectNumberTypeByPola,
  normalizePickupJenis,
  resolveEffectiveOrderSource,
  extractNormalizedCodeTokens,
  formatDurationMMSS,
  getWibDateTimeParts,
  DEFAULT_UPLOAD_CHUNK_BYTES,
  computeUploadChunksCount,
  getOrderRowStableKey,
  findRealtimeChangedOrderKeys,
  findRealtimeNewPickupIds,
  shouldShowOnboardingTour,
} from './utils/packingLogic';
import {
  loadActivePackerSession,
  saveActivePackerSession,
  clearActivePackerSession,
  loadPackerNamesList,
  savePackerNamesList,
  loadOrderRows,
  saveOrderRows,
  loadPolaNomorRows,
  savePolaNomorRows,
  loadDevicesList,
  saveDevicesList,
  loadPickupRecords,
  savePickupRecords,
  loadReturRecords,
  saveReturRecords,
  loadOfflinePickupQueue,
  saveOfflinePickupQueue,
  OfflinePickupQueueItem,
  loadLocalOnboardingMap,
  markLocalOnboardingCompleted,
  loadRecordings,
  saveRecordings,
  loadLogKejadian,
  saveLogKejadian,
  loadSettings,
  saveSettings,
  saveVideoBlobToIdb,
  getVideoBlobFromIdb,
  pruneUploadedVideoBlobsInIdb,
  blobToBase64,
  blobSliceToBase64,
} from './utils/storage';
import {
  upsertReturRecord,
  type ReturRecord,
} from './utils/returLogic';
import {
  ThemeMode,
  getInitialTheme,
  applyThemeToDocument,
  persistTheme,
} from './utils/theme';
import { getConfiguredScriptUrl } from './config';
import {
  buildScanStartedPayload,
  parseUploadHttpResponse,
  recoverStuckRecordings,
  sanitizeVideoMimeType,
  selectRetryableRecordings,
  upsertOrderRowRealtime,
} from './utils/gasSync';
import { playSoundFeedback } from './utils/sound';
import { AppHeader, RealtimeConnectionStatus } from './components/AppHeader';
import { PackerSelectScreen } from './components/PackerSelectScreen';
import { ScannerRecorderView } from './components/ScannerRecorderView';
import { PickupView } from './components/PickupView';
import { ReturView, type ReturSavePayload } from './components/ReturView';
import { DataOrderView } from './components/DataOrderView';
import { SetupGuideAndGASView } from './components/SetupGuideAndGASView';
import type {
  GasSchemaStatus,
  GoogleSheetConnectionInfo,
} from './utils/googleSheetsSync';
import { SpotlightTour } from './components/SpotlightTour';
import { TourTabId } from './utils/tourGeometry';
import { SessionReauthModal } from './components/SessionReauthModal';
import { isSessionExpiredHttpError } from './utils/sessionHttp';
import {
  buildPancakeAuthHeaders,
  saveStoredSealedPancakeConfig,
} from './utils/pancakePos';

type ActiveTab = 'scanner' | 'pickup' | 'retur' | 'orders' | 'setup';

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [activeSession, setActiveSession] = useState<PackerSession | null>(() =>
    loadActivePackerSession()
  );
  const [packerNamesList, setPackerNamesList] = useState<string[]>(() =>
    loadPackerNamesList()
  );
  const [isLoadingPackers, setIsLoadingPackers] = useState<boolean>(false);
  const [isRecordingActive, setIsRecordingActive] = useState<boolean>(false);

  const [activeTab, setActiveTab] = useState<ActiveTab>('scanner');
  const [previousMainTab, setPreviousMainTab] = useState<
    'scanner' | 'pickup' | 'retur' | 'orders'
  >('scanner');
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [devicesList, setDevicesList] = useState<DaftarPerangkatRow[]>(() =>
    loadDevicesList()
  );
  const [recordings, setRecordings] = useState<RecordingRecord[]>(() =>
    loadRecordings()
  );
  const [orderRows, setOrderRows] = useState<OrderRow[]>(() =>
    enrichOrderRowsWithRecordings(loadOrderRows(), loadRecordings())
  );
  const [pickupRecords, setPickupRecords] = useState<PickupRecord[]>(() =>
    loadPickupRecords()
  );
  const [returRecords, setReturRecords] = useState<ReturRecord[]>(() =>
    loadReturRecords()
  );
  const [inspectReturId, setInspectReturId] = useState<string | null>(null);
  const [offlinePickupQueue, setOfflinePickupQueue] = useState<
    OfflinePickupQueueItem[]
  >(() => loadOfflinePickupQueue());
  const [polaRows, setPolaRows] = useState<PolaNomorRow[]>(() =>
    loadPolaNomorRows()
  );
  const [logKejadian, setLogKejadian] = useState<LogKejadianEntry[]>(() =>
    loadLogKejadian()
  );
  const [isUploadingQueue, setIsUploadingQueue] = useState(false);
  const [connectionStatus, setConnectionStatus] =
    useState<RealtimeConnectionStatus>(() =>
      typeof navigator !== 'undefined' && !navigator.onLine
        ? 'offline'
        : 'online'
    );
  const [showOnboarding, setShowOnboarding] = useState<boolean>(false);
  const [realtimeHighlightedKeys, setRealtimeHighlightedKeys] = useState<
    string[]
  >([]);
  const [realtimeHighlightedPickupIds, setRealtimeHighlightedPickupIds] =
    useState<string[]>([]);
  const [rolesRealtimeTick, setRolesRealtimeTick] = useState<number>(0);

  const isUploadingRef = useRef(false);
  const inFlightUploadIdsRef = useRef<Set<string>>(new Set());
  const isFlushingOfflinePickupsRef = useRef(false);
  const orderRowsRef = useRef<OrderRow[]>(orderRows);
  const pickupRecordsRef = useRef<PickupRecord[]>(pickupRecords);
  const highlightTimersRef = useRef<Map<string, number>>(new Map());
  const pickupHighlightTimersRef = useRef<Map<string, number>>(new Map());
  const photoPickerHooksRef = useRef<{
    before: () => void;
    after: () => void;
  } | null>(null);

  useEffect(() => {
    orderRowsRef.current = orderRows;
  }, [orderRows]);

  useEffect(() => {
    pickupRecordsRef.current = pickupRecords;
  }, [pickupRecords]);

  useEffect(() => {
    const timersMap = highlightTimersRef.current;
    const pickupTimersMap = pickupHighlightTimersRef.current;
    return () => {
      for (const id of timersMap.values()) {
        window.clearTimeout(id);
      }
      timersMap.clear();
      for (const id of pickupTimersMap.values()) {
        window.clearTimeout(id);
      }
      pickupTimersMap.clear();
    };
  }, []);

  const triggerRealtimeRowHighlight = useCallback((keys: string[]) => {
    if (!keys || keys.length === 0) return;
    setRealtimeHighlightedKeys((prev) => {
      const merged = new Set(prev);
      for (const k of keys) merged.add(k);
      return Array.from(merged);
    });
    for (const key of keys) {
      const existingTimer = highlightTimersRef.current.get(key);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      const timerId = window.setTimeout(() => {
        highlightTimersRef.current.delete(key);
        setRealtimeHighlightedKeys((prev) => prev.filter((k) => k !== key));
      }, 3800);
      highlightTimersRef.current.set(key, timerId);
    }
  }, []);

  const triggerRealtimePickupHighlight = useCallback((ids: string[]) => {
    if (!ids || ids.length === 0) return;
    setRealtimeHighlightedPickupIds((prev) => {
      const merged = new Set(prev);
      for (const id of ids) merged.add(id);
      return Array.from(merged);
    });
    for (const pickupId of ids) {
      const existingTimer = pickupHighlightTimersRef.current.get(pickupId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }
      const timerId = window.setTimeout(() => {
        pickupHighlightTimersRef.current.delete(pickupId);
        setRealtimeHighlightedPickupIds((prev) =>
          prev.filter((id) => id !== pickupId)
        );
      }, 3800);
      pickupHighlightTimersRef.current.set(pickupId, timerId);
    }
  }, []);

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: ThemeMode = prev === 'dark' ? 'light' : 'dark';
      persistTheme(next);
      applyThemeToDocument(next);
      return next;
    });
  }, []);

  const activePackerName = activeSession?.nama || null;
  const activePackerRole = activeSession?.peran || 'Packer';
  const sessionToken = activeSession?.token || '';
  const isAdmin = activePackerRole === 'Admin';
  const configuredScriptUrl = getConfiguredScriptUrl();
  const [googleSheetInfo, setGoogleSheetInfo] =
    useState<GoogleSheetConnectionInfo | null>(null);
  const [gasSchemaStatus, setGasSchemaStatus] =
    useState<GasSchemaStatus | null>(null);
  const [gasSchemaWarningDismissed, setGasSchemaWarningDismissed] =
    useState(false);
  const [settingsSubPageReq, setSettingsSubPageReq] = useState<{
    page: 'main' | 'gas_code';
    key: number;
  } | null>(null);
  const [sessionReauthPrompt, setSessionReauthPrompt] = useState<{
    visible: boolean;
    reason: string;
  } | null>(null);
  const reauthWaitersRef = useRef<Array<(newToken: string | null) => void>>([]);
  const activeTokenRef = useRef<string>(sessionToken);
  useEffect(() => {
    activeTokenRef.current = sessionToken;
  }, [sessionToken]);

  // Pulihkan & sinkronkan token terenkripsi POS Pancake secara senyap saat login agar tidak pernah kembali Nonaktif setelah cold-start server
  useEffect(() => {
    if (!sessionToken) return;
    let cancelled = false;
    const url = new URL('/api/pancake/status', window.location.origin);
    const targetScript = getConfiguredScriptUrl();
    if (targetScript) {
      url.searchParams.set('scriptUrl', targetScript);
    }
    fetch(url.toString(), {
      method: 'GET',
      cache: 'no-store',
      headers: buildPancakeAuthHeaders(sessionToken),
    })
      .then((res) => (res.ok ? res.json().catch(() => null) : null))
      .then((data) => {
        if (cancelled || !data) return;
        if (data.sealedConfig) {
          saveStoredSealedPancakeConfig(data.sealedConfig);
        }
      })
      .catch(() => {
        // Abaikan jika offline
      });
    return () => {
      cancelled = true;
    };
  }, [sessionToken]);

  const resolveAllReauthWaiters = useCallback((tokenOrNull: string | null) => {
    const waiters = reauthWaitersRef.current.splice(0);
    for (const resolve of waiters) {
      try {
        resolve(tokenOrNull);
      } catch {
        // ignore
      }
    }
  }, []);

  const triggerNonBlockingSessionReauth = useCallback((reason?: string) => {
    setSessionReauthPrompt((prev) => {
      if (prev?.visible) return prev;
      return {
        visible: true,
        reason:
          reason ||
          'Sesi login Anda perlu diperbarui setelah pembaruan server atau masa aktif berakhir. Masukkan PIN 6 digit untuk melanjutkan.',
      };
    });
  }, []);

  const requestInlineReauth = useCallback(
    (reason?: string): Promise<string | null> => {
      return new Promise((resolve) => {
        reauthWaitersRef.current.push(resolve);
        triggerNonBlockingSessionReauth(reason);
      });
    },
    [triggerNonBlockingSessionReauth]
  );

  // Pastikan Packer tidak pernah berada di tab Pengaturan (khusus Admin)
  useEffect(() => {
    if (!isAdmin && activeTab === 'setup') {
      setActiveTab('scanner');
    }
  }, [isAdmin, activeTab]);

  // Tampilkan panduan awal HANYA otomatis saat username BARU pertama kali masuk
  useEffect(() => {
    if (!activeSession?.nama) {
      setShowOnboarding(false);
      return;
    }
    const localMap = loadLocalOnboardingMap();
    const key = activeSession.nama.trim().toLowerCase();
    const shouldShow = shouldShowOnboardingTour(
      activeSession.nama,
      Boolean(activeSession.onboardingCompleted),
      Boolean(localMap[key])
    );
    setShowOnboarding(shouldShow);
  }, [activeSession?.nama, activeSession?.onboardingCompleted]);

  const handleTourRequestTab = useCallback((tab: TourTabId) => {
    setActiveTab(tab);
  }, []);

  const handleCompleteOnboarding = useCallback(() => {
    setShowOnboarding(false);
    setActiveTab('scanner');

    if (!activeSession) return;

    markLocalOnboardingCompleted(activeSession.nama);
    const updated = saveActivePackerSession(
      activeSession.nama,
      activeSession.peran,
      activeSession.token,
      activeSession.expiresAtMs,
      activeSession.fotoProfilId || '',
      activeSession.fotoProfilDataUrl || '',
      true
    );
    setActiveSession(updated);

    if (sessionToken) {
      fetch('/api/onboarding/complete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ nama: activeSession.nama }),
      }).catch(() => {
        // Sudah tersimpan lokal dan akan tersinkron saat online
      });
    }
  }, [activeSession, sessionToken]);

  const handleUpdateSettings = useCallback((partial: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...partial };
      saveSettings(next);
      return next;
    });
  }, []);

  /**
   * Sinkronkan daftar perangkat ("Daftar Perangkat").
   * Jika perangkat yang sedang dipilih di HP ini sudah dinonaktifkan (Aktif === "Tidak"),
   * kosongkan deviceName ("") di HP ini sehingga menjadi "Belum dipilih".
   */
  const syncIncomingDevicesList = useCallback(
    (incomingDevices: DaftarPerangkatRow[]) => {
      if (!Array.isArray(incomingDevices) || incomingDevices.length === 0) {
        return;
      }
      const saved = saveDevicesList(incomingDevices);
      setDevicesList(saved);

      setSettings((prevSettings) => {
        const currentSelected = String(prevSettings.deviceName ?? '').trim();
        if (!currentSelected) return prevSettings;

        const matchedDevice = saved.find(
          (d) =>
            d.namaPerangkat.trim().toLowerCase() ===
            currentSelected.toLowerCase()
        );
        if (matchedDevice && matchedDevice.aktif === 'Tidak') {
          const nextSettings = { ...prevSettings, deviceName: '' };
          saveSettings(nextSettings);
          return nextSettings;
        }
        return prevSettings;
      });
    },
    []
  );

  /**
   * Muat daftar perangkat dari tab "Daftar Perangkat" (3 Kolom) di server
   */
  const refreshDevicesSilently = useCallback(async (): Promise<
    DaftarPerangkatRow[]
  > => {
    try {
      const url = new URL('/api/devices', window.location.origin);
      const targetUrl = getConfiguredScriptUrl();
      if (targetUrl) {
        url.searchParams.set('scriptUrl', targetUrl);
      }
      const res = await fetch(url.toString(), { method: 'GET' });
      const data = await res.json();
      if (
        data &&
        data.status === 'ok' &&
        Array.isArray(data.devices) &&
        data.devices.length > 0
      ) {
        syncIncomingDevicesList(data.devices);
        return data.devices;
      }
    } catch {
      // Gunakan cache lokal jika offline
    }
    return loadDevicesList();
  }, [syncIncomingDevicesList]);

  /**
   * Ambil daftar nama packer aktif dari server lokal / Google Sheet.
   */
  const fetchPackerListFromServer = useCallback(async (): Promise<boolean> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return false;
    }
    setIsLoadingPackers(true);
    try {
      const url = new URL('/api/packers', window.location.origin);
      const targetUrl = getConfiguredScriptUrl();
      if (targetUrl) {
        url.searchParams.set('scriptUrl', targetUrl);
      }
      const res = await fetch(url.toString());
      if (!res.ok) {
        return false;
      }
      const data = await res.json();
      if (data && data.status === 'ok' && Array.isArray(data.packers)) {
        const saved = savePackerNamesList(data.packers);
        setPackerNamesList(saved);
        void refreshDevicesSilently();
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      setIsLoadingPackers(false);
    }
  }, [refreshDevicesSilently]);

  useEffect(() => {
    void fetchPackerListFromServer();
  }, [fetchPackerListFromServer]);

  /**
   * Muat daftar pola dari tab "Pola Nomor"
   */
  const refreshPolaNomorSilently = useCallback(async (): Promise<
    PolaNomorRow[]
  > => {
    try {
      const url = new URL('/api/pola-nomor', window.location.origin);
      const targetUrl = getConfiguredScriptUrl();
      if (targetUrl) {
        url.searchParams.set('scriptUrl', targetUrl);
      }
      const res = await fetch(url.toString(), { method: 'GET' });
      const data = await res.json();
      if (
        data &&
        data.status === 'ok' &&
        Array.isArray(data.patterns) &&
        data.patterns.length > 0
      ) {
        const saved = savePolaNomorRows(data.patterns);
        setPolaRows(saved);
        return saved;
      }
    } catch {
      // Gunakan cache lokal jika offline
    }
    return loadPolaNomorRows();
  }, []);

  /**
   * Muat ulang data dari tab "Data Packing", "Pola Nomor", dan "Daftar Perangkat"
   */
  const refreshOrderRowsSilently = useCallback(async (): Promise<OrderRow[]> => {
    void refreshPolaNomorSilently();
    void refreshDevicesSilently();

    if (!sessionToken) {
      const current = enrichOrderRowsWithRecordings(
        loadOrderRows(),
        loadRecordings()
      );
      setOrderRows(current);
      return current;
    }
    try {
      const url = new URL('/api/data-packing', window.location.origin);
      const targetUrl = getConfiguredScriptUrl();
      if (targetUrl) {
        url.searchParams.set('scriptUrl', targetUrl);
      }
      const res = await fetch(url.toString(), {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          'x-packbukti-token': sessionToken,
        },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok && isSessionExpiredHttpError(res.status, data?.message)) {
        triggerNonBlockingSessionReauth(data?.message);
        return orderRowsRef.current;
      }
      if (res.ok && data && data.status === 'ok') {
        if (Array.isArray(data.patterns) && data.patterns.length > 0) {
          const savedPatterns = savePolaNomorRows(data.patterns);
          setPolaRows(savedPatterns);
        }
        if (Array.isArray(data.devices) && data.devices.length > 0) {
          syncIncomingDevicesList(data.devices);
        }
        if (Array.isArray(data.orders)) {
          const currentRecs = loadRecordings();
          let reconciledAny = false;
          const syncedOrders = data.orders as OrderRow[];
          const reconciledRecs = currentRecs.map((rec) => {
            if (rec.uploadStatus === 'uploaded') return rec;
            const recOrder = String(rec.nomorOrder || '').trim().toLowerCase();
            const recResi = String(rec.nomorResi || '').trim().toLowerCase();
            if (!recOrder && !recResi) return rec;
            const matchedOrder = syncedOrders.find((row) => {
              const rowVideo = String(row.linkVideo || '').trim();
              if (!/^https?:\/\//i.test(rowVideo)) return false;
              const rOrd = String(row.nomorOrder || '').trim().toLowerCase();
              const rResi = String(row.nomorResi || '').trim().toLowerCase();
              return (
                (recOrder && rOrd && rOrd === recOrder) ||
                (recResi && rResi && rResi === recResi)
              );
            });
            if (matchedOrder) {
              reconciledAny = true;
              return {
                ...rec,
                uploadStatus: 'uploaded' as const,
                driveFileUrl: String(matchedOrder.linkVideo || '').trim(),
                errorMessage: undefined,
              };
            }
            return rec;
          });
          if (reconciledAny) {
            saveRecordings(reconciledRecs);
            setRecordings(reconciledRecs);
          }

          const enriched = enrichOrderRowsWithRecordings(
            data.orders,
            reconciledAny ? reconciledRecs : currentRecs
          );
          setOrderRows(enriched);
          saveOrderRows(enriched);
          return enriched;
        }
      }
    } catch {
      // Tetap gunakan cache lokal jika gagal
    }
    return orderRowsRef.current;
  }, [
    sessionToken,
    refreshPolaNomorSilently,
    refreshDevicesSilently,
    syncIncomingDevicesList,
    triggerNonBlockingSessionReauth,
  ]);

  const mergeServerPickups = useCallback((serverPickups: PickupRecord[]) => {
    const queuedIds = new Set(loadOfflinePickupQueue().map((q) => q.id));
    setPickupRecords((prev) => {
      const prevMap = new Map(prev.map((p) => [p.id, p]));
      const serverIds = new Set(serverPickups.map((p) => p.id));
      const merged: PickupRecord[] = serverPickups.map((srv) => {
        const existing = prevMap.get(srv.id);
        return {
          ...srv,
          jenisPickup: normalizePickupJenis(
            srv.jenisPickup,
            srv.nomorResi,
            srv.nomorOrder
          ),
          sumber: resolveEffectiveOrderSource(
            srv.sumber,
            srv.nomorOrder,
            srv.nomorResi
          ),
          localVideoUrl: srv.localVideoUrl || existing?.localVideoUrl || '',
        };
      });
      // Pertahankan pickup offline atau yang sedang proses upload video agar tidak hilang saat refresh otomatis
      for (const localItem of prev) {
        if (
          (queuedIds.has(localItem.id) || localItem.uploadStatus === 'uploading') &&
          !serverIds.has(localItem.id)
        ) {
          merged.unshift(localItem);
        }
      }
      savePickupRecords(merged);
      return merged;
    });
  }, []);

  const refreshPickupsSilently = useCallback(async (): Promise<void> => {
    if (!sessionToken) return;
    try {
      const res = await fetch('/api/pickups', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          'x-packbukti-token': sessionToken,
        },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok && isSessionExpiredHttpError(res.status, data?.message)) {
        triggerNonBlockingSessionReauth(data?.message);
        return;
      }
      if (
        res.ok &&
        data &&
        data.status === 'ok' &&
        Array.isArray(data.pickups)
      ) {
        mergeServerPickups(data.pickups as PickupRecord[]);
      }
    } catch {
      // Gunakan cache lokal jika offline
    }
  }, [sessionToken, mergeServerPickups, triggerNonBlockingSessionReauth]);

  const refreshRetursSilently = useCallback(async (): Promise<void> => {
    if (!sessionToken) return;
    try {
      const targetUrl = getConfiguredScriptUrl();
      const retursUrl = new URL('/api/returs', window.location.origin);
      if (targetUrl) {
        retursUrl.searchParams.set('scriptUrl', targetUrl);
      }
      const res = await fetch(retursUrl.toString(), {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          'x-packbukti-token': sessionToken,
        },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok && isSessionExpiredHttpError(res.status, data?.message)) {
        triggerNonBlockingSessionReauth(data?.message);
        return;
      }
      if (res.ok && data && data.status === 'ok' && Array.isArray(data.returs)) {
        const serverList = data.returs as ReturRecord[];
        setReturRecords((prev) => {
          const prevById = new Map(prev.map((item) => [item.id, item]));
          const uploadingLocal = prev.filter((item) => item.uploadStatus === 'uploading');
          let merged = serverList.map((srv) => {
            const existing = prevById.get(srv.id);
            return existing?.localVideoUrl && !srv.localVideoUrl
              ? { ...srv, localVideoUrl: existing.localVideoUrl }
              : srv;
          });
          for (const localItem of uploadingLocal) {
            const alreadyOnServer = merged.some(
              (s) =>
                s.id === localItem.id ||
                (localItem.nomorOrder &&
                  s.nomorOrder.toLowerCase() === localItem.nomorOrder.toLowerCase()) ||
                (localItem.nomorResi &&
                  s.nomorResi.toLowerCase() === localItem.nomorResi.toLowerCase())
            );
            if (!alreadyOnServer) {
              merged = [localItem, ...merged];
            }
          }
          saveReturRecords(merged);
          return merged;
        });
      }
    } catch {
      // Gunakan cache lokal jika offline
    }
  }, [sessionToken, triggerNonBlockingSessionReauth]);

  /**
   * Sinkronisasi antrean pickup offline otomatis saat koneksi pulih
   */
  const flushOfflinePickupQueue = useCallback(async () => {
    if (isFlushingOfflinePickupsRef.current) return;
    if (!sessionToken) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    const currentQueue = loadOfflinePickupQueue();
    if (currentQueue.length === 0) return;

    isFlushingOfflinePickupsRef.current = true;
    try {
      const remaining: OfflinePickupQueueItem[] = [];
      for (const item of currentQueue) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          remaining.push(item);
          continue;
        }
        try {
          if (item.kind === 'reguler') {
            const res = await fetch('/api/pickups/scan', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${sessionToken}`,
              },
              body: JSON.stringify({
                code:
                  item.scannedCode ||
                  item.pickupRecord.nomorResi ||
                  item.pickupRecord.nomorOrder,
                scriptUrl: getConfiguredScriptUrl(),
                perangkat: item.pickupRecord.perangkat,
                hasLocalProof: true,
                localNomorResi: item.pickupRecord.nomorResi,
                localNomorOrder: item.pickupRecord.nomorOrder,
              }),
            });
            if (!res.ok) {
              remaining.push(item);
            }
          } else {
            const blob = await getVideoBlobFromIdb(item.id);
            const videoBase64 = blob ? await blobToBase64(blob) : '';
            const res = await fetch('/api/pickups/instant', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${sessionToken}`,
              },
              body: JSON.stringify({
                id: item.id,
                scriptUrl: getConfiguredScriptUrl(),
                nomorOrder: item.pickupRecord.nomorOrder,
                nomorResi: item.pickupRecord.nomorResi,
                scannedCode:
                  item.scannedCode ||
                  item.pickupRecord.nomorOrder ||
                  item.pickupRecord.nomorResi,
                perangkat: item.pickupRecord.perangkat,
                durasiDetik: item.pickupRecord.durasiDetik || 0,
                fileName: item.pickupRecord.fileName || '',
                dateFolder:
                  item.pickupRecord.dateFolder ||
                  getWibDateTimeParts(new Date(item.queuedAtMs)).dateFolderDDMMYYYY,
                orderFolderName:
                  item.pickupRecord.orderFolderName ||
                  buildDriveOrderFolderName(
                    item.pickupRecord.nomorOrder,
                    item.pickupRecord.nomorResi || item.scannedCode
                  ),
                driveRootFolderName: settings.driveRootFolderName,
                driveRootFolderId: settings.driveRootFolderId || '',
                mimeType: sanitizeVideoMimeType(
                  item.mimeType || 'video/webm',
                  item.pickupRecord.fileName || ''
                ),
                videoBase64,
                startedAtIso: new Date(item.queuedAtMs).toISOString(),
              }),
            });
            if (!res.ok) {
              remaining.push(item);
            }
          }
        } catch {
          remaining.push(item);
        }
      }
      saveOfflinePickupQueue(remaining);
      setOfflinePickupQueue(remaining);
      if (remaining.length < currentQueue.length) {
        await refreshPickupsSilently();
      }
    } finally {
      isFlushingOfflinePickupsRef.current = false;
    }
  }, [sessionToken, refreshPickupsSilently]);

  // Cek validitas sesi ke server saat aplikasi dibuka & setiap kembali fokus agar token kedaluwarsa terdeteksi dini
  useEffect(() => {
    if (!activePackerName || !sessionToken) return;
    const verifySession = async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      try {
        const res = await fetch('/api/session/check', {
          method: 'GET',
          cache: 'no-store',
          headers: {
            Authorization: `Bearer ${sessionToken}`,
            'x-packbukti-token': sessionToken,
          },
        });
        const data = await res.json().catch(() => null);
        if (isSessionExpiredHttpError(res.status, data?.message)) {
          triggerNonBlockingSessionReauth(
            'Sesi login sebelumnya perlu dikonfirmasi ulang agar semua proses upload dan baca produk berjalan normal.'
          );
        }
      } catch {
        // Tetap aman jika offline sementara
      }
    };
    void verifySession();
    const handleVisibilityCheck = () => {
      if (document.visibilityState === 'visible') {
        void verifySession();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityCheck);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityCheck);
    };
  }, [activePackerName, sessionToken, triggerNonBlockingSessionReauth]);

  // Muat otomatis saat login berhasil + fallback polling tiap 5 menit
  useEffect(() => {
    if (!activePackerName) return;
    void refreshOrderRowsSilently();
    void refreshPickupsSilently();
    void refreshRetursSilently();
    const intervalId = window.setInterval(() => {
      void refreshOrderRowsSilently();
      void refreshPickupsSilently();
      void refreshRetursSilently();
    }, 5 * 60 * 1000);
    return () => window.clearInterval(intervalId);
  }, [
    activePackerName,
    refreshOrderRowsSilently,
    refreshPickupsSilently,
    refreshRetursSilently,
  ]);

  // Listener Realtime Server-Sent Events (/api/realtime/events) untuk sinkronisasi otomatis lintas perangkat
  useEffect(() => {
    if (!activePackerName || !sessionToken) return;
    if (typeof EventSource === 'undefined') return;

    const sseUrl = new URL('/api/realtime/events', window.location.origin);
    sseUrl.searchParams.set('token', sessionToken);

    const es = new EventSource(sseUrl.toString());

    const handleSyncEvent = (evt: MessageEvent) => {
      setConnectionStatus('online');
      try {
        const payload = JSON.parse(evt.data);
        const isLiveUpdate = Boolean(payload.reason && payload.reason !== 'init');
        const nextEnrichedOrders = Array.isArray(payload.orders)
          ? enrichOrderRowsWithRecordings(payload.orders, loadRecordings())
          : null;
        const nextServerPickups = Array.isArray(payload.pickups)
          ? (payload.pickups as PickupRecord[])
          : null;

        if (isLiveUpdate) {
          const changedKeys = findRealtimeChangedOrderKeys(
            orderRowsRef.current,
            nextEnrichedOrders ?? orderRowsRef.current,
            pickupRecordsRef.current,
            nextServerPickups ?? pickupRecordsRef.current
          );
          if (changedKeys.length > 0) {
            triggerRealtimeRowHighlight(changedKeys);
          }
          if (nextServerPickups) {
            const newPickupIds = findRealtimeNewPickupIds(
              pickupRecordsRef.current,
              nextServerPickups,
              true
            );
            if (newPickupIds.length > 0) {
              triggerRealtimePickupHighlight(newPickupIds);
            }
          }
        }

        if (nextEnrichedOrders) {
          setOrderRows(nextEnrichedOrders);
          saveOrderRows(nextEnrichedOrders);
        }
        if (nextServerPickups) {
          mergeServerPickups(nextServerPickups);
        }
        if (Array.isArray(payload.returs)) {
          const nextReturs = payload.returs as ReturRecord[];
          setReturRecords(nextReturs);
          saveReturRecords(nextReturs);
        }
        if (Array.isArray(payload.devices) && payload.devices.length > 0) {
          syncIncomingDevicesList(payload.devices);
        }
        if (Array.isArray(payload.packers) && payload.packers.length > 0) {
          const savedPackers = savePackerNamesList(payload.packers);
          setPackerNamesList(savedPackers);
        }
        if (
          isLiveUpdate &&
          (payload.reason === 'packer_added' ||
            payload.reason === 'packer_roles_updated' ||
            payload.reason === 'packer_unlocked')
        ) {
          setRolesRealtimeTick((prev) => prev + 1);
        }
        if (
          payload.googleSheet &&
          typeof payload.googleSheet === 'object'
        ) {
          setGoogleSheetInfo(payload.googleSheet as GoogleSheetConnectionInfo);
        }
        if (
          payload.gasSchemaStatus &&
          typeof payload.gasSchemaStatus === 'object'
        ) {
          const incomingSchema = payload.gasSchemaStatus as GasSchemaStatus;
          setGasSchemaStatus(incomingSchema);
          if (incomingSchema.outdated) {
            setGasSchemaWarningDismissed(false);
          }
        }
        if (activePackerName) {
          const doneServer =
            payload.onboardingCompleted === true ||
            (payload.onboardingCompleted &&
              typeof payload.onboardingCompleted === 'object' &&
              Boolean(
                payload.onboardingCompleted[activePackerName.trim().toLowerCase()]
              ));
          if (doneServer) {
            markLocalOnboardingCompleted(activePackerName);
            setShowOnboarding(false);
          }
        }
      } catch {
        // Abaikan payload malformed
      }
    };

    es.onopen = () => {
      setConnectionStatus('online');
      void flushOfflinePickupQueue();
    };
    es.addEventListener('sync', handleSyncEvent as EventListener);
    es.onerror = () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setConnectionStatus('offline');
      }
    };

    return () => {
      es.removeEventListener('sync', handleSyncEvent as EventListener);
      es.close();
    };
  }, [
    activePackerName,
    sessionToken,
    mergeServerPickups,
    syncIncomingDevicesList,
    flushOfflinePickupQueue,
    triggerRealtimeRowHighlight,
    triggerRealtimePickupHighlight,
  ]);

  // Pantau status koneksi browser (Online / Offline)
  useEffect(() => {
    const handleOnline = () => {
      setConnectionStatus('online');
      void flushOfflinePickupQueue();
    };
    const handleOffline = () => {
      setConnectionStatus('offline');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [flushOfflinePickupQueue]);

  // Muat otomatis saat halaman Pickup, Retur, Data, atau Pengaturan dibuka
  useEffect(() => {
    if (activePackerName && activeTab === 'pickup') {
      void refreshPickupsSilently();
      void refreshOrderRowsSilently();
    } else if (activePackerName && activeTab === 'retur') {
      void refreshRetursSilently();
      void refreshOrderRowsSilently();
    } else if (activePackerName && activeTab === 'orders') {
      void refreshOrderRowsSilently();
      void refreshPickupsSilently();
      void refreshRetursSilently();
    } else if (activePackerName && activeTab === 'setup') {
      void refreshDevicesSilently();
      fetch('/api/config', { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data?.gasSchemaStatus) {
            setGasSchemaStatus(data.gasSchemaStatus as GasSchemaStatus);
          }
        })
        .catch(() => {});
    }
  }, [
    activePackerName,
    activeTab,
    refreshOrderRowsSilently,
    refreshPickupsSilently,
    refreshRetursSilently,
    refreshDevicesSilently,
  ]);

  useEffect(() => {
    if (!activePackerName || !isAdmin) return;
    fetch('/api/config', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.gasSchemaStatus) {
          setGasSchemaStatus(data.gasSchemaStatus as GasSchemaStatus);
        }
      })
      .catch(() => {});
  }, [activePackerName, isAdmin, orderRows.length]);

  // Muat Log Kejadian dari server jika peran adalah Admin
  const syncLogKejadianList = useCallback((incomingLogs: LogKejadianEntry[]) => {
    setLogKejadian((prev) => {
      const existingIds = new Set(prev.map((p) => p.id));
      const merged = [...prev];
      for (const item of incomingLogs) {
        if (!existingIds.has(item.id)) {
          merged.unshift(item);
        }
      }
      saveLogKejadian(merged);
      return merged;
    });
  }, []);

  useEffect(() => {
    if (!isAdmin || !sessionToken) return;
    fetch('/api/log-kejadian', {
      headers: {
        Authorization: `Bearer ${sessionToken}`,
      },
    })
      .then((res) => res.json())
      .then((data) => {
        if (data && data.status === 'ok' && Array.isArray(data.logs)) {
          syncLogKejadianList(data.logs);
        }
      })
      .catch(() => {
        // Gunakan cache lokal
      });
  }, [isAdmin, sessionToken, syncLogKejadianList]);

  /**
   * Verifikasi PIN 6 digit ke sisi server / Apps Script
   */
  const handleVerifyPinLogin = useCallback(
    async (
      nama: string,
      pin: string,
      options?: { preserveActiveTab?: boolean }
    ) => {
      const targetUrl = getConfiguredScriptUrl();
      if (!targetUrl) {
        return {
          success: false,
          status: 'error' as const,
          message: 'Aplikasi belum dikonfigurasi, hubungi admin',
        };
      }
      try {
        const res = await fetch('/api/packer-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scriptUrl: targetUrl,
            nama,
            pin,
            perangkat: `${
              settings.deviceName || 'Belum dipilih'
            } (${navigator.userAgent.slice(0, 48)})`,
          }),
        });
        const data = await res.json();
        if (data && data.success) {
          const cleanName = (data.nama || nama).trim();
          const role = normalizePackerRole(data.peran);
          const token =
            data.token ||
            `tok_${Date.now()}_${Math.random().toString(36).slice(2)}`;
          const expiresAtMs =
            typeof data.expiresAt === 'number'
              ? data.expiresAt
              : Date.now() + 12 * 60 * 60 * 1000;
          const fotoProfilId =
            typeof data.fotoProfilId === 'string'
              ? data.fotoProfilId.trim()
              : '';
          const fotoProfilDataUrl =
            typeof data.fotoProfilDataUrl === 'string'
              ? data.fotoProfilDataUrl.trim()
              : '';
          const localMap = loadLocalOnboardingMap();
          const onboardingCompleted =
            Boolean(data.onboardingCompleted) ||
            Boolean(localMap[cleanName.toLowerCase()]);

          if (onboardingCompleted) {
            markLocalOnboardingCompleted(cleanName);
          }

          const newSession = saveActivePackerSession(
            cleanName,
            role,
            token,
            expiresAtMs,
            fotoProfilId,
            fotoProfilDataUrl,
            onboardingCompleted
          );
          activeTokenRef.current = newSession.token;
          setActiveSession(newSession);
          handleUpdateSettings({ packerName: cleanName });
          if (!options?.preserveActiveTab) {
            setActiveTab('scanner');
            setPreviousMainTab('scanner');
          }
          return {
            success: true,
            status: 'ok' as const,
            message: 'Login berhasil',
          };
        }
        return {
          success: false,
          status: (data?.status || 'invalid_pin') as
            | 'invalid_pin'
            | 'locked'
            | 'error',
          remainingAttempts: data?.remainingAttempts,
          lockedUntil: data?.lockedUntil,
          message: data?.message || 'PIN salah',
        };
      } catch {
        return {
          success: false,
          status: 'error' as const,
          message: 'Gagal menghubungi server verifikasi PIN.',
        };
      }
    },
    [settings.deviceName, handleUpdateSettings]
  );

  /**
   * Mengunggah foto profil 256x256 JPEG pengguna yang sedang login
   */
  const handleUpdateProfilePhoto = useCallback(
    async (
      jpeg256DataUrl: string
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!activeSession || !sessionToken) {
        return {
          ok: false,
          error: 'Sesi tidak valid. Silakan login kembali.',
        };
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return {
          ok: false,
          error: 'Tidak ada koneksi internet. Gagal mengganti foto profil.',
        };
      }
      try {
        const res = await fetch('/api/packer/profile-photo', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionToken}`,
          },
          body: JSON.stringify({
            scriptUrl: getConfiguredScriptUrl(),
            imageDataUrl: jpeg256DataUrl,
          }),
        });
        const data = await res.json();
        if (res.ok && data && data.status === 'ok') {
          const updatedSession = saveActivePackerSession(
            activeSession.nama,
            activeSession.peran,
            activeSession.token,
            activeSession.expiresAtMs,
            data.fotoProfilId || activeSession.fotoProfilId || '',
            data.fotoProfilDataUrl || jpeg256DataUrl,
            activeSession.onboardingCompleted
          );
          setActiveSession(updatedSession);
          return { ok: true };
        }
        return {
          ok: false,
          error:
            data?.message ||
            'Gagal mengunggah foto profil. Foto lama tetap digunakan.',
        };
      } catch {
        return {
          ok: false,
          error: 'Gagal terhubung ke server. Foto profil lama tetap digunakan.',
        };
      }
    },
    [activeSession, sessionToken]
  );

  const handleLogoutPacker = useCallback(() => {
    if (isRecordingActive) return;
    clearActivePackerSession();
    setActiveSession(null);
    setShowOnboarding(false);
  }, [isRecordingActive]);

  /**
   * Callback saat rekaman DIBATALKAN oleh packer ("Batal").
   */
  const handleRecordingCancelled = useCallback(
    (matchedOrder: MatchedOrder, cancelledDurationSec: number) => {
      const wib = getWibDateTimeParts();
      const durStr = formatDurationMMSS(cancelledDurationSec);
      const effectivePacker =
        activePackerName || settings.packerName || 'Packer';

      const entry: LogKejadianEntry = {
        id: `kej-cancel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        waktu: wib.waktuLogKejadian,
        namaPacker: effectivePacker,
        jenis: 'Batal rekaman',
        nomorOrder: matchedOrder.nomorOrder || matchedOrder.scannedCode || '-',
        nomorResi: matchedOrder.nomorResi || matchedOrder.scannedCode || '-',
        keterangan: `Durasi saat dibatalkan: ${durStr}`,
      };

      setLogKejadian((prev) => {
        const next = [entry, ...prev];
        saveLogKejadian(next);
        return next;
      });

      if (sessionToken) {
        fetch('/api/log-kejadian', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionToken}`,
          },
          body: JSON.stringify({
            token: sessionToken,
            scriptUrl: getConfiguredScriptUrl(),
            jenis: entry.jenis,
            nomorOrder: entry.nomorOrder,
            nomorResi: entry.nomorResi,
            keterangan: entry.keterangan,
            namaPacker: entry.namaPacker,
          }),
        }).catch(() => {
          // ignore network error
        });
      }
    },
    [activePackerName, settings.packerName, sessionToken]
  );

  /**
   * Upload satu rekaman ke server / Google Drive & isi otomatis tab "Data Packing"
   */
  const processSingleUpload = useCallback(
    async (
      rec: RecordingRecord,
      currentSettings: AppSettings,
      inlineBlob?: Blob | null
    ): Promise<boolean> => {
      if (inFlightUploadIdsRef.current.has(rec.id)) {
        return false;
      }
      inFlightUploadIdsRef.current.add(rec.id);

      setRecordings((prev) => {
        const updated = prev.map((r) =>
          r.id === rec.id
            ? { ...r, uploadStatus: 'uploading' as const, errorMessage: undefined }
            : r
        );
        saveRecordings(updated);
        return updated;
      });

      try {
        const blob = inlineBlob ?? (await getVideoBlobFromIdb(rec.id));
        let base64Video = '';
        let mimeType = rec.fileName.toLowerCase().endsWith('.mp4')
          ? 'video/mp4'
          : 'video/webm';

        const latestBeforeFetch =
          loadRecordings().find((r) => r.id === rec.id) || rec;
        const uploadMetadata = {
          ...latestBeforeFetch,
          driveRootFolderName: currentSettings.driveRootFolderName,
          driveRootFolderId: currentSettings.driveRootFolderId || '',
        };
        const targetScriptUrl = getConfiguredScriptUrl();

        let response: Response;

        if (blob && blob.size > 3 * 1024 * 1024) {
          mimeType = sanitizeVideoMimeType(blob.type || mimeType, latestBeforeFetch.fileName);
          const chunkSize = DEFAULT_UPLOAD_CHUNK_BYTES;
          const totalChunks = computeUploadChunksCount(blob.size, chunkSize);
          const uploadId = `up_${rec.id
            .replace(/[^a-zA-Z0-9_-]/g, '')
            .slice(0, 28)}_${Date.now()}`;

          const fetchWithTimeout = async (
            url: string,
            init: RequestInit,
            timeoutMs: number
          ): Promise<Response> => {
            const controller = new AbortController();
            const timer = window.setTimeout(() => controller.abort(), timeoutMs);
            try {
              return await fetch(url, { ...init, signal: controller.signal });
            } finally {
              window.clearTimeout(timer);
            }
          };

          let nextPackingChunk = 0;
          const packingWorkers = Math.min(3, totalChunks);
          await Promise.all(
            Array.from({ length: packingWorkers }, async () => {
              while (true) {
                const chunkIndex = nextPackingChunk++;
                if (chunkIndex >= totalChunks) break;
                const start = chunkIndex * chunkSize;
                const end = Math.min(blob.size, start + chunkSize);
                const slice = blob.slice(start, end);
                const chunkBase64 = await blobSliceToBase64(slice);

                const chunkResp = await fetchWithTimeout(
                  '/api/gas-proxy/upload-chunk',
                  {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      uploadId,
                      chunkIndex,
                      totalChunks,
                      chunkBase64,
                      fileName: latestBeforeFetch.fileName,
                      mimeType,
                    }),
                  },
                  25_000
                );

                if (!chunkResp.ok) {
                  const rawChunkErr = await chunkResp.text().catch(() => '');
                  const parsedChunkErr = parseUploadHttpResponse(
                    rawChunkErr,
                    false,
                    chunkResp.status
                  );
                  throw new Error(
                    parsedChunkErr.errorMessage ||
                      `Gagal mengirim bagian video ke-${chunkIndex + 1} dari ${totalChunks}`
                  );
                }
              }
            })
          );

          response = await fetchWithTimeout(
            '/api/gas-proxy/upload',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                scriptUrl: targetScriptUrl,
                metadata: uploadMetadata,
                uploadId,
                totalChunks,
                mimeType,
              }),
            },
            45_000
          );
        } else {
          if (blob) {
            mimeType = sanitizeVideoMimeType(blob.type || mimeType, latestBeforeFetch.fileName);
            base64Video = await blobToBase64(blob);
          }

          const inlineController = new AbortController();
          const inlineTimer = window.setTimeout(() => inlineController.abort(), 45_000);
          try {
            response = await fetch('/api/gas-proxy/upload', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: inlineController.signal,
              body: JSON.stringify({
                scriptUrl: targetScriptUrl,
                metadata: uploadMetadata,
                videoBase64: base64Video,
                mimeType,
              }),
            });
          } finally {
            window.clearTimeout(inlineTimer);
          }
        }

        const rawResponseText = await response.text().catch(() => '');
        const parsedUpload = parseUploadHttpResponse(
          rawResponseText,
          response.ok,
          response.status
        );

        if (parsedUpload.ok && parsedUpload.data) {
          const data = parsedUpload.data;
          const finalFileUrl =
            (typeof data.fileUrl === 'string' && data.fileUrl.trim()) ||
            `https://drive.google.com/drive/search?q=${encodeURIComponent(
              latestBeforeFetch.fileName
            )}`;
          const resolvedFolderPath =
            typeof data.folderPath === 'string' && data.folderPath.trim()
              ? data.folderPath.trim()
              : latestBeforeFetch.driveFolderPath;

          let latestRecordState: RecordingRecord | null = null;
          setRecordings((prev) => {
            const updated = prev.map((r) => {
              if (r.id !== rec.id) return r;
              const nextRec: RecordingRecord = {
                ...r,
                uploadStatus: 'uploaded',
                driveFileUrl: finalFileUrl,
                driveFolderPath: resolvedFolderPath,
                errorMessage: undefined,
              };
              latestRecordState = nextRec;
              return nextRec;
            });
            saveRecordings(updated);
            void pruneUploadedVideoBlobsInIdb(updated, 10);
            return updated;
          });

          const effectiveCompletedRec: RecordingRecord = latestRecordState || {
            ...latestBeforeFetch,
            uploadStatus: 'uploaded',
            driveFileUrl: finalFileUrl,
            driveFolderPath: resolvedFolderPath,
            errorMessage: undefined,
          };

          if (!effectiveCompletedRec.awaitingTypeSelection) {
            setOrderRows((prevRows) => {
              const updatedRows = upsertDataPackingRowAfterUpload(
                prevRows,
                effectiveCompletedRec
              );
              saveOrderRows(updatedRows);
              return updatedRows;
            });

            if (
              effectiveCompletedRec.nomorOrder !==
                latestBeforeFetch.nomorOrder ||
              effectiveCompletedRec.nomorResi !== latestBeforeFetch.nomorResi
            ) {
              fetch('/api/data-packing/classify-unlisted', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(sessionToken
                    ? { Authorization: `Bearer ${sessionToken}` }
                    : {}),
                },
                body: JSON.stringify({
                  scriptUrl: getConfiguredScriptUrl(),
                  nomorOrder: effectiveCompletedRec.nomorOrder,
                  nomorResi: effectiveCompletedRec.nomorResi,
                  scannedCode: effectiveCompletedRec.scannedCode,
                  namaPacker: effectiveCompletedRec.namaPacker,
                  tanggalPacking:
                    effectiveCompletedRec.tanggalPackingStarted ||
                    getWibDateTimeParts().tanggalDDMMYYYY,
                  jamPacking:
                    effectiveCompletedRec.jamPackingStarted ||
                    (effectiveCompletedRec.jamMulai || '').slice(0, 5),
                  linkVideo: finalFileUrl,
                  perangkat: String(
                    effectiveCompletedRec.perangkat ?? ''
                  ).trim(),
                  product: effectiveCompletedRec.product || '',
                  ceklisProduk: effectiveCompletedRec.ceklisProduk || '',
                  swapColumns: true,
                }),
              }).catch(() => {});
            }
          }

          playSoundFeedback('upload_ok', currentSettings.enableSound);
          return true;
        } else {
          throw new Error(
            parsedUpload.errorMessage || 'Upload gagal dari respons server'
          );
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Gagal terhubung ke jaringan';
        setRecordings((prev) => {
          const updated = prev.map((r) =>
            r.id === rec.id
              ? {
                  ...r,
                  uploadStatus: 'failed' as const,
                  retryCount: (r.retryCount || 0) + 1,
                  errorMessage: msg,
                }
              : r
          );
          saveRecordings(updated);
          return updated;
        });
        return false;
      } finally {
        inFlightUploadIdsRef.current.delete(rec.id);
      }
    },
    [sessionToken]
  );

  /**
   * Worker antrean upload latar belakang (sekaligus memulihkan rekaman tertahan/zombie)
   */
  const runUploadQueueWorker = useCallback(
    async (forceRetryFailed = false) => {
      if (isUploadingRef.current) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;

      const currentList = loadRecordings();
      const activePola = loadPolaNomorRows();
      const recovered = recoverStuckRecordings(
        currentList,
        activePola,
        inFlightUploadIdsRef.current,
        detectNumberTypeByPola,
        detectOrderSource
      );

      if (recovered.changed) {
        setRecordings(recovered.recordings);
        saveRecordings(recovered.recordings);

        // Jika ada rekaman yang videonya sudah di Drive namun sebelumnya tertahan di "Menunggu jenis nomor"
        // akibat pola korup, langsung kirim klasifikasinya ke Data Packing & Spreadsheet
        for (const rec of recovered.reclassifiedUploaded) {
          setOrderRows((prevRows) => {
            const nextRows = upsertDataPackingRowAfterUpload(prevRows, rec);
            saveOrderRows(nextRows);
            return nextRows;
          });
          fetch('/api/data-packing/classify-unlisted', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
            },
            body: JSON.stringify({
              scriptUrl: getConfiguredScriptUrl(),
              nomorOrder: rec.nomorOrder,
              nomorResi: rec.nomorResi,
              scannedCode: rec.scannedCode,
              namaPacker: rec.namaPacker,
              tanggalPacking:
                rec.tanggalPackingStarted ||
                getWibDateTimeParts().tanggalDDMMYYYY,
              jamPacking:
                rec.jamPackingStarted || (rec.jamMulai || '').slice(0, 5),
              linkVideo:
                rec.driveFileUrl ||
                `https://drive.google.com/drive/search?q=${encodeURIComponent(
                  rec.fileName
                )}`,
              perangkat: String(rec.perangkat ?? '').trim(),
              product: rec.product || '',
              ceklisProduk: rec.ceklisProduk || '',
            }),
          }).catch(() => {});
        }
      }

      const pendingItems = selectRetryableRecordings(
        recovered.recordings,
        5,
        forceRetryFailed
      );
      if (pendingItems.length === 0) return;

      isUploadingRef.current = true;
      setIsUploadingQueue(true);

      const currentSettings = loadSettings();
      for (const item of pendingItems) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) break;
        await processSingleUpload(item, currentSettings);
      }

      isUploadingRef.current = false;
      setIsUploadingQueue(false);
    },
    [processSingleUpload, sessionToken]
  );

  useEffect(() => {
    if (activePackerName && (typeof navigator === 'undefined' || navigator.onLine)) {
      void runUploadQueueWorker(true);
      void flushOfflinePickupQueue();
    }
    const timer = window.setInterval(() => {
      void runUploadQueueWorker(false);
      void flushOfflinePickupQueue();
    }, 5000);
    const handleOnline = () => {
      void runUploadQueueWorker(true);
      void flushOfflinePickupQueue();
    };
    window.addEventListener('online', handleOnline);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', handleOnline);
    };
  }, [activePackerName, runUploadQueueWorker, flushOfflinePickupQueue]);

  /**
   * Aksi tombol Segarkan di halaman Data:
   * Memuat ulang data packing dan status pickup terbaru dari server & Google Spreadsheet tanpa error CORS,
   * sekaligus memicu ulang antrean upload video yang sempat tertunda.
   */
  const handleRefreshDataView = useCallback(async (): Promise<boolean> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setConnectionStatus('offline');
      return false;
    }

    if (!sessionToken) {
      return false;
    }

    try {
      if (googleSheetInfo?.realtimeActive && sessionToken) {
        await fetch('/api/sheets/pull', {
          method: 'POST',
          headers: {
            'x-packbukti-token': sessionToken,
          },
        }).catch(() => undefined);
      }

      const targetUrl = getConfiguredScriptUrl();
      const ordersUrl = new URL('/api/data-packing', window.location.origin);
      const pickupsUrl = new URL('/api/pickups', window.location.origin);
      if (targetUrl) {
        ordersUrl.searchParams.set('scriptUrl', targetUrl);
        pickupsUrl.searchParams.set('scriptUrl', targetUrl);
      }

      const [ordersRes, pickupsRes] = await Promise.all([
        fetch(ordersUrl.toString(), {
          method: 'GET',
          cache: 'no-store',
          headers: {
            Authorization: `Bearer ${sessionToken}`,
          },
        }),
        fetch(pickupsUrl.toString(), {
          method: 'GET',
          cache: 'no-store',
          headers: {
            Authorization: `Bearer ${sessionToken}`,
          },
        }),
      ]);

      if (!ordersRes.ok) {
        return false;
      }
      const ordersData = await ordersRes.json();
      if (!ordersData || ordersData.status !== 'ok') {
        return false;
      }

      if (pickupsRes && pickupsRes.ok) {
        const pickupsData = await pickupsRes.json();
        if (pickupsData && pickupsData.status === 'ok' && Array.isArray(pickupsData.pickups)) {
          mergeServerPickups(pickupsData.pickups as PickupRecord[]);
        }
      }

      if (Array.isArray(ordersData.patterns) && ordersData.patterns.length > 0) {
        const savedPatterns = savePolaNomorRows(ordersData.patterns);
        setPolaRows(savedPatterns);
      }
      if (Array.isArray(ordersData.devices) && ordersData.devices.length > 0) {
        syncIncomingDevicesList(ordersData.devices);
      }
      if (Array.isArray(ordersData.orders)) {
        const enriched = enrichOrderRowsWithRecordings(
          ordersData.orders,
          loadRecordings()
        );
        setOrderRows(enriched);
        saveOrderRows(enriched);
      }
      if (
        ordersData.gasSchemaStatus &&
        typeof ordersData.gasSchemaStatus === 'object'
      ) {
        const incomingSchema = ordersData.gasSchemaStatus as GasSchemaStatus;
        setGasSchemaStatus(incomingSchema);
        if (incomingSchema.outdated) {
          setGasSchemaWarningDismissed(false);
        }
      }

      setConnectionStatus('online');
      void flushOfflinePickupQueue();
      void runUploadQueueWorker(true);
      return true;
    } catch {
      return false;
    }
  }, [
    sessionToken,
    googleSheetInfo?.realtimeActive,
    mergeServerPickups,
    syncIncomingDevicesList,
    flushOfflinePickupQueue,
    runUploadQueueWorker,
  ]);

  /**
   * Callback realtime saat scan barcode / mulai rekam:
   * Langsung mencatat nomor order/resi ke Data Packing & Spreadsheet tanpa menunggu video selesai.
   */
  const handleRecordingStarted = useCallback(
    (
      matchedOrder: MatchedOrder,
      startedAtDate: Date,
      startedDeviceName: string
    ) => {
      const isAwaitingType = Boolean(
        matchedOrder.isManual &&
          (matchedOrder.needsTypeSelection ||
            (!matchedOrder.nomorOrder && !matchedOrder.nomorResi))
      );
      if (isAwaitingType) return;

      const startParts = getWibDateTimeParts(startedAtDate);
      const currentPacker = activePackerName || settings.packerName || 'Packer';
      const payload = buildScanStartedPayload({
        nomorOrder: matchedOrder.nomorOrder,
        nomorResi: matchedOrder.nomorResi,
        scannedCode: matchedOrder.scannedCode,
        namaPacker: currentPacker,
        tanggalPacking: startParts.tanggalDDMMYYYY,
        jamPacking: startParts.jamMenit,
        perangkat: String(startedDeviceName ?? '').trim(),
        isManualInput: matchedOrder.isManual,
      });
      if (!payload) return;

      setOrderRows((prevRows) => {
        const updatedRows = upsertOrderRowRealtime(prevRows, {
          ...payload,
          linkVideo: '',
          sumber: detectOrderSource(payload.nomorOrder, payload.nomorResi),
        });
        saveOrderRows(updatedRows);
        return updatedRows;
      });

      if (sessionToken && (typeof navigator === 'undefined' || navigator.onLine)) {
        fetch('/api/data-packing/record-scan', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionToken}`,
          },
          body: JSON.stringify({
            scriptUrl: getConfiguredScriptUrl(),
            ...payload,
          }),
        }).catch(() => {
          // Akan tersinkron otomatis saat upload video selesai
        });
      }
    },
    [activePackerName, settings.packerName, sessionToken]
  );

  /**
   * Sinkronisasi realtime kolom Product & Ceklis Produk ke Data Packing & Google Sheet saat verifikasi berlangsung
   */
  const handleProductVerificationSync = useCallback(
    (
      matchedOrder: MatchedOrder,
      productText: string,
      ceklisProduk: string
    ) => {
      const cleanOrder =
        matchedOrder.nomorOrder && matchedOrder.nomorOrder.trim() !== '-'
          ? matchedOrder.nomorOrder.trim()
          : '';
      const cleanResi =
        matchedOrder.nomorResi && matchedOrder.nomorResi.trim() !== '-'
          ? matchedOrder.nomorResi.trim()
          : '';
      const cleanScan = (matchedOrder.scannedCode || '').trim();

      if (!cleanOrder && !cleanResi && !cleanScan) return;

      setOrderRows((prevRows) => {
        const updatedRows = upsertOrderRowRealtime(prevRows, {
          nomorOrder: cleanOrder,
          nomorResi: cleanResi,
          scannedCode: cleanScan,
          product: productText,
          ceklisProduk,
        });
        saveOrderRows(updatedRows);
        return updatedRows;
      });

      if (sessionToken && (typeof navigator === 'undefined' || navigator.onLine)) {
        fetch('/api/data-packing/update-product-check', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionToken}`,
          },
          body: JSON.stringify({
            scriptUrl: getConfiguredScriptUrl(),
            nomorOrder: cleanOrder,
            nomorResi: cleanResi,
            scannedCode: cleanScan,
            product: productText,
            ceklisProduk,
          }),
        }).catch(() => {
          // Tetap tersimpan lokal dan ikut saat video selesai diunggah
        });
      }
    },
    [sessionToken]
  );

  /**
   * Callback saat perekaman selesai di layar Scanner
   */
  const handleRecordingFinished = useCallback(
    async (
      matchedOrder: MatchedOrder,
      durationSeconds: number,
      videoBlob: Blob | null,
      mimeType: string,
      startedAtDate: Date,
      startedDeviceName: string,
      productSummary?: { product: string; ceklisProduk: string }
    ) => {
      const finishedAtDate = new Date();
      const startParts = getWibDateTimeParts(startedAtDate);
      const endParts = getWibDateTimeParts(finishedAtDate);

      const currentPacker = activePackerName || settings.packerName || 'Packer';
      const version = 1;

      const fileName = buildVideoFileName(
        startedAtDate,
        matchedOrder.nomorOrder || matchedOrder.scannedCode,
        matchedOrder.nomorResi,
        version,
        mimeType,
        currentPacker
      );

      const dateFolder = startParts.dateFolderDDMMYYYY;
      const orderFolderName = buildDriveOrderFolderName(
        matchedOrder.nomorOrder,
        matchedOrder.nomorResi || matchedOrder.scannedCode
      );
      const driveFolderPath = buildDriveFolderPath(
        settings.driveRootFolderName,
        dateFolder,
        matchedOrder.nomorOrder,
        matchedOrder.nomorResi || matchedOrder.scannedCode
      );

      const recordId = `rec-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 6)}`;
      let localVideoUrl = '';

      if (videoBlob) {
        await saveVideoBlobToIdb(recordId, videoBlob);
        localVideoUrl = URL.createObjectURL(videoBlob);
      }

      const isAwaitingType = Boolean(
        matchedOrder.isManual &&
          (matchedOrder.needsTypeSelection ||
            (!matchedOrder.nomorOrder && !matchedOrder.nomorResi))
      );

      const recordedDeviceAtStart = String(startedDeviceName ?? '').trim();
      const finalOrder = isAwaitingType
        ? ''
        : (matchedOrder.nomorOrder || '').trim();
      const finalResi = isAwaitingType
        ? ''
        : (matchedOrder.nomorResi || '').trim();
      const finalProduct = String(productSummary?.product || '').trim();
      const finalCeklisProduk = String(
        productSummary?.ceklisProduk || ''
      ).trim();

      const newRecord: RecordingRecord = {
        id: recordId,
        tanggal: startParts.tanggal,
        tanggalPackingStarted: startParts.tanggalDDMMYYYY,
        jamPackingStarted: startParts.jamMenit,
        jamMulai: startParts.jam,
        jamSelesai: endParts.jam,
        durasiDetik: durationSeconds,
        durasiFormatted: formatDurationMMSS(durationSeconds),
        namaPacker: currentPacker,
        nomorOrder: finalOrder,
        nomorResi: finalResi,
        sumber: detectOrderSource(finalOrder, finalResi),
        scannedCode: matchedOrder.scannedCode,
        uploadStatus: 'pending',
        awaitingTypeSelection: isAwaitingType,
        driveFileUrl: '',
        driveFolderPath,
        dateFolder,
        orderFolderName,
        fileName,
        perangkat: recordedDeviceAtStart,
        product: finalProduct,
        ceklisProduk: finalCeklisProduk,
        version,
        isManualInput: matchedOrder.isManual,
        retryCount: 0,
        localVideoUrl,
      };

      setRecordings((prev) => {
        const next = [newRecord, ...prev];
        saveRecordings(next);
        return next;
      });
      if (!isAwaitingType && (finalOrder || finalResi)) {
        setOrderRows((prevRows) => {
          const updatedRows = upsertOrderRowRealtime(prevRows, {
            nomorOrder: finalOrder,
            nomorResi: finalResi,
            scannedCode: matchedOrder.scannedCode,
            namaPacker: currentPacker,
            tanggalPacking: startParts.tanggalDDMMYYYY,
            jamPacking: startParts.jamMenit,
            linkVideo: '',
            perangkat: recordedDeviceAtStart,
            product: finalProduct,
            ceklisProduk: finalCeklisProduk,
            sumber: detectOrderSource(finalOrder, finalResi),
          });
          saveOrderRows(updatedRows);
          return updatedRows;
        });
      }
      triggerRealtimeRowHighlight([
        getOrderRowStableKey({
          nomorOrder: finalOrder,
          nomorResi: finalResi,
          tanggalPacking: startParts.tanggalDDMMYYYY,
          jamPacking: startParts.jamMenit,
        }),
      ]);

      // Langsung unggah video ke Google Drive & perbarui Spreadsheet tanpa jeda buatan
      // (kirim videoBlob langsung dari memori agar tidak bergantung pada baca-ulang IndexedDB)
      void processSingleUpload(newRecord, settings, videoBlob);
    },
    [
      activePackerName,
      settings,
      processSingleUpload,
      triggerRealtimeRowHighlight,
    ]
  );

  /**
   * Simpan jenis nomor ("Nomor Order" atau "Nomor Resi") setelah packer memilih
   */
  const handleUpdateManualRecord = useCallback(
    (recordId: string, nomorOrder: string, nomorResi: string) => {
      let updatedTargetRecord: RecordingRecord | null = null;
      setRecordings((prev) => {
        const next = prev.map((r) => {
          if (r.id !== recordId) return r;
          const cleanOrder = nomorOrder.trim();
          const cleanResi = nomorResi.trim();
          const updated: RecordingRecord = {
            ...r,
            nomorOrder: cleanOrder,
            nomorResi: cleanResi,
            sumber: detectOrderSource(cleanOrder, cleanResi),
            awaitingTypeSelection: false,
          };
          updatedTargetRecord = updated;
          return updated;
        });
        saveRecordings(next);
        return next;
      });

      if (updatedTargetRecord) {
        const finalRec: RecordingRecord = updatedTargetRecord;
        setOrderRows((prevRows) => {
          const nextRows = upsertDataPackingRowAfterUpload(prevRows, finalRec);
          saveOrderRows(nextRows);
          return nextRows;
        });

        fetch('/api/data-packing/classify-unlisted', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
          },
          body: JSON.stringify({
            scriptUrl: getConfiguredScriptUrl(),
            nomorOrder: finalRec.nomorOrder,
            nomorResi: finalRec.nomorResi,
            scannedCode: finalRec.scannedCode,
            namaPacker: finalRec.namaPacker,
            tanggalPacking:
              finalRec.tanggalPackingStarted ||
              getWibDateTimeParts().tanggalDDMMYYYY,
            jamPacking:
              finalRec.jamPackingStarted ||
              (finalRec.jamMulai || '').slice(0, 5),
            linkVideo:
              finalRec.driveFileUrl ||
              `https://drive.google.com/drive/search?q=${encodeURIComponent(
                finalRec.fileName
              )}`,
            perangkat: String(finalRec.perangkat ?? '').trim(),
            product: finalRec.product || '',
            ceklisProduk: finalRec.ceklisProduk || '',
          }),
        }).catch(() => {
          // ignore offline error
        });
      }
    },
    [sessionToken]
  );

  /**
   * Koreksi Jenis ("Tukar jenis") pada kartu "Hasil Rekaman Terakhir"
   */
  const handleSwapRecordingType = useCallback((recordId: string) => {
    setRecordings((prev) => {
      const next = prev.map((r) => {
        if (r.id !== recordId) return r;
        const swapped = swapRecordingRecordType(r);
        return {
          ...swapped,
          sumber: detectOrderSource(swapped.nomorOrder, swapped.nomorResi),
        };
      });
      saveRecordings(next);
      return next;
    });
  }, []);

  const pendingRecordings = recordings.filter(
    (r) =>
      (isAdmin ||
        r.namaPacker.trim().toLowerCase() ===
          (activePackerName || '').trim().toLowerCase()) &&
      (r.uploadStatus === 'pending' ||
        r.uploadStatus === 'uploading' ||
        r.uploadStatus === 'failed' ||
        r.awaitingTypeSelection)
  );
  const pendingCount = pendingRecordings.length;

  const pendingSyncCount = pendingCount + offlinePickupQueue.length;

  /**
   * Scan Pickup (Jalur A Reguler Tanpa Video & Jalur B Instant Dengan Video)
   */
  const handlePickupScan = useCallback(
    async (rawCode: string): Promise<PickupScanEvaluation> => {
      const cleanCode = String(rawCode || '').trim();
      const lowerCode = cleanCode.toLowerCase();

      const validLocalRecs = recordings.filter(
        (rec) => rec.uploadStatus !== 'failed' && !rec.awaitingTypeSelection
      );
      const localMatchedRec = validLocalRecs.find((rec) => {
        const resiTokens = extractNormalizedCodeTokens(rec.nomorResi).map((t) =>
          t.toLowerCase()
        );
        const orderTokens = extractNormalizedCodeTokens(rec.nomorOrder).map(
          (t) => t.toLowerCase()
        );
        return (
          resiTokens.includes(lowerCode) || orderTokens.includes(lowerCode)
        );
      });

      const currentPetugas =
        activePackerName || settings.packerName || 'Petugas';
      const currentPerangkat = String(settings.deviceName || '').trim() || '-';

      if (
        sessionToken &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        const scanAbortController = new AbortController();
        const scanTimeoutId = window.setTimeout(
          () => scanAbortController.abort(),
          12000
        );
        try {
          const res = await fetch('/api/pickups/scan', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${sessionToken}`,
            },
            signal: scanAbortController.signal,
            body: JSON.stringify({
              code: cleanCode,
              scriptUrl: getConfiguredScriptUrl(),
              perangkat: currentPerangkat,
              hasLocalProof: Boolean(localMatchedRec),
              localNomorResi: localMatchedRec?.nomorResi || '',
              localNomorOrder: localMatchedRec?.nomorOrder || '',
            }),
          });
          const data = await res.json();
          if (res.ok && data && data.status === 'ok') {
            const fallbackType = detectPickupFallbackCategory(
              cleanCode,
              polaRows
            );
            const resolvedType =
              data.detectedType === 'nomorOrder' ||
              data.detectedType === 'nomorResi'
                ? data.detectedType
                : fallbackType;

            if (data.outcome === 'ready_for_instant_recording') {
              return {
                outcome: 'ready_for_instant_recording',
                message: 'Siap rekam pickup Instant',
                scannedCode: data.scannedCode || cleanCode,
                detectedType: resolvedType,
                jenisPickup: 'Instant',
                nomorOrder: data.nomorOrder ?? '',
                nomorResi: data.nomorResi ?? '',
              };
            }

            if (data.outcome === 'success' && data.pickupRecord) {
              const savedRec: PickupRecord = {
                ...data.pickupRecord,
                jenisPickup: normalizePickupJenis(
                  data.pickupRecord.jenisPickup,
                  data.pickupRecord.nomorResi,
                  data.pickupRecord.nomorOrder
                ),
                sumber: resolveEffectiveOrderSource(
                  data.pickupRecord.sumber,
                  data.pickupRecord.nomorOrder,
                  data.pickupRecord.nomorResi
                ),
              };
              setPickupRecords((prev) => {
                const next = [
                  savedRec,
                  ...prev.filter((p) => p.id !== savedRec.id),
                ];
                savePickupRecords(next);
                return next;
              });
              triggerRealtimePickupHighlight([savedRec.id]);
              playSoundFeedback('pickup_ok', settings.enableSound);
              return {
                outcome: 'success',
                message: 'Berhasil',
                scannedCode: data.scannedCode || cleanCode,
                detectedType: resolvedType,
                jenisPickup: 'Reguler',
                nomorOrder: data.nomorOrder ?? savedRec.nomorOrder ?? '',
                nomorResi: data.nomorResi ?? savedRec.nomorResi ?? '',
                pickupRecord: savedRec,
              };
            }
            if (data.outcome === 'already_picked_up' && data.existingPickup) {
              return {
                outcome: 'already_picked_up',
                message: 'Sudah di-pickup',
                scannedCode: data.scannedCode || cleanCode,
                detectedType: resolvedType,
                nomorOrder:
                  data.nomorOrder ?? data.existingPickup.nomorOrder ?? '',
                nomorResi: data.nomorResi ?? data.existingPickup.nomorResi ?? '',
                existingPickup: data.existingPickup,
              };
            }
            return {
              outcome: 'not_found',
              message: 'Data packing tidak ditemukan',
              scannedCode: data.scannedCode || cleanCode,
              detectedType: resolvedType,
              nomorOrder:
                typeof data.nomorOrder === 'string'
                  ? data.nomorOrder
                  : resolvedType === 'nomorOrder'
                  ? cleanCode
                  : '',
              nomorResi:
                typeof data.nomorResi === 'string'
                  ? data.nomorResi
                  : resolvedType === 'nomorResi'
                  ? cleanCode
                  : '',
            };
          }
        } catch {
          // Fallback validasi lokal & antrean offline saat jaringan putus
        } finally {
          window.clearTimeout(scanTimeoutId);
        }
      }

      const localEval = evaluatePickupScan(
        cleanCode,
        orderRowsRef.current,
        recordings,
        pickupRecords,
        currentPetugas,
        currentPerangkat,
        new Date(),
        polaRows
      );
      if (localEval.outcome === 'success') {
        setPickupRecords((prev) => {
          const next = [localEval.pickupRecord, ...prev];
          savePickupRecords(next);
          return next;
        });
        triggerRealtimePickupHighlight([localEval.pickupRecord.id]);
        setOfflinePickupQueue((prev) => {
          const next: OfflinePickupQueueItem[] = [
            ...prev,
            {
              id: localEval.pickupRecord.id,
              kind: 'reguler',
              pickupRecord: localEval.pickupRecord,
              scannedCode: cleanCode,
              queuedAtMs: Date.now(),
            },
          ];
          saveOfflinePickupQueue(next);
          return next;
        });
        playSoundFeedback('pickup_ok', settings.enableSound);
      }
      return localEval;
    },
    [
      recordings,
      pickupRecords,
      polaRows,
      sessionToken,
      activePackerName,
      settings.packerName,
      settings.deviceName,
      settings.enableSound,
      triggerRealtimePickupHighlight,
    ]
  );

  /**
   * Menyimpan pickup Jalur B (Paket Instant dengan video rekaman)
   */
  const handleCompleteInstantPickup = useCallback(
    async (params: {
      nomorOrder: string;
      nomorResi: string;
      scannedCode: string;
      durationSeconds: number;
      videoBlob: Blob | null;
      mimeType: string;
      startedAtDate: Date;
      startedDeviceName: string;
    }): Promise<PickupRecord> => {
      const currentPetugas =
        activePackerName || settings.packerName || 'Petugas';
      const currentPerangkat =
        String(params.startedDeviceName || settings.deviceName || '').trim() ||
        '-';
      const recordId = `pkp_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 6)}`;
      const mimeType = sanitizeVideoMimeType(
        params.videoBlob?.type || params.mimeType || 'video/webm'
      );
      const wibStarted = getWibDateTimeParts(params.startedAtDate);
      const dateFolder = wibStarted.dateFolderDDMMYYYY;
      const orderFolderName = buildDriveOrderFolderName(
        params.nomorOrder,
        params.nomorResi || params.scannedCode
      );
      const fileName = buildPickupVideoFileName(
        params.startedAtDate,
        params.nomorOrder || params.nomorResi || params.scannedCode,
        mimeType,
        currentPetugas
      );

      let localVideoUrl = '';
      if (params.videoBlob) {
        await saveVideoBlobToIdb(recordId, params.videoBlob);
        localVideoUrl = URL.createObjectURL(params.videoBlob);
      }

      const canUploadNow =
        Boolean(sessionToken) &&
        (typeof navigator === 'undefined' || navigator.onLine);

      const initialRecord: PickupRecord = {
        ...buildInstantPickupRecord({
          id: recordId,
          nomorOrder: params.nomorOrder,
          nomorResi: params.nomorResi,
          namaPetugas: currentPetugas,
          perangkat: currentPerangkat,
          nowDate: new Date(),
          durasiDetik: params.durationSeconds,
          fileName,
          localVideoUrl,
        }),
        dateFolder,
        orderFolderName,
        uploadStatus: canUploadNow ? 'uploading' : 'offline',
        uploadProgressPct: canUploadNow ? 5 : 0,
      };

      // Langsung tampilkan kartu pickup Instant di List Pickup Berhasil SEKARANG JUGA
      // tanpa menunggu proses upload video ke Drive selesai!
      setPickupRecords((prev) => {
        const next = [
          initialRecord,
          ...prev.filter((p) => p.id !== initialRecord.id),
        ];
        savePickupRecords(next);
        return next;
      });
      triggerRealtimePickupHighlight([initialRecord.id]);
      playSoundFeedback('pickup_ok', settings.enableSound);

      const updateInstantUploadState = (patch: Partial<PickupRecord>) => {
        setPickupRecords((prev) => {
          const next = prev.map((p) =>
            p.id === recordId ? { ...p, ...patch } : p
          );
          savePickupRecords(next);
          return next;
        });
      };

      const enqueueOfflineInstant = (recForQueue: PickupRecord) => {
        updateInstantUploadState({
          uploadStatus: 'offline',
          uploadProgressPct: 0,
        });
        setOfflinePickupQueue((prev) => {
          const next: OfflinePickupQueueItem[] = [
            ...prev.filter((q) => q.id !== recordId),
            {
              id: recordId,
              kind: 'instant',
              pickupRecord: {
                ...recForQueue,
                uploadStatus: 'offline',
                uploadProgressPct: 0,
              },
              scannedCode: params.scannedCode,
              mimeType,
              queuedAtMs: Date.now(),
            },
          ];
          saveOfflinePickupQueue(next);
          return next;
        });
      };

      if (!canUploadNow) {
        enqueueOfflineInstant(initialRecord);
        return initialRecord;
      }

      // Jalankan upload video Instant di latar belakang sambil memperbarui persentase progress di kartu
      void (async () => {
        let syncedToServer = false;
        let syncedRecord: PickupRecord = initialRecord;
        try {
          let response: Response;
          const blob = params.videoBlob;

          if (blob && blob.size > 3 * 1024 * 1024) {
            const chunkSize = DEFAULT_UPLOAD_CHUNK_BYTES;
            const totalChunks = computeUploadChunksCount(blob.size, chunkSize);
            const uploadId = `pkup_${recordId
              .replace(/[^a-zA-Z0-9_-]/g, '')
              .slice(0, 24)}_${Date.now()}`;

            let nextPickupChunk = 0;
            let uploadedPickupChunks = 0;
            const pickupWorkers = Math.min(3, totalChunks);
            await Promise.all(
              Array.from({ length: pickupWorkers }, async () => {
                while (true) {
                  const chunkIndex = nextPickupChunk++;
                  if (chunkIndex >= totalChunks) break;
                  const start = chunkIndex * chunkSize;
                  const end = Math.min(blob.size, start + chunkSize);
                  const chunkBase64 = await blobSliceToBase64(
                    blob.slice(start, end)
                  );

                  const chunkAbort = new AbortController();
                  const chunkTimer = window.setTimeout(
                    () => chunkAbort.abort(),
                    25000
                  );
                  let chunkResp: Response;
                  try {
                    chunkResp = await fetch('/api/gas-proxy/upload-chunk', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      signal: chunkAbort.signal,
                      body: JSON.stringify({
                        uploadId,
                        chunkIndex,
                        totalChunks,
                        chunkBase64,
                        fileName,
                        mimeType,
                      }),
                    });
                  } finally {
                    window.clearTimeout(chunkTimer);
                  }

                  if (!chunkResp.ok) {
                    throw new Error('Gagal mengirim bagian video pickup.');
                  }

                  uploadedPickupChunks += 1;
                  const pct = Math.min(
                    88,
                    Math.max(
                      10,
                      Math.round(
                        (uploadedPickupChunks / Math.max(1, totalChunks)) * 85
                      )
                    )
                  );
                  updateInstantUploadState({
                    uploadStatus: 'uploading',
                    uploadProgressPct: pct,
                  });
                }
              })
            );

            updateInstantUploadState({
              uploadStatus: 'uploading',
              uploadProgressPct: 92,
            });

            const instantFinalizeAbort = new AbortController();
            const instantFinalizeTimer = window.setTimeout(
              () => instantFinalizeAbort.abort(),
              45000
            );
            try {
              response = await fetch('/api/pickups/instant', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${sessionToken}`,
                },
                signal: instantFinalizeAbort.signal,
                body: JSON.stringify({
                  id: recordId,
                  scriptUrl: getConfiguredScriptUrl(),
                  nomorOrder: params.nomorOrder,
                  nomorResi: params.nomorResi,
                  scannedCode: params.scannedCode,
                  perangkat: currentPerangkat,
                  durasiDetik: params.durationSeconds,
                  fileName,
                  dateFolder,
                  orderFolderName,
                  driveRootFolderName: settings.driveRootFolderName,
                  driveRootFolderId: settings.driveRootFolderId || '',
                  mimeType,
                  uploadId,
                  totalChunks,
                  startedAtIso: params.startedAtDate.toISOString(),
                }),
              });
            } finally {
              window.clearTimeout(instantFinalizeTimer);
            }
          } else {
            updateInstantUploadState({
              uploadStatus: 'uploading',
              uploadProgressPct: 35,
            });
            const videoBase64 = blob ? await blobToBase64(blob) : '';
            updateInstantUploadState({
              uploadStatus: 'uploading',
              uploadProgressPct: 68,
            });
            const instantSingleAbort = new AbortController();
            const instantSingleTimer = window.setTimeout(
              () => instantSingleAbort.abort(),
              45000
            );
            try {
              response = await fetch('/api/pickups/instant', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${sessionToken}`,
                },
                signal: instantSingleAbort.signal,
                body: JSON.stringify({
                  id: recordId,
                  scriptUrl: getConfiguredScriptUrl(),
                  nomorOrder: params.nomorOrder,
                  nomorResi: params.nomorResi,
                  scannedCode: params.scannedCode,
                  perangkat: currentPerangkat,
                  durasiDetik: params.durationSeconds,
                  fileName,
                  dateFolder,
                  orderFolderName,
                  driveRootFolderName: settings.driveRootFolderName,
                  driveRootFolderId: settings.driveRootFolderId || '',
                  mimeType,
                  videoBase64,
                  startedAtIso: params.startedAtDate.toISOString(),
                }),
              });
            } finally {
              window.clearTimeout(instantSingleTimer);
            }
          }

          const data = await response.json().catch(() => null);
          if (response.ok && data?.status === 'ok' && (data.pickupRecord || data.existingPickup)) {
            const serverRec = data.pickupRecord || data.existingPickup;
            syncedToServer = true;
            syncedRecord = {
              ...serverRec,
              jenisPickup: normalizePickupJenis(
                serverRec.jenisPickup || 'Instant',
                serverRec.nomorResi || params.nomorResi,
                serverRec.nomorOrder || params.nomorOrder
              ),
              sumber: resolveEffectiveOrderSource(
                serverRec.sumber,
                serverRec.nomorOrder || params.nomorOrder,
                serverRec.nomorResi || params.nomorResi
              ),
              localVideoUrl:
                localVideoUrl || serverRec.localVideoUrl || '',
              uploadStatus: 'synced',
              uploadProgressPct: 100,
            };
          }
        } catch {
          // Simpan ke antrean offline
        }

        if (syncedToServer) {
          setPickupRecords((prev) => {
            const next = prev.map((p) =>
              p.id === recordId ? syncedRecord : p
            );
            savePickupRecords(next);
            void pruneUploadedVideoBlobsInIdb(
              next.filter((p) => p.jenisPickup === 'Instant'),
              8
            );
            return next;
          });
        } else {
          enqueueOfflineInstant(initialRecord);
        }
      })();

      return initialRecord;
    },
    [
      activePackerName,
      settings.packerName,
      settings.deviceName,
      settings.driveRootFolderName,
      settings.driveRootFolderId,
      settings.enableSound,
      sessionToken,
      triggerRealtimePickupHighlight,
    ]
  );

  /**
   * Menyimpan bukti foto + video Retur dalam 1 Nomor Order / Resi
   */
  const handleSaveRetur = useCallback(
    async (
      payload: ReturSavePayload
    ): Promise<{ ok: boolean; record?: ReturRecord; error?: string }> => {
      const currentPetugas =
        activePackerName || settings.packerName || 'Petugas';
      const currentPerangkat = String(settings.deviceName || '').trim() || '-';
      const recordId =
        payload.existingRecordId ||
        `ret_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      let localVideoUrl = '';
      if (payload.videoBlob) {
        localVideoUrl = URL.createObjectURL(payload.videoBlob);
        // Simpan video ke IndexedDB secara paralel tanpa menahan tombol Simpan di UI
        void saveVideoBlobToIdb(recordId, payload.videoBlob).catch(() => {});
      }

      const wibNow = getWibDateTimeParts(new Date());
      const optimisticPhotos = [
        ...payload.retainedPhotos,
        ...payload.newPhotos.map((p) => ({
          id: p.id,
          fileName: p.fileName,
          url: '',
          localDataUrl: p.dataUrl,
          capturedAt: `${wibNow.tanggalDDMMYYYY} ${wibNow.jamMenit}`,
          stage: p.stage,
        })),
      ];

      if (
        sessionToken &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        const optimisticRec: ReturRecord = {
          id: recordId,
          nomorOrder: payload.nomorOrder,
          nomorResi: payload.nomorResi,
          scannedCode: payload.scannedCode,
          sumber: detectOrderSource(payload.nomorOrder, payload.nomorResi),
          kondisi: payload.kondisi,
          catatan: payload.catatan,
          photos: optimisticPhotos,
          videoUrl: '',
          videoFileName: payload.videoFileName,
          videoDurationSeconds: payload.videoDurationSeconds,
          localVideoUrl,
          namaPetugas: currentPetugas,
          perangkat: currentPerangkat,
          tanggalRetur: wibNow.tanggalDDMMYYYY,
          jamRetur: wibNow.jamMenit,
          timestampMs: Date.now(),
          uploadStatus: 'uploading',
          uploadProgressPct: 12,
        };

        // Langsung tampilkan kartu retur di daftar hari ini agar UI langsung selesai (<300ms)
        setReturRecords((prev) => {
          const next = upsertReturRecord(prev, optimisticRec);
          saveReturRecords(next);
          return next;
        });

        const updateOptimisticProgress = (
          patch: Partial<Pick<ReturRecord, 'uploadStatus' | 'uploadProgressPct'>>
        ) => {
          setReturRecords((prev) => {
            const next = prev.map((item) =>
              item.id === recordId ? { ...item, ...patch } : item
            );
            saveReturRecords(next);
            return next;
          });
        };

        // Jalankan unggah chunk video (3 paralel) + simpan server di latar belakang
        const activeToken = sessionToken;
        const rootFolderName = settings.driveRootFolderName;
        const rootFolderId = settings.driveRootFolderId || '';

        void (async () => {
          try {
            const blob = payload.videoBlob;
            let uploadId = '';
            let totalChunks = 0;
            let videoBase64 = '';
            const safeVideoMime = sanitizeVideoMimeType(
              payload.videoMimeType || 'video/webm',
              payload.videoFileName || 'retur.mp4'
            );

            if (blob && blob.size > 3 * 1024 * 1024) {
              const chunkSize = DEFAULT_UPLOAD_CHUNK_BYTES;
              totalChunks = computeUploadChunksCount(blob.size, chunkSize);
              uploadId = `retup_${recordId
                .replace(/[^a-zA-Z0-9_-]/g, '')
                .slice(0, 24)}_${Date.now()}`;

              let nextIdx = 0;
              let doneChunks = 0;
              const concurrency = Math.min(3, totalChunks);
              await Promise.all(
                Array.from({ length: concurrency }, async () => {
                  while (true) {
                    const idx = nextIdx++;
                    if (idx >= totalChunks) break;
                    const start = idx * chunkSize;
                    const end = Math.min(blob.size, start + chunkSize);
                    const chunkBase64 = await blobSliceToBase64(
                      blob.slice(start, end)
                    );
                    const chunkResp = await fetch('/api/gas-proxy/upload-chunk', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        uploadId,
                        chunkIndex: idx,
                        totalChunks,
                        chunkBase64,
                        fileName: payload.videoFileName || 'retur.mp4',
                        mimeType: safeVideoMime,
                      }),
                    });
                    if (!chunkResp.ok) {
                      throw new Error('Gagal mengirim bagian video retur.');
                    }
                    doneChunks += 1;
                    const pct = Math.min(
                      85,
                      15 + Math.round((doneChunks / Math.max(1, totalChunks)) * 70)
                    );
                    updateOptimisticProgress({
                      uploadStatus: 'uploading',
                      uploadProgressPct: pct,
                    });
                  }
                })
              );
            } else if (blob && blob.size > 0) {
              videoBase64 = await blobToBase64(blob);
              updateOptimisticProgress({
                uploadStatus: 'uploading',
                uploadProgressPct: 55,
              });
            }

            updateOptimisticProgress({
              uploadStatus: 'uploading',
              uploadProgressPct: 90,
            });

            const allPhotosPayload = [
              ...payload.retainedPhotos.map((p) => ({
                id: p.id,
                fileName: p.fileName,
                url: p.url,
                capturedAt: p.capturedAt,
                stage: p.stage,
              })),
              ...payload.newPhotos.map((p) => ({
                id: p.id,
                fileName: p.fileName,
                dataUrl: p.dataUrl,
                stage: p.stage,
              })),
            ];

            const returRequestBody = JSON.stringify({
              id: recordId,
              scriptUrl: getConfiguredScriptUrl(),
              nomorOrder: payload.nomorOrder,
              nomorResi: payload.nomorResi,
              scannedCode: payload.scannedCode,
              kondisi: payload.kondisi,
              catatan: payload.catatan,
              perangkat: currentPerangkat,
              driveRootFolderName: rootFolderName,
              driveRootFolderId: rootFolderId,
              photos: allPhotosPayload,
              videoBase64: uploadId ? '' : videoBase64,
              uploadId: uploadId || undefined,
              totalChunks: uploadId ? totalChunks : undefined,
              videoFileName: payload.videoFileName,
              videoDurationSeconds: payload.videoDurationSeconds,
              mimeType: safeVideoMime,
            });

            const sendReturPost = async (authToken: string) => {
              const res = await fetch('/api/returs', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${authToken}`,
                  'x-packbukti-token': authToken,
                },
                body: returRequestBody,
              });
              const data = await res.json().catch(() => null);
              return { res, data };
            };

            let { res, data } = await sendReturPost(activeToken);
            if (!res.ok && isSessionExpiredHttpError(res.status, data?.message)) {
              const refreshedToken = await requestInlineReauth(
                'Sesi login Anda berakhir sebelum unggahan retur selesai. Masukkan PIN 6 digit untuk menyelesaikan sinkronisasi.'
              );
              if (refreshedToken) {
                ({ res, data } = await sendReturPost(refreshedToken));
              }
            }

            if (res.ok && data?.status === 'ok' && data.returRecord) {
              const serverSaved = data.returRecord as ReturRecord;
              const serverList = Array.isArray(data.returs)
                ? (data.returs as ReturRecord[])
                : null;
              setReturRecords((prev) => {
                const base = serverList
                  ? serverList
                  : upsertReturRecord(prev, serverSaved);
                // Pertahankan retur lain yang masih uploading & sisipkan preview lokal video
                const otherUploading = prev.filter(
                  (it) => it.uploadStatus === 'uploading' && it.id !== recordId && it.id !== serverSaved.id
                );
                let combined = base.map((item) =>
                  (item.id === serverSaved.id || item.id === recordId) && localVideoUrl
                    ? { ...item, localVideoUrl, uploadStatus: 'synced' as const }
                    : item
                );
                for (const up of otherUploading) {
                  if (!combined.some((c) => c.id === up.id)) {
                    combined = [up, ...combined];
                  }
                }
                saveReturRecords(combined);
                return combined;
              });
            } else {
              updateOptimisticProgress({
                uploadStatus: 'failed',
                uploadProgressPct: undefined,
              });
            }
          } catch {
            updateOptimisticProgress({
              uploadStatus: 'failed',
              uploadProgressPct: undefined,
            });
          }
        })();

        return { ok: true, record: optimisticRec };
      }

      // Fallback penyimpanan lokal jika sedang offline
      const wib = getWibDateTimeParts(new Date());
      const offlineRec: ReturRecord = {
        id: recordId,
        nomorOrder: payload.nomorOrder,
        nomorResi: payload.nomorResi,
        scannedCode: payload.scannedCode,
        sumber: detectOrderSource(payload.nomorOrder, payload.nomorResi),
        kondisi: payload.kondisi,
        catatan: payload.catatan,
        photos: [
          ...payload.retainedPhotos,
          ...payload.newPhotos.map((p) => ({
            id: p.id,
            fileName: p.fileName,
            url: '',
            localDataUrl: p.dataUrl,
            capturedAt: `${wib.tanggalDDMMYYYY} ${wib.jamMenit}`,
            stage: p.stage,
          })),
        ],
        videoUrl: '',
        videoFileName: payload.videoFileName,
        videoDurationSeconds: payload.videoDurationSeconds,
        localVideoUrl,
        namaPetugas: currentPetugas,
        perangkat: currentPerangkat,
        tanggalRetur: wib.tanggalDDMMYYYY,
        jamRetur: wib.jamMenit,
        timestampMs: Date.now(),
        uploadStatus: 'pending',
      };
      setReturRecords((prev) => {
        const next = upsertReturRecord(prev, offlineRec);
        saveReturRecords(next);
        return next;
      });
      return { ok: true, record: offlineRec };
    },
    [
      activePackerName,
      settings.packerName,
      settings.deviceName,
      sessionToken,
      returRecords,
      requestInlineReauth,
    ]
  );

  const handleDeleteReturPhoto = useCallback(
    async (returId: string, photoId: string): Promise<void> => {
      setReturRecords((prev) => {
        const next = prev.map((r) =>
          r.id === returId
            ? { ...r, photos: (r.photos || []).filter((p) => p.id !== photoId) }
            : r
        );
        saveReturRecords(next);
        return next;
      });
      if (!sessionToken) return;
      try {
        const res = await fetch(
          `/api/returs/${encodeURIComponent(returId)}/photo/${encodeURIComponent(photoId)}`,
          {
            method: 'DELETE',
            headers: {
              Authorization: `Bearer ${sessionToken}`,
            },
          }
        );
        const data = await res.json().catch(() => null);
        if (res.ok && data?.status === 'ok' && Array.isArray(data.returs)) {
          setReturRecords(data.returs as ReturRecord[]);
          saveReturRecords(data.returs as ReturRecord[]);
        }
      } catch {
        // ignore network error
      }
    },
    [sessionToken]
  );

  // JIKA BELUM LOGIN PACKER (Nama + PIN 6 Digit): Tampilkan Layar Login (Pendaftaran hanya oleh Admin)
  if (!activeSession || !activePackerName) {
    return (
      <PackerSelectScreen
        packerNames={packerNamesList}
        isLoadingPackers={isLoadingPackers}
        onRefreshPackers={fetchPackerListFromServer}
        onVerifyPinLogin={handleVerifyPinLogin}
        configuredScriptUrl={configuredScriptUrl}
        theme={theme}
        onToggleTheme={handleToggleTheme}
      />
    );
  }

  const isScannerLockedViewport =
    activeTab === 'scanner' || activeTab === 'pickup' || activeTab === 'retur';

  const pageTitleMap: Record<ActiveTab, string> = {
    scanner: 'Rekam',
    pickup: 'Pickup',
    retur: 'Retur',
    orders: 'Data',
    setup: 'Pengaturan',
  };

  const navItems: Array<{
    id: 'scanner' | 'pickup' | 'retur' | 'orders';
    label: string;
    icon: typeof Video;
    badge?: number;
  }> = [
    { id: 'scanner', label: 'Rekam', icon: Video },
    { id: 'pickup', label: 'Pickup', icon: PackageCheck },
    { id: 'retur', label: 'Retur', icon: RotateCcw },
    {
      id: 'orders',
      label: 'Data',
      icon: FileSpreadsheet,
      badge: pendingCount > 0 ? pendingCount : undefined,
    },
  ];

  const handleSelectMainTab = (
    tabId: 'scanner' | 'pickup' | 'retur' | 'orders'
  ) => {
    if (isRecordingActive) return;
    setPreviousMainTab(tabId);
    setActiveTab(tabId);
  };

  return (
    <div className="h-dvh w-full max-w-full overflow-hidden flex bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100 selection:bg-orange-500 selection:text-white">
      {/* Sidebar Navigasi Desktop (Fullscreen Responsive) */}
      <aside
        data-testid="desktop-sidebar"
        className="hidden lg:flex w-60 shrink-0 flex-col bg-white dark:bg-neutral-900 border-r border-neutral-200 dark:border-neutral-800 select-none"
      >
        <div className="h-14 px-5 border-b border-neutral-200 dark:border-neutral-800 flex items-center gap-2.5 shrink-0">
          <div className="w-8 h-8 rounded-lg bg-orange-500 flex items-center justify-center text-white font-black text-xs tracking-tight shadow-sm">
            PB
          </div>
          <div className="min-w-0">
            <div className="text-base font-black tracking-tight text-neutral-900 dark:text-neutral-100 leading-none">
              PackBukti
            </div>
            <div className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 truncate mt-0.5">
              Stasiun Gudang
            </div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1.5" aria-label="Navigasi utama">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const isDisabled = isRecordingActive && !isActive;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`sidebar-tab-${item.id}`}
                onClick={() => handleSelectMainTab(item.id)}
                disabled={isDisabled}
                className={`w-full h-11 px-3.5 rounded-xl flex items-center justify-between gap-2.5 text-sm font-bold transition-colors ${
                  isDisabled
                    ? 'opacity-40 cursor-not-allowed text-neutral-400 dark:text-neutral-600'
                    : isActive
                    ? 'bg-orange-500 text-white shadow-sm cursor-pointer'
                    : 'text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="w-5 h-5 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-black leading-none ${
                      isActive
                        ? 'bg-white text-orange-600'
                        : 'bg-orange-500 text-white'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-neutral-200 dark:border-neutral-800">
          <div className="rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 px-3 py-2.5 flex items-center gap-2.5">
            <Smartphone className="w-4 h-4 text-neutral-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                Perangkat
              </div>
              <div className="text-xs font-bold text-neutral-800 dark:text-neutral-200 truncate">
                {String(settings.deviceName || '').trim() || 'Belum dipilih'}
              </div>
            </div>
          </div>
        </div>
      </aside>

      {/* Kolom Konten Utama Full-Viewport */}
      <div className="flex-1 min-w-0 flex flex-col h-dvh overflow-hidden">
        {/* Header Bersama (Sembunyi otomatis saat overlay rekaman fullscreen z-50 aktif) */}
        <AppHeader
          packerName={activePackerName}
          packerRole={activePackerRole}
          profilePhotoUrl={activeSession.fotoProfilDataUrl || ''}
          isAdmin={isAdmin}
          pageTitle={pageTitleMap[activeTab]}
          hideBrandOnDesktop={true}
          connectionStatus={connectionStatus}
          pendingSyncCount={pendingSyncCount}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onOpenSettings={
            isAdmin
              ? () => {
                  if (activeTab !== 'setup') {
                    setPreviousMainTab(activeTab);
                  }
                  setActiveTab('setup');
                }
              : undefined
          }
          onLogout={handleLogoutPacker}
          onUploadProfilePhoto={handleUpdateProfilePhoto}
          onBeforeOpenPhotoPicker={() => photoPickerHooksRef.current?.before()}
          onAfterClosePhotoPicker={() => photoPickerHooksRef.current?.after()}
        />

        {/* Area Halaman Aktif (hormati safe-area kiri/kanan pada iPhone landscape agar tidak terpotong) */}
        <main
          className={`flex-1 min-h-0 w-full max-w-full ${
            isScannerLockedViewport
              ? 'flex flex-col overflow-hidden pl-[max(0.75rem,env(safe-area-inset-left,0px))] pr-[max(0.75rem,env(safe-area-inset-right,0px))] sm:pl-[max(1.25rem,env(safe-area-inset-left,0px))] sm:pr-[max(1.25rem,env(safe-area-inset-right,0px))] lg:px-6 pt-2.5 pb-[calc(3.5rem+env(safe-area-inset-bottom,0px))] lg:py-4'
              : 'overflow-y-auto pl-[max(0.75rem,env(safe-area-inset-left,0px))] pr-[max(0.75rem,env(safe-area-inset-right,0px))] sm:pl-[max(1.25rem,env(safe-area-inset-left,0px))] sm:pr-[max(1.25rem,env(safe-area-inset-right,0px))] lg:px-6 py-4 pb-[calc(4.75rem+env(safe-area-inset-bottom,0px))] lg:pb-8'
          }`}
        >
          {isAdmin &&
            gasSchemaStatus?.checked &&
            gasSchemaStatus.outdated &&
            !gasSchemaWarningDismissed &&
            activeTab !== 'setup' &&
            !isRecordingActive && (
              <div
                data-testid="admin-outdated-gas-alert"
                className="mb-3 shrink-0 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-400/70 dark:border-amber-500/50 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-xs"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div className="min-w-0 text-xs leading-snug text-amber-950 dark:text-amber-100">
                    <span className="font-bold">
                      Google Sheet masih memakai Apps Script versi lama
                    </span>{' '}
                    <span className="text-amber-800 dark:text-amber-200/90">
                      — kolom Product, Ceklis Produk, tab Data Pickup &amp; Data
                      Retur belum aktif. Salin kode baru lalu pilih Deploy ›
                      Manage deployments › Edit › New version.
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                  <button
                    type="button"
                    data-testid="admin-open-gas-code-btn"
                    onClick={() => {
                      setPreviousMainTab(activeTab);
                      setSettingsSubPageReq({
                        page: 'gas_code',
                        key: Date.now(),
                      });
                      setActiveTab('setup');
                    }}
                    className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-bold whitespace-nowrap cursor-pointer"
                  >
                    Buka Kode Apps Script
                  </button>
                  <button
                    type="button"
                    aria-label="Tutup peringatan"
                    onClick={() => setGasSchemaWarningDismissed(true)}
                    className="p-1.5 rounded-lg text-amber-700 dark:text-amber-300 hover:bg-amber-200/60 dark:hover:bg-amber-900/60 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

          {activeTab === 'scanner' && (
            <ScannerRecorderView
              activePackerName={activePackerName}
              activePackerRole={activePackerRole}
              sessionToken={sessionToken}
              settings={settings}
              orderRows={orderRows}
              polaRows={polaRows}
              onRefreshOrderRows={refreshOrderRowsSilently}
              onSessionInvalid={() =>
                triggerNonBlockingSessionReauth(
                  'Sesi login Anda perlu dikonfirmasi ulang agar pembacaan produk label berjalan normal.'
                )
              }
              recordings={recordings}
              onRecordingStarted={handleRecordingStarted}
              onProductVerificationSync={handleProductVerificationSync}
              onRecordingFinished={handleRecordingFinished}
              onRecordingCancelled={handleRecordingCancelled}
              onUpdateManualRecord={handleUpdateManualRecord}
              onSwapRecordingType={handleSwapRecordingType}
              onRecordingStateChange={setIsRecordingActive}
              isTourActive={showOnboarding}
              realtimeHighlightedKeys={realtimeHighlightedKeys}
              onRegisterPhotoPickerHooks={(hooks) => {
                photoPickerHooksRef.current = hooks;
              }}
              onOpenHistory={() => {
                setPreviousMainTab('orders');
                setActiveTab('orders');
              }}
              onRetryPendingUploads={() => void runUploadQueueWorker(true)}
            />
          )}

          {activeTab === 'pickup' && (
            <PickupView
              activePackerName={activePackerName}
              activePackerRole={activePackerRole}
              sessionToken={sessionToken}
              settings={settings}
              polaRows={polaRows}
              pickupRecords={pickupRecords}
              onPickupScan={handlePickupScan}
              onCompleteInstantPickup={handleCompleteInstantPickup}
              onRecordingStateChange={setIsRecordingActive}
              isTourActive={showOnboarding}
              realtimeHighlightedPickupIds={realtimeHighlightedPickupIds}
              onRegisterPhotoPickerHooks={(hooks) => {
                photoPickerHooksRef.current = hooks;
              }}
              onRefreshPickups={refreshPickupsSilently}
            />
          )}

          {activeTab === 'retur' && (
            <ReturView
              activePackerName={activePackerName}
              settings={settings}
              orderRows={orderRows}
              polaRows={polaRows}
              returRecords={returRecords}
              onSaveRetur={handleSaveRetur}
              onDeleteReturPhoto={handleDeleteReturPhoto}
              onRefreshReturs={refreshRetursSilently}
              onRecordingStateChange={setIsRecordingActive}
              initialInspectReturId={inspectReturId}
              onClearInitialInspect={() => setInspectReturId(null)}
            />
          )}

          {activeTab === 'orders' && (
            <DataOrderView
              orderRows={orderRows}
              pickupRecords={pickupRecords}
              returRecords={returRecords}
              packerNamesList={packerNamesList}
              activePackerName={activePackerName}
              activePackerRole={activePackerRole}
              onRefreshData={handleRefreshDataView}
              realtimeHighlightedKeys={realtimeHighlightedKeys}
              pendingRecordings={pendingRecordings}
              isUploadingQueue={isUploadingQueue}
              onRetryPendingUploads={() => void runUploadQueueWorker(true)}
              onClassifyPendingRecord={handleUpdateManualRecord}
              onOpenReturDetail={(returId) => {
                setInspectReturId(returId);
                setPreviousMainTab('retur');
                setActiveTab('retur');
              }}
            />
          )}

          {isAdmin && activeTab === 'setup' && (
            <SetupGuideAndGASView
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              activePackerName={activePackerName}
              activePackerRole={activePackerRole}
              profilePhotoUrl={activeSession.fotoProfilDataUrl || ''}
              onBackToApp={() => setActiveTab(previousMainTab)}
              sessionToken={sessionToken}
              onSessionInvalid={() =>
                triggerNonBlockingSessionReauth(
                  'Sesi login Anda perlu dikonfirmasi ulang agar Pengaturan & koneksi POS Pancake termuat.'
                )
              }
              packerNamesList={packerNamesList}
              onRefreshPackerList={fetchPackerListFromServer}
              devicesList={devicesList}
              onRefreshDevices={refreshDevicesSilently}
              onSyncDevicesList={syncIncomingDevicesList}
              onRefreshOrderRows={refreshOrderRowsSilently}
              orderRowsCount={orderRows.length}
              onSyncLogKejadian={syncLogKejadianList}
              rolesRealtimeTick={rolesRealtimeTick}
              googleSheetInfo={googleSheetInfo}
              onGoogleSheetInfoChange={setGoogleSheetInfo}
              gasSchemaStatus={gasSchemaStatus}
              onGasSchemaStatusChange={setGasSchemaStatus}
              requestedSubPage={settingsSubPageReq}
            />
          )}
        </main>
      </div>

      {/* Menu Bawah Mobile 4 Tab: Rekam | Pickup | Retur | Data (Tampil di < lg, sembunyi saat merekam fullscreen) */}
      {!isRecordingActive && (
        <nav
          data-testid="bottom-nav-bar"
          className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-neutral-900/95 backdrop-blur border-t border-neutral-200 dark:border-neutral-800 pl-[max(0.375rem,env(safe-area-inset-left,0px))] pr-[max(0.375rem,env(safe-area-inset-right,0px))] pb-[env(safe-area-inset-bottom,0px)] select-none"
        >
          <div className="max-w-lg mx-auto h-14 grid grid-cols-4 gap-1 items-center">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`nav-tab-${item.id}`}
                  onClick={() => handleSelectMainTab(item.id)}
                  className={`relative h-10 px-1.5 sm:px-2.5 rounded-xl flex flex-row items-center justify-center gap-1 sm:gap-1.5 text-[12px] sm:text-[13px] font-bold whitespace-nowrap transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-orange-500 text-white shadow-sm'
                      : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800/70'
                  }`}
                >
                  <Icon className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
                  <span className="leading-none whitespace-nowrap">
                    {item.label}
                  </span>
                  {item.badge !== undefined && (
                    <span
                      className={`ml-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-black leading-none ${
                        isActive
                          ? 'bg-white text-orange-600'
                          : 'bg-orange-500 text-white'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* Indikator Upload Latar Belakang */}
      {isUploadingQueue && !isRecordingActive && (
        <div className="fixed bottom-16 lg:bottom-4 right-3 z-40 bg-white dark:bg-neutral-900 border border-orange-500/50 text-orange-600 dark:text-orange-400 px-3 py-1.5 rounded-full text-[11px] font-bold flex items-center gap-1.5 shadow-lg">
          <CloudUpload className="w-3.5 h-3.5 animate-bounce" />
          <span>Menyinkronkan video...</span>
        </div>
      )}

      {/* Tur Interaktif Spotlight (Hanya Pertama Kali Login untuk Username Baru) */}
      {showOnboarding && activePackerName && !isRecordingActive && (
        <SpotlightTour
          onRequestTab={handleTourRequestTab}
          onComplete={handleCompleteOnboarding}
        />
      )}

      {/* Modal Konfirmasi Ulang PIN Tanpa Menghapus Draf Foto/Video di Layar */}
      <SessionReauthModal
        visible={Boolean(sessionReauthPrompt?.visible)}
        packerName={activePackerName}
        packerNames={packerNamesList}
        reasonMessage={sessionReauthPrompt?.reason}
        allowAccountSwitch={!isRecordingActive}
        onVerifyPin={(nama, pin) =>
          handleVerifyPinLogin(nama, pin, { preserveActiveTab: true })
        }
        onSuccess={() => {
          setSessionReauthPrompt(null);
          resolveAllReauthWaiters(activeTokenRef.current || null);
        }}
        onCancel={() => {
          setSessionReauthPrompt(null);
          resolveAllReauthWaiters(null);
        }}
        onSwitchAccount={() => {
          setSessionReauthPrompt(null);
          resolveAllReauthWaiters(null);
          handleLogoutPacker();
        }}
      />
    </div>
  );
}

export default App;
