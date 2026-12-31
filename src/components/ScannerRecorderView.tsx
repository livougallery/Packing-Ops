// ============================================================================
// [AWAL BAGIAN YANG DIGANTI DI src/components/ScannerRecorderView.tsx]
// Deteksi Otomatis Jenis Nomor (Nomor Order vs Nomor Resi), Pelengkapan Kode Kedua,
// Koreksi "Tukar jenis", dan Jenis Tidak Dikenal di Panel Info:
// 1. DIHAPUS:
//    - Dialog modal "Nomor ... belum ada di Data Packing" ("Nomor ini adalah...").
//    - Kolom ketik "Nomor satunya lagi (opsional)".
// 2. REKAMAN LANGSUNG MULAI TANPA DIALOG:
//    - Nomor yang terbaca langsung tercatat di kolom yang terdeteksi (mis. Nomor Order),
//      dan kolom satunya menampilkan "-".
// 3. SCAN BARCODE KEDUA SELAMA MEREKAM:
//    - Jika jenis kode kedua BERBEDA dari kode pertama (mis. pertama Resi, kedua Order),
//      otomatis melengkapi kolom yang masih kosong tanpa dialog dan rekaman berlanjut.
//    - Jika kode kedua SAMA dengan kode yang sedang direkam -> STOP rekaman.
//    - Jika kode kedua JENISNYA SAMA dengan kolom yang sudah terisi (dan nilainya berbeda),
//      tampilkan peringatan "Sedang merekam [nomor], selesaikan dulu" dan abaikan scan itu.
// 4. KOREKSI JENIS ("Tukar jenis"):
//    - Saat merekam dan pada kartu "Hasil Rekaman Terakhir" (sampai upload selesai),
//      tersedia tombol kecil "Tukar jenis" yang memindahkan nomor ke kolom satunya.
//    - Tombol ini tidak menutupi timer maupun tombol STOP DARURAT.
// 5. JENIS TIDAK DIKENAL:
//    - Rekaman tetap langsung mulai. Di dalam panel info (tidak menutupi timer atau STOP DARURAT),
//      tampil dua tombol pilihan bertumpuk lebar penuh: "Nomor Order" dan "Nomor Resi" tanpa pilihan awal.
//    - Jika dipilih saat merekam, nomor masuk ke kolom yang dipilih.
//    - Jika rekaman dihentikan sebelum dipilih, video tetap diupload dan status tampil
//      "Menunggu jenis nomor" beserta dua tombol pilihan yang sama di "Hasil Rekaman Terakhir".
// ============================================================================

import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  Camera,
  CameraOff,
  StopCircle,
  AlertTriangle,
  Clock,
  Keyboard,
  RefreshCw,
  Play,
  X,
  ScanBarcode,
  Bell,
  Loader2,
  CheckCircle2,
  Check,
  Flashlight,
  FlashlightOff,
} from 'lucide-react';
import {
  AppSettings,
  MatchedOrder,
  OrderRow,
  PolaNomorRow,
  DEFAULT_POLA_NOMOR_ROWS,
  PackerRole,
  RecordingRecord,
  ScanCooldownEntry,
  ScanStartSafetyEvaluation,
  DUPLICATE_SCAN_BANNER_DURATION_MS,
  DUPLICATE_SCAN_SUPPRESS_SECONDS,
  REQUIRED_BARCODE_FORMATS,
  CameraErrorGuidance,
  ConsecutiveReadState,
  evaluateScanStartSafety,
  evaluateSecondScanWhileRecording,
  formatDateStringToDDMMYYYY,
  formatDurationMMSS,
  isWithinScanCooldown,
  isWithinDuplicateScanCooldown,
  hasRequiredNativeBarcodeFormats,
  evaluateConsecutiveBarcodeRead,
  isHighConfidenceShippingBarcode,
  detectNumberTypeByPola,
  classifyCameraStartupError,
  buildTodaysSuccessfulPackagesList,
  getWibDateTimeParts,
  detectOrderSource,
  detectResiCourierInfo,
  getOrderRowStableKey,
  isDirectPlayableVideoUrl,
  getPrimaryRecordingIdentifier,
} from '../utils/packingLogic';
import {
  computeBarcodeScanCropRect,
  pickBestShippingBarcode,
} from '../utils/barcodeScanCrop';
import { playSoundFeedback, unlockAudioContext } from '../utils/sound';
import {
  isIOSDevice,
  isSafariOrIOS,
  isStandalonePwa,
  detectInAppBrowser,
  createSafeMediaRecorder,
  startKeepAwake,
  stopKeepAwake,
  applyContinuousAutofocus,
  getTargetCameraDimensions,
  getTargetVideoBitrate,
  isCameraTorchSupported,
  setCameraTorch,
  triggerHaptic,
} from '../utils/hardware';
import { SourceBadge } from './SourceBadge';
import { PackingQualityCheckModal } from './PackingQualityCheckModal';
import {
  type PackingItemSpec,
  type PackingVerificationResult,
  formatSingleLabelItem,
  formatLabelItemsCompact,
  parseProductListText,
  formatProductChecklistStatus,
  getMatchedLabelItemIndices,
  buildMismatchSignature,
} from '../utils/packingVerification';
import { shouldFallbackToLocalOcr } from '../utils/localLabelOcr';
import {
  isLocalOcrPreferred,
  prewarmLocalOcrWorker,
  readShippingLabelWithLocalOcr,
  rememberLocalOcrMode,
  verifyPackedItemsWithLocalOcr,
} from '../utils/browserLocalOcr';
import {
  type SmartRescanState,
  createInitialSmartRescanState,
  evaluateSmartRescanCameraTick,
  evaluateSmartRescanUsbScan,
  isAnyCodeMatchingActiveLabel,
} from '../utils/smartRescanStop';
import { isSessionExpiredHttpError } from '../utils/sessionHttp';
import { getConfiguredScriptUrl } from '../config';
import {
  buildPancakeAuthHeaders,
  saveStoredSealedPancakeConfig,
} from '../utils/pancakePos';
import {
  createTimestampedRecordingStream,
  formatVideoTimestampWib,
  type TimestampedRecordingPipeline,
} from '../utils/videoTimestampStream';
import type {
  ScanFrameWorkerRequest,
  ScanFrameWorkerResponse,
} from '../workers/barcodeScanner.worker';

interface ScannerRecorderViewProps {
  activePackerName: string;
  activePackerRole: PackerRole;
  sessionToken?: string;
  settings: AppSettings;
  orderRows: OrderRow[];
  polaRows?: PolaNomorRow[];
  onRefreshOrderRows: () => Promise<OrderRow[]>;
  onSessionInvalid?: () => void;
  recordings: RecordingRecord[];
  onRecordingStarted?: (
    matchedOrder: MatchedOrder,
    startedAtDate: Date,
    startedDeviceName: string
  ) => void;
  onProductVerificationSync?: (
    matchedOrder: MatchedOrder,
    productText: string,
    ceklisProduk: string
  ) => void;
  onRecordingFinished: (
    matchedOrder: MatchedOrder,
    durationSeconds: number,
    videoBlob: Blob | null,
    mimeType: string,
    startedAtDate: Date,
    startedDeviceName: string,
    productSummary?: { product: string; ceklisProduk: string }
  ) => Promise<void>;
  onRecordingCancelled: (
    matchedOrder: MatchedOrder,
    cancelledDurationSeconds: number
  ) => void;
  onUpdateManualRecord?: (
    recordId: string,
    nomorOrder: string,
    nomorResi: string
  ) => void;
  onSwapRecordingType?: (recordId: string) => void;
  onRecordingStateChange?: (isRecording: boolean) => void;
  onRegisterPhotoPickerHooks?: (
    hooks: { before: () => void; after: () => void } | null
  ) => void;
  onOpenHistory: () => void;
  onRetryPendingUploads?: () => void;
  isTourActive?: boolean;
  realtimeHighlightedKeys?: string[];
}

