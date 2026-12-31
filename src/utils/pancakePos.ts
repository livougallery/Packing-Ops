import {
  formatLabelItemsCompact,
  type PackingItemSpec,
} from './packingVerification.ts';

export const PANCAKE_POS_ALLOWED_HOST = 'pos.pages.fm';
export const PANCAKE_POS_API_BASE = 'https://pos.pages.fm/api/v1';

export interface PancakeConnectionPublicStatus {
  connected: boolean;
  shopId: string;
  shopName: string;
  maskedApiKey: string;
  autoLookupOnScan: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  syncedOrdersCount: number;
}

export interface PancakeMappedOrder {
  pancakeOrderId: string;
  nomorOrder: string;
  nomorResi: string;
  items: PackingItemSpec[];
  productText: string;
  customerName: string;
  statusName: string;
}

export function validatePancakeShopId(raw: unknown): {
  valid: boolean;
  shopId: string;
  error?: string;
} {
  const cleaned = String(raw || '').trim();
  if (!cleaned) {
    return { valid: false, shopId: '', error: 'Shop ID Pancake wajib diisi.' };
  }
  if (!/^[a-zA-Z0-9_-]{2,40}$/.test(cleaned)) {
    return {
      valid: false,
      shopId: '',
      error: 'Format Shop ID Pancake tidak valid (gunakan angka/huruf tanpa spasi).',
    };
  }
  return { valid: true, shopId: cleaned };
}

export function validatePancakeApiKey(raw: unknown): {
  valid: boolean;
  apiKey: string;
  error?: string;
} {
  const cleaned = String(raw || '').trim();
  if (!cleaned || cleaned.length < 8 || cleaned.length > 256) {
    return {
      valid: false,
      apiKey: '',
      error: 'API Key Pancake tidak valid (minimal 8 karakter).',
    };
  }
  if (/\s/.test(cleaned)) {
    return {
      valid: false,
      apiKey: '',
      error: 'API Key Pancake tidak boleh mengandung spasi.',
    };
  }
  return { valid: true, apiKey: cleaned };
}

