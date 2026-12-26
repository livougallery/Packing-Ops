/**
 * Pure state machine untuk "Scan Ulang Pintar" (Smart Re-Scan Stop):
 *
 * Tujuan:
 * 1. Saat mulai merekam dari scan label resi, packer BEBAS menampilkan label resi penuh
 *    di depan kamera selama apa pun (5 detik, 15 detik, 1 menit) TANPA pernah berhenti mendadak.
 * 2. Fitur stop lewat scan ulang baru "siap" (armed) setelah:
 *    - Rekaman sudah berjalan minimal MIN_RECORDING_MS_BEFORE_ARM (6 detik), DAN
 *    - Barcode label aktif sempat HILANG / tidak terbaca kamera minimal ABSENCE_MS_TO_ARM (3.5 detik)
 *      (artinya packer sudah selesai menunjukkan label awal dan sedang membungkus/cek barang).
 * 3. Setelah paket selesai dilakban dan label resi yang sama diarahkan kembali ke kamera,
 *    muncul hitung mundur tahan singkat HOLD_TO_STOP_MS (2 detik) agar lintasan sekilas
 *    tidak memotong video. Jika label ditahan 2 detik -> otomatis simpan & selesai.
 *    Jika label digeser sebelum 2 detik -> batal stop, video terus lanjut normal.
 */

export type SmartRescanPhase = 'initial_show' | 'armed' | 'holding' | 'triggered';

export interface SmartRescanState {
  phase: SmartRescanPhase;
  recordingStartedAtMs: number;
  lastActiveBarcodeSeenAtMs: number;
  holdStartedAtMs: number | null;
  lastHoldSeenAtMs: number | null;
}

export interface SmartRescanConfig {
  minRecordingMsBeforeArm: number;
  absenceMsToArm: number;
  holdToStopMs: number;
  holdDropoutGraceMs: number;
  usbMinRecordingMs: number;
}

export const DEFAULT_SMART_RESCAN_CONFIG: SmartRescanConfig = {
  minRecordingMsBeforeArm: 6000,
  absenceMsToArm: 3500,
  holdToStopMs: 1800,
  holdDropoutGraceMs: 1800,
  usbMinRecordingMs: 4000,
};

export interface SmartRescanEvaluation {
  nextState: SmartRescanState;
  shouldTriggerStop: boolean;
  /** Sisa detik bulat ke atas (mis. 2, 1) saat phase === 'holding', null jika tidak sedang menahan */
  holdRemainingSeconds: number | null;
  /** Progres 0..100 saat phase === 'holding' */
  holdProgressPct: number;
  /** True tepat ketika transisi dari initial_show -> armed */
  justArmed: boolean;
}

export function createInitialSmartRescanState(nowMs: number): SmartRescanState {
  return {
    phase: 'initial_show',
    recordingStartedAtMs: nowMs,
    lastActiveBarcodeSeenAtMs: nowMs,
    holdStartedAtMs: null,
    lastHoldSeenAtMs: null,
  };
}

