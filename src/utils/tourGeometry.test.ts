import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SPOTLIGHT_TOUR_STEPS,
  computeSpotlightBubbleLayout,
} from './tourGeometry';

describe('PackBukti - Tur Interaktif (Spotlight) Geometry & Steps', () => {
  it('Memiliki tepat 7 langkah sesuai urutan dan teks singkat yang diminta', () => {
    assert.equal(SPOTLIGHT_TOUR_STEPS.length, 7);
    assert.equal(SPOTLIGHT_TOUR_STEPS[0].id, 'tab-rekam');
    assert.equal(
      SPOTLIGHT_TOUR_STEPS[0].text,
      'Di sini kamu merekam bukti packing. Tekan untuk membuka.'
    );
    assert.equal(SPOTLIGHT_TOUR_STEPS[1].id, 'area-kamera');
    assert.equal(
      SPOTLIGHT_TOUR_STEPS[1].text,
      'Arahkan ke barcode Nomor Order atau Resi, rekaman langsung mulai otomatis.'
    );
    assert.equal(SPOTLIGHT_TOUR_STEPS[2].id, 'tombol-manual');
    assert.equal(
      SPOTLIGHT_TOUR_STEPS[2].text,
      'Pakai ini kalau barcode rusak atau sulit dibaca.'
    );
    assert.equal(SPOTLIGHT_TOUR_STEPS[3].id, 'tab-pickup');
    assert.equal(
      SPOTLIGHT_TOUR_STEPS[3].text,
      'Untuk serah terima paket ke kurir. Resi reguler cukup scan, paket instant akan direkam.'
    );
    assert.equal(SPOTLIGHT_TOUR_STEPS[4].id, 'tab-data');
    assert.equal(
      SPOTLIGHT_TOUR_STEPS[4].text,
      'Lihat semua riwayat packing dan pickup, lengkap dengan video.'
    );
    assert.equal(SPOTLIGHT_TOUR_STEPS[5].id, 'data-search-filter');
    assert.equal(
      SPOTLIGHT_TOUR_STEPS[5].text,
      'Cari berdasarkan resi atau order, atau filter nama packer dan tanggal.'
    );
    assert.equal(SPOTLIGHT_TOUR_STEPS[6].id, 'menu-pengguna');
    assert.equal(
      SPOTLIGHT_TOUR_STEPS[6].text,
      'Ganti mode terang/gelap, segarkan data, atau keluar dari sini.'
    );
    assert.equal(SPOTLIGHT_TOUR_STEPS[6].isFinal, true);
  });

  it('Menempatkan bubble di atas tab menu bawah pada layar HP (390x844) tanpa tumpang tindih', () => {
    const mobileViewport = { width: 390, height: 844 };
    const bottomTabRect = { top: 796, left: 12, width: 118, height: 40 };
    const layout = computeSpotlightBubbleLayout(
      bottomTabRect,
      mobileViewport,
      { width: 280, height: 116 },
      ['top', 'bottom']
    );
    assert.equal(layout.placement, 'top');
    assert.equal(layout.intersectsSpotlight, false);
    assert.ok(layout.bubbleTop + 116 < layout.spotlight.top);
    assert.ok(layout.bubbleLeft >= 12);
    assert.ok(layout.bubbleLeft + 280 <= mobileViewport.width - 12);
  });

  it('Menempatkan bubble di sebelah kanan sidebar pada layar Desktop (1440x900) tanpa tumpang tindih', () => {
    const desktopViewport = { width: 1440, height: 900 };
    const sidebarTabRect = { top: 72, left: 12, width: 216, height: 44 };
    const layout = computeSpotlightBubbleLayout(
      sidebarTabRect,
      desktopViewport,
      { width: 296, height: 116 },
      ['right', 'bottom', 'top']
    );
    assert.equal(layout.placement, 'right');
    assert.equal(layout.intersectsSpotlight, false);
    assert.ok(layout.bubbleLeft > layout.spotlight.left + layout.spotlight.width);
  });

  it('Menempatkan bubble di bawah avatar pojok kanan atas dengan panah mengarah tepat ke avatar', () => {
    const desktopViewport = { width: 1440, height: 900 };
    const avatarRect = { top: 8, left: 1384, width: 40, height: 40 };
    const layout = computeSpotlightBubbleLayout(
      avatarRect,
      desktopViewport,
      { width: 296, height: 116 },
      ['bottom', 'left', 'top']
    );
    assert.equal(layout.placement, 'bottom');
    assert.equal(layout.intersectsSpotlight, false);
    assert.ok(layout.bubbleLeft + 296 <= desktopViewport.width - 12);
    // Panah berada di sisi kanan bubble mengarah ke avatar
    assert.ok(layout.arrowOffset > 220);
  });

  it('Menempatkan bubble di sebelah kanan kamera pada desktop dan di bawah kamera pada HP tanpa menutupi viewfinder', () => {
    const desktopCamera = { top: 72, left: 264, width: 620, height: 780 };
    const desktopLayout = computeSpotlightBubbleLayout(
      desktopCamera,
      { width: 1440, height: 900 },
      { width: 296, height: 120 },
      ['right', 'bottom', 'top', 'left']
    );
    assert.equal(desktopLayout.placement, 'right');
    assert.equal(desktopLayout.intersectsSpotlight, false);

    const mobileCamera = { top: 64, left: 12, width: 366, height: 320 };
    const mobileLayout = computeSpotlightBubbleLayout(
      mobileCamera,
      { width: 390, height: 844 },
      { width: 280, height: 120 },
      ['bottom', 'top']
    );
    assert.equal(mobileLayout.placement, 'bottom');
    assert.equal(mobileLayout.intersectsSpotlight, false);
    assert.ok(mobileLayout.bubbleTop > mobileLayout.spotlight.top + mobileLayout.spotlight.height);
  });
});