export function maskPancakeApiKey(rawKey: string): string {
  const trimmed = String(rawKey || '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/**
 * Bangun URL endpoint POS Pancake resmi dengan validasi host allowlist ketat (anti-SSRF).
 */
export function buildPancakeApiUrl(
  pathSegment: string,
  queryParams: Record<string, string | number | undefined>
): string {
  const cleanPath = String(pathSegment || '').replace(/^\/+/, '');
  const url = new URL(`${PANCAKE_POS_API_BASE}/${cleanPath}`);
  if (url.protocol !== 'https:' || url.hostname !== PANCAKE_POS_ALLOWED_HOST) {
    throw new Error('Host POS Pancake tidak diizinkan.');
  }
  for (const [k, v] of Object.entries(queryParams)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

function extractColorOrVariantFromPancakeItem(
  variationInfo: Record<string, unknown>,
  rawItem: Record<string, unknown>
): string {
  const directColor = String(
    variationInfo.color || rawItem.color || variationInfo.variant || ''
  ).trim();
  if (directColor) return directColor;

  const fields = Array.isArray(variationInfo.fields)
    ? (variationInfo.fields as Array<Record<string, unknown>>)
    : [];
  if (fields.length > 0) {
    const parts = fields
      .map((f) => String(f?.value || f?.name || '').trim())
      .filter(Boolean);
    if (parts.length > 0) return parts.join(' / ');
  }

  const detail = String(variationInfo.detail || '').trim();
  if (detail && detail.length <= 60) return detail;

  return '';
}

/**
 * Mengurai daftar item produk dari object order API Pancake POS (`/shops/{shopId}/orders`).
 */
export function parsePancakeOrderItems(orderObj: unknown): PackingItemSpec[] {
  if (!orderObj || typeof orderObj !== 'object') return [];
  const ord = orderObj as Record<string, unknown>;
  const rawItems = Array.isArray(ord.items)
    ? ord.items
    : Array.isArray(ord.order_items)
    ? ord.order_items
    : Array.isArray(ord.products)
    ? ord.products
    : [];

  const parsed: PackingItemSpec[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const variationInfo =
      item.variation_info && typeof item.variation_info === 'object'
        ? (item.variation_info as Record<string, unknown>)
        : {};
    const productObj =
      item.product && typeof item.product === 'object'
        ? (item.product as Record<string, unknown>)
        : {};

    const productName = String(
      variationInfo.name ||
        variationInfo.product_name ||
        item.product_name ||
        productObj.name ||
        item.name ||
        variationInfo.display_id ||
        ''
    ).trim();
    if (!productName) continue;

    const qtyNum = Number(item.quantity ?? item.qty ?? 1);
    const qty = Number.isFinite(qtyNum) && qtyNum > 0 ? Math.round(qtyNum) : 1;
    const color = extractColorOrVariantFromPancakeItem(variationInfo, item);

    parsed.push({
      productName,
      color,
      qty,
    });
  }

  return parsed;
}

/**
 * Mengubah 1 object order POS Pancake menjadi struktur siap-pakai PackBukti.
 */
export function mapPancakeOrderToPackBuktiRow(
  orderObj: unknown
): PancakeMappedOrder | null {
  if (!orderObj || typeof orderObj !== 'object') return null;
  const ord = orderObj as Record<string, unknown>;

  const partner =
    ord.partner && typeof ord.partner === 'object'
      ? (ord.partner as Record<string, unknown>)
      : {};
  const partnerInfo =
    ord.partner_info && typeof ord.partner_info === 'object'
      ? (ord.partner_info as Record<string, unknown>)
      : {};
  const shippingAddr =
    ord.shipping_address && typeof ord.shipping_address === 'object'
      ? (ord.shipping_address as Record<string, unknown>)
      : {};

  const isUsableOrderCode = (val: unknown): string => {
    const cleaned = stripMarketplaceOrderPrefix(String(val ?? ''));
    // Abaikan ID channel internal Pancake yang bernilai negatif (mis. "-3" untuk Shopee)
    if (!cleaned || /^-\d+$/.test(cleaned)) return '';
    return cleaned;
  };

  const pancakeOrderId = String(ord.id ?? '').trim();
  const displayId =
    isUsableOrderCode(ord.order_sn) ||
    isUsableOrderCode(ord.order_code) ||
    isUsableOrderCode(ord.display_id) ||
    isUsableOrderCode(ord.id) ||
    isUsableOrderCode(ord.reference_id) ||
    isUsableOrderCode(partner.order_number_vtp) ||
    isUsableOrderCode(partnerInfo.order_number_vtp) ||
    isUsableOrderCode(ord.order_sources_id);

  const tracking = String(
    partner.extend_code ||
      partner.tracking_number ||
      partnerInfo.extend_code ||
      partnerInfo.tracking_number ||
      ord.extend_code ||
      ord.tracking_number ||
      ord.tracking_code ||
      shippingAddr.extend_code ||
      ''
  ).trim();

  if (!displayId && !tracking) return null;

  const items = parsePancakeOrderItems(ord);
  const productText = formatLabelItemsCompact(items);

  return {
    pancakeOrderId: pancakeOrderId || displayId,
    nomorOrder: displayId,
    nomorResi: tracking,
    items,
    productText,
    customerName: String(
      ord.bill_full_name || shippingAddr.full_name || ''
    ).trim(),
    statusName: String(ord.status_name || ord.status || '').trim(),
  };
}

function stripMarketplaceOrderPrefix(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^#/, '')
    .replace(/^(?:shopee|tiktok|lazada|tokopedia|tt|sp|s)[_-]+/i, '')
    .trim();
}

function normalizeLookupToken(raw: string): string {
  const stripped = stripMarketplaceOrderPrefix(raw);
  if (/^-\d+$/.test(stripped)) return '';
  return stripped.toUpperCase();
}

/**
 * Mencocokkan kode scan/order/resi ke daftar order yang dikembalikan API POS Pancake.
 */
export function matchPancakeOrderByCode(
  orders: unknown[],
  candidates: string[]
): PancakeMappedOrder | null {
  const cleanCandidates = candidates
    .map((c) => normalizeLookupToken(c))
    .filter(Boolean);
  if (!Array.isArray(orders) || orders.length === 0 || cleanCandidates.length === 0) {
    return null;
  }

  for (const rawOrder of orders) {
    const mapped = mapPancakeOrderToPackBuktiRow(rawOrder);
    if (!mapped) continue;

    const rawRec = rawOrder as Record<string, unknown>;
    const partner =
      rawRec.partner && typeof rawRec.partner === 'object'
        ? (rawRec.partner as Record<string, unknown>)
        : {};
    const partnerInfo =
      rawRec.partner_info && typeof rawRec.partner_info === 'object'
        ? (rawRec.partner_info as Record<string, unknown>)
        : {};
    const orderKeys = [
      mapped.nomorOrder,
      mapped.nomorResi,
      mapped.pancakeOrderId,
      String(rawRec.id || ''),
      String(rawRec.display_id || ''),
      String(rawRec.order_sn || ''),
      String(rawRec.order_code || ''),
      String(rawRec.reference_id || ''),
      String(rawRec.order_sources_id || ''),
      String(rawRec.extend_code || ''),
      String(rawRec.tracking_number || ''),
      String(rawRec.tracking_code || ''),
      String(partner.tracking_number || ''),
      String(partner.tracking_code || ''),
      String(partner.order_number_vtp || ''),
      String(partner.extend_code || ''),
      String(partnerInfo.tracking_number || ''),
      String(partnerInfo.tracking_code || ''),
      String(partnerInfo.order_number_vtp || ''),
      String(partnerInfo.extend_code || ''),
    ]
      .map((k) => normalizeLookupToken(k))
      .filter(Boolean);

    if (cleanCandidates.some((cand) => orderKeys.includes(cand))) {
      return mapped;
    }

    const compactOrderKeys = orderKeys
      .map((k) => k.replace(/[^A-Z0-9]/g, ''))
      .filter((k) => k.length >= 8);
    if (
      cleanCandidates.some((cand) => {
        const compactCand = cand.replace(/[^A-Z0-9]/g, '');
        return compactCand.length >= 8 && compactOrderKeys.includes(compactCand);
      })
    ) {
      return mapped;
    }
  }

  // Fallback jika Pancake search hanya mengembalikan 1 kandidat relevan
  if (orders.length === 1) {
    return mapPancakeOrderToPackBuktiRow(orders[0]);
  }

  return null;
}

const SEALED_PANCAKE_STORAGE_KEY = 'packbukti_pos_sealed_v2';

export function getStoredSealedPancakeConfig(): string {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return '';
    return String(window.localStorage.getItem(SEALED_PANCAKE_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function saveStoredSealedPancakeConfig(sealed: unknown): void {
  const val = String(sealed || '').trim();
  if (!val) return;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SEALED_PANCAKE_STORAGE_KEY, val);
    }
  } catch {
    // Abaikan jika storage penuh/diblokir
  }
}

export function clearStoredSealedPancakeConfig(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(SEALED_PANCAKE_STORAGE_KEY);
    }
  } catch {
    // Abaikan
  }
}

export function buildPancakeAuthHeaders(
  sessionToken: string,
  includeJsonContentType = false
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${sessionToken}`,
    'x-packbukti-token': sessionToken,
  };
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  const sealed = getStoredSealedPancakeConfig();
  if (sealed) {
    headers['x-packbukti-pos-sealed'] = sealed;
  }
  return headers;
}

