import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DRIVE_ROOT_FOLDER_ID,
  extractGoogleDriveFolderId,
  validateGoogleDriveFolderIdInput,
  formatDriveFolderIdShort,
} from './driveFolder';

describe('driveFolder utilities', () => {
  it('extracts folder ID from standard and multi-account Google Drive folder URLs', () => {
    assert.equal(
      extractGoogleDriveFolderId(
        'https://drive.google.com/drive/folders/1YBW-p8zSw0J8BpaWIY_1r8AvpqqC0ygl?usp=drive_link'
      ),
      DEFAULT_DRIVE_ROOT_FOLDER_ID
    );
    assert.equal(
      extractGoogleDriveFolderId(
        'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz0123'
      ),
      '1AbCdEfGhIjKlMnOpQrStUvWxYz0123'
    );
    assert.equal(
      extractGoogleDriveFolderId(
        'https://drive.google.com/drive/u/2/folders/1XyZ987654321_abcDEF-01?usp=drive_link'
      ),
      '1XyZ987654321_abcDEF-01'
    );
    assert.equal(
      extractGoogleDriveFolderId(
        'https://drive.google.com/open?id=1OpenParamFolderId99887766'
      ),
      '1OpenParamFolderId99887766'
    );
  });

  it('accepts raw Drive folder IDs and allows empty input', () => {
    const raw = validateGoogleDriveFolderIdInput('1RawDriveFolderId_9988776655');
    assert.equal(raw.valid, true);
    assert.equal(raw.folderId, '1RawDriveFolderId_9988776655');

    const empty = validateGoogleDriveFolderIdInput('   ');
    assert.equal(empty.valid, true);
    assert.equal(empty.folderId, '');
  });

  it('rejects malformed URLs or invalid short strings', () => {
    const badUrl = validateGoogleDriveFolderIdInput(
      'https://drive.google.com/drive/my-drive'
    );
    assert.equal(badUrl.valid, false);
    assert.ok(badUrl.error);

    const tooShort = validateGoogleDriveFolderIdInput('abc123');
    assert.equal(tooShort.valid, false);
  });

  it('formats Drive folder ID compactly for UI badges', () => {
    assert.equal(
      formatDriveFolderIdShort('1AbCdEfGhIjKlMnOpQrStUvWxYz0123'),
      '1AbCdE…0123'
    );
    assert.equal(formatDriveFolderIdShort(''), '');
  });
});
