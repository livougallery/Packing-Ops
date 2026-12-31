import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Video,
  ScanBarcode,
  Keyboard,
  Upload,
  CheckCircle2,
  AlertCircle,
  Trash2,
  Play,
  StopCircle,
  X,
  ArrowLeft,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  ExternalLink,
  CameraOff,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Flashlight,
  FlashlightOff,
} from 'lucide-react';
import {
  AppSettings,
  OrderRow,
  PolaNomorRow,
  REQUIRED_BARCODE_FORMATS,
  formatDurationMMSS,
  getPrimaryRecordingIdentifier,
  getWibDateTimeParts,
  hasRequiredNativeBarcodeFormats,
  isDirectPlayableVideoUrl,
} from '../utils/packingLogic';
import {
  RETUR_CONDITIONS,
  RETUR_INITIAL_PHOTO_TARGET,
  ReturCaptureStage,
  ReturCondition,
  ReturPhotoItem,
  ReturPhotoStage,
  ReturRecord,
  buildReturPhotoFileName,
  buildReturVideoFileName,
  getInitialReturCaptureStage,
  getNextReturCaptureStage,
  getTodaysRetursList,
  resolveReturOrderIdentity,
  toDisplayableDriveImageUrl,
  toFallbackDriveImageUrl,
  validateReturSubmission,
} from '../utils/returLogic';
import {
  applyContinuousAutofocus,
  createSafeMediaRecorder,
  getTargetCameraDimensions,
  getTargetVideoBitrate,
  isIOSDevice,
  isCameraTorchSupported,
  setCameraTorch,
} from '../utils/hardware';
import { computeBarcodeScanCropRect } from '../utils/barcodeScanCrop';
import { playSoundFeedback, unlockAudioContext } from '../utils/sound';
import { SourceBadge } from './SourceBadge';
import {
  createTimestampedRecordingStream,
  drawWibTimestampWatermark,
  formatVideoTimestampWib,
  type TimestampedRecordingPipeline,
  type WatermarkDrawParams,
} from '../utils/videoTimestampStream';
import type {
  ScanFrameWorkerRequest,
  ScanFrameWorkerResponse,
} from '../workers/barcodeScanner.worker';

export interface ReturSavePayload {
  existingRecordId?: string;
  nomorOrder: string;
  nomorResi: string;
  scannedCode: string;
  kondisi: ReturCondition | '';
  catatan: string;
  newPhotos: Array<{
    id: string;
    fileName: string;
    dataUrl: string;
    stage?: ReturPhotoStage;
  }>;
  retainedPhotos: ReturPhotoItem[];
  videoBlob: Blob | null;
  videoFileName: string;
  videoMimeType: string;
  videoDurationSeconds: number;
}

interface ReturViewProps {
  activePackerName: string;
  settings: AppSettings;
  orderRows: OrderRow[];
  polaRows: PolaNomorRow[];
  returRecords: ReturRecord[];
  onSaveRetur: (payload: ReturSavePayload) => Promise<{ ok: boolean; record?: ReturRecord; error?: string }>;
  onDeleteReturPhoto?: (returId: string, photoId: string) => Promise<void>;
  onRefreshReturs?: () => Promise<void>;
  onRecordingStateChange?: (recording: boolean) => void;
  initialInspectReturId?: string | null;
  onClearInitialInspect?: () => void;
}

interface DraftPhoto {
  id: string;
  fileName: string;
  previewUrl: string;
  dataUrl?: string; // Baru diambil / diunggah
  serverUrl?: string; // Sudah tersimpan di server/drive
  capturedAt: string;
  stage?: ReturPhotoStage;
}

