import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBarcodeScanCropRect } from './barcodeScanCrop';

test('landscape 1080p scan mode preserves near 1:1 pixel sharpness on center viewfinder ROI', () => {
  const phase0 = computeBarcodeScanCropRect(1920, 1080, 0, 'scan');
  assert.equal(phase0.isLandscape, true);
  assert.equal(phase0.zone, 'center-zoom');
  // Center crop width ~1075px -> scanW ~1040px (scale > 0.90 instead of blurry 0.47!)
  const effectiveScale = phase0.scanW / phase0.srcW;
  assert.ok(
    effectiveScale >= 0.9,
    `Expected landscape center ROI scale >= 0.90, got ${effectiveScale.toFixed(2)}`
  );
  assert.ok(phase0.srcX > 0 && phase0.srcX + phase0.srcW <= 1920);
  assert.ok(phase0.srcY > 0 && phase0.srcY + phase0.srcH <= 1080);

  const phase1 = computeBarcodeScanCropRect(1920, 1080, 1, 'scan');
  assert.equal(phase1.zone, 'wide-strip');
  assert.ok(phase1.scanW >= 1000);

  const phase2 = computeBarcodeScanCropRect(1920, 1080, 2, 'scan');
  assert.equal(phase2.zone, 'full');
  assert.equal(phase2.srcX, 0);
  assert.equal(phase2.srcY, 0);
  assert.equal(phase2.srcW, 1920);
  assert.equal(phase2.srcH, 1080);
  assert.equal(phase2.scanW, 1280);
});

test('portrait 1080x1920 scan mode rotates cleanly across upper, lower, and full zones', () => {
  const p0 = computeBarcodeScanCropRect(1080, 1920, 0, 'scan');
  assert.equal(p0.isLandscape, false);
  assert.equal(p0.zone, 'upper-strip');
  assert.ok(p0.srcX + p0.srcW <= 1080 && p0.srcY + p0.srcH <= 1920);

  const p1 = computeBarcodeScanCropRect(1080, 1920, 1, 'scan');
  assert.equal(p1.zone, 'lower-strip');
  assert.ok(p1.srcY > p0.srcY);

  const p2 = computeBarcodeScanCropRect(1080, 1920, 2, 'scan');
  assert.equal(p2.zone, 'full');
  assert.equal(p2.srcW, 1080);
  assert.equal(p2.srcH, 1920);
});

test('landscape recording mode (smart rescan stop) stays sharp and within video bounds', () => {
  for (let i = 0; i < 6; i++) {
    const r = computeBarcodeScanCropRect(1920, 1080, i, 'recording');
    assert.equal(r.isLandscape, true);
    assert.ok(r.srcX >= 0 && r.srcY >= 0);
    assert.ok(r.srcX + r.srcW <= 1920);
    assert.ok(r.srcY + r.srcH <= 1080);
    assert.ok(r.scanW >= 1000);
  }
});
