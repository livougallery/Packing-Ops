import React, { useState, useRef } from 'react';
import {
  X,
  Camera,
  Upload,
  CheckCircle2,
  AlertTriangle,
  HelpCircle,
  Loader2,
  Plus,
  Trash2,
  RefreshCw,
  ScanSearch,
  PackageCheck,
} from 'lucide-react';
import {
  type PackingItemSpec,
  type PackingVerificationResult,
} from '../utils/packingVerification';
import { shouldFallbackToLocalOcr } from '../utils/localLabelOcr';
import {
  isLocalOcrPreferred,
  readShippingLabelWithLocalOcr,
  rememberLocalOcrMode,
  verifyPackedItemsWithLocalOcr,
} from '../utils/browserLocalOcr';

interface PackingQualityCheckModalProps {
  isOpen: boolean;
  onClose: () => void;
  sessionToken: string;
  cameraReady: boolean;
  aiCameraEnabled?: boolean;
  onCaptureCameraFrame: () => string | null;
  labelItems: PackingItemSpec[];
  onLabelItemsChange: (items: PackingItemSpec[]) => void;
  verificationResult: PackingVerificationResult | null;
  onVerificationResult: (result: PackingVerificationResult) => void;
  isSoundActive: boolean;
  onTriggerAlertFeedback: (status: 'match' | 'mismatch' | 'unclear') => void;
}

function readFileAsCompressedDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      const img = new Image();
      img.onerror = () => resolve(rawUrl);
      img.onload = () => {
        try {
          const maxDim = 1280;
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const ratio = Math.min(maxDim / width, maxDim / height);
            width = Math.max(1, Math.round(width * ratio));
            height = Math.max(1, Math.round(height * ratio));
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(rawUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', 0.84));
        } catch {
          resolve(rawUrl);
        }
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

export const PackingQualityCheckModal: React.FC<
  PackingQualityCheckModalProps
> = ({
  isOpen,
  onClose,
  sessionToken,
  cameraReady,
  aiCameraEnabled = true,
  onCaptureCameraFrame,
  labelItems,
  onLabelItemsChange,
  verificationResult,
  onVerificationResult,
  onTriggerAlertFeedback,
}) => {
  const [isReadingLabel, setIsReadingLabel] = useState(false);
  const [isCheckingItems, setIsCheckingItems] = useState(false);
  const [labelPreviewUrl, setLabelPreviewUrl] = useState<string | null>(null);
  const [itemsPreviewUrl, setItemsPreviewUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [labelInfoMsg, setLabelInfoMsg] = useState<string | null>(null);

  const labelFileInputRef = useRef<HTMLInputElement | null>(null);
  const itemsFileInputRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  const analyzeLabelImage = async (imageDataUrl: string) => {
    setErrorMsg(null);
    setLabelInfoMsg(null);
    setLabelPreviewUrl(imageDataUrl);
    setIsReadingLabel(true);

    const runLocalLabelFallback = async () => {
      setLabelInfoMsg('Menggunakan OCR Lokal (Gratis di perangkat)...');
      const localRes = await readShippingLabelWithLocalOcr(imageDataUrl);
      if (localRes.items.length > 0) {
        onLabelItemsChange(localRes.items);
        setLabelInfoMsg(
          `OCR Lokal (Gratis): Terbaca ${localRes.items.length} produk dari label. Lanjutkan cek stiker produk.`
        );
      } else {
        setLabelInfoMsg(localRes.guidance);
      }
    };

    try {
      if (isLocalOcrPreferred()) {
        await runLocalLabelFallback();
        return;
      }
      const res = await fetch('/api/packing-verify/read-label', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
          'x-packbukti-token': sessionToken,
        },
        body: JSON.stringify({ imageDataUrl }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (shouldFallbackToLocalOcr(res.status, data?.message)) {
          rememberLocalOcrMode(30 * 60_000);
          await runLocalLabelFallback();
          return;
        }
        throw new Error(
          data?.message || 'Gagal membaca detail produk pada label pengiriman.'
        );
      }
      if (Array.isArray(data?.items) && data.items.length > 0) {
        onLabelItemsChange(data.items as PackingItemSpec[]);
        setLabelInfoMsg(
          data.guidance ||
            `Terbaca ${data.items.length} produk dari label. Lanjutkan cek barang yang dipacking.`
        );
      } else {
        setLabelInfoMsg(
          data?.guidance ||
            'Detail produk pada label belum terbaca jelas. Coba foto ulang lebih dekat atau ketik manual.'
        );
      }
    } catch (err) {
      try {
        await runLocalLabelFallback();
      } catch {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Gagal membaca label pengiriman. Periksa koneksi internet.'
        );
      }
    } finally {
      setIsReadingLabel(false);
    }
  };

  const analyzePackedItemsImage = async (imageDataUrl: string) => {
    setErrorMsg(null);
    setItemsPreviewUrl(imageDataUrl);
    setIsCheckingItems(true);
    const cleanedLabelItems = labelItems.filter(
      (i) => i.productName.trim() || i.color.trim()
    );

    const runLocalItemsFallback = async () => {
      const localRes = await verifyPackedItemsWithLocalOcr(
        imageDataUrl,
        cleanedLabelItems,
        { autoCheck: false }
      );
      if (localRes.labelItems.length > 0 && cleanedLabelItems.length === 0) {
        onLabelItemsChange(localRes.labelItems);
      }
      onVerificationResult(localRes);
      onTriggerAlertFeedback(localRes.status);
    };

    try {
      if (isLocalOcrPreferred()) {
        await runLocalItemsFallback();
        return;
      }
      const res = await fetch('/api/packing-verify/check-items', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
          'x-packbukti-token': sessionToken,
        },
        body: JSON.stringify({
          itemsImageDataUrl: imageDataUrl,
          labelImageDataUrl:
            cleanedLabelItems.length === 0 && labelPreviewUrl
              ? labelPreviewUrl
              : undefined,
          labelItems: cleanedLabelItems,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (shouldFallbackToLocalOcr(res.status, data?.message)) {
          rememberLocalOcrMode(30 * 60_000);
          await runLocalItemsFallback();
          return;
        }
        throw new Error(
          data?.message || 'Gagal memeriksa kesesuaian barang dengan label.'
        );
      }
      if (data?.verification) {
        const result = data.verification as PackingVerificationResult;
        if (result.labelItems.length > 0 && cleanedLabelItems.length === 0) {
          onLabelItemsChange(result.labelItems);
        }
        onVerificationResult(result);
        onTriggerAlertFeedback(result.status);
      }
    } catch (err) {
      try {
        await runLocalItemsFallback();
      } catch {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Gagal memeriksa barang. Periksa koneksi internet.'
        );
      }
    } finally {
      setIsCheckingItems(false);
    }
  };

  const handleCaptureLabelFromCamera = () => {
    const frame = onCaptureCameraFrame();
    if (!frame) {
      setErrorMsg(
        'Kamera belum siap. Gunakan tombol Upload Foto Label untuk memilih atau memotret gambar.'
      );
      return;
    }
    void analyzeLabelImage(frame);
  };

  const handleCaptureItemsFromCamera = () => {
    const frame = onCaptureCameraFrame();
    if (!frame) {
      setErrorMsg(
        'Kamera belum siap. Gunakan tombol Upload Foto Barang untuk memilih atau memotret gambar.'
      );
      return;
    }
    void analyzePackedItemsImage(frame);
  };

  const handleFileChange = async (
    ev: React.ChangeEvent<HTMLInputElement>,
    target: 'label' | 'items'
  ) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await readFileAsCompressedDataUrl(file);
      if (target === 'label') {
        await analyzeLabelImage(dataUrl);
      } else {
        await analyzePackedItemsImage(dataUrl);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Gagal memproses file foto.'
      );
    }
  };

  const handleAddEmptyItem = () => {
    onLabelItemsChange([
      ...labelItems,
      { productName: '', color: '', qty: 1 },
    ]);
  };

  const handleUpdateItem = (
    idx: number,
    patch: Partial<PackingItemSpec>
  ) => {
    const next = labelItems.map((item, i) =>
      i === idx ? { ...item, ...patch } : item
    );
    onLabelItemsChange(next);
  };

  const handleRemoveItem = (idx: number) => {
    onLabelItemsChange(labelItems.filter((_, i) => i !== idx));
  };

  const isBusy = isReadingLabel || isCheckingItems;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="packing-qc-modal-title"
      data-testid="packing-qc-modal"
      className="fixed inset-0 z-[70] bg-neutral-950/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full max-w-lg max-h-[92dvh] flex flex-col bg-white dark:bg-neutral-900 border-t sm:border border-neutral-200 dark:border-neutral-800 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center shrink-0">
              <ScanSearch className="w-5 h-5 text-orange-500" />
            </div>
            <div className="min-w-0">
              <h2
                id="packing-qc-modal-title"
                className="text-sm sm:text-base font-bold text-neutral-900 dark:text-white truncate"
              >
                {aiCameraEnabled
                  ? 'Cek Kesesuaian Produk, Warna & Pcs'
                  : 'Daftar Produk Order (POS Pancake)'}
              </h2>
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                {aiCameraEnabled
                  ? 'Cocokkan rincian label pengiriman dengan barang yang dipacking'
                  : 'Rincian produk otomatis dari POS Pancake atau sesuaikan manual'}
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="packing-qc-close-btn"
            aria-label="Tutup panel cek produk"
            onClick={onClose}
            className="w-9 h-9 rounded-xl bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-600 dark:text-neutral-300 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Error Banner */}
          {errorMsg && (
            <div
              role="alert"
              data-testid="packing-qc-error"
              className="p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-700 dark:text-red-300 text-xs flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* HASIL VERIFIKASI & ALERT PERINGATAN (Tampil paling atas jika sudah dicek) */}
          {verificationResult && (
            <div
              data-testid="packing-qc-result-card"
              data-status={verificationResult.status}
              role={verificationResult.status === 'mismatch' ? 'alert' : 'status'}
              className={`rounded-2xl p-3.5 border-2 space-y-3 ${
                verificationResult.status === 'match'
                  ? 'bg-emerald-500/10 border-emerald-500 text-emerald-900 dark:text-emerald-100'
                  : verificationResult.status === 'mismatch'
                    ? 'bg-red-500/15 border-red-500 text-red-950 dark:text-red-50'
                    : 'bg-amber-500/10 border-amber-500 text-amber-950 dark:text-amber-100'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {verificationResult.status === 'match' ? (
                  <CheckCircle2 className="w-6 h-6 text-emerald-500 shrink-0 mt-0.5" />
                ) : verificationResult.status === 'mismatch' ? (
                  <AlertTriangle className="w-6 h-6 text-red-500 animate-pulse shrink-0 mt-0.5" />
                ) : (
                  <HelpCircle className="w-6 h-6 text-amber-500 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div
                    data-testid="packing-qc-result-heading"
                    className={`text-sm font-black uppercase tracking-wide ${
                      verificationResult.status === 'match'
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : verificationResult.status === 'mismatch'
                          ? 'text-red-700 dark:text-red-300'
                          : 'text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {verificationResult.status === 'match'
                      ? 'BARANG SESUAI LABEL'
                      : verificationResult.status === 'mismatch'
                        ? 'PRODUK SALAH!'
                        : 'PERLU FOTO ULANG (KURANG JELAS)'}
                  </div>
                  {verificationResult.status !== 'mismatch' && (
                    <p className="text-xs font-medium leading-snug">
                      {verificationResult.summary}
                    </p>
                  )}
                </div>
              </div>

              {/* Perbandingan ringkas: Pesanan POS (Hijau) vs Produk Salah di Kamera (Merah) */}
              {verificationResult.status === 'mismatch' && (
                <div className="space-y-2">
                  {labelItems.length > 0 && (
                    <div className="rounded-xl bg-emerald-500/15 border border-emerald-500/50 p-2.5 space-y-0.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                        Pesanan POS (Benar)
                      </div>
                      {labelItems.map((posItem, idx) => (
                        <div
                          key={`pos-${idx}`}
                          className="flex items-center justify-between gap-2 text-xs font-bold text-emerald-800 dark:text-emerald-200"
                        >
                          <span className="truncate">
                            {posItem.productName}
                            {posItem.color && posItem.color !== '-'
                              ? ` • ${posItem.color}`
                              : ''}
                            {posItem.size ? ` • ${posItem.size}` : ''}
                          </span>
                          <span className="font-mono shrink-0">{posItem.qty} pcs</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {verificationResult.detectedItems.length > 0 && (
                    <div className="rounded-xl bg-red-500/15 border border-red-500/50 p-2.5 space-y-0.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-red-700 dark:text-red-300">
                        Produk Salah di Kamera
                      </div>
                      {verificationResult.detectedItems.map((det, idx) => (
                        <div
                          key={`det-${idx}`}
                          className="flex items-center justify-between gap-2 text-xs font-bold text-red-800 dark:text-red-200"
                        >
                          <span className="truncate">
                            {det.productName}
                            {det.color && det.color !== '-' ? ` • ${det.color}` : ''}
                            {det.size ? ` • ${det.size}` : ''}
                          </span>
                          <span className="font-mono shrink-0">{det.qty} pcs</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Rincian Barang Terdeteksi saat Cocok */}
              {verificationResult.status !== 'mismatch' &&
                verificationResult.detectedItems.length > 0 && (
                  <div className="rounded-xl bg-white/70 dark:bg-neutral-950/60 border border-black/10 dark:border-white/10 p-2.5 space-y-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                      Barang Terdeteksi di Kamera
                    </div>
                    {verificationResult.detectedItems.map((det, idx) => (
                      <div
                        key={`det-${idx}`}
                        className="flex items-center justify-between gap-2 text-xs text-neutral-800 dark:text-neutral-200"
                      >
                        <span className="truncate font-medium">
                          {det.productName}{' '}
                          <span className="text-neutral-500 dark:text-neutral-400">
                            • Warna: {det.color}
                            {det.size ? ` • Ukuran: ${det.size}` : ''}
                          </span>
                        </span>
                        <span className="font-mono font-bold shrink-0">
                          {det.qty} pcs
                        </span>
                      </div>
                    ))}
                  </div>
                )}

              {verificationResult.guidance && (
                <p className="text-[11px] opacity-90 leading-snug">
                  {verificationResult.guidance}
                </p>
              )}

              {verificationResult.status !== 'match' && (
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    data-testid="qc-alert-recheck-btn"
                    disabled={isBusy}
                    onClick={() =>
                      cameraReady
                        ? handleCaptureItemsFromCamera()
                        : itemsFileInputRef.current?.click()
                    }
                    className="flex-1 min-h-[38px] px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    {isCheckingItems ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {cameraReady ? 'Cek Ulang via Kamera' : 'Upload Foto Ulang'}
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* BAGIAN 1: DATA PRODUK ORDER */}
          <div className="rounded-2xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-700 dark:text-neutral-300">
                  {aiCameraEnabled
                    ? '1. Rincian Label Pengiriman'
                    : 'Rincian Produk Order'}
                </h3>
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                  {aiCameraEnabled
                    ? 'Foto label pengiriman atau sesuaikan nama produk, warna, dan pcs.'
                    : 'Produk dimuat dari POS Pancake. Anda dapat mengedit atau menambah item manual di sini.'}
                </p>
              </div>
              {aiCameraEnabled && labelPreviewUrl && (
                <img
                  src={labelPreviewUrl}
                  alt="Pratinjau foto label"
                  className="w-11 h-11 rounded-lg object-cover border border-neutral-300 dark:border-neutral-700 shrink-0"
                />
              )}
            </div>

            {aiCameraEnabled && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="qc-capture-label-btn"
                  disabled={isBusy || !cameraReady}
                  onClick={handleCaptureLabelFromCamera}
                  className="min-h-[40px] px-3 py-2 rounded-xl bg-neutral-900 dark:bg-neutral-800 hover:bg-neutral-800 dark:hover:bg-neutral-700 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  {isReadingLabel ? (
                    <Loader2 className="w-4 h-4 animate-spin text-orange-400" />
                  ) : (
                    <Camera className="w-4 h-4 text-orange-400" />
                  )}
                  <span>Foto Label</span>
                </button>
                <button
                  type="button"
                  data-testid="qc-upload-label-btn"
                  disabled={isBusy}
                  onClick={() => labelFileInputRef.current?.click()}
                  className="min-h-[40px] px-3 py-2 rounded-xl bg-white dark:bg-neutral-900 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40 text-neutral-800 dark:text-neutral-200 border border-neutral-300 dark:border-neutral-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <Upload className="w-4 h-4 text-neutral-500" />
                  <span>Upload Label</span>
                </button>
              </div>
            )}

            {labelInfoMsg && (
              <div className="text-[11px] text-orange-700 dark:text-orange-300 bg-orange-500/10 border border-orange-500/25 rounded-xl px-2.5 py-2">
                {labelInfoMsg}
              </div>
            )}

            {/* Daftar Item Produk (Bisa Diedit / Ditambah Manual) */}
            <div className="space-y-2">
              {labelItems.length === 0 ? (
                <div className="text-center py-3 px-2 rounded-xl border border-dashed border-neutral-300 dark:border-neutral-700 text-xs text-neutral-500 dark:text-neutral-400">
                  {aiCameraEnabled ? (
                    <>
                      Belum ada item label terbaca. Tekan <strong>Foto Label</strong>,{' '}
                      <strong>Upload Label</strong>, atau tambah manual di bawah.
                    </>
                  ) : (
                    <>
                      Belum ada produk dari POS Pancake untuk order ini. Pastikan{' '}
                      <strong>POS Pancake</strong> sudah terhubung di Pengaturan, atau tambah
                      item manual di bawah.
                    </>
                  )}
                </div>
              ) : (
                labelItems.map((item, idx) => (
                  <div
                    key={`label-item-${idx}`}
                    data-testid={`qc-label-item-row-${idx}`}
                    className="grid grid-cols-12 gap-1.5 items-center"
                  >
                    <input
                      type="text"
                      aria-label={`Nama produk label ${idx + 1}`}
                      value={item.productName}
                      onChange={(e) =>
                        handleUpdateItem(idx, { productName: e.target.value })
                      }
                      placeholder="Nama produk"
                      className="col-span-6 h-9 px-2.5 rounded-lg bg-white dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 text-xs text-neutral-900 dark:text-white focus:outline-none focus:border-orange-500"
                    />
                    <input
                      type="text"
                      aria-label={`Warna label ${idx + 1}`}
                      value={item.color}
                      onChange={(e) =>
                        handleUpdateItem(idx, { color: e.target.value })
                      }
                      placeholder="Warna"
                      className="col-span-3 h-9 px-2 rounded-lg bg-white dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 text-xs text-neutral-900 dark:text-white focus:outline-none focus:border-orange-500"
                    />
                    <input
                      type="number"
                      min={1}
                      max={999}
                      aria-label={`Jumlah pcs label ${idx + 1}`}
                      value={item.qty}
                      onChange={(e) =>
                        handleUpdateItem(idx, {
                          qty: Math.max(1, Number.parseInt(e.target.value, 10) || 1),
                        })
                      }
                      className="col-span-2 h-9 px-2 rounded-lg bg-white dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-700 text-xs font-mono text-center text-neutral-900 dark:text-white focus:outline-none focus:border-orange-500"
                    />
                    <button
                      type="button"
                      aria-label={`Hapus item label ${idx + 1}`}
                      onClick={() => handleRemoveItem(idx)}
                      className="col-span-1 h-9 rounded-lg flex items-center justify-center text-neutral-400 hover:text-red-500 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}

              <button
                type="button"
                data-testid="qc-add-label-item-btn"
                onClick={handleAddEmptyItem}
                className="inline-flex items-center gap-1 text-xs font-semibold text-orange-600 dark:text-orange-400 hover:underline cursor-pointer pt-0.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah item label manual</span>
              </button>
            </div>
          </div>

          {/* BAGIAN 2: PERIKSA / CEKLIS BARANG YANG DIPACKING */}
          {(aiCameraEnabled || labelItems.length > 0) && (
            <div className="rounded-2xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 p-3.5 space-y-3">
              {aiCameraEnabled && (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-700 dark:text-neutral-300">
                        2. Cocokkan Barang yang Dipacking
                      </h3>
                      <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                        Arahkan kamera ke barang (atau label + barang bersamaan), lalu
                        tekan Cek Barang.
                      </p>
                    </div>
                    {itemsPreviewUrl && (
                      <img
                        src={itemsPreviewUrl}
                        alt="Pratinjau foto barang"
                        className="w-11 h-11 rounded-lg object-cover border border-neutral-300 dark:border-neutral-700 shrink-0"
                      />
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      data-testid="qc-check-items-camera-btn"
                      disabled={isBusy || !cameraReady}
                      onClick={handleCaptureItemsFromCamera}
                      className="min-h-[44px] px-4 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white text-xs font-bold inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-colors"
                    >
                      {isCheckingItems ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Memeriksa barang...</span>
                        </>
                      ) : (
                        <>
                          <PackageCheck className="w-4 h-4" />
                          <span>Cek Barang via Kamera</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      data-testid="qc-upload-items-btn"
                      disabled={isBusy}
                      onClick={() => itemsFileInputRef.current?.click()}
                      className="min-h-[44px] px-4 py-2.5 rounded-xl bg-neutral-900 dark:bg-neutral-800 hover:bg-neutral-800 dark:hover:bg-neutral-700 disabled:opacity-40 text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                    >
                      {isCheckingItems ? (
                        <RefreshCw className="w-4 h-4 animate-spin text-orange-400" />
                      ) : (
                        <Upload className="w-4 h-4 text-orange-400" />
                      )}
                      <span>Upload / Foto Barang</span>
                    </button>
                  </div>
                </>
              )}

              {labelItems.length > 0 && verificationResult?.status !== 'match' && (
                <button
                  type="button"
                  data-testid="qc-manual-mark-match-btn"
                  onClick={() => {
                    const totalPcs = labelItems.reduce(
                      (sum, it) => sum + Math.max(1, Number(it.qty) || 1),
                      0
                    );
                    const manualResult: PackingVerificationResult = {
                      status: 'match',
                      summary: `Dicek sesuai (${labelItems.length} jenis produk, total ${totalPcs} pcs cocok).`,
                      labelItems,
                      detectedItems: labelItems,
                      mismatches: [],
                      checkedAtIso: new Date().toISOString(),
                      guidance:
                        'Packer menandai seluruh produk pada order ini sudah sesuai.',
                    };
                    onVerificationResult(manualResult);
                    onTriggerAlertFeedback('match');
                  }}
                  className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Tandai Semua Produk Sesuai</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Hidden file inputs */}
        <input
          ref={labelFileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="environment"
          className="hidden"
          onChange={(e) => void handleFileChange(e, 'label')}
        />
        <input
          ref={itemsFileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="environment"
          className="hidden"
          onChange={(e) => void handleFileChange(e, 'items')}
        />
      </div>
    </div>
  );
};
