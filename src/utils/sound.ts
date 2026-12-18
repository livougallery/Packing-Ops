// ============================================================================
// [AWAL BAGIAN YANG DIGANTI DI src/utils/sound.ts]
// AudioContext Persisten & Kompatibel iPhone Safari:
// - unlockAudioContext() dipanggil sinkron saat sentuhan tombol ("MASUK" / "Coba lagi" / aksi user)
//   agar Safari mengizinkan suara bip setelah scan barcode otomatis.
// - Menghindari navigator.vibrate di iPhone (tidak didukung iOS Safari).
// ============================================================================

import { isIOSDevice } from './hardware';

let sharedAudioCtx: AudioContext | null = null;

function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!sharedAudioCtx) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (AudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
  }
  return sharedAudioCtx;
}

/**
 * Membuka kunci audio Safari iOS secara sinkron di dalam event handler ketukan pengguna.
 */
export function unlockAudioContext(): void {
  if (typeof window === 'undefined') return;
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const buffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
  } catch {
    // Abaikan jika browser membatasi audio
  }
}

export function playSoundFeedback(
  type:
    | 'start'
    | 'stop'
    | 'warning'
    | 'error'
    | 'upload_ok'
    | 'pickup_ok'
    | 'mismatch_alert',
  enabled: boolean = true
): void {
  if (typeof window === 'undefined') return;

  // Getar hanya dijalankan pada perangkat yang mendukung (non-iPhone)
  if (!isIOSDevice()) {
    try {
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.vibrate === 'function'
      ) {
        if (type === 'mismatch_alert') {
          navigator.vibrate([220, 90, 220, 90, 320]);
        } else if (type === 'warning') {
          navigator.vibrate([120, 80, 120]);
        } else if (type === 'start') {
          navigator.vibrate(80);
        } else if (type === 'pickup_ok') {
          navigator.vibrate(70);
        } else if (type === 'stop') {
          navigator.vibrate([70, 50, 100]);
        }
      }
    } catch {
      // Abaikan error getar
    }
  }

  if (!enabled) return;

  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const playTone = (
      freq: number,
      startTime: number,
      duration: number,
      wave: OscillatorType = 'sine',
      gainVal: number = 0.25
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = wave;
      osc.frequency.setValueAtTime(freq, startTime);

      gain.gain.setValueAtTime(gainVal, startTime);
      gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(startTime);
      osc.stop(startTime + duration);
    };

    const now = ctx.currentTime;

    if (type === 'start') {
      playTone(1046.5, now, 0.14, 'triangle', 0.3);
    } else if (type === 'pickup_ok') {
      playTone(1174.6, now, 0.11, 'triangle', 0.28);
    } else if (type === 'stop') {
      playTone(880, now, 0.11, 'triangle', 0.28);
      playTone(1318.5, now + 0.14, 0.16, 'triangle', 0.3);
    } else if (type === 'warning') {
      playTone(587.33, now, 0.11, 'square', 0.28);
      playTone(587.33, now + 0.16, 0.11, 'square', 0.28);
    } else if (type === 'mismatch_alert') {
      playTone(784, now, 0.14, 'sawtooth', 0.32);
      playTone(523.25, now + 0.17, 0.14, 'sawtooth', 0.32);
      playTone(784, now + 0.34, 0.2, 'sawtooth', 0.34);
    } else if (type === 'upload_ok') {
      playTone(1174.6, now, 0.08, 'sine', 0.15);
    } else if (type === 'error') {
      playTone(240, now, 0.25, 'sawtooth', 0.25);
    }
  } catch {
    // Abaikan error AudioContext
  }
}
// [AKHIR BAGIAN YANG DIGANTI DI src/utils/sound.ts]
