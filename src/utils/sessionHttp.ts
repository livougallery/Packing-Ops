export function isSessionExpiredHttpError(
  status: number,
  bodyMessage?: string
): boolean {
  if (status === 401) return true;
  if (status !== 403) return false;
  const msg = String(bodyMessage || '').trim();
  if (/akses khusus admin/i.test(msg)) return false;
  return /sesi|token|login ulang/i.test(msg);
}
