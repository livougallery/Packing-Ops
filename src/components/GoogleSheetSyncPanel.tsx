import React, { useState, useEffect, useCallback } from 'react';
import {
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  RefreshCw,
  FileSpreadsheet,
  Link2,
  Plus,
  Unlink,
  LogOut,
  Radio,
} from 'lucide-react';
import {
  initGoogleAuth,
  googleSignIn,
  googleSignOut,
  getGoogleAccessToken,
  clearCachedGoogleAccessToken,
  type GoogleAuthUserSummary,
} from '../utils/googleAuth';
import {
  extractSpreadsheetId,
  ALL_SYNCED_SHEET_TABS,
  EXPECTED_GAS_SCHEMA_VERSION,
  type GasSchemaStatus,
  type GoogleSheetConnectionInfo,
} from '../utils/googleSheetsSync';

interface GoogleSheetSyncPanelProps {
  sessionToken: string;
  sheetInfo: GoogleSheetConnectionInfo | null;
  onSheetInfoChange: (info: GoogleSheetConnectionInfo) => void;
  onDataSynced?: () => Promise<unknown> | void;
  hasExternalGas?: boolean;
  gasSchemaStatus?: GasSchemaStatus | null;
  onOpenGasCode?: () => void;
  gasConnectionState?: {
    loading: boolean;
    connected: boolean;
    outdated?: boolean;
    message?: string;
  };
  onTestGasConnection?: () => Promise<void> | void;
}

type PendingConfirmation =
  | null
  | {
      type: 'create';
      title: string;
      description: string;
      confirmLabel: string;
      spreadsheetTitle: string;
    }
  | {
      type: 'connect';
      title: string;
      description: string;
      confirmLabel: string;
      spreadsheetId: string;
    }
  | {
      type: 'sync_now';
      title: string;
      description: string;
      confirmLabel: string;
    }
  | {
      type: 'disconnect';
      title: string;
      description: string;
      confirmLabel: string;
    };