async function compressFileToJpegDataUrl(
  file: File,
  watermark?: WatermarkDrawParams
): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Gagal membaca file foto.'));
      el.src = objectUrl;
    });

    const maxDim = 1200;
    const srcW = img.naturalWidth || img.width || 1200;
    const srcH = img.naturalHeight || img.height || 720;
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const dstW = Math.max(160, Math.round(srcW * scale));
    const dstH = Math.max(160, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Browser tidak mendukung pemrosesan foto.');
    ctx.drawImage(img, 0, 0, dstW, dstH);
    drawWibTimestampWatermark(ctx, dstW, dstH, {
      modeLabel: 'RETUR',
      ...watermark,
      nowDate: watermark?.nowDate || new Date(),
    });
    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function captureVideoFrameAsJpeg(
  videoEl: HTMLVideoElement,
  watermark?: WatermarkDrawParams
): string | null {
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  if (!vw || !vh) return null;
  const maxDim = 1200;
  const scale = Math.min(1, maxDim / Math.max(vw, vh));
  const w = Math.max(160, Math.round(vw * scale));
  const h = Math.max(160, Math.round(vh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(videoEl, 0, 0, w, h);
  drawWibTimestampWatermark(ctx, w, h, {
    modeLabel: 'RETUR',
    ...watermark,
    nowDate: watermark?.nowDate || new Date(),
  });
  return canvas.toDataURL('image/jpeg', 0.8);
}

export const ReturView: React.FC<ReturViewProps> = ({
  activePackerName,
  settings,
  orderRows,
  polaRows,
  returRecords,
  onSaveRetur,
  onDeleteReturPhoto,
  onRefreshReturs,
  onRecordingStateChange,
  initialInspectReturId,
  onClearInitialInspect,
}) => {
  // Mode tampilan: 'list' (standby & riwayat) atau 'capture' (ruang dokumentasi 1 order/resi)
  const [viewMode, setViewMode] = useState<'list' | 'capture'>('list');

  // Mode scan disamakan dengan bagian Rekam: 'idle' | 'scan' (kamera fullscreen) | 'manual'
  const [cameraBoxMode, setCameraBoxMode] = useState<'idle' | 'scan' | 'manual'>('idle');
  const cameraBoxModeRef = useRef<'idle' | 'scan' | 'manual'>('idle');
  const [manualBarcodeInput, setManualBarcodeInput] = useState('');
  const [manualError, setManualError] = useState('');
  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const [barcodeCameraReady, setBarcodeCameraReady] = useState(false);
  const [barcodeTorchSupported, setBarcodeTorchSupported] = useState(false);
  const [barcodeTorchEnabled, setBarcodeTorchEnabled] = useState(false);
  const [barcodeCameraError, setBarcodeCameraError] = useState<string | null>(null);
  const [barcodeCameraRetry, setBarcodeCameraRetry] = useState(0);

  // State ruang kerja dokumentasi 1 nomor order/resi
  const [editingRecordId, setEditingRecordId] = useState<string | undefined>(undefined);
  const [activeNomorOrder, setActiveNomorOrder] = useState('');
  const [activeNomorResi, setActiveNomorResi] = useState('');
  const [activeScannedCode, setActiveScannedCode] = useState('');
  const [activeDetectedLabel, setActiveDetectedLabel] = useState<'Nomor Order' | 'Nomor Resi'>('Nomor Resi');
  const [activeKondisi, setActiveKondisi] = useState<ReturCondition | ''>('');
  const [activeCatatan, setActiveCatatan] = useState('');

  // Media draft (foto + video) & tahap berjenjang retur
  const [captureStage, setCaptureStage] = useState<ReturCaptureStage>('initial_photos');
  const captureStageRef = useRef<ReturCaptureStage>('initial_photos');
  const [draftPhotos, setDraftPhotos] = useState<DraftPhoto[]>([]);
  const [draftVideoBlob, setDraftVideoBlob] = useState<Blob | null>(null);
  const [draftVideoUrl, setDraftVideoUrl] = useState<string>('');
  const [draftVideoFileName, setDraftVideoFileName] = useState<string>('');
  const [draftVideoDuration, setDraftVideoDuration] = useState<number>(0);
  const [existingVideoUrl, setExistingVideoUrl] = useState<string>('');

  // Kamera langsung di ruang kerja dokumentasi
  const [captureMode, setCaptureMode] = useState<'photo' | 'video'>('photo');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraRetryKey, setCameraRetryKey] = useState(0);
  const [isRecordingVideo, setIsRecordingVideo] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [shutterFlash, setShutterFlash] = useState(false);

  // Simpan & feedback
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [toastMsg, setToastMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Modal detail, pemutar video langsung, & lightbox foto
  const [detailRecordId, setDetailRecordId] = useState<string | null>(null);
  const [playbackTarget, setPlaybackTarget] = useState<{
    label: string;
    videoUrl: string;
  } | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{
    urls: string[];
    index: number;
    title: string;
  } | null>(null);

  // Refs kamera & media recorder
  const captureVideoRef = useRef<HTMLVideoElement | null>(null);
  const captureStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const recordStartMsRef = useRef<number>(0);
  const photoFileInputRef = useRef<HTMLInputElement | null>(null);
  const videoFileInputRef = useRef<HTMLInputElement | null>(null);

  // Refs fullscreen barcode scanner
  const barcodeVideoRef = useRef<HTMLVideoElement | null>(null);
  const barcodeStreamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    cameraBoxModeRef.current = cameraBoxMode;
  }, [cameraBoxMode]);

  useEffect(() => {
    captureStageRef.current = captureStage;
  }, [captureStage]);

  void onRefreshReturs;

  const timestampPipelineRef = useRef<TimestampedRecordingPipeline | null>(null);
  const stageTransitionTimerRef = useRef<number | null>(null);
  const [liveWibClock, setLiveWibClock] = useState<string>(() =>
    formatVideoTimestampWib(new Date())
  );

  useEffect(() => {
    return () => {
      if (stageTransitionTimerRef.current !== null) {
        window.clearTimeout(stageTransitionTimerRef.current);
        stageTransitionTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (viewMode !== 'capture' || captureStage === 'summary') return;
    setLiveWibClock(formatVideoTimestampWib(new Date()));
    const id = window.setInterval(() => {
      setLiveWibClock(formatVideoTimestampWib(new Date()));
    }, 1000);
    return () => window.clearInterval(id);
  }, [viewMode, captureStage]);

  // Buka detail retur otomatis jika dikirim dari tab Data
  useEffect(() => {
    if (initialInspectReturId) {
      setDetailRecordId(initialInspectReturId);
      onClearInitialInspect?.();
    }
  }, [initialInspectReturId, onClearInitialInspect]);

  const showToast = useCallback((type: 'success' | 'error', text: string) => {
    setToastMsg({ type, text });
    window.setTimeout(() => {
      setToastMsg((prev) => (prev?.text === text ? null : prev));
    }, 3400);
  }, []);

  // Pastikan parent tahu bila sedang di mode kamera fullscreen retur (foto awal, video unboxing, foto akhir) agar bottom nav tersembunyi
  useEffect(() => {
    onRecordingStateChange?.(
      isRecordingVideo || (viewMode === 'capture' && captureStage !== 'summary')
    );
    return () => {
      onRecordingStateChange?.(false);
    };
  }, [isRecordingVideo, viewMode, captureStage, onRecordingStateChange]);

  // Bersihkan blob object URL saat berganti atau unmount
  useEffect(() => {
    return () => {
      if (draftVideoUrl.startsWith('blob:')) {
        URL.revokeObjectURL(draftVideoUrl);
      }
    };
  }, [draftVideoUrl]);

  const stopCaptureCamera = useCallback(() => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    mediaRecorderRef.current = null;
    if (timestampPipelineRef.current) {
      timestampPipelineRef.current.stop();
      timestampPipelineRef.current = null;
    }
    if (captureStreamRef.current) {
      captureStreamRef.current.getTracks().forEach((t) => t.stop());
      captureStreamRef.current = null;
    }
    setIsRecordingVideo(false);
  }, []);

  // Inisialisasi kamera langsung saat masuk mode 'capture' pada tahap pengambilan media
  useEffect(() => {
    if (viewMode !== 'capture' || captureStage === 'summary') {
      stopCaptureCamera();
      return;
    }

    let cancelled = false;
    setCameraError(null);

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Kamera tidak tersedia di browser ini. Gunakan tombol Upload Foto/Video di bawah.');
        return;
      }
      try {
        const { width: targetWidth, height: targetHeight } =
          getTargetCameraDimensions(settings.videoResolution);
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: targetWidth, min: Math.min(1280, targetWidth) },
              height: { ideal: targetHeight, min: Math.min(720, targetHeight) },
              frameRate: { ideal: 30, max: 30 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        }
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        await applyContinuousAutofocus(stream);
        captureStreamRef.current = stream;
        if (captureVideoRef.current) {
          captureVideoRef.current.srcObject = stream;
          await captureVideoRef.current.play().catch(() => {});
        }
      } catch {
        if (!cancelled) {
          setCameraError(
            'Kamera tidak dapat diakses. Anda tetap bisa mengunggah Foto & Video langsung dari perangkat.'
          );
        }
      }
    }

    void startCamera();

    return () => {
      cancelled = true;
      stopCaptureCamera();
    };
  }, [viewMode, captureStage, cameraRetryKey, settings.videoResolution, stopCaptureCamera]);

  const openCaptureForCode = useCallback(
    (rawCode: string, existingRecord?: ReturRecord) => {
      unlockAudioContext();
      setFormError('');
      setManualError('');

      if (existingRecord) {
        setEditingRecordId(existingRecord.id);
        setActiveNomorOrder(existingRecord.nomorOrder || '');
        setActiveNomorResi(existingRecord.nomorResi || '');
        setActiveScannedCode(
          existingRecord.scannedCode ||
            existingRecord.nomorResi ||
            existingRecord.nomorOrder
        );
        setActiveDetectedLabel(
          existingRecord.nomorResi ? 'Nomor Resi' : 'Nomor Order'
        );
        setActiveKondisi(existingRecord.kondisi || '');
        setActiveCatatan(existingRecord.catatan || '');
        const existingPhotos: DraftPhoto[] = (existingRecord.photos || []).map((p) => ({
          id: p.id,
          fileName: p.fileName,
          previewUrl: p.localDataUrl || toDisplayableDriveImageUrl(p.url),
          serverUrl: p.url,
          capturedAt: p.capturedAt,
          stage: p.stage,
        }));
        const hasExistingVid = Boolean(existingRecord.localVideoUrl || existingRecord.videoUrl);
        const initialStage = getInitialReturCaptureStage({
          photos: existingPhotos,
          hasVideo: hasExistingVid,
          isEditingExisting: true,
        });
        setDraftPhotos(existingPhotos);
        setDraftVideoBlob(null);
        setDraftVideoUrl('');
        setDraftVideoFileName(existingRecord.videoFileName || '');
        setDraftVideoDuration(existingRecord.videoDurationSeconds || 0);
        setExistingVideoUrl(existingRecord.localVideoUrl || existingRecord.videoUrl || '');
        setCaptureStage(initialStage);
        setCaptureMode(initialStage === 'unboxing_video' ? 'video' : 'photo');
        setCameraBoxMode('idle');
        setViewMode('capture');
        setDetailRecordId(null);
        return;
      }

      const identity = resolveReturOrderIdentity(rawCode, orderRows, polaRows);
      if (!identity) {
        setManualError('Isi nomor order atau resi yang valid (minimal 4 karakter).');
        return;
      }

      // Cek apakah sudah pernah dibuat retur untuk order/resi ini -> otomatis gabungkan dalam 1 entri!
      const alreadyExists = returRecords.find((r) => {
        const qOrder = identity.nomorOrder.toLowerCase();
        const qResi = identity.nomorResi.toLowerCase();
        return (
          (qOrder && r.nomorOrder.toLowerCase() === qOrder) ||
          (qResi && r.nomorResi.toLowerCase() === qResi)
        );
      });

      if (alreadyExists) {
        openCaptureForCode(rawCode, alreadyExists);
        showToast(
          'success',
          'Nomor ini sudah memiliki data retur — foto & video baru akan digabungkan.'
        );
        return;
      }

      setEditingRecordId(undefined);
      setActiveNomorOrder(identity.nomorOrder);
      setActiveNomorResi(identity.nomorResi);
      setActiveScannedCode(identity.scannedCode);
      setActiveDetectedLabel(identity.detectedLabel);
      setActiveKondisi('');
      setActiveCatatan('');
      setDraftPhotos([]);
      setDraftVideoBlob(null);
      setDraftVideoUrl('');
      setDraftVideoFileName('');
      setDraftVideoDuration(0);
      setExistingVideoUrl('');
      setCaptureStage('initial_photos');
      setCaptureMode('photo');
      setManualBarcodeInput('');
      setCameraBoxMode('idle');
      setViewMode('capture');
    },
    [orderRows, polaRows, returRecords, showToast]
  );

  const openCaptureForCodeRef = useRef(openCaptureForCode);
  useEffect(() => {
    openCaptureForCodeRef.current = openCaptureForCode;
  }, [openCaptureForCode]);

  const handleStartFullscreenScan = useCallback(() => {
    unlockAudioContext();
    setManualError('');
    setBarcodeCameraError(null);
    setBarcodeCameraReady(false);
    setCameraBoxMode('scan');
  }, []);

  const handleCloseFullscreenScan = useCallback(() => {
    setBarcodeCameraError(null);
    setBarcodeCameraReady(false);
    setCameraBoxMode('idle');
  }, []);

  const handleOpenManualBox = useCallback(() => {
    unlockAudioContext();
    setManualError('');
    setManualBarcodeInput('');
    setBarcodeCameraError(null);
    setCameraBoxMode('manual');
    window.setTimeout(() => {
      manualInputRef.current?.focus();
    }, 20);
  }, []);

  const handleCancelManualBox = useCallback(() => {
    setManualError('');
    setCameraBoxMode('idle');
  }, []);

  // Scanner barcode kamera fullscreen (sama seperti bagian Rekam)
  useEffect(() => {
    if (viewMode !== 'list' || cameraBoxMode !== 'scan') return;
    let cancelled = false;
    let scanTimer: number | null = null;
    let worker: Worker | null = null;
    let workerBusy = false;
    setBarcodeCameraError(null);
    setBarcodeCameraReady(false);

    async function startScanner() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setBarcodeCameraError('Kamera tidak tersedia di perangkat ini.');
        return;
      }
      try {
        const { width: targetWidth, height: targetHeight } =
          getTargetCameraDimensions(settings.videoResolution);
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: targetWidth, min: Math.min(1280, targetWidth) },
              height: { ideal: targetHeight, min: Math.min(720, targetHeight) },
              frameRate: { ideal: 30, max: 30 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        }
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        void applyContinuousAutofocus(stream);
        barcodeStreamRef.current = stream;
        if (!cancelled) {
          setBarcodeTorchSupported(isCameraTorchSupported(stream));
          setBarcodeTorchEnabled(false);
        }
        if (barcodeVideoRef.current) {
          barcodeVideoRef.current.setAttribute('playsinline', 'true');
          barcodeVideoRef.current.setAttribute('webkit-playsinline', 'true');
          barcodeVideoRef.current.srcObject = stream;
          await barcodeVideoRef.current.play().catch(() => {});
        }
        if (!cancelled) {
          setBarcodeCameraReady(true);
        }

        type NativeBarcodeDetectorCtor = {
          new (opts?: { formats?: string[] }): {
            detect: (src: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
          };
          getSupportedFormats?: () => Promise<string[]>;
        };
        const BarcodeDetectorCtor = (
          window as unknown as {
            BarcodeDetector?: NativeBarcodeDetectorCtor;
          }
        ).BarcodeDetector;

        const pickBestReturBarcode = (candidates: string[]): string | null => {
          const valid = candidates
            .map((c) => String(c || '').trim())
            .filter((c) => c.length >= 5 && !/^https?:\/\//i.test(c));
          if (valid.length === 0) return null;
          // Prioritaskan kode resi / order retur (SPXID, RTN, RET, JX, JP, JN, ID, Shopee 14+ char)
          const scored = [...valid].sort((a, b) => {
            const score = (v: string) => {
              let s = 0;
              if (/^(SPXID|RTN|RET|JX|JP|JT|JN|ID\d|SCP|ANT|2[0-9]{5}[A-Z0-9]{6,}|5[0-9]{14,})/i.test(v)) s += 50;
              if (v.length >= 8 && v.length <= 32) s += 20;
              if (/^[A-Za-z0-9._#-]+$/.test(v)) s += 10;
              return s;
            };
            return score(b) - score(a);
          });
          return scored[0];
        };

        const onFound = (vals: string[]) => {
          if (cancelled) return;
          const best = pickBestReturBarcode(vals);
          if (!best) return;
          cancelled = true;
          playSoundFeedback('start', settings.enableSound);
          setCameraBoxMode('idle');
          openCaptureForCodeRef.current(best);
        };

        let useNativeFastPath = false;
        if (
          BarcodeDetectorCtor &&
          typeof BarcodeDetectorCtor.getSupportedFormats === 'function'
        ) {
          try {
            const supported = await BarcodeDetectorCtor.getSupportedFormats();
            useNativeFastPath = hasRequiredNativeBarcodeFormats(supported);
          } catch {
            useNativeFastPath = false;
          }
        }

        if (useNativeFastPath && BarcodeDetectorCtor) {
          const detector = new BarcodeDetectorCtor({
            formats: [...REQUIRED_BARCODE_FORMATS],
          });
          let nativeBusy = false;
          let nativeTick = 0;
          const nativeCropCanvas = document.createElement('canvas');
          const nativeCropCtx = nativeCropCanvas.getContext('2d', {
            willReadFrequently: false,
          });
          scanTimer = window.setInterval(async () => {
            if (
              cancelled ||
              nativeBusy ||
              !barcodeVideoRef.current ||
              barcodeVideoRef.current.readyState < 2
            ) {
              return;
            }
            nativeBusy = true;
            try {
              const v = barcodeVideoRef.current;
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

              const hits = await detector.detect(detectSource);
              const rawList = (hits || [])
                .map((h) => String(h.rawValue || '').trim())
                .filter(Boolean);
              if (rawList.length > 0) {
                onFound(rawList);
              }
            } catch {
              // ignore frame error
            } finally {
              nativeBusy = false;
            }
          }, 50);
        } else {
          worker = new Worker(
            new URL('../workers/barcodeScanner.worker.ts', import.meta.url),
            { type: 'module' }
          );
          worker.onmessage = (ev: MessageEvent<ScanFrameWorkerResponse>) => {
            workerBusy = false;
            const resp = ev.data;
            if (!resp) return;
            const list =
              Array.isArray(resp.codes) && resp.codes.length > 0
                ? resp.codes
                : resp.code
                ? [resp.code]
                : [];
            if (list.length > 0) {
              onFound(list);
            }
          };
          worker.onerror = () => {
            workerBusy = false;
          };
          const canvas = document.createElement('canvas');
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          let frameId = 0;
          let workerBusySince = 0;
          scanTimer = window.setInterval(() => {
            if (workerBusy && workerBusySince > 0 && Date.now() - workerBusySince > 1800) {
              workerBusy = false;
              workerBusySince = 0;
            }
            const v = barcodeVideoRef.current;
            if (cancelled || !v || !ctx || !worker || workerBusy || v.readyState < 2) return;
            const vw = v.videoWidth || 0;
            const vh = v.videoHeight || 0;
            if (!vw || !vh) return;
            const { srcX, srcY, srcW, srcH, scanW: w, scanH: h } =
              computeBarcodeScanCropRect(vw, vh, frameId, 'scan');
            if (canvas.width !== w || canvas.height !== h) {
              canvas.width = w;
              canvas.height = h;
            }
            ctx.drawImage(v, srcX, srcY, srcW, srcH, 0, 0, w, h);
            const imgData = ctx.getImageData(0, 0, w, h);
            workerBusy = true;
            workerBusySince = Date.now();
            frameId += 1;
            const req: ScanFrameWorkerRequest = {
              id: frameId,
              width: w,
              height: h,
              buffer: imgData.data.buffer,
              fastMode: true,
            };
            worker.postMessage(req, [imgData.data.buffer]);
          }, 45);
        }
      } catch {
        if (!cancelled) {
          setBarcodeCameraError('Izin kamera ditolak atau kamera tidak tersedia.');
        }
      }
    }

    const handleReturOrientationFocusReset = () => {
      window.setTimeout(() => {
        if (!cancelled && barcodeStreamRef.current) {
          void applyContinuousAutofocus(barcodeStreamRef.current);
        }
      }, 280);
    };
    window.addEventListener('orientationchange', handleReturOrientationFocusReset);

    void startScanner();

    return () => {
      cancelled = true;
      window.removeEventListener('orientationchange', handleReturOrientationFocusReset);
      if (scanTimer !== null) window.clearInterval(scanTimer);
      if (worker) worker.terminate();
      setBarcodeTorchSupported(false);
      setBarcodeTorchEnabled(false);
      if (barcodeStreamRef.current) {
        barcodeStreamRef.current.getTracks().forEach((t) => t.stop());
        barcodeStreamRef.current = null;
      }
    };
  }, [viewMode, cameraBoxMode, barcodeCameraRetry, settings.enableSound]);

  const handleToggleBarcodeTorch = useCallback(async () => {
    const nextState = !barcodeTorchEnabled;
    const ok = await setCameraTorch(barcodeStreamRef.current, nextState);
    if (ok) {
      setBarcodeTorchEnabled(nextState);
    }
  }, [barcodeTorchEnabled]);

  // Dukungan scanner barcode fisik USB (keyboard wedge) saat di layar awal Retur
  useEffect(() => {
    if (viewMode !== 'list') return;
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
      if (cameraBoxModeRef.current === 'manual') return;

      const now = Date.now();
      if (now - lastKeyTime > 120) {
        keyBuffer = '';
      }
      lastKeyTime = now;

      if (e.key === 'Enter') {
        if (keyBuffer.trim().length >= 5) {
          const captured = keyBuffer.trim();
          keyBuffer = '';
          openCaptureForCodeRef.current(captured);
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
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [viewMode]);

  const appendCapturedPhotosForStage = useCallback(
    (incoming: DraftPhoto[], stageContext: ReturCaptureStage) => {
      const photoStage: ReturPhotoStage =
        stageContext === 'initial_photos' ? 'before' : 'after';

      setDraftPhotos((prev) => {
        const existingBefore = prev.filter((p) => p.stage === 'before').length;
        const allowedIncoming =
          photoStage === 'before'
            ? incoming.slice(0, Math.max(0, RETUR_INITIAL_PHOTO_TARGET - existingBefore))
            : incoming;

        if (allowedIncoming.length === 0) return prev;
        const tagged = allowedIncoming.map((p) => ({ ...p, stage: photoStage }));
        const nextList = [...prev, ...tagged];

        if (stageContext === 'initial_photos') {
          const nextBefore = nextList.filter((p) => p.stage === 'before').length;
          const nextAfter = nextList.filter((p) => p.stage === 'after').length;
          const hasVid = Boolean(draftVideoUrl || existingVideoUrl || draftVideoBlob);
          const nextStage = getNextReturCaptureStage('initial_photos', {
            beforeCount: nextBefore,
            afterCount: nextAfter,
            hasVideo: hasVid,
          });
          if (nextStage !== 'initial_photos') {
            if (stageTransitionTimerRef.current !== null) {
              window.clearTimeout(stageTransitionTimerRef.current);
            }
            stageTransitionTimerRef.current = window.setTimeout(() => {
              stageTransitionTimerRef.current = null;
              setCaptureStage((curr) =>
                curr === 'initial_photos' ? nextStage : curr
              );
              setCaptureMode(nextStage === 'unboxing_video' ? 'video' : 'photo');
              showToast(
                'success',
                nextStage === 'unboxing_video'
                  ? '3 foto awal selesai! Lanjut rekam video unboxing.'
                  : '3 foto awal selesai!'
              );
            }, 220);
          }
        }
        return nextList;
      });
    },
    [draftVideoBlob, draftVideoUrl, existingVideoUrl, showToast]
  );

  // Ambil foto dari kamera langsung
  const handleSnapPhoto = () => {
    const videoEl = captureVideoRef.current;
    if (!videoEl || !captureStreamRef.current) {
      setFormError('Kamera belum siap. Gunakan tombol Upload Foto dari Galeri.');
      return;
    }
    const now = new Date();
    const dataUrl = captureVideoFrameAsJpeg(videoEl, {
      nowDate: now,
      modeLabel: 'RETUR',
      identifier: activeNomorOrder || activeNomorResi || activeScannedCode,
      officerName: activePackerName || settings.packerName,
      deviceName: settings.deviceName,
    });
    if (!dataUrl) {
      setFormError('Frame kamera belum siap. Coba lagi sesaat.');
      return;
    }
    setFormError('');
    setShutterFlash(true);
    window.setTimeout(() => setShutterFlash(false), 180);
    playSoundFeedback('start', settings.enableSound);

    const id = `rph_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const fileName = buildReturPhotoFileName(
      now,
      activeNomorOrder || activeNomorResi || activeScannedCode,
      draftPhotos.length + 1
    );
    appendCapturedPhotosForStage(
      [
        {
          id,
          fileName,
          previewUrl: dataUrl,
          dataUrl,
          capturedAt: now.toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
          }),
        },
      ],
      captureStageRef.current
    );
  };

  // Upload foto dari galeri / file input (mendukung multi-select)
  const handlePhotoFilesSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    setFormError('');

    const stageNow = captureStageRef.current;
    const existingBefore = draftPhotos.filter((p) => p.stage === 'before').length;
    const filesToProcess =
      stageNow === 'initial_photos'
        ? files.slice(0, Math.max(0, RETUR_INITIAL_PHOTO_TARGET - existingBefore))
        : files;

    const added: DraftPhoto[] = [];
    for (let i = 0; i < filesToProcess.length; i++) {
      try {
        const now = new Date();
        const dataUrl = await compressFileToJpegDataUrl(filesToProcess[i], {
          nowDate: now,
          modeLabel: 'RETUR',
          identifier: activeNomorOrder || activeNomorResi || activeScannedCode,
          officerName: activePackerName || settings.packerName,
          deviceName: settings.deviceName,
        });
        const id = `rph_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`;
        const fileName = buildReturPhotoFileName(
          now,
          activeNomorOrder || activeNomorResi || activeScannedCode,
          draftPhotos.length + added.length + 1
        );
        added.push({
          id,
          fileName,
          previewUrl: dataUrl,
          dataUrl,
          capturedAt: now.toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
          }),
        });
      } catch {
        // skip unreadable image
      }
    }
    if (added.length > 0) {
      appendCapturedPhotosForStage(added, stageNow);
    } else {
      setFormError('Gagal membaca file foto yang dipilih.');
    }
  };

  // Rekam video langsung dari kamera (dengan burned-in WIB timestamp HQ)
  const handleStartVideoRecording = () => {
    if (!captureStreamRef.current) {
      setFormError('Kamera tidak tersedia. Gunakan tombol Upload Video dari Perangkat.');
      return;
    }
    setFormError('');
    try {
      if (timestampPipelineRef.current) {
        timestampPipelineRef.current.stop();
        timestampPipelineRef.current = null;
      }
      const tsHandle = createTimestampedRecordingStream({
        sourceStream: captureStreamRef.current,
        videoEl: captureVideoRef.current,
        modeLabel: 'RETUR UNBOXING',
        getIdentifier: () =>
          activeNomorOrder || activeNomorResi || activeScannedCode,
        officerName: activePackerName,
        deviceName: settings.deviceName,
      });
      timestampPipelineRef.current = tsHandle;

      const { recorder, mimeType: preferredMime } = createSafeMediaRecorder(
        tsHandle.stream,
        getTargetVideoBitrate(settings.videoResolution, isIOSDevice())
      );
      recordedChunksRef.current = [];
      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };
      recorder.onstop = () => {
        if (recordTimerRef.current !== null) {
          window.clearInterval(recordTimerRef.current);
          recordTimerRef.current = null;
        }
        if (timestampPipelineRef.current) {
          timestampPipelineRef.current.stop();
          timestampPipelineRef.current = null;
        }
        const elapsed = Math.max(
          1,
          Math.round((Date.now() - recordStartMsRef.current) / 1000)
        );
        const mime = recorder.mimeType || preferredMime || 'video/webm';
        const blob = new Blob(recordedChunksRef.current, { type: mime });
        if (blob.size > 0) {
          const url = URL.createObjectURL(blob);
          setDraftVideoBlob(blob);
          setDraftVideoUrl((prev) => {
            if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
            return url;
          });
          setDraftVideoFileName(
            buildReturVideoFileName(
              new Date(),
              activeNomorOrder || activeNomorResi || activeScannedCode,
              mime
            )
          );
          setDraftVideoDuration(elapsed);

          if (captureStageRef.current === 'unboxing_video') {
            window.setTimeout(() => {
              setCaptureStage('after_photos');
              setCaptureMode('photo');
              showToast('success', 'Video unboxing selesai! Lanjut foto barang setelah unboxing.');
            }, 200);
          }
        }
        setIsRecordingVideo(false);
      };

      recordStartMsRef.current = Date.now();
      setRecordingSeconds(0);
      setIsRecordingVideo(true);
      recorder.start(500);
      mediaRecorderRef.current = recorder;
      playSoundFeedback('start', settings.enableSound);

      recordTimerRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - recordStartMsRef.current) / 1000);
        setRecordingSeconds(secs);
      }, 250);
    } catch {
      if (timestampPipelineRef.current) {
        timestampPipelineRef.current.stop();
        timestampPipelineRef.current = null;
      }
      setFormError('Browser gagal memulai perekaman video. Gunakan Upload Video sebagai alternatif.');
      setIsRecordingVideo(false);
    }
  };

  const handleStopVideoRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
      playSoundFeedback('stop', settings.enableSound);
    }
  };

  // Upload video dari perangkat / galeri
  const handleVideoFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFormError('');
    const url = URL.createObjectURL(file);
    setDraftVideoBlob(file);
    setDraftVideoUrl((prev) => {
      if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
      return url;
    });
    setDraftVideoFileName(
      file.name ||
        buildReturVideoFileName(
          new Date(),
          activeNomorOrder || activeNomorResi || activeScannedCode,
          file.type || 'video/mp4'
        )
    );
    setDraftVideoDuration(1);

    if (stageTransitionTimerRef.current !== null) {
      window.clearTimeout(stageTransitionTimerRef.current);
      stageTransitionTimerRef.current = null;
    }
    if (
      captureStageRef.current === 'unboxing_video' ||
      draftPhotos.filter((p) => p.stage === 'before').length >=
        RETUR_INITIAL_PHOTO_TARGET
    ) {
      stageTransitionTimerRef.current = window.setTimeout(() => {
        stageTransitionTimerRef.current = null;
        setCaptureStage('after_photos');
        setCaptureMode('photo');
        showToast('success', 'Video unboxing siap! Lanjut foto barang setelah unboxing.');
      }, 200);
    }
  };

  const handleRemoveDraftPhoto = (photoId: string) => {
    setDraftPhotos((prev) => prev.filter((p) => p.id !== photoId));
  };

  const handleClearDraftVideo = () => {
    setDraftVideoBlob(null);
    setDraftVideoUrl((prev) => {
      if (prev.startsWith('blob:')) URL.revokeObjectURL(prev);
      return '';
    });
    setDraftVideoFileName('');
    setDraftVideoDuration(0);
  };

  // Simpan foto + video untuk 1 nomor order/resi
  const handleSubmitRetur = async () => {
    if (isRecordingVideo) {
      setFormError('Hentikan rekaman video terlebih dahulu sebelum menyimpan.');
      return;
    }

    const effectiveHasVideo = Boolean(draftVideoBlob || existingVideoUrl);
    const validation = validateReturSubmission({
      nomorOrder: activeNomorOrder,
      nomorResi: activeNomorResi,
      photoCount: draftPhotos.length,
      hasVideo: effectiveHasVideo,
      kondisi: activeKondisi,
      catatan: activeCatatan,
    });

    if (!validation.valid) {
      setFormError(validation.error || 'Lengkapi data retur terlebih dahulu.');
      return;
    }

    setIsSaving(true);
    setFormError('');
    try {
      const newPhotos = draftPhotos
        .filter((p) => Boolean(p.dataUrl))
        .map((p) => ({
          id: p.id,
          fileName: p.fileName,
          dataUrl: p.dataUrl as string,
          stage: p.stage,
        }));
      const retainedPhotos: ReturPhotoItem[] = draftPhotos
        .filter((p) => !p.dataUrl && Boolean(p.serverUrl))
        .map((p) => ({
          id: p.id,
          fileName: p.fileName,
          url: p.serverUrl as string,
          capturedAt: p.capturedAt,
          stage: p.stage,
        }));

      const result = await onSaveRetur({
        existingRecordId: editingRecordId,
        nomorOrder: activeNomorOrder.trim(),
        nomorResi: activeNomorResi.trim(),
        scannedCode:
          activeScannedCode || activeNomorResi.trim() || activeNomorOrder.trim(),
        kondisi: activeKondisi,
        catatan: activeCatatan.trim(),
        newPhotos,
        retainedPhotos,
        videoBlob: draftVideoBlob,
        videoFileName: draftVideoFileName,
        videoMimeType: draftVideoBlob?.type || 'video/webm',
        videoDurationSeconds: draftVideoDuration,
      });

      if (!result.ok) {
        setFormError(result.error || 'Gagal menyimpan bukti retur.');
        return;
      }

      playSoundFeedback('pickup_ok', settings.enableSound);
      showToast('success', 'Bukti foto & video retur berhasil disimpan.');
      stopCaptureCamera();
      setViewMode('list');
    } finally {
      setIsSaving(false);
    }
  };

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

  const todaysReturRecords = useMemo(() => {
    void todayWibDate;
    return getTodaysRetursList(returRecords);
  }, [returRecords, todayWibDate]);

  const handleDriveImgError = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>, rawOriginalUrl?: string) => {
      const img = e.currentTarget;
      const stage = img.dataset.fallbackStage || '0';
      if (stage === '0') {
        const fallback = toFallbackDriveImageUrl(rawOriginalUrl);
        if (fallback && img.src !== fallback) {
          img.dataset.fallbackStage = '1';
          img.src = fallback;
          return;
        }
      }
      img.dataset.fallbackStage = '2';
      img.style.opacity = '0.25';
    },
    []
  );

  const activeDetailRecord = useMemo(
    () => returRecords.find((r) => r.id === detailRecordId) || null,
    [returRecords, detailRecordId]
  );

  // =========================================================================
  // TAMPILAN 2: RUANG KERJA DOKUMENTASI RETUR BERTAHAP
  // Scan -> 3x Foto Awal -> Video Unboxing -> Foto Setelah Unboxing -> Semua Bukti Muncul
  // =========================================================================
  if (viewMode === 'capture') {
    const activeVideoPreview = draftVideoUrl || existingVideoUrl;
    const beforePhotos = draftPhotos.filter((p) => p.stage === 'before');
    const afterPhotos = draftPhotos.filter((p) => p.stage === 'after');
    const legacyPhotos = draftPhotos.filter((p) => !p.stage);
    const stageOrder: ReturCaptureStage[] = [
      'initial_photos',
      'unboxing_video',
      'after_photos',
      'summary',
    ];
    const currentStageIndex = stageOrder.indexOf(captureStage);

    // =========================================================================
    // TAHAP 2 — VIDEO UNBOXING FULLSCREEN (SAMA SEPERTI LAYAR REKAM PACKING)
    // =========================================================================
    if (captureStage === 'unboxing_video') {
      return (
        <div
          data-testid="retur-capture-workspace"
          data-retur-stage={captureStage}
          className="fixed inset-0 z-50 w-full h-dvh bg-black overflow-hidden"
        >
          <input
            ref={videoFileInputRef}
            data-testid="retur-video-file-input"
            type="file"
            accept="video/*"
            onChange={handleVideoFileSelected}
            className="hidden"
          />

          {/* Kamera Fullscreen Edge-to-Edge */}
          <video
            ref={captureVideoRef}
            autoPlay
            playsInline
            muted
            className={`w-full h-full object-cover ${cameraError ? 'hidden' : 'block'}`}
          />

          {/* Fallback jika kamera gagal dibuka */}
          {cameraError && (
            <div className="absolute inset-0 z-10 bg-neutral-950 flex flex-col items-center justify-center gap-3 p-6 text-center">
              <CameraOff className="w-10 h-10 text-neutral-400" />
              <p className="text-xs sm:text-sm text-neutral-300 max-w-sm leading-relaxed">
                {cameraError}
              </p>
              <button
                type="button"
                onClick={() => setCameraRetryKey((k) => k + 1)}
                className="h-10 px-4 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Coba Kamera Lagi</span>
              </button>
            </div>
          )}

          {/* Overlay Fullscreen Atas + Bawah (aman di bawah Dynamic Island & Home Bar iPhone) */}
          <div
            data-testid="retur-fullscreen-video-overlay"
            className="absolute inset-0 z-20 flex flex-col justify-between pointer-events-none"
          >
            {/* Scrim Atas: REC / Tahap 2/4 + Jam WIB + Tombol Kembali */}
            <div className="w-full bg-gradient-to-b from-black/85 via-black/45 to-transparent pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))] pt-[max(calc(env(safe-area-inset-top)+14px),3.75rem)] sm:pt-5 pb-8 landscape:pt-2.5 landscape:pb-2 space-y-2.5 pointer-events-auto">
              <div className="max-w-2xl mx-auto w-full flex items-center justify-between gap-2">
                {isRecordingVideo ? (
                  <div
                    data-testid="retur-rec-timer"
                    className="inline-flex items-center gap-2 bg-neutral-950/85 backdrop-blur-md border border-red-500/80 px-3 py-1.5 rounded-full text-sm text-white shadow-lg shrink-0"
                  >
                    <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse shrink-0" />
                    <span className="font-bold tracking-wide">REC</span>
                    <span className="font-mono font-bold tabular-nums">
                      {formatDurationMMSS(recordingSeconds)}
                    </span>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid="retur-back-btn"
                    onClick={() => {
                      if (stageTransitionTimerRef.current !== null) {
                        window.clearTimeout(stageTransitionTimerRef.current);
                        stageTransitionTimerRef.current = null;
                      }
                      stopCaptureCamera();
                      setCaptureStage('initial_photos');
                      setCaptureMode('photo');
                    }}
                    aria-label="Kembali ke foto awal"
                    className="h-10 px-3 rounded-xl bg-neutral-950/85 hover:bg-neutral-900 backdrop-blur-md border border-white/25 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Kembali</span>
                  </button>
                )}

                <div className="flex flex-col items-end gap-1 min-w-0 shrink-0">
                  <span
                    data-testid="retur-stage-indicator"
                    className="text-[11px] font-bold text-neutral-100 bg-neutral-950/80 backdrop-blur-md border border-white/20 px-2.5 py-0.5 rounded-full tabular-nums whitespace-nowrap"
                  >
                    Tahap 2 / 4
                  </span>
                  <span
                    data-testid="retur-live-wib-timestamp"
                    className="font-mono text-[11px] font-semibold text-amber-200 bg-neutral-950/75 backdrop-blur-md border border-white/15 px-2.5 py-0.5 rounded-full tabular-nums whitespace-nowrap"
                  >
                    {liveWibClock}
                  </span>
                </div>
              </div>

              {formError && (
                <div
                  data-testid="retur-form-error"
                  role="alert"
                  className="max-w-md mx-auto w-full px-3 py-2 rounded-xl bg-red-950/90 border border-red-500/70 text-red-100 text-xs font-medium flex items-start gap-2 shadow-xl"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{formError}</span>
                </div>
              )}
            </div>

            {/* Scrim Bawah: Info Order/Resi + Tombol Mulai Rekam / Stop + Upload Video */}
            <div className="w-full bg-gradient-to-t from-black/85 via-black/45 to-transparent px-4 pt-6 pb-[max(calc(env(safe-area-inset-bottom)+18px),1.5rem)] pointer-events-auto">
              <div className="max-w-md mx-auto w-full space-y-2.5">
                <div className="bg-neutral-500/35 backdrop-blur-md border border-white/25 rounded-xl px-3.5 py-2.5 shadow-sm flex items-center justify-between gap-2 text-xs">
                  <span className="text-white/85 font-medium shrink-0">
                    {activeDetectedLabel}
                  </span>
                  <span
                    data-testid="retur-active-identifier"
                    className="font-mono font-bold text-emerald-300 truncate"
                  >
                    {activeNomorResi || activeNomorOrder || activeScannedCode}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  {!isRecordingVideo ? (
                    <>
                      <button
                        type="button"
                        data-testid="retur-start-video-btn"
                        onClick={handleStartVideoRecording}
                        disabled={Boolean(cameraError)}
                        className="flex-1 min-h-[48px] px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.99] disabled:opacity-45 text-white font-bold text-sm inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer shadow-lg transition-all"
                      >
                        <Video className="w-4 h-4 shrink-0" />
                        <span>Mulai Rekam</span>
                      </button>
                      <button
                        type="button"
                        data-testid="retur-upload-video-btn"
                        onClick={() => videoFileInputRef.current?.click()}
                        className="min-h-[48px] px-4 py-2.5 rounded-xl bg-neutral-950/85 hover:bg-neutral-900 border border-white/25 text-white font-semibold text-xs sm:text-sm inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer transition-colors"
                      >
                        <Upload className="w-4 h-4 shrink-0" />
                        <span>Upload Video</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-testid="retur-stop-video-btn"
                      onClick={handleStopVideoRecording}
                      className="w-full min-h-[50px] px-4 py-3 rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.99] text-white font-bold text-sm inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer shadow-xl transition-all"
                    >
                      <StopCircle className="w-4 h-4 shrink-0" />
                      <span>Stop Rekaman ({formatDurationMMSS(recordingSeconds)})</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      );
    }

    // =========================================================================
    // TAHAP 1 & TAHAP 3 — KAMERA FOTO FULLSCREEN (SAMA SEPERTI VIDEO UNBOXING & PACKING)
    // =========================================================================
    if (captureStage === 'initial_photos' || captureStage === 'after_photos') {
      const isInitialPhotoStage = captureStage === 'initial_photos';
      const stageBadgeLabel = isInitialPhotoStage ? 'Tahap 1 / 4' : 'Tahap 3 / 4';
      return (
        <div
          data-testid="retur-capture-workspace"
          data-retur-stage={captureStage}
          className="fixed inset-0 z-50 w-full h-dvh bg-black overflow-hidden"
        >
          <input
            ref={photoFileInputRef}
            data-testid="retur-photo-file-input"
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => void handlePhotoFilesSelected(e)}
            className="hidden"
          />

          {/* Kamera Foto Fullscreen Edge-to-Edge */}
          <video
            ref={captureVideoRef}
            autoPlay
            playsInline
            muted
            className={`w-full h-full object-cover ${cameraError ? 'hidden' : 'block'}`}
          />

          {/* Kilatan shutter singkat saat tombol jepret ditekan */}
          {shutterFlash && (
            <div className="absolute inset-0 z-10 bg-white/80 pointer-events-none transition-opacity" />
          )}

          {/* Fallback jika kamera gagal dibuka */}
          {cameraError && (
            <div className="absolute inset-0 z-10 bg-neutral-950 flex flex-col items-center justify-center gap-3 p-6 text-center">
              <CameraOff className="w-10 h-10 text-neutral-400" />
              <p className="text-xs sm:text-sm text-neutral-300 max-w-sm leading-relaxed">
                {cameraError}
              </p>
              <button
                type="button"
                onClick={() => setCameraRetryKey((k) => k + 1)}
                className="h-10 px-4 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Coba Kamera Lagi</span>
              </button>
            </div>
          )}

          {/* Overlay Fullscreen Atas + Bawah (aman di bawah Dynamic Island & Home Bar iPhone) */}
          <div
            data-testid="retur-fullscreen-photo-overlay"
            className="absolute inset-0 z-20 flex flex-col justify-between pointer-events-none"
          >
            {/* Scrim Atas: Tombol Kembali + Tahap X/4 + Jam WIB */}
            <div className="w-full bg-gradient-to-b from-black/85 via-black/45 to-transparent px-4 pt-[max(calc(env(safe-area-inset-top)+14px),3.75rem)] sm:pt-5 pb-8 space-y-2.5 pointer-events-auto">
              <div className="max-w-2xl mx-auto w-full flex items-center justify-between gap-2">
                <button
                  type="button"
                  data-testid="retur-back-btn"
                  onClick={() => {
                    if (stageTransitionTimerRef.current !== null) {
                      window.clearTimeout(stageTransitionTimerRef.current);
                      stageTransitionTimerRef.current = null;
                    }
                    stopCaptureCamera();
                    if (isInitialPhotoStage) {
                      setViewMode('list');
                    } else {
                      setCaptureStage('unboxing_video');
                      setCaptureMode('video');
                    }
                  }}
                  aria-label={
                    isInitialPhotoStage
                      ? 'Kembali ke daftar retur'
                      : 'Kembali ke video unboxing'
                  }
                  className="h-10 px-3 rounded-xl bg-neutral-950/85 hover:bg-neutral-900 backdrop-blur-md border border-white/25 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Kembali</span>
                </button>

                <div className="flex flex-col items-end gap-1 min-w-0 shrink-0">
                  <span
                    data-testid="retur-stage-indicator"
                    className="text-[11px] font-bold text-neutral-100 bg-neutral-950/80 backdrop-blur-md border border-white/20 px-2.5 py-0.5 rounded-full tabular-nums whitespace-nowrap"
                  >
                    {stageBadgeLabel}
                  </span>
                  <span
                    data-testid="retur-live-wib-timestamp"
                    className="font-mono text-[11px] font-semibold text-amber-200 bg-neutral-950/75 backdrop-blur-md border border-white/15 px-2.5 py-0.5 rounded-full tabular-nums whitespace-nowrap"
                  >
                    {liveWibClock}
                  </span>
                </div>
              </div>

              {formError && (
                <div
                  data-testid="retur-form-error"
                  role="alert"
                  className="max-w-md mx-auto w-full px-3 py-2 rounded-xl bg-red-950/90 border border-red-500/70 text-red-100 text-xs font-medium flex items-start gap-2 shadow-xl"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{formError}</span>
                </div>
              )}
            </div>

            {/* Scrim Bawah: Progress Foto + Info Order/Resi + Tombol Jepret & Upload */}
            <div className="w-full bg-gradient-to-t from-black/85 via-black/45 to-transparent px-4 pt-6 pb-[max(calc(env(safe-area-inset-bottom)+18px),1.5rem)] pointer-events-auto">
              <div className="max-w-md mx-auto w-full space-y-2.5">
                {/* Progress 3 Slot Foto Awal (khusus Tahap 1) */}
                {isInitialPhotoStage && (
                  <div className="flex items-center gap-2">
                    {[0, 1, 2].map((slotIdx) => {
                      const filled = Boolean(beforePhotos[slotIdx]);
                      return (
                        <div
                          key={slotIdx}
                          data-testid={`retur-initial-slot-${slotIdx + 1}`}
                          className={`flex-1 h-8 rounded-lg backdrop-blur-md border text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors ${
                            filled
                              ? 'bg-emerald-500/30 border-emerald-400/70 text-emerald-200'
                              : 'bg-neutral-950/60 border-white/20 text-white/75'
                          }`}
                        >
                          {filled ? (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          ) : (
                            <Camera className="w-3.5 h-3.5 shrink-0" />
                          )}
                          <span>Foto {slotIdx + 1}</span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Info Nomor Resi / Order */}
                <div className="bg-neutral-500/35 backdrop-blur-md border border-white/25 rounded-xl px-3.5 py-2.5 shadow-sm flex items-center justify-between gap-2 text-xs">
                  <span className="text-white/85 font-medium shrink-0">
                    {activeDetectedLabel}
                  </span>
                  <span
                    data-testid="retur-active-identifier"
                    className="font-mono font-bold text-emerald-300 truncate"
                  >
                    {activeNomorResi || activeNomorOrder || activeScannedCode}
                  </span>
                </div>

                {/* Tombol Selesai & Tampilkan Semua (khusus Tahap 3 setelah >= 1 foto akhir) */}
                {!isInitialPhotoStage && afterPhotos.length >= 1 && (
                  <button
                    type="button"
                    data-testid="retur-reveal-summary-btn"
                    onClick={() => {
                      stopCaptureCamera();
                      setCaptureStage('summary');
                    }}
                    className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-bold text-sm inline-flex items-center justify-center gap-2 shadow-xl cursor-pointer transition-all"
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Selesai &amp; Tampilkan Semua ({afterPhotos.length} Foto Akhir)</span>
                  </button>
                )}

                {/* Tombol Aksi Utama: Jepret Foto & Upload Foto */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="retur-snap-photo-btn"
                    onClick={handleSnapPhoto}
                    disabled={
                      Boolean(cameraError) ||
                      (isInitialPhotoStage &&
                        beforePhotos.length >= RETUR_INITIAL_PHOTO_TARGET)
                    }
                    className="flex-1 min-h-[48px] px-4 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 active:scale-[0.99] disabled:opacity-45 text-white font-bold text-sm inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer shadow-lg transition-all"
                  >
                    <Camera className="w-4 h-4 shrink-0" />
                    <span>
                      {isInitialPhotoStage
                        ? `Jepret Foto (${Math.min(beforePhotos.length + 1, RETUR_INITIAL_PHOTO_TARGET)}/${RETUR_INITIAL_PHOTO_TARGET})`
                        : afterPhotos.length > 0
                        ? `Tambah Foto (${afterPhotos.length})`
                        : 'Jepret Foto Akhir'}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="retur-upload-photo-btn"
                    onClick={() => photoFileInputRef.current?.click()}
                    className="min-h-[48px] px-4 py-2.5 rounded-xl bg-neutral-950/85 hover:bg-neutral-900 border border-white/25 text-white font-semibold text-xs sm:text-sm inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    <Upload className="w-4 h-4 shrink-0" />
                    <span>Upload Foto</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        data-testid="retur-capture-workspace"
        data-retur-stage={captureStage}
        className="flex-1 min-h-0 h-full w-full overflow-y-auto overscroll-contain"
      >
        <div className="max-w-5xl mx-auto w-full space-y-4 pb-6">
          {/* Baris Header Ringkas: Tombol Kembali + Identitas Order/Resi + Tahap 4 / 4 */}
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  data-testid="retur-back-btn"
                  onClick={() => {
                    if (isRecordingVideo) return;
                    stopCaptureCamera();
                    setViewMode('list');
                  }}
                  disabled={isRecordingVideo}
                  aria-label="Kembali ke daftar retur"
                  className="w-10 h-10 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-700 flex items-center justify-center text-neutral-700 dark:text-neutral-200 shrink-0 cursor-pointer disabled:opacity-40"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                    <span>Proses Retur</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-neutral-700 dark:text-neutral-300">
                      {activeDetectedLabel}
                    </span>
                  </div>
                  <h2
                    data-testid="retur-active-identifier"
                    className="text-base sm:text-lg font-bold font-mono tracking-tight text-neutral-900 dark:text-white truncate"
                  >
                    {activeNomorResi || activeNomorOrder || activeScannedCode}
                  </h2>
                </div>
              </div>

              <div
                data-testid="retur-stage-indicator"
                className="text-xs font-bold text-orange-600 dark:text-orange-400 bg-orange-500/10 border border-orange-500/25 px-3 py-1.5 rounded-full tabular-nums shrink-0"
              >
                Tahap {Math.max(1, currentStageIndex + 1)} / 4
              </div>
            </div>
          </div>

          {/* Input file tersembunyi untuk foto & video (untuk tombol Tambah Foto / Ganti Video di Tahap 4) */}
          <input
            ref={photoFileInputRef}
            data-testid="retur-photo-file-input"
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => void handlePhotoFilesSelected(e)}
            className="hidden"
          />
          <input
            ref={videoFileInputRef}
            data-testid="retur-video-file-input"
            type="file"
            accept="video/*"
            onChange={handleVideoFileSelected}
            className="hidden"
          />

          {/* TAHAP 4: SEMUA BUKTI MUNCUL BERSAMAAN SETELAH SEMUA TAHAP SELESAI */}
          <div
            data-testid="retur-summary-panel"
            className="space-y-4"
          >
              {/* Nomor Order & Nomor Resi */}
              <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="retur-order-input"
                      className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-1"
                    >
                      Nomor Order
                    </label>
                    <input
                      id="retur-order-input"
                      data-testid="retur-order-field"
                      type="text"
                      value={activeNomorOrder}
                      onChange={(e) => setActiveNomorOrder(e.target.value)}
                      placeholder="Opsional jika sudah ada resi"
                      className="w-full h-10 px-3 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 text-sm font-mono text-neutral-900 dark:text-white focus:outline-none focus:border-orange-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="retur-resi-input"
                      className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-1"
                    >
                      Nomor Resi
                    </label>
                    <input
                      id="retur-resi-input"
                      data-testid="retur-resi-field"
                      type="text"
                      value={activeNomorResi}
                      onChange={(e) => setActiveNomorResi(e.target.value)}
                      placeholder="Opsional jika sudah ada order"
                      className="w-full h-10 px-3 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 text-sm font-mono text-neutral-900 dark:text-white focus:outline-none focus:border-orange-500"
                    />
                  </div>
                </div>
              </div>

              {/* Semua Bukti: Foto Awal, Video Unboxing, Foto Setelah Unboxing */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                <div className="lg:col-span-7 space-y-4">
                  {/* Foto Awal (3x) */}
                  <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-bold text-neutral-800 dark:text-neutral-200">
                        Foto Awal ({beforePhotos.length})
                      </h3>
                      <button
                        type="button"
                        data-testid="retur-retake-initial-btn"
                        onClick={() => {
                          setCaptureStage('initial_photos');
                          setCaptureMode('photo');
                        }}
                        className="text-xs font-semibold text-orange-600 dark:text-orange-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Camera className="w-3.5 h-3.5" />
                        <span>Tambah / Ulangi Foto Awal</span>
                      </button>
                    </div>
                    {beforePhotos.length === 0 ? (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        Belum ada foto awal.
                      </p>
                    ) : (
                      <div
                        data-testid="retur-before-photos-grid"
                        className="grid grid-cols-3 gap-2.5"
                      >
                        {beforePhotos.map((photo, idx) => (
                          <div
                            key={photo.id}
                            className="relative group aspect-square rounded-xl overflow-hidden bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setLightboxImage({
                                  urls: beforePhotos.map((p) => p.previewUrl),
                                  index: idx,
                                  title: `${activeNomorResi || activeNomorOrder} · Foto Awal`,
                                })
                              }
                              aria-label={`Lihat foto awal ${idx + 1}`}
                              className="w-full h-full cursor-pointer"
                            >
                              <img
                                src={photo.previewUrl}
                                alt={`Foto awal ${idx + 1}`}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover"
                              />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveDraftPhoto(photo.id)}
                              aria-label={`Hapus foto awal ${idx + 1}`}
                              className="absolute top-1 right-1 w-7 h-7 rounded-full bg-black/70 hover:bg-red-600 text-white flex items-center justify-center cursor-pointer transition-colors"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Foto Setelah Unboxing */}
                  <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-bold text-neutral-800 dark:text-neutral-200">
                        Foto Setelah Unboxing ({afterPhotos.length})
                      </h3>
                      <button
                        type="button"
                        data-testid="retur-add-after-photo-btn"
                        onClick={() => {
                          setCaptureStage('after_photos');
                          setCaptureMode('photo');
                        }}
                        className="text-xs font-semibold text-orange-600 dark:text-orange-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Tambah Foto Akhir</span>
                      </button>
                    </div>
                    {afterPhotos.length === 0 ? (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        Belum ada foto setelah unboxing.
                      </p>
                    ) : (
                      <div
                        data-testid="retur-after-photos-grid"
                        className="grid grid-cols-3 gap-2.5"
                      >
                        {afterPhotos.map((photo, idx) => (
                          <div
                            key={photo.id}
                            className="relative group aspect-square rounded-xl overflow-hidden bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setLightboxImage({
                                  urls: afterPhotos.map((p) => p.previewUrl),
                                  index: idx,
                                  title: `${activeNomorResi || activeNomorOrder} · Foto Setelah Unboxing`,
                                })
                              }
                              aria-label={`Lihat foto setelah unboxing ${idx + 1}`}
                              className="w-full h-full cursor-pointer"
                            >
                              <img
                                src={photo.previewUrl}
                                alt={`Foto setelah unboxing ${idx + 1}`}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover"
                              />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveDraftPhoto(photo.id)}
                              aria-label={`Hapus foto setelah unboxing ${idx + 1}`}
                              className="absolute top-1 right-1 w-7 h-7 rounded-full bg-black/70 hover:bg-red-600 text-white flex items-center justify-center cursor-pointer transition-colors"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Foto lama tanpa tag tahap (jika mengedit data lama) */}
                  {legacyPhotos.length > 0 && (
                    <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4 space-y-3">
                      <h3 className="text-xs font-bold text-neutral-800 dark:text-neutral-200">
                        Foto Tersimpan Lainnya ({legacyPhotos.length})
                      </h3>
                      <div
                        data-testid="retur-draft-photos-grid"
                        className="grid grid-cols-3 gap-2.5"
                      >
                        {legacyPhotos.map((photo, idx) => (
                          <div
                            key={photo.id}
                            className="relative group aspect-square rounded-xl overflow-hidden bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setLightboxImage({
                                  urls: legacyPhotos.map((p) => p.previewUrl),
                                  index: idx,
                                  title: activeNomorResi || activeNomorOrder,
                                })
                              }
                              aria-label={`Lihat foto retur ${idx + 1}`}
                              className="w-full h-full cursor-pointer"
                            >
                              <img
                                src={photo.previewUrl}
                                alt={`Foto retur ${idx + 1}`}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover"
                              />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveDraftPhoto(photo.id)}
                              aria-label={`Hapus foto retur ${idx + 1}`}
                              className="absolute top-1 right-1 w-7 h-7 rounded-full bg-black/70 hover:bg-red-600 text-white flex items-center justify-center cursor-pointer transition-colors"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Kolom Kanan: Video Unboxing + Kondisi & Catatan + Simpan */}
                <div className="lg:col-span-5 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4 space-y-4">
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-bold text-neutral-800 dark:text-neutral-200">
                        Video Unboxing Retur
                      </h3>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          data-testid="retur-retake-video-btn"
                          onClick={() => {
                            setCaptureStage('unboxing_video');
                            setCaptureMode('video');
                          }}
                          className="text-xs font-semibold text-orange-600 dark:text-orange-400 hover:underline cursor-pointer"
                        >
                          {activeVideoPreview ? 'Rekam Ulang' : 'Rekam Video'}
                        </button>
                        {draftVideoUrl && (
                          <button
                            type="button"
                            onClick={handleClearDraftVideo}
                            className="text-xs font-semibold text-red-600 dark:text-red-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Hapus</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {activeVideoPreview ? (
                      <div
                        data-testid="retur-draft-video-preview"
                        className="space-y-2"
                      >
                        {isDirectPlayableVideoUrl(activeVideoPreview) ? (
                          <video
                            src={activeVideoPreview}
                            controls
                            playsInline
                            className="w-full max-h-52 rounded-xl bg-black border border-neutral-200 dark:border-neutral-700"
                          />
                        ) : (
                          <a
                            href={activeVideoPreview}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-orange-600 dark:text-orange-400 hover:underline"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>Buka video retur tersimpan</span>
                          </a>
                        )}
                        <div className="text-[11px] text-neutral-500 dark:text-neutral-400 flex items-center justify-between gap-2">
                          <span className="truncate font-mono">
                            {draftVideoFileName || 'Video retur siap diunggah'}
                          </span>
                          {draftVideoDuration > 0 && (
                            <span className="tabular-nums shrink-0">
                              {formatDurationMMSS(draftVideoDuration)}
                            </span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 py-1">
                        Belum ada video unboxing.
                      </p>
                    )}
                  </div>

                  {/* Kondisi & Catatan Retur (Kondisi WAJIB diisi) */}
                  <div
                    data-testid="retur-condition-section"
                    className={`pt-3 border-t space-y-2.5 ${
                      formError && /kondisi/i.test(formError)
                        ? 'border-red-400 dark:border-red-700'
                        : 'border-neutral-200 dark:border-neutral-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-neutral-800 dark:text-neutral-200">
                        Kondisi Barang <span className="text-red-500">*</span>
                      </span>
                      <span
                        data-testid="retur-condition-required-badge"
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          activeKondisi
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-red-500/15 text-red-600 dark:text-red-300'
                        }`}
                      >
                        {activeKondisi ? 'Terpilih' : 'Wajib dipilih'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {RETUR_CONDITIONS.map((cond) => {
                        const selected = activeKondisi === cond;
                        return (
                          <button
                            key={cond}
                            type="button"
                            data-testid={`retur-condition-chip-${cond.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                            aria-pressed={selected}
                            onClick={() => {
                              setActiveKondisi(cond);
                              if (formError && /kondisi/i.test(formError)) {
                                setFormError('');
                              }
                            }}
                            className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                              selected
                                ? 'bg-orange-500 text-white border-orange-500'
                                : 'bg-neutral-50 dark:bg-neutral-950 text-neutral-700 dark:text-neutral-300 border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800'
                            }`}
                          >
                            {cond}
                          </button>
                        );
                      })}
                    </div>
                    <textarea
                      data-testid="retur-notes-input"
                      value={activeCatatan}
                      onChange={(e) => {
                        setActiveCatatan(e.target.value);
                        if (formError && /catatan|lainnya/i.test(formError)) {
                          setFormError('');
                        }
                      }}
                      rows={2}
                      placeholder={
                        activeKondisi === 'Lainnya'
                          ? 'Wajib isi keterangan kondisi barang lainnya...'
                          : 'Catatan kondisi retur (opsional, mis. dus penyok, kurang 1 item)...'
                      }
                      className="w-full px-3 py-2 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-700 text-xs text-neutral-900 dark:text-white placeholder:text-neutral-400 focus:outline-none focus:border-orange-500 resize-none"
                    />
                  </div>

                  {formError && (
                    <div
                      data-testid="retur-form-error"
                      role="alert"
                      className="px-3 py-2 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800/70 text-red-700 dark:text-red-300 text-xs font-medium flex items-start gap-2"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{formError}</span>
                    </div>
                  )}

                  {/* Tombol Simpan Utama */}
                  <button
                    type="button"
                    data-testid="retur-save-btn"
                    disabled={isSaving || isRecordingVideo}
                    onClick={() => void handleSubmitRetur()}
                    className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-orange-500 hover:bg-orange-600 active:scale-[0.99] disabled:opacity-55 text-white font-bold text-sm inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-all"
                  >
                    {isSaving ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                        <span>Menyimpan Bukti Retur...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>Simpan Bukti Retur</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

        {/* Lightbox Foto Zoom */}
        {lightboxImage && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[70] bg-black/90 backdrop-blur-sm flex flex-col items-center justify-center p-4"
            onClick={() => setLightboxImage(null)}
          >
            <div
              className="relative max-w-3xl w-full flex flex-col items-center gap-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-full flex items-center justify-between text-white text-xs font-medium">
                <span className="font-mono truncate">
                  {lightboxImage.title} · Foto {lightboxImage.index + 1} /{' '}
                  {lightboxImage.urls.length}
                </span>
                <button
                  type="button"
                  onClick={() => setLightboxImage(null)}
                  aria-label="Tutup tampilan foto"
                  className="w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <img
                src={toDisplayableDriveImageUrl(lightboxImage.urls[lightboxImage.index], 1400)}
                alt={`Preview retur ${lightboxImage.index + 1}`}
                referrerPolicy="no-referrer"
                onError={(e) =>
                  handleDriveImgError(e, lightboxImage.urls[lightboxImage.index])
                }
                className="max-h-[75vh] w-auto max-w-full rounded-xl object-contain"
              />
              {lightboxImage.urls.length > 1 && (
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    aria-label="Foto sebelumnya"
                    onClick={() =>
                      setLightboxImage((prev) =>
                        prev
                          ? {
                              ...prev,
                              index:
                                (prev.index - 1 + prev.urls.length) %
                                prev.urls.length,
                            }
                          : null
                      )
                    }
                    className="w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Foto berikutnya"
                    onClick={() =>
                      setLightboxImage((prev) =>
                        prev
                          ? {
                              ...prev,
                              index: (prev.index + 1) % prev.urls.length,
                            }
                          : null
                      )
                    }
                    className="w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // TAMPILAN 1: BAGIAN SCAN SAMA DENGAN REKAM + VIEW BAWAH RINGKAS
  // (No. Order atau Resi, Foto, dan Video)
  // =========================================================================
  return (
    <div
      data-testid="retur-main-view"
      className="flex-1 min-h-0 h-full w-full flex flex-col gap-3 overflow-hidden"
    >
      {/* BAGIAN ATAS: SAMA PERSIS DENGAN BAGIAN REKAM (Scan Mulai & Input Manual) */}
      <div className="shrink-0">
        {cameraBoxMode === 'manual' ? (
          <form
            data-testid="retur-manual-panel"
            onSubmit={(e) => {
              e.preventDefault();
              openCaptureForCode(manualBarcodeInput);
            }}
            className="w-full max-w-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4 shadow-xs flex flex-col gap-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="returManualBarcodeInputField"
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
              id="returManualBarcodeInputField"
              ref={manualInputRef}
              type="text"
              autoComplete="off"
              data-testid="retur-code-input"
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
                data-testid="retur-code-error"
                role="alert"
                className="text-xs text-red-600 dark:text-red-400 font-medium leading-snug"
              >
                {manualError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-0.5">
              <button
                type="button"
                data-testid="retur-manual-cancel-btn"
                onClick={handleCancelManualBox}
                className="h-10 px-4 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 text-xs font-semibold cursor-pointer transition-colors"
              >
                Batal
              </button>
              <button
                type="submit"
                data-testid="retur-start-btn"
                className="h-10 px-5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-bold text-xs cursor-pointer transition-colors"
              >
                Simpan
              </button>
            </div>
          </form>
        ) : (
          <div
            data-testid="retur-standby-panel"
            className="grid grid-cols-2 gap-2.5 sm:max-w-md"
          >
            <button
              type="button"
              data-testid="retur-scan-camera-btn"
              onClick={handleStartFullscreenScan}
              className="w-full min-h-[52px] px-4 rounded-xl bg-orange-500 hover:bg-orange-600 active:scale-[0.99] text-white font-bold text-sm inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-all whitespace-nowrap"
            >
              <ScanBarcode className="w-5 h-5 shrink-0" />
              <span>Scan Mulai</span>
            </button>

            <button
              type="button"
              data-testid="retur-manual-mode-btn"
              onClick={handleOpenManualBox}
              className="w-full min-h-[52px] px-4 rounded-xl bg-white dark:bg-neutral-900 hover:bg-neutral-50 dark:hover:bg-neutral-800 active:scale-[0.99] border border-neutral-200 dark:border-neutral-700 text-neutral-800 dark:text-neutral-100 font-semibold text-sm inline-flex items-center justify-center gap-2 cursor-pointer transition-all whitespace-nowrap"
            >
              <Keyboard className="w-5 h-5 shrink-0 text-neutral-500 dark:text-neutral-400" />
              <span>Input Manual</span>
            </button>
          </div>
        )}

        {/* Toast Singkat */}
        {toastMsg && cameraBoxMode !== 'scan' && (
          <div
            role="status"
            data-testid="retur-toast"
            className={`mt-2.5 max-w-md px-3.5 py-2 rounded-xl text-xs font-semibold border flex items-center justify-between gap-2 ${
              toastMsg.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                : 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-800 text-red-800 dark:text-red-200'
            }`}
          >
            <span>{toastMsg.text}</span>
            <button
              type="button"
              onClick={() => setToastMsg(null)}
              aria-label="Tutup notifikasi"
              className="w-6 h-6 rounded-md flex items-center justify-center cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* OVERLAY KAMERA FULLSCREEN SCAN (SAMA PERSIS DENGAN BAGIAN REKAM) */}
      {cameraBoxMode === 'scan' && (
        <div
          data-testid="retur-fullscreen-scanner-overlay"
          className="fixed inset-0 z-50 w-full h-dvh bg-black overflow-hidden"
        >
          <video
            ref={barcodeVideoRef}
            playsInline
            muted
            autoPlay
            className="w-full h-full object-cover"
          />

          {!barcodeCameraError ? (
            <div className="absolute inset-0 z-20 flex flex-col justify-between pointer-events-none">
              {/* Scrim Atas (aman di bawah Dynamic Island iPhone & kompak saat landscape) */}
              <div className="w-full bg-gradient-to-b from-black/85 via-black/45 to-transparent pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))] pt-[max(calc(env(safe-area-inset-top)+14px),3.75rem)] sm:pt-5 pb-8 landscape:pt-3 landscape:pb-3 pointer-events-auto">
                <div className="max-w-2xl mx-auto w-full flex items-center justify-between gap-3">
                  <div className="inline-flex items-center gap-2 bg-neutral-950/80 backdrop-blur-md border border-white/15 px-3 py-2 rounded-full text-xs font-semibold text-white">
                    <ScanBarcode className="w-4 h-4 text-orange-400 shrink-0" />
                    <span>
                      {barcodeCameraReady
                        ? 'Arahkan ke barcode Order / Resi'
                        : 'Menyiapkan kamera...'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {barcodeTorchSupported && (
                      <button
                        type="button"
                        data-testid="retur-torch-btn"
                        aria-label={
                          barcodeTorchEnabled ? 'Matikan senter' : 'Nyalakan senter'
                        }
                        aria-pressed={barcodeTorchEnabled}
                        onClick={() => void handleToggleBarcodeTorch()}
                        className={`h-11 w-11 rounded-xl backdrop-blur-md border inline-flex items-center justify-center cursor-pointer transition-colors shrink-0 ${
                          barcodeTorchEnabled
                            ? 'bg-amber-400/95 border-amber-200 text-neutral-950 shadow-lg'
                            : 'bg-neutral-950/85 hover:bg-neutral-900 border-white/25 text-white'
                        }`}
                      >
                        {barcodeTorchEnabled ? (
                          <Flashlight className="w-4 h-4" />
                        ) : (
                          <FlashlightOff className="w-4 h-4" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="retur-close-fullscreen-scanner-btn"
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

              {/* Scrim Bawah */}
              <div className="w-full bg-gradient-to-t from-black/85 via-black/50 to-transparent px-4 pt-6 pb-[max(calc(env(safe-area-inset-bottom)+20px),1.75rem)] landscape:pt-2 landscape:pb-3 pointer-events-auto">
                <div className="max-w-md landscape:max-w-2xl mx-auto w-full flex flex-col items-center gap-3 landscape:flex-row landscape:justify-center landscape:gap-4">
                  <p className="text-xs text-neutral-200 text-center font-medium">
                    Nomor order atau resi retur akan langsung terbuka untuk foto &amp; video
                  </p>
                  <button
                    type="button"
                    data-testid="retur-scanner-switch-manual-btn"
                    onClick={handleOpenManualBox}
                    className="h-11 px-5 rounded-xl bg-neutral-950/85 hover:bg-neutral-900 border border-white/20 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors shrink-0 whitespace-nowrap"
                  >
                    <Keyboard className="w-4 h-4 text-orange-400" />
                    <span>Input Manual</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div
              data-testid="retur-camera-error-overlay"
              className="absolute inset-0 z-20 bg-neutral-950 flex flex-col items-center justify-center gap-3 p-6 text-center"
            >
              <CameraOff className="w-9 h-9 text-red-400 shrink-0" />
              <div className="text-sm sm:text-base font-semibold text-white leading-snug max-w-sm">
                Kamera gagal dibuka
              </div>
              <p className="text-xs text-neutral-400 leading-relaxed max-w-sm">
                {barcodeCameraError}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setBarcodeCameraRetry((n) => n + 1)}
                  className="h-10 px-4 rounded-xl bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-100 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                  <span>Coba lagi</span>
                </button>
                <button
                  type="button"
                  onClick={handleOpenManualBox}
                  className="h-10 px-4 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-semibold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Keyboard className="w-3.5 h-3.5 shrink-0" />
                  <span>Input Manual</span>
                </button>
                <button
                  type="button"
                  onClick={handleCloseFullscreenScan}
                  className="h-10 px-4 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-neutral-300 font-semibold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <X className="w-3.5 h-3.5 shrink-0" />
                  <span>Tutup</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
          VIEW BAGIAN BAWAH: CUKUP NO. ORDER ATAU RESI, FOTO, DAN VIDEO
          ===================================================================== */}
      <div className="flex-1 min-h-0 flex flex-col lg:bg-white lg:dark:bg-neutral-900 lg:border lg:border-neutral-200 lg:dark:border-neutral-800 lg:rounded-2xl lg:p-4 lg:pb-2 overflow-hidden">
        <div className="shrink-0 flex items-center justify-between gap-2 pt-0.5 pb-2 px-0.5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[13px] font-bold text-neutral-900 dark:text-white truncate">
              List retur
            </span>
            <span
              data-testid="retur-list-today-label"
              className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 tabular-nums shrink-0"
            >
              Hari ini · {todayWibDate}
            </span>
          </div>
          <span
            data-testid="retur-list-count"
            className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/12 border border-emerald-500/25 rounded-lg px-2 py-0.5 tabular-nums shrink-0"
          >
            {todaysReturRecords.length}
          </span>
        </div>

        <div
          data-testid="retur-records-list"
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain pt-0.5 pb-4 lg:pb-2 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 content-start"
        >
          {todaysReturRecords.length === 0 ? (
            <div
              data-testid="retur-empty-state"
              className="col-span-full bg-white dark:bg-neutral-900 lg:bg-neutral-50 lg:dark:bg-neutral-950/60 border border-neutral-200 dark:border-neutral-800 rounded-xl p-6 text-center text-xs text-neutral-500 dark:text-neutral-400"
            >
              Belum ada paket retur yang discan hari ini
            </div>
          ) : (
            todaysReturRecords.map((rec) => {
              const photos = rec.photos || [];
              const photoCount = photos.length;
              const videoSrc = rec.localVideoUrl || rec.videoUrl || '';
              const hasVideo = Boolean(videoSrc);
              const primaryId = getPrimaryRecordingIdentifier({
                nomorOrder: rec.nomorOrder,
                nomorResi: rec.nomorResi,
                scannedCode: rec.scannedCode,
                polaRows,
              });
              const displayLabel =
                primaryId?.label === 'Nomor Order' ? 'No. Order' : 'No. Resi';
              const displayValue =
                primaryId?.value || rec.nomorResi || rec.nomorOrder || rec.scannedCode || '-';
              const isOrderTone = primaryId?.colorTone === 'order';

              return (
                <article
                  key={rec.id}
                  data-testid={`retur-card-${rec.id}`}
                  className="bg-white dark:bg-neutral-900 lg:bg-neutral-50 lg:dark:bg-neutral-950/60 border border-neutral-200 dark:border-neutral-800 rounded-xl p-3 text-xs text-neutral-900 dark:text-neutral-100 shrink-0 shadow-2xs space-y-2.5"
                >
                  {/* 1. No. Order atau Resi */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-neutral-500 dark:text-neutral-400 shrink-0">
                      {displayLabel}
                    </span>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <button
                        type="button"
                        data-testid={`retur-detail-btn-${rec.id}`}
                        onClick={() => setDetailRecordId(rec.id)}
                        className={`font-mono font-semibold truncate hover:underline cursor-pointer ${
                          isOrderTone
                            ? 'text-orange-600 dark:text-orange-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {displayValue}
                      </button>
                      {rec.uploadStatus === 'uploading' && (
                        <span
                          data-testid="retur-card-uploading-badge"
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-semibold shrink-0"
                        >
                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                          Mengunggah
                          {typeof rec.uploadProgressPct === 'number'
                            ? ` ${rec.uploadProgressPct}%`
                            : '...'}
                        </span>
                      )}
                      {rec.uploadStatus === 'failed' && (
                        <span
                          data-testid="retur-card-failed-badge"
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-red-500/15 text-red-600 dark:text-red-400 text-[10px] font-semibold shrink-0"
                        >
                          Gagal sinkron
                        </span>
                      )}
                      <button
                        type="button"
                        data-testid={`retur-add-media-btn-${rec.id}`}
                        onClick={() =>
                          openCaptureForCode(
                            rec.nomorResi || rec.nomorOrder || rec.scannedCode,
                            rec
                          )
                        }
                        title="Tambah foto atau video"
                        aria-label={`Tambah foto atau video untuk ${displayValue}`}
                        className="w-6 h-6 rounded-lg bg-orange-500/12 hover:bg-orange-500/20 text-orange-600 dark:text-orange-400 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* 2. Foto */}
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-neutral-200/80 dark:border-neutral-800">
                    <span className="text-neutral-500 dark:text-neutral-400 shrink-0">
                      Foto
                    </span>
                    {photoCount > 0 ? (
                      <div className="flex items-center gap-1.5">
                        {photos.slice(0, 3).map((ph, idx) => (
                          <button
                            key={ph.id}
                            type="button"
                            onClick={() =>
                              setLightboxImage({
                                urls: photos.map((p) => p.localDataUrl || p.url),
                                index: idx,
                                title: displayValue,
                              })
                            }
                            aria-label={`Lihat foto ${idx + 1} untuk ${displayValue}`}
                            className="w-10 h-10 rounded-lg overflow-hidden bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 shrink-0 cursor-pointer"
                          >
                            <img
                              src={ph.localDataUrl || toDisplayableDriveImageUrl(ph.url, 320)}
                              alt={ph.fileName}
                              referrerPolicy="no-referrer"
                              onError={(e) => handleDriveImgError(e, ph.url)}
                              className="w-full h-full object-cover"
                            />
                          </button>
                        ))}
                        {photoCount > 3 && (
                          <button
                            type="button"
                            onClick={() => setDetailRecordId(rec.id)}
                            aria-label={`Lihat semua ${photoCount} foto`}
                            className="w-10 h-10 rounded-lg bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-[11px] font-bold text-neutral-600 dark:text-neutral-300 flex items-center justify-center shrink-0 cursor-pointer"
                          >
                            +{photoCount - 3}
                          </button>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          openCaptureForCode(
                            rec.nomorResi || rec.nomorOrder || rec.scannedCode,
                            rec
                          )
                        }
                        className="text-neutral-400 dark:text-neutral-500 hover:text-orange-600 dark:hover:text-orange-400 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ImageIcon className="w-3.5 h-3.5" />
                        <span>Belum ada</span>
                      </button>
                    )}
                  </div>

                  {/* 3. Video */}
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-neutral-200/80 dark:border-neutral-800">
                    <span className="text-neutral-500 dark:text-neutral-400 shrink-0">
                      Video
                    </span>
                    {hasVideo ? (
                      isDirectPlayableVideoUrl(videoSrc) ? (
                        <button
                          type="button"
                          data-testid={`retur-play-video-btn-${rec.id}`}
                          onClick={() =>
                            setPlaybackTarget({
                              label: displayValue,
                              videoUrl: videoSrc,
                            })
                          }
                          aria-label={`Putar video retur ${displayValue}`}
                          className="h-8 px-2.5 rounded-lg bg-orange-500/12 hover:bg-orange-500/20 text-orange-600 dark:text-orange-400 font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                          <span className="tabular-nums">
                            {rec.videoDurationSeconds > 0
                              ? formatDurationMMSS(rec.videoDurationSeconds)
                              : 'Putar Video'}
                          </span>
                        </button>
                      ) : (
                        <a
                          href={videoSrc}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Buka video retur ${displayValue}`}
                          className="h-8 px-2.5 rounded-lg bg-orange-500/12 hover:bg-orange-500/20 text-orange-600 dark:text-orange-400 font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                          <span>Lihat Video</span>
                        </a>
                      )
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          openCaptureForCode(
                            rec.nomorResi || rec.nomorOrder || rec.scannedCode,
                            rec
                          )
                        }
                        className="text-neutral-400 dark:text-neutral-500 hover:text-orange-600 dark:hover:text-orange-400 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Video className="w-3.5 h-3.5" />
                        <span>Belum ada</span>
                      </button>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>

      {/* Modal Pemutar Video Langsung dari List Retur */}
      {playbackTarget && playbackTarget.videoUrl && (
        <div
          data-testid="retur-video-playback-modal"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[60] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPlaybackTarget(null)}
        >
          <div
            className="w-full max-w-lg max-h-[90vh] bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-4 shadow-2xl flex flex-col gap-3 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between shrink-0">
              <h3 className="text-xs sm:text-sm font-bold text-neutral-900 dark:text-white font-mono truncate">
                Video Retur ({playbackTarget.label})
              </h3>
              <button
                type="button"
                aria-label="Tutup pemutar video"
                onClick={() => setPlaybackTarget(null)}
                className="w-9 h-9 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-600 dark:text-neutral-300 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0 bg-black rounded-xl overflow-hidden border border-neutral-200 dark:border-neutral-800 flex items-center justify-center">
              <video
                data-testid="retur-quick-video-player"
                src={playbackTarget.videoUrl}
                controls
                autoPlay
                playsInline
                className="max-w-full max-h-[65vh] object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {/* Modal Detail 1 Nomor Order / Resi (Galeri Foto + Video Player Lengkap) */}
      {activeDetailRecord && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="retur-detail-modal"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
          onClick={() => setDetailRecordId(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[90vh] bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-start justify-between gap-3 shrink-0">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold font-mono text-neutral-900 dark:text-white truncate">
                    {activeDetailRecord.nomorResi || activeDetailRecord.nomorOrder}
                  </h3>
                  <SourceBadge source={activeDetailRecord.sumber} />
                </div>
                <div className="text-xs text-neutral-500 dark:text-neutral-400 flex flex-wrap items-center gap-1.5 tabular-nums">
                  {activeDetailRecord.nomorOrder && (
                    <span className="font-mono">
                      Order: {activeDetailRecord.nomorOrder}
                    </span>
                  )}
                  {activeDetailRecord.nomorOrder && <span aria-hidden="true">·</span>}
                  <span>{activeDetailRecord.namaPetugas}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {activeDetailRecord.tanggalRetur} {activeDetailRecord.jamRetur}
                  </span>
                </div>
              </div>
              <button
                type="button"
                data-testid="retur-detail-close-btn"
                onClick={() => setDetailRecordId(null)}
                aria-label="Tutup detail retur"
                className="w-9 h-9 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-600 dark:text-neutral-300 flex items-center justify-center shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Kondisi & Catatan */}
              {(activeDetailRecord.kondisi || activeDetailRecord.catatan) && (
                <div className="text-xs sm:text-sm text-neutral-700 dark:text-neutral-200 bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-3 space-y-1">
                  {activeDetailRecord.kondisi && (
                    <div className="font-bold">{activeDetailRecord.kondisi}</div>
                  )}
                  {activeDetailRecord.catatan && (
                    <p className="text-neutral-600 dark:text-neutral-400">
                      {activeDetailRecord.catatan}
                    </p>
                  )}
                </div>
              )}

              {/* Video Retur */}
              <div className="space-y-2">
                <h4 className="text-xs font-bold text-neutral-800 dark:text-neutral-200">
                  Video Unboxing Retur
                </h4>
                {activeDetailRecord.localVideoUrl || activeDetailRecord.videoUrl ? (
                  isDirectPlayableVideoUrl(
                    activeDetailRecord.localVideoUrl || activeDetailRecord.videoUrl
                  ) ? (
                    <video
                      data-testid="retur-detail-video-player"
                      src={
                        activeDetailRecord.localVideoUrl ||
                        activeDetailRecord.videoUrl
                      }
                      controls
                      playsInline
                      className="w-full max-h-72 rounded-xl bg-black border border-neutral-200 dark:border-neutral-800"
                    />
                  ) : (
                    <a
                      href={activeDetailRecord.videoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-orange-500 text-white text-xs font-bold hover:bg-orange-600"
                    >
                      <ExternalLink className="w-4 h-4" />
                      <span>Buka Video di Google Drive</span>
                    </a>
                  )
                ) : (
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Belum ada video untuk retur ini. Klik &ldquo;Tambah Foto / Video&rdquo; di bawah untuk merekam.
                  </p>
                )}
              </div>

              {/* Galeri Foto Retur (dikelompokkan bila ada tahap before/after) */}
              <div className="space-y-4">
                <h4 className="text-xs font-bold text-neutral-800 dark:text-neutral-200">
                  Foto Bukti ({activeDetailRecord.photos?.length || 0})
                </h4>
                {(activeDetailRecord.photos?.length || 0) === 0 ? (
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Belum ada foto tersimpan.
                  </p>
                ) : (
                  (() => {
                    const beforeList = activeDetailRecord.photos.filter((p) => p.stage === 'before');
                    const afterList = activeDetailRecord.photos.filter((p) => p.stage === 'after');
                    const otherList = activeDetailRecord.photos.filter((p) => !p.stage);
                    const renderPhotoGrid = (items: ReturPhotoItem[], groupLabel?: string) => (
                      <div className="space-y-1.5">
                        {groupLabel && (
                          <div className="text-[11px] font-semibold text-neutral-500 dark:text-neutral-400">
                            {groupLabel} ({items.length})
                          </div>
                        )}
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                          {items.map((ph, idx) => (
                            <div
                              key={ph.id}
                              className="relative group aspect-square rounded-xl overflow-hidden bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setLightboxImage({
                                    urls: items.map((item) => item.localDataUrl || item.url),
                                    index: idx,
                                    title:
                                      activeDetailRecord.nomorResi ||
                                      activeDetailRecord.nomorOrder,
                                  })
                                }
                                aria-label={`Perbesar foto ${idx + 1}`}
                                className="w-full h-full cursor-pointer"
                              >
                                <img
                                  src={ph.localDataUrl || toDisplayableDriveImageUrl(ph.url, 600)}
                                  alt={ph.fileName}
                                  referrerPolicy="no-referrer"
                                  onError={(e) => handleDriveImgError(e, ph.url)}
                                  className="w-full h-full object-cover"
                                />
                              </button>
                              {onDeleteReturPhoto && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void onDeleteReturPhoto(
                                      activeDetailRecord.id,
                                      ph.id
                                    )
                                  }
                                  aria-label={`Hapus foto ${idx + 1}`}
                                  className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-black/70 hover:bg-red-600 text-white flex items-center justify-center cursor-pointer opacity-90"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    );

                    return (
                      <div data-testid="retur-detail-photos-grid" className="space-y-3">
                        {beforeList.length > 0 && renderPhotoGrid(beforeList, 'Foto Awal')}
                        {afterList.length > 0 && renderPhotoGrid(afterList, 'Foto Setelah Unboxing')}
                        {otherList.length > 0 &&
                          renderPhotoGrid(
                            otherList,
                            beforeList.length > 0 || afterList.length > 0 ? 'Foto Lainnya' : undefined
                          )}
                      </div>
                    );
                  })()
                )}
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-neutral-200 dark:border-neutral-800 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setDetailRecordId(null)}
                className="h-10 px-4 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 text-xs font-semibold cursor-pointer"
              >
                Tutup
              </button>
              <button
                type="button"
                onClick={() =>
                  openCaptureForCode(
                    activeDetailRecord.nomorResi || activeDetailRecord.nomorOrder,
                    activeDetailRecord
                  )
                }
                className="h-10 px-4 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Tambah Foto / Video</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Lightbox Foto Zoom dari Detail Modal */}
      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[70] bg-black/90 backdrop-blur-sm flex flex-col items-center justify-center p-4"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="relative max-w-3xl w-full flex flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-full flex items-center justify-between text-white text-xs font-medium">
              <span className="font-mono truncate">
                {lightboxImage.title} · Foto {lightboxImage.index + 1} /{' '}
                {lightboxImage.urls.length}
              </span>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                aria-label="Tutup tampilan foto"
                className="w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <img
              src={lightboxImage.urls[lightboxImage.index]}
              alt={`Foto retur ${lightboxImage.index + 1}`}
              referrerPolicy="no-referrer"
              className="max-h-[75vh] w-auto max-w-full rounded-xl object-contain"
            />
            {lightboxImage.urls.length > 1 && (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  aria-label="Foto sebelumnya"
                  onClick={() =>
                    setLightboxImage((prev) =>
                      prev
                        ? {
                            ...prev,
                            index:
                              (prev.index - 1 + prev.urls.length) %
                              prev.urls.length,
                          }
                        : null
                    )
                  }
                  className="w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  aria-label="Foto berikutnya"
                  onClick={() =>
                    setLightboxImage((prev) =>
                      prev
                        ? {
                            ...prev,
                            index: (prev.index + 1) % prev.urls.length,
                          }
                        : null
                    )
                  }
                  className="w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
