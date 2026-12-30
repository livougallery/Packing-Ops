// ============================================================================
// Video Timestamp Watermark Stream Utility
// Membakar (burn-in) stempel waktu WIB real-time (DD/MM/YYYY HH:mm:ss WIB)
// beserta kode Order/Resi & jenis rekaman langsung ke dalam file video rekaman
// pada resolusi asli kamera (Full HD 1080p HQ, tanpa crop portrait).
// ============================================================================

export function formatVideoTimestampWib(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const dd = map.day || '01';
  const mm = map.month || '01';
  const yyyy = map.year || '2026';
  const hh = map.hour === '24' ? '00' : map.hour || '00';
  const min = map.minute || '00';
  const ss = map.second || '00';
  return `${dd}/${mm}/${yyyy} ${hh}:${min}:${ss} WIB`;
}

export function buildVideoWatermarkLines(params: {
  nowDate?: Date;
  modeLabel?: string;
  identifier?: string;
  officerName?: string;
  deviceName?: string;
}): { primaryLine: string; secondaryLine: string } {
  const primaryLine = formatVideoTimestampWib(params.nowDate || new Date());
  const parts: string[] = [];
  const mode = String(params.modeLabel || '').trim();
  const id = String(params.identifier || '').trim();
  const officer = String(params.officerName || '').trim();
  const device = String(params.deviceName || '').trim();
  if (mode) parts.push(mode);
  if (id) parts.push(id);
  if (officer) parts.push(officer);
  else if (device) parts.push(device);
  return {
    primaryLine,
    secondaryLine: parts.join(' · '),
  };
}

export interface TimestampedRecordingPipeline {
  stream: MediaStream;
  stop: () => void;
}

export interface WatermarkDrawParams {
  nowDate?: Date;
  modeLabel?: 'PACKING' | 'PICKUP' | 'RETUR' | string;
  identifier?: string;
  officerName?: string;
  deviceName?: string;
}

/**
 * Menggambar watermark timestamp WIB tajam di pojok kiri bawah canvas (digunakan untuk video & foto retur).
 */
