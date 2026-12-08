import { formatDate, formatMoney } from './financeFormat';

function indianMobile(value: string): string | null {
  let digits = value.replace(/[\s().+-]/g, '');
  if (digits.startsWith('0091')) digits = digits.slice(4);
  else if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? `91${digits}` : null;
}

/** A WhatsApp link with the message filled in. Nothing is sent until a person presses send. */
export function reminderLink(
  invoice: {
    residentName: string;
    residentPhone?: string | null;
    number: string;
    balance: string;
    dueDate: string;
    isOverdue: boolean;
  },
  hostelName: string,
): string | null {
  const phone = invoice.residentPhone ? indianMobile(invoice.residentPhone) : null;
  if (!invoice.isOverdue || !phone) return null;
  const text = `Hello ${invoice.residentName}, this is a reminder from ${hostelName}. Invoice ${invoice.number} has ${formatMoney(invoice.balance)} unpaid. It was due on ${formatDate(invoice.dueDate)}. If you have already paid, please share the payment details. Thank you.`;
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}
