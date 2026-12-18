// ============================================================================
// KONFIGURASI TERPUSAT PACKBUKTI (Ditanam saat Deploy — Satu Tempat)
// HP Packer TIDAK perlu mengisi URL Apps Script secara manual dan konfigurasi
// tidak hilang meskipun cache browser dihapus atau PWA dipasang ulang.
// ============================================================================

export const DEPLOYED_GOOGLE_SCRIPT_URL: string =
  (import.meta.env?.VITE_GOOGLE_SCRIPT_URL as string | undefined)?.trim() ||
  '/api/gas-webapp';

/**
 * Helper untuk mengambil URL endpoint Google Apps Script yang tertanam.
 * Mendukung parameter ?unconfigured=1 untuk pengujian tampilan
 * "Aplikasi belum dikonfigurasi, hubungi admin".
 */
export function getConfiguredScriptUrl(): string {
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.get('unconfigured') === '1') {
      return '';
    }
    const winOverride = (
      window as unknown as { __PACKBUKTI_SCRIPT_URL_OVERRIDE__?: string }
    ).__PACKBUKTI_SCRIPT_URL_OVERRIDE__;
    if (typeof winOverride === 'string') {
      return winOverride.trim();
    }
  }
  return DEPLOYED_GOOGLE_SCRIPT_URL;
}
