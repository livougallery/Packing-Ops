import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validatePancakeShopId,
  validatePancakeApiKey,
  maskPancakeApiKey,
  buildPancakeApiUrl,
  parsePancakeOrderItems,
  mapPancakeOrderToPackBuktiRow,
  matchPancakeOrderByCode,
} from './pancakePos';

test('validatePancakeShopId, validatePancakeApiKey, and maskPancakeApiKey work securely', () => {
  assert.equal(validatePancakeShopId('6036602').valid, true);
  assert.equal(validatePancakeShopId('').valid, false);
  assert.equal(validatePancakeShopId('bad shop id!').valid, false);

  assert.equal(validatePancakeApiKey('pk_live_1234567890abcd').valid, true);
  assert.equal(validatePancakeApiKey('short').valid, false);
  assert.equal(validatePancakeApiKey('has space key').valid, false);

  assert.equal(maskPancakeApiKey('pk_live_1234567890abcd'), 'pk_l••••abcd');
  assert.equal(maskPancakeApiKey('12345678'), '••••••••');
});

test('buildPancakeApiUrl enforces pos.pages.fm HTTPS host', () => {
  const url = buildPancakeApiUrl('shops/6036602/orders', {
    api_key: 'secret1234',
    search: 'SPXID001',
    page_size: 20,
  });
  const parsed = new URL(url);
  assert.equal(parsed.protocol, 'https:');
  assert.equal(parsed.hostname, 'pos.pages.fm');
  assert.equal(parsed.pathname, '/api/v1/shops/6036602/orders');
  assert.equal(parsed.searchParams.get('search'), 'SPXID001');
});

test('parsePancakeOrderItems, mapPancakeOrderToPackBuktiRow, and matchPancakeOrderByCode extract items & tracking accurately', () => {
  const sampleOrders = [
    {
      id: 9901,
      display_id: '261217PAN001',
      bill_full_name: 'Sinta Dewi',
      status_name: 'Confirmed',
      partner: { extend_code: 'SPXID2612170001' },
      items: [
        {
          quantity: 2,
          variation_info: {
            name: 'Gena Pants',
            fields: [{ name: 'Warna', value: 'Hitam' }],
          },
        },
        {
          quantity: 1,
          variation_info: {
            name: 'Kaos Polos',
            color: 'Putih',
          },
        },
      ],
    },
  ];

  const items = parsePancakeOrderItems(sampleOrders[0]);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], { productName: 'Gena Pants', color: 'Hitam', qty: 2 });
  assert.deepEqual(items[1], { productName: 'Kaos Polos', color: 'Putih', qty: 1 });

  const mapped = mapPancakeOrderToPackBuktiRow(sampleOrders[0]);
  assert.ok(mapped);
  assert.equal(mapped.nomorOrder, '261217PAN001');
  assert.equal(mapped.nomorResi, 'SPXID2612170001');
  assert.equal(mapped.productText, 'Gena Pants (Hitam) ×2, Kaos Polos (Putih) ×1');

  const matchedByResi = matchPancakeOrderByCode(sampleOrders, ['spxid2612170001']);
  assert.equal(matchedByResi?.nomorOrder, '261217PAN001');

  const matchedByOrder = matchPancakeOrderByCode(sampleOrders, ['#261217PAN001']);
  assert.equal(matchedByOrder?.nomorResi, 'SPXID2612170001');
});
