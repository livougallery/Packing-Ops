// ============================================================================
// [AWAL BAGIAN YANG DIGANTI DI src/utils/hardware.ts]
// Dukungan iPhone (Safari & Layar Utama PWA) dan Android Chrome:
// - Deteksi iOS/iPadOS, Safari, Standalone PWA, dan Browser Dalam Aplikasi.
// - Keep-Awake berlapis: Screen Wake Lock API + pemasangan ulang saat visibilitychange
//   + fallback video bisu inline berputar untuk iOS/PWA jika Wake Lock tidak tersedia.
// - Pemilihan MIME MediaRecorder: MP4 (H.264) diprioritaskan di Safari/iPhone,
//   WebM tetap diprioritaskan di Chrome Android.
// - Tanpa navigator.vibrate di iPhone.
// ============================================================================

import { selectPreferredVideoMimeType } from './packingLogic';

export const CAMERA_IDEAL_WIDTH = 1920;
export const CAMERA_IDEAL_HEIGHT = 1080;
export const CAMERA_ASPECT_RATIO = 16 / 9;
export const CAMERA_IDEAL_FPS = 30;

export function getTargetCameraDimensions(
  resolution: '480p' | '720p' | '1080p' = '1080p'
): { width: number; height: number } {
  if (resolution === '480p') return { width: 854, height: 480 };
  if (resolution === '720p') return { width: 1280, height: 720 };
  return { width: 1920, height: 1080 };
}

export function getTargetVideoBitrate(
  resolution: '480p' | '720p' | '1080p' = '1080p',
  onIos: boolean = false
): number {
  if (resolution === '480p') return onIos ? 1_200_000 : 1_500_000;
  if (resolution === '720p') return onIos ? 2_400_000 : 3_000_000;
  // 1080p Full HD HQ — teks resi & stiker produk tajam terbaca jelas
  return onIos ? 3_800_000 : 4_800_000;
}

/**
 * Mengaktifkan autofocus berkelanjutan pada track video jika didukung perangkat
 * agar teks label pengiriman & stiker produk tetap tajam dan tidak buram.
 */
export async function applyContinuousAutofocus(
  stream: MediaStream | null | undefined
): Promise<void> {
  if (!stream) return;
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack || typeof videoTrack.applyConstraints !== 'function') return;
  try {
    const capabilities =
      typeof videoTrack.getCapabilities === 'function'
        ? (videoTrack.getCapabilities() as Record<string, unknown>)
        : {};
    const focusModes = Array.isArray(capabilities.focusMode)
      ? (capabilities.focusMode as string[])
      : [];
    const advanced: Record<string, unknown> = {};
    if (focusModes.includes('continuous')) {
      advanced.focusMode = 'continuous';
    }
    const exposureModes = Array.isArray(capabilities.exposureMode)
      ? (capabilities.exposureMode as string[])
      : [];
    if (exposureModes.includes('continuous')) {
      advanced.exposureMode = 'continuous';
    }
    if (Object.keys(advanced).length > 0) {
      await videoTrack.applyConstraints({
        advanced: [advanced as MediaTrackConstraintSet],
      });
    }
  } catch {
    // Beberapa browser/perangkat tidak mendukung constraint focusMode secara eksplisit
  }
}

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  // iPadOS 13+ sering melaporkan platform MacIntel dengan layar sentuh
  if (
    navigator.platform === 'MacIntel' &&
    typeof navigator.maxTouchPoints === 'number' &&
    navigator.maxTouchPoints > 1
  ) {
    return true;
  }
  return false;
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches
  ) {
    return true;
  }
  return false;
}

export function isSafariOrIOS(): boolean {
  if (isIOSDevice()) return true;
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isSafariDesktop =
    /Safari/i.test(ua) &&
    !/Chrome|CriOS|Chromium|Android|Edg|OPR/i.test(ua);
  return isSafariDesktop;
}

