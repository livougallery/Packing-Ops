import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Loader2,
  LogOut,
  Moon,
  Settings,
  Sun,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  PackerRole,
  getAvatarInitials,
  getConsistentAvatarColor,
} from '../utils/packingLogic';
import { ThemeMode } from '../utils/theme';

export type RealtimeConnectionStatus = 'online' | 'offline';

interface AppHeaderProps {
  packerName: string;
  packerRole: PackerRole;
  profilePhotoUrl?: string;
  isAdmin: boolean;
  pageTitle?: string;
  hideBrandOnDesktop?: boolean;
  connectionStatus?: RealtimeConnectionStatus;
  pendingSyncCount?: number;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenSettings?: () => void;
  onLogout: () => void;
  onUploadProfilePhoto: (
    imageDataUrl: string
  ) => Promise<{ ok: boolean; error?: string }>;
  onBeforeOpenPhotoPicker?: () => Promise<void> | void;
  onAfterClosePhotoPicker?: () => Promise<void> | void;
}

/**
 * Mengubah gambar pilihan pengguna menjadi JPEG persegi 256x256 piksel (<= ~100 KB)
 * dengan crop tengah (center-square) agar tampil rapi pada avatar lingkaran.
 */
async function resizeImageFileToSquareJpeg256(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Gagal membaca file gambar.'));
      el.src = objectUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Browser tidak mendukung pemrosesan gambar.');
    }

    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    const minSide = Math.min(srcW, srcH);
    const sx = Math.max(0, Math.floor((srcW - minSide) / 2));
    const sy = Math.max(0, Math.floor((srcH - minSide) / 2));

    ctx.fillStyle = '#171717';
    ctx.fillRect(0, 0, 256, 256);
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, 256, 256);

    const qualities = [0.82, 0.72, 0.6, 0.48, 0.36];
    let bestDataUrl = canvas.toDataURL('image/jpeg', 0.82);

    for (const q of qualities) {
      const candidate = canvas.toDataURL('image/jpeg', q);
      bestDataUrl = candidate;
      const base64Len = candidate.length - 'data:image/jpeg;base64,'.length;
      const approxBytes = Math.floor((base64Len * 3) / 4);
      if (approxBytes <= 100 * 1024) {
        return candidate;
      }
    }

    return bestDataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export const AppHeader: React.FC<AppHeaderProps> = ({
  packerName,
  packerRole,
  profilePhotoUrl = '',
  isAdmin,
  pageTitle,
  hideBrandOnDesktop = false,
  connectionStatus = 'online',
  pendingSyncCount = 0,
  theme,
  onToggleTheme,
  onOpenSettings,
  onLogout,
  onUploadProfilePhoto,
  onBeforeOpenPhotoPicker,
  onAfterClosePhotoPicker,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [photoErrorMessage, setPhotoErrorMessage] = useState<string | null>(
    null
  );
  const [photoLoadFailed, setPhotoLoadFailed] = useState(false);

  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const awaitingPickerReturnRef = useRef(false);

  useEffect(() => {
    setPhotoLoadFailed(false);
  }, [profilePhotoUrl]);

  // Tutup popover bila klik / sentuh di luar menu
  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (ev: MouseEvent | TouchEvent) => {
      const target = ev.target as Node | null;
      if (
        menuContainerRef.current &&
        target &&
        !menuContainerRef.current.contains(target)
      ) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  // Pulihkan kamera saat pengguna membatalkan file picker
  useEffect(() => {
    const handleWindowFocus = () => {
      if (!awaitingPickerReturnRef.current) return;
      window.setTimeout(() => {
        if (awaitingPickerReturnRef.current) {
          awaitingPickerReturnRef.current = false;
          void onAfterClosePhotoPicker?.();
        }
      }, 450);
    };
    window.addEventListener('focus', handleWindowFocus);
    return () => window.removeEventListener('focus', handleWindowFocus);
  }, [onAfterClosePhotoPicker]);

  const initials = getAvatarInitials(packerName);
  const avatarColor = getConsistentAvatarColor(packerName);
  const showImage = Boolean(profilePhotoUrl && !photoLoadFailed);

  const handleTriggerPhotoPicker = async () => {
    setMenuOpen(false);
    setPhotoErrorMessage(null);
    awaitingPickerReturnRef.current = true;
    try {
      await onBeforeOpenPhotoPicker?.();
    } catch {
      // tetap lanjut membuka pemilih foto
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    awaitingPickerReturnRef.current = false;
    const file = e.target.files?.[0];
    e.target.value = '';

    if (!file) {
      await onAfterClosePhotoPicker?.();
      return;
    }

    setIsUploadingPhoto(true);
    setPhotoErrorMessage(null);

    try {
      const jpegDataUrl = await resizeImageFileToSquareJpeg256(file);
      const result = await onUploadProfilePhoto(jpegDataUrl);
      if (!result.ok) {
        setPhotoErrorMessage(
          result.error ||
            'Gagal mengunggah foto profil. Foto lama tetap digunakan.'
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Gagal memproses foto profil. Silakan coba lagi.';
      setPhotoErrorMessage(msg);
    } finally {
      setIsUploadingPhoto(false);
      await onAfterClosePhotoPicker?.();
    }
  };

  const isOnline = connectionStatus === 'online';

  return (
    <div className="relative z-40 shrink-0">
      <header
        data-testid="app-top-header"
        className="w-full min-h-14 pt-[env(safe-area-inset-top,0px)] pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))] lg:px-6 flex items-center justify-between gap-3 bg-white/95 dark:bg-neutral-900/95 backdrop-blur border-b border-neutral-200 dark:border-neutral-800"
      >
        {/* Sisi Kiri: Brand pada mobile, atau judul halaman pada desktop (saat sidebar menampilkan brand) */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`flex items-center gap-2 min-w-0 ${
              hideBrandOnDesktop ? 'lg:hidden' : ''
            }`}
          >
            <div className="w-8 h-8 rounded-lg bg-orange-500 flex items-center justify-center shadow-sm shrink-0">
              <span className="text-white font-black text-xs tracking-tighter">
                PB
              </span>
            </div>
            <span className="text-[15px] font-extrabold tracking-tight text-neutral-900 dark:text-white truncate">
              PackBukti
            </span>
          </div>

          {hideBrandOnDesktop && pageTitle && (
            <h1 className="hidden lg:block text-base font-bold tracking-tight text-neutral-900 dark:text-white truncate">
              {pageTitle}
            </h1>
          )}
        </div>

        {/* Sisi Kanan: Indikator Online/Offline + Avatar Pengguna */}
        <div className="flex items-center gap-2.5 shrink-0">
          {/* Indikator status koneksi realtime */}
          <div
            data-testid="connection-status-indicator"
            data-status={connectionStatus}
            title={
              isOnline
                ? 'Terhubung realtime ke database'
                : 'Sedang offline — data baru masuk antrean sinkronisasi'
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold transition-colors ${
              isOnline
                ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                : 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300'
            }`}
          >
            {isOnline ? (
              <Wifi className="w-3 h-3 shrink-0" />
            ) : (
              <WifiOff className="w-3 h-3 shrink-0" />
            )}
            <span>{isOnline ? 'Online' : 'Offline'}</span>
            {pendingSyncCount > 0 && (
              <span
                data-testid="pending-sync-count"
                className="ml-0.5 px-1.5 py-0.2 rounded-full bg-orange-500/20 text-orange-700 dark:text-orange-300 text-[10px] font-bold"
              >
                {pendingSyncCount}
              </span>
            )}
          </div>

          {/* Avatar lingkaran pengguna */}
          <div ref={menuContainerRef} className="relative">
            <button
              type="button"
              data-testid="user-avatar-btn"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label={`Menu akun ${packerName}`}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              className="w-10 h-10 rounded-full flex items-center justify-center relative cursor-pointer focus:outline-none focus:ring-2 focus:ring-orange-500/70"
            >
              <span
                data-testid="user-avatar-circle"
                className={`w-9 h-9 rounded-full overflow-hidden flex items-center justify-center border border-neutral-300 dark:border-neutral-700 shadow-sm ${
                  showImage
                    ? 'bg-neutral-200 dark:bg-neutral-800'
                    : avatarColor.bgClass
                }`}
              >
                {showImage ? (
                  <img
                    data-testid="user-avatar-img"
                    src={profilePhotoUrl}
                    alt={packerName}
                    onError={() => setPhotoLoadFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span
                    data-testid="user-avatar-initials"
                    className="text-xs font-extrabold tracking-wide select-none"
                  >
                    {initials}
                  </span>
                )}
              </span>

              {isUploadingPhoto && (
                <span
                  data-testid="avatar-uploading-spinner"
                  className="absolute inset-0 m-auto w-9 h-9 rounded-full bg-neutral-950/70 flex items-center justify-center"
                >
                  <Loader2 className="w-4 h-4 text-orange-400 animate-spin" />
                </span>
              )}
            </button>

            {/* Popover Menu Pengguna */}
            {menuOpen && (
              <div
                data-testid="avatar-popover-menu"
                role="menu"
                className="absolute right-0 mt-2 w-60 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-2xl shadow-xl overflow-visible z-50"
              >
                {/* Header Nama & Peran */}
                <div className="px-3.5 py-3 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div
                      data-testid="popover-user-name"
                      className="text-sm font-bold text-neutral-900 dark:text-white truncate"
                    >
                      {packerName}
                    </div>
                    <div
                      data-testid="popover-user-role"
                      className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 mt-0.5"
                    >
                      {packerRole}
                    </div>
                  </div>
                </div>

                {/* Daftar Menu */}
                <div className="py-1.5">
                  {/* Switch Tema Terang / Gelap */}
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="menu-theme-toggle-btn"
                    onClick={onToggleTheme}
                    className="w-full min-h-[44px] px-3.5 py-2 flex items-center justify-between gap-2.5 text-left text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      {theme === 'dark' ? (
                        <Sun className="w-4 h-4 text-orange-500 shrink-0" />
                      ) : (
                        <Moon className="w-4 h-4 text-neutral-500 shrink-0" />
                      )}
                      <span>
                        {theme === 'dark' ? 'Mode Terang' : 'Mode Gelap'}
                      </span>
                    </span>
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400">
                      {theme === 'dark' ? 'Gelap' : 'Terang'}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="menu-change-photo-btn"
                    onClick={() => void handleTriggerPhotoPicker()}
                    disabled={isUploadingPhoto}
                    className="w-full min-h-[44px] px-3.5 py-2 flex items-center gap-2.5 text-left text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Camera className="w-4 h-4 text-neutral-500 dark:text-neutral-400 shrink-0" />
                    <span>Ganti foto profil</span>
                  </button>

                  {isAdmin && onOpenSettings && (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="menu-open-settings-btn"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenSettings();
                      }}
                      className="w-full min-h-[44px] px-3.5 py-2 flex items-center gap-2.5 text-left text-xs font-semibold text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer"
                    >
                      <Settings className="w-4 h-4 text-neutral-500 dark:text-neutral-400 shrink-0" />
                      <span>Pengaturan</span>
                    </button>
                  )}

                  <div className="my-1 border-t border-neutral-200 dark:border-neutral-800" />

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="menu-logout-btn"
                    onClick={() => {
                      setMenuOpen(false);
                      onLogout();
                    }}
                    className="w-full min-h-[44px] px-3.5 py-2 flex items-center gap-2.5 text-left text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                  >
                    <LogOut className="w-4 h-4 shrink-0" />
                    <span>Keluar</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Input file tersembunyi untuk galeri / kamera */}
      <input
        ref={fileInputRef}
        data-testid="profile-photo-file-input"
        type="file"
        accept="image/*"
        onChange={(e) => void handleFileChange(e)}
        className="hidden"
      />

      {/* Pesan error jika unggah foto gagal */}
      {photoErrorMessage && (
        <div
          data-testid="profile-photo-error-banner"
          className="mx-4 mt-2 px-3.5 py-2.5 rounded-xl bg-red-50 dark:bg-red-950/90 border border-red-200 dark:border-red-500/40 text-red-700 dark:text-red-200 text-xs font-medium flex items-center justify-between gap-2 shadow-sm"
        >
          <span>{photoErrorMessage}</span>
          <button
            type="button"
            onClick={() => setPhotoErrorMessage(null)}
            aria-label="Tutup pesan"
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-red-100 dark:hover:bg-red-900/60 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
