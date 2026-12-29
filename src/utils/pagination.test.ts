import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPaginationTokens,
  clampPageNumber,
  paginateList,
} from './pagination.ts';

test('buildPaginationTokens renders all pages when totalPages <= 7', () => {
  assert.deepEqual(buildPaginationTokens(1, 1), [1]);
  assert.deepEqual(buildPaginationTokens(3, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(buildPaginationTokens(4, 7), [1, 2, 3, 4, 5, 6, 7]);
});

test('buildPaginationTokens matches POS Pancake layout near start, middle, and end', () => {
  assert.deepEqual(buildPaginationTokens(1, 160), [
    1,
    2,
    3,
    4,
    5,
    'ellipsis-right',
    160,
  ]);
  assert.deepEqual(buildPaginationTokens(4, 160), [
    1,
    2,
    3,
    4,
    5,
    'ellipsis-right',
    160,
  ]);
  assert.deepEqual(buildPaginationTokens(50, 160), [
    1,
    'ellipsis-left',
    49,
    50,
    51,
    'ellipsis-right',
    160,
  ]);
  assert.deepEqual(buildPaginationTokens(158, 160), [
    1,
    'ellipsis-left',
    156,
    157,
    158,
    159,
    160,
  ]);
});

test('paginateList slices rows accurately and clamps out-of-range pages', () => {
  const data = Array.from({ length: 125 }, (_, i) => i + 1);
  const page1 = paginateList(data, 1, 50);
  assert.equal(page1.totalPages, 3);
  assert.equal(page1.startIndex, 1);
  assert.equal(page1.endIndex, 50);
  assert.equal(page1.items.length, 50);
  assert.equal(page1.items[0], 1);

  const page3 = paginateList(data, 99, 50);
  assert.equal(page3.currentPage, 3);
  assert.equal(page3.startIndex, 101);
  assert.equal(page3.endIndex, 125);
  assert.equal(page3.items.length, 25);
  assert.equal(page3.items[0], 101);

  const empty = paginateList([], 2, 50);
  assert.equal(empty.totalPages, 1);
  assert.equal(empty.startIndex, 0);
  assert.equal(empty.endIndex, 0);
  assert.equal(clampPageNumber(0, 5), 1);
});
