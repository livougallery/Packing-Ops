// ============================================================================
// [AWAL BAGIAN YANG DIGANTI DI src/components/SetupGuideAndGASView.tsx]
// Pembaruan Halaman PENGATURAN (Khusus Admin):
// 1. NAMA PERANGKAT: DROPDOWN DAN (+)
//    - Baris "Nama perangkat" tetap berupa baris dengan nilai di kanan ("Belum dipilih" merah
//      jika kosong) dan tanda ›.
//    - Menekannya membuka bottom sheet daftar perangkat aktif ("Aktif = Ya") dari tab
//      "Daftar Perangkat" dengan tanda centang pada yang dipilih di HP ini.
//    - Di bagian atas daftar ada tombol (+) "Tambah perangkat" (dialog 1 kolom ketik,
//      validasi 2-30 karakter & anti-duplikat case-insensitive, butuh internet, tidak otomatis terpilih).
//    - Setiap perangkat punya menu ⋯ berisi "Nonaktifkan". Perangkat yang dinonaktifkan hilang
//      dari daftar pilihan; jika HP ini sedang memakainya, nilainya otomatis menjadi "Belum dipilih".
// 2. KELOLA PERAN & KUNCI AKUN: (+) DAN KATA SANDI (PIN)
//    - Tombol (+) "Tambah anggota" di pojok kanan atas sejajar judul halaman:
//      Nama (2-30 karakter unik), Kata sandi (PIN 6 digit + tombol "Buat acak"), Peran (Packer/Admin).
//      Validasi PIN: tepat 6 digit, tidak boleh kembar semua (000000), tidak boleh berurutan naik/turun (123456/654321).
//    - Menekan nama anggota membuka Layar Detail Anggota ("‹ Kelola peran & kunci akun"):
//      * Kata sandi (PIN): 6 digit ditampilkan langsung, ikon mata (sembunyikan/tampilkan), tombol "Ubah"
//        (6 digit baru atau "Buat acak" dengan validasi & konfirmasi).
//      * Peran: pilihan Admin / Packer dengan konfirmasi.
//      * Status: toggle Aktif / Nonaktif dengan konfirmasi & proteksi admin aktif terakhir.
//      * Status kunci: jika terkunci, tampil label merah "Terkunci" dan tombol "Buka kunci".
//    - KEAMANAN PIN: PIN hanya diambil dari server saat layar detail anggota dibuka (token Admin),
//      tidak pernah ada di data daftar anggota, tidak pernah disimpan di localStorage/sessionStorage,
//      dan langsung dibersihkan dari memori saat layar detail ditutup.
// 3. PANDUAN ADMIN & TEMPLATE GOOGLE SHEET:
//    - Butir baru "Lupa PIN" pada Panduan admin.
//    - Template "Data Packing (6 kolom)" dan "Daftar Perangkat (3 kolom)".
// ============================================================================

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Check,
  CheckCircle2,
  AlertCircle,
  Download,
  ExternalLink,
  RefreshCw,
  Unlock,
  ChevronDown,
  Copy,
  Plus,
  MoreHorizontal,
  Eye,
  EyeOff,
  Shuffle,
  Lock,
  Trash2,
} from 'lucide-react';
import {
  AppSettings,
  PackerRole,
  LogKejadianEntry,
  DaftarPerangkatRow,
  validateUniqueName,
  validatePackerPin6Digits,
  generateRandomValidPin6Digits,
  getAvatarInitials,
  getConsistentAvatarColor,
} from '../utils/packingLogic';
import { isExternalGasUrl } from '../utils/gasSync';
import {
  GOOGLE_APPS_SCRIPT_CODE,
  downloadTemplateCsv,
} from '../utils/gasTemplate';
import { getConfiguredScriptUrl } from '../config';
import { GoogleSheetSyncPanel } from './GoogleSheetSyncPanel';
import { PancakePosPanel } from './PancakePosPanel';
import {
  EXPECTED_GAS_SCHEMA_VERSION,
  type GasSchemaStatus,
  type GoogleSheetConnectionInfo,
} from '../utils/googleSheetsSync';
import {
  buildPancakeAuthHeaders,
  saveStoredSealedPancakeConfig,
  type PancakeConnectionPublicStatus,
} from '../utils/pancakePos';
import { isSessionExpiredHttpError } from '../utils/sessionHttp';
import {
  extractGoogleDriveFolderId,
  validateGoogleDriveFolderIdInput,
  formatDriveFolderIdShort,
} from '../utils/driveFolder';

// [AWAL BAGIAN YANG DIGANTI DI SetupGuideAndGASView.tsx: Props Foto Profil & Tombol Kembali "‹"]
interface SetupGuideAndGASViewProps {
  settings: AppSettings;
  onUpdateSettings: (partial: Partial<AppSettings>) => void;
  activePackerName: string;
  activePackerRole: PackerRole;
  profilePhotoUrl?: string;
  onBackToApp?: () => void;
  sessionToken: string;
  onSessionInvalid?: () => void;
  packerNamesList: string[];
  onRefreshPackerList: () => Promise<boolean | void>;
  devicesList: DaftarPerangkatRow[];
  onRefreshDevices: () => Promise<DaftarPerangkatRow[]>;
  onSyncDevicesList: (devices: DaftarPerangkatRow[]) => void;
  onRefreshOrderRows: () => Promise<unknown>;
  orderRowsCount: number;
  onSyncLogKejadian?: (logs: LogKejadianEntry[]) => void;
  rolesRealtimeTick?: number;
  googleSheetInfo?: GoogleSheetConnectionInfo | null;
  onGoogleSheetInfoChange?: (info: GoogleSheetConnectionInfo) => void;
  gasSchemaStatus?: GasSchemaStatus | null;
  onGasSchemaStatusChange?: (status: GasSchemaStatus) => void;
  requestedSubPage?: { page: SettingsSubPage; key: number } | null;
}
// [AKHIR BAGIAN YANG DIGANTI DI SetupGuideAndGASView.tsx: Props Foto Profil & Tombol Kembali "‹"]

interface PackerRoleItem {
  nama: string;
  peran: string;
  normalizedPeran: PackerRole;
  status: 'Aktif' | 'Nonaktif';
  tanggalDitambahkan: string;
  gagalBerturut: number;
  terkunciSampai: string;
  isLocked: boolean;
}

interface PendingRoleChange {
  nama: string;
  oldRole: PackerRole;
  newRole: PackerRole;
  oldStatus: 'Aktif' | 'Nonaktif';
  newStatus: 'Aktif' | 'Nonaktif';
}

type SettingsSubPage =
  | 'main'
  | 'google_sheet'
  | 'pancake'
  | 'roles'
  | 'templates'
  | 'guide'
  | 'gas_code';

type ActivePickerSheet =
  | null
  | 'resolution'
  | 'duration'
  | 'cooldown'
  | 'device_name'
  | 'drive_folder';

// [AWAL BAGIAN YANG DIGANTI DI SetupGuideAndGASView.tsx: Butir Baru Panduan Admin "Merekam ulang paket yang sudah direkam"]
const GUIDE_ACCORDION_ITEMS: Array<{
  id: string;
  title: string;
  content: React.ReactNode;
}> = [
  {
    id: 'isi-order',
    title: 'Cara Mengisi Nomor Order & Nomor Resi di Google Sheet',
    content: (
      <p>
        Buka tab <strong className="text-white">&ldquo;Data Packing&rdquo;</strong> (9 kolom) di Google Sheet, lalu tempel (<code className="text-amber-300 font-mono">Ctrl+Shift+V</code> / <em>Tempel nilai saja</em>) daftar <strong>Nomor Order</strong> di <strong>Kolom A</strong>, <strong>Nomor Resi</strong> di <strong>Kolom B</strong>, dan daftar <strong>Product</strong> di <strong>Kolom H</strong> (opsional, atau terisi otomatis dari POS Pancake / label pengiriman). Biarkan kolom <em>Nama Packer</em>, <em>Tanggal Packing</em>, <em>Jam Packing</em>, <em>Link Video</em>, <em>Perangkat</em>, dan <em>Ceklis Produk</em> terisi otomatis saat rekam &amp; verifikasi selesai.
      </p>
    ),
  },
  {
    id: 'rekam-ulang-paket',
    title: 'Merekam ulang paket yang sudah direkam',
    content: (
      <p>
        Satu paket hanya memiliki satu rekaman dari dalam aplikasi (saat nomor yang kolom <strong>Link Video</strong>-nya sudah terisi discan lagi, rekaman tidak dimulai dan hanya tampil banner pemberitahuan singkat sekitar 4 detik). Jika sebuah paket perlu direkam ulang, Admin cukup <strong>mengosongkan kolom Nama Packer, Tanggal Packing, Jam Packing, dan Link Video</strong> pada baris paket tersebut di tab <strong className="text-white">&ldquo;Data Packing&rdquo;</strong> Google Sheet (lalu tekan <em>Muat ulang Data Packing</em> di Pengaturan). Setelah keempat kolom itu dikosongkan, paket diperlakukan sebagai belum direkam dan bisa discan kembali untuk mengisi baris yang sama. Video lama tetap aman dan <strong>tidak dihapus dari Google Drive</strong>.
      </p>
    ),
  },
  {
    id: 'daftar-packer',
    title: 'Urutan Baku 8 Kolom Tab "Daftar Packer"',
    content: (
      <p>
        Urutan kolom: <code className="text-amber-300 font-mono">A Nama Packer | B PIN | C Peran | D Status (Aktif/Nonaktif) | E Tanggal Ditambahkan | F Gagal Berturut | G Terkunci Sampai | H Foto Profil</code>. Kolom B diisi dengan <strong>6 digit angka</strong> (diformat sebagai teks agar angka 0 di depan tidak hilang). Kolom F dan G diisi otomatis oleh aplikasi saat ada percobaan PIN salah.
      </p>
    ),
  },
  {
    id: 'lupa-pin',
    title: 'Lupa PIN',
    content: (
      <p>
        Admin lain bisa melihat atau mengubah PIN di layar detail anggota (<strong>Pengaturan › Kelola peran &amp; kunci akun › pilih nama anggota</strong>). Jika semua admin lupa PIN, ubah langsung di kolom <strong>PIN</strong> pada tab <strong className="text-white">&ldquo;Daftar Packer&rdquo;</strong> di Google Sheet.
      </p>
    ),
  },
  {
    id: 'kunci-akun',
    title: 'Pengaman Login & Cara Membuka Kunci Akun',
    content: (
      <p>
        Setelah 5 kali PIN salah berturut-turut untuk satu nama, akun tersebut terkunci selama <strong>15 menit</strong>. Admin dapat langsung menekan tombol <strong className="text-amber-400">&ldquo;Buka kunci&rdquo;</strong> pada layar detail anggota di halaman <em>Kelola peran &amp; kunci akun</em>, atau mengosongkan kolom G (<em>Terkunci Sampai</em>) dan mengisi kolom F (<em>Gagal Berturut</em>) dengan <code className="text-emerald-300 font-mono">0</code> di Google Sheet.
      </p>
    ),
  },
  {
    id: 'peran-log',
    title: 'Kelola Peran & Log Kejadian',
    content: (
      <p>
        Pilih nama anggota di halaman <em>Kelola peran &amp; kunci akun</em> untuk membuka layar detail anggota (melihat/mengubah PIN, mengubah peran antara <strong>Admin</strong> dan <strong>Packer</strong>, atau mengubah status <strong>Aktif/Nonaktif</strong>). Admin aktif terakhir tidak dapat diubah menjadi Packer atau dinonaktifkan. Log Kejadian mencatat seluruh aksi penting di sisi server tanpa pernah menyimpan atau menampilkan nilai PIN.
      </p>
    ),
  },
  {
    id: 'pola-nomor',
    title: 'Tab "Pola Nomor" (6 Kolom) & Deteksi Otomatis Order / Resi',
    content: (
      <p>
        Urutan kolom tab <strong className="text-white">&ldquo;Pola Nomor&rdquo;</strong>: <code className="text-amber-300 font-mono">Jenis (Order / Resi) | Nama Pola | Awalan | Panjang | Format (regex, opsional) | Aktif (Ya / Tidak)</code>. Tambahkan baris pola baru langsung di Google Sheet, isi kolom <em>Aktif</em> dengan <strong>Ya</strong>, lalu muat ulang Data Packing atau login ulang untuk menguji label pengiriman nyata.
      </p>
    ),
  },
];
// [AKHIR BAGIAN YANG DIGANTI DI SetupGuideAndGASView.tsx: Butir Baru Panduan Admin "Merekam ulang paket yang sudah direkam"]

