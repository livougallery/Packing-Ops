import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  PlugZap,
  Unlink,
  Eye,
  EyeOff,
  Store,
  KeyRound,
  DownloadCloud,
  ShieldCheck,
} from 'lucide-react';
import {
  validatePancakeShopId,
  validatePancakeApiKey,
  buildPancakeAuthHeaders,
  saveStoredSealedPancakeConfig,
  clearStoredSealedPancakeConfig,
  type PancakeConnectionPublicStatus,
} from '../utils/pancakePos';
import { isSessionExpiredHttpError } from '../utils/sessionHttp';
import { getConfiguredScriptUrl } from '../config';

interface PancakePosPanelProps {
  sessionToken: string;
  initialConfig?: PancakeConnectionPublicStatus | null;
  onStatusChange?: (config: PancakeConnectionPublicStatus) => void;
  onOrdersSynced?: () => Promise<unknown> | void;
  onSessionInvalid?: () => void;
}

export const PancakePosPanel: React.FC<PancakePosPanelProps> = ({
  sessionToken,
  initialConfig = null,
  onStatusChange,
  onOrdersSynced,
  onSessionInvalid,
}) => {
  const [config, setConfig] = useState<PancakeConnectionPublicStatus | null>(
    initialConfig
  );
  const [isLoadingStatus, setIsLoadingStatus] = useState<boolean>(!initialConfig);
  const [shopIdInput, setShopIdInput] = useState(initialConfig?.shopId || '');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [autoLookupOnScan, setAutoLookupOnScan] = useState(
    initialConfig ? initialConfig.autoLookupOnScan !== false : true
  );
  const [busyAction, setBusyAction] = useState<
    null | 'connect' | 'sync' | 'disconnect'
  >(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const onSessionInvalidRef = useRef(onSessionInvalid);
  onSessionInvalidRef.current = onSessionInvalid;

  const loadStatus = useCallback(async () => {
    if (!sessionToken) return;
    setIsLoadingStatus(true);
    try {
      const scriptUrl = getConfiguredScriptUrl();
      const statusUrl = scriptUrl
        ? `/api/pancake/status?scriptUrl=${encodeURIComponent(scriptUrl)}`
        : '/api/pancake/status';
      const res = await fetch(statusUrl, {
        cache: 'no-store',
        headers: buildPancakeAuthHeaders(sessionToken),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (isSessionExpiredHttpError(res.status, data?.message)) {
          setErrorMessage(
            'Sesi login sudah berakhir. Konfirmasi PIN Anda untuk memuat status POS Pancake.'
          );
          onSessionInvalidRef.current?.();
        } else if (data?.message) {
          setErrorMessage(String(data.message));
        }
        return;
      }
      if (data?.sealedConfig) {
        saveStoredSealedPancakeConfig(data.sealedConfig);
      }
      if (data?.pancake) {
        const cfg = data.pancake as PancakeConnectionPublicStatus;
        setConfig(cfg);
        onStatusChange?.(cfg);
        if (cfg.shopId) {
          setShopIdInput((prev) => prev || cfg.shopId);
        }
        setAutoLookupOnScan(cfg.autoLookupOnScan !== false);
        setErrorMessage((prev) =>
          prev && /sesi|login|token/i.test(prev) ? null : prev
        );
      }
    } catch {
      // Abaikan jika offline
    } finally {
      setIsLoadingStatus(false);
    }
  }, [sessionToken, onStatusChange]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    const shopCheck = validatePancakeShopId(shopIdInput);
    if (!shopCheck.valid) {
      setErrorMessage(shopCheck.error || 'Shop ID Pancake wajib diisi.');
      return;
    }

    const trimmedKey = apiKeyInput.trim();
    if (trimmedKey || !(config?.connected && config?.maskedApiKey)) {
      const keyCheck = validatePancakeApiKey(trimmedKey);
      if (!keyCheck.valid) {
        setErrorMessage(keyCheck.error || 'API Key Pancake wajib diisi.');
        return;
      }
    }

    setBusyAction('connect');
    try {
      const res = await fetch('/api/pancake/connect', {
        method: 'POST',
        headers: buildPancakeAuthHeaders(sessionToken, true),
        body: JSON.stringify({
          shopId: shopIdInput.trim(),
          apiKey: apiKeyInput.trim(),
          autoLookupOnScan,
          scriptUrl: getConfiguredScriptUrl(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.status !== 'ok') {
        if (isSessionExpiredHttpError(res.status, data?.message)) {
          onSessionInvalid?.();
        }
        setErrorMessage(
          data?.message ||
            'Gagal menghubungkan POS Pancake. Periksa Shop ID & API Key.'
        );
        return;
      }
      if (data.sealedConfig) {
        saveStoredSealedPancakeConfig(data.sealedConfig);
      }
      if (data.pancake) {
        const cfg = data.pancake as PancakeConnectionPublicStatus;
        setConfig(cfg);
        onStatusChange?.(cfg);
      }
      setApiKeyInput('');
      setSuccessMessage(
        data?.message ||
          'POS Pancake terhubung! Produk order akan terbaca otomatis saat scan.'
      );
    } catch {
      setErrorMessage('Gagal menghubungi server. Periksa koneksi internet.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncOrders = async () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setBusyAction('sync');
    try {
      const res = await fetch('/api/pancake/sync-orders', {
        method: 'POST',
        headers: buildPancakeAuthHeaders(sessionToken, true),
        body: JSON.stringify({
          pageSize: 50,
          scriptUrl: getConfiguredScriptUrl(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.status !== 'ok') {
        if (isSessionExpiredHttpError(res.status, data?.message)) {
          onSessionInvalid?.();
        }
        setErrorMessage(
          data?.message || 'Gagal menarik daftar order dari POS Pancake.'
        );
        return;
      }
      if (data.pancake) {
        const cfg = data.pancake as PancakeConnectionPublicStatus;
        setConfig(cfg);
        onStatusChange?.(cfg);
      }
      await onOrdersSynced?.();
      setSuccessMessage(
        `Berhasil menarik ${data.importedCount ?? 0} order terbaru dari POS Pancake ke Data Packing.`
      );
    } catch {
      setErrorMessage('Gagal menghubungi server saat menarik order.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setBusyAction('disconnect');
    try {
      const res = await fetch('/api/pancake/disconnect', {
        method: 'POST',
        headers: buildPancakeAuthHeaders(sessionToken, true),
        body: JSON.stringify({ scriptUrl: getConfiguredScriptUrl() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.pancake) {
        clearStoredSealedPancakeConfig();
        const cfg = data.pancake as PancakeConnectionPublicStatus;
        setConfig(cfg);
        onStatusChange?.(cfg);
        setApiKeyInput('');
        setSuccessMessage('Koneksi POS Pancake diputuskan.');
      } else {
        if (isSessionExpiredHttpError(res.status, data?.message)) {
          onSessionInvalid?.();
        }
        setErrorMessage(data?.message || 'Gagal memutuskan koneksi.');
      }
    } catch {
      setErrorMessage('Gagal menghubungi server.');
    } finally {
      setBusyAction(null);
    }
  };

  const isConnected = Boolean(config?.connected);

  return (
    <div data-testid="pancake-pos-panel" className="space-y-4">
      {errorMessage && (
        <div
          data-testid="pancake-error-banner"
          role="alert"
          className="rounded-2xl bg-red-950/80 border border-red-500/50 px-4 py-3 text-xs font-semibold text-red-200 flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          <span>{errorMessage}</span>
        </div>
      )}

      {successMessage && (
        <div
          data-testid="pancake-success-banner"
          role="status"
          className="rounded-2xl bg-emerald-950/80 border border-emerald-500/50 px-4 py-3 text-xs font-semibold text-emerald-200 flex items-start gap-2.5"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>{successMessage}</span>
        </div>
      )}

      {/* Status Koneksi Saat Ini */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center shrink-0">
              <Store className="w-4 h-4 text-amber-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-white truncate">
                Status POS Pancake
              </div>
              <div className="text-xs text-slate-400 truncate">
                {isConnected
                  ? `Terhubung ke Shop #${config?.shopId}`
                  : isLoadingStatus
                    ? 'Memeriksa status koneksi...'
                    : 'Belum terhubung'}
              </div>
            </div>
          </div>

          <span
            data-testid="pancake-panel-status-badge"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold shrink-0 ${
              isConnected
                ? 'bg-emerald-500/15 border border-emerald-500/40 text-emerald-300'
                : isLoadingStatus
                  ? 'bg-amber-500/15 border border-amber-500/40 text-amber-300'
                  : 'bg-slate-800 border border-slate-700 text-slate-300'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isConnected
                  ? 'bg-emerald-400'
                  : isLoadingStatus
                    ? 'bg-amber-400 animate-pulse'
                    : 'bg-slate-500'
              }`}
            />
            <span>
              {isConnected
                ? 'Terhubung'
                : isLoadingStatus
                  ? 'Memeriksa...'
                  : 'Nonaktif'}
            </span>
          </span>
        </div>

        {isConnected && config && (
          <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-slate-800 text-xs">
            <div className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                API Key (Tersimpan)
              </div>
              <div
                data-testid="pancake-masked-key"
                className="font-mono font-bold text-slate-200 mt-0.5 truncate"
              >
                {config.maskedApiKey || '****'}
              </div>
            </div>
            <div className="rounded-xl bg-slate-950 border border-slate-800 px-3 py-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Sinkron Terakhir
              </div>
              <div className="font-mono font-bold text-slate-200 mt-0.5 truncate">
                {config.lastSyncedAt
                  ? `${config.lastSyncedAt} (${config.syncedOrdersCount})`
                  : 'Belum ditarik'}
              </div>
            </div>
          </div>
        )}

        {isConnected && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              data-testid="pancake-sync-orders-btn"
              disabled={busyAction !== null}
              onClick={() => void handleSyncOrders()}
              className="flex-1 min-h-[44px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black text-xs inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              {busyAction === 'sync' ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <DownloadCloud className="w-4 h-4" />
              )}
              <span>Tarik Order Terbaru</span>
            </button>
            <button
              type="button"
              data-testid="pancake-disconnect-btn"
              disabled={busyAction !== null}
              onClick={() => void handleDisconnect()}
              className="min-h-[44px] px-3.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 disabled:opacity-50 border border-red-500/40 text-red-300 font-bold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <Unlink className="w-3.5 h-3.5" />
              <span>Putuskan</span>
            </button>
          </div>
        )}
      </div>

      {/* Form Koneksi Shop ID & API Key */}
      <form
        onSubmit={(e) => void handleConnect(e)}
        className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3.5"
      >
        <div className="space-y-1">
          <div className="text-sm font-bold text-white">
            {isConnected
              ? 'Perbarui Kredensial POS Pancake'
              : 'Hubungkan POS Pancake'}
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Masukkan <strong className="text-slate-200">Shop ID</strong> dan{' '}
            <strong className="text-slate-200">API Key</strong> dari dasbor POS
            Pancake (<span className="font-mono">pos.pages.fm</span> › Settings ›
            API) agar daftar produk order muncul otomatis saat barcode discan.
          </p>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="pancake-shop-id-input"
            className="block text-xs font-bold text-slate-300"
          >
            Shop ID POS Pancake
          </label>
          <input
            id="pancake-shop-id-input"
            type="text"
            inputMode="numeric"
            data-testid="pancake-shop-id-input"
            value={shopIdInput}
            onChange={(e) => setShopIdInput(e.target.value)}
            placeholder="Contoh: 123456"
            className="w-full h-11 bg-slate-950 border border-slate-700 focus:border-amber-500 rounded-xl px-3.5 font-mono text-sm font-bold text-white focus:outline-none"
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="pancake-api-key-input"
            className="block text-xs font-bold text-slate-300"
          >
            API Key POS Pancake
          </label>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <KeyRound className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="pancake-api-key-input"
                type={showApiKey ? 'text' : 'password'}
                autoComplete="off"
                data-testid="pancake-api-key-input"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={
                  isConnected && config?.maskedApiKey
                    ? 'Kosongkan jika tetap pakai API Key tersimpan'
                    : 'Masukkan API Key POS Pancake'
                }
                className="w-full h-11 bg-slate-950 border border-slate-700 focus:border-amber-500 rounded-xl pl-9 pr-3.5 font-mono text-sm font-semibold text-white focus:outline-none"
              />
            </div>
            <button
              type="button"
              data-testid="pancake-toggle-key-visibility-btn"
              aria-label={showApiKey ? 'Sembunyikan API Key' : 'Tampilkan API Key'}
              onClick={() => setShowApiKey((prev) => !prev)}
              className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 flex items-center justify-center shrink-0 cursor-pointer"
            >
              {showApiKey ? (
                <EyeOff className="w-4 h-4" />
              ) : (
                <Eye className="w-4 h-4" />
              )}
            </button>
          </div>
          {isConnected && config?.maskedApiKey && (
            <p className="text-[11px] text-emerald-300/90 leading-relaxed">
              API Key sudah aktif di server (
              <span className="font-mono font-bold">{config.maskedApiKey}</span>
              ). Kolom ini sengaja dikosongkan demi keamanan — isi hanya jika
              ingin mengganti API Key baru.
            </p>
          )}
        </div>

        <label className="min-h-[44px] flex items-center justify-between gap-3 rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 cursor-pointer">
          <div className="min-w-0">
            <div className="text-xs font-bold text-white">
              Cari produk otomatis saat scan
            </div>
            <div className="text-[11px] text-slate-400">
              Langsung tampilkan rincian produk order di layar kamera saat resi/order discan.
            </div>
          </div>
          <input
            type="checkbox"
            data-testid="pancake-auto-lookup-checkbox"
            checked={autoLookupOnScan}
            onChange={(e) => setAutoLookupOnScan(e.target.checked)}
            className="w-4 h-4 accent-amber-500 shrink-0 cursor-pointer"
          />
        </label>

        <button
          type="submit"
          data-testid="pancake-connect-submit-btn"
          disabled={busyAction !== null}
          className="w-full min-h-[48px] px-4 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black text-xs inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
        >
          {busyAction === 'connect' ? (
            <RefreshCw className="w-4 h-4 animate-spin" />
          ) : (
            <PlugZap className="w-4 h-4" />
          )}
          <span>
            {isConnected
              ? 'Uji & Simpan Koneksi POS Pancake'
              : 'Hubungkan POS Pancake'}
          </span>
        </button>

        <div className="flex items-start gap-2 pt-1 text-[11px] text-slate-400 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>
            API Key POS Pancake hanya disimpan di server aplikasi dan tidak pernah
            dikirim ulang atau disimpan di penyimpanan browser packer.
          </span>
        </div>
      </form>
    </div>
  );
};
