// The module and feature registries (V2.5c). Plain data and pure functions: nothing here reads a database or a request.

/** CORE modules can never be switched off. OPTIONAL modules are built and can be. COMING_SOON modules are not built and cannot be turned on. */
export type ModuleKind = 'CORE' | 'OPTIONAL' | 'COMING_SOON';

export interface ModuleDefinition {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly kind: ModuleKind;
}

const PLANNED = 'Planned. Not built yet.';
export const MODULES = [
  {
    key: 'RESIDENT_MANAGEMENT',
    name: 'Resident management',
    description: 'Residents, enquiries, bookings, admissions, check-ins and check-outs.',
    kind: 'CORE',
  },
  {
    key: 'ROOM_BED_MANAGEMENT',
    name: 'Room and bed management',
    description: 'Properties, floors, rooms and beds, and where each resident stays.',
    kind: 'CORE',
  },
  {
    key: 'RENT_MANAGEMENT',
    name: 'Rent management',
    description: 'Invoices, payments, deposits and corrections.',
    kind: 'CORE',
  },
  {
    key: 'DIGITAL_AGREEMENTS',
    name: 'Digital agreements',
    description: 'Agreement wording, issue to residents and their acknowledgement.',
    kind: 'OPTIONAL',
  },
  {
    key: 'RESIDENT_PORTAL',
    name: 'Resident portal',
    description: 'Residents sign in with their phone number to see their stay and dues.',
    kind: 'OPTIONAL',
  },
  {
    key: 'COMPLAINTS_MAINTENANCE',
    name: 'Complaints and maintenance',
    description: PLANNED,
    kind: 'COMING_SOON',
  },
  { key: 'NOOK_GATE', name: 'Nook Gate', description: PLANNED, kind: 'COMING_SOON' },
  { key: 'NOOK_CONNECT', name: 'Nook Connect', description: PLANNED, kind: 'COMING_SOON' },
  { key: 'NOOK_PAYMENTS', name: 'Nook Payments', description: PLANNED, kind: 'COMING_SOON' },
  { key: 'NOOK_INSIGHTS', name: 'Nook Insights', description: PLANNED, kind: 'COMING_SOON' },
] as const satisfies readonly ModuleDefinition[];

export type ModuleKey = (typeof MODULES)[number]['key'];
export const MODULE_KEYS: readonly string[] = MODULES.map((m) => m.key);
export const moduleDefinition = (key: string): ModuleDefinition | undefined =>
  MODULES.find((m) => m.key === key);

export type ModuleState = 'CORE' | 'ENABLED' | 'DISABLED' | 'COMING_SOON';

/** What a hostel's module looks like. A hostel keeps every built module until an administrator switches one off. */
export function moduleState(key: string, disabled: readonly string[]): ModuleState {
  const found = moduleDefinition(key);
  if (!found) throw new Error(`unknown module ${key}`);
  if (found.kind === 'CORE') return 'CORE';
  if (found.kind === 'COMING_SOON') return 'COMING_SOON';
  return disabled.includes(key) ? 'DISABLED' : 'ENABLED';
}

/** Whether a built module is usable. Core modules always are; a module that is not built never is. */
export const isModuleEnabled = (key: string, disabled: readonly string[]): boolean => {
  const state = moduleState(key, disabled);
  return state === 'CORE' || state === 'ENABLED';
};

// ---------------------------------------------------------------------------------------------------------------------
// Feature flags. A flag has no effect until the feature it names reads it, and it can never stand in for a permission,
// a tenant check or a financial rule: code asks `effectiveFeature` only AFTER those have passed.

export const FLAG_STATES = ['OFF', 'PILOT', 'BETA', 'ON'] as const;
export type FlagState = (typeof FLAG_STATES)[number];

export interface FeatureDefinition {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly defaultState: FlagState;
}

export const FEATURES = [
  {
    key: 'subscription-management',
    name: 'Subscription management',
    description: 'Plans and billing for hostels. Reserved for V2.6; nothing reads this flag yet.',
    defaultState: 'OFF',
  },
  {
    key: 'insights-preview',
    name: 'Insights preview',
    description:
      'Early access to the planned Nook Insights figures. Reserved; nothing reads this flag yet.',
    defaultState: 'OFF',
  },
] as const satisfies readonly FeatureDefinition[];

export const FEATURE_KEYS: readonly string[] = FEATURES.map((f) => f.key);
export const featureDefinition = (key: string): FeatureDefinition | undefined =>
  FEATURES.find((f) => f.key === key);

/**
 * Precedence, highest first: the hostel's own override, then the global state, then the registry default (the global state
 * when no one has changed it). ON reaches every hostel without an override; PILOT and BETA reach only hostels that were given
 * an explicit `true`; OFF reaches none.
 */
export function effectiveFeature(state: FlagState, override: boolean | undefined): boolean {
  if (override !== undefined) return override;
  return state === 'ON';
}

/** Overrides as stored: only keys in the registry, only booleans. Anything else is dropped, never trusted. */
export function readOverrides(value: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, v] of Object.entries(value)) {
      if (FEATURE_KEYS.includes(key) && typeof v === 'boolean') out[key] = v;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Capacity limits.

export const LIMITS = ['BEDS', 'PROPERTIES', 'STAFF'] as const;
export type LimitKind = (typeof LIMITS)[number];
export const LIMIT_MAX = 100000;

/** Wording for a refused creation. */
export const LIMIT_NOUN: Record<LimitKind, string> = {
  BEDS: 'beds',
  PROPERTIES: 'properties',
  STAFF: 'staff accounts',
};
