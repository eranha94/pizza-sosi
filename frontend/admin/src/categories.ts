import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { categoriesOf, DEFAULT_CATEGORIES, type CategoryDef } from '@pizza-sosi/contracts';
import { db } from './firebase';

/** The menu categories in the owner's order, live from settings/store (built-in ones until the list is edited). */
export function useCategories(): CategoryDef[] {
  const [cats, setCats] = useState<CategoryDef[]>(DEFAULT_CATEGORIES);
  useEffect(
    () =>
      onSnapshot(
        doc(db, 'settings', 'store'),
        (s) => setCats(categoriesOf(s.data() as { categories?: CategoryDef[] } | undefined)),
        () => {},
      ),
    [],
  );
  return cats;
}