export function detectInAppBrowser(): { isInApp: boolean; name: string } {
  if (typeof navigator === 'undefined') return { isInApp: false, name: '' };
  if (isStandalonePwa()) return { isInApp: false, name: '' };
  const ua = navigator.userAgent || '';
  if (/WhatsApp/i.test(ua)) return { isInApp: true, name: 'WhatsApp' };
  if (/Instagram/i.test(ua)) return { isInApp: true, name: 'Instagram' };
  if (/FBAN|FBAV|FB_IAB/i.test(ua)) return { isInApp: true, name: 'Facebook' };
  if (/Line\//i.test(ua)) return { isInApp: true, name: 'LINE' };
  if (/BytedanceWebview|musical_ly|TikTok/i.test(ua)) {
    return { isInApp: true, name: 'TikTok' };
  }
  if (/Twitter|X\//i.test(ua)) return { isInApp: true, name: 'X' };
  if (isIOSDevice() && /AppleWebKit/i.test(ua) && !/Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua)) {
    return { isInApp: true, name: 'Browser Dalam Aplikasi' };
  }
  return { isInApp: false, name: '' };
}

export type SoundType = 'start' | 'stop' | 'warn' | 'cooldown';

export function triggerHaptic(type: SoundType, enabled: boolean = true): void {
  if (!enabled || isIOSDevice()) return;
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    if (type === 'start') {
      navigator.vibrate(90);
    } else if (type === 'stop') {
      navigator.vibrate([80, 60, 110]);
    } else if (type === 'warn') {
      navigator.vibrate([160, 80, 160, 80, 160]);
    }
  } catch {
    // Abaikan jika perangkat tidak mendukung getar
  }
}

let wakeLockSentinel: WakeLockSentinel | null = null;
let keepAwakeActive = false;
let fallbackVideoEl: HTMLVideoElement | null = null;
let fallbackStream: MediaStream | null = null;
let fallbackTimerId: number | null = null;
let visibilityListenerAttached = false;

function stopFallbackVideoKeepAwake(): void {
  if (fallbackTimerId !== null) {
    window.clearInterval(fallbackTimerId);
    fallbackTimerId = null;
  }
  if (fallbackStream) {
    fallbackStream.getTracks().forEach((t) => t.stop());
    fallbackStream = null;
  }
  if (fallbackVideoEl) {
    try {
      fallbackVideoEl.pause();
      fallbackVideoEl.srcObject = null;
      fallbackVideoEl.remove();
    } catch {
      // ignore
    }
    fallbackVideoEl = null;
  }
}

function startFallbackVideoKeepAwake(): void {
  if (typeof document === 'undefined' || fallbackVideoEl) return;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const ctx = canvas.getContext('2d');
    if (!ctx || typeof canvas.captureStream !== 'function') return;

    let toggle = false;
    const drawPixel = () => {
      toggle = !toggle;
      ctx.fillStyle = toggle ? '#010101' : '#020202';
      ctx.fillRect(0, 0, 4, 4);
    };
    drawPixel();

    const stream = canvas.captureStream(1);
    fallbackStream = stream;
    fallbackTimerId = window.setInterval(drawPixel, 4000);

    const video = document.createElement('video');
    video.setAttribute('playsinline', 'true');
    video.setAttribute('webkit-playsinline', 'true');
    video.muted = true;
    video.loop = true;
    video.autoplay = true;
    video.style.position = 'fixed';
    video.style.width = '1px';
    video.style.height = '1px';
    video.style.opacity = '0.001';
    video.style.pointerEvents = 'none';
    video.style.left = '0';
    video.style.bottom = '0';
    video.srcObject = stream;
    document.body.appendChild(video);
    fallbackVideoEl = video;
    video.play().catch(() => {});
  } catch {
    stopFallbackVideoKeepAwake();
  }
}

async function acquireWakeLockOrFallback(): Promise<boolean> {
  let acquired = false;
  if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
    try {
      if (!wakeLockSentinel) {
        wakeLockSentinel = await navigator.wakeLock.request('screen');
        wakeLockSentinel.addEventListener('release', () => {
          wakeLockSentinel = null;
        });
      }
      acquired = true;
    } catch {
      acquired = false;
    }
  }

  if (!acquired || isIOSDevice()) {
    // Di iOS / PWA, video bisu inline berputar menjaga layar tetap menyala
    // bila Wake Lock ditolak atau dilepas oleh sistem saat transisi
    startFallbackVideoKeepAwake();
  } else {
    stopFallbackVideoKeepAwake();
  }
  return acquired;
}

const handleKeepAwakeVisibilityChange = () => {
  if (typeof document === 'undefined' || !keepAwakeActive) return;
  if (document.visibilityState === 'visible') {
    void acquireWakeLockOrFallback();
  }
};

export async function startKeepAwake(): Promise<boolean> {
  keepAwakeActive = true;
  if (typeof document !== 'undefined' && !visibilityListenerAttached) {
    document.addEventListener('visibilitychange', handleKeepAwakeVisibilityChange);
    visibilityListenerAttached = true;
  }
  return acquireWakeLockOrFallback();
}