export function drawWibTimestampWatermark(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  params: WatermarkDrawParams = {}
): void {
  const baseUnit = Math.min(w, h);
  const primaryFontSize = Math.max(16, Math.round(baseUnit * 0.032));
  const secondaryFontSize = Math.max(12, Math.round(baseUnit * 0.022));
  const padX = Math.max(12, Math.round(baseUnit * 0.02));
  const padY = Math.max(8, Math.round(baseUnit * 0.013));
  const margin = Math.max(14, Math.round(baseUnit * 0.025));

  const { primaryLine, secondaryLine } = buildVideoWatermarkLines({
    nowDate: params.nowDate || new Date(),
    modeLabel: params.modeLabel,
    identifier: params.identifier,
    officerName: params.officerName,
    deviceName: params.deviceName,
  });

  ctx.save();
  ctx.textBaseline = 'top';
  ctx.font = `700 ${primaryFontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
  const primaryWidth = ctx.measureText(primaryLine).width;

  let secondaryWidth = 0;
  if (secondaryLine) {
    ctx.font = `600 ${secondaryFontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    secondaryWidth = ctx.measureText(secondaryLine).width;
  }

  const lineGap = secondaryLine ? Math.max(4, Math.round(primaryFontSize * 0.22)) : 0;
  const boxW = Math.min(
    w - margin * 2,
    Math.ceil(Math.max(primaryWidth, secondaryWidth)) + padX * 2
  );
  const boxH =
    padY * 2 + primaryFontSize + (secondaryLine ? lineGap + secondaryFontSize : 0);
  const boxX = margin;
  const boxY = Math.max(margin, h - margin - boxH);
  const radius = Math.max(8, Math.round(baseUnit * 0.014));

  // Latar belakang gelap semi-transparan dengan border tipis
  ctx.fillStyle = 'rgba(9, 9, 11, 0.78)';
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(boxX, boxY, boxW, boxH, radius);
  } else {
    ctx.rect(boxX, boxY, boxW, boxH);
  }
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.lineWidth = Math.max(1, Math.round(baseUnit * 0.002));
  ctx.stroke();

  // Teks utama timestamp WIB (putih tajam dengan bayangan halus)
  ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
  ctx.shadowBlur = 3;
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${primaryFontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
  ctx.fillText(primaryLine, boxX + padX, boxY + padY, boxW - padX * 2);

  if (secondaryLine) {
    ctx.fillStyle = '#fed7aa';
    ctx.font = `600 ${secondaryFontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.fillText(
      secondaryLine,
      boxX + padX,
      boxY + padY + primaryFontSize + lineGap,
      boxW - padX * 2
    );
  }
  ctx.restore();
}

/**
 * Membungkus MediaStream kamera asli ke pipeline canvas beresolusi asli (HQ)
 * dengan stempel waktu WIB real-time yang terbakar permanen di dalam rekaman video.
 */
export function createTimestampedRecordingStream(params: {
  sourceStream: MediaStream;
  videoEl: HTMLVideoElement | null;
  modeLabel: string;
  getIdentifier: () => string;
  officerName?: string;
  deviceName?: string;
  fps?: number;
}): TimestampedRecordingPipeline {
  const {
    sourceStream,
    videoEl,
    modeLabel,
    getIdentifier,
    officerName,
    deviceName,
    fps = 30,
  } = params;

  if (typeof document === 'undefined') {
    return { stream: sourceStream, stop: () => {} };
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx || typeof canvas.captureStream !== 'function') {
    return { stream: sourceStream, stop: () => {} };
  }

  const videoTrack = sourceStream.getVideoTracks()[0];
  const trackSettings =
    videoTrack && typeof videoTrack.getSettings === 'function'
      ? videoTrack.getSettings()
      : {};

  const resolveDimensions = (): { w: number; h: number } => {
    const rawW =
      (videoEl && videoEl.videoWidth > 0 ? videoEl.videoWidth : 0) ||
      Number(trackSettings.width || 0) ||
      1280;
    const rawH =
      (videoEl && videoEl.videoHeight > 0 ? videoEl.videoHeight : 0) ||
      Number(trackSettings.height || 0) ||
      720;
    // Pertahankan rasio asli 100% (tanpa crop!) dan batasi maks 1920px agar stabil di iPhone Safari
    const maxEdge = 1920;
    const scale = Math.min(1, maxEdge / Math.max(rawW, rawH));
    // Dimensi genap agar encoder H.264 / VP8 selalu kompatibel
    const w = Math.max(320, Math.round((rawW * scale) / 2) * 2);
    const h = Math.max(320, Math.round((rawH * scale) / 2) * 2);
    return { w, h };
  };

  const initialDims = resolveDimensions();
  canvas.width = initialDims.w;
  canvas.height = initialDims.h;

  // Buat video internal tersembunyi jika videoEl tidak diberikan atau sedang tidak aktif
  let internalVideo: HTMLVideoElement | null = null;
  const getActiveVideo = (): HTMLVideoElement | null => {
    if (videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
      return videoEl;
    }
    if (!internalVideo) {
      internalVideo = document.createElement('video');
      internalVideo.muted = true;
      internalVideo.playsInline = true;
      internalVideo.autoplay = true;
      internalVideo.srcObject = sourceStream;
      void internalVideo.play().catch(() => {});
    }
    return internalVideo;
  };

  let stopped = false;
  let rafId: number | null = null;
  let intervalId: number | null = null;
  let lastDrawMs = 0;
  const minFrameGapMs = Math.max(16, Math.floor(1000 / Math.max(15, fps)) - 4);

  const drawFrame = () => {
    if (stopped) return;
    const nowMs = Date.now();
    if (nowMs - lastDrawMs < minFrameGapMs) return;
    lastDrawMs = nowMs;

    const v = getActiveVideo();
    if (v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
      // Kunci dimensi canvas selama rekaman aktif agar rotasi HP (portrait <-> landscape)
      // di tengah rekaman tidak memutus / merusak stream encoder MediaRecorder (H.264/VP8).
      const cw = canvas.width;
      const ch = canvas.height;
      const vw = v.videoWidth;
      const vh = v.videoHeight;
      if (Math.abs(vw / vh - cw / ch) < 0.05) {
        ctx.drawImage(v, 0, 0, cw, ch);
      } else {
        ctx.fillStyle = '#09090b';
        ctx.fillRect(0, 0, cw, ch);
        const fitScale = Math.min(cw / vw, ch / vh);
        const drawW = Math.round(vw * fitScale);
        const drawH = Math.round(vh * fitScale);
        const drawX = Math.round((cw - drawW) / 2);
        const drawY = Math.round((ch - drawH) / 2);
        ctx.drawImage(v, drawX, drawY, drawW, drawH);
      }
    } else {
      ctx.fillStyle = '#09090b';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    drawWibTimestampWatermark(ctx, canvas.width, canvas.height, {
      nowDate: new Date(nowMs),
      modeLabel,
      identifier: getIdentifier(),
      officerName,
      deviceName,
    });
  };

  drawFrame();

  const tickRaf = () => {
    if (stopped) return;
    drawFrame();
    rafId = window.requestAnimationFrame(tickRaf);
  };
  rafId = window.requestAnimationFrame(tickRaf);

  // Backup interval 33ms agar Safari iOS tetap mulus jika rAF sempat melambat
  intervalId = window.setInterval(drawFrame, Math.max(25, Math.round(1000 / fps)));

  const canvasStream = canvas.captureStream(fps);
  // Sertakan audio track asli bila ada
  for (const audioTrack of sourceStream.getAudioTracks()) {
    canvasStream.addTrack(audioTrack);
  }

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (intervalId !== null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
    canvasStream.getVideoTracks().forEach((t) => t.stop());
    if (internalVideo) {
      try {
        internalVideo.pause();
        internalVideo.srcObject = null;
      } catch {
        // ignore
      }
      internalVideo = null;
    }
  };

  return { stream: canvasStream, stop };
}
