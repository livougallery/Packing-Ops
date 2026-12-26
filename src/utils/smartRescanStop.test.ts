import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialSmartRescanState,
  evaluateSmartRescanCameraTick,
  evaluateSmartRescanUsbScan,
  isCodeMatchingActiveLabel,
  DEFAULT_SMART_RESCAN_CONFIG,
} from './smartRescanStop';

test('holding shipping label continuously on camera for 30s NEVER arms or stops recording', () => {
  const start = 1_000_000;
  let state = createInitialSmartRescanState(start);

  // Label terus terlihat di kamera setiap 200ms selama 30 detik (150 frame)
  for (let ms = 200; ms <= 30_000; ms += 200) {
    const res = evaluateSmartRescanCameraTick(state, true, start + ms);
    state = res.nextState;
    assert.equal(res.shouldTriggerStop, false);
    assert.equal(state.phase, 'initial_show');
    assert.equal(res.holdRemainingSeconds, null);
  }
});

test('arms only after min recording duration AND absence from camera, then stops quickly after ~0.9s steady hold', () => {
  const start = 2_000_000;
  let state = createInitialSmartRescanState(start);

  // Detik 0..3: label tampil penuh di layar
  for (let ms = 200; ms <= 3000; ms += 200) {
    const res = evaluateSmartRescanCameraTick(state, true, start + ms);
    state = res.nextState;
    assert.equal(state.phase, 'initial_show');
  }

  // Detik 4.5: label baru hilang 1.5 detik (< 2.0s) -> belum armed
  let res = evaluateSmartRescanCameraTick(state, false, start + 4500);
  state = res.nextState;
  assert.equal(state.phase, 'initial_show');
  assert.equal(res.justArmed, false);

  // Detik 5.1: sudah > 4s durasi DAN > 2.0s hilang -> transisi ke armed!
  res = evaluateSmartRescanCameraTick(state, false, start + 5100);
  state = res.nextState;
  assert.equal(state.phase, 'armed');
  assert.equal(res.justArmed, true);

  // Detik 10.0: label diarahkan kembali ke kamera -> masuk fase holding
  res = evaluateSmartRescanCameraTick(state, true, start + 10_000);
  state = res.nextState;
  assert.equal(state.phase, 'holding');
  assert.equal(res.shouldTriggerStop, false);
  assert.equal(res.holdRemainingSeconds, 1);

  // Detik 10.4: baru 0.4 detik ditahan -> masih holding
  res = evaluateSmartRescanCameraTick(state, true, start + 10_400);
  state = res.nextState;
  assert.equal(state.phase, 'holding');
  assert.equal(res.shouldTriggerStop, false);

  // Detik 10.8: jeda fokus singkat 0.4s (< 2.2s grace) -> tetap holding
  res = evaluateSmartRescanCameraTick(state, false, start + 10_800);
  state = res.nextState;
  assert.equal(state.phase, 'holding');
  assert.equal(res.shouldTriggerStop, false);

  // Detik 11.0: sudah ditahan >= 0.9s -> trigger stop cepat!
  res = evaluateSmartRescanCameraTick(state, true, start + 11_000);
  state = res.nextState;
  assert.equal(state.phase, 'triggered');
  assert.equal(res.shouldTriggerStop, true);
  assert.equal(res.holdProgressPct, 100);
});

test('brief accidental label flash after armed cancels back to armed without stopping', () => {
  const start = 3_000_000;
  let state = createInitialSmartRescanState(start);

  // Arm setelah 6 detik tanpa label
  state = evaluateSmartRescanCameraTick(state, false, start + 6_000).nextState;
  assert.equal(state.phase, 'armed');

  // Label melintas sekilas selama 350ms
  state = evaluateSmartRescanCameraTick(state, true, start + 7_000).nextState;
  assert.equal(state.phase, 'holding');
  state = evaluateSmartRescanCameraTick(state, true, start + 7_350).nextState;
  assert.equal(state.phase, 'holding');

  // Label menjauh melampaui grace period -> batal holding, kembali ke armed!
  const afterGone = evaluateSmartRescanCameraTick(
    state,
    false,
    start + 7_350 + DEFAULT_SMART_RESCAN_CONFIG.holdDropoutGraceMs + 300
  );
  assert.equal(afterGone.shouldTriggerStop, false);
  assert.equal(afterGone.nextState.phase, 'armed');
  assert.equal(afterGone.holdRemainingSeconds, null);
});

test('USB scanner rescan respects minimum duration and triggers stop cleanly', () => {
  const start = 4_000_000;
  const state = createInitialSmartRescanState(start);

  // Terlalu cepat (2s < 3s) -> abaikan
  const tooEarly = evaluateSmartRescanUsbScan(state, start + 2000);
  assert.equal(tooEarly.shouldTriggerStop, false);

  // Setelah 3.5s -> langsung stop
  const validUsb = evaluateSmartRescanUsbScan(
    state,
    start + DEFAULT_SMART_RESCAN_CONFIG.usbMinRecordingMs + 500
  );
  assert.equal(validUsb.shouldTriggerStop, true);
  assert.equal(validUsb.nextState.phase, 'triggered');
});

test('isCodeMatchingActiveLabel matches case-insensitively and rejects other labels', () => {
  const active = ['SPXID06078691927C', '261224PHWBRNQ8'];
  assert.equal(isCodeMatchingActiveLabel('spxid06078691927c', active), true);
  assert.equal(isCodeMatchingActiveLabel('SPXID99999999999Z', active), false);
  assert.equal(isCodeMatchingActiveLabel(null, active), false);
});
