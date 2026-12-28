/** Hash routes, so the portal needs no server-side rewrite rules. Unknown paths are a "not found" page, never a blank screen. */
export type Route =
  | { name: 'home' }
  | { name: 'deposits' }
  | { name: 'vacating-notice' }
  | { name: 'stay' }
  | { name: 'agreement' }
  | { name: 'agreement-detail'; id: string }
  | { name: 'rent' }
  | { name: 'invoice'; id: string }
  | { name: 'payments' }
  | { name: 'receipt'; id: string }
  | { name: 'profile' }
  | { name: 'notFound' };

/** The four places in the navigation. Payments, deposits and receipts keep their own addresses and live under Rent. */
export type NavSection = 'home' | 'stay' | 'rent' | 'profile';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const [a, b, c] = parts;
  if (parts.length === 0) return { name: 'home' };
  if (parts.length === 1) {
    if (a === 'deposits') return { name: 'deposits' };
    if (a === 'vacating-notice') return { name: 'vacating-notice' };
    if (a === 'stay') return { name: 'stay' };
    if (a === 'agreement') return { name: 'agreement' };
    if (a === 'rent') return { name: 'rent' };
    if (a === 'payments') return { name: 'payments' };
    if (a === 'profile') return { name: 'profile' };
  }
  if (parts.length === 2 && a === 'agreement' && b && UUID.test(b))
    return { name: 'agreement-detail', id: b };
  if (parts.length === 3 && a === 'rent' && b === 'invoice' && c && UUID.test(c))
    return { name: 'invoice', id: c };
  if (parts.length === 3 && a === 'payments' && b === 'receipt' && c && UUID.test(c))
    return { name: 'receipt', id: c };
  return { name: 'notFound' };
}

export const hrefs = {
  home: '#/',
  deposits: '#/deposits',
  vacatingNotice: '#/vacating-notice',
  stay: '#/stay',
  agreement: '#/agreement',
  agreementDetail: (id: string) => `#/agreement/${id}`,
  rent: '#/rent',
  payments: '#/payments',
  profile: '#/profile',
  invoice: (id: string) => `#/rent/invoice/${id}`,
  receipt: (id: string) => `#/payments/receipt/${id}`,
} as const;

export function sectionOf(route: Route): NavSection {
  switch (route.name) {
    case 'stay':
    case 'agreement':
    case 'agreement-detail':
    case 'vacating-notice':
      return 'stay';
    case 'rent':
    case 'invoice':
    case 'payments':
    case 'receipt':
    case 'deposits':
      return 'rent';
    case 'profile':
      return 'profile';
    default:
      return 'home';
  }
}

export function titleOf(route: Route): string {
  switch (route.name) {
    case 'home':
      return 'Home';
    case 'deposits':
      return 'Security Deposit';
    case 'vacating-notice':
      return 'Vacating Notice';
    case 'stay':
      return 'My Stay';
    case 'rent':
      return 'Rent & Invoices';
    case 'invoice':
      return 'Invoice';
    case 'payments':
      return 'Payments';
    case 'receipt':
      return 'Receipt';
    case 'agreement':
    case 'agreement-detail':
      return 'Agreement';
    case 'profile':
      return 'Profile';
    default:
      return 'Page not found';
  }
}
