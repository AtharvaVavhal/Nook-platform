// Validation for Superadmin hostel and account requests. Only the fields named here are ever written.
import { BadRequestException } from '@nestjs/common';

export type Body = Record<string, unknown> | undefined;

const bad = (message: string) => new BadRequestException({ code: 'INVALID_INPUT', message });
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

function text(value: unknown, label: string, max: number, min = 1): string {
  const out = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (out.length < min || out.length > max) {
    throw bad(`${label} must be ${min} to ${max} characters.`);
  }
  return out;
}
const optional = <T>(value: unknown, parse: (v: unknown) => T): T | null =>
  value === undefined || value === null || value === '' ? null : parse(value);

function email(value: unknown, label: string): string {
  const out = text(value, label, 254).toLowerCase();
  if (!EMAIL.test(out)) throw bad(`${label} must be a valid e-mail address.`);
  return out;
}

export function parseProfile(body: Body) {
  return {
    name: text(body?.name, 'Hostel name', 100),
    contactName: optional(body?.contactName, (v) => text(v, 'Contact name', 100)),
    contactPhone: optional(body?.contactPhone, (v) => {
      const out = text(v, 'Contact phone', 20);
      if (!/^\+?[0-9 -]{7,20}$/.test(out)) throw bad('Contact phone must be a phone number.');
      return out;
    }),
    contactEmail: optional(body?.contactEmail, (v) => email(v, 'Contact e-mail')),
    city: optional(body?.city, (v) => text(v, 'City', 100)),
    bedCapacity: optional(body?.bedCapacity, (v) => {
      const n = typeof v === 'string' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 10000) {
        throw bad('Bed capacity must be a whole number from 0 to 10000.');
      }
      return n;
    }),
  };
}

/** The role is never taken from the request: the route decides whether this is an owner or a manager. */
export const parseOwner = (body: Body) => ({
  email: email(body?.email, 'E-mail'),
  displayName: text(body?.name, 'Name', 100),
});

/** A minimal property: a code and a name. Floors, rooms and beds are set up by the owner in the staff app. */
export const parseProperty = (body: Body) => ({
  code: text(body?.code, 'Property code', 64),
  name: text(body?.name, 'Property name', 100),
});

/** Activation starts billing and registration, so the administrator types the hostel name to confirm it. */
export const parseConfirmName = (body: Body) =>
  typeof body?.confirmName === 'string' ? body.confirmName.trim() : '';

export const parseReason = (body: Body) => text(body?.reason, 'Reason', 300, 5);

export function parseSuspension(body: Body) {
  const kind = body?.kind;
  if (kind !== 'COMMERCIAL' && kind !== 'SECURITY') {
    throw bad('Choose a commercial or security suspension.');
  }
  return {
    kind,
    reason: parseReason(body),
    confirmName: typeof body?.confirmName === 'string' ? body.confirmName.trim() : '',
  };
}