function normalizeBarcodeTokenForStop(raw: string | null | undefined): string {
  return String(raw || '')
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/**
 * Mengecek apakah kode barcode yang terbaca kamera termasuk barcode label order yang sedang direkam.
 */
export function isCodeMatchingActiveLabel(
  scannedCode: string | null | undefined,
  activeCodes: string[]
): boolean {
  const cleaned = normalizeBarcodeTokenForStop(scannedCode);
  if (!cleaned) return false;
  return activeCodes.some((c) => {
    const normActive = normalizeBarcodeTokenForStop(c);
    if (!normActive) return false;
    return normActive === cleaned;
  });
}

/**
 * Mengecek apakah SALAH SATU barcode yang terdeteksi dalam 1 frame (mis. label Instant yang memuat
 * barcode 1D Order + QR Code sekaligus) cocok dengan label order yang sedang direkam.
 */
export function isAnyCodeMatchingActiveLabel(
  scannedCodes: Array<string | null | undefined>,
  activeCodes: string[]
): boolean {
  if (!Array.isArray(scannedCodes) || scannedCodes.length === 0) return false;
  return scannedCodes.some((code) => isCodeMatchingActiveLabel(code, activeCodes));
}

/**
 * Evaluasi setiap frame pembacaan barcode kamera saat rekaman berlangsung.
 * Dipanggil secara berkala (~115ms) baik saat barcode terbaca maupun saat tidak ada barcode (sawActiveLabel = false).
 */
export function evaluateSmartRescanCameraTick(
  state: SmartRescanState,
  sawActiveLabel: boolean,
  nowMs: number,
  config: SmartRescanConfig = DEFAULT_SMART_RESCAN_CONFIG
): SmartRescanEvaluation {
  if (state.phase === 'triggered') {
    return {
      nextState: state,
      shouldTriggerStop: false,
      holdRemainingSeconds: null,
      holdProgressPct: 100,
      justArmed: false,
    };
  }

  const elapsedMs = Math.max(0, nowMs - state.recordingStartedAtMs);

  // Fase 1: Label awal masih/baru tampil di layar (aman tampil penuh selama apa pun)
  if (state.phase === 'initial_show') {
    if (sawActiveLabel) {
      return {
        nextState: {
          ...state,
          lastActiveBarcodeSeenAtMs: nowMs,
        },
        shouldTriggerStop: false,
        holdRemainingSeconds: null,
        holdProgressPct: 0,
        justArmed: false,
      };
    }

    const absentMs = Math.max(0, nowMs - state.lastActiveBarcodeSeenAtMs);
    if (
      elapsedMs >= config.minRecordingMsBeforeArm &&
      absentMs >= config.absenceMsToArm
    ) {
      return {
        nextState: {
          ...state,
          phase: 'armed',
          holdStartedAtMs: null,
          lastHoldSeenAtMs: null,
        },
        shouldTriggerStop: false,
        holdRemainingSeconds: null,
        holdProgressPct: 0,
        justArmed: true,
      };
    }

    return {
      nextState: state,
      shouldTriggerStop: false,
      holdRemainingSeconds: null,
      holdProgressPct: 0,
      justArmed: false,
    };
  }

  // Fase 2: Sudah siap (armed) -> menunggu label yang sama diarahkan kembali ke kamera
  if (state.phase === 'armed') {
    if (!sawActiveLabel) {
      return {
        nextState: state,
        shouldTriggerStop: false,
        holdRemainingSeconds: null,
        holdProgressPct: 0,
        justArmed: false,
      };
    }

    const holdRemainingSeconds = Math.max(
      1,
      Math.ceil(config.holdToStopMs / 1000)
    );
    return {
      nextState: {
        ...state,
        phase: 'holding',
        holdStartedAtMs: nowMs,
        lastHoldSeenAtMs: nowMs,
        lastActiveBarcodeSeenAtMs: nowMs,
      },
      shouldTriggerStop: false,
      holdRemainingSeconds,
      holdProgressPct: 5,
      justArmed: false,
    };
  }

  // Fase 3: Sedang menahan label untuk konfirmasi stop (holding)
  const holdStartedAt = state.holdStartedAtMs ?? nowMs;
  const lastHoldSeenAt = state.lastHoldSeenAtMs ?? holdStartedAt;

  if (sawActiveLabel) {
    const heldMs = Math.max(0, nowMs - holdStartedAt);
    if (heldMs >= config.holdToStopMs) {
      return {
        nextState: {
          ...state,
          phase: 'triggered',
          lastHoldSeenAtMs: nowMs,
          lastActiveBarcodeSeenAtMs: nowMs,
        },
        shouldTriggerStop: true,
        holdRemainingSeconds: 0,
        holdProgressPct: 100,
        justArmed: false,
      };
    }

    const remainingMs = Math.max(0, config.holdToStopMs - heldMs);
    const holdProgressPct = Math.min(
      99,
      Math.max(5, Math.round((heldMs / Math.max(1, config.holdToStopMs)) * 100))
    );
    return {
      nextState: {
        ...state,
        lastHoldSeenAtMs: nowMs,
        lastActiveBarcodeSeenAtMs: nowMs,
      },
      shouldTriggerStop: false,
      holdRemainingSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
      holdProgressPct,
      justArmed: false,
    };
  }

  // Tidak terbaca pada frame ini — beri toleransi singkat untuk fokus/gerak kamera
  const dropoutMs = Math.max(0, nowMs - lastHoldSeenAt);
  if (dropoutMs > config.holdDropoutGraceMs) {
    return {
      nextState: {
        ...state,
        phase: 'armed',
        holdStartedAtMs: null,
        lastHoldSeenAtMs: null,
      },
      shouldTriggerStop: false,
      holdRemainingSeconds: null,
      holdProgressPct: 0,
      justArmed: false,
    };
  }

  const heldMs = Math.max(0, lastHoldSeenAt - holdStartedAt);
  const remainingMs = Math.max(0, config.holdToStopMs - heldMs);
  const holdProgressPct = Math.min(
    99,
    Math.max(5, Math.round((heldMs / Math.max(1, config.holdToStopMs)) * 100))
  );
  return {
    nextState: state,
    shouldTriggerStop: false,
    holdRemainingSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
    holdProgressPct,
    justArmed: false,
  };
}

/**
 * Scanner fisik USB/Bluetooth hanya mengirim kode saat tombol pelatuk ditekan sengaja oleh packer.
 * Setelah durasi minimal terpenuhi, scan ulang kode label aktif lewat USB langsung menghentikan rekaman.
 */
export function evaluateSmartRescanUsbScan(
  state: SmartRescanState,
  nowMs: number,
  config: SmartRescanConfig = DEFAULT_SMART_RESCAN_CONFIG
): { nextState: SmartRescanState; shouldTriggerStop: boolean } {
  if (state.phase === 'triggered') {
    return { nextState: state, shouldTriggerStop: false };
  }
  const elapsedMs = Math.max(0, nowMs - state.recordingStartedAtMs);
  if (elapsedMs < config.usbMinRecordingMs) {
    return { nextState: state, shouldTriggerStop: false };
  }
  return {
    nextState: {
      ...state,
      phase: 'triggered',
      lastActiveBarcodeSeenAtMs: nowMs,
    },
    shouldTriggerStop: true,
  };
}
