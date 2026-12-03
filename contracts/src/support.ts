import { z } from 'zod';

/* ---------- Automatic error reports from the customer site (no customer action) ----------
 * The browser sends what went wrong + the last steps before it + an optional masked screenshot.
 * Never personal data: no names, phones, addresses, input values or payment details.
 */

export const CLIENT_ERROR_KINDS = ['crash', 'error', 'promise', 'server', 'image'] as const;

export const Breadcrumb = z
  .object({
    /** ms since the page was opened */
    t: z.number().int().min(0).max(86_400_000),
    type: z.enum(['nav', 'click', 'api', 'note']),
    label: z.string().max(160),
  })
  .strict();
export type Breadcrumb = z.infer<typeof Breadcrumb>;

export const ClientErrorReport = z
  .object({
    kind: z.enum(CLIENT_ERROR_KINDS),
    message: z.string().trim().min(1).max(500),
    stack: z.string().max(4000).default(''),
    /** Path only (no query string), e.g. /checkout or /order/abc */
    page: z.string().max(200),
    breadcrumbs: z.array(Breadcrumb).max(30).default([]),
    device: z
      .object({ ua: z.string().max(300), w: z.number().int().min(0).max(10_000), h: z.number().int().min(0).max(10_000), lang: z.string().max(20) })
      .strict(),
    version: z.string().max(40).default(''),
    /** JPEG data URL of the page at that moment, inputs masked (≈ up to 300 KB) */
    screenshot: z
      .string()
      .max(450_000)
      .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/)
      .optional(),
  })
  .strict();
export type ClientErrorReport = z.infer<typeof ClientErrorReport>;

export const ResolveClientErrorRequest = z.object({ id: z.string().regex(/^[a-f0-9]{16,40}$/), resolved: z.boolean() }).strict();