export async function stopKeepAwake(): Promise<void> {
  keepAwakeActive = false;
  if (typeof document !== 'undefined' && visibilityListenerAttached) {
    document.removeEventListener('visibilitychange', handleKeepAwakeVisibilityChange);
    visibilityListenerAttached = false;
  }
  stopFallbackVideoKeepAwake();
  if (wakeLockSentinel) {
    try {
      await wakeLockSentinel.release();
    } catch {
      // Abaikan
    }
    wakeLockSentinel = null;
  }
}

export async function requestScreenWakeLock(): Promise<boolean> {
  return startKeepAwake();
}

export async function releaseScreenWakeLock(): Promise<void> {
  return stopKeepAwake();
}

export async function lockScreenOrientation(target: 'landscape' | 'portrait'): Promise<boolean> {
  if (isIOSDevice()) return false;
  if (typeof window === 'undefined' || typeof screen === 'undefined') return false;
  try {
    const orientationApi = screen.orientation as ScreenOrientation & {
      lock?: (orientation: string) => Promise<void>;
      unlock?: () => void;
    };
    if (orientationApi && typeof orientationApi.lock === 'function') {
      await orientationApi.lock(target);
      return true;
    }
    return false;
  } catch {
    if (target === 'portrait') {
      try {
        const orientationApi = screen.orientation as ScreenOrientation & {
          unlock?: () => void;
        };
        if (orientationApi && typeof orientationApi.unlock === 'function') {
          orientationApi.unlock();
        }
      } catch {
        // Abaikan
      }
    }
    return false;
  }
}

export function getSupportedVideoMimeType(): string {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    return isSafariOrIOS() ? 'video/mp4' : 'video/webm';
  }
  return selectPreferredVideoMimeType(
    (mime) => MediaRecorder.isTypeSupported(mime),
    isSafariOrIOS()
  );
}

export function createSafeMediaRecorder(
  stream: MediaStream,
  videoBitsPerSecond: number
): { recorder: MediaRecorder; mimeType: string } {
  if (typeof MediaRecorder !== 'undefined') {
    const preferred = getSupportedVideoMimeType();
    if (preferred) {
      try {
        const recorder = new MediaRecorder(stream, {
          mimeType: preferred,
          videoBitsPerSecond,
        });
        return { recorder, mimeType: recorder.mimeType || preferred };
      } catch {
        // Lanjut ke opsi tanpa mimeType eksplisit (Safari akan memakai default MP4)
      }
      try {
        const recorder = new MediaRecorder(stream, {
          mimeType: preferred,
        });
        return { recorder, mimeType: recorder.mimeType || preferred };
      } catch {
        // Lanjut ke fallback standar
      }
    }
  }
  const fallbackRecorder = new MediaRecorder(stream);
  return {
    recorder: fallbackRecorder,
    mimeType:
      fallbackRecorder.mimeType ||
      (isSafariOrIOS() ? 'video/mp4' : 'video/webm'),
  };
}

export function getDeviceDescription(): string {
  if (typeof navigator === 'undefined') return 'Unknown Device';
  const ua = navigator.userAgent;
  const isMobile = /Android|iPhone|iPad|iPod/i.test(ua);
  const platform = isMobile ? 'Mobile' : 'Desktop';
  let browser = 'Browser';
  if (/Edg/i.test(ua)) browser = 'Edge';
  else if (/Chrome|CriOS/i.test(ua)) browser = 'Chrome';
  else if (/Safari/i.test(ua)) browser = 'Safari';
  else if (/Firefox|FxiOS/i.test(ua)) browser = 'Firefox';
  return `${platform} ${browser}`;
}

export function isCameraTorchSupported(stream: MediaStream | null): boolean {
  if (!stream) return false;
  try {
    const track = stream.getVideoTracks()[0];
    if (!track || typeof track.getCapabilities !== 'function') return false;
    const caps = track.getCapabilities() as MediaTrackCapabilities & {
      torch?: boolean;
    };
    return Boolean(caps && caps.torch);
  } catch {
    return false;
  }
}

export async function setCameraTorch(
  stream: MediaStream | null,
  enabled: boolean
): Promise<boolean> {
  if (!stream) return false;
  try {
    const track = stream.getVideoTracks()[0];
    if (!track || typeof track.applyConstraints !== 'function') return false;
    await track.applyConstraints({
      advanced: [{ torch: enabled } as MediaTrackConstraintSet],
    });
    return true;
  } catch {
    return false;
  }
}
// [AKHIR BAGIAN YANG DIGANTI DI src/utils/hardware.ts]
