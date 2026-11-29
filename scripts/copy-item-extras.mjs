#!/usr/bin/env node
// Copies the photo and/or the add-on groups of one menu item to another.
//   node copy-item-extras.mjs --project pizza-sosi --from "פיצה ענקית" --to "פיצה משפחתית רגילה"          → shows what will change
//   node copy-item-extras.mjs --project pizza-sosi --from "פיצה ענקית" --to "פיצה משפחתית רגילה" --yes    → saves
// Options: --no-photo (keep the target's photo), --no-addons (keep the target's add-ons).
// Name, price, description and category of the target stay as they are. The photo file is shared, not copied
// (the admin never deletes old photos, so both items keep working).
import { parseArgs } from 'node:util';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const { values } = parseArgs({
  options: {
    project: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    yes: { type: 'boolean', default: false },
    'no-photo': { type: 'boolean', default: false },
    'no-addons': { type: 'boolean', default: false },
  },
});
if (!values.project || !values.from || !values.to) {
  console.error('✗ usage: --project pizza-sosi --from "<item>" --to "<item>" [--yes] [--no-photo] [--no-addons]');
  process.exit(1);
}
const db = getFirestore(initializeApp({ credential: applicationDefault(), projectId: values.project }));

async function one(name) {
  const snap = await db.collection('menuItems').where('name', '==', name).get();
  const live = snap.docs.filter((d) => !d.data().deletedAt);
  if (live.length !== 1) {
    const all = (await db.collection('menuItems').get()).docs.filter((d) => !d.data().deletedAt).map((d) => d.data().name);
    const close = all.filter((n) => n.includes(name.split(' ')[0] ?? '')).slice(0, 10);
    console.error(`✗ found ${live.length} items named "${name}"${close.length ? ` – similar: ${close.join(' · ')}` : ''}`);
    process.exit(1);
  }
  return live[0];
}

const src = await one(values.from);
const dst = await one(values.to);
const s = src.data();
const d = dst.data();
const groups = s.addOnGroups ?? [];
const describe = (g) => `${g.name}: ${g.options.map((o) => `${o.name}${o.wholeAgorot ? ` ${o.wholeAgorot / 100}₪` : ''}${o.halfAgorot ? `/${o.halfAgorot / 100}₪ לחצי` : ''}`).join(' · ')}`;

console.log(`from: ${s.name} (₪${s.priceAgorot / 100})  →  to: ${d.name} (₪${d.priceAgorot / 100})`);
const patch = { updatedAt: FieldValue.serverTimestamp() };
if (!values['no-photo']) {
  console.log(`  photo: ${d.imagePath ? 'replace the current photo' : 'add'} ← ${s.imagePath ?? '(source has no photo)'}`);
  if (s.imagePath) patch.imagePath = s.imagePath;
}
if (!values['no-addons']) {
  console.log(`  add-ons: ${(d.addOnGroups ?? []).length} groups now → ${groups.length} groups:`);
  for (const g of groups) console.log(`    → ${describe(g)}`);
  patch.addOnGroups = groups;
}
if (!values.yes) {
  console.log('\nNothing saved. Run again with --yes to save.');
  process.exit(0);
}
await dst.ref.update(patch);
console.log('\n✓ saved – refresh the site to see it.');
