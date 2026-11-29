#!/usr/bin/env node
// Copies the photo and/or the add-on groups of one menu item to another.
//   node copy-item-extras.mjs --project pizza-sosi --from "פיצה ענקית" --to "פיצה משפחתית רגילה"          → shows what will change
//   node copy-item-extras.mjs --project pizza-sosi --from "פיצה ענקית" --to "פיצה משפחתית רגילה" --yes    → saves
// Options: --no-photo (keep the target's photo), --no-addons (keep the target's add-ons).
// One group only, to several items (the rest of their add-ons stay; a group with the same name is replaced):
//   node copy-item-extras.mjs --project pizza-sosi --from "פיצה ענקית" --group "רוטב" --to "פיצה זוגית" --to "פיצה אישית למבוגר" [--yes]
// Name, price, description and category of the target stay as they are. The photo file is shared, not copied
// (the admin never deletes old photos, so both items keep working).
import { parseArgs } from 'node:util';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const { values } = parseArgs({
  options: {
    project: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string', multiple: true },
    group: { type: 'string' },
    yes: { type: 'boolean', default: false },
    'no-photo': { type: 'boolean', default: false },
    'no-addons': { type: 'boolean', default: false },
  },
});
if (!values.project || !values.from || !values.to?.length) {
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
const s = src.data();
const describe = (g) => `${g.name}${g.selection === 'single' ? ' (בחירת חובה)' : ''}: ${g.options.map((o) => `${o.name}${o.wholeAgorot ? ` ${o.wholeAgorot / 100}₪` : ''}${o.halfAgorot ? `/${o.halfAgorot / 100}₪ לחצי` : ''}`).join(' · ')}`;

let only = null;
if (values.group) {
  only = (s.addOnGroups ?? []).find((g) => g.name.trim() === values.group.trim());
  if (!only) {
    console.error(`✗ "${s.name}" has no group "${values.group}" – it has: ${(s.addOnGroups ?? []).map((g) => g.name).join(' · ')}`);
    process.exit(1);
  }
  console.log(`group from ${s.name}: ${describe(only)}`);
}
if (values.to.length > 1 && !only) {
  console.error('✗ several --to items: add --group "<name>" (copying everything to many items at once is too easy to get wrong)');
  process.exit(1);
}

const updates = [];
for (const name of values.to) {
  const dst = await one(name);
  const d = dst.data();
  const patch = { updatedAt: FieldValue.serverTimestamp() };
  console.log(`\n→ ${d.name} (₪${d.priceAgorot / 100})`);
  if (only) {
    const groups = [...(d.addOnGroups ?? [])];
    const at = groups.findIndex((g) => g.name.trim() === only.name.trim());
    if (at >= 0) groups[at] = { ...only, order: groups[at].order };
    else groups.unshift(only); // first, so the required choice is asked first
    patch.addOnGroups = groups.map((g, i) => ({ ...g, order: i + 1 }));
    console.log(`  ${at >= 0 ? 'replace' : 'add'} "${only.name}" → groups: ${patch.addOnGroups.map((g) => g.name).join(' · ')}`);
  } else {
    if (!values['no-photo']) {
      console.log(`  photo: ${d.imagePath ? 'replace the current photo' : 'add'} ← ${s.imagePath ?? '(source has no photo)'}`);
      if (s.imagePath) patch.imagePath = s.imagePath;
    }
    if (!values['no-addons']) {
      const groups = s.addOnGroups ?? [];
      console.log(`  add-ons: ${(d.addOnGroups ?? []).length} groups now → ${groups.length} groups:`);
      for (const g of groups) console.log(`    → ${describe(g)}`);
      patch.addOnGroups = groups;
    }
  }
  updates.push([dst.ref, patch]);
}
if (!values.yes) {
  console.log('\nNothing saved. Run again with --yes to save.');
  process.exit(0);
}
for (const [ref, patch] of updates) await ref.update(patch);
console.log(`\n✓ saved ${updates.length} item(s) – refresh the site to see it.`);