export const ScannerRecorderView: React.FC<ScannerRecorderViewProps> = ({
  activePackerName,
  activePackerRole,
  sessionToken = '',
  settings,
  orderRows,
  polaRows = DEFAULT_POLA_NOMOR_ROWS,
  onRefreshOrderRows,
  onSessionInvalid,
  recordings,
  onRecordingStarted,
  onProductVerificationSync,
  onRecordingFinished,
  onRecordingCancelled,
  onUpdateManualRecord,
  onSwapRecordingType,
  onRecordingStateChange,
  onRegisterPhotoPickerHooks,
  onOpenHistory,
  onRetryPendingUploads,
  isTourActive = false,
  realtimeHighlightedKeys = [],
}) => {
  const [isRecording, setIsRecording] = useState(false);
  const [activeOrder, setActiveOrder] = useState<MatchedOrder | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [durationReminderText, setDurationReminderText] = useState<string | null>(
    null
  );
  const durationReminderTimerRef = useRef<number | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchEnabled, setTorchEnabled] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraErrorGuidance, setCameraErrorGuidance] =
    useState<CameraErrorGuidance | null>(null);
  const [cameraRetryCounter, setCameraRetryCounter] = useState(0);
  const [scannerEngine, setScannerEngine] = useState<
    'init' | 'native' | 'worker-wasm' | 'worker-js'
  >('init');

  // Visual Flash & Toast Overlay (ringkas di dalam kotak kamera agar tidak menggeser tinggi layout)
  const [flashColor, setFlashColor] = useState<
    'none' | 'green' | 'red' | 'amber'
  >('none');
  const [cameraToast, setCameraToast] = useState<{
    type: 'info' | 'warning' | 'success';
    text: string;
  } | null>(null);
  const cameraToastTimerRef = useRef<number | null>(null);

  // State Mode Rekam:
  // 'idle' = tampilan awal (tanpa kotak kamera, hanya tombol Scan Mulai & Input Manual)
  // 'manual' = input nomor order/resi manual
  // 'scan' = kamera fullscreen aktif siap scan barcode Order/Resi
  // 'countdown' = kamera fullscreen + hitung mundur 5..1 sebelum rekam manual
  const [cameraBoxMode, setCameraBoxMode] = useState<
    'idle' | 'scan' | 'manual' | 'countdown'
  >('idle');
  const cameraBoxModeRef = useRef<'idle' | 'scan' | 'manual' | 'countdown'>('idle');
  const [manualBarcodeInput, setManualBarcodeInput] = useState('');
  const [manualError, setManualError] = useState('');
  const [countdownSeconds, setCountdownSeconds] = useState(5);
  const [countdownCode, setCountdownCode] = useState('');
  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const countdownIntervalRef = useRef<number | null>(null);
  const pendingCountdownOrderRef = useRef<MatchedOrder | null>(null);

  // Dialog Konfirmasi Batalkan Rekaman ("Batalkan rekaman order [nomor]?")
  const [showCancelConfirmDialog, setShowCancelConfirmDialog] = useState(false);

  // Dialog Peringatan Kuning saat Scan Mulai (khusus 1 Resi untuk beberapa Order)
  const [pendingWarningDialog, setPendingWarningDialog] =
    useState<ScanStartSafetyEvaluation | null>(null);

  // [AWAL BAGIAN YANG DIGANTI DI ScannerRecorderView.tsx: State & Ref Banner Peringatan Scan Ganda Otomatis Hilang (~4 Detik) & Redam 10 Detik]
  const [duplicateScanBanner, setDuplicateScanBanner] = useState<{
    key: number;
    nomorOrder: string;
    nomorResi: string;
    namaPacker: string;
    tanggalPacking: string;
    jamPacking?: string;
    startedAtMs: number;
    durationMs: number;
  } | null>(null);
  const [duplicateBannerRemainingPct, setDuplicateBannerRemainingPct] =
    useState<number>(100);
  const duplicateBannerTimerRef = useRef<number | null>(null);
  const duplicateBannerTickRef = useRef<number | null>(null);
  const duplicateScanCooldownMapRef = useRef<Record<string, number>>({});
  // [AKHIR BAGIAN YANG DIGANTI DI ScannerRecorderView.tsx: State & Ref Banner Peringatan Scan Ganda Otomatis Hilang (~4 Detik) & Redam 10 Detik]

  // Modal Pemutar Video Hasil Rekaman
  const [playbackTarget, setPlaybackTarget] = useState<{
    label: string;
    videoUrl: string;
  } | null>(null);
  const [playbackVideoDims, setPlaybackVideoDims] = useState<{
    width: number;
    height: number;
  } | null>(null);

  const [isCameraPausedForPhotoPicker, setIsCameraPausedForPhotoPicker] =
    useState(false);

  // =========================================================================
  // DETEKSI KESESUAIAN PRODUK, WARNA & JUMLAH (PCS) — LABEL VS BARANG PACKING
  // =========================================================================
  const [qcModalOpen, setQcModalOpen] = useState(false);
  const qcModalOpenRef = useRef(false);
  const [qcLabelItems, setQcLabelItems] = useState<PackingItemSpec[]>([]);
  const qcLabelItemsRef = useRef<PackingItemSpec[]>([]);
  const [qcResult, setQcResult] = useState<PackingVerificationResult | null>(
    null
  );
  const [verifiedProductIndices, setVerifiedProductIndices] = useState<number[]>(
    []
  );
  const verifiedProductIndicesRef = useRef<number[]>([]);
  const qcResultRef = useRef<PackingVerificationResult | null>(null);
  const [qcMismatchBannerDismissed, setQcMismatchBannerDismissed] =
    useState(false);
  const [isReadingLabelLive, setIsReadingLabelLive] = useState(false);
  const isReadingLabelLiveRef = useRef(false);
  const [isCheckingItemsLive, setIsCheckingItemsLive] = useState(false);
  const isCheckingItemsLiveRef = useRef(false);
  const [qcLiveStatusNote, setQcLiveStatusNote] = useState<string | null>(null);
  const [qcAiErrorMessage, setQcAiErrorMessage] = useState<string | null>(null);
  const [isUsingLocalOcrMode, setIsUsingLocalOcrMode] = useState(false);
  const [showMismatchStopConfirm, setShowMismatchStopConfirm] = useState(false);
  const qcCaptureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const firstCandidateFrameRef = useRef<string | null>(null);
  const initialScanFrameRef = useRef<string | null>(null);
  const followUpScanFrameRef = useRef<string | null>(null);
  const lastAlertSignatureRef = useRef<string>('');
  const hasPlayedMatchChimeRef = useRef<boolean>(false);
  const labelRetryTimersRef = useRef<number[]>([]);
  const lastSyncedProductSigRef = useRef<string>('');
  const aiServiceUnavailableRef = useRef<boolean>(false);
  const aiRateLimitUntilMsRef = useRef<number>(0);
  const localOcrModeUntilMsRef = useRef<number>(0);
  const isProcessingStartScanRef = useRef<boolean>(false);
  const lastBgOrderRefreshMsRef = useRef<number>(0);

  // State & ref untuk "Scan Ulang Pintar" (label aman tampil penuh di awal, tahan 2 detik saat selesai)
  const smartRescanRef = useRef<SmartRescanState | null>(null);
  const stopByScanEnabledRef = useRef<boolean>(settings.stopByScanEnabled !== false);
  const [smartRescanUi, setSmartRescanUi] = useState<{
    phase: 'initial_show' | 'armed' | 'holding';
    holdRemainingSeconds: number | null;
    holdProgressPct: number;
  } | null>(null);

  useEffect(() => {
    stopByScanEnabledRef.current = settings.stopByScanEnabled !== false;
  }, [settings.stopByScanEnabled]);

  const updateQcLabelItemsSync = useCallback((items: PackingItemSpec[]) => {
    qcLabelItemsRef.current = items;
    setQcLabelItems(items);
  }, []);

  useEffect(() => {
    qcModalOpenRef.current = qcModalOpen;
  }, [qcModalOpen]);

  useEffect(() => {
    qcLabelItemsRef.current = qcLabelItems;
    setVerifiedProductIndices((prev) =>
      qcLabelItems.length === 0 ? [] : prev.filter((idx) => idx < qcLabelItems.length)
    );
  }, [qcLabelItems]);

  useEffect(() => {
    verifiedProductIndicesRef.current = verifiedProductIndices;
  }, [verifiedProductIndices]);

  useEffect(() => {
    qcResultRef.current = qcResult;
    if (!qcResult) return;
    const newlyMatched = getMatchedLabelItemIndices(
      qcLabelItemsRef.current,
      qcResult
    );
    if (newlyMatched.length > 0) {
      setVerifiedProductIndices((prev) => {
        const merged = new Set(prev);
        newlyMatched.forEach((idx) => merged.add(idx));
        return merged.size === prev.length ? prev : Array.from(merged);
      });
    }
  }, [qcResult]);

  useEffect(() => {
    isReadingLabelLiveRef.current = isReadingLabelLive;
  }, [isReadingLabelLive]);

  useEffect(() => {
    isCheckingItemsLiveRef.current = isCheckingItemsLive;
  }, [isCheckingItemsLive]);

  const isPhotoPickerOpenRef = useRef<boolean>(false);

  // Refs for MediaStream, MediaRecorder, Barcode Scanner & Cooldown
  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordingStartDateRef = useRef<Date>(new Date());
  const recordingStartDeviceNameRef = useRef<string>('');
  const timerIntervalRef = useRef<number | null>(null);
  const elapsedSecondsRef = useRef<number>(0);

  // Canvas & frame loop jika browser memerlukan fallback canvas landscape
  const rotationCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rotationTimerRef = useRef<number | null>(null);
  const rotatedCanvasStreamRef = useRef<MediaStream | null>(null);
  const recorderMimeTypeRef = useRef<string>('');

  // Web Worker & canvas ekstraksi frame penuh untuk scanner lintas browser (Safari iPhone & PWA)
  const scanWorkerRef = useRef<Worker | null>(null);
  const scanWorkerBusyRef = useRef<boolean>(false);
  const scanWorkerBusySinceRef = useRef<number>(0);
  const scanCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const consecutiveReadRef = useRef<ConsecutiveReadState | null>(null);

  const lastScanRef = useRef<ScanCooldownEntry | null>(null);
  const isRecordingRef = useRef<boolean>(false);
  const activeOrderRef = useRef<MatchedOrder | null>(null);
  const pendingWarningDialogRef = useRef<ScanStartSafetyEvaluation | null>(
    null
  );

  // Sync refs with state
  useEffect(() => {
    isRecordingRef.current = isRecording;
    if (onRecordingStateChange) {
      onRecordingStateChange(isRecording);
    }
  }, [isRecording, onRecordingStateChange]);

  const pauseCameraForPhotoPicker = useCallback(() => {
    isPhotoPickerOpenRef.current = true;
    setIsCameraPausedForPhotoPicker(true);
    try {
      if (videoPreviewRef.current && !videoPreviewRef.current.paused) {
        videoPreviewRef.current.pause();
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getVideoTracks().forEach((track) => {
          track.enabled = false;
        });
      }
    } catch {
      // ignore
    }
  }, []);

  const resumeCameraAfterPhotoPicker = useCallback(() => {
    if (!isPhotoPickerOpenRef.current) return;
    isPhotoPickerOpenRef.current = false;
    setIsCameraPausedForPhotoPicker(false);
    try {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getVideoTracks().forEach((track) => {
          track.enabled = true;
        });
      }
      if (videoPreviewRef.current && videoPreviewRef.current.paused) {
        videoPreviewRef.current.play().catch(() => {});
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    activeOrderRef.current = activeOrder;
  }, [activeOrder]);

  useEffect(() => {
    pendingWarningDialogRef.current = pendingWarningDialog;
  }, [pendingWarningDialog]);

  // Bunyi scan SELALU aktif secara default jika perangkat mendukung (tanpa tombol untuk mematikannya)
  const isSoundActive = true;

  useEffect(() => {
    cameraBoxModeRef.current = cameraBoxMode;
  }, [cameraBoxMode]);

  const showCameraToast = useCallback(
    (type: 'info' | 'warning' | 'success', text: string, durationMs = 3200) => {
      if (cameraToastTimerRef.current !== null) {
        window.clearTimeout(cameraToastTimerRef.current);
      }
      setCameraToast({ type, text });
      cameraToastTimerRef.current = window.setTimeout(() => {
        setCameraToast(null);
        cameraToastTimerRef.current = null;
      }, durationMs);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (cameraToastTimerRef.current !== null) {
        window.clearTimeout(cameraToastTimerRef.current);
      }
      if (countdownIntervalRef.current !== null) {
        window.clearInterval(countdownIntervalRef.current);
      }
    };
  }, []);

  const triggerFlash = useCallback((color: 'green' | 'red' | 'amber') => {
    setFlashColor(color);
    window.setTimeout(() => {
      setFlashColor('none');
    }, 650);
  }, []);

  // [AWAL BAGIAN YANG DIGANTI DI ScannerRecorderView.tsx: Fungsi Kontrol Banner Peringatan Scan Ganda (~4 Detik)]
  const clearDuplicateScanBanner = useCallback(() => {
    if (duplicateBannerTimerRef.current !== null) {
      window.clearTimeout(duplicateBannerTimerRef.current);
      duplicateBannerTimerRef.current = null;
    }
    if (duplicateBannerTickRef.current !== null) {
      window.clearInterval(duplicateBannerTickRef.current);
      duplicateBannerTickRef.current = null;
    }
    setDuplicateScanBanner(null);
    setDuplicateBannerRemainingPct(0);
  }, []);

  const showDuplicateScanBanner = useCallback(
    (info: {
      nomorOrder: string;
      nomorResi: string;
      namaPacker: string;
      tanggalPacking: string;
      jamPacking?: string;
    }) => {
      if (duplicateBannerTimerRef.current !== null) {
        window.clearTimeout(duplicateBannerTimerRef.current);
        duplicateBannerTimerRef.current = null;
      }
      if (duplicateBannerTickRef.current !== null) {
        window.clearInterval(duplicateBannerTickRef.current);
        duplicateBannerTickRef.current = null;
      }

      const startedAtMs = Date.now();
      const durationMs = DUPLICATE_SCAN_BANNER_DURATION_MS;

      setDuplicateBannerRemainingPct(100);
      setDuplicateScanBanner({
        key: startedAtMs,
        nomorOrder: info.nomorOrder || '-',
        nomorResi: info.nomorResi || '-',
        namaPacker: info.namaPacker || '-',
        tanggalPacking: info.tanggalPacking || '-',
        jamPacking: info.jamPacking || '',
        startedAtMs,
        durationMs,
      });

      duplicateBannerTickRef.current = window.setInterval(() => {
        const elapsed = Date.now() - startedAtMs;
        const pct = Math.max(
          0,
          Math.min(100, ((durationMs - elapsed) / durationMs) * 100)
        );
        setDuplicateBannerRemainingPct(pct);
      }, 60);

      duplicateBannerTimerRef.current = window.setTimeout(() => {
        if (duplicateBannerTickRef.current !== null) {
          window.clearInterval(duplicateBannerTickRef.current);
          duplicateBannerTickRef.current = null;
        }
        duplicateBannerTimerRef.current = null;
        setDuplicateScanBanner(null);
        setDuplicateBannerRemainingPct(0);
      }, durationMs);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (duplicateBannerTimerRef.current !== null) {
        window.clearTimeout(duplicateBannerTimerRef.current);
      }
      if (duplicateBannerTickRef.current !== null) {
        window.clearInterval(duplicateBannerTickRef.current);
      }
    };
  }, []);
  // [AKHIR BAGIAN YANG DIGANTI DI ScannerRecorderView.tsx: Fungsi Kontrol Banner Peringatan Scan Ganda (~4 Detik)]

  const stopRotatedCanvasPipeline = useCallback(() => {
    if (rotationTimerRef.current !== null) {
      window.clearInterval(rotationTimerRef.current);
      rotationTimerRef.current = null;
    }
    if (rotatedCanvasStreamRef.current) {
      rotatedCanvasStreamRef.current.getTracks().forEach((t) => t.stop());
      rotatedCanvasStreamRef.current = null;
    }
    if (timestampPipelineRef.current) {
      timestampPipelineRef.current.stop();
      timestampPipelineRef.current = null;
    }
  }, []);

  const timestampPipelineRef = useRef<TimestampedRecordingPipeline | null>(null);
  const [liveWibClock, setLiveWibClock] = useState<string>(() =>
    formatVideoTimestampWib(new Date())
  );

  useEffect(() => {
    if (!isRecording) return;
    setLiveWibClock(formatVideoTimestampWib(new Date()));
    const id = window.setInterval(() => {
      setLiveWibClock(formatVideoTimestampWib(new Date()));
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRecording]);

  /**
   * Merekam stream HQ dengan timestamp WIB hidup (DD/MM/YYYY HH:mm:ss WIB)
   * + nomor order/resi & nama packer yang dibakar permanen ke dalam file video,
   * tanpa memotong/crop orientasi kamera asli.
   */
  const prepareLandscapeRecordingStream = useCallback(
    (sourceStream: MediaStream): MediaStream => {
      stopRotatedCanvasPipeline();
      const handle = createTimestampedRecordingStream({
        sourceStream,
        videoEl: videoPreviewRef.current,
        modeLabel: 'PACKING',
        getIdentifier: () =>
          activeOrderRef.current?.nomorOrder ||
          activeOrderRef.current?.nomorResi ||
          activeOrderRef.current?.scannedCode ||
          '',
        officerName: activePackerName,
        deviceName: settings.deviceName,
      });
      timestampPipelineRef.current = handle;
      return handle.stream;
    },
    [stopRotatedCanvasPipeline, activePackerName, settings.deviceName]
  );

  /**
   * Hentikan perekaman dan SIMPAN hasil video ke antrean upload & Data Packing
   */
  const finishRecordingAndSave = useCallback(
    async (reason: 'barcode_stop' | 'manual_stop' | 'timeout') => {
      if (!isRecordingRef.current) return;

      const currentOrder = activeOrderRef.current;
      const finalDuration = Math.max(1, elapsedSecondsRef.current);
      const startedDate = recordingStartDateRef.current;
      const startedDeviceName = recordingStartDeviceNameRef.current;

      if (timerIntervalRef.current) {
        window.clearInterval(timerIntervalRef.current);
        timerIntervalRef.current = null;
      }

      isRecordingRef.current = false;
      setIsRecording(false);
      setShowCancelConfirmDialog(false);
      setShowMismatchStopConfirm(false);

      if (reason === 'timeout') {
        playSoundFeedback('warning', isSoundActive);
        triggerFlash('amber');
        showCameraToast(
          'warning',
          `Batas ${settings.maxDurationMinutes} menit tercapai. Video disimpan.`
        );
      } else {
        playSoundFeedback('stop', isSoundActive);
        triggerFlash('red');
      }

      const recorder = mediaRecorderRef.current;
      let finalBlob: Blob | null = null;
      const defaultFallbackMime =
        recorderMimeTypeRef.current ||
        (isSafariOrIOS() ? 'video/mp4' : 'video/webm');
      let finalMime = defaultFallbackMime;

      if (recorder && recorder.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          recorder.onstop = () => {
            finalMime = recorder.mimeType || defaultFallbackMime;
            if (recordedChunksRef.current.length > 0) {
              finalBlob = new Blob(recordedChunksRef.current, {
                type: finalMime,
              });
            }
            resolve();
          };
          try {
            recorder.stop();
          } catch {
            resolve();
          }
        });
      }

      stopRotatedCanvasPipeline();

      // Ambil status terbaru dari activeOrderRef (termasuk jika packer sudah memilih/menukar jenis nomor saat merekam)
      const latestActiveOrder = activeOrderRef.current || currentOrder;
      const finalProductText = formatLabelItemsCompact(qcLabelItemsRef.current);
      const finalCeklisProduk = formatProductChecklistStatus(
        qcLabelItemsRef.current,
        verifiedProductIndicesRef.current,
        qcResultRef.current
      );
      labelRetryTimersRef.current.forEach((id) => window.clearTimeout(id));
      labelRetryTimersRef.current = [];
      setActiveOrder(null);
      activeOrderRef.current = null;
      smartRescanRef.current = null;
      setSmartRescanUi(null);
      elapsedSecondsRef.current = 0;
      setElapsedSeconds(0);
      setCameraBoxMode('idle');

      if (latestActiveOrder) {
        // Pastikan jeda 3 detik setelah scan stop tetap melindungi nomor yang baru saja dihentikan
        const stopTs = Date.now();
        if (!lastScanRef.current || stopTs - lastScanRef.current.timestamp > 500) {
          lastScanRef.current = {
            code:
              latestActiveOrder.scannedCode ||
              latestActiveOrder.nomorOrder ||
              latestActiveOrder.nomorResi,
            timestamp: stopTs,
          };
        }
        await onRecordingFinished(
          latestActiveOrder,
          finalDuration,
          finalBlob,
          finalMime,
          startedDate,
          startedDeviceName,
          {
            product: finalProductText,
            ceklisProduk: finalCeklisProduk,
          }
        );
      }
    },
    [
      isSoundActive,
      settings.maxDurationMinutes,
      onRecordingFinished,
      triggerFlash,
      showCameraToast,
      stopRotatedCanvasPipeline,
    ]
  );

  /**
   * Batalkan rekaman yang sedang berjalan ("Ya, batalkan"):
   * - Menghentikan rekaman
   * - Membuang video (tidak diunggah ke Drive dan tidak ditulis ke Data Packing)
   * - Mencatat ke tab "Log Kejadian"
   */
  const confirmCancelAndDiscardRecording = useCallback(async () => {
    if (!isRecordingRef.current) return;

    const cancelledOrder = activeOrderRef.current;
    const cancelledDuration = Math.max(1, elapsedSecondsRef.current);

    if (timerIntervalRef.current) {
      window.clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }

    isRecordingRef.current = false;
    setIsRecording(false);
    setShowCancelConfirmDialog(false);

    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        recorder.onstop = () => {
          recordedChunksRef.current = [];
          resolve();
        };
        try {
          recorder.stop();
        } catch {
          recordedChunksRef.current = [];
          resolve();
        }
      });
    } else {
      recordedChunksRef.current = [];
    }

    stopRotatedCanvasPipeline();

    consecutiveReadRef.current = null;
    labelRetryTimersRef.current.forEach((id) => window.clearTimeout(id));
    labelRetryTimersRef.current = [];
    setActiveOrder(null);
    activeOrderRef.current = null;
    smartRescanRef.current = null;
    setSmartRescanUi(null);
    elapsedSecondsRef.current = 0;
    setElapsedSeconds(0);
    setCameraBoxMode('idle');

    playSoundFeedback('warning', isSoundActive);
    triggerFlash('amber');
    showCameraToast(
      'warning',
      `Rekaman ${
        cancelledOrder?.nomorOrder ||
        cancelledOrder?.nomorResi ||
        cancelledOrder?.scannedCode ||
        '-'
      } dibatalkan.`
    );

    if (cancelledOrder) {
      onRecordingCancelled(cancelledOrder, cancelledDuration);
    }
  }, [
    isSoundActive,
    onRecordingCancelled,
    triggerFlash,
    showCameraToast,
    stopRotatedCanvasPipeline,
  ]);

  /**
   * Tangkap 1 frame JPEG dari kamera preview aktif tanpa mengganggu perekaman video
   */
  const captureLiveCameraFrame = useCallback(
    (maxDim = 1280, quality = 0.88): string | null => {
      const video = videoPreviewRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
        return null;
      }
      try {
        let width = video.videoWidth;
        let height = video.videoHeight;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }
        const canvas = qcCaptureCanvasRef.current || document.createElement('canvas');
        qcCaptureCanvasRef.current = canvas;
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(video, 0, 0, width, height);
        return canvas.toDataURL('image/jpeg', quality);
      } catch {
        return null;
      }
    },
    []
  );

  const triggerQcFeedback = useCallback(
    (status: 'match' | 'mismatch' | 'unclear') => {
      if (status === 'mismatch') {
        playSoundFeedback('mismatch_alert', isSoundActive);
        triggerFlash('red');
        setQcMismatchBannerDismissed(false);
      } else if (status === 'match') {
        playSoundFeedback('pickup_ok', isSoundActive);
        triggerFlash('green');
        setQcMismatchBannerDismissed(false);
      } else {
        playSoundFeedback('warning', isSoundActive);
        triggerFlash('amber');
      }
    },
    [isSoundActive, triggerFlash]
  );

  const clearLabelRetryTimers = useCallback(() => {
    labelRetryTimersRef.current.forEach((id) => window.clearTimeout(id));
    labelRetryTimersRef.current = [];
  }, []);

  const applyVerificationOutcome = useCallback(
    (
      result: PackingVerificationResult,
      knownItems: PackingItemSpec[],
      isAuto: boolean
    ) => {
      const activeLabelItems =
        knownItems.length > 0 ? knownItems : result.labelItems;
      if (result.labelItems.length > 0 && knownItems.length === 0) {
        updateQcLabelItemsSync(result.labelItems);
      }

      if (result.status === 'mismatch') {
        setQcResult(result);
        setQcLiveStatusNote(result.summary);
        const sig = buildMismatchSignature(result);
        if (!isAuto || (sig && sig !== lastAlertSignatureRef.current)) {
          lastAlertSignatureRef.current = sig;
          setQcMismatchBannerDismissed(false);
          triggerQcFeedback('mismatch');
        }
      } else if (result.status === 'match') {
        const matchedIndices = getMatchedLabelItemIndices(
          activeLabelItems,
          result
        );
        const allIndices =
          matchedIndices.length > 0
            ? matchedIndices
            : activeLabelItems.map((_, i) => i);
        const mergedMatchSet = new Set([
          ...verifiedProductIndicesRef.current,
          ...allIndices,
        ]);
        const mergedMatchArr = Array.from(mergedMatchSet);
        verifiedProductIndicesRef.current = mergedMatchArr;
        setVerifiedProductIndices(mergedMatchArr);

        setQcResult(result);
        setQcLiveStatusNote(result.summary);
        lastAlertSignatureRef.current = '';
        if (!hasPlayedMatchChimeRef.current || !isAuto) {
          hasPlayedMatchChimeRef.current = true;
          triggerQcFeedback('match');
        }
      } else {
        const matchedNow = getMatchedLabelItemIndices(activeLabelItems, result);
        if (matchedNow.length > 0) {
          const prevSet = new Set(verifiedProductIndicesRef.current);
          const prevSize = prevSet.size;
          matchedNow.forEach((idx) => prevSet.add(idx));
          const mergedArr = Array.from(prevSet);
          verifiedProductIndicesRef.current = mergedArr;
          setVerifiedProductIndices(mergedArr);
          lastAlertSignatureRef.current = '';

          if (
            activeLabelItems.length > 0 &&
            mergedArr.length >= activeLabelItems.length
          ) {
            const promotedMatch: PackingVerificationResult = {
              ...result,
              status: 'match',
              summary: `Semua produk (${activeLabelItems.length}) sesuai label pesanan!`,
              mismatches: [],
            };
            setQcResult(promotedMatch);
            setQcLiveStatusNote(promotedMatch.summary);
            if (!hasPlayedMatchChimeRef.current) {
              hasPlayedMatchChimeRef.current = true;
              triggerQcFeedback('match');
            }
          } else {
            if (qcResultRef.current?.status === 'mismatch') {
              setQcResult(result);
            }
            setQcLiveStatusNote(
              `${mergedArr.length}/${activeLabelItems.length} produk cocok · Tunjukkan berikutnya`
            );
            if (mergedArr.length > prevSize) {
              playSoundFeedback('pickup_ok', isSoundActive);
              triggerFlash('green');
            }
          }
        } else if (!isAuto) {
          setQcResult(result);
          setQcLiveStatusNote(result.summary);
          triggerQcFeedback('unclear');
        }
      }
    },
    [isSoundActive, triggerFlash, triggerQcFeedback, updateQcLabelItemsSync]
  );

  const handleReadLabelFromLiveCamera = useCallback(
    async (
      silentIfUnreadable = false,
      preCapturedFrame?: string | null
    ): Promise<boolean> => {
      if (!sessionToken || isReadingLabelLiveRef.current) return false;
      const frame = preCapturedFrame || captureLiveCameraFrame();
      if (!frame) {
        setQcLiveStatusNote(
          silentIfUnreadable
            ? 'Arahkan label / ketuk isi'
            : 'Kamera belum siap untuk membaca label.'
        );
        return false;
      }
      isReadingLabelLiveRef.current = true;
      setIsReadingLabelLive(true);

      const runLocalLabelFallback = async (): Promise<boolean> => {
        setIsUsingLocalOcrMode(true);
        setQcAiErrorMessage(null);
        setQcLiveStatusNote('OCR Lokal (Gratis) · Membaca label...');
        try {
          const localRes = await readShippingLabelWithLocalOcr(frame);
          if (localRes.items.length > 0) {
            updateQcLabelItemsSync(localRes.items);
            setQcLiveStatusNote('OCR Lokal aktif · Tunjukkan stiker produk');
            return true;
          }
          setQcLiveStatusNote(
            silentIfUnreadable
              ? 'OCR Lokal aktif · Dekatkan tabel produk di label atau ketuk isi'
              : localRes.guidance
          );
          return false;
        } catch {
          setQcLiveStatusNote(
            silentIfUnreadable
              ? 'Arahkan label / ketuk isi'
              : 'OCR Lokal belum dapat membaca label. Ketuk untuk isi manual.'
          );
          return false;
        }
      };

      const preferLocalNow =
        isLocalOcrPreferred() || Date.now() < localOcrModeUntilMsRef.current;
      setQcLiveStatusNote(
        preferLocalNow
          ? 'OCR Lokal (Gratis) · Membaca label...'
          : 'Membaca produk di label...'
      );
      try {
        if (preferLocalNow) {
          return await runLocalLabelFallback();
        }
        const res = await fetch('/api/packing-verify/read-label', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionToken}`,
            'x-packbukti-token': sessionToken,
          },
          body: JSON.stringify({ imageDataUrl: frame }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          if (isSessionExpiredHttpError(res.status, data?.message)) {
            clearLabelRetryTimers();
            setQcLiveStatusNote('Sesi berakhir — konfirmasi PIN');
            onSessionInvalid?.();
            return false;
          }
          if (shouldFallbackToLocalOcr(res.status, data?.message)) {
            localOcrModeUntilMsRef.current = Date.now() + 30 * 60_000;
            rememberLocalOcrMode(30 * 60_000);
            prewarmLocalOcrWorker();
            return await runLocalLabelFallback();
          }
          if (!silentIfUnreadable) {
            setQcLiveStatusNote(
              data?.message || 'Gagal membaca label pengiriman.'
            );
          } else {
            setQcLiveStatusNote('Arahkan label ke kamera / ketuk');
          }
          return false;
        }
        setIsUsingLocalOcrMode(false);
        if (Array.isArray(data?.items) && data.items.length > 0) {
          updateQcLabelItemsSync(data.items as PackingItemSpec[]);
          setQcLiveStatusNote('Memantau kesesuaian barang...');
          return true;
        }
        if (!silentIfUnreadable) {
          setQcLiveStatusNote(
            data?.guidance || 'Rincian produk di label belum terbaca.'
          );
        } else {
          setQcLiveStatusNote('Arahkan label / ketuk isi');
        }
        return false;
      } catch {
        localOcrModeUntilMsRef.current = Date.now() + 30 * 60_000;
        rememberLocalOcrMode(30 * 60_000);
        prewarmLocalOcrWorker();
        return await runLocalLabelFallback();
      } finally {
        isReadingLabelLiveRef.current = false;
        setIsReadingLabelLive(false);
      }
    },
    [
      sessionToken,
      captureLiveCameraFrame,
      clearLabelRetryTimers,
      onSessionInvalid,
      updateQcLabelItemsSync,
    ]
  );

  const handleCheckItemsFromLiveCamera = useCallback(
    async (options?: { autoCheck?: boolean }) => {
      const isAuto = Boolean(options?.autoCheck);
      if (!sessionToken || isCheckingItemsLiveRef.current) return;
      // Tangkap resolusi penuh (1440px) agar stiker yang dipegang jauh tetap tajam saat dipotong oleh OCR lokal
      const frame = isAuto
        ? captureLiveCameraFrame(1440, 0.85)
        : captureLiveCameraFrame(1440, 0.9);
      if (!frame) {
        if (!isAuto) {
          setQcModalOpen(true);
        }
        return;
      }
      isCheckingItemsLiveRef.current = true;
      setIsCheckingItemsLive(true);
      const knownItems = qcLabelItemsRef.current.filter(
        (i) => i.productName.trim() || i.color.trim()
      );

      const runLocalStickerCheck = async () => {
        setIsUsingLocalOcrMode(true);
        setQcAiErrorMessage(null);
        if (!isAuto) {
          setQcLiveStatusNote('OCR Lokal · Membaca stiker...');
        }
        try {
          const localResult = await verifyPackedItemsWithLocalOcr(
            frame,
            knownItems,
            { autoCheck: isAuto }
          );
          applyVerificationOutcome(localResult, knownItems, isAuto);
        } catch {
          setQcAiErrorMessage('OCR Lokal gagal · Coba dekatkan stiker');
          if (!isAuto) {
            setQcLiveStatusNote(
              'Gagal menjalankan OCR Lokal. Dekatkan stiker produk lalu coba lagi.'
            );
            playSoundFeedback('error', isSoundActive);
          }
        }
      };

      const preferLocalNow =
        isLocalOcrPreferred() || Date.now() < localOcrModeUntilMsRef.current;
      if (!isAuto) {
        setQcAiErrorMessage(null);
        setQcLiveStatusNote(
          preferLocalNow
            ? 'OCR Lokal · Membaca stiker...'
            : 'Mencocokkan produk & warna...'
        );
      }
      try {
        if (preferLocalNow) {
          await runLocalStickerCheck();
          return;
        }
        const currentOrd = activeOrderRef.current;
        const verifyAbort = new AbortController();
        const verifyTimer = window.setTimeout(() => verifyAbort.abort(), 7000);
        let res: Response;
        try {
          res = await fetch('/api/packing-verify/check-items', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${sessionToken}`,
              'x-packbukti-token': sessionToken,
            },
            signal: verifyAbort.signal,
            body: JSON.stringify({
              itemsImageDataUrl: frame,
              labelItems: knownItems,
              nomorOrder: currentOrd?.nomorOrder || '',
              nomorResi: currentOrd?.nomorResi || '',
              autoCheck: isAuto,
            }),
          });
        } finally {
          window.clearTimeout(verifyTimer);
        }
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          if (isSessionExpiredHttpError(res.status, data?.message)) {
            onSessionInvalid?.();
            return;
          }
          if (shouldFallbackToLocalOcr(res.status, data?.message)) {
            // Alihkan otomatis ke OCR Lokal selama 30 menit agar tidak lagi menunggu round-trip Gemini 402
            localOcrModeUntilMsRef.current = Date.now() + 30 * 60_000;
            rememberLocalOcrMode(30 * 60_000);
            prewarmLocalOcrWorker();
            await runLocalStickerCheck();
            return;
          }
          setQcAiErrorMessage('Cek AI gagal · Mencoba ulang...');
          if (!isAuto) {
            setQcLiveStatusNote(
              data?.message || 'Gagal memeriksa kesesuaian barang.'
            );
            playSoundFeedback('error', isSoundActive);
          }
          return;
        }
        setIsUsingLocalOcrMode(false);
        setQcAiErrorMessage(null);
        if (data?.verification) {
          applyVerificationOutcome(
            data.verification as PackingVerificationResult,
            knownItems,
            isAuto
          );
        }
      } catch {
        localOcrModeUntilMsRef.current = Date.now() + 30 * 60_000;
        rememberLocalOcrMode(30 * 60_000);
        prewarmLocalOcrWorker();
        await runLocalStickerCheck();
      } finally {
        isCheckingItemsLiveRef.current = false;
        setIsCheckingItemsLive(false);
      }
    },
    [
      sessionToken,
      captureLiveCameraFrame,
      isSoundActive,
      onSessionInvalid,
      applyVerificationOutcome,
    ]
  );

  // Pemantauan otomatis super cepat selama rekaman berjalan: langsung membaca stiker label produk
  // yang ditunjukkan ke kamera dan mencocokkannya dengan produk POS Pancake setiap ~450ms (tanpa tumpang tindih).
  useEffect(() => {
    if (!isRecording || !sessionToken || qcLabelItems.length === 0) return;
    // Panaskan worker OCR Lokal lebih awal agar pembacaan stiker langsung siap tanpa jeda inisialisasi
    prewarmLocalOcrWorker();

    const runAutoCheck = () => {
      if (!isRecordingRef.current) return;
      if (aiServiceUnavailableRef.current) return;
      if (Date.now() < aiRateLimitUntilMsRef.current) return;
      if (qcModalOpenRef.current || isCheckingItemsLiveRef.current) return;
      if (isReadingLabelLiveRef.current) return;
      // Hentikan polling otomatis jika seluruh produk pesanan sudah terverifikasi cocok
      const totalItems = qcLabelItemsRef.current.length;
      if (
        totalItems > 0 &&
        verifiedProductIndicesRef.current.length >= totalItems &&
        qcResultRef.current?.status !== 'mismatch'
      ) {
        return;
      }
      void handleCheckItemsFromLiveCamera({ autoCheck: true });
    };

    const initialTimer = window.setTimeout(runAutoCheck, 150);
    const intervalId = window.setInterval(runAutoCheck, 450);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
    };
  }, [
    isRecording,
    sessionToken,
    qcLabelItems.length,
    handleCheckItemsFromLiveCamera,
  ]);

  // Pemantauan baca label otomatis berkelanjutan saat daftar produk masih kosong:
  // jika POS Pancake belum terhubung atau order belum ada di POS, kamera terus mencoba membaca tabel produk
  // pada label pengiriman setiap ~2.8 detik saat pengguna mendekatkan label ke kamera!
  useEffect(() => {
    if (!isRecording || !sessionToken || qcLabelItems.length > 0) return;

    const runLabelAutoRead = () => {
      if (!isRecordingRef.current) return;
      if (qcLabelItemsRef.current.length > 0) return;
      if (aiServiceUnavailableRef.current) return;
      if (qcModalOpenRef.current || isReadingLabelLiveRef.current) return;
      void handleReadLabelFromLiveCamera(true);
    };

    const intervalId = window.setInterval(runLabelAutoRead, 2800);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [
    isRecording,
    sessionToken,
    qcLabelItems.length,
    handleReadLabelFromLiveCamera,
  ]);

  // Jika Data Packing baru tersinkronisasi saat rekaman sudah berjalan, tampilkan produk otomatis
  useEffect(() => {
    if (!isRecording || !activeOrder || qcLabelItems.length > 0) return;
    const normCandidates = [
      activeOrder.nomorOrder,
      activeOrder.nomorResi,
      activeOrder.scannedCode,
    ]
      .map((c) => String(c || '').trim().replace(/^#/, '').toLowerCase())
      .filter(Boolean);
    if (normCandidates.length === 0) return;

    const matchedRow = orderRows.find((r) => {
      if (!r.product || !r.product.trim()) return false;
      const rOrd = String(r.nomorOrder || '').trim().replace(/^#/, '').toLowerCase();
      const rResi = String(r.nomorResi || '').trim().replace(/^#/, '').toLowerCase();
      return normCandidates.some(
        (c) => (rOrd && rOrd === c) || (rResi && rResi === c)
      );
    });
    if (!matchedRow?.product) return;

    const parsed = parseProductListText(matchedRow.product);
    if (parsed.length > 0) {
      clearLabelRetryTimers();
      updateQcLabelItemsSync(parsed);
      setQcLiveStatusNote('POS Pancake');
    }
  }, [
    isRecording,
    activeOrder,
    orderRows,
    qcLabelItems.length,
    clearLabelRetryTimers,
    updateQcLabelItemsSync,
  ]);

  // Sinkronisasi realtime kolom Product & Ceklis Produk ke Data Packing & Google Sheet saat item atau ceklis berubah
  useEffect(() => {
    if (!isRecording || !activeOrder || !onProductVerificationSync) return;
    if (qcLabelItems.length === 0 && !qcResult) return;

    const productText = formatLabelItemsCompact(qcLabelItems);
    const ceklisProduk = formatProductChecklistStatus(
      qcLabelItems,
      verifiedProductIndices,
      qcResult
    );
    const sig = `${activeOrder.nomorOrder || ''}|${activeOrder.nomorResi || ''}|${productText}|${ceklisProduk}`;
    if (sig === lastSyncedProductSigRef.current) return;
    lastSyncedProductSigRef.current = sig;

    onProductVerificationSync(activeOrder, productText, ceklisProduk);
  }, [
    isRecording,
    activeOrder,
    qcLabelItems,
    verifiedProductIndices,
    qcResult,
    onProductVerificationSync,
  ]);

  /**
   * Mulai perekaman kamera sebenarnya untuk MatchedOrder
   * Rekaman langsung dimulai tanpa dialog, sekaligus memuat/membaca produk dari Data Packing,
   * POS Pancake, atau label pengiriman secara otomatis.
   */
  const beginRecordingForOrder = useCallback(
    async (matched: MatchedOrder) => {
      clearDuplicateScanBanner();
      clearLabelRetryTimers();
      setPendingWarningDialog(null);
      pendingWarningDialogRef.current = null;
      setShowCancelConfirmDialog(false);
      setShowMismatchStopConfirm(false);
      // Reset hasil verifikasi QC untuk paket baru
      qcLabelItemsRef.current = [];
      setQcLabelItems([]);
      setQcResult(null);
      setVerifiedProductIndices([]);
      verifiedProductIndicesRef.current = [];
      lastSyncedProductSigRef.current = '';
      aiServiceUnavailableRef.current = false;
      aiRateLimitUntilMsRef.current = 0;
      setQcMismatchBannerDismissed(false);
      setQcLiveStatusNote(null);
      setQcAiErrorMessage(null);
      lastAlertSignatureRef.current = '';
      hasPlayedMatchChimeRef.current = false;

      const startNowMs = Date.now();
      smartRescanRef.current = createInitialSmartRescanState(startNowMs);
      setSmartRescanUi({
        phase: 'initial_show',
        holdRemainingSeconds: null,
        holdProgressPct: 0,
      });

      recordingStartDateRef.current = new Date();
      recordingStartDeviceNameRef.current = String(settings.deviceName || '').trim();
      recordedChunksRef.current = [];
      elapsedSecondsRef.current = 0;
      setElapsedSeconds(0);
      setActiveOrder(matched);
      activeOrderRef.current = matched;
      isRecordingRef.current = true;
      setIsRecording(true);

      onRecordingStarted?.(
        matched,
        recordingStartDateRef.current,
        recordingStartDeviceNameRef.current
      );

      playSoundFeedback('start', isSoundActive);
      triggerFlash('green');

      // 1. Cek langsung daftar produk yang sudah ada di Data Packing (hasil sinkronisasi POS Pancake / Sheet)
      const normCandidates = [
        matched.nomorOrder,
        matched.nomorResi,
        matched.scannedCode,
      ]
        .map((c) => String(c || '').trim().replace(/^#/, '').toLowerCase())
        .filter(Boolean);
      const matchedSheetRow = orderRows.find((r) => {
        if (!r.product || !r.product.trim()) return false;
        const rOrd = String(r.nomorOrder || '').trim().replace(/^#/, '').toLowerCase();
        const rResi = String(r.nomorResi || '').trim().replace(/^#/, '').toLowerCase();
        return normCandidates.some(
          (c) => (rOrd && rOrd === c) || (rResi && rResi === c)
        );
      });
      const parsedFromSheet = matchedSheetRow?.product
        ? parseProductListText(matchedSheetRow.product)
        : [];
      if (parsedFromSheet.length > 0) {
        qcLabelItemsRef.current = parsedFromSheet;
        setQcLabelItems(parsedFromSheet);
        setQcLiveStatusNote('Tunjukkan stiker produk ke kamera');
      }

      // Helper fallback: baca produk langsung dari foto label pengiriman cetak menggunakan AI Vision
      const tryFallbackReadPrintedLabel = () => {
        if (!isRecordingRef.current || qcLabelItemsRef.current.length > 0) return;
        if (aiServiceUnavailableRef.current) return;
        const bestFrame =
          followUpScanFrameRef.current ||
          initialScanFrameRef.current ||
          firstCandidateFrameRef.current ||
          captureLiveCameraFrame();
        void handleReadLabelFromLiveCamera(true, bestFrame).then((ok) => {
          if (
            !ok &&
            isRecordingRef.current &&
            qcLabelItemsRef.current.length === 0 &&
            !aiServiceUnavailableRef.current
          ) {
            const retryId = window.setTimeout(() => {
              if (
                isRecordingRef.current &&
                qcLabelItemsRef.current.length === 0 &&
                !aiServiceUnavailableRef.current
              ) {
                void handleReadLabelFromLiveCamera(true);
              }
            }, 2200);
            labelRetryTimersRef.current.push(retryId);
          }
        });
      };

      // 2. Cari order ke POS Pancake via backend, lalu fallback otomatis baca label cetak via AI Vision jika belum ada di Pancake
      if (sessionToken && parsedFromSheet.length === 0) {
        isReadingLabelLiveRef.current = true;
        setIsReadingLabelLive(true);
        setQcLiveStatusNote('Mencari produk order...');

        fetch('/api/pancake/lookup-order', {
          method: 'POST',
          headers: buildPancakeAuthHeaders(sessionToken, true),
          body: JSON.stringify({
            scannedCode: matched.scannedCode,
            nomorOrder: matched.nomorOrder,
            nomorResi: matched.nomorResi,
            scriptUrl: getConfiguredScriptUrl(),
          }),
        })
          .then(async (r) => {
            const json = await r.json().catch(() => null);
            if (!r.ok && isSessionExpiredHttpError(r.status, json?.message)) {
              clearLabelRetryTimers();
              setQcLiveStatusNote('Sesi berakhir — konfirmasi PIN');
              onSessionInvalid?.();
              return null;
            }
            return r.ok ? json : null;
          })
          .then((data) => {
            if (data?.sealedConfig) {
              saveStoredSealedPancakeConfig(data.sealedConfig);
            }
            if (!isRecordingRef.current) return;
            if (
              data &&
              data.found &&
              Array.isArray(data.items) &&
              data.items.length > 0
            ) {
              clearLabelRetryTimers();
              const items = data.items as PackingItemSpec[];
              updateQcLabelItemsSync(items);
              setQcLiveStatusNote('Tunjukkan stiker produk ke kamera');
              // Lengkapi nomor order / resi jika POS Pancake mengembalikannya
              const curr = activeOrderRef.current;
              if (
                curr &&
                ((data.nomorOrder && !curr.nomorOrder) ||
                  (data.nomorResi && !curr.nomorResi))
              ) {
                const enriched: MatchedOrder = {
                  ...curr,
                  nomorOrder: curr.nomorOrder || data.nomorOrder || '',
                  nomorResi: curr.nomorResi || data.nomorResi || '',
                };
                activeOrderRef.current = enriched;
                setActiveOrder(enriched);
              }
            } else {
              // Order tidak ditemukan di POS Pancake atau Pancake belum terhubung -> baca langsung dari label cetak di kamera!
              isReadingLabelLiveRef.current = false;
              setIsReadingLabelLive(false);
              tryFallbackReadPrintedLabel();
              return;
            }
          })
          .catch(() => {
            if (!isRecordingRef.current) return;
            isReadingLabelLiveRef.current = false;
            setIsReadingLabelLive(false);
            tryFallbackReadPrintedLabel();
          })
          .finally(() => {
            if (qcLabelItemsRef.current.length > 0) {
              isReadingLabelLiveRef.current = false;
              setIsReadingLabelLive(false);
            }
          });
      }

      const stream = mediaStreamRef.current;
      if (stream && typeof MediaRecorder !== 'undefined') {
        try {
          const recordingStream = prepareLandscapeRecordingStream(stream);
          const onIos = isIOSDevice();
          const targetBitrate = getTargetVideoBitrate(
            settings.videoResolution,
            onIos
          );

          const { recorder, mimeType: chosenMime } = createSafeMediaRecorder(
            recordingStream,
            targetBitrate
          );
          recorderMimeTypeRef.current = chosenMime;
          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) {
              recordedChunksRef.current.push(ev.data);
            }
          };
          try {
            recorder.start(1000);
          } catch {
            recorder.start();
          }
          mediaRecorderRef.current = recorder;
        } catch {
          // Lanjutkan timer meski di lingkungan headless tanpa codec kamera
        }
      }

      if (timerIntervalRef.current) {
        window.clearInterval(timerIntervalRef.current);
      }

      const maxSeconds = Math.max(1, settings.maxDurationMinutes) * 60;
      setDurationReminderText(null);
      timerIntervalRef.current = window.setInterval(() => {
        elapsedSecondsRef.current += 1;
        setElapsedSeconds(elapsedSecondsRef.current);

        // Pengingat durasi setiap 2 menit agar packer sadar rekaman masih berjalan
        if (
          elapsedSecondsRef.current > 0 &&
          elapsedSecondsRef.current < maxSeconds &&
          elapsedSecondsRef.current % 120 === 0
        ) {
          const mins = Math.floor(elapsedSecondsRef.current / 60);
          setDurationReminderText(
            `Rekaman sudah berjalan ${mins} menit. Scan ulang barcode saat selesai.`
          );
          if (durationReminderTimerRef.current !== null) {
            window.clearTimeout(durationReminderTimerRef.current);
          }
          durationReminderTimerRef.current = window.setTimeout(() => {
            setDurationReminderText(null);
          }, 4500);
        }

        if (elapsedSecondsRef.current >= maxSeconds) {
          void finishRecordingAndSave('timeout');
        }
      }, 1000);
    },
    [
      isSoundActive,
      settings.deviceName,
      settings.maxDurationMinutes,
      settings.videoResolution,
      onRecordingStarted,
      finishRecordingAndSave,
      triggerFlash,
      prepareLandscapeRecordingStream,
      clearDuplicateScanBanner,
      clearLabelRetryTimers,
      sessionToken,
      orderRows,
      handleReadLabelFromLiveCamera,
      updateQcLabelItemsSync,
      onSessionInvalid,
    ]
  );

  /**
   * Evaluasi kode yang discan saat kondisi SIAP SCAN secara INSTAN (0ms):
   * - Langsung evaluasi terhadap cache Data Packing + Rekaman lokal yang sudah tersinkron realtime via SSE
   *   agar rekaman mulai seketika tanpa menunggu request Google Sheets yang lambat (2–6 detik).
   * - Jika nomor belum ada di cache lokal, sinkronisasi ringan tetap dijalankan di latar belakang (non-blocking).
   */
  const processStartScanWithSafety = useCallback(
    async (scannedCode: string) => {
      if (isProcessingStartScanRef.current || isRecordingRef.current) return;
      isProcessingStartScanRef.current = true;
      try {
        const cleanCode = scannedCode.trim();
        const lower = cleanCode.toLowerCase();

        const currentRows = orderRows;
        const foundInLocal = currentRows.some(
          (r) =>
            (r.nomorOrder && r.nomorOrder.trim().toLowerCase() === lower) ||
            (r.nomorResi && r.nomorResi.trim().toLowerCase() === lower)
        );

        clearDuplicateScanBanner();

        // [AWAL BAGIAN YANG DIGANTI DI ScannerRecorderView.tsx: Penanganan Scan Ganda (Banner ~4 Detik Tanpa Tombol & Redam 10 Detik)]
        const evaluation = evaluateScanStartSafety(
          cleanCode,
          currentRows,
          recordings,
          polaRows
        );

        if (
          evaluation.warningType === 'ALREADY_RECORDED' &&
          evaluation.alreadyRecordedInfo
        ) {
          const nowMs = Date.now();
          // Catat timestamp pemberitahuan pertama agar nomor yang sama tidak memicu pemberitahuan baru selama 10 detik
          duplicateScanCooldownMapRef.current[lower] = nowMs;

          playSoundFeedback('warning', isSoundActive);
          triggerFlash('red');

          showDuplicateScanBanner(evaluation.alreadyRecordedInfo);
          return;
        }

        if (evaluation.warningType === 'SHARED_RESI_MULTIPLE_ORDERS') {
          playSoundFeedback('warning', isSoundActive);
          triggerFlash('amber');
          setPendingWarningDialog(evaluation);
          return;
        }

        await beginRecordingForOrder(evaluation.matchedOrder);

        // Sinkronisasi latar belakang non-blocking (dibatasi maksimal tiap 45 detik) agar tidak pernah menahan scan
        if (!foundInLocal && Date.now() - lastBgOrderRefreshMsRef.current > 45_000) {
          lastBgOrderRefreshMsRef.current = Date.now();
          void onRefreshOrderRows().catch(() => {});
        }
        // [AKHIR BAGIAN YANG DIGANTI DI ScannerRecorderView.tsx: Penanganan Scan Ganda (Banner ~4 Detik Tanpa Tombol & Redam 10 Detik)]
      } finally {
        isProcessingStartScanRef.current = false;
      }
    },
    [
      orderRows,
      polaRows,
      onRefreshOrderRows,
      recordings,
      isSoundActive,
      triggerFlash,
      clearDuplicateScanBanner,
      showDuplicateScanBanner,
      beginRecordingForOrder,
    ]
  );

  /**
   * Handler utama saat barcode terdeteksi (dari kamera atau input manual):
   * - Saat belum merekam: mulai rekaman dengan deteksi otomatis jenis nomor (Order / Resi / Tidak dikenal),
   *   atau tampilkan banner singkat ~4 detik jika nomor sudah pernah direkam.
   * - Pemindai TETAP AKTIF selama banner peringatan scan ganda tampil; jika packer scan kode lain,
   *   banner langsung berganti/hilang dan kode baru langsung diproses.
   * - Nomor yang sama tidak memicu pemberitahuan scan ganda baru selama 10 detik sejak pemberitahuan pertama.
   */
  const isTourActiveRef = useRef(isTourActive);
  useEffect(() => {
    isTourActiveRef.current = isTourActive;
  }, [isTourActive]);

  const handleBarcodeDetected = useCallback(
    async (rawCode: string, source: 'camera' | 'usb' = 'camera') => {
      // Selama tur interaktif aktif, jangan jalankan scan atau rekaman sungguhan
      if (isTourActiveRef.current) return;

      const code = rawCode.trim();
      if (!code) return;

      // Jangan proses scan baru saat dialog resi ganda lintas order sedang terbuka
      if (pendingWarningDialogRef.current) {
        return;
      }

      const nowMs = Date.now();

      // Saat belum merekam, jika nomor yang sama baru saja memicu banner scan ganda dalam 10 detik terakhir,
      // abaikan agar banner tidak berkedip berulang saat label masih di depan kamera.
      if (
        !isRecordingRef.current &&
        isWithinDuplicateScanCooldown(
          code,
          duplicateScanCooldownMapRef.current,
          nowMs,
          DUPLICATE_SCAN_SUPPRESS_SECONDS
        )
      ) {
        return;
      }

      if (
        isWithinScanCooldown(
          code,
          lastScanRef.current,
          nowMs,
          settings.scanCooldownSeconds
        )
      ) {
        return;
      }

      if (!isRecordingRef.current) {
        lastScanRef.current = { code, timestamp: nowMs };
        // Mulai rekaman dulu (0ms delay), lalu tangkap frame label secara non-blocking agar suara beep & REC muncul seketika
        initialScanFrameRef.current = firstCandidateFrameRef.current || null;
        followUpScanFrameRef.current = null;
        window.requestAnimationFrame(() => {
          if (!initialScanFrameRef.current) {
            initialScanFrameRef.current = captureLiveCameraFrame(1152, 0.84);
          }
        });
        window.setTimeout(() => {
          followUpScanFrameRef.current = captureLiveCameraFrame(1152, 0.84);
        }, 280);
        await processStartScanWithSafety(code);
      } else {
        const currentActive = activeOrderRef.current;
        if (!currentActive) return;

        const secondScanEval = evaluateSecondScanWhileRecording(
          code,
          currentActive,
          orderRows,
          polaRows,
          { stopByScanEnabled: settings.stopByScanEnabled !== false }
        );

        if (secondScanEval.outcome === 'ignore_same_label') {
          lastScanRef.current = { code, timestamp: nowMs };
          return;
        }

        if (secondScanEval.outcome === 'stop_recording') {
          if (source === 'camera') {
            // Untuk kamera HP, penghentian via scan ulang dikelola oleh "Scan Ulang Pintar"
            // (label aman tampil penuh di awal, sempat hilang, lalu tahan 2 detik saat selesai)
            return;
          }
          // Untuk scanner tembak USB/Bluetooth, tombol pelatuk ditekan sengaja oleh packer
          const usbEval = evaluateSmartRescanUsbScan(
            smartRescanRef.current || createInitialSmartRescanState(nowMs - 5000),
            nowMs
          );
          smartRescanRef.current = usbEval.nextState;
          if (!usbEval.shouldTriggerStop) {
            return;
          }
          lastScanRef.current = { code, timestamp: nowMs };
          if (qcResultRef.current?.status === 'mismatch') {
            playSoundFeedback('mismatch_alert', isSoundActive);
            triggerFlash('red');
            if (smartRescanRef.current) {
              smartRescanRef.current = { ...smartRescanRef.current, phase: 'armed' };
            }
            setShowMismatchStopConfirm(true);
            return;
          }
          await finishRecordingAndSave('barcode_stop');
        } else if (secondScanEval.outcome === 'complete_second_number') {
          lastScanRef.current = { code, timestamp: nowMs };
          const updated = secondScanEval.updatedOrder;
          setActiveOrder(updated);
          activeOrderRef.current = updated;
          playSoundFeedback('start', isSoundActive);
          triggerFlash('green');
        } else {
          // outcome === 'reject_same_type_or_busy'
          playSoundFeedback('warning', isSoundActive);
          triggerFlash('amber');
          showCameraToast('warning', secondScanEval.warningMessage);
        }
      }
    },
    [
      settings.scanCooldownSeconds,
      settings.stopByScanEnabled,
      orderRows,
      polaRows,
      captureLiveCameraFrame,
      processStartScanWithSafety,
      finishRecordingAndSave,
      isSoundActive,
      triggerFlash,
      showCameraToast,
    ]
  );

  /**
   * Evaluasi setiap frame barcode kamera untuk "Scan Ulang Pintar":
   * - Dipanggil setiap ~115ms baik saat barcode terbaca maupun kosong (rawCode === null).
   * - Selama label awal terus tampil di layar, rekaman tidak pernah terpotong.
   * - Setelah durasi >= 6 detik dan label sempat hilang >= 3.5 detik, mengarahkan kembali
   *   label yang sama selama 2 detik otomatis menyimpan & mengakhiri rekaman.
   */
  const processCameraFrameForSmartStop = useCallback(
    (rawInput: string | string[] | null) => {
      if (
        !isRecordingRef.current ||
        !stopByScanEnabledRef.current ||
        !smartRescanRef.current ||
        !activeOrderRef.current ||
        isTourActiveRef.current
      ) {
        return;
      }

      const active = activeOrderRef.current;
      const activeCodes = [
        active.scannedCode,
        active.secondScannedCode || '',
        active.nomorOrder,
        active.nomorResi,
      ]
        .flatMap((v) => String(v || '').split(','))
        .map((s) => s.trim())
        .filter(Boolean);

      const detectedList = Array.isArray(rawInput)
        ? rawInput
        : rawInput
        ? [rawInput]
        : [];
      const sawActiveLabel = isAnyCodeMatchingActiveLabel(
        detectedList,
        activeCodes
      );
      const nowMs = Date.now();
      const prevPhase = smartRescanRef.current.phase;
      const evalRes = evaluateSmartRescanCameraTick(
        smartRescanRef.current,
        sawActiveLabel,
        nowMs
      );
      smartRescanRef.current = evalRes.nextState;

      if (evalRes.nextState.phase !== 'triggered') {
        const nextPhase = evalRes.nextState.phase;
        setSmartRescanUi((prev) => {
          if (
            prev &&
            prev.phase === nextPhase &&
            prev.holdRemainingSeconds === evalRes.holdRemainingSeconds &&
            Math.abs(prev.holdProgressPct - evalRes.holdProgressPct) < 8
          ) {
            return prev;
          }
          return {
            phase: nextPhase,
            holdRemainingSeconds: evalRes.holdRemainingSeconds,
            holdProgressPct: evalRes.holdProgressPct,
          };
        });
      }

      if (prevPhase !== 'holding' && evalRes.nextState.phase === 'holding') {
        playSoundFeedback('start', isSoundActive);
      }

      if (evalRes.shouldTriggerStop) {
        setSmartRescanUi(null);
        lastScanRef.current = {
          code: active.scannedCode || active.nomorResi || active.nomorOrder,
          timestamp: nowMs,
        };
        if (qcResultRef.current?.status === 'mismatch') {
          playSoundFeedback('mismatch_alert', isSoundActive);
          triggerFlash('red');
          smartRescanRef.current = {
            ...evalRes.nextState,
            phase: 'armed',
            holdStartedAtMs: null,
            lastHoldSeenAtMs: null,
          };
          setShowMismatchStopConfirm(true);
          return;
        }
        void finishRecordingAndSave('barcode_stop');
      }
    },
    [finishRecordingAndSave, isSoundActive, triggerFlash]
  );

  const processCameraFrameForSmartStopRef = useRef(
    processCameraFrameForSmartStop
  );
  useEffect(() => {
    processCameraFrameForSmartStopRef.current = processCameraFrameForSmartStop;
  }, [processCameraFrameForSmartStop]);

  // Daftarkan callback pause/resume kamera ke AppHeader bersama
  useEffect(() => {
    if (!onRegisterPhotoPickerHooks) return;
    onRegisterPhotoPickerHooks({
      before: pauseCameraForPhotoPicker,
      after: resumeCameraAfterPhotoPicker,
    });
    return () => {
      onRegisterPhotoPickerHooks(null);
    };
  }, [
    onRegisterPhotoPickerHooks,
    pauseCameraForPhotoPicker,
    resumeCameraAfterPhotoPicker,
  ]);

  useEffect(() => {
    if (!isRecording) {
      setDurationReminderText(null);
    }
  }, [isRecording]);

  /**
   * Pilihan jenis nomor untuk rekaman yang sudah berhenti dengan status "Menunggu jenis nomor"
   */
  const handleSelectUnknownTypeOnLastRecording = (
    rec: RecordingRecord,
    chosenType: 'nomorOrder' | 'nomorResi'
  ) => {
    if (!onUpdateManualRecord) return;
    const code = rec.scannedCode;
    if (chosenType === 'nomorOrder') {
      onUpdateManualRecord(rec.id, code, '');
    } else {
      onUpdateManualRecord(rec.id, '', code);
    }
  };

  const handleDismissWarningDialog = () => {
    setPendingWarningDialog(null);
    pendingWarningDialogRef.current = null;
  };

  const handleBarcodeDetectedRef = useRef(handleBarcodeDetected);
  useEffect(() => {
    handleBarcodeDetectedRef.current = handleBarcodeDetected;
  }, [handleBarcodeDetected]);

  const retryCameraInit = useCallback(() => {
    unlockAudioContext();
    void startKeepAwake();
    setCameraError(null);
    setCameraErrorGuidance(null);
    setCameraRetryCounter((c) => c + 1);
  }, []);

  /**
   * Aktifkan Keep-Awake (Screen Wake Lock + fallback video bisu iOS) selama layar kamera aktif
   */
  useEffect(() => {
    void startKeepAwake();
    return () => {
      void stopKeepAwake();
    };
  }, []);

  // Kamera hanya dibuka saat tombol Scan Mulai ditekan, saat hitung mundur manual, atau saat merekam
  const isCameraOverlayActive =
    isRecording || cameraBoxMode === 'scan' || cameraBoxMode === 'countdown';

  const polaRowsRef = useRef(polaRows);
  useEffect(() => {
    polaRowsRef.current = polaRows;
  }, [polaRows]);

  /**
   * Inisialisasi Satu Kamera Belakang Bersama (facingMode: 'environment') & Pemindai Barcode
   * - Kamera tidak dibuka di tampilan awal ('idle' / 'manual'), baru aktif saat Scan Mulai / Hitung Mundur / Rekam.
   * - Hanya membuka 1 MediaStream untuk preview, pemindai barcode, dan rekaman video sekaligus.
   */
  useEffect(() => {
    if (!isCameraOverlayActive) {
      setCameraReady(false);
      setCameraError(null);
      setCameraErrorGuidance(null);
      return;
    }

    let isMounted = true;
    let scanIntervalTimer: number | null = null;
    let pendingWorkerRafId: number | null = null;
    let frameRequestCounter = 0;

    const onIos = isIOSDevice();
    const { width: targetWidth, height: targetHeight } =
      getTargetCameraDimensions(settings.videoResolution);

    const handleVisibilityOrTrackRecovery = () => {
      if (!isMounted || document.visibilityState !== 'visible') return;
      const stream = mediaStreamRef.current;
      const videoTrack = stream?.getVideoTracks()?.[0];
      if (!videoTrack || videoTrack.readyState === 'ended') {
        if (!isRecordingRef.current) {
          setCameraRetryCounter((c) => c + 1);
        }
      } else if (
        videoPreviewRef.current &&
        videoPreviewRef.current.paused &&
        !isPhotoPickerOpenRef.current
      ) {
        void videoPreviewRef.current.play().catch(() => {});
      }
    };

    document.addEventListener(
      'visibilitychange',
      handleVisibilityOrTrackRecovery
    );

    const handleOrientationFocusReset = () => {
      if (!isMounted) return;
      window.setTimeout(() => {
        if (isMounted && mediaStreamRef.current) {
          void applyContinuousAutofocus(mediaStreamRef.current);
        }
      }, 250);
    };
    window.addEventListener('orientationchange', handleOrientationFocusReset);

    async function initCameraAndScanner() {
      setCameraReady(false);
      setCameraError(null);
      setCameraErrorGuidance(null);
      consecutiveReadRef.current = null;

      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error(
            'Browser perangkat ini tidak mendukung akses kamera.'
          );
        }

        // 1. Cek BarcodeDetector & pre-warm Worker WASM SECARA PARALEL dengan getUserMedia!
        // Di iPhone/Safari (tanpa BarcodeDetector), WASM langsung diunduh & dikompilasi sementara kamera dinyalakan
        // sehingga saat frame pertama tampil, pemindai sudah 100% siap pakai (hemat 400–800ms!).
        type NativeBarcodeDetectorCtor = {
          new (opts?: { formats: string[] }): {
            detect: (
              source: CanvasImageSource
            ) => Promise<Array<{ rawValue: string; format?: string }>>;
          };
          getSupportedFormats?: () => Promise<string[]>;
        };
        const win = window as unknown as {
          BarcodeDetector?: NativeBarcodeDetectorCtor;
        };

        const nativeSupportPromise: Promise<boolean> =
          win.BarcodeDetector &&
          typeof win.BarcodeDetector.getSupportedFormats === 'function'
            ? win.BarcodeDetector.getSupportedFormats()
                .then((supported) => hasRequiredNativeBarcodeFormats(supported))
                .catch(() => false)
            : Promise.resolve(false);

        let prewarmedWorker: Worker | null = null;
        if (!win.BarcodeDetector) {
          try {
            prewarmedWorker = new Worker(
              new URL('../workers/barcodeScanner.worker.ts', import.meta.url),
              { type: 'module' }
            );
            prewarmedWorker.postMessage({
              id: 0,
              width: 0,
              height: 0,
              warmup: true,
            } satisfies ScanFrameWorkerRequest);
          } catch {
            prewarmedWorker = null;
          }
        }

        const videoConstraints: MediaTrackConstraints = {
          facingMode: { ideal: 'environment' },
          width: { ideal: targetWidth, min: Math.min(1280, targetWidth) },
          height: { ideal: targetHeight, min: Math.min(720, targetHeight) },
          frameRate: { ideal: 30, max: 30 },
        };

        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraints,
            audio: true,
          });
        } catch {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              video: {
                facingMode: { ideal: 'environment' },
                width: { ideal: targetWidth },
                height: { ideal: targetHeight },
              },
              audio: false,
            });
          } catch {
            stream = await navigator.mediaDevices.getUserMedia({
              video: { facingMode: { ideal: 'environment' } },
              audio: false,
            });
          }
        }

        if (!isMounted) {
          stream.getTracks().forEach((t) => t.stop());
          if (prewarmedWorker) {
            prewarmedWorker.terminate();
            prewarmedWorker = null;
          }
          return;
        }

        void applyContinuousAutofocus(stream);
        mediaStreamRef.current = stream;
        setTorchSupported(isCameraTorchSupported(stream));
        setTorchEnabled(false);
        if (videoPreviewRef.current) {
          const videoEl = videoPreviewRef.current;
          videoEl.setAttribute('playsinline', 'true');
          videoEl.setAttribute('webkit-playsinline', 'true');
          videoEl.muted = true;
          videoEl.srcObject = stream;
          void videoEl.play().catch(() => {});
        }
        setCameraReady(true);
        void onIos;

        const isFastConfirmBarcode = (raw: string): boolean => {
          const clean = String(raw || '').trim();
          if (clean.length < 6) return false;
          if (isHighConfidenceShippingBarcode(clean)) return true;
          const byPola = detectNumberTypeByPola(clean, polaRowsRef.current);
          return byPola === 'nomorOrder' || byPola === 'nomorResi';
        };

        const resolvePolaType = (code: string) =>
          detectNumberTypeByPola(code, polaRowsRef.current);

        const useNativeFastPath = await nativeSupportPromise;

        if (!isMounted) {
          if (prewarmedWorker) {
            prewarmedWorker.terminate();
            prewarmedWorker = null;
          }
          return;
        }

        if (useNativeFastPath && win.BarcodeDetector) {
          if (prewarmedWorker) {
            prewarmedWorker.terminate();
            prewarmedWorker = null;
          }
          setScannerEngine('native');
          const detector = new win.BarcodeDetector({
            formats: [...REQUIRED_BARCODE_FORMATS],
          });
          let nativeBusy = false;
          let nativeTick = 0;
          const nativeCropCanvas =
            scanCanvasRef.current || document.createElement('canvas');
          scanCanvasRef.current = nativeCropCanvas;
          const nativeCropCtx = nativeCropCanvas.getContext('2d', {
            willReadFrequently: false,
          });

          // ~25 pembacaan per detik (40ms); pilih kandidat barcode pengiriman terbaik agar QR pendek tidak menghalangi resi utama!
          scanIntervalTimer = window.setInterval(async () => {
            if (
              nativeBusy ||
              isProcessingStartScanRef.current ||
              isPhotoPickerOpenRef.current ||
              pendingWarningDialogRef.current ||
              (!isRecordingRef.current && cameraBoxModeRef.current !== 'scan') ||
              !videoPreviewRef.current ||
              videoPreviewRef.current.paused ||
              videoPreviewRef.current.readyState < 2
            ) {
              return;
            }
            nativeBusy = true;
            try {
              const v = videoPreviewRef.current;
              const vw = v.videoWidth || 0;
              const vh = v.videoHeight || 0;
              const useLandscapeCenterZoom =
                vw > vh && nativeCropCtx && nativeTick % 2 === 1;
              nativeTick += 1;

              let detectSource: CanvasImageSource = v;
              if (useLandscapeCenterZoom) {
                const roi = computeBarcodeScanCropRect(
                  vw,
                  vh,
                  0,
                  isRecordingRef.current ? 'recording' : 'scan'
                );
                if (
                  nativeCropCanvas.width !== roi.srcW ||
                  nativeCropCanvas.height !== roi.srcH
                ) {
                  nativeCropCanvas.width = roi.srcW;
                  nativeCropCanvas.height = roi.srcH;
                }
                nativeCropCtx.drawImage(
                  v,
                  roi.srcX,
                  roi.srcY,
                  roi.srcW,
                  roi.srcH,
                  0,
                  0,
                  roi.srcW,
                  roi.srcH
                );
                detectSource = nativeCropCanvas;
              }

              const results = await detector.detect(detectSource);
              const detectedEntries = (results || [])
                .map((r) => ({
                  code: String(r.rawValue || '').trim(),
                  format: r.format,
                }))
                .filter((r) => r.code.length > 0);
              const allDetected = detectedEntries.map((r) => r.code);
              const detectedRaw = pickBestShippingBarcode(
                detectedEntries,
                resolvePolaType
              );
              if (isRecordingRef.current) {
                processCameraFrameForSmartStopRef.current(allDetected);
              }
              if (detectedRaw) {
                if (
                  !isRecordingRef.current &&
                  isFastConfirmBarcode(detectedRaw)
                ) {
                  consecutiveReadRef.current = null;
                  void handleBarcodeDetectedRef.current(detectedRaw, 'camera');
                } else {
                  const evalRes = evaluateConsecutiveBarcodeRead(
                    detectedRaw,
                    consecutiveReadRef.current,
                    Date.now()
                  );
                  consecutiveReadRef.current = evalRes.nextState;
                  if (evalRes.confirmedCode) {
                    void handleBarcodeDetectedRef.current(
                      evalRes.confirmedCode,
                      'camera'
                    );
                  }
                }
              }
            } catch {
              // Abaikan frame error sesekali
            } finally {
              nativeBusy = false;
            }
          }, 40);
        } else {
          // 2. Jalur lintas browser untuk Safari iPhone & PWA: Web Worker zxing-wasm (+ fallback @zxing/library JS)
          setScannerEngine('worker-wasm');
          const worker =
            prewarmedWorker ||
            new Worker(
              new URL('../workers/barcodeScanner.worker.ts', import.meta.url),
              { type: 'module' }
            );
          scanWorkerRef.current = worker;
          scanWorkerBusyRef.current = false;

          const offscreenCanvas =
            scanCanvasRef.current || document.createElement('canvas');
          scanCanvasRef.current = offscreenCanvas;
          const offscreenCtx = offscreenCanvas.getContext('2d', {
            willReadFrequently: true,
          });

          const dispatchWorkerFrame = () => {
            if (!isMounted) return;
            if (
              scanWorkerBusyRef.current &&
              scanWorkerBusySinceRef.current > 0 &&
              Date.now() - scanWorkerBusySinceRef.current > 1800
            ) {
              // Watchdog: buka kunci jika worker kehilangan respons pada Safari iOS
              scanWorkerBusyRef.current = false;
              scanWorkerBusySinceRef.current = 0;
            }
            if (
              scanWorkerBusyRef.current ||
              isProcessingStartScanRef.current ||
              !scanWorkerRef.current ||
              !offscreenCtx ||
              isPhotoPickerOpenRef.current ||
              pendingWarningDialogRef.current ||
              (!isRecordingRef.current && cameraBoxModeRef.current !== 'scan') ||
              !videoPreviewRef.current ||
              videoPreviewRef.current.paused ||
              videoPreviewRef.current.readyState < 2
            ) {
              return;
            }

            const v = videoPreviewRef.current;
            const vw = v.videoWidth;
            const vh = v.videoHeight;
            if (!vw || !vh) return;

            const isScanningStart = !isRecordingRef.current;
            const { srcX, srcY, srcW, srcH, scanW, scanH } =
              computeBarcodeScanCropRect(
                vw,
                vh,
                frameRequestCounter,
                isScanningStart ? 'scan' : 'recording'
              );

            if (
              offscreenCanvas.width !== scanW ||
              offscreenCanvas.height !== scanH
            ) {
              offscreenCanvas.width = scanW;
              offscreenCanvas.height = scanH;
            }

            try {
              offscreenCtx.drawImage(
                v,
                srcX,
                srcY,
                srcW,
                srcH,
                0,
                0,
                scanW,
                scanH
              );
              const imgData = offscreenCtx.getImageData(0, 0, scanW, scanH);
              frameRequestCounter += 1;
              scanWorkerBusyRef.current = true;
              scanWorkerBusySinceRef.current = Date.now();
              const reqPayload: ScanFrameWorkerRequest = {
                id: frameRequestCounter,
                width: scanW,
                height: scanH,
                buffer: imgData.data.buffer,
                fastMode: isScanningStart,
              };
              scanWorkerRef.current.postMessage(reqPayload, [
                imgData.data.buffer,
              ]);
            } catch {
              scanWorkerBusyRef.current = false;
              scanWorkerBusySinceRef.current = 0;
            }
          };

          const scheduleImmediateNextFrame = () => {
            if (!isMounted || pendingWorkerRafId !== null) return;
            pendingWorkerRafId = window.requestAnimationFrame(() => {
              pendingWorkerRafId = null;
              dispatchWorkerFrame();
            });
          };

          worker.onmessage = (
            event: MessageEvent<ScanFrameWorkerResponse>
          ) => {
            scanWorkerBusyRef.current = false;
            scanWorkerBusySinceRef.current = 0;
            const resp = event.data;
            if (!isMounted || !resp) return;
            if (resp.warmedUp) {
              scheduleImmediateNextFrame();
              return;
            }
            if (resp.engine) {
              setScannerEngine(resp.engine);
            }
            const frameCodes =
              Array.isArray(resp.codes) && resp.codes.length > 0
                ? resp.codes
                : resp.code
                ? [resp.code]
                : [];
            if (isRecordingRef.current) {
              processCameraFrameForSmartStopRef.current(frameCodes);
            }
            const bestCode = pickBestShippingBarcode(frameCodes, resolvePolaType);
            let triggeredStart = false;
            if (bestCode) {
              if (
                !isRecordingRef.current &&
                isFastConfirmBarcode(bestCode)
              ) {
                consecutiveReadRef.current = null;
                triggeredStart = true;
                void handleBarcodeDetectedRef.current(bestCode, 'camera');
              } else {
                const evalRes = evaluateConsecutiveBarcodeRead(
                  bestCode,
                  consecutiveReadRef.current,
                  Date.now()
                );
                consecutiveReadRef.current = evalRes.nextState;
                if (evalRes.confirmedCode) {
                  triggeredStart = !isRecordingRef.current;
                  void handleBarcodeDetectedRef.current(
                    evalRes.confirmedCode,
                    'camera'
                  );
                }
              }
            }
            // Saat mode scan awal dan belum terkunci, langsung kirim frame berikutnya pada rAF (hilangkan jeda idle setInterval!)
            if (!triggeredStart && !isRecordingRef.current) {
              scheduleImmediateNextFrame();
            }
          };

          worker.onerror = () => {
            scanWorkerBusyRef.current = false;
            scanWorkerBusySinceRef.current = 0;
          };

          // Langsung mulai pompa frame pertama + watchdog interval 85ms (untuk saat video mulai play / mode recording)
          scheduleImmediateNextFrame();
          scanIntervalTimer = window.setInterval(dispatchWorkerFrame, 85);
        }
      } catch (err) {
        if (!isMounted) return;
        const errName = err instanceof Error ? err.name : '';
        const errMsg = err instanceof Error ? err.message : String(err || '');
        const inApp = detectInAppBrowser();
        const guidance = classifyCameraStartupError(errName, errMsg, {
          isIOS: isIOSDevice(),
          isInAppBrowser: inApp.isInApp,
          isStandalonePwa: isStandalonePwa(),
          inAppName: inApp.name,
        });

        setCameraErrorGuidance(guidance);
        setCameraError(guidance.message);
      }
    }

    void initCameraAndScanner();

    return () => {
      isMounted = false;
      document.removeEventListener(
        'visibilitychange',
        handleVisibilityOrTrackRecovery
      );
      window.removeEventListener('orientationchange', handleOrientationFocusReset);
      if (pendingWorkerRafId !== null) {
        window.cancelAnimationFrame(pendingWorkerRafId);
        pendingWorkerRafId = null;
      }
      if (scanIntervalTimer !== null) {
        window.clearInterval(scanIntervalTimer);
      }
      if (scanWorkerRef.current) {
        scanWorkerRef.current.terminate();
        scanWorkerRef.current = null;
      }
      scanWorkerBusyRef.current = false;
      if (timerIntervalRef.current) {
        window.clearInterval(timerIntervalRef.current);
      }
      stopRotatedCanvasPipeline();
      setTorchSupported(false);
      setTorchEnabled(false);
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
      }
    };
  }, [
    isCameraOverlayActive,
    settings.videoResolution,
    cameraRetryCounter,
    stopRotatedCanvasPipeline,
  ]);

  // Dukungan scanner barcode fisik USB (keyboard wedge) saat fokus tidak berada di input
  useEffect(() => {
    let keyBuffer = '';
    let lastKeyTime = 0;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (
        pendingWarningDialogRef.current ||
        (!isRecordingRef.current &&
          cameraBoxModeRef.current !== 'scan' &&
          cameraBoxModeRef.current !== 'idle')
      ) {
        return;
      }

      const now = Date.now();
      if (now - lastKeyTime > 120) {
        keyBuffer = '';
      }
      lastKeyTime = now;

      if (e.key === 'Enter') {
        if (keyBuffer.trim().length >= 5) {
          const captured = keyBuffer.trim();
          keyBuffer = '';
          void handleBarcodeDetectedRef.current(captured, 'usb');
        } else {
          keyBuffer = '';
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        keyBuffer += e.key;
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, []);

  const handleStartFullscreenScan = useCallback(() => {
    unlockAudioContext();
    void startKeepAwake();
    clearDuplicateScanBanner();
    setManualError('');
    setCameraError(null);
    setCameraErrorGuidance(null);
    setCameraBoxMode('scan');
  }, [clearDuplicateScanBanner]);

  const handleCloseFullscreenScan = useCallback(() => {
    clearDuplicateScanBanner();
    setCameraError(null);
    setCameraErrorGuidance(null);
    setCameraBoxMode('idle');
  }, [clearDuplicateScanBanner]);

  const handleOpenManualBox = useCallback(() => {
    unlockAudioContext();
    setManualError('');
    setManualBarcodeInput('');
    setCameraBoxMode('manual');
    window.setTimeout(() => {
      manualInputRef.current?.focus();
    }, 20);
  }, []);

  const handleCancelManualOrCountdown = useCallback(() => {
    if (countdownIntervalRef.current !== null) {
      window.clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    pendingCountdownOrderRef.current = null;
    setManualError('');
    setCameraBoxMode('idle');
  }, []);

  const startManualCountdown = useCallback(
    (codeLabel: string, matched: MatchedOrder) => {
      if (countdownIntervalRef.current !== null) {
        window.clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
      }
      pendingCountdownOrderRef.current = matched;
      setCountdownCode(codeLabel);
      setCountdownSeconds(5);
      setCameraBoxMode('countdown');

      let remaining = 5;
      countdownIntervalRef.current = window.setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          if (countdownIntervalRef.current !== null) {
            window.clearInterval(countdownIntervalRef.current);
            countdownIntervalRef.current = null;
          }
          const orderToStart = pendingCountdownOrderRef.current;
          pendingCountdownOrderRef.current = null;
          setCameraBoxMode('scan');
          if (orderToStart) {
            initialScanFrameRef.current = captureLiveCameraFrame();
            followUpScanFrameRef.current = null;
            void beginRecordingForOrder(orderToStart);
          }
        } else {
          setCountdownSeconds(remaining);
        }
      }, 1000);
    },
    [beginRecordingForOrder]
  );

  const handleManualSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      unlockAudioContext();
      const code = manualBarcodeInput.trim().toUpperCase();
      if (!code) {
        setManualError('Isi nomor order atau resi dulu.');
        return;
      }

      if (isRecordingRef.current) {
        setManualBarcodeInput('');
        setCameraBoxMode('scan');
        await handleBarcodeDetected(code);
        return;
      }

      const currentRows = orderRows;
      const lower = code.toLowerCase();
      const foundInLocal = currentRows.some(
        (r) =>
          (r.nomorOrder && r.nomorOrder.trim().toLowerCase() === lower) ||
          (r.nomorResi && r.nomorResi.trim().toLowerCase() === lower)
      );
      if (!foundInLocal && Date.now() - lastBgOrderRefreshMsRef.current > 45_000) {
        lastBgOrderRefreshMsRef.current = Date.now();
        void onRefreshOrderRows().catch(() => {});
      }

      const evaluation = evaluateScanStartSafety(
        code,
        currentRows,
        recordings,
        polaRows
      );

      if (
        evaluation.warningType === 'ALREADY_RECORDED' &&
        evaluation.alreadyRecordedInfo
      ) {
        playSoundFeedback('warning', isSoundActive);
        triggerFlash('red');
        const info = evaluation.alreadyRecordedInfo;
        setManualError(
          `Sudah pernah direkam (${info.namaPacker} · ${formatDateStringToDDMMYYYY(
            info.tanggalPacking
          )})`
        );
        return;
      }

      if (evaluation.warningType === 'SHARED_RESI_MULTIPLE_ORDERS') {
        playSoundFeedback('warning', isSoundActive);
        triggerFlash('amber');
        setCameraBoxMode('idle');
        setPendingWarningDialog(evaluation);
        return;
      }

      setManualError('');
      setManualBarcodeInput('');
      startManualCountdown(code, evaluation.matchedOrder);
    },
    [
      manualBarcodeInput,
      handleBarcodeDetected,
      orderRows,
      onRefreshOrderRows,
      recordings,
      polaRows,
      isSoundActive,
      triggerFlash,
      startManualCountdown,
    ]
  );

  const [todayWibDate, setTodayWibDate] = useState<string>(
    () => getWibDateTimeParts(new Date()).tanggalDDMMYYYY
  );

  useEffect(() => {
    const timer = window.setInterval(() => {
      const current = getWibDateTimeParts(new Date()).tanggalDDMMYYYY;
      setTodayWibDate((prev) => (prev === current ? prev : current));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const successfulPackages = useMemo(() => {
    void todayWibDate;
    return buildTodaysSuccessfulPackagesList(
      orderRows,
      recordings,
      activePackerName,
      activePackerRole
    );
  }, [orderRows, recordings, activePackerName, activePackerRole, todayWibDate]);

  const highlightedKeySet = useMemo(
    () => new Set(realtimeHighlightedKeys),
    [realtimeHighlightedKeys]
  );

  // Jaga agar onSwapRecordingType tetap terhubung tanpa warning unused jika dipanggil
  void onSwapRecordingType;

  const cancelTargetLabel = activeOrder
    ? activeOrder.nomorOrder || activeOrder.nomorResi || activeOrder.scannedCode
    : '';

  const frameBorderClass =
    flashColor === 'green'
      ? 'border-emerald-500 shadow-[0_0_20px_rgba(16,185,129,0.35)]'
      : flashColor === 'red'
      ? 'border-red-500 shadow-[0_0_20px_rgba(239,68,68,0.4)]'
      : flashColor === 'amber'
      ? 'border-orange-500 shadow-[0_0_20px_rgba(249,115,22,0.35)]'
      : isRecording
      ? 'border-red-500'
      : 'border-neutral-200 dark:border-neutral-800';

  const activeBoxState = isRecording
    ? 'pR'
    : cameraBoxMode === 'manual'
    ? 'pM'
    : cameraBoxMode === 'countdown'
    ? 'pC'
    : cameraBoxMode === 'scan' && cameraError
    ? 'pE'
    : cameraBoxMode === 'scan'
    ? 'pS'
    : 'pA';

  const verifiedProductIndexSet = useMemo(
    () => new Set(verifiedProductIndices),
    [verifiedProductIndices]
  );

  const prevVerifiedCountRef = useRef(0);
  useEffect(() => {
    if (!isRecording) {
      prevVerifiedCountRef.current = 0;
      return;
    }
    const currentCount = verifiedProductIndexSet.size;
    if (currentCount > prevVerifiedCountRef.current && qcLabelItems.length > 0) {
      if (currentCount >= qcLabelItems.length) {
        playSoundFeedback('pickup_ok', isSoundActive);
        triggerHaptic('stop');
      } else {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          try {
            navigator.vibrate(45);
          } catch {
            // ignore unsupported haptic
          }
        }
      }
    }
    prevVerifiedCountRef.current = currentCount;
  }, [isRecording, verifiedProductIndexSet.size, qcLabelItems.length, isSoundActive]);

  const handleToggleTorch = useCallback(async () => {
    const nextState = !torchEnabled;
    const ok = await setCameraTorch(mediaStreamRef.current, nextState);
    if (ok) {
      setTorchEnabled(nextState);
    }
  }, [torchEnabled]);

  void isCameraPausedForPhotoPicker;
  void frameBorderClass;

  return (
    <div
      data-testid="scanner-recorder-root"
      data-camera-box-state={activeBoxState}
      data-fullscreen-recording={isRecording ? 'true' : 'false'}
      className="flex-1 min-h-0 h-full w-full flex flex-col gap-3 overflow-hidden"
    >
      {/* =====================================================================
          TAMPILAN AWAL REKAM (TANPA KOTAK KAMERA):
          Cukup tombol "Scan Mulai" & "Input Manual" (atau form input manual saat dibuka)
          ===================================================================== */}
      <div className="shrink-0">
        {cameraBoxMode === 'manual' && !isRecording ? (
          <form
            data-testid="camera-manual-panel"
            onSubmit={handleManualSubmit}
            className="w-full max-w-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4 shadow-xs flex flex-col gap-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="manualBarcodeInputField"
                className="text-xs font-bold text-neutral-800 dark:text-neutral-200"
              >
                Input Manual Nomor Order / Resi
              </label>
              <button
                type="button"
                aria-label="Tutup input manual"
                onClick={handleCancelManualOrCountdown}
                className="w-7 h-7 rounded-lg text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              id="manualBarcodeInputField"
              ref={manualInputRef}
              type="text"
              autoComplete="off"
              data-testid="manual-barcode-input"
              value={manualBarcodeInput}
              onChange={(e) => {
                setManualBarcodeInput(e.target.value);
                if (manualError) setManualError('');
              }}
              placeholder="Ketik nomor order atau resi"
              className="w-full h-11 px-3.5 rounded-xl bg-neutral-50 dark:bg-neutral-950 text-neutral-900 dark:text-white border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 focus:outline-none font-mono text-sm placeholder:text-neutral-400 dark:placeholder:text-neutral-500"
            />
            {manualError && (
              <div
                data-testid="manual-input-error"
                className="text-xs text-red-600 dark:text-red-400 font-medium leading-snug"
              >
                {manualError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-0.5">
              <button
                type="button"
                data-testid="manual-cancel-btn"
                onClick={handleCancelManualOrCountdown}
                className="h-10 px-4 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 text-xs font-semibold cursor-pointer transition-colors"
              >
                Batal
              </button>
              <button
                type="submit"
                data-testid="manual-barcode-submit"
                className="h-10 px-5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold text-xs cursor-pointer transition-colors"
              >
                Simpan
              </button>
            </div>
          </form>
        ) : (
          <div
            data-testid="camera-standby-panel"
            className="grid grid-cols-2 gap-2.5 sm:max-w-md"
          >
            <div data-testid="camera-viewfinder-container" className="min-w-0">
              <button
                type="button"
                data-testid="standby-scan-mode-btn"
                onClick={handleStartFullscreenScan}
                className="w-full min-h-[52px] px-4 rounded-xl bg-orange-500 hover:bg-orange-600 active:scale-[0.99] text-white font-bold text-sm inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-all whitespace-nowrap"
              >
                <ScanBarcode className="w-5 h-5 shrink-0" />
                <span>Scan Mulai</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="standby-manual-mode-btn"
              onClick={handleOpenManualBox}
              className="w-full min-h-[52px] px-4 rounded-xl bg-white dark:bg-neutral-900 hover:bg-neutral-50 dark:hover:bg-neutral-800 active:scale-[0.99] border border-neutral-200 dark:border-neutral-700 text-neutral-800 dark:text-neutral-100 font-semibold text-sm inline-flex items-center justify-center gap-2 cursor-pointer transition-all whitespace-nowrap"
            >
              <Keyboard className="w-5 h-5 shrink-0 text-neutral-500 dark:text-neutral-400" />
              <span>Input Manual</span>
            </button>
          </div>
        )}

        {/* Banner Peringatan Scan Ganda (saat scan USB terjadi di layar awal) */}
        {duplicateScanBanner && !isCameraOverlayActive && (
          <div
            key={duplicateScanBanner.key}
            data-testid="duplicate-scan-banner"
            role="status"
            aria-live="assertive"
            className="mt-2.5 max-w-md rounded-xl bg-neutral-950 border-2 border-orange-500 text-white shadow-lg overflow-hidden"
          >
            <div className="px-3 pt-2 pb-1.5 space-y-1">
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-orange-400 shrink-0 mt-0.5" />
                <div
                  data-testid="duplicate-scan-banner-title"
                  className="text-[11px] font-bold text-orange-300 leading-tight"
                >
                  PERINGATAN SCAN GANDA - Order ini sudah pernah direkam
                </div>
              </div>
              <div className="flex items-center justify-between text-[11px] text-neutral-200">
                <span className="font-mono text-orange-300 font-bold">
                  {duplicateScanBanner.nomorOrder || duplicateScanBanner.nomorResi}
                </span>
                <span>
                  {duplicateScanBanner.namaPacker} ·{' '}
                  {formatDateStringToDDMMYYYY(duplicateScanBanner.tanggalPacking)}
                </span>
              </div>
            </div>
            <div
              data-testid="duplicate-scan-progress-bar"
              className="w-full h-1 bg-neutral-900 overflow-hidden"
            >
              <div
                data-testid="duplicate-scan-progress-fill"
                className="h-full bg-orange-500 transition-[width] duration-75 ease-linear"
                style={{ width: `${duplicateBannerRemainingPct}%` }}
              />
            </div>
          </div>
        )}

        {/* Toast Singkat di Layar Awal */}
        {cameraToast && !isCameraOverlayActive && !duplicateScanBanner && (
          <div
            data-testid="camera-inline-toast"
            className={`mt-2.5 max-w-md px-3.5 py-2 rounded-xl text-xs font-semibold border ${
              cameraToast.type === 'warning'
                ? 'bg-orange-50 dark:bg-orange-950/60 border-orange-300 dark:border-orange-700 text-orange-800 dark:text-orange-200'
                : 'bg-neutral-100 dark:bg-neutral-800 border-neutral-200 dark:border-neutral-700 text-neutral-800 dark:text-neutral-100'
            }`}
          >
            {cameraToast.text}
          </div>
        )}
      </div>

      {/* =====================================================================
          OVERLAY KAMERA FULLSCREEN (Hanya muncul saat Scan Mulai / Countdown / Rekam)
          ===================================================================== */}
      {isCameraOverlayActive && (
        <div
          data-testid="fullscreen-camera-overlay"
          data-scanner-engine={scannerEngine}
          data-box-state={activeBoxState}
          className="fixed inset-0 z-50 w-full h-dvh bg-black overflow-hidden"
        >
          {/* Stream Video Kamera Belakang */}
          <video
            ref={videoPreviewRef}
            playsInline
            muted
            autoPlay
            className="w-full h-full object-cover"
          />

          {/* STATE pS: Kamera Fullscreen Siap Scan Barcode Order / Resi */}
          {activeBoxState === 'pS' && (
            <div
              data-testid="camera-active-scan-panel"
              className="absolute inset-0 z-20 flex flex-col justify-between pointer-events-none"
            >
              {/* Scrim Atas: Status Scan + Tombol Tutup (aman di bawah Dynamic Island / notch iPhone & kompak saat landscape) */}
              <div className="w-full bg-gradient-to-b from-black/85 via-black/45 to-transparent px-4 pt-[max(calc(env(safe-area-inset-top)+14px),3.75rem)] sm:pt-5 pb-8 landscape:pt-3 landscape:pb-3 pointer-events-auto">
                <div className="max-w-2xl mx-auto w-full flex items-center justify-between gap-3">
                  <div className="inline-flex items-center gap-2 bg-neutral-950/80 backdrop-blur-md border border-white/15 px-3 py-2 rounded-full text-xs font-semibold text-white">
                    <ScanBarcode className="w-4 h-4 text-orange-400 shrink-0" />
                    <span>
                      {cameraReady
                        ? 'Arahkan ke barcode Order / Resi'
                        : 'Menyiapkan kamera...'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {torchSupported && (
                      <button
                        type="button"
                        data-testid="scanner-torch-btn"
                        aria-label={torchEnabled ? 'Matikan senter' : 'Nyalakan senter'}
                        aria-pressed={torchEnabled}
                        onClick={() => void handleToggleTorch()}
                        className={`h-11 w-11 rounded-xl backdrop-blur-md border inline-flex items-center justify-center cursor-pointer transition-colors shrink-0 ${
                          torchEnabled
                            ? 'bg-amber-400/95 border-amber-200 text-neutral-950 shadow-lg'
                            : 'bg-neutral-950/85 hover:bg-neutral-900 border-white/25 text-white'
                        }`}
                      >
                        {torchEnabled ? (
                          <Flashlight className="w-4 h-4" />
                        ) : (
                          <FlashlightOff className="w-4 h-4" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="close-fullscreen-scanner-btn"
                      aria-label="Tutup kamera"
                      onClick={handleCloseFullscreenScan}
                      className="h-11 px-4 rounded-xl bg-neutral-950/85 hover:bg-neutral-900 active:bg-neutral-800 backdrop-blur-md border border-white/25 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
                    >
                      <X className="w-4 h-4" />
                      <span>Tutup</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Bingkai Panduan Scan di Tengah (adaptif Portrait & Landscape agar selaras dengan area baca) */}
              <div className="flex-1 min-h-0 flex items-center justify-center px-8 landscape:px-12">
                <div className="relative w-full max-w-[280px] aspect-[4/3] landscape:max-w-[440px] landscape:h-[48dvh] landscape:aspect-auto rounded-2xl border border-white/20">
                  <span className="absolute -top-0.5 -left-0.5 w-7 h-7 border-t-3 border-l-3 border-orange-500 rounded-tl-xl" />
                  <span className="absolute -top-0.5 -right-0.5 w-7 h-7 border-t-3 border-r-3 border-orange-500 rounded-tr-xl" />
                  <span className="absolute -bottom-0.5 -left-0.5 w-7 h-7 border-b-3 border-l-3 border-orange-500 rounded-bl-xl" />
                  <span className="absolute -bottom-0.5 -right-0.5 w-7 h-7 border-b-3 border-r-3 border-orange-500 rounded-br-xl" />
                </div>
              </div>

              {/* Scrim Bawah: Keterangan Otomatis + Fallback Input Manual */}
              <div className="w-full bg-gradient-to-t from-black/85 via-black/50 to-transparent px-4 pt-6 pb-[max(calc(env(safe-area-inset-bottom)+20px),1.75rem)] landscape:pt-2 landscape:pb-3 pointer-events-auto">
                <div className="max-w-md landscape:max-w-2xl mx-auto w-full flex flex-col items-center gap-3 landscape:flex-row landscape:justify-center landscape:gap-4">
                  <p className="text-xs text-neutral-200 text-center font-medium">
                    Resi, nomor order, dan produk dari POS Pancake dimuat otomatis
                  </p>
                  <button
                    type="button"
                    data-testid="scanner-switch-manual-btn"
                    onClick={handleOpenManualBox}
                    className="h-11 px-5 rounded-xl bg-neutral-950/85 hover:bg-neutral-900 border border-white/20 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors shrink-0 whitespace-nowrap"
                  >
                    <Keyboard className="w-4 h-4 text-orange-400" />
                    <span>Input Manual</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* STATE pE: Kamera Gagal Dibuka */}
          {activeBoxState === 'pE' && (
            <div
              data-testid="camera-error-overlay"
              className="absolute inset-0 z-20 bg-neutral-950 flex flex-col items-center justify-center gap-3 p-6 text-center"
            >
              <CameraOff className="w-9 h-9 text-red-400 shrink-0" />

              {cameraErrorGuidance?.showOpenInSafariBanner && (
                <div
                  data-testid="open-in-safari-banner"
                  className="px-2.5 py-0.5 rounded-md bg-orange-500 text-white font-bold text-[11px] uppercase tracking-wide shrink-0"
                >
                  Buka di Safari
                </div>
              )}

              <div
                data-testid="camera-error-title"
                className="text-sm sm:text-base font-semibold text-white leading-snug max-w-sm"
              >
                {cameraErrorGuidance?.title || 'Kamera gagal dibuka'}
              </div>

              <p
                data-testid="camera-error-message"
                className="text-xs text-neutral-400 leading-relaxed max-w-sm"
              >
                {cameraErrorGuidance?.message || cameraError}
              </p>

              <div className="flex flex-wrap items-center justify-center gap-2 pt-2 shrink-0">
                <button
                  type="button"
                  data-testid="retry-camera-btn"
                  onClick={retryCameraInit}
                  className="h-10 px-4 rounded-xl bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-100 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                  <span>Coba lagi</span>
                </button>
                <button
                  type="button"
                  data-testid="error-manual-btn"
                  onClick={handleOpenManualBox}
                  className="h-10 px-4 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Keyboard className="w-3.5 h-3.5 shrink-0" />
                  <span>Input Manual</span>
                </button>
                <button
                  type="button"
                  data-testid="error-close-camera-btn"
                  onClick={handleCloseFullscreenScan}
                  className="h-10 px-4 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 font-semibold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <X className="w-3.5 h-3.5 shrink-0" />
                  <span>Tutup</span>
                </button>
              </div>
            </div>
          )}

          {/* STATE pC: Hitung Mundur 5 Detik Sebelum Mulai Rekam Manual */}
          {activeBoxState === 'pC' && (
            <div
              data-testid="camera-countdown-panel"
              className="absolute inset-0 z-20 bg-neutral-950/90 backdrop-blur-sm flex flex-col items-center justify-center gap-2.5 p-6 text-center"
            >
              <div className="text-xs text-neutral-300 font-medium">
                Rekaman mulai dalam
              </div>
              <div
                data-testid="manual-countdown-number"
                className="text-[64px] font-bold text-orange-500 leading-none tabular-nums"
              >
                {countdownSeconds}
              </div>
              <div
                data-testid="manual-countdown-code"
                className="font-mono text-sm font-semibold text-white truncate max-w-full"
              >
                {countdownCode}
              </div>
              <button
                type="button"
                data-testid="countdown-cancel-btn"
                onClick={handleCancelManualOrCountdown}
                className="mt-3 h-10 px-5 rounded-xl bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-200 text-xs font-semibold cursor-pointer transition-colors"
              >
                Batal
              </button>
            </div>
          )}

          {/* STATE pR: LAYAR REKAM FULLSCREEN — Overlay REC, Alert Beda Barang, Kartu Gabungan Order/Resi/Produk, & STOP DARURAT */}
          {activeBoxState === 'pR' && activeOrder && (
            <div
              data-testid="camera-recording-panel"
              className="absolute inset-0 z-20 flex flex-col justify-between pointer-events-none"
            >
              {/* Scrim Atas: Timer REC + Label Perangkat + Pengingat + Alert Ketidaksesuaian (aman di bawah Dynamic Island iPhone & ringkas saat landscape) */}
              <div className="w-full bg-gradient-to-b from-black/85 via-black/45 to-transparent pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))] pt-[max(calc(env(safe-area-inset-top)+14px),3.75rem)] sm:pt-5 pb-6 space-y-2 landscape:pt-2 landscape:pb-2 landscape:space-y-1.5">
                <div className="max-w-2xl mx-auto w-full flex items-center justify-between gap-2">
                  <div
                    data-testid="rec-timer-badge"
                    className="inline-flex items-center gap-2 bg-neutral-950/85 backdrop-blur-md border border-red-500/80 px-3 py-1.5 rounded-full text-sm text-white shadow-lg shrink-0 whitespace-nowrap"
                  >
                    <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse shrink-0" />
                    <span className="font-bold tracking-wide">REC</span>
                    <span
                      data-testid="recording-elapsed-timer"
                      className="font-mono font-bold tabular-nums"
                    >
                      {formatDurationMMSS(elapsedSeconds)}
                    </span>
                  </div>

                  <div className="flex items-start gap-2 min-w-0 shrink-0">
                    {torchSupported && (
                      <button
                        type="button"
                        data-testid="recording-torch-btn"
                        aria-label={torchEnabled ? 'Matikan senter' : 'Nyalakan senter'}
                        aria-pressed={torchEnabled}
                        onClick={() => void handleToggleTorch()}
                        className={`pointer-events-auto h-9 w-9 rounded-full backdrop-blur-md border inline-flex items-center justify-center cursor-pointer transition-colors shrink-0 ${
                          torchEnabled
                            ? 'bg-amber-400/95 border-amber-200 text-neutral-950 shadow-md'
                            : 'bg-neutral-950/75 hover:bg-neutral-900 border-white/20 text-white'
                        }`}
                      >
                        {torchEnabled ? (
                          <Flashlight className="w-4 h-4" />
                        ) : (
                          <FlashlightOff className="w-4 h-4" />
                        )}
                      </button>
                    )}
                    <div className="flex flex-col items-end gap-1 min-w-0 shrink-0">
                      <span
                        data-testid="recording-device-label"
                        className="text-xs font-medium text-neutral-100 bg-neutral-950/75 backdrop-blur-md border border-white/15 px-3 py-1 rounded-full truncate max-w-[180px]"
                      >
                        {settings.deviceName || 'Perangkat'}
                      </span>
                      <span
                        data-testid="recording-live-wib-timestamp"
                        className="font-mono text-[11px] font-semibold text-amber-200 bg-neutral-950/75 backdrop-blur-md border border-white/15 px-2.5 py-0.5 rounded-full tabular-nums whitespace-nowrap"
                      >
                        {liveWibClock}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Hitung Mundur Scan Ulang Pintar (Tahan Label 2 Detik untuk Selesai) */}
                {smartRescanUi?.phase === 'holding' && (
                  <div
                    data-testid="smart-rescan-hold-banner"
                    role="status"
                    aria-live="assertive"
                    className="max-w-md mx-auto w-full rounded-xl bg-emerald-950/92 backdrop-blur-md border border-emerald-400/80 text-white px-3.5 py-2 shadow-xl space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs font-bold">
                      <span className="inline-flex items-center gap-1.5 text-emerald-200">
                        <ScanBarcode className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span>Scan ulang · Tahan label untuk selesai</span>
                      </span>
                      <span className="font-mono text-emerald-300 tabular-nums shrink-0">
                        {smartRescanUi.holdRemainingSeconds ?? 1}d
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
                      <div
                        className="h-full bg-emerald-400 transition-[width] duration-150 ease-linear"
                        style={{ width: `${smartRescanUi.holdProgressPct}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Panduan singkat 4 detik pertama agar packer tahu label resi aman tampil full di layar */}
                {elapsedSeconds <= 4 &&
                  !durationReminderText &&
                  smartRescanUi?.phase !== 'holding' && (
                    <div
                      data-testid="recording-claim-safe-hint"
                      className="max-w-md mx-auto w-fit rounded-full bg-neutral-950/75 backdrop-blur-md border border-white/15 text-neutral-100 px-3 py-1 text-[11px] font-medium shadow"
                    >
                      {settings.stopByScanEnabled !== false
                        ? 'Tunjukkan resi penuh · Scan ulang 1d saat selesai'
                        : 'Tunjukkan resi penuh · Tekan Stop saat selesai'}
                    </div>
                  )}

                {/* Indikator halus ketika Smart Re-Scan Stop sudah siap (armed) */}
                {elapsedSeconds > 4 &&
                  settings.stopByScanEnabled !== false &&
                  smartRescanUi?.phase === 'armed' &&
                  !durationReminderText &&
                  !(qcResult?.status === 'mismatch' && !qcMismatchBannerDismissed) && (
                    <div
                      data-testid="smart-rescan-armed-hint"
                      className="max-w-md mx-auto w-fit rounded-full bg-emerald-950/75 backdrop-blur-md border border-emerald-400/40 text-emerald-200 px-3 py-1 text-[11px] font-medium shadow inline-flex items-center gap-1.5"
                    >
                      <ScanBarcode className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span>Siap scan ulang label untuk selesai</span>
                    </div>
                  )}

                {/* Pengingat Durasi Setiap 2 Menit */}
                {durationReminderText && (
                  <div
                    data-testid="recording-2min-reminder"
                    role="status"
                    aria-live="assertive"
                    className="max-w-md mx-auto w-full rounded-xl bg-neutral-950/90 border border-orange-400/80 text-orange-100 px-3.5 py-2 shadow-xl flex items-center gap-2 text-xs font-semibold"
                  >
                    <Bell className="w-4 h-4 text-orange-400 shrink-0" />
                    <span className="leading-snug">{durationReminderText}</span>
                  </div>
                )}

                {/* NOTIF RINGKAS SAAT PRODUK SALAH (TIDAK MENUTUPI LAYAR KAMERA) */}
                {qcResult?.status === 'mismatch' && !qcMismatchBannerDismissed && (
                  <div
                    data-testid="recording-mismatch-alert-overlay"
                    role="alert"
                    aria-live="assertive"
                    className="pointer-events-auto max-w-sm landscape:max-w-2xl mx-auto w-full rounded-xl bg-neutral-950/90 backdrop-blur-md border border-red-500/90 text-white px-2.5 py-2 shadow-xl space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <AlertTriangle className="w-4 h-4 text-red-400 animate-pulse shrink-0" />
                        <div className="text-[11px] font-black uppercase tracking-wide text-red-400 truncate">
                          PRODUK SALAH!
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          data-testid="recording-recheck-items-btn"
                          disabled={isCheckingItemsLive}
                          onClick={() => void handleCheckItemsFromLiveCamera({ autoCheck: false })}
                          className="h-6 px-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-white font-bold text-[10px] inline-flex items-center justify-center gap-1 cursor-pointer"
                        >
                          {isCheckingItemsLive ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3 h-3" />
                          )}
                          <span>Cek Ulang</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setQcModalOpen(true)}
                          className="h-6 px-2 rounded-lg bg-white/10 hover:bg-white/20 border border-white/15 text-white font-semibold text-[10px] cursor-pointer"
                        >
                          Detail
                        </button>
                        <button
                          type="button"
                          aria-label="Tutup peringatan"
                          onClick={() => setQcMismatchBannerDismissed(true)}
                          className="w-6 h-6 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center shrink-0 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 landscape:grid-cols-2 gap-1.5">
                      {qcLabelItems.length > 0 && (
                        <div
                          data-testid="mismatch-pos-product-box"
                          className="rounded-lg bg-emerald-950/85 border border-emerald-400/60 px-2 py-1 min-w-0"
                        >
                          <div className="text-[9px] font-bold uppercase tracking-wide text-emerald-300 leading-tight">
                            POS (Benar)
                          </div>
                          <div className="text-[11px] font-bold text-emerald-200 leading-tight line-clamp-2">
                            {formatLabelItemsCompact(qcLabelItems)}
                          </div>
                        </div>
                      )}

                      {qcResult.detectedItems.length > 0 && (
                        <div
                          data-testid="mismatch-wrong-product-box"
                          className="rounded-lg bg-red-950/90 border border-red-400/70 px-2 py-1 min-w-0"
                        >
                          <div className="text-[9px] font-bold uppercase tracking-wide text-red-300 leading-tight">
                            Salah di Kamera
                          </div>
                          <div className="text-[11px] font-bold text-red-200 leading-tight line-clamp-2">
                            {formatLabelItemsCompact(qcResult.detectedItems)}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* BADGE HIJAU RINGKAS SAAT BARANG SESUAI LABEL */}
                {qcResult?.status === 'match' && (
                  <div
                    data-testid="recording-match-badge"
                    role="status"
                    className="pointer-events-auto max-w-md mx-auto w-full rounded-xl bg-emerald-600/95 backdrop-blur-md border border-emerald-300 text-white px-3.5 py-2 shadow-xl flex items-center justify-between gap-2 text-xs font-bold"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span className="truncate">{qcResult.summary}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setQcModalOpen(true)}
                      className="text-[11px] underline shrink-0 cursor-pointer"
                    >
                      Detail
                    </button>
                  </div>
                )}
              </div>

              {/* Scrim Bawah: 1 Baris Ringkas (Kotak Transparan Abu-Abu + Tombol Stop Sebaris) */}
              <div className="w-full bg-gradient-to-t from-black/55 via-black/20 to-transparent pl-[max(0.75rem,env(safe-area-inset-left,0px))] pr-[max(0.75rem,env(safe-area-inset-right,0px))] pt-4 pb-[max(calc(env(safe-area-inset-bottom)+14px),1rem)] landscape:pt-1.5 landscape:pb-2 pointer-events-auto">
                <div className="max-w-md mx-auto w-full flex items-center gap-2">
                  {/* Kotak Gabungan Nomor (hanya yang terisi) & Daftar Product dengan Verifikasi Otomatis Kamera */}
                  <div
                    data-testid="active-order-resi-card"
                    className={`flex-1 min-w-0 backdrop-blur-md rounded-xl px-3 py-2 space-y-1.5 shadow-sm transition-colors ${
                      qcResult?.status === 'mismatch'
                        ? 'bg-red-900/65 border-2 border-red-400'
                        : qcResult?.status === 'match'
                        ? 'bg-emerald-950/55 border border-emerald-400/70'
                        : 'bg-neutral-500/35 border border-white/25'
                    }`}
                  >
                    {(() => {
                      const primaryId = getPrimaryRecordingIdentifier({
                        nomorOrder: activeOrder.nomorOrder,
                        nomorResi: activeOrder.nomorResi,
                        scannedCode: activeOrder.scannedCode,
                        polaRows,
                      });
                      if (!primaryId) return null;
                      return (
                        <div className="flex items-center justify-between gap-2 text-xs drop-shadow-[0_1px_1.5px_rgba(0,0,0,0.55)]">
                          <span
                            data-testid="active-identifier-label"
                            className="text-white/80 font-medium shrink-0"
                          >
                            {primaryId.label}
                          </span>
                          <span
                            data-testid={
                              primaryId.label === 'Nomor Order'
                                ? 'active-nomor-order'
                                : 'active-nomor-resi'
                            }
                            className={`font-mono font-semibold truncate ${
                              primaryId.colorTone === 'order'
                                ? 'text-orange-300'
                                : 'text-emerald-300'
                            }`}
                          >
                            {primaryId.value}
                          </span>
                        </div>
                      );
                    })()}

                    {/* Daftar Product dengan Tanda Centang Bulat per Item */}
                    <div
                      data-testid="active-label-product-row"
                      className="pt-1.5 border-t border-white/20 space-y-1 drop-shadow-[0_1px_1.5px_rgba(0,0,0,0.55)]"
                    >
                      <button
                        type="button"
                        data-testid="open-qc-modal-btn"
                        onClick={() => setQcModalOpen(true)}
                        className="w-full flex items-center justify-between gap-2 text-[11px] text-left cursor-pointer group"
                      >
                        <span className="text-white/80 font-medium shrink-0 group-hover:text-orange-200">
                          Product
                        </span>
                        {qcLabelItems.length > 0 ? (
                          <span
                            data-testid="active-label-qc-status"
                            className={`text-[10px] font-medium inline-flex items-center gap-1 truncate ${
                              qcResult?.status === 'mismatch'
                                ? 'text-red-300'
                                : qcResult?.status === 'match' ||
                                    (qcLabelItems.length > 0 &&
                                      verifiedProductIndexSet.size >=
                                        qcLabelItems.length)
                                  ? 'text-emerald-300'
                                  : qcAiErrorMessage
                                    ? 'text-amber-300'
                                    : 'text-white/75'
                            }`}
                          >
                            {qcResult?.status === 'mismatch' ? (
                              <>
                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                <span>Tidak sesuai</span>
                              </>
                            ) : qcResult?.status === 'match' ||
                              (qcLabelItems.length > 0 &&
                                verifiedProductIndexSet.size >=
                                  qcLabelItems.length) ? (
                              <>
                                <CheckCircle2 className="w-3 h-3 shrink-0" />
                                <span>Sesuai</span>
                              </>
                            ) : isCheckingItemsLive ? (
                              <>
                                <Loader2 className="w-3 h-3 animate-spin shrink-0 text-orange-300" />
                                <span>
                                  {isUsingLocalOcrMode
                                    ? 'OCR Lokal...'
                                    : 'Mencocokkan...'}
                                </span>
                              </>
                            ) : qcAiErrorMessage ? (
                              <>
                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                <span className="truncate">{qcAiErrorMessage}</span>
                              </>
                            ) : (
                              <span>
                                {isUsingLocalOcrMode ? 'OCR Lokal · ' : ''}
                                {verifiedProductIndexSet.size}/{qcLabelItems.length} dicek
                              </span>
                            )}
                          </span>
                        ) : isReadingLabelLive ? (
                          <span
                            data-testid="active-label-reading-indicator"
                            className="inline-flex items-center gap-1 text-white/85 font-medium"
                          >
                            <Loader2 className="w-3 h-3 animate-spin text-orange-300 shrink-0" />
                            <span>Mencari di POS Pancake...</span>
                          </span>
                        ) : (
                          <span
                            data-testid="active-label-product-empty"
                            className="inline-flex items-center gap-1 text-orange-200/95 font-medium truncate"
                          >
                            <span className="truncate">
                              {qcLiveStatusNote || 'Order tidak ada di Pancake · Ketuk isi'}
                            </span>
                          </span>
                        )}
                      </button>

                      {qcLabelItems.length > 0 && (
                        <div
                          data-testid="active-label-product-text"
                          className="space-y-1 pt-0.5"
                        >
                          {qcLabelItems.map((item, idx) => {
                            const isChecked = verifiedProductIndexSet.has(idx);
                            return (
                              <div
                                key={`rec-prod-${idx}-${item.productName}`}
                                data-testid="active-product-item-row"
                                data-checked={isChecked ? 'true' : 'false'}
                                data-verified={isChecked ? 'true' : 'false'}
                                className="flex items-center gap-1.5 text-xs"
                              >
                                <span
                                  data-testid={`product-auto-status-${idx}`}
                                  data-verified={isChecked ? 'true' : 'false'}
                                  aria-label={
                                    isChecked
                                      ? `${item.productName} cocok otomatis`
                                      : `Menunggu cek kamera untuk ${item.productName}`
                                  }
                                  className={`w-5 h-5 rounded-full inline-flex items-center justify-center shrink-0 transition-colors ${
                                    isChecked
                                      ? 'bg-emerald-500 text-white shadow-xs'
                                      : 'border border-white/45 bg-white/10 text-white/50'
                                  }`}
                                >
                                  {isChecked ? (
                                    <Check className="w-3 h-3 stroke-[3]" />
                                  ) : (
                                    <span className="w-1.5 h-1.5 rounded-full bg-white/60" />
                                  )}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setQcModalOpen(true)}
                                  className={`min-w-0 text-left font-semibold leading-snug truncate transition-colors cursor-pointer ${
                                    isChecked
                                      ? 'text-emerald-300 hover:text-emerald-200'
                                      : 'text-white hover:text-neutral-200'
                                  }`}
                                >
                                  {formatSingleLabelItem(item)}
                                </button>
                              </div>
                            );
                          })}

                          {/* Tampilkan produk SALAH yang terbaca di kamera dengan warna MERAH */}
                          {qcResult?.status === 'mismatch' &&
                            qcResult.detectedItems.length > 0 && (
                              <div
                                data-testid="active-wrong-product-row"
                                className="flex items-center gap-1.5 text-xs pt-0.5"
                              >
                                <span
                                  aria-label="Produk salah di kamera"
                                  className="w-5 h-5 rounded-full inline-flex items-center justify-center shrink-0 bg-red-500 text-white animate-pulse shadow-xs"
                                >
                                  <X className="w-3 h-3 stroke-[3]" />
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setQcModalOpen(true)}
                                  className="min-w-0 text-left font-semibold leading-snug truncate cursor-pointer text-red-300 hover:text-red-200"
                                >
                                  Salah: {formatLabelItemsCompact(qcResult.detectedItems)}
                                </button>
                              </div>
                            )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Tombol Stop Kecil Sebaris */}
                  <button
                    type="button"
                    data-testid="emergency-stop-btn"
                    aria-label="Stop rekaman"
                    onClick={() => setShowCancelConfirmDialog(true)}
                    className="shrink-0 h-9 px-3.5 rounded-full bg-red-600/90 hover:bg-red-500 active:bg-red-700 text-white font-semibold text-xs tracking-wide inline-flex items-center justify-center gap-1.5 shadow-md cursor-pointer transition-colors"
                  >
                    <StopCircle className="w-4 h-4 shrink-0" />
                    <span>Stop</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Banner Peringatan Scan Ganda di Layar Kamera Fullscreen (~4 Detik, Tanpa Tombol) */}
          {duplicateScanBanner && !isRecording && (
            <div
              key={duplicateScanBanner.key}
              data-testid="duplicate-scan-banner"
              role="status"
              aria-live="assertive"
              className="absolute top-16 inset-x-4 z-30 max-w-md mx-auto pointer-events-none rounded-xl bg-neutral-950/95 border-2 border-orange-500 text-white shadow-2xl overflow-hidden"
            >
              <div className="px-3 pt-2 pb-1.5 space-y-1">
                <div className="flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-orange-400 shrink-0 mt-0.5" />
                  <div
                    data-testid="duplicate-scan-banner-title"
                    className="text-[11px] font-bold text-orange-300 leading-tight"
                  >
                    PERINGATAN SCAN GANDA - Order ini sudah pernah direkam
                  </div>
                </div>

                <div className="flex flex-col gap-0.5 text-[10px] leading-tight bg-black/50 border border-white/10 rounded-lg px-2.5 py-1.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-neutral-400 shrink-0">
                      Nomor Order:
                    </span>
                    <strong
                      data-testid="duplicate-scan-order-number"
                      className="font-mono font-bold text-orange-300 text-right truncate"
                    >
                      {duplicateScanBanner.nomorOrder || '-'}
                    </strong>
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-neutral-400 shrink-0">
                      Nomor Resi:
                    </span>
                    <strong
                      data-testid="duplicate-scan-resi-number"
                      className="font-mono font-bold text-emerald-300 text-right truncate"
                    >
                      {duplicateScanBanner.nomorResi || '-'}
                    </strong>
                  </div>
                  <div
                    data-testid="duplicate-scan-recorded-by"
                    className="flex items-baseline justify-between gap-2 pt-0.5 border-t border-white/10"
                  >
                    <span className="text-neutral-400 shrink-0">
                      Direkam oleh:
                    </span>
                    <strong className="font-bold text-white text-right truncate">
                      {duplicateScanBanner.namaPacker || '-'}
                    </strong>
                  </div>
                  <div
                    data-testid="duplicate-scan-recorded-date"
                    className="flex items-baseline justify-between gap-2"
                  >
                    <span className="text-neutral-400 shrink-0">
                      Tanggal rekam:
                    </span>
                    <strong className="font-mono font-bold text-white tabular-nums text-right">
                      {formatDateStringToDDMMYYYY(
                        duplicateScanBanner.tanggalPacking
                      )}
                      {duplicateScanBanner.jamPacking
                        ? ` ${duplicateScanBanner.jamPacking}`
                        : ''}
                    </strong>
                  </div>
                </div>
              </div>

              <div
                data-testid="duplicate-scan-progress-bar"
                className="w-full h-1 bg-neutral-900 overflow-hidden"
              >
                <div
                  data-testid="duplicate-scan-progress-fill"
                  className="h-full bg-orange-500 transition-[width] duration-75 ease-linear"
                  style={{
                    width: `${duplicateBannerRemainingPct}%`,
                  }}
                />
              </div>
            </div>
          )}

          {/* Toast Singkat di Dalam Area Kamera Fullscreen */}
          {cameraToast && !duplicateScanBanner && (
            <div
              data-testid="camera-inline-toast"
              className={`absolute ${
                isRecording ? 'top-20' : 'bottom-28'
              } inset-x-3 z-30 pointer-events-none max-w-md mx-auto px-3 py-2 rounded-xl text-xs font-semibold text-center border shadow-lg ${
                cameraToast.type === 'warning'
                  ? 'bg-neutral-950/95 border-orange-500/80 text-orange-200'
                  : 'bg-neutral-950/95 border-white/20 text-white'
              }`}
            >
              {cameraToast.text}
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          LIST PAKET BERHASIL — Mengisi seluruh sisa ruang layar
          ===================================================================== */}
      <div className="flex-1 min-h-0 flex flex-col lg:bg-white lg:dark:bg-neutral-900 lg:border lg:border-neutral-200 lg:dark:border-neutral-800 lg:rounded-2xl lg:p-4 lg:pb-2 overflow-hidden">
        <div className="shrink-0 flex items-center justify-between gap-2 pt-0.5 pb-2 px-0.5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[13px] font-bold text-neutral-900 dark:text-white truncate">
              List paket berhasil
            </span>
            <span
              data-testid="successful-packages-today-label"
              className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 tabular-nums shrink-0"
            >
              Hari ini · {todayWibDate}
            </span>
          </div>
          <span
            data-testid="successful-packages-count"
            className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/12 border border-emerald-500/25 rounded-lg px-2 py-0.5 tabular-nums shrink-0"
          >
            {successfulPackages.length}
          </span>
        </div>

        <div
          data-testid="successful-packages-list"
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain pt-0.5 pb-4 lg:pb-2 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 content-start"
        >
          {successfulPackages.length === 0 ? (
            <div
              data-testid="successful-packages-empty"
              className="col-span-full bg-white dark:bg-neutral-900 lg:bg-neutral-50 lg:dark:bg-neutral-950/60 border border-neutral-200 dark:border-neutral-800 rounded-xl p-6 text-center text-xs text-neutral-500 dark:text-neutral-400"
            >
              Belum ada paket yang discan hari ini
            </div>
          ) : (
            successfulPackages.map((item) => {
              const rec = item.recordingRecord;
              const itemSource =
                item.sumber && item.sumber !== 'Lainnya'
                  ? item.sumber
                  : detectOrderSource(item.nomorOrder, item.nomorResi);
              const courierInfo = detectResiCourierInfo(
                item.nomorResi,
                item.nomorOrder
              );
              const itemKey = getOrderRowStableKey({
                nomorOrder: item.nomorOrder,
                nomorResi: item.nomorResi,
                tanggalPacking: item.tanggalPacking,
                jamPacking: item.jamPacking,
              });
              const isHighlighted = highlightedKeySet.has(itemKey);
              const directVideoUrl =
                rec?.localVideoUrl ||
                (item.linkVideo && isDirectPlayableVideoUrl(item.linkVideo)
                  ? item.linkVideo
                  : '');
              const externalVideoUrl =
                !directVideoUrl && item.linkVideo ? item.linkVideo : '';
              const videoLabel =
                item.nomorOrder || item.nomorResi || rec?.scannedCode || '-';

              return (
                <div
                  key={item.id}
                  data-testid="successful-package-card"
                  data-realtime-highlighted={isHighlighted ? 'true' : undefined}
                  className={`border rounded-xl p-3 text-xs text-neutral-900 dark:text-neutral-100 shrink-0 shadow-2xs transition-colors duration-700 ${
                    isHighlighted
                      ? 'bg-orange-50 dark:bg-orange-500/15 border-orange-500 ring-1 ring-orange-500/35'
                      : 'bg-white dark:bg-neutral-900 lg:bg-neutral-50 lg:dark:bg-neutral-950/60 border-neutral-200 dark:border-neutral-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-neutral-500 dark:text-neutral-400 shrink-0">
                      Order
                    </span>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <SourceBadge source={itemSource} />
                      <span className="font-mono font-semibold text-orange-600 dark:text-orange-400 truncate">
                        {item.nomorOrder || '-'}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 mt-1">
                    <span className="text-neutral-500 dark:text-neutral-400 shrink-0">
                      Resi
                    </span>
                    <div className="flex items-center gap-1.5 min-w-0">
                      {courierInfo ? (
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/12 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[10px] font-semibold shrink-0 whitespace-nowrap">
                          {courierInfo.badgeLabel}
                        </span>
                      ) : item.nomorResi && (itemSource === 'Shopee' || itemSource === 'TikTok') ? (
                        <span className="px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 text-[10px] font-semibold shrink-0 whitespace-nowrap">
                          {itemSource === 'Shopee' ? 'Reguler · Shopee' : 'Reguler · TikTok'}
                        </span>
                      ) : null}
                      <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 truncate">
                        {item.nomorResi || '-'}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-start justify-between gap-2 mt-1">
                    <span className="text-neutral-500 dark:text-neutral-400 shrink-0">
                      Product
                    </span>
                    <span
                      data-testid="successful-package-product"
                      title={item.product || ''}
                      className="font-medium text-neutral-800 dark:text-neutral-200 text-right line-clamp-2 leading-snug min-w-0"
                    >
                      {item.product || '-'}
                    </span>
                  </div>

                  <div className="border-t border-neutral-200/80 dark:border-neutral-800 mt-2 pt-1.5 flex items-center justify-between gap-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate font-medium text-neutral-700 dark:text-neutral-300">
                        {item.namaPacker}
                      </span>
                      {rec &&
                        (rec.uploadStatus === 'pending' ||
                          rec.uploadStatus === 'uploading') && (
                          <span className="px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-600 dark:text-orange-300 text-[10px] font-semibold inline-flex items-center gap-1 shrink-0">
                            <Clock className="w-2.5 h-2.5" />
                            <span>
                              {rec.uploadStatus === 'uploading'
                                ? 'Mengunggah'
                                : 'Antrean'}
                            </span>
                          </span>
                        )}
                      {rec && rec.uploadStatus === 'failed' && (
                        <button
                          type="button"
                          data-testid="retry-failed-upload-btn"
                          title={rec.errorMessage || 'Upload gagal — klik untuk kirim ulang'}
                          onClick={() => onRetryPendingUploads?.()}
                          className="px-1.5 py-0.5 rounded bg-red-500/15 hover:bg-red-500/25 text-red-600 dark:text-red-300 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
                        >
                          <RefreshCw className="w-2.5 h-2.5" />
                          <span>Sync Ulang</span>
                        </button>
                      )}
                      {directVideoUrl ? (
                        <button
                          type="button"
                          data-testid="play-package-video-btn"
                          title="Bukti packing"
                          aria-label={`Bukti packing ${videoLabel}`}
                          onClick={() => {
                            setPlaybackVideoDims(null);
                            setPlaybackTarget({
                              label: videoLabel,
                              videoUrl: directVideoUrl,
                            });
                          }}
                          className="w-6 h-6 rounded-lg bg-orange-500/12 hover:bg-orange-500/20 text-orange-600 dark:text-orange-400 flex items-center justify-center cursor-pointer shrink-0 transition-colors"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                        </button>
                      ) : externalVideoUrl ? (
                        <a
                          href={externalVideoUrl}
                          target="_blank"
                          rel="noreferrer"
                          data-testid="play-package-video-btn"
                          title="Bukti packing"
                          aria-label={`Bukti packing ${videoLabel}`}
                          className="w-6 h-6 rounded-lg bg-orange-500/12 hover:bg-orange-500/20 text-orange-600 dark:text-orange-400 flex items-center justify-center cursor-pointer shrink-0 transition-colors"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                        </a>
                      ) : null}
                    </div>

                    <span className="tabular-nums shrink-0 font-mono">
                      {item.tanggalPacking || '-'}
                      {item.jamPacking ? ` · ${item.jamPacking}` : ''}
                    </span>
                  </div>

                  {item.awaitingTypeSelection && rec && (
                    <div
                      data-testid="card-unknown-type-choices"
                      className="mt-2 pt-2 border-t border-orange-500/30 grid grid-cols-2 gap-1.5"
                    >
                      <button
                        type="button"
                        data-testid="last-rec-select-nomor-order"
                        onClick={() =>
                          handleSelectUnknownTypeOnLastRecording(
                            rec,
                            'nomorOrder'
                          )
                        }
                        className="h-8 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 text-orange-700 dark:text-orange-300 font-bold text-[11px] cursor-pointer"
                      >
                        Nomor Order
                      </button>
                      <button
                        type="button"
                        data-testid="last-rec-select-nomor-resi"
                        onClick={() =>
                          handleSelectUnknownTypeOnLastRecording(rec, 'nomorResi')
                        }
                        className="h-8 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-bold text-[11px] cursor-pointer"
                      >
                        Nomor Resi
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* =====================================================================
          DIALOG KONFIRMASI STOP DARURAT / BATALKAN REKAMAN (z-[60] di atas fullscreen)
          ===================================================================== */}
      {showCancelConfirmDialog && activeOrder && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div
            data-testid="cancel-recording-confirm-dialog"
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md max-h-[88vh] bg-white dark:bg-neutral-900 border-2 border-orange-500 rounded-2xl p-5 shadow-2xl flex flex-col gap-4 overflow-hidden"
          >
            <div className="overflow-y-auto space-y-2 pr-1">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/35 flex items-center justify-center text-red-500 shrink-0">
                  <StopCircle className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-sm sm:text-base font-extrabold text-neutral-900 dark:text-white leading-snug">
                    Hentikan rekaman order {cancelTargetLabel}?
                  </h3>
                  <p className="text-xs text-neutral-600 dark:text-neutral-300 leading-relaxed">
                    Pilih <strong>Simpan Video</strong> untuk mengakhiri &amp; menyimpan bukti packing, atau <strong>Buang Video</strong> jika ingin membatalkan sesi ini.
                  </p>
                  <p
                    data-testid="cancel-dialog-live-timer"
                    className="text-[11px] text-neutral-500 dark:text-neutral-400 font-mono tabular-nums"
                  >
                    Rekaman tetap berjalan ({formatDurationMMSS(elapsedSeconds)})
                  </p>
                </div>
              </div>
            </div>

            <div className="shrink-0 flex flex-col gap-2 pt-2 border-t border-neutral-200 dark:border-neutral-800">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="stop-dialog-save-btn"
                  onClick={() => {
                    setShowCancelConfirmDialog(false);
                    if (qcResultRef.current?.status === 'mismatch') {
                      setShowMismatchStopConfirm(true);
                      return;
                    }
                    void finishRecordingAndSave('manual_stop');
                  }}
                  className="min-h-[44px] py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs sm:text-sm transition-colors cursor-pointer"
                >
                  Simpan Video
                </button>
                <button
                  type="button"
                  data-testid="cancel-dialog-continue-btn"
                  onClick={() => setShowCancelConfirmDialog(false)}
                  className="min-h-[44px] py-2 px-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold text-xs sm:text-sm transition-colors cursor-pointer"
                >
                  Lanjut Rekam
                </button>
              </div>
              <button
                type="button"
                data-testid="cancel-dialog-confirm-btn"
                onClick={() => void confirmCancelAndDiscardRecording()}
                className="min-h-[40px] py-2 px-3 rounded-xl bg-red-50 dark:bg-red-950/60 hover:bg-red-100 dark:hover:bg-red-900/60 border border-red-400/70 dark:border-red-500/60 text-red-700 dark:text-red-300 font-bold text-xs transition-colors cursor-pointer"
              >
                Batalkan &amp; Buang Video
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          DIALOG PERINGATAN RESI GANDA LINTAS ORDER
          ===================================================================== */}
      {pendingWarningDialog &&
        pendingWarningDialog.warningType === 'SHARED_RESI_MULTIPLE_ORDERS' &&
        pendingWarningDialog.sharedResiInfo && (
          <div className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
            <div
              data-testid="scan-warning-dialog"
              data-warning-type="shared-resi"
              role="dialog"
              aria-modal="true"
              className="w-full max-w-xl max-h-[88vh] bg-white dark:bg-neutral-900 border-2 border-orange-500 rounded-2xl p-5 shadow-2xl flex flex-col gap-3.5 overflow-hidden"
            >
              <div className="overflow-y-auto space-y-3 pr-1">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-orange-500 flex items-center justify-center text-white shrink-0">
                    <AlertTriangle className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-orange-600 dark:text-orange-400 block">
                      Peringatan Resi Ganda Lintas Order
                    </span>
                    <h3
                      data-testid="warning-shared-resi-title"
                      className="text-sm sm:text-base font-extrabold text-neutral-900 dark:text-white leading-snug mt-0.5"
                    >
                      Resi ini terdaftar untuk{' '}
                      {pendingWarningDialog.sharedResiInfo.orders.length} order:{' '}
                      {pendingWarningDialog.sharedResiInfo.orders
                        .map((o) => o.nomorOrder)
                        .join(', ')}
                      . Satu video akan dicatat untuk semua order ini.
                    </h3>
                  </div>
                </div>

                <div className="bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl p-2.5 space-y-1.5 text-xs">
                  {pendingWarningDialog.sharedResiInfo.orders.map((ord) => (
                    <div
                      key={ord.nomorOrder}
                      className="flex items-center justify-between gap-2 py-1.5 px-2.5 rounded-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800"
                    >
                      <div className="font-mono font-bold text-orange-600 dark:text-orange-400">
                        {ord.nomorOrder}
                      </div>
                      <div>
                        {ord.sudahDirekam ? (
                          <span className="px-2 py-0.5 rounded bg-orange-500/15 border border-orange-500/35 text-orange-700 dark:text-orange-300 text-[10px] font-bold">
                            Sudah direkam ({ord.namaPacker} ·{' '}
                            {ord.tanggalPacking})
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 text-[10px] font-semibold">
                            Belum direkam
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="shrink-0 pt-2 border-t border-neutral-200 dark:border-neutral-800 grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  data-testid="warning-shared-continue-btn"
                  onClick={() =>
                    void beginRecordingForOrder(
                      pendingWarningDialog.matchedOrder
                    )
                  }
                  className="min-h-[44px] py-2 px-4 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold text-xs sm:text-sm uppercase tracking-wider transition-colors cursor-pointer"
                >
                  Lanjut rekam
                </button>
                <button
                  type="button"
                  data-testid="warning-cancel-btn"
                  onClick={handleDismissWarningDialog}
                  className="min-h-[44px] py-2 px-4 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 font-bold text-xs sm:text-sm uppercase tracking-wider transition-colors cursor-pointer"
                >
                  Batal
                </button>
              </div>
            </div>
          </div>
        )}

      {/* =====================================================================
          MODAL PEMUTAR VIDEO REKAMAN
          ===================================================================== */}
      {playbackTarget && playbackTarget.videoUrl && (
        <div
          data-testid="video-playback-modal"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[60] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg max-h-[90vh] bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4 shadow-2xl flex flex-col gap-3 overflow-hidden">
            <div className="flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-xs sm:text-sm font-bold text-neutral-900 dark:text-white">
                  Pemutar Video ({playbackTarget.label})
                </h3>
                {playbackVideoDims && (
                  <p
                    data-testid="playback-video-dimensions"
                    className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 font-semibold"
                  >
                    Resolusi Video: {playbackVideoDims.width}×
                    {playbackVideoDims.height} px
                  </p>
                )}
              </div>
              <button
                type="button"
                data-testid="close-video-playback-btn"
                onClick={() => setPlaybackTarget(null)}
                className="w-9 h-9 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-600 dark:text-neutral-300 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 bg-black rounded-xl overflow-hidden border border-neutral-200 dark:border-neutral-800 flex items-center justify-center">
              <video
                data-testid="recorded-video-player"
                src={playbackTarget.videoUrl}
                controls
                autoPlay
                playsInline
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  if (v.videoWidth && v.videoHeight) {
                    setPlaybackVideoDims({
                      width: v.videoWidth,
                      height: v.videoHeight,
                    });
                  }
                }}
                className="max-w-full max-h-[65vh] object-contain"
              />
            </div>
          </div>
        </div>
      )}
      {/* =====================================================================
          DIALOG KONFIRMASI STOP SAAT BARANG MASIH TIDAK SESUAI LABEL
          ===================================================================== */}
      {showMismatchStopConfirm && isRecording && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="mismatch-stop-confirm-dialog"
          className="fixed inset-0 z-[75] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-white dark:bg-neutral-900 border-2 border-red-500 rounded-2xl p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/40 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-red-500" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm sm:text-base font-black text-red-600 dark:text-red-400">
                  Barang Belum Sesuai Label!
                </h3>
                <p className="text-xs text-neutral-600 dark:text-neutral-300 leading-relaxed">
                  {qcResult?.summary ||
                    'Terdeteksi perbedaan produk, warna, atau jumlah pcs.'}{' '}
                  Periksa kembali barang sebelum menyimpan bukti packing.
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                data-testid="mismatch-stop-recheck-btn"
                onClick={() => {
                  setShowMismatchStopConfirm(false);
                  setQcMismatchBannerDismissed(false);
                }}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold text-xs uppercase tracking-wide cursor-pointer"
              >
                Periksa Ulang
              </button>
              <button
                type="button"
                data-testid="mismatch-stop-force-save-btn"
                onClick={() => {
                  setShowMismatchStopConfirm(false);
                  void finishRecordingAndSave('barcode_stop');
                }}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-neutral-200 dark:bg-neutral-800 hover:bg-neutral-300 dark:hover:bg-neutral-700 text-neutral-800 dark:text-neutral-200 font-bold text-xs uppercase tracking-wide cursor-pointer"
              >
                Tetap Simpan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL CEK KESESUAIAN PRODUK, WARNA & PCS (LABEL VS BARANG)
          ===================================================================== */}
      <PackingQualityCheckModal
        isOpen={qcModalOpen}
        onClose={() => setQcModalOpen(false)}
        sessionToken={sessionToken}
        cameraReady={cameraReady}
        aiCameraEnabled={true}
        onCaptureCameraFrame={captureLiveCameraFrame}
        labelItems={qcLabelItems}
        onLabelItemsChange={updateQcLabelItemsSync}
        verificationResult={qcResult}
        onVerificationResult={(result) => {
          setQcResult(result);
          setQcLiveStatusNote(result.summary);
        }}
        isSoundActive={isSoundActive}
        onTriggerAlertFeedback={triggerQcFeedback}
      />
    </div>
  );
};
