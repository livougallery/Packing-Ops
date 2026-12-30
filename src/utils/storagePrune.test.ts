import test from 'node:test';
import assert from 'node:assert/strict';
import { selectPrunableUploadedVideoIds } from './storage';

test('never prunes pending, uploading, or failed recordings', () => {
  const records = [
    { id: 'rec_1', uploadStatus: 'pending', endedAt: '2026-12-29T01:00:00.000Z' },
    { id: 'rec_2', uploadStatus: 'uploading', endedAt: '2026-12-29T02:00:00.000Z' },
    { id: 'rec_3', uploadStatus: 'failed', endedAt: '2026-12-29T03:00:00.000Z' },
    { id: 'rec_4', uploadStatus: 'uploaded', endedAt: '2026-12-29T04:00:00.000Z' },
    { id: 'rec_5', uploadStatus: 'uploaded', endedAt: '2026-12-29T05:00:00.000Z' },
    { id: 'rec_6', uploadStatus: 'uploaded', endedAt: '2026-12-29T06:00:00.000Z' },
  ];

  const prunable = selectPrunableUploadedVideoIds(records, 2);
  assert.deepEqual(prunable, ['rec_4']);
});

test('keeps the N newest uploaded or synced records and returns older IDs', () => {
  const records = [
    { id: 'old_a', uploadStatus: 'uploaded', endedAt: '2026-12-29T01:00:00.000Z' },
    { id: 'new_c', uploadStatus: 'synced', endedAt: '2026-12-29T08:00:00.000Z' },
    { id: 'mid_b', uploadStatus: 'uploaded', endedAt: '2026-12-29T04:00:00.000Z' },
    { id: 'newest_d', uploadStatus: 'uploaded', endedAt: '2026-12-29T10:00:00.000Z' },
  ];

  const prunable = selectPrunableUploadedVideoIds(records, 2);
  assert.deepEqual(prunable, ['mid_b', 'old_a']);
});

test('returns empty array when uploaded count is within keep limit', () => {
  const records = [
    { id: 'a', uploadStatus: 'uploaded', timestampMs: 1000 },
    { id: 'b', uploadStatus: 'synced', timestampMs: 2000 },
  ];
  assert.deepEqual(selectPrunableUploadedVideoIds(records, 10), []);
  assert.deepEqual(selectPrunableUploadedVideoIds([], 10), []);
});