export const GoogleSheetSyncPanel: React.FC<GoogleSheetSyncPanelProps> = ({
  sessionToken,
  sheetInfo,
  onSheetInfoChange,
  onDataSynced,
  hasExternalGas = false,
  gasSchemaStatus = null,
  onOpenGasCode,
  gasConnectionState,
  onTestGasConnection,
}) => {
  const [googleUser, setGoogleUser] = useState<GoogleAuthUserSummary | null>(
    null
  );
  const [hasGoogleToken, setHasGoogleToken] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [sheetUrlInput, setSheetUrlInput] = useState('');
  const [newSheetTitle, setNewSheetTitle] = useState('PackBukti - Data Gudang');
  const [busyAction, setBusyAction] = useState<
    null | 'create' | 'connect' | 'sync' | 'disconnect'
  >(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] =
    useState<PendingConfirmation>(null);

  const fetchSheetConfig = useCallback(async () => {
    if (!sessionToken) return;
    try {
      const res = await fetch('/api/sheets/config', {
        headers: {
          'x-packbukti-token': sessionToken,
        },
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.config) {
        onSheetInfoChange(data.config as GoogleSheetConnectionInfo);
      }
    } catch {
      // Abaikan jika sedang offline
    }
  }, [sessionToken, onSheetInfoChange]);

  useEffect(() => {
    const unsubscribe = initGoogleAuth(
      (user) => {
        setGoogleUser(user);
        setHasGoogleToken(true);
      },
      (userWithoutToken) => {
        setGoogleUser(userWithoutToken ?? null);
        setHasGoogleToken(false);
      }
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    void fetchSheetConfig();
  }, [fetchSheetConfig]);

  const sendFreshTokenToServer = useCallback(
    async (accessToken: string, email: string) => {
      if (!sessionToken) return;
      try {
        const res = await fetch('/api/sheets/refresh-token', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
            'x-packbukti-token': sessionToken,
          },
          body: JSON.stringify({ email }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.config) {
            onSheetInfoChange(data.config as GoogleSheetConnectionInfo);
            if (data.config.connected) {
              setSuccessMessage(
                'Sesi Google diperbarui. Sinkronisasi realtime kembali aktif.'
              );
              await onDataSynced?.();
            }
          }
        }
      } catch {
        // Biarkan pengguna lanjut di UI
      }
    },
    [sessionToken, onSheetInfoChange, onDataSynced]
  );

  const handleGoogleSignIn = async () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setSigningIn(true);
    try {
      const result = await googleSignIn();
      setGoogleUser(result.user);
      setHasGoogleToken(true);
      // Jika sudah ada spreadsheet terhubung (misalnya token sebelumnya kedaluwarsa),
      // langsung teruskan token baru agar sync realtime lanjut otomatis.
      if (sheetInfo?.connected) {
        await sendFreshTokenToServer(result.accessToken, result.user.email);
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Gagal masuk dengan Google. Pastikan pop-up browser tidak diblokir.';
      setErrorMessage(msg);
    } finally {
      setSigningIn(false);
    }
  };

  const handleGoogleSignOut = async () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      await googleSignOut();
      setGoogleUser(null);
      setHasGoogleToken(false);
    } catch {
      clearCachedGoogleAccessToken();
      setHasGoogleToken(false);
    }
  };

  const requestCreateSheet = () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    const title = newSheetTitle.trim() || 'PackBukti - Data Gudang';
    setPendingConfirm({
      type: 'create',
      title: 'Buat Google Sheet Baru?',
      description: `PackBukti akan membuat file Google Sheets baru bernama "${title}" di akun Google Anda berisi ${ALL_SYNCED_SHEET_TABS.length} tab (${ALL_SYNCED_SHEET_TABS.join(', ')}), menyalin seluruh data saat ini ke dalamnya, dan mengaktifkan sinkronisasi realtime dua arah.`,
      confirmLabel: 'Buat & Sinkronkan',
      spreadsheetTitle: title,
    });
  };

  const requestConnectExistingSheet = () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    const id = extractSpreadsheetId(sheetUrlInput);
    if (!id) {
      setErrorMessage(
        'Link atau ID Google Sheet tidak valid. Tempel tautan lengkap seperti https://docs.google.com/spreadsheets/d/.../edit'
      );
      return;
    }
    setPendingConfirm({
      type: 'connect',
      title: 'Hubungkan & Sinkronkan ke Google Sheet Ini?',
      description: `PackBukti akan membaca Google Sheet dengan ID "${id}", menambahkan tab yang belum ada (${ALL_SYNCED_SHEET_TABS.join(', ')}) tanpa menghapus tab lain, menggabungkan data yang sudah ada di Sheet dengan data aplikasi, lalu menyinkronkan perubahan secara realtime.`,
      confirmLabel: 'Hubungkan & Sinkronkan',
      spreadsheetId: id,
    });
  };

  const requestManualSync = () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setPendingConfirm({
      type: 'sync_now',
      title: 'Sinkronkan Data dengan Google Sheet Sekarang?',
      description: `PackBukti akan mengambil pembaruan terbaru dari Google Sheet "${sheetInfo?.spreadsheetTitle || ''}" dan menulis perubahan data aplikasi ke ${ALL_SYNCED_SHEET_TABS.length} tab yang terhubung.`,
      confirmLabel: 'Sinkronkan Sekarang',
    });
  };

  const requestDisconnect = () => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setPendingConfirm({
      type: 'disconnect',
      title: 'Putuskan Koneksi Google Sheet?',
      description: `Sinkronisasi realtime ke "${sheetInfo?.spreadsheetTitle || 'Google Sheet'}" akan dihentikan. Data yang sudah tersimpan di Google Sheet Anda TIDAK akan dihapus.`,
      confirmLabel: 'Putuskan Koneksi',
    });
  };

  const executeConfirmedAction = async () => {
    const action = pendingConfirm;
    if (!action) return;
    setPendingConfirm(null);
    setErrorMessage(null);
    setSuccessMessage(null);

    if (action.type === 'disconnect') {
      setBusyAction('disconnect');
      try {
        const res = await fetch('/api/sheets/disconnect', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-packbukti-token': sessionToken,
          },
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.message || 'Gagal memutuskan koneksi.');
        }
        if (data?.config) {
          onSheetInfoChange(data.config as GoogleSheetConnectionInfo);
        }
        setSuccessMessage('Koneksi Google Sheet diputus.');
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Gagal memutuskan koneksi.'
        );
      } finally {
        setBusyAction(null);
      }
      return;
    }

    const token = getGoogleAccessToken();
    if (!token && action.type !== 'sync_now') {
      setErrorMessage(
        'Silakan masuk dengan Google terlebih dahulu untuk memberi izin akses Google Sheets.'
      );
      return;
    }

    if (action.type === 'create') {
      setBusyAction('create');
      try {
        const res = await fetch('/api/sheets/create', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'x-packbukti-token': sessionToken,
          },
          body: JSON.stringify({
            title: action.spreadsheetTitle,
            email: googleUser?.email || '',
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 401) {
            clearCachedGoogleAccessToken();
            setHasGoogleToken(false);
          }
          throw new Error(data?.message || 'Gagal membuat Google Sheet.');
        }
        if (data?.config) {
          onSheetInfoChange(data.config as GoogleSheetConnectionInfo);
        }
        setSuccessMessage(
          `Google Sheet "${data?.config?.spreadsheetTitle || action.spreadsheetTitle}" berhasil dibuat dan sinkronisasi realtime aktif!`
        );
        await onDataSynced?.();
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Gagal membuat Google Sheet.'
        );
      } finally {
        setBusyAction(null);
      }
      return;
    }

    if (action.type === 'connect') {
      setBusyAction('connect');
      try {
        const res = await fetch('/api/sheets/connect', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'x-packbukti-token': sessionToken,
          },
          body: JSON.stringify({
            spreadsheetId: action.spreadsheetId,
            email: googleUser?.email || '',
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 401) {
            clearCachedGoogleAccessToken();
            setHasGoogleToken(false);
          }
          throw new Error(data?.message || 'Gagal menghubungkan Google Sheet.');
        }
        if (data?.config) {
          onSheetInfoChange(data.config as GoogleSheetConnectionInfo);
        }
        setSheetUrlInput('');
        setSuccessMessage(
          `Terhubung ke "${data?.config?.spreadsheetTitle || 'Google Sheet'}". Sinkronisasi realtime aktif!`
        );
        await onDataSynced?.();
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Gagal menghubungkan Google Sheet.'
        );
      } finally {
        setBusyAction(null);
      }
      return;
    }

    if (action.type === 'sync_now') {
      setBusyAction('sync');
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'x-packbukti-token': sessionToken,
        };
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
        const res = await fetch('/api/sheets/sync-now', {
          method: 'POST',
          headers,
        });
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 401) {
            clearCachedGoogleAccessToken();
            setHasGoogleToken(false);
          }
          throw new Error(data?.message || 'Gagal menyinkronkan data.');
        }
        if (data?.config) {
          onSheetInfoChange(data.config as GoogleSheetConnectionInfo);
        }
        setSuccessMessage('Sinkronisasi dengan Google Sheet selesai.');
        await onDataSynced?.();
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Gagal menyinkronkan data.'
        );
      } finally {
        setBusyAction(null);
      }
    }
  };

  const isConnected = Boolean(sheetInfo?.connected);
  const needsReauth = Boolean(
    isConnected && (sheetInfo?.tokenExpired || !sheetInfo?.hasActiveToken)
  );

  return (
    <div
      data-testid="google-sheet-sync-panel"
      className="space-y-4 pb-20 sm:pb-8"
    >
      {/* Status Banner */}
      {errorMessage && (
        <div
          role="alert"
          data-testid="google-sheet-error-banner"
          className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs leading-relaxed"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
          <span>{errorMessage}</span>
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          data-testid="google-sheet-success-banner"
          className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs leading-relaxed"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
          <span>{successMessage}</span>
        </div>
      )}

      {/* 0. Status Sinkronisasi Otomatis via Google Apps Script (Jika VITE_GOOGLE_SCRIPT_URL Aktif) */}
      {hasExternalGas && (() => {
        const isGasOutdated = Boolean(
          gasSchemaStatus?.outdated || gasConnectionState?.outdated
        );
        return (
          <div
            data-testid="gas-realtime-active-card"
            className={`bg-slate-900 border rounded-2xl p-4 space-y-3 shadow-sm ${
              isGasOutdated ? 'border-amber-500/60' : 'border-emerald-500/50'
            }`}
          >
            <div className="flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                  isGasOutdated
                    ? 'bg-amber-500/20 border-amber-500/40'
                    : 'bg-emerald-500/20 border-emerald-500/40'
                }`}
              >
                {isGasOutdated ? (
                  <AlertCircle className="w-5 h-5 text-amber-400" />
                ) : (
                  <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-bold text-white">
                    Google Drive &amp; Sheet Aktif via Apps Script
                  </h3>
                  {isGasOutdated ? (
                    <span
                      data-testid="gas-outdated-badge"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40"
                    >
                      Perlu Update Skrip
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                      <Radio className="w-3 h-3 animate-pulse" />
                      Otomatis Realtime
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-200 mt-1.5 leading-relaxed">
                  Video bukti packing otomatis tersimpan ke Google Drive dan data
                  scan/packing/pickup/retur masuk ke Google Spreadsheet melalui
                  Google Apps Script.
                </p>

                {isGasOutdated && (
                  <div
                    data-testid="gas-upgrade-warning-box"
                    className="mt-2.5 p-3 rounded-xl bg-amber-500/15 border border-amber-500/40 space-y-1.5"
                  >
                    <p className="text-xs font-bold text-amber-200">
                      Skrip Google Apps Script Anda masih versi lama — kolom Product,
                      Ceklis Produk, tab Data Pickup, &amp; Data Retur belum aktif di
                      Spreadsheet.
                    </p>
                    <p className="text-[11px] text-amber-100/90 leading-relaxed">
                      Buka <strong>Kode Apps Script</strong> (versi{' '}
                      <span className="font-mono">{EXPECTED_GAS_SCHEMA_VERSION}</span>
                      ), salin kode terbaru, tempel di{' '}
                      <strong>Extensions &gt; Apps Script</strong> Google Sheet Anda, lalu
                      klik{' '}
                      <strong>
                        Deploy &gt; Manage deployments &gt; Edit &gt; New version
                      </strong>
                      .
                    </p>
                  </div>
                )}

                {gasConnectionState?.message && !isGasOutdated && (
                  <p
                    data-testid="gas-panel-test-message"
                    className={`text-xs font-semibold mt-2 ${
                      gasConnectionState.connected
                        ? 'text-emerald-300'
                        : 'text-amber-300'
                    }`}
                  >
                    {gasConnectionState.message}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {onTestGasConnection && (
                <button
                  type="button"
                  data-testid="gas-panel-test-btn"
                  onClick={() => void onTestGasConnection()}
                  disabled={gasConnectionState?.loading}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-bold transition-colors cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      gasConnectionState?.loading ? 'animate-spin' : ''
                    }`}
                  />
                  <span>
                    {gasConnectionState?.loading
                      ? 'Menguji Koneksi...'
                      : 'Tes Koneksi Drive & Sheet'}
                  </span>
                </button>
              )}
              {isGasOutdated && onOpenGasCode && (
                <button
                  type="button"
                  data-testid="gas-panel-open-code-btn"
                  onClick={onOpenGasCode}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold transition-colors cursor-pointer"
                >
                  <span>Buka Kode Apps Script</span>
                </button>
              )}
            </div>
          </div>
        );
      })()}

      {/* 1. Status Koneksi Aktif (jika sudah terhubung via OAuth) */}
      {isConnected && sheetInfo && (
        <div
          data-testid="google-sheet-connected-card"
          className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3.5"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                <FileSpreadsheet className="w-5 h-5 text-emerald-400" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-bold text-white truncate">
                    {sheetInfo.spreadsheetTitle || 'Google Sheet Terhubung'}
                  </h3>
                  {needsReauth ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                      Perlu masuk ulang
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      <Radio className="w-3 h-3 animate-pulse" />
                      Sync Realtime Aktif
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  {sheetInfo.lastSyncedAt
                    ? `Sinkron terakhir: ${sheetInfo.lastSyncedAt}`
                    : 'Menunggu sinkronisasi pertama'}
                </p>
                {sheetInfo.connectedByEmail && (
                  <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                    Akun Google: {sheetInfo.connectedByEmail}
                  </p>
                )}
              </div>
            </div>
          </div>

          {sheetInfo.syncError && (
            <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs">
              {sheetInfo.syncError}
            </div>
          )}

          {/* Tombol Aksi Cepat */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {sheetInfo.spreadsheetUrl && (
              <a
                href={sheetInfo.spreadsheetUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="open-connected-sheet-link"
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors"
              >
                <span>Buka Google Sheet</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            <button
              type="button"
              data-testid="google-sheet-sync-now-btn"
              onClick={requestManualSync}
              disabled={busyAction !== null || needsReauth}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-white text-xs font-semibold border border-slate-700 transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  busyAction === 'sync' ? 'animate-spin text-amber-400' : ''
                }`}
              />
              <span>Sinkronkan Sekarang</span>
            </button>
            <button
              type="button"
              data-testid="google-sheet-disconnect-btn"
              onClick={requestDisconnect}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-2 rounded-xl bg-slate-950 hover:bg-red-950/60 text-red-400 text-xs font-semibold border border-slate-800 hover:border-red-500/40 transition-colors cursor-pointer"
            >
              <Unlink className="w-3.5 h-3.5" />
              <span>Putuskan</span>
            </button>
          </div>
        </div>
      )}

      {/* 2 & 3. Koneksi Google Sheets Langsung (tampil langsung atau dalam Opsi Lanjutan jika Apps Script sudah aktif) */}
      {(() => {
        const oauthSheetsControls = (
          <>
            {/* 2. Akun Google (Official Sign in with Google) */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white">
                    1. Akun Google Sheets
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {hasGoogleToken
                      ? 'Akun Google siap membuat atau menyinkronkan Google Sheet Anda.'
                      : needsReauth
                        ? 'Sesi izin Google telah habis. Masuk kembali agar sinkronisasi realtime lanjut berjalan.'
                        : 'Masuk dengan akun Google pemilik spreadsheet untuk mengaktifkan sinkronisasi langsung.'}
                  </p>
                </div>
              </div>

              {hasGoogleToken && googleUser ? (
                <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-950 border border-slate-800">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white truncate">
                      {googleUser.displayName}
                    </div>
                    <div className="text-[11px] text-emerald-400 truncate">
                      {googleUser.email} • Izin Google Sheets aktif
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="google-signout-btn"
                    onClick={() => void handleGoogleSignOut()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Ganti akun</span>
                  </button>
                </div>
              ) : (
                <div className="pt-1">
                  <button
                    type="button"
                    data-testid="google-signin-btn"
                    onClick={() => void handleGoogleSignIn()}
                    disabled={signingIn}
                    className="gsi-material-button inline-flex items-center justify-center gap-3 min-h-[44px] px-4 py-2.5 rounded-xl bg-white hover:bg-slate-100 active:bg-slate-200 disabled:opacity-60 text-[#1f1f1f] border border-[#747775] shadow-sm font-medium text-sm transition-colors cursor-pointer"
                  >
                    <span className="w-5 h-5 shrink-0" aria-hidden="true">
                      <svg
                        version="1.1"
                        xmlns="http://www.w3.org/2000/svg"
                        viewBox="0 0 48 48"
                        className="w-5 h-5 block"
                      >
                        <path
                          fill="#EA4335"
                          d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                        />
                        <path
                          fill="#4285F4"
                          d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                        />
                        <path
                          fill="#34A853"
                          d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                        />
                        <path fill="none" d="M0 0h48v48H0z" />
                      </svg>
                    </span>
                    <span>
                      {signingIn ? 'Menghubungkan ke Google...' : 'Sign in with Google'}
                    </span>
                  </button>
                </div>
              )}
            </div>

            {/* 3. Pilih atau Buat Google Sheet */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-4">
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div>
                  <h3 className="text-sm font-bold text-white">
                    2. Pilih Google Sheet Tujuan
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Buat Google Sheet baru secara otomatis atau tempel link Google Sheet
                    milik Anda yang sudah ada untuk langsung sinkron 7 tab &amp; 9 kolom.
                  </p>
                </div>
                {!hasGoogleToken && (
                  <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/30 text-[11px] font-semibold text-amber-300">
                    Masuk Google di langkah 1 dulu
                  </span>
                )}
              </div>

              {/* Opsi A: Buat Baru */}
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5">
                <label
                  htmlFor="new-sheet-title-input"
                  className="block text-xs font-semibold text-slate-200"
                >
                  Opsi A — Buat Google Sheet Baru Otomatis
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="new-sheet-title-input"
                    type="text"
                    value={newSheetTitle}
                    onChange={(e) => setNewSheetTitle(e.target.value)}
                    placeholder="PackBukti - Data Gudang"
                    className="flex-1 min-w-0 w-full min-h-[42px] px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
                  />
                  <button
                    type="button"
                    data-testid="create-google-sheet-btn"
                    onClick={requestCreateSheet}
                    disabled={!hasGoogleToken || busyAction !== null}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-60 disabled:cursor-not-allowed text-slate-950 text-xs font-bold transition-colors cursor-pointer shrink-0"
                  >
                    {busyAction === 'create' ? (
                      <RefreshCw className="w-4 h-4 animate-spin" />
                    ) : (
                      <Plus className="w-4 h-4" />
                    )}
                    <span>Buat Sheet Baru</span>
                  </button>
                </div>
              </div>

              {/* Opsi B: Hubungkan yang Sudah Ada */}
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5">
                <label
                  htmlFor="existing-sheet-url-input"
                  className="block text-xs font-semibold text-slate-200"
                >
                  Opsi B — Tempel Link atau ID Google Sheet yang Sudah Ada
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="existing-sheet-url-input"
                    data-testid="existing-sheet-url-input"
                    type="text"
                    value={sheetUrlInput}
                    onChange={(e) => setSheetUrlInput(e.target.value)}
                    placeholder="https://docs.google.com/spreadsheets/d/..."
                    className="flex-1 min-w-0 w-full min-h-[42px] px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
                  />
                  <button
                    type="button"
                    data-testid="connect-google-sheet-btn"
                    onClick={requestConnectExistingSheet}
                    disabled={
                      !hasGoogleToken ||
                      !sheetUrlInput.trim() ||
                      busyAction !== null
                    }
                    className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-60 disabled:cursor-not-allowed text-slate-100 border border-slate-700 text-xs font-bold transition-colors cursor-pointer shrink-0"
                  >
                    {busyAction === 'connect' ? (
                      <RefreshCw className="w-4 h-4 animate-spin" />
                    ) : (
                      <Link2 className="w-4 h-4" />
                    )}
                    <span>Hubungkan Sheet</span>
                  </button>
                </div>
              </div>
            </div>
          </>
        );

        if (hasExternalGas) {
          return (
            <details
              data-testid="gas-oauth-advanced-details"
              className="bg-slate-900 border border-slate-800 rounded-2xl p-4"
            >
              <summary className="text-xs font-bold text-slate-300 cursor-pointer select-none">
                Opsi Lanjutan: Hubungkan Google Sheet Langsung via Google OAuth
              </summary>
              <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                Anda juga dapat menghubungkan Google Sheet secara langsung dengan
                login akun Google pemilik spreadsheet agar kolom Product, Ceklis
                Produk, Data Pickup, dan Data Retur ikut tersinkron langsung.
              </p>
              <div className="mt-3 space-y-3">{oauthSheetsControls}</div>
            </details>
          );
        }

        return oauthSheetsControls;
      })()}

      {/* 4. Daftar Tab yang Disinkronkan Realtime */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
          Tab yang Disinkronkan Otomatis (2 Arah Realtime)
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {ALL_SYNCED_SHEET_TABS.map((tabName) => (
            <div
              key={tabName}
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-medium text-slate-200 flex items-center gap-2"
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  (isConnected && !needsReauth) || hasExternalGas
                    ? 'bg-emerald-400'
                    : 'bg-slate-600'
                }`}
              />
              <span className="truncate">{tabName}</span>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-slate-400 leading-relaxed">
          Setiap rekaman packing, penyerahan/pickup, bukti retur, perubahan anggota,
          perangkat, dan status panduan langsung dikirim ke Google Sheet dalam hitungan detik.
          Perubahan yang Anda ketik langsung di Google Sheet juga otomatis ditarik
          ke seluruh perangkat PackBukti setiap 5 detik.
        </p>
      </div>

      {/* Dialog Konfirmasi Wajib Sebelum Mutasi Google Sheets */}
      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="google-sheet-confirm-dialog"
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div className="w-full max-w-md bg-slate-900 border-t sm:border border-slate-700 rounded-t-3xl sm:rounded-3xl p-5 space-y-4 shadow-2xl">
            <div className="space-y-2">
              <h4 className="text-base font-bold text-white">
                {pendingConfirm.title}
              </h4>
              <p className="text-xs text-slate-300 leading-relaxed">
                {pendingConfirm.description}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                data-testid="google-sheet-confirm-cancel"
                onClick={() => setPendingConfirm(null)}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                data-testid="google-sheet-confirm-proceed"
                onClick={() => void executeConfirmedAction()}
                className={`min-h-[42px] px-4 py-2 rounded-xl text-xs font-bold cursor-pointer ${
                  pendingConfirm.type === 'disconnect'
                    ? 'bg-red-600 hover:bg-red-500 text-white'
                    : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                }`}
              >
                {pendingConfirm.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
