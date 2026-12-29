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
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('const ROOT_DRIVE_FOLDER_ID = "1YBW-p8zSw0J8BpaWIY_1r8AvpqqC0ygl";'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('function getOrCreateRootFolder(optRootFolderName, optRootFolderId)'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('function extractDriveFolderIdInGas(rawInput)'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('metaInit.driveRootFolderId'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('pData.driveRootFolderId'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('rData.driveRootFolderId'));
  assert.ok(
    GOOGLE_APPS_SCRIPT_CODE.includes('function findLastNonEmptyHeaderColumnInGas(sheet, minScanCols)')
  );
  assert.ok(
    GOOGLE_APPS_SCRIPT_CODE.includes(
      'const nextColProd = findLastNonEmptyHeaderColumnInGas(sheetPacking, 9) + 1;'
    )
  );
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('packingColumns: 9'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('photoRichBuilder.setLinkUrl(photoOffset, linkEnd, linkStr)'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('"Proses Kirim"'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('"Retur"'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('action === "adminDeletePacker"'));
  assert.ok(GOOGLE_APPS_SCRIPT_CODE.includes('function deleteInactivePackerAccount('));
});


