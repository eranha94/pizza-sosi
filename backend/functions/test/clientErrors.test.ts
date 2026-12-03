import { describe, it, expect } from 'vitest';
import { ClientErrorReport } from '@pizza-sosi/contracts';
import { fingerprint } from '../src/api/clientErrors.js';

const base = { kind: 'error' as const, message: 'Cannot read properties of undefined', stack: 'TypeError: x\n    at Checkout (https://pizza-sosi.co.il/assets/Checkout-abc123.js:1:200)', page: '/checkout' };

describe('automatic error reports', () => {
  it('the same problem from different customers is one issue', () => {
    expect(fingerprint({ ...base, page: '/order/AbCdEf1234567890xyz' })).toBe(fingerprint({ ...base, page: '/order/ZZZZZZ9999999999abc' }));
    expect(fingerprint({ ...base, message: 'order 1234 failed' })).toBe(fingerprint({ ...base, message: 'order 98 failed' }));
    expect(fingerprint({ ...base, stack: base.stack.replace(':1:200', ':1:999') })).toBe(fingerprint(base));
  });
  it('different problems stay apart', () => {
    expect(fingerprint({ ...base, kind: 'crash' })).not.toBe(fingerprint(base));
    expect(fingerprint({ ...base, page: '/cart' })).not.toBe(fingerprint(base));
    expect(fingerprint({ ...base, message: 'Network down' })).not.toBe(fingerprint(base));
  });
  it('accepts a normal report and refuses anything else as a screenshot', () => {
    const r = { ...base, breadcrumbs: [{ t: 1200, type: 'click', label: 'לחיצה: להזמנה' }], device: { ua: 'x', w: 390, h: 844, lang: 'he' }, version: '' };
    expect(ClientErrorReport.safeParse(r).success).toBe(true);
    expect(ClientErrorReport.safeParse({ ...r, screenshot: 'data:image/jpeg;base64,AAAA' }).success).toBe(true);
    expect(ClientErrorReport.safeParse({ ...r, screenshot: 'data:text/html;base64,AAAA' }).success).toBe(false);
    expect(ClientErrorReport.safeParse({ ...r, extra: 1 }).success).toBe(false);
  });
});
