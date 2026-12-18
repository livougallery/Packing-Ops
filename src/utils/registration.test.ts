import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isTrustedGoogleScriptHost,
  validateSelfRegistrationInput,
} from './registration';

test('validateSelfRegistrationInput rejects invalid names and duplicate names case-insensitively', () => {
  const shortRes = validateSelfRegistrationInput({
    nama: 'A',
    pin: '294815',
    confirmPin: '294815',
    existingNames: ['Andi'],
  });
  assert.equal(shortRes.valid, false);
  assert.match(shortRes.error || '', /2 sampai 30/i);

  const dupRes = validateSelfRegistrationInput({
    nama: '  andi  ',
    pin: '294815',
    confirmPin: '294815',
    existingNames: ['Andi', 'Budi'],
  });
  assert.equal(dupRes.valid, false);
  assert.match(dupRes.error || '', /sudah ada/i);
});

test('validateSelfRegistrationInput rejects weak PINs and mismatched confirmation', () => {
  const weakSame = validateSelfRegistrationInput({
    nama: 'Nadia',
    pin: '111111',
    confirmPin: '111111',
  });
  assert.equal(weakSame.valid, false);

  const weakSeq = validateSelfRegistrationInput({
    nama: 'Nadia',
    pin: '123456',
    confirmPin: '123456',
  });
  assert.equal(weakSeq.valid, false);

  const mismatch = validateSelfRegistrationInput({
    nama: 'Nadia',
    pin: '294815',
    confirmPin: '294816',
  });
  assert.equal(mismatch.valid, false);
  assert.match(mismatch.error || '', /tidak sama/i);
});

test('validateSelfRegistrationInput accepts valid new packer with leading-zero PIN', () => {
  const ok = validateSelfRegistrationInput({
    nama: '  Nadia Putri  ',
    pin: '048291',
    confirmPin: '048291',
    existingNames: ['Andi', 'Budi'],
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.cleanedName, 'Nadia Putri');
  assert.equal(ok.cleanedPin, '048291');
});

test('isTrustedGoogleScriptHost only allows https script.google.com hosts', () => {
  assert.equal(
    isTrustedGoogleScriptHost('https://script.google.com/macros/s/AKfycb123/exec'),
    true
  );
  assert.equal(
    isTrustedGoogleScriptHost('http://127.0.0.1:8080/internal'),
    false
  );
  assert.equal(
    isTrustedGoogleScriptHost('https://evil.example.com/steal'),
    false
  );
  assert.equal(isTrustedGoogleScriptHost('http://169.254.169.254/latest'), false);
});