export const SetupGuideAndGASView: React.FC<SetupGuideAndGASViewProps> = ({
  settings,
  onUpdateSettings,
  activePackerName,
  profilePhotoUrl = '',
  onBackToApp,
  sessionToken,
  onSessionInvalid,
  onRefreshPackerList,
  devicesList,
  onRefreshDevices,
  onSyncDevicesList,
  onRefreshOrderRows,
  onSyncLogKejadian,
  rolesRealtimeTick = 0,
  googleSheetInfo = null,
  onGoogleSheetInfoChange,
  gasSchemaStatus = null,
  onGasSchemaStatusChange,
  requestedSubPage = null,
}) => {
  const configuredUrl = getConfiguredScriptUrl();
  const [localSheetInfo, setLocalSheetInfo] =
    useState<GoogleSheetConnectionInfo | null>(googleSheetInfo);
  const [pancakeConfig, setPancakeConfig] =
    useState<PancakeConnectionPublicStatus | null>(null);
  const [isLoadingPancakeStatus, setIsLoadingPancakeStatus] = useState(false);

  useEffect(() => {
    if (googleSheetInfo) {
      setLocalSheetInfo(googleSheetInfo);
    }
  }, [googleSheetInfo]);

  const onSessionInvalidRef = useRef(onSessionInvalid);
  onSessionInvalidRef.current = onSessionInvalid;

  const effectiveSheetInfo = googleSheetInfo ?? localSheetInfo;
  const handleSheetInfoUpdate = useCallback(
    (info: GoogleSheetConnectionInfo) => {
      setLocalSheetInfo(info);
      onGoogleSheetInfoChange?.(info);
    },
    [onGoogleSheetInfoChange]
  );

  const [subPage, setSubPage] = useState<SettingsSubPage>('main');
  const [activeSheet, setActiveSheet] = useState<ActivePickerSheet>(null);

  useEffect(() => {
    if (!sessionToken) return;
    let cancelled = false;
    setIsLoadingPancakeStatus(true);
    const statusUrl = configuredUrl
      ? `/api/pancake/status?scriptUrl=${encodeURIComponent(configuredUrl)}`
      : '/api/pancake/status';
    fetch(statusUrl, {
      cache: 'no-store',
      headers: buildPancakeAuthHeaders(sessionToken),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (isSessionExpiredHttpError(res.status, data?.message)) {
            onSessionInvalidRef.current?.();
          }
          return null;
        }
        return data;
      })
      .then((data) => {
        if (!cancelled) {
          if (data?.sealedConfig) {
            saveStoredSealedPancakeConfig(data.sealedConfig);
          }
          if (data?.pancake) {
            setPancakeConfig(data.pancake as PancakeConnectionPublicStatus);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) {
          setIsLoadingPancakeStatus(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sessionToken, configuredUrl, subPage]);

  useEffect(() => {
    if (requestedSubPage?.page) {
      setSubPage(requestedSubPage.page);
    }
  }, [requestedSubPage]);

  // State sementara untuk editor sheet (angka / teks)
  const [tempDuration, setTempDuration] = useState<number>(
    settings.maxDurationMinutes
  );
  const [tempCooldown, setTempCooldown] = useState<number>(
    settings.scanCooldownSeconds
  );
  const [tempDriveFolder, setTempDriveFolder] = useState<string>(
    settings.driveRootFolderName
  );
  const [tempDriveFolderId, setTempDriveFolderId] = useState<string>(
    settings.driveRootFolderId || ''
  );
  const [driveFolderError, setDriveFolderError] = useState<string | null>(null);
  const [isSavingDriveFolder, setIsSavingDriveFolder] = useState(false);

  const onUpdateSettingsRef = useRef(onUpdateSettings);
  onUpdateSettingsRef.current = onUpdateSettings;

  useEffect(() => {
    if (!sessionToken) return;
    fetch('/api/drive-folder/config', {
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        'x-packbukti-token': sessionToken,
      },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.driveFolder) {
          const srvName = String(
            data.driveFolder.driveRootFolderName || ''
          ).trim();
          const srvId = String(
            data.driveFolder.driveRootFolderId || ''
          ).trim();
          if (srvId || srvName) {
            onUpdateSettingsRef.current({
              ...(srvName ? { driveRootFolderName: srvName } : {}),
              driveRootFolderId: srvId,
            });
          }
        }
      })
      .catch(() => {});
  }, [sessionToken]);

  // State untuk Daftar Perangkat (Dropdown, (+) Tambah perangkat, dan menu ⋯ Nonaktifkan)
  const [showAddDeviceModal, setShowAddDeviceModal] = useState(false);
  const [newDeviceNameInput, setNewDeviceNameInput] = useState('');
  const [deviceActionError, setDeviceActionError] = useState<string | null>(
    null
  );
  const [isSavingDevice, setIsSavingDevice] = useState(false);
  const [openDeviceMenuName, setOpenDeviceMenuName] = useState<string | null>(
    null
  );

  // Status koneksi Apps Script
  const [connectionState, setConnectionState] = useState<{
    loading: boolean;
    connected: boolean;
    outdated?: boolean;
    message?: string;
  }>({
    loading: false,
    connected: Boolean(configuredUrl && configuredUrl.trim()),
    outdated: Boolean(gasSchemaStatus?.outdated),
    message: gasSchemaStatus?.outdated ? gasSchemaStatus.summaryMessage : undefined,
  });

  useEffect(() => {
    if (gasSchemaStatus) {
      setConnectionState((prev) => ({
        ...prev,
        outdated: gasSchemaStatus.outdated,
        message: gasSchemaStatus.outdated
          ? gasSchemaStatus.summaryMessage
          : prev.message,
      }));
    }
  }, [gasSchemaStatus]);

  // (Pembaruan manual Data Packing kini dipusatkan di tombol Segarkan pada halaman Data)

  // Sub-halaman Kelola Peran & Kunci Akun
  const [packerRoles, setPackerRoles] = useState<PackerRoleItem[]>([]);
  const [roleRejectionError, setRoleRejectionError] = useState<string | null>(
    null
  );
  const [isRefreshingRoles, setIsRefreshingRoles] = useState(false);
  const [showRolesRefreshTooltip, setShowRolesRefreshTooltip] = useState(false);
  const [rolesRefreshToast, setRolesRefreshToast] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const rolesLongPressTimerRef = useRef<number | null>(null);
  const rolesToastTimerRef = useRef<number | null>(null);

  // (+) Tambah Anggota Modal State
  const [showAddMemberModal, setShowAddMemberModal] = useState(false);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberPin, setNewMemberPin] = useState('');
  const [newMemberRole, setNewMemberRole] = useState<PackerRole>('Packer');
  const [addMemberError, setAddMemberError] = useState<string | null>(null);
  const [isSavingNewMember, setIsSavingNewMember] = useState(false);

  // Layar Detail Anggota (dibuka saat nama anggota ditekan)
  // KEAMANAN WAJIB: PIN hanya disimpan di state lokal memori komponen ini selama layar detail terbuka,
  // tidak pernah disimpan di localStorage / sessionStorage, dan langsung dikosongkan saat ditutup.
  const [detailMemberName, setDetailMemberName] = useState<string | null>(null);
  const [detailPinValue, setDetailPinValue] = useState<string | null>(null);
  const [isDetailPinVisible, setIsDetailPinVisible] = useState<boolean>(true);
  const [isLoadingDetailPin, setIsLoadingDetailPin] = useState<boolean>(false);

  // Dialog Ubah PIN di Layar Detail Anggota
  const [showChangePinModal, setShowChangePinModal] = useState<boolean>(false);
  const [changePinInput, setChangePinInput] = useState<string>('');
  const [changePinError, setChangePinError] = useState<string | null>(null);
  const [showConfirmChangePinStep, setShowConfirmChangePinStep] =
    useState<boolean>(false);
  const [isSavingChangedPin, setIsSavingChangedPin] = useState<boolean>(false);
  const [pinUpdateNotice, setPinUpdateNotice] = useState<{
    type: 'success' | 'warning';
    message: string;
  } | null>(null);

  // Dialog Konfirmasi Hapus Akun Karyawan Nonaktif
  const [showDeleteMemberModal, setShowDeleteMemberModal] =
    useState<boolean>(false);
  const [isDeletingMember, setIsDeletingMember] = useState<boolean>(false);

  // Dialog Konfirmasi Perubahan Peran / Status
  const [pendingRoleChange, setPendingRoleChange] =
    useState<PendingRoleChange | null>(null);

  // Sub-halaman Panduan Admin (Accordion)
  const [openGuideId, setOpenGuideId] = useState<string | null>(null);

  // Sub-halaman Kode Apps Script
  const [copiedCode, setCopiedCode] = useState(false);
  const [showGasCodeBox, setShowGasCodeBox] = useState(false);

  // Bersihkan PIN dari memori setiap kali berpindah dari sub-halaman roles atau menutup detail anggota
  const closeMemberDetailScreen = useCallback(() => {
    setDetailMemberName(null);
    setDetailPinValue(null);
    setIsDetailPinVisible(true);
    setShowChangePinModal(false);
    setChangePinInput('');
    setChangePinError(null);
    setShowConfirmChangePinStep(false);
    setRoleRejectionError(null);
  }, []);

  useEffect(() => {
    if (subPage !== 'roles') {
      closeMemberDetailScreen();
    }
  }, [subPage, closeMemberDetailScreen]);

  useEffect(() => {
    return () => {
      if (rolesLongPressTimerRef.current !== null) {
        window.clearTimeout(rolesLongPressTimerRef.current);
      }
      if (rolesToastTimerRef.current !== null) {
        window.clearTimeout(rolesToastTimerRef.current);
      }
    };
  }, []);

  const fetchPackerRoles = useCallback(async (): Promise<boolean> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return false;
    }
    try {
      const rolesUrl = configuredUrl
        ? `/api/admin/packer-roles?scriptUrl=${encodeURIComponent(configuredUrl)}`
        : '/api/admin/packer-roles';
      const res = await fetch(rolesUrl, {
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${sessionToken}`,
        },
      });
      if (!res.ok) {
        return false;
      }
      const data = await res.json();
      if (data && data.status === 'ok') {
        if (Array.isArray(data.packers)) {
          setPackerRoles(data.packers);
        }
        if (Array.isArray(data.logKejadian) && onSyncLogKejadian) {
          onSyncLogKejadian(data.logKejadian);
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [sessionToken, onSyncLogKejadian, configuredUrl]);

  useEffect(() => {
    void fetchPackerRoles();
  }, [fetchPackerRoles]);

  // Sinkronisasi realtime otomatis saat daftar anggota / peran berubah di perangkat lain
  useEffect(() => {
    if (rolesRealtimeTick > 0) {
      void fetchPackerRoles();
    }
  }, [rolesRealtimeTick, fetchPackerRoles]);

  const showRolesToast = (type: 'success' | 'error', message: string) => {
    if (rolesToastTimerRef.current !== null) {
      window.clearTimeout(rolesToastTimerRef.current);
    }
    setRolesRefreshToast({ type, message });
    rolesToastTimerRef.current = window.setTimeout(
      () => {
        setRolesRefreshToast(null);
        rolesToastTimerRef.current = null;
      },
      type === 'error' ? 3500 : 2600
    );
  };

  const handleManualRefreshRoles = async () => {
    if (isRefreshingRoles) return;
    setIsRefreshingRoles(true);
    setShowRolesRefreshTooltip(false);

    const startedAt = Date.now();
    let ok = false;
    try {
      ok = await fetchPackerRoles();
      if (ok) {
        void onRefreshPackerList();
      }
    } catch {
      ok = false;
    }

    const elapsed = Date.now() - startedAt;
    if (elapsed < 280) {
      await new Promise((resolve) => window.setTimeout(resolve, 280 - elapsed));
    }

    setIsRefreshingRoles(false);
    if (ok) {
      showRolesToast('success', 'Daftar anggota diperbarui');
    } else {
      showRolesToast('error', 'Gagal memuat, periksa koneksi');
    }
  };

  const handleRolesRefreshPointerDown = () => {
    if (rolesLongPressTimerRef.current !== null) {
      window.clearTimeout(rolesLongPressTimerRef.current);
    }
    rolesLongPressTimerRef.current = window.setTimeout(() => {
      setShowRolesRefreshTooltip(true);
    }, 380);
  };

  const handleRolesRefreshPointerUpOrLeave = () => {
    if (rolesLongPressTimerRef.current !== null) {
      window.clearTimeout(rolesLongPressTimerRef.current);
      rolesLongPressTimerRef.current = null;
    }
    window.setTimeout(() => setShowRolesRefreshTooltip(false), 900);
  };

  /**
   * Buka Layar Detail Anggota & ambil PIN 6 digit khusus anggota tersebut dari server (token Admin)
   */
  const handleOpenMemberDetail = async (member: PackerRoleItem) => {
    setRoleRejectionError(null);
    setPinUpdateNotice(null);
    setDetailMemberName(member.nama);
    setDetailPinValue(null);
    setIsDetailPinVisible(true);
    setIsLoadingDetailPin(true);

    try {
      const res = await fetch('/api/admin/packer-pin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          nama: member.nama,
          token: sessionToken,
          scriptUrl: configuredUrl,
        }),
      });
      const data = await res.json();
      if (res.ok && data && data.status === 'ok' && typeof data.pin === 'string') {
        setDetailPinValue(data.pin);
        if (Array.isArray(data.logKejadian) && onSyncLogKejadian) {
          onSyncLogKejadian(data.logKejadian);
        }
      } else {
        setRoleRejectionError(data?.message || 'Akses khusus admin');
      }
    } catch {
      setRoleRejectionError('Gagal mengambil data PIN dari server.');
    } finally {
      setIsLoadingDetailPin(false);
    }
  };

  /**
   * Tambah Perangkat Baru (+) ke tab "Daftar Perangkat"
   * - Butuh internet: jika offline tampilkan "Butuh internet"
   * - Validasi 2-30 karakter & tidak duplikat (case-insensitive)
   * - Perangkat yang baru ditambahkan TIDAK otomatis terpilih
   */
  const handleAddNewDeviceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeviceActionError(null);

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setDeviceActionError('Butuh internet');
      return;
    }

    const existingDeviceNames = devicesList.map((d) => d.namaPerangkat);
    const validation = validateUniqueName(
      newDeviceNameInput,
      existingDeviceNames,
      'perangkat'
    );
    if (!validation.valid) {
      setDeviceActionError(validation.error || 'Nama perangkat tidak valid.');
      return;
    }

    setIsSavingDevice(true);
    try {
      const res = await fetch('/api/admin/devices', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          namaPerangkat: validation.cleanedName,
          token: sessionToken,
        }),
      });
      const data = await res.json();
      if (res.ok && data && data.status === 'ok') {
        if (Array.isArray(data.devices)) {
          onSyncDevicesList(data.devices);
        } else {
          await onRefreshDevices();
        }
        if (Array.isArray(data.logKejadian) && onSyncLogKejadian) {
          onSyncLogKejadian(data.logKejadian);
        }
        setNewDeviceNameInput('');
        setShowAddDeviceModal(false);
      } else {
        setDeviceActionError(
          data?.message || 'Gagal menambahkan perangkat baru.'
        );
      }
    } catch {
      setDeviceActionError('Butuh internet');
    } finally {
      setIsSavingDevice(false);
    }
  };

  /**
   * Nonaktifkan Perangkat lewat menu ⋯ -> "Nonaktifkan"
   * - Butuh internet: jika offline tampilkan "Butuh internet"
   * - Perangkat hilang dari daftar aktif; jika HP ini sedang memakainya, nilainya menjadi "" ("Belum dipilih")
   */
  const handleDeactivateDeviceClick = async (namaPerangkat: string) => {
    setDeviceActionError(null);
    setOpenDeviceMenuName(null);

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setDeviceActionError('Butuh internet');
      return;
    }

    try {
      const res = await fetch('/api/admin/devices/deactivate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          namaPerangkat,
          token: sessionToken,
        }),
      });
      const data = await res.json();
      if (res.ok && data && data.status === 'ok') {
        if (
          String(settings.deviceName ?? '')
            .trim()
            .toLowerCase() === namaPerangkat.trim().toLowerCase()
        ) {
          onUpdateSettings({ deviceName: '' });
        }
        if (Array.isArray(data.devices)) {
          onSyncDevicesList(data.devices);
        } else {
          await onRefreshDevices();
        }
        if (Array.isArray(data.logKejadian) && onSyncLogKejadian) {
          onSyncLogKejadian(data.logKejadian);
        }
      } else {
        setDeviceActionError(
          data?.message || 'Gagal menonaktifkan perangkat.'
        );
      }
    } catch {
      setDeviceActionError('Butuh internet');
    }
  };

  /**
   * Tambah Anggota Baru (+) di "Kelola peran & kunci akun"
   */
  const handleAddMemberSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddMemberError(null);

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setAddMemberError('Butuh internet');
      return;
    }

    const existingNames = packerRoles.map((p) => p.nama);
    const nameCheck = validateUniqueName(
      newMemberName,
      existingNames,
      'anggota'
    );
    if (!nameCheck.valid) {
      setAddMemberError(nameCheck.error || 'Nama anggota tidak valid.');
      return;
    }

    const pinCheck = validatePackerPin6Digits(newMemberPin);
    if (!pinCheck.valid) {
      setAddMemberError(pinCheck.error || 'PIN tidak valid.');
      return;
    }

    setIsSavingNewMember(true);
    try {
      const res = await fetch('/api/admin/packers/add', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          nama: nameCheck.cleanedName,
          pin: pinCheck.cleanedPin,
          peran: newMemberRole,
          token: sessionToken,
          scriptUrl: configuredUrl,
        }),
      });
      const data = await res.json();
      if (res.ok && data && data.status === 'ok') {
        if (Array.isArray(data.packers)) {
          setPackerRoles(data.packers);
        } else {
          await fetchPackerRoles();
        }
        if (Array.isArray(data.logKejadian) && onSyncLogKejadian) {
          onSyncLogKejadian(data.logKejadian);
        }
        await onRefreshPackerList();
        setNewMemberName('');
        setNewMemberPin('');
        setNewMemberRole('Packer');
        setShowAddMemberModal(false);
      } else {
        setAddMemberError(data?.message || 'Gagal menambahkan anggota baru.');
      }
    } catch {
      setAddMemberError('Butuh internet');
    } finally {
      setIsSavingNewMember(false);
    }
  };

  /**
   * Validasi awal & konfirmasi sebelum menyimpan PIN baru di Layar Detail Anggota
   */
  const handleProceedToConfirmChangePin = (e: React.FormEvent) => {
    e.preventDefault();
    setChangePinError(null);

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setChangePinError('Butuh internet');
      return;
    }

    const pinCheck = validatePackerPin6Digits(changePinInput);
    if (!pinCheck.valid) {
      setChangePinError(pinCheck.error || 'PIN tidak valid.');
      return;
    }

    setShowConfirmChangePinStep(true);
  };

  const handleConfirmSaveChangedPin = async () => {
    if (!detailMemberName) return;
    setChangePinError(null);

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setChangePinError('Butuh internet');
      return;
    }

    const pinCheck = validatePackerPin6Digits(changePinInput);
    if (!pinCheck.valid) {
      setChangePinError(pinCheck.error || 'PIN tidak valid.');
      setShowConfirmChangePinStep(false);
      return;
    }

    setIsSavingChangedPin(true);
    try {
      const res = await fetch('/api/admin/packer-pin/update', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          nama: detailMemberName,
          newPin: pinCheck.cleanedPin,
          token: sessionToken,
          scriptUrl: configuredUrl,
        }),
      });
      const data = await res.json();
      if (res.ok && data && data.status === 'ok') {
        setDetailPinValue(pinCheck.cleanedPin);
        setRoleRejectionError(null);
        setPinUpdateNotice({
          type: data.syncedTo === 'local' ? 'warning' : 'success',
          message:
            typeof data.message === 'string' && data.message.trim()
              ? data.message.trim()
              : 'PIN berhasil diperbarui dan tersinkron ke Google Sheet.',
        });
        if (Array.isArray(data.logKejadian) && onSyncLogKejadian) {
          onSyncLogKejadian(data.logKejadian);
        }
        void fetchPackerRoles();
        setShowChangePinModal(false);
        setShowConfirmChangePinStep(false);
        setChangePinInput('');
      } else {
        const errMsg = data?.message || 'Gagal mengubah PIN.';
        setChangePinError(errMsg);
        setPinUpdateNotice(null);
        setShowConfirmChangePinStep(false);
      }
    } catch {
      setChangePinError('Butuh internet');
      setShowConfirmChangePinStep(false);
    } finally {
      setIsSavingChangedPin(false);
    }
  };

  const handleTestWebAppConnection = async () => {
    if (!configuredUrl || !configuredUrl.trim()) {
      setConnectionState({ loading: false, connected: false });
      return;
    }

    setConnectionState((prev) => ({ ...prev, loading: true }));
    try {
      const res = await fetch('/api/gas-proxy/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          scriptUrl: configuredUrl,
          token: sessionToken,
          driveRootFolderName: settings.driveRootFolderName,
          driveRootFolderId: settings.driveRootFolderId || '',
        }),
      });
      const data = await res.json();
      const ok = Boolean(res.ok && data && data.status === 'ok');
      const incomingSchema = data?.gasSchemaStatus as GasSchemaStatus | undefined;
      if (incomingSchema && onGasSchemaStatusChange) {
        onGasSchemaStatusChange(incomingSchema);
      }
      const folderDetail =
        ok && data?.folderName
          ? ` Folder aktif: ${data.folderName}${data.scriptAccountEmail ? ` (${data.scriptAccountEmail})` : ''}.`
          : '';
      setConnectionState({
        loading: false,
        connected: ok,
        outdated: Boolean(incomingSchema?.outdated),
        message:
          (typeof data?.message === 'string' && data.message.trim()
            ? data.message.trim()
            : ok
              ? 'Koneksi Google Drive & Spreadsheet aktif!'
              : 'Gagal menghubungkan ke Google Apps Script.') + folderDetail,
      });
    } catch {
      setConnectionState({
        loading: false,
        connected: false,
        message: 'Gagal menghubungi server uji koneksi. Periksa koneksi internet.',
      });
    }
  };

  const handleRequestRoleOrStatusChange = (
    item: PackerRoleItem,
    nextRole: PackerRole,
    nextStatus: 'Aktif' | 'Nonaktif'
  ) => {
    if (item.normalizedPeran === nextRole && item.status === nextStatus) {
      return;
    }
    setRoleRejectionError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setRoleRejectionError('Butuh internet');
      return;
    }
    setPendingRoleChange({
      nama: item.nama,
      oldRole: item.normalizedPeran,
      newRole: nextRole,
      oldStatus: item.status,
      newStatus: nextStatus,
    });
  };

  const confirmExecuteRoleChange = async () => {
    if (!pendingRoleChange) return;
    const change = pendingRoleChange;
    setPendingRoleChange(null);
    setRoleRejectionError(null);

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setRoleRejectionError('Butuh internet');
      return;
    }

    try {
      const res = await fetch('/api/admin/packer-roles', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          nama: change.nama,
          peran: change.newRole,
          status: change.newStatus,
          scriptUrl: configuredUrl,
        }),
      });
      const data = await res.json();
      if (res.ok && data && data.status === 'ok') {
        if (Array.isArray(data.packers)) {
          setPackerRoles(data.packers);
        } else {
          await fetchPackerRoles();
        }
        if (Array.isArray(data.logKejadian) && onSyncLogKejadian) {
          onSyncLogKejadian(data.logKejadian);
        }
        await onRefreshPackerList();
      } else {
        setRoleRejectionError(
          data?.message ||
            'Admin aktif terakhir tidak boleh diubah menjadi Packer atau dinonaktifkan.'
        );
      }
    } catch {
      setRoleRejectionError('Butuh internet');
    }
  };

  const handleUnlockPackerAccount = async (nama: string) => {
    setRoleRejectionError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setRoleRejectionError('Butuh internet');
      return;
    }
    try {
      const res = await fetch('/api/admin/unlock-packer', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ nama, scriptUrl: configuredUrl }),
      });
      const data = await res.json();
      if (res.ok && data && data.status === 'ok') {
        if (Array.isArray(data.packers)) {
          setPackerRoles(data.packers);
        } else {
          await fetchPackerRoles();
        }
      } else {
        setRoleRejectionError(data?.message || 'Gagal membuka kunci akun.');
      }
    } catch {
      setRoleRejectionError('Butuh internet');
    }
  };

  const handleConfirmDeleteInactiveMember = async (nama: string) => {
    setRoleRejectionError(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setRoleRejectionError('Butuh internet');
      setShowDeleteMemberModal(false);
      return;
    }
    setIsDeletingMember(true);
    try {
      const res = await fetch('/api/admin/delete-packer', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          nama,
          scriptUrl: configuredUrl,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data && data.status === 'ok') {
        setShowDeleteMemberModal(false);
        setDetailMemberName(null);
        setDetailPinValue(null);
        if (Array.isArray(data.packers)) {
          setPackerRoles(data.packers);
        } else {
          await fetchPackerRoles();
        }
        if (Array.isArray(data.logKejadian) && onSyncLogKejadian) {
          onSyncLogKejadian(data.logKejadian);
        }
        await onRefreshPackerList();
        showRolesToast(
          'success',
          `Akun ${nama} dihapus. Data scan tetap aman tersimpan.`
        );
      } else {
        setShowDeleteMemberModal(false);
        setRoleRejectionError(
          data?.message || 'Gagal menghapus akun karyawan.'
        );
      }
    } catch {
      setShowDeleteMemberModal(false);
      setRoleRejectionError('Butuh internet');
    } finally {
      setIsDeletingMember(false);
    }
  };

  const handleCopyGAS = async () => {
    try {
      await navigator.clipboard.writeText(GOOGLE_APPS_SCRIPT_CODE);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      setCopiedCode(false);
    }
  };

  const adminInitials = (activePackerName || 'A')
    .trim()
    .split(/\s+/)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('')
    .slice(0, 2);

  const activeDevicesOnly = devicesList.filter((d) => d.aktif === 'Ya');
  const selectedDeviceClean = String(settings.deviceName ?? '').trim();

  // Anggota yang sedang dibuka di Layar Detail Anggota
  const currentDetailMember = detailMemberName
    ? packerRoles.find(
        (p) => p.nama.toLowerCase() === detailMemberName.toLowerCase()
      ) || null
    : null;

  // ============================================================================
  // RENDER SUB-HALAMAN
  // ============================================================================
  if (subPage !== 'main') {
    const subPageTitles: Record<Exclude<SettingsSubPage, 'main'>, string> = {
      google_sheet: 'Google Sheet (Sync Realtime)',
      pancake: 'POS Pancake (Integrasi Order)',
      roles: 'Kelola peran & kunci akun',
      templates: 'Template Google Sheet',
      guide: 'Panduan admin',
      gas_code: 'Kode Apps Script',
    };

    // ==========================================================================
    // LAYAR DETAIL ANGGOTA (di dalam subPage === 'roles' saat nama anggota ditekan)
    // ==========================================================================
    if (subPage === 'roles' && currentDetailMember) {
      const isAccountLocked = Boolean(
        currentDetailMember.isLocked ||
          currentDetailMember.terkunciSampai ||
          currentDetailMember.gagalBerturut >= 5
      );
      const isStatusActive = currentDetailMember.status === 'Aktif';

      return (
        <div
          data-testid="member-detail-screen"
          className="max-w-xl mx-auto pb-12 space-y-4"
        >
          {/* Tombol Kembali "‹ Kelola peran & kunci akun" & Nama Anggota */}
          <div className="pt-1 space-y-1">
            <button
              type="button"
              data-testid="member-detail-back-btn"
              onClick={closeMemberDetailScreen}
              className="min-h-[48px] px-1 -ml-1 inline-flex items-center text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300 font-bold text-sm cursor-pointer"
            >
              <span>‹ Kelola peran &amp; kunci akun</span>
            </button>
            <h1
              data-testid="member-detail-title"
              className="text-xl sm:text-2xl font-black text-neutral-900 dark:text-white tracking-tight"
            >
              {currentDetailMember.nama}
            </h1>
          </div>

          {roleRejectionError && (
            <div
              data-testid="role-update-notice"
              className="rounded-2xl bg-red-950/80 border border-red-500/60 px-4 py-3 text-xs font-bold text-red-200"
            >
              {roleRejectionError}
            </div>
          )}

          {pinUpdateNotice && (
            <div
              data-testid="pin-update-notice"
              className={`rounded-2xl border px-4 py-3 text-xs font-bold flex items-center gap-2 ${
                pinUpdateNotice.type === 'success'
                  ? 'bg-emerald-950/80 border-emerald-500/50 text-emerald-200'
                  : 'bg-amber-950/80 border-amber-500/50 text-amber-200'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{pinUpdateNotice.message}</span>
            </div>
          )}

          {/* 1. Grup KATA SANDI (PIN) */}
          <div className="space-y-1.5">
            <div className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              KATA SANDI (PIN)
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
              <div className="w-full min-h-[56px] px-3.5 py-2.5 flex items-center justify-between gap-2">
                <span className="text-xs sm:text-sm font-medium text-white shrink-0">
                  Kata sandi (PIN)
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span
                    data-testid="member-detail-pin-value"
                    className="font-mono text-sm sm:text-base font-black tracking-wider text-amber-300 bg-slate-950 border border-slate-800 px-2 py-1.5 rounded-lg"
                  >
                    {isLoadingDetailPin
                      ? '••••••'
                      : detailPinValue
                      ? isDetailPinVisible
                        ? detailPinValue
                        : '••••••'
                      : '••••••'}
                  </span>
                  <button
                    type="button"
                    data-testid="toggle-pin-visibility-btn"
                    onClick={() => setIsDetailPinVisible((prev) => !prev)}
                    aria-label={
                      isDetailPinVisible ? 'Sembunyikan PIN' : 'Tampilkan PIN'
                    }
                    title={
                      isDetailPinVisible ? 'Sembunyikan PIN' : 'Tampilkan PIN'
                    }
                    className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 flex items-center justify-center cursor-pointer shrink-0"
                  >
                    {isDetailPinVisible ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                  <button
                    type="button"
                    data-testid="open-change-pin-btn"
                    onClick={() => {
                      setChangePinInput('');
                      setChangePinError(null);
                      setShowConfirmChangePinStep(false);
                      setShowChangePinModal(true);
                    }}
                    className="min-h-[44px] px-3 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 text-xs font-black cursor-pointer shrink-0"
                  >
                    Ubah
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* 2. Grup PERAN */}
          <div className="space-y-1.5">
            <div className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              PERAN
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
              {(['Admin', 'Packer'] as PackerRole[]).map((roleOpt) => {
                const isSelected =
                  currentDetailMember.normalizedPeran === roleOpt;
                return (
                  <button
                    key={roleOpt}
                    type="button"
                    data-testid={`select-role-option-${roleOpt}`}
                    onClick={() =>
                      handleRequestRoleOrStatusChange(
                        currentDetailMember,
                        roleOpt,
                        currentDetailMember.status
                      )
                    }
                    className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between text-sm font-semibold text-white hover:bg-slate-800/60 transition-colors cursor-pointer"
                  >
                    <span>{roleOpt}</span>
                    {isSelected && (
                      <Check className="w-4 h-4 text-amber-400 shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Grup STATUS */}
          <div className="space-y-1.5">
            <div className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              STATUS
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
              <div className="w-full min-h-[54px] px-4 py-2.5 flex items-center justify-between gap-3">
                <span className="text-sm font-medium text-white">
                  Status ({currentDetailMember.status})
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isStatusActive}
                  aria-label="Status anggota"
                  data-testid="member-detail-status-toggle"
                  onClick={() =>
                    handleRequestRoleOrStatusChange(
                      currentDetailMember,
                      currentDetailMember.normalizedPeran,
                      isStatusActive ? 'Nonaktif' : 'Aktif'
                    )
                  }
                  className="min-h-[48px] min-w-[56px] flex items-center justify-end cursor-pointer focus:outline-none"
                >
                  <span
                    className={`relative inline-flex h-7 w-12 shrink-0 rounded-full border-2 transition-colors duration-200 ease-in-out ${
                      isStatusActive
                        ? 'bg-amber-500 border-amber-400'
                        : 'bg-slate-800 border-slate-700'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-slate-950 shadow transition duration-200 ease-in-out my-0.5 ${
                        isStatusActive ? 'translate-x-5' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                </button>
              </div>
            </div>
          </div>

          {/* 4. Grup STATUS KUNCI (Jika akun terkunci) */}
          {isAccountLocked && (
            <div className="space-y-1.5">
              <div className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                STATUS KUNCI
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
                <div className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <span
                      data-testid="member-detail-locked-badge"
                      className="px-2.5 py-1 rounded-md bg-red-500/20 border border-red-500/50 text-red-300 text-xs font-bold"
                    >
                      Terkunci
                    </span>
                    {currentDetailMember.terkunciSampai && (
                      <span className="text-xs font-mono text-slate-400">
                        {currentDetailMember.terkunciSampai}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    data-testid="member-detail-unlock-btn"
                    onClick={() =>
                      void handleUnlockPackerAccount(currentDetailMember.nama)
                    }
                    className="min-h-[44px] px-3.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    <span>Buka kunci</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 5. Grup HAPUS AKUN (Khusus karyawan Nonaktif — riwayat scan tetap aman) */}
          {!isStatusActive &&
            currentDetailMember.nama.toLowerCase() !==
              activePackerName.trim().toLowerCase() && (
              <div className="space-y-1.5">
                <div className="px-3 text-[11px] font-bold uppercase tracking-wider text-red-400">
                  HAPUS AKUN KARYAWAN
                </div>
                <div className="bg-slate-900 border border-red-500/30 rounded-2xl p-4 space-y-3">
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Hapus akun atau nama{' '}
                    <strong className="text-white">
                      {currentDetailMember.nama}
                    </strong>{' '}
                    dari daftar karyawan. Seluruh data packing, penyerahan, dan
                    retur yang pernah mereka scan tetap tersimpan aman.
                  </p>
                  <button
                    type="button"
                    data-testid="member-detail-delete-btn"
                    onClick={() => {
                      setRoleRejectionError(null);
                      setShowDeleteMemberModal(true);
                    }}
                    className="w-full min-h-[46px] px-4 rounded-xl bg-red-600/20 hover:bg-red-600/30 border border-red-500/50 text-red-300 hover:text-red-200 text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Hapus Akun Karyawan</span>
                  </button>
                </div>
              </div>
            )}

          {/* Modal Konfirmasi Hapus Akun Karyawan Nonaktif */}
          {showDeleteMemberModal && (
            <div
              data-testid="confirm-delete-member-modal"
              role="dialog"
              aria-modal="true"
              className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
            >
              <div className="w-full max-w-sm bg-slate-900 border border-red-500/40 rounded-2xl p-5 shadow-2xl space-y-4">
                <div className="space-y-1.5">
                  <h3 className="text-sm font-bold text-white">
                    Hapus akun {currentDetailMember.nama}?
                  </h3>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Hanya akun login dan nama karyawan ini yang akan dihapus.
                    Semua riwayat scan packing, pickup, dan retur yang pernah
                    dikerjakan{' '}
                    <strong className="text-white">tidak akan terhapus</strong>.
                  </p>
                </div>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    data-testid="cancel-delete-member-btn"
                    disabled={isDeletingMember}
                    onClick={() => setShowDeleteMemberModal(false)}
                    className="flex-1 min-h-[48px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    data-testid="confirm-delete-member-btn"
                    disabled={isDeletingMember}
                    onClick={() =>
                      void handleConfirmDeleteInactiveMember(
                        currentDetailMember.nama
                      )
                    }
                    className="flex-1 min-h-[48px] rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-black text-xs cursor-pointer"
                  >
                    {isDeletingMember ? 'Menghapus...' : 'Ya, Hapus Akun'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Modal Ubah Kata Sandi (PIN) */}
          {showChangePinModal && (
            <div
              data-testid="change-pin-modal"
              role="dialog"
              aria-modal="true"
              className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
            >
              <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-2xl space-y-4">
                {!showConfirmChangePinStep ? (
                  <form
                    onSubmit={handleProceedToConfirmChangePin}
                    className="space-y-4"
                  >
                    <div className="text-sm font-bold text-white">
                      Ubah kata sandi (PIN) — {currentDetailMember.nama}
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          data-testid="input-change-pin"
                          value={changePinInput}
                          onChange={(e) => {
                            setChangePinInput(
                              e.target.value.replace(/\D/g, '').slice(0, 6)
                            );
                            setChangePinError(null);
                          }}
                          placeholder="6 digit angka"
                          className="flex-1 min-w-0 w-full h-12 bg-slate-950 border border-slate-700 focus:border-amber-500 rounded-xl px-3 font-mono text-sm sm:text-base font-bold tracking-widest text-white focus:outline-none"
                        />
                        <button
                          type="button"
                          data-testid="generate-random-change-pin-btn"
                          onClick={() => {
                            setChangePinInput(generateRandomValidPin6Digits());
                            setChangePinError(null);
                          }}
                          className="h-12 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                        >
                          <Shuffle className="w-3.5 h-3.5" />
                          <span>Buat acak</span>
                        </button>
                      </div>
                      {changePinError && (
                        <p
                          data-testid="change-pin-error"
                          className="text-xs font-bold text-red-400"
                        >
                          {changePinError}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        data-testid="cancel-change-pin-btn"
                        onClick={() => {
                          setShowChangePinModal(false);
                          setChangePinError(null);
                        }}
                        className="flex-1 min-h-[48px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                      >
                        Batal
                      </button>
                      <button
                        type="submit"
                        data-testid="submit-change-pin-btn"
                        className="flex-1 min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs cursor-pointer"
                      >
                        Simpan
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="space-y-4">
                    <p className="text-sm text-white font-semibold leading-relaxed">
                      Simpan PIN baru untuk {currentDetailMember.nama}?
                    </p>
                    {changePinError && (
                      <p
                        data-testid="change-pin-error"
                        className="text-xs font-bold text-red-400"
                      >
                        {changePinError}
                      </p>
                    )}
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setShowConfirmChangePinStep(false)}
                        className="flex-1 min-h-[48px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                      >
                        Batal
                      </button>
                      <button
                        type="button"
                        data-testid="confirm-save-change-pin-btn"
                        disabled={isSavingChangedPin}
                        onClick={() => void handleConfirmSaveChangedPin()}
                        className="flex-1 min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black text-xs cursor-pointer"
                      >
                        Simpan
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Dialog Konfirmasi Perubahan Peran / Status */}
          {pendingRoleChange && (
            <div
              data-testid="confirm-role-change-modal"
              role="dialog"
              aria-modal="true"
              className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
            >
              <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-2xl space-y-4">
                <p className="text-sm text-white font-semibold leading-relaxed">
                  {pendingRoleChange.oldRole !== pendingRoleChange.newRole
                    ? `Ubah peran ${pendingRoleChange.nama} menjadi ${pendingRoleChange.newRole}?`
                    : `Ubah status ${pendingRoleChange.nama} menjadi ${pendingRoleChange.newStatus}?`}
                </p>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    data-testid="cancel-role-change-btn"
                    onClick={() => setPendingRoleChange(null)}
                    className="flex-1 min-h-[48px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    data-testid="confirm-role-change-btn"
                    onClick={() => void confirmExecuteRoleChange()}
                    className="flex-1 min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs cursor-pointer"
                  >
                    Simpan
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      );
    }

    return (
      <div
        data-testid={`settings-subpage-${subPage}`}
        className="max-w-xl mx-auto pb-12 space-y-4"
      >
        {/* Header Sub-Halaman: Tombol kembali "‹ Pengaturan", Judul Halaman, dan (+) Tambah anggota (khusus roles) */}
        <div className="pt-1 space-y-1">
          <button
            type="button"
            data-testid="settings-back-btn"
            onClick={() => {
              setRoleRejectionError(null);
              setSubPage('main');
            }}
            className="min-h-[48px] px-1 -ml-1 inline-flex items-center text-amber-600 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300 font-bold text-sm cursor-pointer"
          >
            <span>‹ Pengaturan</span>
          </button>
          <div className="flex items-center justify-between gap-2">
            <h1
              data-testid="settings-subpage-title"
              className="text-xl sm:text-2xl font-black text-neutral-900 dark:text-white tracking-tight min-w-0"
            >
              {subPageTitles[subPage]}
            </h1>

            {subPage === 'roles' && (
              <div
                data-testid="roles-header-actions"
                className="flex items-center gap-2 shrink-0"
              >
                {/* Tombol Ikon Segarkan tepat di sebelah kiri "+ Tambah anggota" (seragam dengan halaman Data) */}
                <div className="relative group shrink-0">
                  <button
                    type="button"
                    data-testid="roles-refresh-btn"
                    aria-label="Segarkan"
                    title="Segarkan"
                    disabled={isRefreshingRoles}
                    onClick={() => void handleManualRefreshRoles()}
                    onMouseEnter={() => setShowRolesRefreshTooltip(true)}
                    onMouseLeave={() => setShowRolesRefreshTooltip(false)}
                    onPointerDown={handleRolesRefreshPointerDown}
                    onPointerUp={handleRolesRefreshPointerUpOrLeave}
                    onPointerCancel={handleRolesRefreshPointerUpOrLeave}
                    className="h-10 w-10 rounded-xl border border-neutral-300 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <RefreshCw
                      data-testid="roles-refresh-icon"
                      className={`w-4 h-4 ${
                        isRefreshingRoles ? 'animate-spin text-orange-500' : ''
                      }`}
                    />
                  </button>

                  <span
                    data-testid="roles-refresh-tooltip"
                    role="tooltip"
                    className={`pointer-events-none absolute right-0 -bottom-7 px-2 py-0.5 rounded-md bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 text-[10px] font-semibold whitespace-nowrap shadow-md transition-opacity z-30 ${
                      showRolesRefreshTooltip
                        ? 'opacity-100'
                        : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    Segarkan
                  </span>
                </div>

                <button
                  type="button"
                  data-testid="open-add-member-btn"
                  onClick={() => {
                    setNewMemberName('');
                    setNewMemberPin('');
                    setNewMemberRole('Packer');
                    setAddMemberError(null);
                    setShowAddMemberModal(true);
                  }}
                  className="h-10 px-3 sm:px-3.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                  <span>Tambah anggota</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Notifikasi Toast Singkat Hasil Refresh Daftar Anggota */}
        {subPage === 'roles' && rolesRefreshToast && (
          <div
            data-testid="roles-refresh-toast"
            data-toast-type={rolesRefreshToast.type}
            role="status"
            aria-live="polite"
            className={`fixed bottom-20 lg:bottom-6 right-4 z-50 px-3.5 py-2 rounded-xl border text-xs font-semibold shadow-lg inline-flex items-center gap-2 transition-all ${
              rolesRefreshToast.type === 'error'
                ? 'bg-red-600 border-red-500 text-white'
                : 'bg-neutral-900 dark:bg-neutral-100 border-neutral-800 dark:border-neutral-200 text-white dark:text-neutral-900'
            }`}
          >
            {rolesRefreshToast.type === 'error' ? (
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 dark:text-emerald-600 shrink-0" />
            )}
            <span>{rolesRefreshToast.message}</span>
          </div>
        )}

        {/* 1. SUB-HALAMAN: KELOLA PERAN & KUNCI AKUN */}
        {subPage === 'roles' && (
          <div className="space-y-3">
            {roleRejectionError && (
              <div
                data-testid="role-update-notice"
                className="rounded-2xl bg-red-950/80 border border-red-500/60 px-4 py-3 text-xs font-bold text-red-200"
              >
                {roleRejectionError}
              </div>
            )}

            <div
              data-testid="roles-list-card"
              className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800"
            >
              {packerRoles.map((item) => {
                const isAccountLocked = Boolean(
                  item.isLocked || item.terkunciSampai || item.gagalBerturut >= 5
                );
                return (
                  <React.Fragment key={item.nama}>
                    <button
                      type="button"
                      data-testid={`packer-role-row-${item.nama}`}
                      onClick={() => void handleOpenMemberDetail(item)}
                      className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-sm font-bold text-white truncate">
                          {item.nama}
                        </span>
                        <span
                          className={`text-[11px] font-semibold ${
                            item.status === 'Aktif'
                              ? 'text-slate-400'
                              : 'text-slate-500'
                          }`}
                        >
                          {item.status}
                        </span>
                        {isAccountLocked && (
                          <span
                            data-testid={`locked-badge-${item.nama}`}
                            className="px-2 py-0.5 rounded-md bg-red-500/20 border border-red-500/50 text-red-300 text-[11px] font-bold"
                          >
                            Terkunci
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          data-testid={`role-value-${item.nama}`}
                          className="text-sm text-slate-300 font-semibold"
                        >
                          {item.normalizedPeran}
                        </span>
                        <span className="text-slate-500 text-lg leading-none">
                          ›
                        </span>
                      </div>
                    </button>

                    {isAccountLocked && (
                      <button
                        type="button"
                        data-testid={`unlock-packer-btn-${item.nama}`}
                        onClick={() => void handleUnlockPackerAccount(item.nama)}
                        className="w-full min-h-[52px] px-4 py-2.5 bg-slate-950/60 hover:bg-slate-800/50 flex items-center justify-between text-left transition-colors cursor-pointer"
                      >
                        <span className="text-sm font-bold text-amber-400 flex items-center gap-2">
                          <Unlock className="w-4 h-4" />
                          <span>Buka kunci ({item.nama})</span>
                        </span>
                        <span className="text-xs font-mono text-red-300">
                          {item.terkunciSampai || 'Terkunci'}
                        </span>
                      </button>
                    )}
                  </React.Fragment>
                );
              })}
            </div>

            {/* Modal (+) Tambah Anggota */}
            {showAddMemberModal && (
              <div
                data-testid="add-member-modal"
                role="dialog"
                aria-modal="true"
                className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
              >
                <form
                  onSubmit={handleAddMemberSubmit}
                  className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-2xl space-y-4"
                >
                  <div className="text-sm font-bold text-white">
                    Tambah anggota
                  </div>

                  {/* Nama */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="input-new-member-name"
                      className="block text-xs font-bold text-slate-300"
                    >
                      Nama
                    </label>
                    <input
                      id="input-new-member-name"
                      type="text"
                      maxLength={30}
                      data-testid="input-new-member-name"
                      value={newMemberName}
                      onChange={(e) => {
                        setNewMemberName(e.target.value);
                        setAddMemberError(null);
                      }}
                      placeholder="2 sampai 30 karakter"
                      className="w-full h-12 bg-slate-950 border border-slate-700 focus:border-amber-500 rounded-xl px-3.5 text-sm font-bold text-white focus:outline-none"
                    />
                  </div>

                  {/* Kata sandi (PIN 6 digit) + Tombol "Buat acak" */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="input-new-member-pin"
                      className="block text-xs font-bold text-slate-300"
                    >
                      Kata sandi (PIN 6 digit)
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="input-new-member-pin"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        data-testid="input-new-member-pin"
                        value={newMemberPin}
                        onChange={(e) => {
                          setNewMemberPin(
                            e.target.value.replace(/\D/g, '').slice(0, 6)
                          );
                          setAddMemberError(null);
                        }}
                        placeholder="6 digit angka"
                        className="flex-1 min-w-0 w-full h-12 bg-slate-950 border border-slate-700 focus:border-amber-500 rounded-xl px-3 font-mono text-sm sm:text-base font-bold tracking-widest text-white focus:outline-none"
                      />
                      <button
                        type="button"
                        data-testid="generate-random-pin-btn"
                        onClick={() => {
                          setNewMemberPin(generateRandomValidPin6Digits());
                          setAddMemberError(null);
                        }}
                        className="h-12 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        <Shuffle className="w-3.5 h-3.5" />
                        <span>Buat acak</span>
                      </button>
                    </div>
                  </div>

                  {/* Peran (Packer bawaan, atau Admin) */}
                  <div className="space-y-1.5">
                    <span className="block text-xs font-bold text-slate-300">
                      Peran
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      {(['Packer', 'Admin'] as PackerRole[]).map((roleOpt) => {
                        const active = newMemberRole === roleOpt;
                        return (
                          <button
                            key={roleOpt}
                            type="button"
                            data-testid={`select-new-member-role-${roleOpt}`}
                            onClick={() => setNewMemberRole(roleOpt)}
                            className={`min-h-[48px] rounded-xl font-bold text-xs border flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                              active
                                ? 'bg-amber-500/20 border-amber-400 text-amber-300'
                                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                            }`}
                          >
                            <span>{roleOpt}</span>
                            {active && <Check className="w-3.5 h-3.5" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {addMemberError && (
                    <p
                      data-testid="add-member-error"
                      className="text-xs font-bold text-red-400"
                    >
                      {addMemberError}
                    </p>
                  )}

                  <div className="flex items-center gap-2.5 pt-1">
                    <button
                      type="button"
                      data-testid="cancel-add-member-btn"
                      onClick={() => {
                        setShowAddMemberModal(false);
                        setAddMemberError(null);
                      }}
                      className="flex-1 min-h-[48px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={isSavingNewMember}
                      data-testid="save-add-member-btn"
                      className="flex-1 min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black text-xs cursor-pointer"
                    >
                      Simpan
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        )}

        {/* 2. SUB-HALAMAN: TEMPLATE GOOGLE SHEET */}
        {subPage === 'templates' && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
            <button
              type="button"
              data-testid="download-template-data-packing-btn"
              onClick={() => downloadTemplateCsv('data_order')}
              className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
            >
              <span className="text-sm font-semibold text-white">
                Data Packing (9 kolom)
              </span>
              <Download className="w-4 h-4 text-amber-400 shrink-0" />
            </button>

            <button
              type="button"
              data-testid="download-template-data-pickup-btn"
              onClick={() => downloadTemplateCsv('data_pickup')}
              className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
            >
              <span className="text-sm font-semibold text-white">
                Data Pickup / Penyerahan (9 kolom)
              </span>
              <Download className="w-4 h-4 text-amber-400 shrink-0" />
            </button>

            <button
              type="button"
              data-testid="download-template-data-retur-btn"
              onClick={() => downloadTemplateCsv('data_retur')}
              className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
            >
              <span className="text-sm font-semibold text-white">
                Data Retur (11 kolom)
              </span>
              <Download className="w-4 h-4 text-amber-400 shrink-0" />
            </button>

            <button
              type="button"
              data-testid="download-template-daftar-perangkat-btn"
              onClick={() => downloadTemplateCsv('daftar_perangkat')}
              className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
            >
              <span className="text-sm font-semibold text-white">
                Daftar Perangkat (3 kolom)
              </span>
              <Download className="w-4 h-4 text-amber-400 shrink-0" />
            </button>

            <button
              type="button"
              data-testid="download-template-daftar-packer-btn"
              onClick={() => downloadTemplateCsv('daftar_packer')}
              className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
            >
              <span className="text-sm font-semibold text-white">
                Daftar Packer (8 kolom)
              </span>
              <Download className="w-4 h-4 text-amber-400 shrink-0" />
            </button>

            <button
              type="button"
              data-testid="download-template-log-login-btn"
              onClick={() => downloadTemplateCsv('log_login')}
              className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
            >
              <span className="text-sm font-semibold text-white">
                Log Login (5 kolom)
              </span>
              <Download className="w-4 h-4 text-amber-400 shrink-0" />
            </button>

            <button
              type="button"
              data-testid="download-template-log-kejadian-btn"
              onClick={() => downloadTemplateCsv('log_kejadian')}
              className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
            >
              <span className="text-sm font-semibold text-white">
                Log Kejadian (6 kolom)
              </span>
              <Download className="w-4 h-4 text-amber-400 shrink-0" />
            </button>

            <button
              type="button"
              data-testid="download-template-pola-nomor-btn"
              onClick={() => downloadTemplateCsv('pola_nomor')}
              className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
            >
              <span className="text-sm font-semibold text-white">
                Pola Nomor (6 kolom)
              </span>
              <Download className="w-4 h-4 text-amber-400 shrink-0" />
            </button>
          </div>
        )}

        {/* 3. SUB-HALAMAN: PANDUAN ADMIN (Accordion) */}
        {subPage === 'guide' && (
          <div
            data-testid="admin-short-guide-card"
            className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800"
          >
            {GUIDE_ACCORDION_ITEMS.map((item) => {
              const isOpen = openGuideId === item.id;
              return (
                <div key={item.id}>
                  <button
                    type="button"
                    data-testid={`guide-accordion-btn-${item.id}`}
                    onClick={() =>
                      setOpenGuideId((prev) =>
                        prev === item.id ? null : item.id
                      )
                    }
                    className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
                  >
                    <span className="text-sm font-semibold text-white">
                      {item.title}
                    </span>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
                        isOpen ? 'rotate-180 text-amber-400' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div
                      data-testid={`guide-accordion-panel-${item.id}`}
                      className="px-4 pb-4 pt-1 text-xs text-slate-300 leading-relaxed bg-slate-950/50"
                    >
                      {item.content}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* 4. SUB-HALAMAN: KODE APPS SCRIPT */}
        {subPage === 'gas_code' && (
          <div className="space-y-3">
            <div
              data-testid="gas-deploy-notice-card"
              className={`rounded-2xl border p-4 space-y-2 ${
                gasSchemaStatus?.outdated || connectionState.outdated
                  ? 'bg-amber-950/40 border-amber-500/60'
                  : 'bg-slate-900 border-slate-800'
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h3 className="text-xs font-bold uppercase tracking-wider text-amber-300">
                  {gasSchemaStatus?.outdated || connectionState.outdated
                    ? 'Wajib Perbarui Kode di Google Sheet Anda'
                    : `Template Skema Terbaru (${EXPECTED_GAS_SCHEMA_VERSION})`}
                </h3>
                <span className="text-[11px] font-mono text-slate-300 bg-slate-950 border border-slate-800 px-2 py-0.5 rounded-md">
                  8 Tab • Data Packing 9 Kolom
                </span>
              </div>
              <ol className="list-decimal list-inside text-xs text-slate-200 space-y-1 leading-relaxed">
                <li>
                  Tekan <strong>Salin Kode</strong> di bawah ini (mencakup kolom{' '}
                  <strong>Product</strong>, <strong>Ceklis Produk</strong>, tab{' '}
                  <strong>Data Pickup</strong>, dan tab{' '}
                  <strong>Data Retur</strong>).
                </li>
                <li>
                  Buka Google Sheet Anda &rarr;{' '}
                  <strong>Extensions &gt; Apps Script</strong>, ganti seluruh kode lama
                  lalu tekan <strong>Simpan (Ctrl+S)</strong>.
                </li>
                <li>
                  Klik{' '}
                  <strong>
                    Deploy &gt; Manage deployments &gt; ikon Edit &gt; Version: New
                    version &gt; Deploy
                  </strong>{' '}
                  agar Google Sheet langsung ter-update.
                </li>
              </ol>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
              <button
                type="button"
                data-testid="copy-gas-code-btn"
                onClick={() => void handleCopyGAS()}
                className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
              >
                <span className="text-sm font-bold text-amber-400">
                  {copiedCode ? 'Kode Disalin' : 'Salin Kode'}
                </span>
                {copiedCode ? (
                  <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <Copy className="w-4 h-4 text-amber-400 shrink-0" />
                )}
              </button>

              <a
                href="https://sheets.new"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="create-new-sheet-link"
                className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
              >
                <span className="text-sm font-semibold text-white">
                  Buat Sheet Baru
                </span>
                <ExternalLink className="w-4 h-4 text-slate-400 shrink-0" />
              </a>

              <button
                type="button"
                data-testid="toggle-view-gas-code-row"
                onClick={() => setShowGasCodeBox((prev) => !prev)}
                className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
              >
                <span className="text-sm font-semibold text-white">
                  Lihat kode
                </span>
                <ChevronDown
                  className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
                    showGasCodeBox ? 'rotate-180 text-amber-400' : ''
                  }`}
                />
              </button>
            </div>

            {showGasCodeBox && (
              <pre
                data-testid="gas-code-pre"
                className="bg-slate-900 border border-slate-800 rounded-2xl p-4 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-96 leading-relaxed"
              >
                {GOOGLE_APPS_SCRIPT_CODE}
              </pre>
            )}
          </div>
        )}

        {/* 0. SUB-HALAMAN: GOOGLE SHEET (SYNC REALTIME) */}
        {subPage === 'google_sheet' && (
          <GoogleSheetSyncPanel
            sessionToken={sessionToken}
            sheetInfo={effectiveSheetInfo}
            onSheetInfoChange={handleSheetInfoUpdate}
            hasExternalGas={isExternalGasUrl(configuredUrl)}
            gasSchemaStatus={gasSchemaStatus}
            onOpenGasCode={() => setSubPage('gas_code')}
            gasConnectionState={connectionState}
            onTestGasConnection={handleTestWebAppConnection}
            onDataSynced={async () => {
              await onRefreshOrderRows();
              await onRefreshDevices();
              await onRefreshPackerList();
            }}
          />
        )}

        {/* 0B. SUB-HALAMAN: POS PANCAKE (INTEGRASI ORDER) */}
        {subPage === 'pancake' && (
          <PancakePosPanel
            sessionToken={sessionToken}
            initialConfig={pancakeConfig}
            onStatusChange={setPancakeConfig}
            onOrdersSynced={onRefreshOrderRows}
            onSessionInvalid={onSessionInvalid}
          />
        )}

      </div>
    );
  }

  // ============================================================================
  // RENDER HALAMAN UTAMA PENGATURAN (DAFTAR BARIS BERGRUP)
  // ============================================================================
  return (
    <div
      data-testid="settings-main-page"
      className="max-w-xl mx-auto pb-12 space-y-5"
    >
      {/* [AWAL BAGIAN YANG DIGANTI DI SetupGuideAndGASView.tsx: Tombol Kembali "‹" di Atas Halaman Pengaturan & Avatar Foto Profil] */}
      <div className="pt-1 flex items-center gap-2">
        {onBackToApp && (
          <button
            type="button"
            data-testid="settings-main-back-btn"
            onClick={onBackToApp}
            aria-label="Kembali"
            title="Kembali"
            className="min-w-[48px] min-h-[48px] -ml-2 px-2.5 rounded-xl inline-flex items-center justify-center text-amber-600 hover:text-amber-700 hover:bg-neutral-200/70 dark:text-amber-400 dark:hover:text-amber-300 dark:hover:bg-slate-900 font-black text-2xl leading-none cursor-pointer transition-colors"
          >
            <span>‹</span>
          </button>
        )}
        <h1
          data-testid="settings-main-title"
          className="text-2xl font-black text-neutral-900 dark:text-white tracking-tight"
        >
          Pengaturan
        </h1>
      </div>

      {/* 1. Baris Profil: Lingkaran foto profil / inisial, nama admin yang login, dan label kecil "Admin" */}
      <div
        data-testid="settings-profile-row"
        className="bg-slate-900 border border-slate-800 rounded-2xl px-4 py-3 min-h-[60px] flex items-center gap-3.5"
      >
        {profilePhotoUrl ? (
          <img
            src={profilePhotoUrl}
            alt={`Foto profil ${activePackerName}`}
            data-testid="settings-profile-photo-img"
            className="w-10 h-10 rounded-full object-cover border border-slate-700 shrink-0"
          />
        ) : (
          <div
            data-testid="settings-profile-initials"
            style={{
              backgroundColor: getConsistentAvatarColor(activePackerName).hex,
            }}
            className="w-10 h-10 rounded-full border border-slate-700 flex items-center justify-center text-sm font-black text-white shrink-0 select-none"
          >
            {getAvatarInitials(activePackerName) || adminInitials}
          </div>
        )}
        <div className="min-w-0 flex-1 flex items-center justify-between gap-2">
          <span className="text-sm font-bold text-white truncate">
            {activePackerName}
          </span>
          <span className="text-xs font-semibold text-slate-400 shrink-0">
            Admin
          </span>
        </div>
      </div>
      {/* [AKHIR BAGIAN YANG DIGANTI DI SetupGuideAndGASView.tsx: Tombol Kembali "‹" di Atas Halaman Pengaturan & Avatar Foto Profil] */}

      {/* 2. Grup REKAMAN */}
      <div className="space-y-1.5">
        <div className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
          REKAMAN
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
          {/* Resolusi video — dikunci di 1080p Full HD (HQ) */}
          <div
            data-testid="row-video-resolution"
            data-locked="true"
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left"
          >
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-white">
                Resolusi video
              </span>
              <span
                data-testid="badge-video-resolution-locked"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-semibold text-slate-300"
              >
                <Lock className="w-2.5 h-2.5 text-amber-400" />
                <span>Terkunci</span>
              </span>
            </div>
            <span
              data-testid="value-video-resolution"
              className="text-sm text-slate-300 font-semibold shrink-0"
            >
              1080p Full HD (HQ)
            </span>
          </div>

          {/* Batas durasi rekaman */}
          <button
            type="button"
            data-testid="row-max-duration"
            onClick={() => {
              setTempDuration(settings.maxDurationMinutes);
              setActiveSheet('duration');
            }}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
          >
            <span className="text-sm font-medium text-white">
              Batas durasi rekaman
            </span>
            <span
              data-testid="value-max-duration"
              className="text-sm text-slate-400 font-medium shrink-0"
            >
              {settings.maxDurationMinutes} menit
            </span>
          </button>

          {/* Jeda anti-dobel scan */}
          <button
            type="button"
            data-testid="row-scan-cooldown"
            onClick={() => {
              setTempCooldown(settings.scanCooldownSeconds);
              setActiveSheet('cooldown');
            }}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
          >
            <span className="text-sm font-medium text-white">
              Jeda anti-dobel scan
            </span>
            <span
              data-testid="value-scan-cooldown"
              className="text-sm text-slate-400 font-medium shrink-0"
            >
              {settings.scanCooldownSeconds} detik
            </span>
          </button>

          {/* Bunyi scan: toggle (aktif secara default) */}
          <div
            data-testid="row-sound-toggle"
            className="w-full min-h-[54px] px-4 py-2.5 flex items-center justify-between gap-3"
          >
            <span className="text-sm font-medium text-white">Bunyi scan</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.enableSound}
              aria-label="Bunyi scan"
              data-testid="settings-sound-toggle"
              onClick={() =>
                onUpdateSettings({ enableSound: !settings.enableSound })
              }
              className="min-h-[48px] min-w-[56px] flex items-center justify-end cursor-pointer focus:outline-none"
            >
              <span
                className={`relative inline-flex h-7 w-12 shrink-0 rounded-full border-2 transition-colors duration-200 ease-in-out ${
                  settings.enableSound
                    ? 'bg-amber-500 border-amber-400'
                    : 'bg-slate-800 border-slate-700'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-slate-950 shadow transition duration-200 ease-in-out my-0.5 ${
                    settings.enableSound ? 'translate-x-5' : 'translate-x-0.5'
                  }`}
                />
              </span>
            </button>
          </div>

          {/* Hentikan lewat scan ulang: toggle (AKTIF secara default dengan Scan Ulang Pintar anti-berhenti mendadak) */}
          <div
            data-testid="row-stop-by-scan-toggle"
            className="w-full min-h-[58px] px-4 py-2.5 flex items-center justify-between gap-3"
          >
            <div className="min-w-0 pr-1">
              <div className="text-sm font-medium text-white">
                Hentikan lewat scan ulang
              </div>
              <div className="text-[11px] text-slate-400 leading-snug mt-0.5">
                {settings.stopByScanEnabled
                  ? 'Scan ulang pintar: label aman tampil penuh di awal, tahan ~1 detik saat selesai'
                  : 'Nonaktif — akhiri rekaman hanya lewat tombol Stop di layar'}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(settings.stopByScanEnabled)}
              aria-label="Hentikan lewat scan ulang"
              data-testid="settings-stop-by-scan-toggle"
              onClick={() =>
                onUpdateSettings({
                  stopByScanEnabled: !settings.stopByScanEnabled,
                })
              }
              className="min-h-[48px] min-w-[56px] flex items-center justify-end cursor-pointer focus:outline-none shrink-0"
            >
              <span
                className={`relative inline-flex h-7 w-12 shrink-0 rounded-full border-2 transition-colors duration-200 ease-in-out ${
                  settings.stopByScanEnabled
                    ? 'bg-amber-500 border-amber-400'
                    : 'bg-slate-800 border-slate-700'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-slate-950 shadow transition duration-200 ease-in-out my-0.5 ${
                    settings.stopByScanEnabled
                      ? 'translate-x-5'
                      : 'translate-x-0.5'
                  }`}
                />
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* 3. Grup PERANGKAT (Dropdown bottom sheet + tombol (+) Tambah perangkat + ⋯ Nonaktifkan) */}
      <div className="space-y-1.5">
        <div className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
          PERANGKAT
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
          <button
            type="button"
            data-testid="row-device-name"
            onClick={() => {
              setDeviceActionError(null);
              setOpenDeviceMenuName(null);
              setActiveSheet('device_name');
            }}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
          >
            <span className="text-sm font-medium text-white">
              Nama perangkat
            </span>
            <div className="flex items-center gap-2 min-w-0 shrink-0">
              {selectedDeviceClean ? (
                <span
                  data-testid="value-device-name"
                  className="text-sm text-slate-300 font-medium truncate max-w-[180px]"
                >
                  {selectedDeviceClean}
                </span>
              ) : (
                <span
                  data-testid="value-device-name"
                  className="text-sm text-red-400 font-bold"
                >
                  Belum dipilih
                </span>
              )}
              <span className="text-slate-500 text-lg leading-none">›</span>
            </div>
          </button>
        </div>
      </div>

      {/* 4. Grup GOOGLE */}
      <div className="space-y-1.5">
        <div className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
          GOOGLE
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
          {/* Google Sheet (Sync Realtime) › */}
          <button
            type="button"
            data-testid="nav-subpage-google-sheet-btn"
            onClick={() => setSubPage('google_sheet')}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
          >
            <div className="min-w-0">
              <div className="text-sm font-medium text-white">
                Google Sheet (Sync Realtime)
              </div>
              {effectiveSheetInfo?.connected &&
                effectiveSheetInfo.spreadsheetTitle && (
                  <div className="text-[11px] text-slate-400 truncate max-w-[200px]">
                    {effectiveSheetInfo.spreadsheetTitle}
                  </div>
                )}
            </div>
            <div className="inline-flex items-center gap-2 shrink-0">
              <span
                data-testid="google-sheet-status-text"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300"
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    effectiveSheetInfo?.realtimeActive ||
                    isExternalGasUrl(configuredUrl)
                      ? 'bg-emerald-400'
                      : effectiveSheetInfo?.connected
                        ? 'bg-amber-400'
                        : 'bg-slate-500'
                  }`}
                />
                <span>
                  {effectiveSheetInfo?.realtimeActive
                    ? 'Aktif'
                    : isExternalGasUrl(configuredUrl)
                      ? 'Aktif (Apps Script)'
                      : effectiveSheetInfo?.connected
                        ? 'Masuk ulang'
                        : 'Belum terhubung'}
                </span>
              </span>
              <span className="text-slate-500 text-lg leading-none">›</span>
            </div>
          </button>

          {/* Folder utama Drive */}
          <button
            type="button"
            data-testid="row-drive-folder"
            onClick={() => {
              setTempDriveFolder(settings.driveRootFolderName);
              setTempDriveFolderId(settings.driveRootFolderId || '');
              setDriveFolderError(null);
              setActiveSheet('drive_folder');
            }}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
          >
            <div className="min-w-0">
              <div className="text-sm font-medium text-white shrink-0">
                Folder utama Drive
              </div>
              {settings.driveRootFolderId && (
                <div
                  data-testid="value-drive-folder-id"
                  className="text-[11px] font-mono text-emerald-400 truncate mt-0.5"
                >
                  ID: {formatDriveFolderIdShort(settings.driveRootFolderId)}
                </div>
              )}
            </div>
            <span
              data-testid="value-drive-folder"
              className="text-sm text-slate-400 font-medium truncate max-w-[170px]"
            >
              {settings.driveRootFolderName}
            </span>
          </button>

          {/* Koneksi Apps Script */}
          <button
            type="button"
            data-testid="test-connection-btn"
            onClick={() => void handleTestWebAppConnection()}
            disabled={connectionState.loading}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
          >
            <span className="text-sm font-medium text-white">
              Koneksi Apps Script
            </span>
            <span
              data-testid="gas-config-status-text"
              className="inline-flex items-center gap-2 text-sm text-slate-300 font-medium shrink-0"
            >
              {connectionState.loading ? (
                <RefreshCw className="w-4 h-4 text-amber-400 animate-spin" />
              ) : (
                <span
                  className={`w-2.5 h-2.5 rounded-full ${
                    connectionState.outdated || gasSchemaStatus?.outdated
                      ? 'bg-amber-400'
                      : connectionState.connected
                        ? 'bg-emerald-400'
                        : 'bg-red-500'
                  }`}
                />
              )}
              <span>
                {connectionState.outdated || gasSchemaStatus?.outdated
                  ? 'Perlu Update Skrip'
                  : connectionState.connected
                    ? 'Terhubung'
                    : 'Tidak terhubung'}
              </span>
            </span>
          </button>
        </div>

        {(connectionState.outdated || gasSchemaStatus?.outdated) && (
          <div
            data-testid="settings-gas-outdated-banner"
            className="rounded-2xl bg-amber-950/50 border border-amber-500/50 px-4 py-3 space-y-2"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-xs font-bold text-amber-200">
                  Apps Script eksternal masih versi lama
                </p>
                <p className="text-[11px] text-amber-100/90 leading-relaxed">
                  Perbarui Kode Apps Script &amp; pilih{' '}
                  <strong>Deploy &gt; Edit &gt; New version</strong> di Google Sheet
                  agar kolom <strong>Product</strong>,{' '}
                  <strong>Ceklis Produk</strong>, tab <strong>Data Pickup</strong>,
                  dan <strong>Data Retur</strong> otomatis muncul.
                </p>
              </div>
            </div>
            <button
              type="button"
              data-testid="settings-open-gas-code-upgrade-btn"
              onClick={() => setSubPage('gas_code')}
              className="w-full min-h-[40px] px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold transition-colors cursor-pointer"
            >
              Perbarui Kode Apps Script ›
            </button>
          </div>
        )}
      </div>

      {/* 4B. Grup INTEGRASI POS */}
      <div className="space-y-1.5">
        <div className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
          INTEGRASI POS
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
          <button
            type="button"
            data-testid="nav-subpage-pancake-btn"
            onClick={() => setSubPage('pancake')}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
          >
            <div className="min-w-0">
              <div className="text-sm font-medium text-white">
                POS Pancake (Integrasi Order)
              </div>
              {pancakeConfig?.connected && pancakeConfig.shopId && (
                <div className="text-[11px] text-slate-400 truncate max-w-[200px]">
                  Shop #{pancakeConfig.shopId}
                </div>
              )}
            </div>
            <div className="inline-flex items-center gap-2 shrink-0">
              <span
                data-testid="pancake-nav-status-text"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300"
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    pancakeConfig?.connected
                      ? 'bg-emerald-400'
                      : isLoadingPancakeStatus
                        ? 'bg-amber-400 animate-pulse'
                        : 'bg-slate-500'
                  }`}
                />
                <span>
                  {pancakeConfig?.connected
                    ? 'Terhubung'
                    : isLoadingPancakeStatus
                      ? 'Memeriksa...'
                      : 'Belum terhubung'}
                </span>
              </span>
              <span className="text-slate-500 text-lg leading-none">›</span>
            </div>
          </button>
        </div>
      </div>

      {/* 5. Grup PENGGUNA */}
      <div className="space-y-1.5">
        <div className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
          PENGGUNA
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
          <button
            type="button"
            data-testid="nav-subpage-roles-btn"
            onClick={() => {
              setRoleRejectionError(null);
              closeMemberDetailScreen();
              setSubPage('roles');
            }}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
          >
            <span className="text-sm font-medium text-white">
              Kelola peran &amp; kunci akun
            </span>
            <span className="text-slate-500 text-lg leading-none">›</span>
          </button>
        </div>
      </div>

      {/* 6. Grup LANJUTAN */}
      <div className="space-y-1.5">
        <div className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
          LANJUTAN
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
          {/* Template Google Sheet › */}
          <button
            type="button"
            data-testid="nav-subpage-templates-btn"
            onClick={() => setSubPage('templates')}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
          >
            <span className="text-sm font-medium text-white">
              Template Google Sheet
            </span>
            <span className="text-slate-500 text-lg leading-none">›</span>
          </button>

          {/* Panduan admin › */}
          <button
            type="button"
            data-testid="nav-subpage-guide-btn"
            onClick={() => setSubPage('guide')}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
          >
            <span className="text-sm font-medium text-white">
              Panduan admin
            </span>
            <span className="text-slate-500 text-lg leading-none">›</span>
          </button>

          {/* Kode Apps Script › */}
          <button
            type="button"
            data-testid="nav-subpage-gas-code-btn"
            onClick={() => setSubPage('gas_code')}
            className="w-full min-h-[54px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/60 transition-colors cursor-pointer"
          >
            <span className="text-sm font-medium text-white">
              Kode Apps Script
            </span>
            <span className="text-slate-500 text-lg leading-none">›</span>
          </button>
        </div>
      </div>

      {/* =====================================================================
          BOTTOM SHEET / DIALOG PEMILIH NILAI & KONFIRMASI
          ===================================================================== */}

      {/* 1. Bottom Sheet Pilihan Resolusi Video */}
      {activeSheet === 'resolution' && (
        <div
          data-testid="sheet-video-resolution"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div className="w-full max-w-md bg-slate-900 border-t sm:border border-slate-800 rounded-t-3xl sm:rounded-3xl p-4 space-y-3 shadow-2xl">
            <div className="px-2 pt-1 flex items-center justify-between">
              <span className="text-sm font-bold text-white">
                Resolusi video
              </span>
              <button
                type="button"
                onClick={() => setActiveSheet(null)}
                className="min-h-[40px] px-2 text-xs font-bold text-slate-400 hover:text-white cursor-pointer"
              >
                Tutup
              </button>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800">
              {(
                [
                  { value: '1080p', label: '1080p Full HD (HQ · Disarankan)' },
                  { value: '720p', label: '720p HD' },
                  { value: '480p', label: '480p SD (Hemat data)' },
                ] as const
              ).map((opt) => {
                const isSelected = settings.videoResolution === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`resolution-option-${opt.value}`}
                    onClick={() => {
                      onUpdateSettings({ videoResolution: opt.value });
                      setActiveSheet(null);
                    }}
                    className="w-full min-h-[54px] px-4 flex items-center justify-between text-sm font-semibold text-white hover:bg-slate-800/60 cursor-pointer"
                  >
                    <span>{opt.label}</span>
                    {isSelected && <Check className="w-4 h-4 text-amber-400" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 2. Pemilih Angka: Batas Durasi Rekaman (Menit) */}
      {activeSheet === 'duration' && (
        <div
          data-testid="sheet-max-duration"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-2xl">
            <div className="text-sm font-bold text-white">
              Batas durasi rekaman (menit)
            </div>
            <input
              type="number"
              min={1}
              max={60}
              data-testid="input-max-duration"
              value={tempDuration}
              onChange={(e) =>
                setTempDuration(
                  Math.min(60, Math.max(1, Number(e.target.value) || 1))
                )
              }
              className="w-full h-12 bg-slate-950 border border-slate-700 focus:border-amber-500 rounded-xl px-3.5 text-sm font-bold text-white focus:outline-none"
            />
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setActiveSheet(null)}
                className="flex-1 min-h-[48px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                data-testid="save-max-duration-btn"
                onClick={() => {
                  onUpdateSettings({
                    maxDurationMinutes: Math.min(
                      60,
                      Math.max(1, Number(tempDuration) || 10)
                    ),
                  });
                  setActiveSheet(null);
                }}
                className="flex-1 min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs cursor-pointer"
              >
                Simpan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3. Pemilih Angka: Jeda Anti-Dobel Scan (Detik) */}
      {activeSheet === 'cooldown' && (
        <div
          data-testid="sheet-scan-cooldown"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-2xl">
            <div className="text-sm font-bold text-white">
              Jeda anti-dobel scan (detik)
            </div>
            <input
              type="number"
              min={1}
              max={10}
              data-testid="input-scan-cooldown"
              value={tempCooldown}
              onChange={(e) =>
                setTempCooldown(
                  Math.min(10, Math.max(1, Number(e.target.value) || 1))
                )
              }
              className="w-full h-12 bg-slate-950 border border-slate-700 focus:border-amber-500 rounded-xl px-3.5 text-sm font-bold text-white focus:outline-none"
            />
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setActiveSheet(null)}
                className="flex-1 min-h-[48px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                data-testid="save-scan-cooldown-btn"
                onClick={() => {
                  onUpdateSettings({
                    scanCooldownSeconds: Math.min(
                      10,
                      Math.max(1, Number(tempCooldown) || 3)
                    ),
                  });
                  setActiveSheet(null);
                }}
                className="flex-1 min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs cursor-pointer"
              >
                Simpan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. Bottom Sheet Pilihan Nama Perangkat + Tombol (+) Tambah Perangkat + Menu ⋯ Nonaktifkan */}
      {activeSheet === 'device_name' && (
        <div
          data-testid="sheet-device-name"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div className="w-full max-w-md bg-slate-900 border-t sm:border border-slate-800 rounded-t-3xl sm:rounded-3xl p-4 space-y-3 shadow-2xl">
            <div className="px-2 pt-1 flex items-center justify-between">
              <span className="text-sm font-bold text-white">
                Nama perangkat
              </span>
              <button
                type="button"
                data-testid="close-device-sheet-btn"
                onClick={() => {
                  setOpenDeviceMenuName(null);
                  setDeviceActionError(null);
                  setActiveSheet(null);
                }}
                className="min-h-[40px] px-2 text-xs font-bold text-slate-400 hover:text-white cursor-pointer"
              >
                Tutup
              </button>
            </div>

            {/* Tombol (+) "Tambah perangkat" di bagian atas daftar */}
            <button
              type="button"
              data-testid="open-add-device-btn"
              onClick={() => {
                setNewDeviceNameInput('');
                setDeviceActionError(null);
                setShowAddDeviceModal(true);
              }}
              className="w-full min-h-[50px] px-4 rounded-2xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-sm font-black flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" />
              <span>Tambah perangkat</span>
            </button>

            {deviceActionError && !showAddDeviceModal && (
              <div
                data-testid="device-action-error"
                className="rounded-xl bg-red-950/80 border border-red-500/50 px-3 py-2 text-xs font-bold text-red-200"
              >
                {deviceActionError}
              </div>
            )}

            {/* Daftar Perangkat Aktif */}
            <div
              data-testid="active-devices-list"
              className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden divide-y divide-slate-800 max-h-72 overflow-y-auto"
            >
              {activeDevicesOnly.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-slate-400">
                  Belum ada perangkat aktif. Tekan (+) Tambah perangkat di atas.
                </div>
              ) : (
                activeDevicesOnly.map((dev) => {
                  const isSelected =
                    selectedDeviceClean.toLowerCase() ===
                    dev.namaPerangkat.toLowerCase();
                  const isMenuOpen = openDeviceMenuName === dev.namaPerangkat;

                  return (
                    <div
                      key={dev.namaPerangkat}
                      data-testid={`device-row-${dev.namaPerangkat}`}
                      className="flex flex-col"
                    >
                      <div className="min-h-[54px] px-3 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          data-testid={`select-device-btn-${dev.namaPerangkat}`}
                          onClick={() => {
                            onUpdateSettings({ deviceName: dev.namaPerangkat });
                            setOpenDeviceMenuName(null);
                          }}
                          className="flex-1 min-h-[48px] px-1 flex items-center justify-between gap-2 text-left text-sm font-semibold text-white hover:text-amber-300 cursor-pointer"
                        >
                          <span className="truncate">{dev.namaPerangkat}</span>
                          {isSelected && (
                            <Check
                              data-testid={`selected-device-check-${dev.namaPerangkat}`}
                              className="w-4 h-4 text-amber-400 shrink-0"
                            />
                          )}
                        </button>

                        {/* Menu ⋯ untuk Nonaktifkan */}
                        <button
                          type="button"
                          data-testid={`device-menu-btn-${dev.namaPerangkat}`}
                          aria-label={`Menu perangkat ${dev.namaPerangkat}`}
                          onClick={() =>
                            setOpenDeviceMenuName((prev) =>
                              prev === dev.namaPerangkat
                                ? null
                                : dev.namaPerangkat
                            )
                          }
                          className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-xl hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center shrink-0 cursor-pointer"
                        >
                          <MoreHorizontal className="w-4 h-4" />
                        </button>
                      </div>

                      {isMenuOpen && (
                        <div className="px-3 pb-2.5 flex justify-end bg-slate-900/60">
                          <button
                            type="button"
                            data-testid={`deactivate-device-btn-${dev.namaPerangkat}`}
                            onClick={() =>
                              void handleDeactivateDeviceClick(
                                dev.namaPerangkat
                              )
                            }
                            className="min-h-[44px] px-3.5 rounded-xl bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-300 text-xs font-bold cursor-pointer"
                          >
                            Nonaktifkan
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Dialog (+) Tambah Perangkat (1 kolom ketik "Nama perangkat", Batal & Simpan) */}
      {showAddDeviceModal && (
        <div
          data-testid="add-device-modal"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleAddNewDeviceSubmit}
            className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-2xl"
          >
            <div className="text-sm font-bold text-white">Tambah perangkat</div>
            <div className="space-y-1.5">
              <label
                htmlFor="input-new-device-name"
                className="block text-xs font-bold text-slate-300"
              >
                Nama perangkat
              </label>
              <input
                id="input-new-device-name"
                type="text"
                maxLength={30}
                data-testid="input-new-device-name"
                value={newDeviceNameInput}
                onChange={(e) => {
                  setNewDeviceNameInput(e.target.value);
                  setDeviceActionError(null);
                }}
                placeholder="HP-Gudang-02"
                className="w-full h-12 bg-slate-950 border border-slate-700 focus:border-amber-500 rounded-xl px-3.5 text-sm font-bold text-white focus:outline-none"
              />
              {deviceActionError && (
                <p
                  data-testid="add-device-error"
                  className="text-xs font-bold text-red-400"
                >
                  {deviceActionError}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                data-testid="cancel-add-device-btn"
                onClick={() => {
                  setShowAddDeviceModal(false);
                  setDeviceActionError(null);
                }}
                className="flex-1 min-h-[48px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={isSavingDevice}
                data-testid="save-add-device-btn"
                className="flex-1 min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black text-xs cursor-pointer"
              >
                Simpan
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 5. Kolom Ketik: Folder Utama Drive (Link / ID Folder + Nama Folder) */}
      {activeSheet === 'drive_folder' && (
        <div
          data-testid="sheet-drive-folder"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-2xl">
            <div className="space-y-1">
              <div className="text-sm font-bold text-white">
                Folder utama Google Drive
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Semua video packing, video pickup, foto &amp; video retur, serta
                foto profil akan disimpan ke folder ini.
              </p>
            </div>

            {driveFolderError && (
              <div
                data-testid="drive-folder-error"
                role="alert"
                className="rounded-xl bg-red-950/80 border border-red-500/50 px-3 py-2 text-[11px] font-semibold text-red-200"
              >
                {driveFolderError}
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="input-drive-folder-id"
                className="block text-[11px] font-bold text-slate-300"
              >
                Link atau ID Folder Google Drive (Disarankan)
              </label>
              <input
                id="input-drive-folder-id"
                type="text"
                data-testid="input-drive-folder-id"
                value={tempDriveFolderId}
                onChange={(e) => {
                  setTempDriveFolderId(e.target.value);
                  setDriveFolderError(null);
                }}
                placeholder="https://drive.google.com/drive/folders/..."
                className="w-full h-11 bg-slate-950 border border-slate-700 focus:border-amber-500 rounded-xl px-3.5 text-xs font-mono font-semibold text-white focus:outline-none"
              />
              {extractGoogleDriveFolderId(tempDriveFolderId) && (
                <div
                  data-testid="detected-drive-folder-id"
                  className="text-[11px] font-mono text-emerald-400 break-all"
                >
                  ID terdeteksi: {extractGoogleDriveFolderId(tempDriveFolderId)}
                </div>
              )}
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Jika folder milik email lain (mis. akun 5 TB), pastikan folder
                tersebut sudah di-<strong>Share (Editor)</strong> ke email
                pemilik Google Apps Script.
              </p>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="input-drive-folder"
                className="block text-[11px] font-bold text-slate-300"
              >
                Nama Folder (Cadangan)
              </label>
              <input
                id="input-drive-folder"
                type="text"
                data-testid="input-drive-folder"
                value={tempDriveFolder}
                onChange={(e) => setTempDriveFolder(e.target.value)}
                placeholder="Rekaman_Packing_ECommerce"
                className="w-full h-11 bg-slate-950 border border-slate-700 focus:border-amber-500 rounded-xl px-3.5 text-sm font-mono font-bold text-white focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={isSavingDriveFolder}
                onClick={() => setActiveSheet(null)}
                className="flex-1 min-h-[48px] rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 font-bold text-xs cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                data-testid="save-drive-folder-btn"
                disabled={isSavingDriveFolder}
                onClick={async () => {
                  const cleanedName =
                    tempDriveFolder.trim() || 'Rekaman_Packing_ECommerce';
                  const idCheck =
                    validateGoogleDriveFolderIdInput(tempDriveFolderId);
                  if (!idCheck.valid) {
                    setDriveFolderError(
                      idCheck.error || 'Link atau ID Folder tidak valid.'
                    );
                    return;
                  }
                  setIsSavingDriveFolder(true);
                  setDriveFolderError(null);
                  try {
                    const res = await fetch('/api/drive-folder/config', {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${sessionToken}`,
                        'x-packbukti-token': sessionToken,
                      },
                      body: JSON.stringify({
                        driveRootFolderName: cleanedName,
                        driveRootFolderId: idCheck.folderId,
                      }),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) {
                      if (isSessionExpiredHttpError(res.status, data?.message)) {
                        onSessionInvalidRef.current?.();
                      }
                      setDriveFolderError(
                        data?.message || 'Gagal menyimpan folder tujuan Drive.'
                      );
                      return;
                    }
                    onUpdateSettings({
                      driveRootFolderName: cleanedName,
                      driveRootFolderId: idCheck.folderId,
                    });
                    setActiveSheet(null);
                  } catch {
                    onUpdateSettings({
                      driveRootFolderName: cleanedName,
                      driveRootFolderId: idCheck.folderId,
                    });
                    setActiveSheet(null);
                  } finally {
                    setIsSavingDriveFolder(false);
                  }
                }}
                className="flex-1 min-h-[48px] rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black text-xs cursor-pointer"
              >
                {isSavingDriveFolder ? 'Menyimpan...' : 'Simpan'}
              </button>
            </div>
          </div>
        </div>
      )}

      </div>
  );
};
// ============================================================================
// [AKHIR BAGIAN YANG DIGANTI DI src/components/SetupGuideAndGASView.tsx]
// ============================================================================
