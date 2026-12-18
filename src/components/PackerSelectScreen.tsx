// ============================================================================
// [AWAL BAGIAN YANG DIGANTI DI src/components/PackerSelectScreen.tsx]
// Penyederhanaan Layar Login (Portrait Satu Kolom):
// 1. YANG DIHAPUS:
//    - Paragraf petunjuk di bawah judul ("Pilih nama Anda dari daftar aktif lalu masukkan PIN 6 digit...")
//    - Tombol "Segarkan Daftar" di sebelah label "1. PILIH NAMA ANDA"
//    - Kotak "Keamanan Sesi Gudang" ("PIN 6 digit diverifikasi di sisi server...") di bagian bawah
// 2. YANG TETAP ADA:
//    - Logo "PB", teks "PACKBUKTI · STASIUN GUDANG", judul "Siapa yang packing hari ini?"
//    - Label "1. PILIH NAMA ANDA" dengan dropdown
//    - Label "2. PIN 6 DIGIT" dengan kolom PIN dan penghitung digit ("0/6 digit")
//    - Tombol "MASUK"
// 3. PERILAKU PEMUATAN DAFTAR NAMA OTOMATIS:
//    - Dimuat otomatis saat aplikasi dibuka, setiap kali layar login tampil (termasuk setelah keluar),
//      saat dropdown ditekan (di latar belakang tanpa menutup dropdown), dan setiap 5 menit selama
//      layar login terbuka.
//    - Jika daftar gagal dimuat (atau internet mati), tampil pesan singkat dengan tombol "Coba lagi"
//      di bawah dropdown. Pesan dan tombol ini HANYA muncul saat gagal, dan hilang setelah berhasil.
// ============================================================================

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  UserCheck,
  UserPlus,
  User,
  ArrowRight,
  AlertCircle,
  RefreshCw,
  ShieldAlert,
  KeyRound,
  AlertTriangle,
  Sun,
  Moon,
} from 'lucide-react';
import { getConfiguredScriptUrl } from '../config';
import { lockScreenOrientation } from '../utils/hardware';
import { unlockAudioContext } from '../utils/sound';
import { ThemeMode } from '../utils/theme';
import { validateSelfRegistrationInput } from '../utils/registration';

export interface PinLoginResult {
  success: boolean;
  status: 'ok' | 'invalid_pin' | 'locked' | 'error';
  remainingAttempts?: number;
  lockedUntil?: number;
  message?: string;
}

interface PackerSelectScreenProps {
  packerNames: string[];
  isLoadingPackers: boolean;
  onRefreshPackers: () => Promise<boolean | void>;
  onVerifyPinLogin: (nama: string, pin: string) => Promise<PinLoginResult>;
  onRegisterPacker?: (
    nama: string,
    pin: string,
    confirmPin: string
  ) => Promise<PinLoginResult>;
  configuredScriptUrl?: string;
  theme?: ThemeMode;
  onToggleTheme?: () => void;
}

