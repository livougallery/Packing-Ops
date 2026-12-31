import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  CameraOff,
  Keyboard,
  RefreshCw,
  ScanBarcode,
  AlertTriangle,
  XCircle,
  CheckCircle2,
  StopCircle,
  Play,
  X,
  Bell,
  Loader2,
  Flashlight,
  FlashlightOff,
} from 'lucide-react';
import {
  AppSettings,
  PackerRole,
  PolaNomorRow,
  DEFAULT_POLA_NOMOR_ROWS,
  PickupRecord,
  PickupScanEvaluation,
  PICKUP_SCAN_COOLDOWN_SECONDS,
  PICKUP_INSTANT_MAX_DURATION_SECONDS,
  PICKUP_INSTANT_REMINDER_INTERVAL_SECONDS,
  REQUIRED_BARCODE_FORMATS,
  CameraErrorGuidance,
  ConsecutiveReadState,
  ScanCooldownEntry,
  getTodaysPickupsList,
  getWibDateTimeParts,
  isWithinScanCooldown,
  hasRequiredNativeBarcodeFormats,
  evaluateConsecutiveBarcodeRead,
  isHighConfidenceShippingBarcode,
  detectNumberTypeByPola,
  classifyCameraStartupError,
  formatDurationMMSS,
  detectOrderSource,
  detectResiCourierInfo,
  formatPickupJenisLabel,
  getPrimaryRecordingIdentifier,
} from '../utils/packingLogic';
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
} from '../utils/hardware';
import {
  computeBarcodeScanCropRect,
  pickBestShippingBarcode,
} from '../utils/barcodeScanCrop';
import { getVideoBlobFromIdb } from '../utils/storage';
import { SourceBadge } from './SourceBadge';
import {
  createTimestampedRecordingStream,
  formatVideoTimestampWib,
  type TimestampedRecordingPipeline,
} from '../utils/videoTimestampStream';
import type {
  ScanFrameWorkerRequest,
  ScanFrameWorkerResponse,
} from '../workers/barcodeScanner.worker';

export interface InstantPickupCompletionPayload {
  nomorOrder: string;
  nomorResi: string;
  scannedCode: string;
  durationSeconds: number;
  videoBlob: Blob | null;
  mimeType: string;
  startedAtDate: Date;
  startedDeviceName: string;
}

interface PickupViewProps {
  activePackerName: string;
  activePackerRole: PackerRole;
  sessionToken?: string | null;
  settings: AppSettings;
  polaRows?: PolaNomorRow[];
  pickupRecords: PickupRecord[];
  onPickupScan: (rawResi: string) => Promise<PickupScanEvaluation>;
  onCompleteInstantPickup: (
    payload: InstantPickupCompletionPayload
  ) => Promise<PickupRecord>;
  onRecordingStateChange?: (recording: boolean) => void;
  onRegisterPhotoPickerHooks?: (
    hooks: { before: () => void; after: () => void } | null
  ) => void;
  onRefreshPickups?: () => Promise<void>;
  isTourActive?: boolean;
  realtimeHighlightedPickupIds?: string[];
}

interface ActiveInstantPackage {
  nomorOrder: string;
  nomorResi: string;
  scannedCode: string;
}

const PICKUP_WARNING_DURATION_MS = 4000;
const PICKUP_SUCCESS_DURATION_MS = 3800;
const PICKUP_REGULER_SAME_CODE_COOLDOWN_SECONDS = 6;
const PICKUP_REMINDER_DURATION_MS = 4500;

