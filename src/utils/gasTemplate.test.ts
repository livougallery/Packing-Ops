import test from 'node:test';
import assert from 'node:assert/strict';
import { GOOGLE_APPS_SCRIPT_CODE } from './gasTemplate';
import { EXPECTED_GAS_SCHEMA_VERSION } from './googleSheetsSync';

test('GOOGLE_APPS_SCRIPT_CODE exposes schema v9, 9-column Data Packing, Data Pickup, Data Retur, and Drive folder resolver', () => {
  assert.ok(
    GOOGLE_APPS_SCRIPT_CODE.includes(
      `const GAS_SCHEMA_VERSION = "${EXPECTED_GAS_SCHEMA_VERSION}";`
    )
  );
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('const TAB_DATA_PICKUP = "Data Pickup";'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('const TAB_DATA_RETUR = "Data Retur";'));
  assert.ok(
    GOOGLE_APPS_SCRIPT_CODE.includes('"Product"') &&
      GOOGLE_APPS_SCRIPT_CODE.includes('"Ceklis Produk"') &&
      GOOGLE_APPS_SCRIPT_CODE.includes('colProductInit === -1') &&
      GOOGLE_APPS_SCRIPT_CODE.includes('colCeklisInit === -1')
  );
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('function readDataReturRows(ss)'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('action === "getReturs"'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('action === "recordPickup"'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('action === "recordRetur"'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('function getOrCreateRootFolder(optRootFolderName)'));
  assert.ok(
    GOOGLE_APPS_SCRIPT_CODE.includes('function findLastNonEmptyHeaderColumnInGas(sheet, minScanCols)')
  );
  assert.ok(
    GOOGLE_APPS_SCRIPT_CODE.includes(
      'const nextColProd = findLastNonEmptyHeaderColumnInGas(sheetPacking, 9) + 1;'
    )
  );
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('packingColumns: 9'));
});

