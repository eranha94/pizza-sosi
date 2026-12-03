import { describe, it, expect } from 'vitest';
import { publicItem, packMenu, MAX_MENU_BYTES } from '../src/api/publicMenu.js';

describe('menu as one document', () => {
  it('keeps only what the site shows (no timestamps / admin fields)', () => {
    const p = publicItem('x', { name: 'פיצה', priceAgorot: 5000, category: 'pizzas', active: true, order: 3, updatedAt: { seconds: 1 }, deletedAt: null, secret: 1 });
    expect(Object.keys(p).sort()).toEqual(['active', 'addOnGroups', 'category', 'description', 'id', 'imagePath', 'name', 'order', 'priceAgorot', 'tags']);
    expect(p).toMatchObject({ id: 'x', description: '', imagePath: null, addOnGroups: [], tags: [] });
  });
  it('a big real-world menu (150 dishes, 6 groups × 12 options) fits in one document', () => {
    const opt = (i: number) => ({ id: `o${i}`, name: `תוספת מספר ${i}`, wholeAgorot: 1000, halfAgorot: 600, active: true });
    const group = (g: number) => ({ id: `g${g}`, name: `קבוצה ${g}`, order: g, selection: 'multi', defaultOptionId: null, maxSelect: null, options: Array.from({ length: 12 }, (_, i) => opt(i)) });
    const items = Array.from({ length: 150 }, (_, i) =>
      publicItem(`i${i}`, { name: `מנה ${i}`, description: 'תיאור ארוך של המנה '.repeat(8), category: 'pizzas', priceAgorot: 5000, imagePath: `menu/i${i}.jpg`, order: i, active: true, tags: ['new'], addOnGroups: Array.from({ length: 6 }, (_, g) => group(g)) }),
    );
    // Like the real menu: dishes share the same option groups (all pizza sizes), stored once.
    expect(Buffer.byteLength(JSON.stringify(packMenu(items)))).toBeLessThan(MAX_MENU_BYTES / 5);
  });
  it('packing keeps every dish and its groups, in order', () => {
    const g1 = { id: 'a', options: [1] }, g2 = { id: 'b', options: [2] };
    const items = [publicItem('x', { name: 'x', addOnGroups: [g1, g2] }), publicItem('y', { name: 'y', addOnGroups: [g2] })];
    const p = packMenu(items);
    expect(p.groups).toEqual([g1, g2]);
    expect(p.items.map((i) => i.addOnGroups)).toEqual([[0, 1], [1]]);
    // unpacked the way the site does it
    expect(p.items.map((i) => i.addOnGroups.map((n) => p.groups[n]))).toEqual([[g1, g2], [g2]]);
  });
});
