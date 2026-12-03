import { doc, getDoc } from 'firebase/firestore';
import { API } from '@pizza-sosi/contracts';
import { db, callAdmin } from './firebase';

let checked = false;

/**
 * The site reads the menu as one ready document that the server rebuilds on every menu change.
 * Right after this feature is deployed it doesn't exist yet: the first admin screen builds it once.
 * (Until then the site simply reads dishes one by one.) Silent – never bothers the user.
 */
export function ensurePublicMenu() {
  if (checked) return;
  checked = true;
  void getDoc(doc(db, 'publicData', 'menuVersion'))
    .then((s) => (s.exists() ? null : callAdmin(API.adminRebuildPublicMenu, {})))
    .catch(() => {
      checked = false;
    });
}

let hourly = 0;

/**
 * Safety net while the admin is open (the kitchen tablet, all day): once an hour the server compares
 * the ready menu with the dishes and fixes it if a rebuild after a change ever failed.
 */
export function startHourlyMenuCheck() {
  if (hourly) return () => {};
  hourly = window.setInterval(() => void callAdmin(API.adminRebuildPublicMenu, {}).catch(() => {}), 60 * 60_000);
  return () => {
    window.clearInterval(hourly);
    hourly = 0;
  };
}
