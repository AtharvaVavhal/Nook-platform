import type { IconName } from '../ui/Icon.js';
import { hrefs, type NavSection } from '../lib/route.js';

/** Four places, each with data behind it. Payments, the deposit and the vacating notice are reached from Home, Rent and Stay. */
export const NAV: Array<{
  section: NavSection;
  label: string;
  short: string;
  href: string;
  icon: IconName;
}> = [
  { section: 'home', label: 'Home', short: 'Home', href: hrefs.home, icon: 'home' },
  { section: 'stay', label: 'Stay', short: 'Stay', href: hrefs.stay, icon: 'bed' },
  { section: 'rent', label: 'Rent', short: 'Rent', href: hrefs.rent, icon: 'receipt' },
  { section: 'profile', label: 'Profile', short: 'Profile', href: hrefs.profile, icon: 'user' },
];