export const PickupView: React.FC<PickupViewProps> = ({
  activePackerName,
  sessionToken = null,
  settings,
  polaRows = DEFAULT_POLA_NOMOR_ROWS,
  pickupRecords,
  onPickupScan,
  onCompleteInstantPickup,
  onRecordingStateChange,
  onRegisterPhotoPickerHooks,
  onRefreshPickups,
  isTourActive = false,
  realtimeHighlightedPickupIds = [],
}) => {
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

  const [boxMode, setBoxMode] = useState<'idle' | 'scan' | 'manual'>('idle');
  const boxModeRef = useRef<'idle' | 'scan' | 'manual'>('idle');
  const [manualResiInput, setManualResiInput] = useState('');
  const [manualError, setManualError] = useState('');
  const [isValidatingManual, setIsValidatingManual] = useState(false);

  // State khusus Jalur B (Paket Instant — rekam video otomatis, berhenti manual STOP)
  const [isRecording, setIsRecording] = useState(false);
  const isRecordingRef = useRef(false);
  const isFinishingRecordingRef = useRef(false);
  const [isSavingInstant, setIsSavingInstant] = useState(false);
  const [activeInstantPackage, setActiveInstantPackage] =
    useState<ActiveInstantPackage | null>(null);
  const activeInstantPackageRef = useRef<ActiveInstantPackage | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const elapsedSecondsRef = useRef(0);

  const [reminderBanner, setReminderBanner] = useState<{
    key: number;
    text: string;
  } | null>(null);
  const reminderTimerRef = useRef<number | null>(null);

  const [playbackPickup, setPlaybackPickup] = useState<PickupRecord | null>(null);
  const [playbackResolvedUrl, setPlaybackResolvedUrl] = useState<string>('');
  const [playbackLoading, setPlaybackLoading] = useState<boolean>(false);
  const [playbackVideoDims, setPlaybackVideoDims] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const playbackRevokeUrlRef = useRef<string>('');

  const [flashColor, setFlashColor] = useState<
    'none' | 'green' | 'red' | 'amber'
  >('none');
  const [scanFeedbackBanner, setScanFeedbackBanner] = useState<{
    key: number;
    outcome: 'success' | 'not_found' | 'already_picked_up';
    message: string;
    scannedCode: string;
    detectedType: 'nomorOrder' | 'nomorResi';
    nomorOrder?: string;
    nomorResi?: string;
    previousWaktu?: string;
  } | null>(null);

  const [isCameraPausedForPhotoPicker, setIsCameraPausedForPhotoPicker] =
    useState(false);
  const isPhotoPickerOpenRef = useRef<boolean>(false);

  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<BlobPart[]>([]);
  const recorderMimeTypeRef = useRef<string>('');
  const recordingStartDateRef = useRef<Date>(new Date());
  const recordingStartDeviceNameRef = useRef<string>('');
  const timerIntervalRef = useRef<number | null>(null);

  const rotationCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rotationTimerRef = useRef<number | null>(null);
  const rotatedCanvasStreamRef = useRef<MediaStream | null>(null);

  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const scanWorkerRef = useRef<Worker | null>(null);
  const scanWorkerBusyRef = useRef<boolean>(false);
  const scanWorkerBusySinceRef = useRef<number>(0);
  const scanCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const consecutiveReadRef = useRef<ConsecutiveReadState | null>(null);
  const lastScanRef = useRef<ScanCooldownEntry | null>(null);
  const isProcessingScanRef = useRef<boolean>(false);

  const feedbackTimerRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const isSoundActive = settings.enableSound;
  const deviceLabelText =
    String(settings.deviceName || '').trim() || 'HP-Gudang-01';

  useEffect(() => {
    boxModeRef.current = boxMode;
  }, [boxMode]);

  useEffect(() => {
    if (onRecordingStateChange) {
      onRecordingStateChange(isRecording);
    }
  }, [isRecording, onRecordingStateChange]);

  useEffect(() => {
    return () => {
      if (onRecordingStateChange) {
        onRecordingStateChange(false);
      }
    };
  }, [onRecordingStateChange]);

  useEffect(() => {
    if (onRefreshPickups) {
      void onRefreshPickups();
    }
  }, [onRefreshPickups]);

  const triggerFlash = useCallback((color: 'green' | 'red' | 'amber') => {
    setFlashColor(color);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      setFlashColor('none');
      flashTimerRef.current = null;
    }, 650);
  }, []);

  const clearFeedbackBanner = useCallback(() => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
    setScanFeedbackBanner(null);
  }, []);

  const clearReminderBanner = useCallback(() => {
    if (reminderTimerRef.current !== null) {
      window.clearTimeout(reminderTimerRef.current);
      reminderTimerRef.current = null;
    }
    setReminderBanner(null);
  }, []);

  const showReminderBanner = useCallback(
    (text: string) => {
      clearReminderBanner();
      setReminderBanner({ key: Date.now(), text });
      reminderTimerRef.current = window.setTimeout(() => {
        setReminderBanner(null);
        reminderTimerRef.current = null;
      }, PICKUP_REMINDER_DURATION_MS);
    },
    [clearReminderBanner]
  );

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

  /**
   * Rekam video penyerahan Instant HQ dengan timestamp WIB hidup
   * (DD/MM/YYYY HH:mm:ss WIB) + nomor order/resi & nama petugas yang dibakar ke file video.
   */
  const prepareLandscapeRecordingStream = useCallback(
    (sourceStream: MediaStream): MediaStream => {
      stopRotatedCanvasPipeline();
      const activeCourierInfo = detectResiCourierInfo(
        activeInstantPackageRef.current?.nomorResi ||
          activeInstantPackageRef.current?.scannedCode,
        activeInstantPackageRef.current?.nomorOrder
      );
      const handle = createTimestampedRecordingStream({
        sourceStream,
        videoEl: videoPreviewRef.current,
        modeLabel:
          activeCourierInfo?.serviceType === 'Sameday'
            ? 'PICKUP SAMEDAY'
            : 'PICKUP INSTANT',
        getIdentifier: () =>
          activeInstantPackageRef.current?.nomorOrder ||
          activeInstantPackageRef.current?.nomorResi ||
          activeInstantPackageRef.current?.scannedCode ||
          '',
        officerName: activePackerName,
        deviceName: settings.deviceName,
      });
      timestampPipelineRef.current = handle;
      return handle.stream;
    },
    [stopRotatedCanvasPipeline, activePackerName, settings.deviceName]
  );

  const showScanFeedback = useCallback(
    (evalResult: PickupScanEvaluation) => {
      clearFeedbackBanner();

      if (evalResult.outcome === 'success') {
        playSoundFeedback('pickup_ok', isSoundActive);
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          try {
            navigator.vibrate([70, 35, 70]);
          } catch {
            // ignore unsupported haptic
          }
        }
        const regulerSource = detectOrderSource(
          evalResult.pickupRecord.nomorOrder,
          evalResult.pickupRecord.nomorResi
        );
        const regulerTitle =
          regulerSource === 'Shopee'
            ? 'Resi Reguler Shopee Berhasil Di-scan!'
            : regulerSource === 'TikTok'
            ? 'Resi Reguler TikTok Berhasil Di-scan!'
            : 'Resi Reguler Berhasil Di-scan!';
        setScanFeedbackBanner({
          key: Date.now(),
          outcome: 'success',
          message: regulerTitle,
          scannedCode: evalResult.scannedCode,
          detectedType: evalResult.detectedType,
          nomorOrder: evalResult.pickupRecord.nomorOrder,
          nomorResi: evalResult.pickupRecord.nomorResi,
        });
        triggerFlash('green');

        feedbackTimerRef.current = window.setTimeout(() => {
          setScanFeedbackBanner(null);
          feedbackTimerRef.current = null;
        }, PICKUP_SUCCESS_DURATION_MS);
        return;
      }

      if (evalResult.outcome === 'already_picked_up') {
        playSoundFeedback('warning', isSoundActive);
        triggerFlash('amber');
        setScanFeedbackBanner({
          key: Date.now(),
          outcome: 'already_picked_up',
          message: evalResult.message,
          scannedCode: evalResult.scannedCode,
          detectedType: evalResult.detectedType,
          nomorOrder: evalResult.nomorOrder,
          nomorResi: evalResult.nomorResi,
          previousWaktu: evalResult.existingPickup.waktuPickup,
        });
      } else if (evalResult.outcome === 'not_found') {
        playSoundFeedback('error', isSoundActive);
        triggerFlash('red');
        setScanFeedbackBanner({
          key: Date.now(),
          outcome: 'not_found',
          message: evalResult.message,
          scannedCode: evalResult.scannedCode,
          detectedType: evalResult.detectedType,
          nomorOrder: evalResult.nomorOrder,
          nomorResi: evalResult.nomorResi,
        });
      }

      feedbackTimerRef.current = window.setTimeout(() => {
        setScanFeedbackBanner(null);
        feedbackTimerRef.current = null;
      }, PICKUP_WARNING_DURATION_MS);
    },
    [clearFeedbackBanner, isSoundActive, triggerFlash]
  );

  /**
   * Hentikan rekaman pickup Instant (hanya dipanggil dari tombol STOP atau batas 10 menit),
   * simpan video & data pickup ke daftar pickup berhasil, dan kembalikan scanner ke kondisi siap scan.
   */
  const finishInstantRecordingAndSave = useCallback(
    async (reason: 'manual_stop' | 'timeout') => {
      if (!isRecordingRef.current || isFinishingRecordingRef.current) return;
      isFinishingRecordingRef.current = true;
      setIsSavingInstant(true);

      const currentPkg = activeInstantPackageRef.current;
      const finalDuration = Math.max(1, elapsedSecondsRef.current);
      const startedDate = recordingStartDateRef.current;
      const startedDeviceName = recordingStartDeviceNameRef.current;

      if (timerIntervalRef.current !== null) {
        window.clearInterval(timerIntervalRef.current);
        timerIntervalRef.current = null;
      }
      clearReminderBanner();

      isRecordingRef.current = false;
      setIsRecording(false);

      const recorder = mediaRecorderRef.current;
      let finalBlob: Blob | null = null;
      const defaultFallbackMime =
        recorderMimeTypeRef.current ||
        (isSafariOrIOS() ? 'video/mp4' : 'video/webm');
      let finalMime = defaultFallbackMime;

      if (recorder && recorder.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            finalMime = recorder.mimeType || defaultFallbackMime;
            if (recordedChunksRef.current.length > 0) {
              finalBlob = new Blob(recordedChunksRef.current, {
                type: finalMime,
              });
            }
            resolve();
          };
          recorder.onstop = finish;
          try {
            recorder.stop();
          } catch {
            finish();
          }
          window.setTimeout(finish, 1500);
        });
      }
      mediaRecorderRef.current = null;
      stopRotatedCanvasPipeline();

      setActiveInstantPackage(null);
      activeInstantPackageRef.current = null;
      elapsedSecondsRef.current = 0;
      setElapsedSeconds(0);
      consecutiveReadRef.current = null;

      try {
        if (currentPkg) {
          const stopTs = Date.now();
          lastScanRef.current = {
            code:
              currentPkg.scannedCode ||
              currentPkg.nomorOrder ||
              currentPkg.nomorResi,
            timestamp: stopTs,
          };

          const savedRecord = await onCompleteInstantPickup({
            nomorOrder: currentPkg.nomorOrder,
            nomorResi: currentPkg.nomorResi,
            scannedCode: currentPkg.scannedCode,
            durationSeconds: finalDuration,
            videoBlob: finalBlob,
            mimeType: finalMime,
            startedAtDate: startedDate,
            startedDeviceName,
          });

          clearFeedbackBanner();
          setScanFeedbackBanner({
            key: Date.now(),
            outcome: 'success',
            message:
              reason === 'timeout'
                ? 'Batas 10 menit tercapai · Berhasil'
                : 'Berhasil',
            scannedCode:
              currentPkg.scannedCode ||
              savedRecord.nomorOrder ||
              savedRecord.nomorResi,
            detectedType: savedRecord.nomorResi ? 'nomorResi' : 'nomorOrder',
            nomorOrder: savedRecord.nomorOrder,
            nomorResi: savedRecord.nomorResi,
          });
          triggerFlash(reason === 'timeout' ? 'amber' : 'green');

          feedbackTimerRef.current = window.setTimeout(() => {
            setScanFeedbackBanner(null);
            feedbackTimerRef.current = null;
          }, PICKUP_SUCCESS_DURATION_MS);
        }
      } finally {
        isFinishingRecordingRef.current = false;
        setIsSavingInstant(false);
        setBoxMode('idle');
      }
    },
    [
      clearFeedbackBanner,
      clearReminderBanner,
      onCompleteInstantPickup,
      stopRotatedCanvasPipeline,
      triggerFlash,
    ]
  );

  const startMediaRecorderWithStream = useCallback(
    (stream: MediaStream) => {
      if (mediaRecorderRef.current || typeof MediaRecorder === 'undefined') {
        return;
      }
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
        // Tetap jalankan timer jika codec kamera tidak tersedia
      }
    },
    [prepareLandscapeRecordingStream, settings.videoResolution]
  );

  const startMediaRecorderWithStreamRef = useRef(startMediaRecorderWithStream);
  useEffect(() => {
    startMediaRecorderWithStreamRef.current = startMediaRecorderWithStream;
  }, [startMediaRecorderWithStream]);

  /**
   * Jalur B: Memulai rekaman video pickup Instant secara otomatis setelah scan valid.
   */
  const beginInstantRecording = useCallback(
    async (pkg: ActiveInstantPackage) => {
      if (isRecordingRef.current) return;

      clearFeedbackBanner();
      clearReminderBanner();
      setBoxMode('scan');
      setManualResiInput('');
      setManualError('');

      recordingStartDateRef.current = new Date();
      recordingStartDeviceNameRef.current = String(
        settings.deviceName || ''
      ).trim();
      recordedChunksRef.current = [];
      elapsedSecondsRef.current = 0;
      setElapsedSeconds(0);

      setActiveInstantPackage(pkg);
      activeInstantPackageRef.current = pkg;

      isRecordingRef.current = true;
      setIsRecording(true);

      playSoundFeedback('start', isSoundActive);
      triggerFlash('green');

      const stream = mediaStreamRef.current;
      if (stream) {
        startMediaRecorderWithStream(stream);
      }

      if (timerIntervalRef.current !== null) {
        window.clearInterval(timerIntervalRef.current);
      }

      timerIntervalRef.current = window.setInterval(() => {
        elapsedSecondsRef.current += 1;
        const currentElapsed = elapsedSecondsRef.current;
        setElapsedSeconds(currentElapsed);

        if (currentElapsed >= PICKUP_INSTANT_MAX_DURATION_SECONDS) {
          void finishInstantRecordingAndSave('timeout');
          return;
        }

        if (
          currentElapsed > 0 &&
          currentElapsed % PICKUP_INSTANT_REMINDER_INTERVAL_SECONDS === 0
        ) {
          const minutes = Math.round(currentElapsed / 60);
          playSoundFeedback('warning', isSoundActive);
          showReminderBanner(
            `Pengingat: Rekaman pickup Instant sudah berjalan ${minutes} menit`
          );
        }
      }, 1000);
    },
    [
      clearFeedbackBanner,
      clearReminderBanner,
      finishInstantRecordingAndSave,
      isSoundActive,
      settings.deviceName,
      showReminderBanner,
      startMediaRecorderWithStream,
      triggerFlash,
    ]
  );

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      if (reminderTimerRef.current !== null) {
        window.clearTimeout(reminderTimerRef.current);
      }
      if (timerIntervalRef.current !== null) {
        window.clearInterval(timerIntervalRef.current);
      }
      if (playbackRevokeUrlRef.current) {
        URL.revokeObjectURL(playbackRevokeUrlRef.current);
        playbackRevokeUrlRef.current = '';
      }
    };
  }, []);

  /**
   * Handler utama saat barcode terbaca (kamera atau scanner USB):
   * - Jika sedang merekam paket Instant (Jalur B), SEMUA scan barcode lain diabaikan.
   */
  const isTourActiveRef = useRef(isTourActive);
  useEffect(() => {
    isTourActiveRef.current = isTourActive;
  }, [isTourActive]);

  const lastSuccessScanRef = useRef<{ code: string; timestamp: number } | null>(
    null
  );
  const polaRowsRef = useRef(polaRows);
  useEffect(() => {
    polaRowsRef.current = polaRows;
  }, [polaRows]);

  const isFastInstantConfirmBarcode = useCallback((rawVal: string): boolean => {
    const clean = String(rawVal || '').trim();
    if (clean.length < 6) return false;
    if (isHighConfidenceShippingBarcode(clean)) return true;
    // Pola nomor pesanan/resi yang dikonfigurasi (Shopee/TikTok/Tokopedia/Grab/GoSend/dll.)
    // langsung dikonfirmasi pada frame pertama agar pembacaan Instant & Reguler super cepat
    const detected = detectNumberTypeByPola(clean, polaRowsRef.current);
    return detected === 'nomorOrder' || detected === 'nomorResi';
  }, []);

  const handleBarcodeDetected = useCallback(
    async (rawCode: string) => {
      // Selama tur interaktif aktif, jangan jalankan scan atau rekaman sungguhan
      if (isTourActiveRef.current) return;
      if (isRecordingRef.current || isFinishingRecordingRef.current) return;

      const cleanCode = String(rawCode || '').trim();
      if (!cleanCode) return;
      if (isProcessingScanRef.current) return;

      const nowMs = Date.now();
      // Cegah resi Reguler yang BARU saja berhasil di-scan langsung memicu peringatan "Sudah di-pickup"
      // saat packer sedang menurunkan paket (cooldown 6 detik khusus kode yang sama, kode berbeda tetap 0ms!)
      if (
        isWithinScanCooldown(
          cleanCode,
          lastSuccessScanRef.current,
          nowMs,
          PICKUP_REGULER_SAME_CODE_COOLDOWN_SECONDS
        )
      ) {
        return;
      }
      if (
        isWithinScanCooldown(
          cleanCode,
          lastScanRef.current,
          nowMs,
          PICKUP_SCAN_COOLDOWN_SECONDS
        )
      ) {
        return;
      }

      lastScanRef.current = { code: cleanCode, timestamp: nowMs };
      isProcessingScanRef.current = true;
      try {
        const result = await onPickupScan(cleanCode);
        if (result.outcome === 'ready_for_instant_recording') {
          await beginInstantRecording({
            nomorOrder: result.nomorOrder,
            nomorResi: result.nomorResi,
            scannedCode: result.scannedCode || cleanCode,
          });
        } else {
          if (result.outcome === 'success') {
            lastSuccessScanRef.current = {
              code: cleanCode,
              timestamp: Date.now(),
            };
          }
          showScanFeedback(result);
        }
      } finally {
        isProcessingScanRef.current = false;
      }
    },
    [beginInstantRecording, onPickupScan, showScanFeedback]
  );

  const handleBarcodeDetectedRef = useRef(handleBarcodeDetected);
  useEffect(() => {
    handleBarcodeDetectedRef.current = handleBarcodeDetected;
  }, [handleBarcodeDetected]);

  const pauseCameraForPhotoPicker = useCallback(() => {
    isPhotoPickerOpenRef.current = true;
    setIsCameraPausedForPhotoPicker(true);
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => {
        t.enabled = false;
      });
    }
  }, []);

  const resumeCameraAfterPhotoPicker = useCallback(() => {
    isPhotoPickerOpenRef.current = false;
    setIsCameraPausedForPhotoPicker(false);
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => {
        t.enabled = true;
      });
    }
    if (videoPreviewRef.current && videoPreviewRef.current.paused) {
      void videoPreviewRef.current.play().catch(() => {});
    }
  }, []);

  const retryCameraInit = useCallback(() => {
    unlockAudioContext();
    void startKeepAwake();
    setCameraError(null);
    setCameraErrorGuidance(null);
    setCameraRetryCounter((c) => c + 1);
  }, []);

  useEffect(() => {
    void startKeepAwake();
    return () => {
      void stopKeepAwake();
    };
  }, []);

  // Kamera hanya dibuka saat tombol Scan Mulai ditekan atau saat merekam paket Instant
  const isCameraOverlayActive = isRecording || boxMode === 'scan';

  /**
   * Inisialisasi Kamera Preview 720p + Pemindai Barcode Lintas Browser (mendukung audio untuk Jalur B)
   * Kamera tidak dibuka di tampilan awal ('idle' / 'manual'), baru aktif saat Scan Mulai atau Rekam Instant.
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
    let frameRequestCounter = 0;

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

        // Jika rekaman Instant dipicu dari Input Manual / scanner USB sebelum kamera menyala,
        // langsung mulai MediaRecorder begitu stream kamera siap.
        if (isRecordingRef.current && !mediaRecorderRef.current) {
          startMediaRecorderWithStreamRef.current(stream);
        }

        type NativeBarcodeDetectorCtor = {
          new (opts?: { formats: string[] }): {
            detect: (
              source: CanvasImageSource
            ) => Promise<Array<{ rawValue: string }>>;
          };
          getSupportedFormats?: () => Promise<string[]>;
        };
        const win = window as unknown as {
          BarcodeDetector?: NativeBarcodeDetectorCtor;
        };

        let useNativeFastPath = false;
        if (
          win.BarcodeDetector &&
          typeof win.BarcodeDetector.getSupportedFormats === 'function'
        ) {
          try {
            const supported = await win.BarcodeDetector.getSupportedFormats();
            useNativeFastPath = hasRequiredNativeBarcodeFormats(supported);
          } catch {
            useNativeFastPath = false;
          }
        }

        if (!isMounted) return;

        if (useNativeFastPath && win.BarcodeDetector) {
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

          scanIntervalTimer = window.setInterval(async () => {
            if (
              nativeBusy ||
              isRecordingRef.current ||
              isFinishingRecordingRef.current ||
              isPhotoPickerOpenRef.current ||
              boxModeRef.current !== 'scan' ||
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
                const roi = computeBarcodeScanCropRect(vw, vh, 0, 'scan');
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
              if (
                !isRecordingRef.current &&
                results &&
                results.length > 0
              ) {
                const rawVal = pickBestShippingBarcode(
                  results.map((r) => ({
                    code: String(r.rawValue || '').trim(),
                    format: (r as { format?: string }).format,
                  }))
                );
                if (!rawVal) return;
                if (isFastInstantConfirmBarcode(rawVal)) {
                  consecutiveReadRef.current = null;
                  void handleBarcodeDetectedRef.current(rawVal);
                } else {
                  const evalRes = evaluateConsecutiveBarcodeRead(
                    rawVal,
                    consecutiveReadRef.current,
                    Date.now()
                  );
                  consecutiveReadRef.current = evalRes.nextState;
                  if (evalRes.confirmedCode) {
                    void handleBarcodeDetectedRef.current(evalRes.confirmedCode);
                  }
                }
              }
            } catch {
              // Abaikan frame error sesekali
            } finally {
              nativeBusy = false;
            }
          }, 45);
        } else {
          setScannerEngine('worker-wasm');
          const worker = new Worker(
            new URL('../workers/barcodeScanner.worker.ts', import.meta.url),
            { type: 'module' }
          );
          scanWorkerRef.current = worker;
          scanWorkerBusyRef.current = false;

          worker.onmessage = (
            event: MessageEvent<ScanFrameWorkerResponse>
          ) => {
            scanWorkerBusyRef.current = false;
            const resp = event.data;
            if (!isMounted || !resp || isRecordingRef.current) return;
            if (resp.engine) {
              setScannerEngine(resp.engine);
            }
            if (resp.code) {
              if (isFastInstantConfirmBarcode(resp.code)) {
                consecutiveReadRef.current = null;
                void handleBarcodeDetectedRef.current(resp.code);
              } else {
                const evalRes = evaluateConsecutiveBarcodeRead(
                  resp.code,
                  consecutiveReadRef.current,
                  Date.now()
                );
                consecutiveReadRef.current = evalRes.nextState;
                if (evalRes.confirmedCode) {
                  void handleBarcodeDetectedRef.current(evalRes.confirmedCode);
                }
              }
            }
          };

          worker.onerror = () => {
            scanWorkerBusyRef.current = false;
          };

          const offscreenCanvas =
            scanCanvasRef.current || document.createElement('canvas');
          scanCanvasRef.current = offscreenCanvas;
          const offscreenCtx = offscreenCanvas.getContext('2d', {
            willReadFrequently: true,
          });

          scanIntervalTimer = window.setInterval(() => {
            if (
              scanWorkerBusyRef.current &&
              scanWorkerBusySinceRef.current > 0 &&
              Date.now() - scanWorkerBusySinceRef.current > 1800
            ) {
              scanWorkerBusyRef.current = false;
              scanWorkerBusySinceRef.current = 0;
            }
            if (
              scanWorkerBusyRef.current ||
              !scanWorkerRef.current ||
              !offscreenCtx ||
              isRecordingRef.current ||
              isFinishingRecordingRef.current ||
              isPhotoPickerOpenRef.current ||
              boxModeRef.current !== 'scan' ||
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

            // Crop adaptif Portrait & Landscape (zoom tengah 1:1 di landscape agar scan secepat portrait!)
            const { srcX, srcY, srcW, srcH, scanW, scanH } =
              computeBarcodeScanCropRect(vw, vh, frameRequestCounter, 'scan');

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
                fastMode: true,
              };
              scanWorkerRef.current.postMessage(reqPayload, [
                imgData.data.buffer,
              ]);
            } catch {
              scanWorkerBusyRef.current = false;
              scanWorkerBusySinceRef.current = 0;
            }
          }, 42);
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
      if (scanIntervalTimer !== null) {
        window.clearInterval(scanIntervalTimer);
      }
      if (scanWorkerRef.current) {
        scanWorkerRef.current.terminate();
        scanWorkerRef.current = null;
      }
      scanWorkerBusyRef.current = false;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      stopRotatedCanvasPipeline();
      setTorchSupported(false);
      setTorchEnabled(false);
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
      }
    };
  }, [isCameraOverlayActive, cameraRetryCounter, stopRotatedCanvasPipeline]);

  const handleToggleTorch = useCallback(async () => {
    const nextState = !torchEnabled;
    const ok = await setCameraTorch(mediaStreamRef.current, nextState);
    if (ok) {
      setTorchEnabled(nextState);
    }
  }, [torchEnabled]);

  // Dukungan scanner barcode fisik USB (keyboard wedge) saat standby/scan dan tidak sedang merekam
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
        isRecordingRef.current ||
        isFinishingRecordingRef.current ||
        (boxModeRef.current !== 'scan' && boxModeRef.current !== 'idle')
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
          void handleBarcodeDetectedRef.current(captured);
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
    if (isRecordingRef.current) return;
    unlockAudioContext();
    void startKeepAwake();
    clearFeedbackBanner();
    setManualError('');
    setCameraError(null);
    setCameraErrorGuidance(null);
    setBoxMode('scan');
  }, [clearFeedbackBanner]);

  const handleCloseFullscreenScan = useCallback(() => {
    if (isRecordingRef.current) return;
    clearFeedbackBanner();
    setCameraError(null);
    setCameraErrorGuidance(null);
    setBoxMode('idle');
  }, [clearFeedbackBanner]);

  const handleOpenManualBox = useCallback(() => {
    if (isRecordingRef.current) return;
    unlockAudioContext();
    setManualError('');
    setManualResiInput('');
    setBoxMode('manual');
    window.setTimeout(() => {
      manualInputRef.current?.focus();
    }, 20);
  }, []);

  const handleCancelManualBox = useCallback(() => {
    setManualError('');
    setBoxMode('idle');
  }, []);

  const handleManualSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (isRecordingRef.current) return;
      unlockAudioContext();
      const code = manualResiInput.trim();
      if (!code) {
        setManualError('Isi nomor order atau resi dulu.');
        return;
      }

      setManualError('');
      setIsValidatingManual(true);
      try {
        const result = await onPickupScan(code);
        if (result.outcome === 'ready_for_instant_recording') {
          await beginInstantRecording({
            nomorOrder: result.nomorOrder,
            nomorResi: result.nomorResi,
            scannedCode: result.scannedCode || code,
          });
        } else if (result.outcome === 'success') {
          setManualResiInput('');
          setBoxMode('idle');
          showScanFeedback(result);
        } else if (result.outcome === 'already_picked_up') {
          playSoundFeedback('warning', isSoundActive);
          triggerFlash('amber');
          setManualError(
            `${result.message} (${result.existingPickup.waktuPickup})`
          );
        } else {
          playSoundFeedback('error', isSoundActive);
          triggerFlash('red');
          setManualError(result.message);
        }
      } finally {
        setIsValidatingManual(false);
      }
    },
    [
      manualResiInput,
      onPickupScan,
      beginInstantRecording,
      showScanFeedback,
      isSoundActive,
      triggerFlash,
    ]
  );

  const handleOpenVideoPlayback = useCallback(async (item: PickupRecord) => {
    if (playbackRevokeUrlRef.current) {
      URL.revokeObjectURL(playbackRevokeUrlRef.current);
      playbackRevokeUrlRef.current = '';
    }
    setPlaybackVideoDims(null);
    setPlaybackPickup(item);

    if (item.localVideoUrl) {
      setPlaybackResolvedUrl(item.localVideoUrl);
      setPlaybackLoading(false);
      return;
    }

    setPlaybackLoading(true);
    setPlaybackResolvedUrl('');
    try {
      const blob = await getVideoBlobFromIdb(item.id);
      if (blob) {
        const url = URL.createObjectURL(blob);
        playbackRevokeUrlRef.current = url;
        setPlaybackResolvedUrl(url);
        return;
      }
    } catch {
      // fallback ke videoUrl server
    } finally {
      setPlaybackLoading(false);
    }

    setPlaybackResolvedUrl(item.videoUrl || '');
  }, []);

  const handleCloseVideoPlayback = useCallback(() => {
    if (playbackRevokeUrlRef.current) {
      URL.revokeObjectURL(playbackRevokeUrlRef.current);
      playbackRevokeUrlRef.current = '';
    }
    setPlaybackPickup(null);
    setPlaybackResolvedUrl('');
    setPlaybackVideoDims(null);
  }, []);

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

  const successfulPickups = useMemo(() => {
    void todayWibDate;
    return getTodaysPickupsList(pickupRecords);
  }, [pickupRecords, todayWibDate]);

  const highlightedPickupIdSet = useMemo(
    () => new Set(realtimeHighlightedPickupIds),
    [realtimeHighlightedPickupIds]
  );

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

  void isCameraPausedForPhotoPicker;

  const viewfinderCornerBorderClass =
    flashColor === 'green'
      ? 'border-emerald-400'
      : flashColor === 'red'
      ? 'border-red-500'
      : flashColor === 'amber'
      ? 'border-amber-400'
      : 'border-orange-500';

  const activeBoxState = isRecording
    ? 'pR'
    : boxMode === 'manual'
    ? 'pM'
    : boxMode === 'scan' && cameraError
    ? 'pE'
    : boxMode === 'scan'
    ? 'pS'
    : 'pA';

  return (
    <div
      data-testid="pickup-page-root"
      data-camera-box-state={activeBoxState}
      data-pickup-recording={isRecording ? 'true' : 'false'}
      data-fullscreen-recording={isRecording ? 'true' : 'false'}
      className="flex-1 min-h-0 h-full w-full flex flex-col gap-3 overflow-hidden"
    >
      {/* =====================================================================
          TAMPILAN AWAL PICKUP (TANPA KOTAK KAMERA — SERAGAM DENGAN VIEW REKAM):
          Cukup tombol "Scan Mulai" & "Input Manual" (atau form input manual saat dibuka)
          ===================================================================== */}
      <div className="shrink-0">
        {boxMode === 'manual' && !isRecording ? (
          <form
            data-testid="pickup-manual-panel"
            onSubmit={handleManualSubmit}
            className="w-full max-w-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4 shadow-xs flex flex-col gap-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="pickupManualResiInputField"
                className="text-xs font-bold text-neutral-800 dark:text-neutral-200"
              >
                Input Manual Nomor Order / Resi
              </label>
              <button
                type="button"
                aria-label="Tutup input manual"
                onClick={handleCancelManualBox}
                className="w-7 h-7 rounded-lg text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              id="pickupManualResiInputField"
              ref={manualInputRef}
              type="text"
              autoComplete="off"
              data-testid="pickup-manual-input"
              value={manualResiInput}
              onChange={(e) => {
                setManualResiInput(e.target.value);
                if (manualError) setManualError('');
              }}
              placeholder="Ketik nomor order atau resi"
              className="w-full h-11 px-3.5 rounded-xl bg-neutral-50 dark:bg-neutral-950 text-neutral-900 dark:text-white border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 focus:outline-none font-mono text-sm placeholder:text-neutral-400 dark:placeholder:text-neutral-500"
            />
            {manualError && (
              <div
                data-testid="pickup-manual-error"
                className="text-xs text-red-600 dark:text-red-400 font-medium leading-snug"
              >
                {manualError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-0.5">
              <button
                type="button"
                data-testid="pickup-manual-cancel-btn"
                onClick={handleCancelManualBox}
                className="h-10 px-4 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 text-xs font-semibold cursor-pointer transition-colors"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={isValidatingManual}
                data-testid="pickup-manual-submit"
                className="h-10 px-5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white font-bold text-xs cursor-pointer transition-colors"
              >
                Simpan
              </button>
            </div>
          </form>
        ) : (
          <div
            data-testid="pickup-standby-panel"
            className="grid grid-cols-2 gap-2.5 sm:max-w-md"
          >
            <div data-testid="pickup-camera-container" className="min-w-0">
              <button
                type="button"
                data-testid="pickup-scan-mode-btn"
                onClick={handleStartFullscreenScan}
                className="w-full min-h-[52px] px-4 rounded-xl bg-orange-500 hover:bg-orange-600 active:scale-[0.99] text-white font-bold text-sm inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-all whitespace-nowrap"
              >
                <ScanBarcode className="w-5 h-5 shrink-0" />
                <span>Scan Mulai</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="pickup-manual-btn"
              onClick={handleOpenManualBox}
              className="w-full min-h-[52px] px-4 rounded-xl bg-white dark:bg-neutral-900 hover:bg-neutral-50 dark:hover:bg-neutral-800 active:scale-[0.99] border border-neutral-200 dark:border-neutral-700 text-neutral-800 dark:text-neutral-100 font-semibold text-sm inline-flex items-center justify-center gap-2 cursor-pointer transition-all whitespace-nowrap"
            >
              <Keyboard className="w-5 h-5 shrink-0 text-neutral-500 dark:text-neutral-400" />
              <span>Input Manual</span>
            </button>
          </div>
        )}

        {/* Banner Hasil Scan Pickup di Layar Awal (saat scan USB / Input Manual / selesai rekam Instant) */}
        {scanFeedbackBanner && !isCameraOverlayActive && boxMode !== 'manual' && (
          <div
            key={scanFeedbackBanner.key}
            data-testid="pickup-scan-feedback"
            data-outcome={scanFeedbackBanner.outcome}
            role="status"
            aria-live="assertive"
            className={`mt-2.5 max-w-md rounded-2xl px-4 py-3 border-2 shadow-sm ${
              scanFeedbackBanner.outcome === 'success'
                ? 'bg-emerald-600 border-emerald-400 text-white'
                : scanFeedbackBanner.outcome === 'not_found'
                ? 'bg-red-50 dark:bg-red-950/60 border-red-300 dark:border-red-700 text-red-900 dark:text-red-100'
                : 'bg-orange-50 dark:bg-orange-950/60 border-orange-300 dark:border-orange-700 text-orange-900 dark:text-orange-100'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {scanFeedbackBanner.outcome === 'success' ? (
                <div className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center shrink-0 mt-0.5">
                  <CheckCircle2 className="w-5 h-5 text-white" />
                </div>
              ) : scanFeedbackBanner.outcome === 'not_found' ? (
                <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 flex-1 space-y-0.5">
                <div
                  data-testid="pickup-feedback-title"
                  className={
                    scanFeedbackBanner.outcome === 'success'
                      ? 'text-sm font-extrabold leading-tight tracking-tight'
                      : 'text-xs font-bold leading-tight'
                  }
                >
                  {scanFeedbackBanner.message}
                </div>
                {scanFeedbackBanner.outcome === 'success' ? (
                  <>
                    <div
                      data-testid="pickup-feedback-detail"
                      className="text-xs font-mono font-semibold truncate text-emerald-50"
                    >
                      {scanFeedbackBanner.nomorResi
                        ? `Resi: ${scanFeedbackBanner.nomorResi}`
                        : `Order: ${scanFeedbackBanner.nomorOrder || '-'}`}
                      {scanFeedbackBanner.nomorResi &&
                      scanFeedbackBanner.nomorOrder &&
                      scanFeedbackBanner.nomorOrder !== scanFeedbackBanner.nomorResi
                        ? ` · Order: ${scanFeedbackBanner.nomorOrder}`
                        : ''}
                    </div>
                    <div className="text-[11px] font-medium text-emerald-100">
                      Sudah tercatat · Lanjut scan paket berikutnya
                    </div>
                  </>
                ) : (
                  <div
                    data-testid="pickup-feedback-detail"
                    className="text-[11px] font-mono truncate opacity-90"
                  >
                    {scanFeedbackBanner.detectedType === 'nomorOrder'
                      ? 'Order'
                      : 'Resi'}
                    : {scanFeedbackBanner.scannedCode || '-'}
                  </div>
                )}
                {scanFeedbackBanner.outcome === 'already_picked_up' &&
                  scanFeedbackBanner.previousWaktu && (
                    <div
                      data-testid="pickup-duplicate-previous-time"
                      className="text-[11px] font-medium opacity-90"
                    >
                      Waktu pickup sebelumnya:{' '}
                      <span className="font-mono font-bold tabular-nums">
                        {scanFeedbackBanner.previousWaktu}
                      </span>
                    </div>
                  )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* =====================================================================
          OVERLAY KAMERA FULLSCREEN PICKUP (Hanya muncul saat Scan Mulai / Rekam Instant)
          ===================================================================== */}
      {isCameraOverlayActive && (
        <div
          data-testid="pickup-fullscreen-camera-overlay"
          data-scanner-engine={scannerEngine}
          data-box-state={activeBoxState}
          className="fixed inset-0 z-50 w-full h-dvh bg-black overflow-hidden"
        >
          <video
            ref={videoPreviewRef}
            playsInline
            muted
            autoPlay
            className="w-full h-full object-cover"
          />

          {/* STATE pS: Kamera Fullscreen Siap Scan Barcode Order / Resi Pickup */}
          {activeBoxState === 'pS' && (
            <div
              data-testid="pickup-active-scan-panel"
              className="absolute inset-0 z-20 flex flex-col justify-between pointer-events-none"
            >
              {/* Scrim Atas: Status Scan + Tombol Tutup (aman di bawah Dynamic Island iPhone & kompak saat landscape) */}
              <div className="w-full bg-gradient-to-b from-black/85 via-black/45 to-transparent pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))] pt-[max(calc(env(safe-area-inset-top)+14px),3.75rem)] sm:pt-5 pb-8 landscape:pt-3 landscape:pb-3 pointer-events-auto">
                <div className="max-w-2xl mx-auto w-full flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="inline-flex items-center gap-1.5 bg-neutral-950/80 backdrop-blur-md border border-white/15 px-3 py-2 rounded-full text-xs font-semibold text-white min-w-0">
                      <ScanBarcode className="w-4 h-4 text-orange-400 shrink-0" />
                      <span className="truncate">
                        {cameraReady ? 'Scan Order / Resi' : 'Menyiapkan...'}
                      </span>
                    </div>
                    <span
                      data-testid="pickup-live-today-counter"
                      className="inline-flex items-center gap-1 bg-emerald-500/20 backdrop-blur-md border border-emerald-400/40 px-2.5 py-1.5 rounded-full text-[11px] font-bold text-emerald-200 tabular-nums shrink-0"
                    >
                      <span>Hari ini</span>
                      <span className="font-mono text-white">
                        {successfulPickups.length}
                      </span>
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {torchSupported && (
                      <button
                        type="button"
                        data-testid="pickup-torch-btn"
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
                      data-testid="pickup-close-fullscreen-scanner-btn"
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
                  <span
                    className={`absolute -top-0.5 -left-0.5 w-7 h-7 border-t-3 border-l-3 ${viewfinderCornerBorderClass} rounded-tl-xl transition-colors`}
                  />
                  <span
                    className={`absolute -top-0.5 -right-0.5 w-7 h-7 border-t-3 border-r-3 ${viewfinderCornerBorderClass} rounded-tr-xl transition-colors`}
                  />
                  <span
                    className={`absolute -bottom-0.5 -left-0.5 w-7 h-7 border-b-3 border-l-3 ${viewfinderCornerBorderClass} rounded-bl-xl transition-colors`}
                  />
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 w-7 h-7 border-b-3 border-r-3 ${viewfinderCornerBorderClass} rounded-br-xl transition-colors`}
                  />
                </div>
              </div>

              {/* Scrim Bawah: Keterangan Jalur Reguler/Instant + Fallback Input Manual */}
              <div className="w-full bg-gradient-to-t from-black/85 via-black/50 to-transparent px-4 pt-6 pb-[max(calc(env(safe-area-inset-bottom)+20px),1.75rem)] landscape:pt-2 landscape:pb-3 pointer-events-auto">
                <div className="max-w-md landscape:max-w-2xl mx-auto w-full flex flex-col items-center gap-3 landscape:flex-row landscape:justify-center landscape:gap-4">
                  <p className="text-xs text-neutral-200 text-center font-medium">
                    Resi reguler langsung tercatat, paket instant/sameday otomatis direkam
                  </p>
                  <button
                    type="button"
                    data-testid="pickup-scanner-switch-manual-btn"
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
              data-testid="pickup-camera-error-overlay"
              className="absolute inset-0 z-20 bg-neutral-950 flex flex-col items-center justify-center gap-3 p-6 text-center"
            >
              <CameraOff className="w-9 h-9 text-red-400 shrink-0" />

              {cameraErrorGuidance?.showOpenInSafariBanner && (
                <div className="px-2.5 py-0.5 rounded-md bg-orange-500 text-white font-bold text-[11px] uppercase tracking-wide shrink-0">
                  Buka di Safari
                </div>
              )}

              <div className="text-sm sm:text-base font-semibold text-white leading-snug max-w-sm">
                {cameraErrorGuidance?.title || 'Kamera gagal dibuka'}
              </div>

              <p className="text-xs text-neutral-400 leading-relaxed max-w-sm">
                {cameraErrorGuidance?.message || cameraError}
              </p>

              <div className="flex flex-wrap items-center justify-center gap-2 pt-2 shrink-0">
                <button
                  type="button"
                  data-testid="pickup-retry-camera-btn"
                  onClick={retryCameraInit}
                  className="h-10 px-4 rounded-xl bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-100 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                  <span>Coba lagi</span>
                </button>
                <button
                  type="button"
                  data-testid="pickup-error-manual-btn"
                  onClick={handleOpenManualBox}
                  className="h-10 px-4 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Keyboard className="w-3.5 h-3.5 shrink-0" />
                  <span>Input Manual</span>
                </button>
                <button
                  type="button"
                  data-testid="pickup-error-close-camera-btn"
                  onClick={handleCloseFullscreenScan}
                  className="h-10 px-4 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 font-semibold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <X className="w-3.5 h-3.5 shrink-0" />
                  <span>Tutup</span>
                </button>
              </div>
            </div>
          )}

          {/* STATE pR: LAYAR REKAM FULLSCREEN PICKUP INSTANT (Jalur B) */}
          {activeBoxState === 'pR' && activeInstantPackage && (
            <div
              data-testid="pickup-recording-panel"
              className="absolute inset-0 z-20 flex flex-col justify-between pointer-events-none"
            >
              {/* Scrim Atas: REC + Timer & Label Perangkat + Status Auto-Stop Kurir (aman di bawah Dynamic Island iPhone & ringkas saat landscape) */}
              <div className="w-full bg-gradient-to-b from-black/85 via-black/45 to-transparent pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))] pt-[max(calc(env(safe-area-inset-top)+14px),3.75rem)] sm:pt-5 pb-8 space-y-2.5 landscape:pt-2.5 landscape:pb-2 landscape:space-y-1.5">
                <div className="max-w-2xl mx-auto w-full flex items-center justify-between gap-2">
                  <div
                    data-testid="pickup-rec-timer-badge"
                    className="inline-flex items-center gap-2 bg-neutral-950/85 backdrop-blur-md border border-red-500/80 px-3 py-1.5 rounded-full text-sm text-white shadow-lg shrink-0 whitespace-nowrap"
                  >
                    <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse shrink-0" />
                    <span className="font-bold tracking-wide">REC</span>
                    <span
                      data-testid="pickup-recording-elapsed-timer"
                      className="font-mono font-bold tabular-nums"
                    >
                      {formatDurationMMSS(elapsedSeconds)}
                    </span>
                  </div>

                  <div className="flex items-start gap-2 min-w-0 shrink-0">
                    {torchSupported && (
                      <button
                        type="button"
                        data-testid="pickup-recording-torch-btn"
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
                        data-testid="pickup-device-label"
                        className="text-xs font-medium text-neutral-100 bg-neutral-950/75 backdrop-blur-md border border-white/15 px-3 py-1 rounded-full truncate max-w-[180px]"
                      >
                        {deviceLabelText}
                      </span>
                      <span
                        data-testid="pickup-live-wib-timestamp"
                        className="font-mono text-[11px] font-semibold text-amber-200 bg-neutral-950/75 backdrop-blur-md border border-white/15 px-2.5 py-0.5 rounded-full tabular-nums whitespace-nowrap"
                      >
                        {liveWibClock}
                      </span>
                    </div>
                  </div>
                </div>

                {reminderBanner && (
                  <div
                    key={reminderBanner.key}
                    data-testid="pickup-2min-reminder"
                    role="status"
                    aria-live="assertive"
                    className="max-w-md mx-auto w-full rounded-xl bg-neutral-950/95 border border-orange-400/80 text-orange-100 px-3.5 py-2 shadow-2xl flex items-center gap-2 text-xs font-semibold"
                  >
                    <Bell className="w-4 h-4 text-orange-400 shrink-0" />
                    <span className="leading-snug">{reminderBanner.text}</span>
                  </div>
                )}
              </div>

              {/* Scrim Bawah: 1 Baris Ringkas (Kotak Transparan Abu-Abu + Tombol Stop Sebaris) */}
              <div className="w-full bg-gradient-to-t from-black/55 via-black/20 to-transparent px-3 pt-6 pb-[max(calc(env(safe-area-inset-bottom)+16px),1.25rem)] pointer-events-auto">
                <div className="max-w-md mx-auto w-full flex items-center gap-2">
                  <div
                    data-testid="pickup-fullscreen-order-card"
                    className="flex-1 min-w-0 bg-neutral-500/35 backdrop-blur-md border border-white/25 rounded-xl px-3 py-2 shadow-sm"
                  >
                    {(() => {
                      const primaryId = getPrimaryRecordingIdentifier({
                        nomorOrder: activeInstantPackage.nomorOrder,
                        nomorResi: activeInstantPackage.nomorResi,
                        scannedCode: activeInstantPackage.scannedCode,
                      });
                      const courierInfo = detectResiCourierInfo(
                        activeInstantPackage.nomorResi ||
                          activeInstantPackage.scannedCode,
                        activeInstantPackage.nomorOrder
                      );
                      const detectedSource = detectOrderSource(
                        activeInstantPackage.nomorOrder,
                        activeInstantPackage.nomorResi ||
                          activeInstantPackage.scannedCode
                      );
                      if (!primaryId) return null;
                      return (
                        <div className="space-y-1 drop-shadow-[0_1px_1.5px_rgba(0,0,0,0.55)]">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="text-white/80 font-medium shrink-0">
                              {primaryId.label}
                            </span>
                            <span
                              data-testid={
                                primaryId.label === 'Nomor Order'
                                  ? 'pickup-active-nomor-order'
                                  : 'pickup-active-nomor-resi'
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
                          {courierInfo && (
                            <div
                              data-testid="pickup-active-courier-info"
                              className="flex items-center justify-between gap-2 text-[11px]"
                            >
                              <span className="text-white/75 font-medium shrink-0">
                                Layanan
                              </span>
                              <span className="font-semibold text-amber-200 truncate">
                                {courierInfo.badgeLabel}
                                {detectedSource !== 'Lainnya'
                                  ? ` · ${detectedSource}`
                                  : ''}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  <button
                    type="button"
                    data-testid="pickup-stop-btn"
                    aria-label="Stop rekaman pickup"
                    disabled={isSavingInstant}
                    onClick={() =>
                      void finishInstantRecordingAndSave('manual_stop')
                    }
                    className="shrink-0 h-9 px-3.5 rounded-full bg-red-600/90 hover:bg-red-500 active:bg-red-700 disabled:opacity-60 text-white font-semibold text-xs tracking-wide inline-flex items-center justify-center gap-1.5 shadow-md cursor-pointer transition-colors"
                  >
                    <StopCircle className="w-4 h-4 shrink-0" />
                    <span>Stop</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Banner Hasil Scan Pickup di Bagian Atas Kamera Fullscreen */}
          {scanFeedbackBanner && !isRecording && (
            <div
              key={scanFeedbackBanner.key}
              data-testid="pickup-scan-feedback"
              data-outcome={scanFeedbackBanner.outcome}
              role="status"
              aria-live="assertive"
              className={`absolute top-[max(calc(env(safe-area-inset-top)+4.75rem),7.5rem)] sm:top-20 inset-x-4 z-30 max-w-md mx-auto pointer-events-none rounded-2xl border-2 shadow-2xl ${
                scanFeedbackBanner.outcome === 'success'
                  ? 'bg-emerald-600/95 border-emerald-200 text-white px-4 py-3.5'
                  : scanFeedbackBanner.outcome === 'not_found'
                  ? 'bg-red-950/95 border-red-400 text-red-50 px-3.5 py-2.5'
                  : 'bg-neutral-950/95 border-orange-400 text-orange-50 px-3.5 py-2.5'
              }`}
            >
              <div className="flex items-start gap-3">
                {scanFeedbackBanner.outcome === 'success' ? (
                  <span className="w-7 h-7 rounded-full bg-white text-emerald-600 inline-flex items-center justify-center shrink-0 mt-0.5 shadow-sm">
                    <CheckCircle2 className="w-5 h-5 stroke-[2.5]" />
                  </span>
                ) : scanFeedbackBanner.outcome === 'not_found' ? (
                  <XCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-orange-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div
                    data-testid="pickup-feedback-title"
                    className={`font-bold leading-tight ${
                      scanFeedbackBanner.outcome === 'success'
                        ? 'text-sm text-white tracking-wide'
                        : scanFeedbackBanner.outcome === 'not_found'
                        ? 'text-xs text-red-300'
                        : 'text-xs text-orange-300'
                    }`}
                  >
                    {scanFeedbackBanner.message}
                  </div>
                  {scanFeedbackBanner.outcome === 'success' ? (
                    <>
                      <div
                        data-testid="pickup-feedback-detail"
                        className="text-xs font-mono font-semibold truncate text-emerald-50"
                      >
                        {scanFeedbackBanner.nomorResi
                          ? `Resi: ${scanFeedbackBanner.nomorResi}`
                          : `Order: ${scanFeedbackBanner.nomorOrder || scanFeedbackBanner.scannedCode || '-'}`}
                      </div>
                      <div
                        data-testid="pickup-feedback-next-hint"
                        className="text-[11px] font-medium text-emerald-100/95"
                      >
                        Sudah tercatat · Lanjut scan paket berikutnya
                      </div>
                    </>
                  ) : (
                    <div
                      data-testid="pickup-feedback-detail"
                      className="text-[11px] font-mono truncate"
                    >
                      {scanFeedbackBanner.detectedType === 'nomorOrder'
                        ? 'Order'
                        : 'Resi'}
                      : {scanFeedbackBanner.scannedCode || '-'}
                    </div>
                  )}
                  {scanFeedbackBanner.outcome === 'already_picked_up' &&
                    scanFeedbackBanner.previousWaktu && (
                      <div
                        data-testid="pickup-duplicate-previous-time"
                        className="text-[11px] text-orange-200 font-medium"
                      >
                        Waktu pickup sebelumnya:{' '}
                        <span className="font-mono font-bold tabular-nums">
                          {scanFeedbackBanner.previousWaktu}
                        </span>
                      </div>
                    )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          LIST PICKUP BERHASIL — Mengisi seluruh sisa ruang layar (seragam dengan Rekam)
          ===================================================================== */}
      <div className="flex-1 min-h-0 flex flex-col lg:bg-white lg:dark:bg-neutral-900 lg:border lg:border-neutral-200 lg:dark:border-neutral-800 lg:rounded-2xl lg:p-4 lg:pb-2 overflow-hidden">
        <div className="shrink-0 flex items-center justify-between gap-2 pt-0.5 pb-2 px-0.5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[13px] font-bold text-neutral-900 dark:text-white truncate">
              List pickup berhasil
            </span>
            <span
              data-testid="pickup-list-today-label"
              className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 tabular-nums shrink-0"
            >
              Hari ini · {todayWibDate}
            </span>
          </div>
          <span
            data-testid="pickup-list-count"
            className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/12 border border-emerald-500/25 rounded-lg px-2 py-0.5 tabular-nums shrink-0"
          >
            {successfulPickups.length}
          </span>
        </div>

        <div
          data-testid="pickup-success-list"
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain pt-0.5 pb-4 lg:pb-2 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 content-start"
        >
          {successfulPickups.length === 0 ? (
            <div
              data-testid="pickup-list-empty"
              className="col-span-full bg-white dark:bg-neutral-900 lg:bg-neutral-50 lg:dark:bg-neutral-950/60 border border-neutral-200 dark:border-neutral-800 rounded-xl p-6 text-center text-xs text-neutral-500 dark:text-neutral-400"
            >
              Belum ada paket yang berhasil di-pickup hari ini.
            </div>
          ) : (
            successfulPickups.map((item) => {
              const hasPlayableVideo =
                item.jenisPickup === 'Instant' &&
                Boolean(item.localVideoUrl || item.videoUrl || item.fileName);
              const itemSource =
                item.sumber && item.sumber !== 'Lainnya'
                  ? item.sumber
                  : detectOrderSource(item.nomorOrder, item.nomorResi);
              const courierInfo = detectResiCourierInfo(
                item.nomorResi,
                item.nomorOrder
              );
              const isHighlighted = highlightedPickupIdSet.has(item.id);
              return (
                <div
                  key={item.id}
                  data-testid="pickup-item-card"
                  data-pickup-jenis={item.jenisPickup || 'Reguler'}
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
                      {courierInfo || item.jenisPickup === 'Instant' ? (
                        <span
                          data-testid="pickup-card-courier-badge"
                          className="px-1.5 py-0.5 rounded bg-amber-500/12 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[10px] font-semibold shrink-0 whitespace-nowrap"
                        >
                          {courierInfo
                            ? courierInfo.badgeLabel
                            : formatPickupJenisLabel(
                                item.nomorResi,
                                item.nomorOrder,
                                item.jenisPickup
                              )}
                        </span>
                      ) : (
                        <span
                          data-testid="pickup-card-courier-badge"
                          className="px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 text-[10px] font-semibold shrink-0 whitespace-nowrap"
                        >
                          {formatPickupJenisLabel(
                            item.nomorResi,
                            item.nomorOrder,
                            item.jenisPickup
                          )}
                        </span>
                      )}
                      <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 truncate">
                        {item.nomorResi || '-'}
                      </span>
                    </div>
                  </div>

                  <div className="border-t border-neutral-200/80 dark:border-neutral-800 mt-2 pt-1.5 flex items-center justify-between gap-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate font-medium text-neutral-700 dark:text-neutral-300">
                        {item.namaPetugas || '-'}
                      </span>
                      {item.jenisPickup === 'Instant' &&
                        item.uploadStatus === 'uploading' && (
                          <span
                            data-testid="pickup-card-uploading-badge"
                            className="px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-600 dark:text-orange-300 text-[10px] font-semibold inline-flex items-center gap-1 shrink-0 tabular-nums"
                          >
                            <Loader2 className="w-2.5 h-2.5 animate-spin" />
                            <span>
                              Mengunggah
                              {typeof item.uploadProgressPct === 'number' &&
                              item.uploadProgressPct > 0
                                ? ` ${item.uploadProgressPct}%`
                                : '...'}
                            </span>
                          </span>
                        )}
                      {item.jenisPickup === 'Instant' &&
                        item.uploadStatus === 'offline' && (
                          <span
                            data-testid="pickup-card-offline-badge"
                            className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[10px] font-semibold inline-flex items-center gap-1 shrink-0"
                          >
                            <span>Antrean</span>
                          </span>
                        )}
                      {hasPlayableVideo && (
                        <button
                          type="button"
                          data-testid="play-pickup-video-btn"
                          title="Putar video pickup"
                          aria-label={`Putar video pickup ${
                            item.nomorOrder || item.nomorResi
                          }`}
                          onClick={() => void handleOpenVideoPlayback(item)}
                          className="w-6 h-6 rounded-lg bg-orange-500/12 hover:bg-orange-500/20 text-orange-600 dark:text-orange-400 flex items-center justify-center cursor-pointer shrink-0 transition-colors"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                        </button>
                      )}
                    </div>
                    <span className="tabular-nums shrink-0 font-mono">
                      {item.tanggalPickup || '-'}
                      {item.jamPickup ? ` · ${item.jamPickup}` : ''}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* MODAL PEMUTAR VIDEO PICKUP INSTANT */}
      {playbackPickup && (
        <div
          data-testid="pickup-video-playback-modal"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[60] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg max-h-[90vh] bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4 shadow-2xl flex flex-col gap-3 overflow-hidden">
            <div className="flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-xs sm:text-sm font-bold text-neutral-900 dark:text-white">
                  Video Pickup Instant (
                  {playbackPickup.nomorOrder || playbackPickup.nomorResi})
                </h3>
                {playbackVideoDims && (
                  <p
                    data-testid="pickup-playback-video-dimensions"
                    className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 font-semibold"
                  >
                    Resolusi Video: {playbackVideoDims.width}×
                    {playbackVideoDims.height} px
                  </p>
                )}
              </div>
              <button
                type="button"
                data-testid="close-pickup-video-playback-btn"
                onClick={handleCloseVideoPlayback}
                className="w-9 h-9 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-600 dark:text-neutral-300 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 bg-black rounded-xl overflow-hidden border border-neutral-200 dark:border-neutral-800 flex items-center justify-center min-h-[200px]">
              {playbackLoading ? (
                <span className="text-xs text-neutral-400">Memuat video...</span>
              ) : playbackResolvedUrl ? (
                <video
                  data-testid="pickup-recorded-video-player"
                  src={playbackResolvedUrl}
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
              ) : (
                <span className="text-xs text-neutral-400 px-4 text-center">
                  Video pickup tidak tersedia di perangkat ini.
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

