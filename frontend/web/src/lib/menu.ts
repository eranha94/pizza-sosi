import { useQuery } from '@tanstack/react-query';
import type { MenuItem, StoreSettings } from '@pizza-sosi/contracts';
import { DEFAULT_SCHEDULE, ITEM_TAG_LABELS, categoriesOf, type CategoryDef } from '@pizza-sosi/contracts/constants';
import { useEffect, useMemo, useState } from 'react';
import { menuDb, firebaseApp } from './firebase';

/*
 * The menu is public and read-only in the browser. It is cached in localStorage so a returning
 * customer sees it instantly, then refreshed in the background.
 * No validation library here on purpose (smaller first load); the server validates every order.
 */

const CACHE_KEY = 'pizza-sosi-menu-v3';

function readCache<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}
function writeCache(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked – ignore */
  }
}

function toMenuItem(id: string, d: Record<string, unknown>): MenuItem | null {
  if (typeof d.name !== 'string' || typeof d.priceAgorot !== 'number') return null;
  return {
    id,
    name: d.name,
    description: typeof d.description === 'string' ? d.description : '',
    category: d.category as MenuItem['category'],
    priceAgorot: d.priceAgorot,
    imagePath: typeof d.imagePath === 'string' ? d.imagePath : null,
    order: typeof d.order === 'number' ? d.order : 0,
    active: d.active === true,
    // Groups saved before "max selections" existed have no maxSelect: that means no limit (null).
    addOnGroups: Array.isArray(d.addOnGroups)
      ? (d.addOnGroups as MenuItem['addOnGroups']).map((g) => ({ ...g, maxSelect: typeof g.maxSelect === 'number' ? g.maxSelect : null }))
      : [],
    tags: Array.isArray(d.tags) ? (d.tags.filter((t) => t in ITEM_TAG_LABELS) as MenuItem['tags']) : [],
  };
}

/** publicData/menu → dishes, with their shared option groups put back in place. Null when unusable. */
export function unpackMenu(d: Record<string, unknown> | undefined): { id: string; data: Record<string, unknown> }[] | null {
  if (!d || d.tooBig || typeof d.json !== 'string') return null;
  const m = JSON.parse(d.json) as { v?: number; groups?: unknown[]; items?: (Record<string, unknown> & { id: string })[] };
  if (m.v !== 2 || !Array.isArray(m.items) || !Array.isArray(m.groups) || m.items.length === 0) return null;
  const groups = m.groups;
  return m.items.map(({ id, ...rest }) => ({
    id,
    data: { ...rest, addOnGroups: Array.isArray(rest.addOnGroups) ? (rest.addOnGroups as number[]).map((i) => groups[i]).filter(Boolean) : [] },
  }));
}

export function useMenu() {
  return useQuery({
    queryKey: ['menu'],
    staleTime: 5 * 60_000,
    initialData: () => readCache<MenuItem[]>(CACHE_KEY),
    initialDataUpdatedAt: 0, // treat cached data as stale → refresh in background
    queryFn: async () => {
      const [db, { collection, doc, getDoc, getDocs, query, where }] = await Promise.all([menuDb(), import('firebase/firestore/lite')]);
      // One read: the menu as a single ready document (built by the server on every menu change).
      // Missing, too big or unreadable → the old way, one read per dish.
      let raw: { id: string; data: Record<string, unknown> }[] | null = null;
      try {
        raw = unpackMenu((await getDoc(doc(db, 'publicData', 'menu'))).data());
      } catch {
        raw = null;
      }
      if (!raw) {
        const snap = await getDocs(query(collection(db, 'menuItems'), where('active', '==', true)));
        raw = snap.docs.map((d) => ({ id: d.id, data: d.data() }));
      }
      const items = raw
        .map((d) => toMenuItem(d.id, d.data))
        .filter((x): x is MenuItem => x !== null && x.active)
        .toSorted((a, b) => a.order - b.order);
      writeCache(CACHE_KEY, items);
      return items;
    },
  });
}

export type PublicStore = StoreSettings;

const STORE_DEFAULTS: StoreSettings = {
  ...DEFAULT_SCHEDULE,
  overrides: [],
  deliveryEnabled: false,
  deliveryFeeAgorot: 0,
  minOrderAgorot: 0,
  whatsappStatuses: [],
  deliveryZones: [],
  busy: null,
  cardPayments: 'off',
  categories: [],
};

/** Opening hours & switches. Refreshed every 5 minutes, and whenever the customer comes back to the tab. */
export function useStoreSettings() {
  return useQuery({
    queryKey: ['store'],
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<StoreSettings> => {
      const [db, { doc, getDoc }] = await Promise.all([menuDb(), import('firebase/firestore/lite')]);
      const snap = await getDoc(doc(db, 'settings', 'store'));
      const data = (snap.data() ?? {}) as Partial<StoreSettings>;
      const weekly = Array.isArray(data.weeklyHours) && data.weeklyHours.length === 7 ? data.weeklyHours : STORE_DEFAULTS.weeklyHours;
      return { ...STORE_DEFAULTS, ...data, weeklyHours: weekly as StoreSettings['weeklyHours'] };
    },
  });
}

/** Current time, ticking (default every 30 s) – for live status and countdowns. */
export function useNow(everyMs = 30_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

export function useBucket() {
  return useQuery({ queryKey: ['bucket'], staleTime: Infinity, queryFn: async () => (await firebaseApp()).bucket });
}

/** Menu categories in the owner's order (built-in ones until the owner changes them). */
export function useCategories(): CategoryDef[] {
  const store = useStoreSettings();
  return useMemo(() => categoriesOf(store.data), [store.data]);
}
