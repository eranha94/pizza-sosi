import { describe, it, expect } from 'vitest';
import { pickPrize, wheelDiscount, WheelSettings, DEFAULT_WHEEL } from '@pizza-sosi/contracts';

const P = (id: string, chance: number, monthlyLimit: number | null = null, active = true) => ({ id, chance, monthlyLimit, active });

describe('גלגל סוסי – draw', () => {
  const prizes = [P('a', 70), P('b', 29), P('c', 1, 2)];
  it('follows the chances', () => {
    expect(pickPrize(prizes, {}, 0)!.id).toBe('a');
    expect(pickPrize(prizes, {}, 0.6999)!.id).toBe('a');
    expect(pickPrize(prizes, {}, 0.7)!.id).toBe('b');
    expect(pickPrize(prizes, {}, 0.995)!.id).toBe('c');
  });
  it('skips a prize that reached its monthly limit and spreads its share', () => {
    expect(pickPrize(prizes, { c: 2 }, 0.9999)!.id).toBe('b');
  });
  it('skips inactive and 0% prizes', () => {
    expect(pickPrize([P('a', 50, null, false), P('b', 0), P('c', 50)], {}, 0.1)!.id).toBe('c');
    expect(pickPrize([P('a', 0)], {}, 0.5)).toBeNull();
  });
  it('roughly matches the chances over many spins', () => {
    const n = 100_000, count: Record<string, number> = {};
    for (let i = 0; i < n; i++) { const id = pickPrize(prizes, {}, i / n)!.id; count[id] = (count[id] ?? 0) + 1; }
    expect(count.a! / n).toBeCloseTo(0.7, 2);
    expect(count.c! / n).toBeCloseTo(0.01, 2);
  });
});

describe('גלגל סוסי – discount', () => {
  const cart = [{ category: 'pizzas', basePriceAgorot: 6500 }, { category: 'drinks', basePriceAgorot: 800 }];
  it('percent with a cap', () => {
    expect(wheelDiscount({ type: 'percent', percent: 20, maxAgorot: 3000 }, cart, 30000)).toEqual({ amountAgorot: 3000 });
    expect(wheelDiscount({ type: 'percent', percent: 20, maxAgorot: 0 }, cart, 30000)).toEqual({ amountAgorot: 6000 });
  });
  it('free item of a category (up to the cap), error when missing', () => {
    expect(wheelDiscount({ type: 'item', category: 'drinks', maxAgorot: 1000 }, cart, 7300)).toEqual({ amountAgorot: 800 });
    expect(wheelDiscount({ type: 'item', category: 'pizzas', maxAgorot: 5000 }, cart, 7300)).toEqual({ amountAgorot: 5000 });
    expect('error' in wheelDiscount({ type: 'item', category: 'burgers', maxAgorot: 0 }, cart, 7300)).toBe(true);
  });
  it('amount never more than the order', () => {
    expect(wheelDiscount({ type: 'amount', amountAgorot: 10000 }, cart, 7300)).toEqual({ amountAgorot: 7300 });
  });
});

describe('גלגל סוסי – settings', () => {
  it('default prizes add up to 100%', () => expect(WheelSettings.safeParse(DEFAULT_WHEEL).success).toBe(true));
  it('refuses chances that do not add up to 100', () => {
    const bad = { ...DEFAULT_WHEEL, prizes: DEFAULT_WHEEL.prizes.map((p, i) => (i === 0 ? { ...p, chance: 10 } : p)) };
    expect(WheelSettings.safeParse(bad).success).toBe(false);
  });
});

describe('גלגל סוסי – reading the saved settings', () => {
  it('a saved, enabled wheel stays enabled (server timestamp ignored)', async () => {
    const { parseWheelSettings } = await import('../src/api/wheel.js');
    const s = parseWheelSettings({ ...DEFAULT_WHEEL, enabled: true, updatedAt: { seconds: 1 } });
    expect(s.enabled).toBe(true);
    expect(s.prizes.length).toBe(DEFAULT_WHEEL.prizes.length);
  });
});
