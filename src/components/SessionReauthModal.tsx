import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Eye, EyeOff, KeyRound, Loader2, LogOut, ShieldCheck, X } from 'lucide-react';
import type { PinLoginResult } from './PackerSelectScreen';

interface SessionReauthModalProps {
  visible: boolean;
  packerName: string;
  packerNames?: string[];
  reasonMessage?: string;
  allowAccountSwitch?: boolean;
  onVerifyPin: (nama: string, pin: string) => Promise<PinLoginResult>;
  onSuccess: () => void;
  onCancel: () => void;
  onSwitchAccount?: () => void;
}

export const SessionReauthModal: React.FC<SessionReauthModalProps> = ({
  visible,
  packerName,
  packerNames = [],
  reasonMessage,
  allowAccountSwitch = true,
  onVerifyPin,
  onSuccess,
  onCancel,
  onSwitchAccount,
}) => {
  const [selectedName, setSelectedName] = useState(packerName);
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const pinRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (visible) {
      setSelectedName(packerName || packerNames[0] || '');
      setPin('');
      setShowPin(false);
      setErrorMsg(null);
      window.setTimeout(() => {
        pinRef.current?.focus();
      }, 60);
    }
  }, [visible, packerName, packerNames]);

  if (!visible) return null;

  const accountOptions = Array.from(
    new Set([packerName, ...packerNames].map((n) => n.trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b, 'id'));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const cleanName = selectedName.trim() || packerName.trim();
    if (!cleanName) {
      setErrorMsg('Pilih nama packer terlebih dahulu.');
      return;
    }
    if (pin.length !== 6) {
      setErrorMsg('Masukkan 6 digit PIN Anda.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      const result = await onVerifyPin(cleanName, pin);
      if (result.success) {
        setPin('');
        onSuccess();
      } else {
        setErrorMsg(result.message || 'PIN salah. Silakan coba lagi.');
        setPin('');
        pinRef.current?.focus();
      }
    } catch {
      setErrorMsg('Gagal menghubungi server. Periksa koneksi internet.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      data-testid="session-reauth-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="session-reauth-title"
      className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
    >
      <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl overflow-hidden">
        <div className="px-5 pt-4 pb-3 border-b border-neutral-100 dark:border-neutral-800 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-500 shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="session-reauth-title"
                className="text-sm font-black text-neutral-900 dark:text-white leading-tight"
              >
                Konfirmasi Sesi Login
              </h2>
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5 leading-snug">
                Foto &amp; video Anda tetap aman di layar ini
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="session-reauth-close-btn"
            aria-label="Tutup dialog konfirmasi sesi"
            onClick={onCancel}
            disabled={isSubmitting}
            className="w-8 h-8 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-500 flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/25 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
            {reasonMessage ||
              'Sesi login perlu diperbarui setelah pembaruan server atau masa aktif habis. Masukkan PIN 6 digit untuk melanjutkan.'}
          </div>

          {accountOptions.length > 1 ? (
            <div className="space-y-1.5">
              <label
                htmlFor="session-reauth-name"
                className="block text-[11px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400"
              >
                Akun Aktif
              </label>
              <select
                id="session-reauth-name"
                value={selectedName}
                onChange={(e) => {
                  setSelectedName(e.target.value);
                  setErrorMsg(null);
                }}
                disabled={isSubmitting}
                className="w-full h-11 px-3 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950 text-sm font-bold text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-orange-500"
              >
                {accountOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 text-xs">
              <span className="text-neutral-500 dark:text-neutral-400">Akun</span>
              <span className="font-bold text-neutral-900 dark:text-white">
                {selectedName || packerName}
              </span>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="session-reauth-pin"
                className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 flex items-center gap-1.5"
              >
                <KeyRound className="w-3.5 h-3.5 text-orange-500" />
                <span>PIN 6 Digit</span>
              </label>
              <span className="text-[11px] font-mono font-semibold text-neutral-400">
                {pin.length}/6 digit
              </span>
            </div>
            <div className="relative">
              <input
                ref={pinRef}
                id="session-reauth-pin"
                name="packbukti-reauth-pin"
                data-testid="session-reauth-pin-input"
                type={showPin ? 'text' : 'password'}
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                autoComplete="new-password"
                spellCheck={false}
                value={pin}
                disabled={isSubmitting}
                onChange={(e) => {
                  setPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                  setErrorMsg(null);
                }}
                placeholder="••••••"
                className="w-full h-12 pl-11 pr-11 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950 text-center font-mono text-xl tracking-[0.5em] font-black text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
              <button
                type="button"
                data-testid="session-reauth-toggle-pin-btn"
                onClick={() => {
                  setShowPin((prev) => !prev);
                  pinRef.current?.focus();
                }}
                disabled={isSubmitting}
                aria-label={showPin ? 'Sembunyikan PIN' : 'Lihat PIN'}
                title={showPin ? 'Sembunyikan PIN' : 'Lihat PIN'}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg text-neutral-500 dark:text-neutral-400 hover:text-orange-600 dark:hover:text-orange-400 hover:bg-neutral-200/70 dark:hover:bg-neutral-800/80 disabled:opacity-40 flex items-center justify-center transition-colors cursor-pointer"
              >
                {showPin ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div
              data-testid="session-reauth-error"
              role="alert"
              className="rounded-xl bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-300 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="space-y-2 pt-1">
            <button
              type="submit"
              data-testid="session-reauth-submit-btn"
              disabled={isSubmitting || pin.length !== 6}
              className="w-full h-11 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Memverifikasi...</span>
                </>
              ) : (
                <span>Konfirmasi &amp; Lanjutkan</span>
              )}
            </button>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                data-testid="session-reauth-cancel-btn"
                onClick={onCancel}
                disabled={isSubmitting}
                className="flex-1 h-9 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-bold text-neutral-600 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 cursor-pointer disabled:opacity-40"
              >
                Nanti Saja
              </button>
              {allowAccountSwitch && onSwitchAccount && (
                <button
                  type="button"
                  data-testid="session-reauth-logout-btn"
                  onClick={onSwitchAccount}
                  disabled={isSubmitting}
                  className="h-9 px-3 rounded-xl border border-neutral-200 dark:border-neutral-700 text-xs font-bold text-neutral-500 dark:text-neutral-400 hover:text-red-600 dark:hover:text-red-400 hover:border-red-300 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Keluar</span>
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
