import { describe, expect, it } from 'vitest';
import { ONT_GUIDES } from '../ontGuide';

describe('panduan ONT penanda kotak', () => {
  it('semua langkah bergambar punya kotak mengelilingi elemen + label', () => {
    for (const guide of Object.values(ONT_GUIDES)) {
      for (const step of guide.steps) {
        if (!step.img) continue;
        expect(step.klik?.kotak, step.judul).toBeTruthy();
        expect(step.klik.label, step.judul).toBeTruthy();
        const { x, y, w, h } = step.klik.kotak;
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(w).toBeGreaterThan(0);
        expect(h).toBeGreaterThan(0);
        expect(x + w).toBeLessThanOrEqual(100);
        expect(y + h).toBeLessThanOrEqual(100);
      }
    }
  });
});