export const PackerSelectScreen: React.FC<PackerSelectScreenProps> = ({
  packerNames,
  isLoadingPackers,
  onRefreshPackers,
  onVerifyPinLogin,
  onRegisterPacker,
  configuredScriptUrl,
  theme = 'dark',
  onToggleTheme,
}) => {
  const effectiveScriptUrl =
    configuredScriptUrl !== undefined
      ? configuredScriptUrl
      : getConfiguredScriptUrl();
  const isAppConfigured = Boolean(
    effectiveScriptUrl && effectiveScriptUrl.trim()
  );

  const sortedActivePackers = [...packerNames].sort((a, b) =>
    a.localeCompare(b, 'id')
  );

  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [selectedPacker, setSelectedPacker] = useState<string>(
    sortedActivePackers[0] || ''
  );
  const [pin, setPin] = useState<string>('');
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [regNama, setRegNama] = useState<string>('');
  const [regPin, setRegPin] = useState<string>('');
  const [regConfirmPin, setRegConfirmPin] = useState<string>('');
  const [isRegistering, setIsRegistering] = useState<boolean>(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [hasListLoadError, setHasListLoadError] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [remainingAttempts, setRemainingAttempts] = useState<number | null>(
    null
  );
  const [lockedUntilMs, setLockedUntilMs] = useState<number | null>(null);
  const [lockCountdownSec, setLockCountdownSec] = useState<number>(0);

  const pinInputRef = useRef<HTMLInputElement | null>(null);
  const regNameInputRef = useRef<HTMLInputElement | null>(null);
  const lastDropdownRefreshMsRef = useRef<number>(0);

  /**
   * Muat daftar nama dari server dan perbarui status gagal/berhasil di bawah dropdown
   */
  const loadPackerListSilently = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOnline(false);
      setHasListLoadError(true);
      return;
    }
    try {
      const result = await onRefreshPackers();
      if (result === false) {
        setHasListLoadError(true);
      } else {
        setIsOnline(true);
        setHasListLoadError(false);
      }
    } catch {
      setHasListLoadError(true);
    }
  }, [onRefreshPackers]);

  // Kunci orientasi portrait + muat daftar nama setiap kali layar login tampil + setiap 5 menit
  useEffect(() => {
    void lockScreenOrientation('portrait');
    void loadPackerListSilently();

    const intervalId = window.setInterval(() => {
      void loadPackerListSilently();
    }, 5 * 60 * 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [loadPackerListSilently]);

  // Pastikan pilihan dropdown tetap valid ketika daftar nama diperbarui
  useEffect(() => {
    if (sortedActivePackers.length === 0) return;
    if (!selectedPacker || !sortedActivePackers.includes(selectedPacker)) {
      setSelectedPacker(sortedActivePackers[0]);
    }
  }, [sortedActivePackers, selectedPacker]);

  // Pantau status koneksi internet: saat offline tampilkan gagal muat, saat online otomatis muat ulang
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      setErrorMessage(null);
      void loadPackerListSilently();
    };
    const handleOffline = () => {
      setIsOnline(false);
      setHasListLoadError(true);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [loadPackerListSilently]);

  // Saat dropdown ditekan, perbarui daftar nama di latar belakang tanpa menutup dropdown
  const handleDropdownInteract = useCallback(() => {
    const now = Date.now();
    if (now - lastDropdownRefreshMsRef.current < 1500) return;
    lastDropdownRefreshMsRef.current = now;
    void loadPackerListSilently();
  }, [loadPackerListSilently]);

  const handleRetryLoadList = useCallback(async () => {
    setIsOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);
    setErrorMessage(null);
    await loadPackerListSilently();
  }, [loadPackerListSilently]);

  useEffect(() => {
    if (!lockedUntilMs) {
      setLockCountdownSec(0);
      return;
    }
    const updateTimer = () => {
      const diff = Math.max(0, Math.ceil((lockedUntilMs - Date.now()) / 1000));
      setLockCountdownSec(diff);
      if (diff <= 0) {
        setLockedUntilMs(null);
        setErrorMessage(null);
        setRemainingAttempts(5);
      }
    };
    updateTimer();
    const id = window.setInterval(updateTimer, 1000);
    return () => window.clearInterval(id);
  }, [lockedUntilMs]);

  /**
   * Pastikan kolom PIN selalu digulirkan ke area yang terlihat saat difokus
   * atau saat ukuran visualViewport berubah akibat munculnya keypad angka.
   */
  const scrollPinInputIntoVisibleArea = useCallback(() => {
    const el = pinInputRef.current;
    if (!el) return;
    window.setTimeout(() => {
      try {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        el.scrollIntoView();
      }
    }, 120);
  }, []);

  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;
    const handleViewportResize = () => {
      if (document.activeElement === pinInputRef.current) {
        scrollPinInputIntoVisibleArea();
      }
    };
    vv.addEventListener('resize', handleViewportResize);
    return () => {
      vv.removeEventListener('resize', handleViewportResize);
    };
  }, [scrollPinInputIntoVisibleArea]);

  const handlePinChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 6);
    setPin(digitsOnly);
    if (errorMessage && !lockedUntilMs) {
      setErrorMessage(null);
    }
  };

  const handlePackerChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedPacker(e.target.value);
    setPin('');
    setErrorMessage(null);
    setRemainingAttempts(null);
    setLockedUntilMs(null);
    setTimeout(() => {
      pinInputRef.current?.focus();
    }, 50);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    unlockAudioContext();

    if (!isAppConfigured) {
      setErrorMessage('Aplikasi belum dikonfigurasi, hubungi admin');
      return;
    }

    if (!navigator.onLine) {
      setIsOnline(false);
      setHasListLoadError(true);
      setErrorMessage('Butuh internet untuk masuk');
      return;
    }

    const cleanName = selectedPacker.trim();
    if (!cleanName || pin.length !== 6) return;
    if (lockedUntilMs && lockedUntilMs > Date.now()) return;

    setIsVerifying(true);
    setErrorMessage(null);

    try {
      const result = await onVerifyPinLogin(cleanName, pin);
      if (!result.success) {
        setPin('');
        if (result.status === 'locked') {
          setLockedUntilMs(result.lockedUntil || Date.now() + 15 * 60 * 1000);
          setRemainingAttempts(0);
          setErrorMessage(
            result.message ||
              'Akun terkunci sementara, coba lagi nanti atau hubungi admin'
          );
        } else if (result.status === 'invalid_pin') {
          if (typeof result.remainingAttempts === 'number') {
            setRemainingAttempts(result.remainingAttempts);
          }
          setErrorMessage(
            result.message ||
              `PIN salah. Sisa percobaan: ${result.remainingAttempts ?? 4} kali.`
          );
        } else {
          setErrorMessage(
            result.message || 'Gagal memverifikasi PIN. Coba lagi.'
          );
        }
        setTimeout(() => {
          pinInputRef.current?.focus();
        }, 50);
      }
    } catch {
      setPin('');
      setErrorMessage('Butuh internet untuk masuk');
    } finally {
      setIsVerifying(false);
    }
  };

  const handleSwitchMode = (mode: 'login' | 'register') => {
    setAuthMode(mode);
    setErrorMessage(null);
    setRegisterError(null);
    if (mode === 'register') {
      setTimeout(() => {
        regNameInputRef.current?.focus();
      }, 50);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    unlockAudioContext();

    if (!onRegisterPacker) return;

    if (!isAppConfigured) {
      setRegisterError('Aplikasi belum dikonfigurasi, hubungi admin');
      return;
    }

    if (!navigator.onLine) {
      setIsOnline(false);
      setRegisterError('Butuh internet untuk mendaftar');
      return;
    }

    const validation = validateSelfRegistrationInput({
      nama: regNama,
      pin: regPin,
      confirmPin: regConfirmPin,
      existingNames: packerNames,
    });
    if (!validation.valid) {
      setRegisterError(validation.error || 'Periksa kembali nama dan PIN Anda.');
      return;
    }

    setIsRegistering(true);
    setRegisterError(null);

    try {
      const result = await onRegisterPacker(
        validation.cleanedName,
        validation.cleanedPin,
        regConfirmPin.trim()
      );
      if (!result.success) {
        setRegisterError(
          result.message || 'Gagal mendaftar. Coba lagi.'
        );
      }
    } catch {
      setRegisterError('Butuh internet untuk mendaftar');
    } finally {
      setIsRegistering(false);
    }
  };

  const isLocked = Boolean(lockedUntilMs && lockCountdownSec > 0);
  const showLoadErrorBelowDropdown = hasListLoadError || !isOnline;
  const canSubmit =
    isAppConfigured &&
    Boolean(selectedPacker.trim()) &&
    pin.length === 6 &&
    !isVerifying &&
    !isLocked &&
    isOnline;
  const canSubmitRegister =
    Boolean(onRegisterPacker) &&
    isAppConfigured &&
    regNama.trim().length > 0 &&
    regPin.length === 6 &&
    regConfirmPin.length === 6 &&
    !isRegistering &&
    isOnline;

  return (
    <div
      data-testid="packer-login-screen"
      className="min-h-screen w-full overflow-y-auto bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100 flex flex-col items-center justify-center px-4 py-6 relative selection:bg-orange-500 selection:text-white"
    >
      {onToggleTheme && (
        <button
          type="button"
          data-testid="login-theme-toggle-btn"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Ganti ke Mode Terang' : 'Ganti ke Mode Gelap'}
          className="fixed top-4 right-4 w-10 h-10 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center justify-center shadow-sm transition-colors cursor-pointer"
        >
          {theme === 'dark' ? (
            <Sun className="w-4 h-4 text-orange-500" />
          ) : (
            <Moon className="w-4 h-4 text-neutral-600" />
          )}
        </button>
      )}

      {/* Kartu Login Satu Kolom Portrait */}
      <div
        data-testid="packer-login-card"
        className="w-full max-w-[440px] bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-6 shadow-xl flex flex-col gap-5"
      >
        {/* 1. Header: Logo "PB", Teks "PACKBUKTI · STASIUN GUDANG", & Judul "Siapa yang packing hari ini?" */}
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-orange-500 flex items-center justify-center text-white font-black text-base shadow-sm shrink-0">
            PB
          </div>
          <div className="min-w-0">
            <span className="text-[11px] font-bold uppercase tracking-widest text-orange-600 dark:text-orange-400 block">
              PACKBUKTI · STASIUN GUDANG
            </span>
            <h1 className="text-lg sm:text-xl font-extrabold text-neutral-900 dark:text-white tracking-tight leading-snug">
              {authMode === 'register'
                ? 'Daftar akun packer baru'
                : 'Siapa yang packing hari ini?'}
            </h1>
          </div>
        </div>

        {/* Pengalih Mode Masuk / Daftar Baru */}
        {onRegisterPacker && (
          <div
            role="tablist"
            aria-label="Mode akses"
            className="grid grid-cols-2 p-1 rounded-xl bg-neutral-100 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 gap-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'login'}
              data-testid="auth-mode-login-btn"
              onClick={() => handleSwitchMode('login')}
              className={`h-9 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                authMode === 'login'
                  ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-sm'
                  : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
              }`}
            >
              <UserCheck className="w-3.5 h-3.5" />
              <span>Masuk</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'register'}
              data-testid="auth-mode-register-btn"
              onClick={() => handleSwitchMode('register')}
              className={`h-9 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                authMode === 'register'
                  ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-sm'
                  : 'text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Daftar Baru</span>
            </button>
          </div>
        )}

        {/* Peringatan Konfigurasi (hanya jika URL belum diatur) */}
        {!isAppConfigured && (
          <div
            data-testid="unconfigured-app-banner"
            className="bg-red-50 dark:bg-red-950/70 border border-red-300 dark:border-red-500/60 rounded-xl p-3"
          >
            <div className="flex items-center gap-2 text-red-700 dark:text-red-200 text-xs font-bold">
              <AlertTriangle className="w-4 h-4 text-red-500 dark:text-red-400 shrink-0" />
              <span>Aplikasi belum dikonfigurasi, hubungi admin</span>
            </div>
          </div>
        )}

        {/* 2. Form Satu Kolom dari Atas ke Bawah */}
        {authMode === 'login' ? (
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {/* A. Label "1. PILIH NAMA ANDA" dengan Dropdown */}
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="packer-dropdown-select"
              className="text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-300"
            >
              1. PILIH NAMA ANDA
            </label>

            <select
              id="packer-dropdown-select"
              data-testid="packer-dropdown-select"
              value={selectedPacker}
              onChange={handlePackerChange}
              onMouseDown={handleDropdownInteract}
              onTouchStart={handleDropdownInteract}
              onFocus={handleDropdownInteract}
              disabled={isVerifying || !isAppConfigured}
              className="w-full h-12 bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 disabled:opacity-50 rounded-xl px-3.5 text-sm font-semibold text-neutral-900 dark:text-white focus:outline-none transition-colors"
            >
              {sortedActivePackers.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>

            {/* Pesan gagal muat & tombol "Coba lagi" di bawah dropdown (HANYA muncul saat gagal / internet mati) */}
            {showLoadErrorBelowDropdown && (
              <div
                data-testid="packer-list-load-error"
                className="mt-1 bg-red-50 dark:bg-red-950/70 border border-red-300 dark:border-red-500/50 rounded-xl px-3 py-2 flex items-center justify-between gap-2"
              >
                <span className="text-xs font-semibold text-red-700 dark:text-red-200">
                  Gagal memuat daftar nama.
                </span>
                <button
                  type="button"
                  data-testid="retry-load-packers-btn"
                  onClick={handleRetryLoadList}
                  disabled={isLoadingPackers}
                  className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-60 text-white font-bold text-xs inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${
                      isLoadingPackers ? 'animate-spin' : ''
                    }`}
                  />
                  <span>Coba lagi</span>
                </button>
              </div>
            )}
          </div>

          {/* B. Label "2. PIN 6 DIGIT" dengan Kolom PIN + Penghitung Digit */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="packer-pin-input"
                className="text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-300"
              >
                2. PIN 6 DIGIT
              </label>
              <span
                data-testid="pin-digit-counter"
                className="text-xs font-mono text-neutral-500 dark:text-neutral-400"
              >
                {pin.length}/6 digit
              </span>
            </div>

            <div className="relative">
              <KeyRound className="w-4 h-4 text-orange-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={pinInputRef}
                id="packer-pin-input"
                data-testid="packer-pin-input"
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                autoComplete="off"
                value={pin}
                onChange={handlePinChange}
                onFocus={scrollPinInputIntoVisibleArea}
                disabled={isVerifying || isLocked || !isAppConfigured}
                placeholder="••••••"
                className="w-full h-12 bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 disabled:opacity-50 rounded-xl pl-10 pr-4 text-center text-lg tracking-[0.4em] font-mono font-bold text-neutral-900 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none transition-colors"
              />
            </div>
          </div>

          {/* Pesan Error PIN Salah / Terkunci */}
          {errorMessage && (
            <div
              data-testid="pin-error-alert"
              className={`rounded-xl p-3 border text-xs font-semibold flex items-start gap-2.5 ${
                isLocked
                  ? 'bg-red-50 dark:bg-red-950/80 border-red-300 dark:border-red-500/60 text-red-700 dark:text-red-200'
                  : 'bg-orange-50 dark:bg-orange-950/60 border-orange-300 dark:border-orange-500/50 text-orange-800 dark:text-orange-200'
              }`}
            >
              {isLocked ? (
                <ShieldAlert className="w-4 h-4 text-red-500 dark:text-red-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-orange-500 shrink-0 mt-0.5" />
              )}
              <div className="flex-1 space-y-0.5">
                <p data-testid="pin-error-message">{errorMessage}</p>
                {remainingAttempts !== null &&
                  remainingAttempts > 0 &&
                  !isLocked && (
                    <p
                      data-testid="pin-remaining-attempts"
                      className="text-[11px] text-orange-700 dark:text-orange-300"
                    >
                      Sisa percobaan sebelum terkunci: {remainingAttempts} kali
                    </p>
                  )}
                {isLocked && (
                  <p
                    data-testid="pin-lock-countdown"
                    className="text-[11px] font-mono text-red-600 dark:text-red-300"
                  >
                    Terkunci sementara ({Math.floor(lockCountdownSec / 60)}m{' '}
                    {lockCountdownSec % 60}d tersisa)
                  </p>
                )}
              </div>
            </div>
          )}

          {/* C. Tombol "MASUK" */}
          <button
            type="submit"
            data-testid="login-submit-btn"
            disabled={!canSubmit}
            className="w-full h-12 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:bg-neutral-200 dark:disabled:bg-neutral-800 disabled:text-neutral-400 dark:disabled:text-neutral-500 disabled:cursor-not-allowed active:scale-[0.99] text-white font-bold text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer"
          >
            {isVerifying ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Memverifikasi PIN...</span>
              </>
            ) : (
              <>
                <UserCheck className="w-4 h-4" />
                <span>MASUK</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>
        ) : (
        <form
          onSubmit={handleRegisterSubmit}
          data-testid="packer-register-form"
          className="flex flex-col gap-4"
        >
          {/* 1. Nama Anggota Baru */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="register-name-input"
                className="text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-300"
              >
                1. NAMA ANDA
              </label>
              <span className="text-xs font-mono text-neutral-500 dark:text-neutral-400">
                {regNama.trim().length}/30
              </span>
            </div>
            <div className="relative">
              <User className="w-4 h-4 text-orange-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={regNameInputRef}
                id="register-name-input"
                data-testid="register-name-input"
                type="text"
                maxLength={30}
                autoComplete="name"
                value={regNama}
                onChange={(e) => {
                  setRegNama(e.target.value);
                  if (registerError) setRegisterError(null);
                }}
                disabled={isRegistering || !isAppConfigured}
                placeholder="Contoh: Budi Santoso"
                className="w-full h-12 bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 disabled:opacity-50 rounded-xl pl-10 pr-4 text-sm font-semibold text-neutral-900 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none transition-colors"
              />
            </div>
          </div>

          {/* 2. Buat PIN 6 Digit */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="register-pin-input"
                className="text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-300"
              >
                2. BUAT PIN 6 DIGIT
              </label>
              <span
                data-testid="register-pin-counter"
                className="text-xs font-mono text-neutral-500 dark:text-neutral-400"
              >
                {regPin.length}/6 digit
              </span>
            </div>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-orange-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="register-pin-input"
                data-testid="register-pin-input"
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                autoComplete="new-password"
                value={regPin}
                onChange={(e) => {
                  setRegPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                  if (registerError) setRegisterError(null);
                }}
                disabled={isRegistering || !isAppConfigured}
                placeholder="••••••"
                className="w-full h-12 bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 disabled:opacity-50 rounded-xl pl-10 pr-4 text-center text-lg tracking-[0.4em] font-mono font-bold text-neutral-900 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none transition-colors"
              />
            </div>
            <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
              6 digit angka, tidak sama semua (000000) atau berurutan (123456).
            </p>
          </div>

          {/* 3. Konfirmasi PIN 6 Digit */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="register-confirm-pin-input"
                className="text-xs font-bold uppercase tracking-wider text-neutral-600 dark:text-neutral-300"
              >
                3. KONFIRMASI PIN 6 DIGIT
              </label>
              <span
                data-testid="register-confirm-pin-counter"
                className="text-xs font-mono text-neutral-500 dark:text-neutral-400"
              >
                {regConfirmPin.length}/6 digit
              </span>
            </div>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-orange-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="register-confirm-pin-input"
                data-testid="register-confirm-pin-input"
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                autoComplete="new-password"
                value={regConfirmPin}
                onChange={(e) => {
                  setRegConfirmPin(
                    e.target.value.replace(/\D/g, '').slice(0, 6)
                  );
                  if (registerError) setRegisterError(null);
                }}
                disabled={isRegistering || !isAppConfigured}
                placeholder="••••••"
                className="w-full h-12 bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-700 focus:border-orange-500 disabled:opacity-50 rounded-xl pl-10 pr-4 text-center text-lg tracking-[0.4em] font-mono font-bold text-neutral-900 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none transition-colors"
              />
            </div>
          </div>

          {/* Pesan Error Pendaftaran */}
          {registerError && (
            <div
              data-testid="register-error-alert"
              className="rounded-xl p-3 border text-xs font-semibold flex items-start gap-2.5 bg-orange-50 dark:bg-orange-950/60 border-orange-300 dark:border-orange-500/50 text-orange-800 dark:text-orange-200"
            >
              <AlertCircle className="w-4 h-4 text-orange-500 shrink-0 mt-0.5" />
              <p data-testid="register-error-message" className="flex-1">
                {registerError}
              </p>
            </div>
          )}

          {/* Tombol Daftar & Masuk */}
          <button
            type="submit"
            data-testid="register-submit-btn"
            disabled={!canSubmitRegister}
            className="w-full h-12 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:bg-neutral-200 dark:disabled:bg-neutral-800 disabled:text-neutral-400 dark:disabled:text-neutral-500 disabled:cursor-not-allowed active:scale-[0.99] text-white font-bold text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer"
          >
            {isRegistering ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Mendaftarkan Akun...</span>
              </>
            ) : (
              <>
                <UserPlus className="w-4 h-4" />
                <span>DAFTAR &amp; MASUK</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>
        )}
      </div>
    </div>
  );
};
