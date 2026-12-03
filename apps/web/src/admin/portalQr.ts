import qrcode from 'qrcode-generator';

/** The resident portal's public address. A printed QR carries it for good: never change this or the `hostel` parameter. */
export const RESIDENT_PORTAL_ORIGIN = 'https://resident.trynook.in';

/** White margin around the code, in modules. Scanners need at least four. */
export const QUIET_ZONE = 4;
export const PNG_SIZE = 2048;
/** Midnight Indigo on white: the brand colour, with far more contrast than a scanner needs. */
export const QR_DARK = '#171338';
export const QR_LIGHT = '#ffffff';

export function portalUrl(publicId: string): string {
  if (!/^[0-9a-f]{12}$/.test(publicId)) throw new Error('not a hostel public id');
  return `${RESIDENT_PORTAL_ORIGIN}/?hostel=${publicId}`;
}

/** The dark modules of the code, error correction level Q (survives about a quarter of the print being damaged). */
export function qrModules(text: string): boolean[][] {
  const qr = qrcode(0, 'Q');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  return Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, column) => qr.isDark(row, column)),
  );
}

export function qrSvg(modules: boolean[][]): string {
  const side = modules.length + QUIET_ZONE * 2;
  const path = modules
    .flatMap((row, y) =>
      row.map((dark, x) => (dark ? `M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z` : '')),
    )
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${PNG_SIZE}" height="${PNG_SIZE}" ` +
    `viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges">` +
    `<rect width="${side}" height="${side}" fill="${QR_LIGHT}"/>` +
    `<path d="${path}" fill="${QR_DARK}"/></svg>`
  );
}

/** Whole pixels per module, centred, so a 2048 px image has sharp edges and at least the required quiet zone. */
export function pngLayout(moduleCount: number): { scale: number; offset: number } {
  const scale = Math.floor(PNG_SIZE / (moduleCount + QUIET_ZONE * 2));
  return { scale, offset: Math.floor((PNG_SIZE - scale * moduleCount) / 2) };
}

export function qrPngBlob(modules: boolean[][]): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = PNG_SIZE;
  canvas.height = PNG_SIZE;
  const context = canvas.getContext('2d');
  if (!context) return Promise.reject(new Error('canvas unavailable'));
  context.fillStyle = QR_LIGHT;
  context.fillRect(0, 0, PNG_SIZE, PNG_SIZE);
  context.fillStyle = QR_DARK;
  const { scale, offset } = pngLayout(modules.length);
  modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) context.fillRect(offset + x * scale, offset + y * scale, scale, scale);
    }),
  );
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('could not make the image'))),
      'image/png',
    ),
  );
}

export function fileStem(hostelName: string): string {
  const slug = hostelName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `nook-resident-portal-qr${slug ? `-${slug}` : ''}`;
}
