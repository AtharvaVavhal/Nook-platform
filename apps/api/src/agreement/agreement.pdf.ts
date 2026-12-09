import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { inrText, pdfSafe, type AgreementTerms } from './agreement.rules.js';

export interface AgreementDocument {
  title: string;
  clauses: readonly string[];
  terms: AgreementTerms;
  agreementNo: number;
  templateVersion: number;
  issuedAt: Date;
}

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 56;
const BODY = 10.5;
const LINE = 15;
const INK = rgb(0.1, 0.1, 0.1);
const MUTED = rgb(0.4, 0.4, 0.4);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "2026-12-08" -> "08 Dec 2026". Dates are calendar dates; no time zone is involved. */
function dayText(value: string): string {
  const [year, month, day] = value.split('-');
  return `${day} ${MONTHS[Number(month) - 1]} ${year}`;
}
function monthText(value: string): string {
  const [year, month] = value.split('-');
  return `${FULL_MONTHS[Number(month) - 1]} ${year}`;
}
/** The calendar date an instant falls on in India. The PDF carries no clock time. */
function istDay(instant: Date): string {
  return new Date(instant.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= width) line = candidate;
    else {
      if (line) lines.push(line);
      // A single very long word is split so it can never run off the page.
      let rest = word;
      while (font.widthOfTextAtSize(rest, size) > width) {
        let cut = rest.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut -= 1;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * The issued document: details the system filled in, the hostel's numbered clauses and a plain statement of what a digital
 * acknowledgement is. Standard fonts only (no network, no external files). The result is stored once and never regenerated.
 */
export async function renderAgreementPdf(doc: AgreementDocument): Promise<Buffer> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const issued = istDay(doc.issuedAt);
  pdf.setTitle(pdfSafe(doc.title, 'The title'));
  pdf.setAuthor(doc.terms.hostelName);
  pdf.setProducer('NOOK');
  pdf.setCreator('NOOK');
  pdf.setCreationDate(doc.issuedAt);
  pdf.setModificationDate(doc.issuedAt);

  // One font entry per page and font, not one per line of text: smaller files and the same rendering in every viewer.
  const current = new WeakMap<PDFPage, PDFFont>();
  const put = (
    on: PDFPage,
    text: string,
    o: { x: number; y: number; size: number; font: PDFFont; color: ReturnType<typeof rgb> },
  ) => {
    if (current.get(on) !== o.font) {
      on.setFont(o.font);
      current.set(on, o.font);
    }
    on.drawText(text, { x: o.x, y: o.y, size: o.size, color: o.color });
  };

  const contentWidth = PAGE.width - MARGIN * 2;
  let page: PDFPage = pdf.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - MARGIN;
  const room = (needed: number) => {
    if (y - needed < MARGIN + 28) {
      page = pdf.addPage([PAGE.width, PAGE.height]);
      y = PAGE.height - MARGIN;
    }
  };
  const paragraph = (
    text: string,
    opts: {
      font?: PDFFont;
      size?: number;
      indent?: number;
      color?: ReturnType<typeof rgb>;
      gap?: number;
    } = {},
  ) => {
    const font = opts.font ?? regular;
    const size = opts.size ?? BODY;
    const indent = opts.indent ?? 0;
    for (const line of wrap(text, font, size, contentWidth - indent)) {
      room(LINE);
      put(page, line, {
        x: MARGIN + indent,
        y: y - size,
        size,
        font,
        color: opts.color ?? INK,
      });
      y -= LINE;
    }
    y -= opts.gap ?? 4;
  };

  paragraph(doc.terms.hostelName, { font: regular, size: 10, color: MUTED, gap: 2 });
  paragraph(doc.title, { font: bold, size: 18, gap: 6 });
  paragraph(
    `Agreement version ${doc.agreementNo} · wording version ${doc.templateVersion} · issued ${dayText(issued)}`,
    {
      size: 9,
      color: MUTED,
      gap: 14,
    },
  );

  paragraph('Agreement details', { font: bold, size: 12, gap: 6 });
  const t = doc.terms;
  const rows: Array<[string, string]> = [
    ['Resident', t.residentName],
    ['Property', t.propertyName],
    ['Room and bed', `Room ${t.roomLabel}, bed ${t.bedLabel}`],
    ['Stay starts', dayText(t.startDate)],
    ...(t.endDate ? ([['Stay ends', dayText(t.endDate)]] as Array<[string, string]>) : []),
    ['Monthly rent', `${inrText(t.monthlyRent)} (from ${monthText(t.rentFromMonth)})`],
    ...t.upcomingRent.map((step): [string, string] => [
      'Rent change',
      `${inrText(step.amount)} from ${monthText(step.effectiveMonth)}`,
    ]),
    ['Security deposit', inrText(t.securityDeposit)],
    ['Notice before leaving', `${t.noticePeriodDays} days`],
  ];
  for (const [label, value] of rows) {
    const valueLines = wrap(value, regular, BODY, contentWidth - 150);
    room(LINE * valueLines.length);
    put(page, label, { x: MARGIN, y: y - BODY, size: BODY, font: bold, color: MUTED });
    for (const line of valueLines) {
      put(page, line, { x: MARGIN + 150, y: y - BODY, size: BODY, font: regular, color: INK });
      y -= LINE;
    }
  }
  y -= 12;

  room(LINE * 4); // keep the heading with its first clause
  paragraph('Terms', { font: bold, size: 12, gap: 6 });
  doc.clauses.forEach((clause, index) => {
    const lines = wrap(clause, regular, BODY, contentWidth - 24);
    room(LINE * Math.min(lines.length, 3));
    put(page, `${index + 1}.`, {
      x: MARGIN,
      y: y - BODY,
      size: BODY,
      font: regular,
      color: INK,
    });
    for (const line of lines) {
      room(LINE);
      put(page, line, { x: MARGIN + 24, y: y - BODY, size: BODY, font: regular, color: INK });
      y -= LINE;
    }
    y -= 5;
  });

  y -= 10;
  room(LINE * 6); // keep the heading with its paragraph
  paragraph('How this agreement is accepted', { font: bold, size: 12, gap: 6 });
  paragraph(
    "The resident accepts this agreement digitally in the NOOK resident portal after signing in with a phone verification code and typing their full name. NOOK keeps the resident identity, the typed name, the time of acceptance and the fingerprint of this document. This is a digital acknowledgement. It is not an Aadhaar eSign or a digital signature certificate. Stamp duty and registration, where they apply, are the hostel's responsibility.",
    { size: 9.5, color: MUTED },
  );

  const pages = pdf.getPages();
  pages.forEach((p, index) => {
    put(
      p,
      `${t.hostelName} · Agreement version ${doc.agreementNo} · Page ${index + 1} of ${pages.length}`,
      {
        x: MARGIN,
        y: MARGIN - 8,
        size: 8,
        font: regular,
        color: MUTED,
      },
    );
  });
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}
