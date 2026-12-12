import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  LIMIT_MAX,
  FEATURES,
  FLAG_STATES,
  MODULES,
  MODULE_KEYS,
  effectiveFeature,
  featureDefinition,
  moduleDefinition,
  moduleState,
  readOverrides,
  type FlagState,
} from '../controls/registry.js';
import { usageOf } from '../controls/limits.service.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/client.js';
import { auditRequestId } from '../observability/request-context.js';
import { isUuid, parseReason, type Body } from './hostel.input.js';
import { stateOf } from './org-state.js';
import type { PlatformContext } from './platform-access.js';

type Tx = Prisma.TransactionClient;
const notFound = () => new NotFoundException({ code: 'NOT_FOUND' });
const bad = (message: string) => new BadRequestException({ code: 'INVALID_INPUT', message });
const conflict = (code: string, message: string) => new ConflictException({ code, message });

/** A contracted limit: a whole number, or null for unlimited. `undefined` means "leave as it is". */
function parseLimit(value: unknown, label: string): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > LIMIT_MAX) {
    throw bad(`${label} must be a whole number from 0 to ${LIMIT_MAX}, or empty for unlimited.`);
  }
  return n;
}

/**
 * Module access, feature flags and capacity limits, set by platform administrators. Every change is one transaction with its
 * audit row (who, which hostel, what it was, what it became, why); every route that calls these requires a fresh second factor.
 * Nothing here touches a resident, a booking or any money.
 */
@Injectable()
export class ControlsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private audit(
    tx: Tx,
    context: PlatformContext,
    action: string,
    organizationId: string | null,
    target: { type: 'hostel' | 'feature'; id: string },
    details: Prisma.InputJsonObject,
  ) {
    return tx.auditEvent.create({
      data: {
        organizationId,
        platformAdminId: context.adminId,
        action,
        targetType: target.type,
        targetId: target.id,
        requestId: auditRequestId(),
        metadata: { result: 'success', ...details },
      },
    });
  }

  private async hostel(id: string) {
    const row = isUuid(id)
      ? await this.prisma.db.organization.findUnique({
          where: { id },
          select: {
            id: true,
            name: true,
            status: true,
            suspendedAt: true,
            pendingActivation: true,
            disabledModules: true,
            featureOverrides: true,
            bedCapacity: true,
            propertyLimit: true,
            staffLimit: true,
          },
        })
      : null;
    if (!row) throw notFound();
    return row;
  }

  private async globalStates(): Promise<Map<string, FlagState>> {
    const rows = await this.prisma.db.platformFeatureFlag.findMany();
    const map = new Map<string, FlagState>(FEATURES.map((f) => [f.key, f.defaultState]));
    for (const r of rows)
      if (map.has(r.key) && (FLAG_STATES as readonly string[]).includes(r.state))
        map.set(r.key, r.state as FlagState);
    return map;
  }

  /** Everything one hostel has: its modules, its features and its limits against current usage. */
  async hostelControls(id: string) {
    const row = await this.hostel(id);
    const [states, usage] = await Promise.all([
      this.globalStates(),
      usageOf(this.prisma.db, row.id),
    ]);
    const overrides = readOverrides(row.featureOverrides);
    return {
      hostel: { id: row.id, name: row.name, state: stateOf(row) },
      modules: MODULES.map((m) => ({
        key: m.key,
        name: m.name,
        description: m.description,
        kind: m.kind,
        state: moduleState(m.key, row.disabledModules),
      })),
      features: FEATURES.map((f) => {
        const globalState = states.get(f.key)!;
        const override = overrides[f.key];
        return {
          key: f.key,
          name: f.name,
          description: f.description,
          globalState,
          override: override ?? null,
          effective: effectiveFeature(globalState, override),
        };
      }),
      limits: {
        beds: { limit: row.bedCapacity, used: usage.BEDS },
        properties: { limit: row.propertyLimit, used: usage.PROPERTIES },
        staff: { limit: row.staffLimit, used: usage.STAFF },
      },
    };
  }

  async setModule(context: PlatformContext, id: string, body: Body) {
    const row = await this.hostel(id);
    const key = typeof body?.module === 'string' ? body.module : '';
    const definition = moduleDefinition(key);
    if (!definition || !MODULE_KEYS.includes(key)) throw bad('Choose one of the listed modules.');
    if (typeof body?.enabled !== 'boolean') throw bad('Say whether the module is on or off.');
    const reason = parseReason(body);
    if (definition.kind === 'CORE')
      throw conflict('CORE_MODULE', 'A core module cannot be switched off.');
    if (definition.kind === 'COMING_SOON')
      throw conflict('COMING_SOON', 'This module is not built yet and cannot be switched on.');
    const enabled = body.enabled;
    await this.prisma.db.$transaction(async (tx) => {
      // The row lock makes two simultaneous changes to one hostel apply one after the other, never over each other.
      const locked = await tx.$queryRaw<
        { disabled_modules: string[] }[]
      >`SELECT disabled_modules FROM organizations WHERE id = ${row.id}::uuid FOR UPDATE`;
      const before = locked[0]?.disabled_modules ?? [];
      const next = enabled ? before.filter((m) => m !== key) : [...new Set([...before, key])];
      if (next.length === before.length && before.includes(key) === !enabled) return; // already so
      await tx.organization.update({ where: { id: row.id }, data: { disabledModules: next } });
      await this.audit(
        tx,
        context,
        'platform.control.module',
        row.id,
        { type: 'hostel', id: row.id },
        {
          control: 'module',
          key,
          previous: before.includes(key) ? 'DISABLED' : 'ENABLED',
          next: enabled ? 'ENABLED' : 'DISABLED',
          reason,
        },
      );
    });
  }

  async setLimits(context: PlatformContext, id: string, body: Body) {
    const row = await this.hostel(id);
    const wanted = {
      beds: parseLimit(body?.beds, 'Bed capacity'),
      properties: parseLimit(body?.properties, 'Properties'),
      staff: parseLimit(body?.staff, 'Staff accounts'),
    };
    if (Object.values(wanted).every((v) => v === undefined))
      throw bad('Give at least one limit to set.');
    const reason = parseReason(body);
    await this.prisma.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        { bed_capacity: number | null; property_limit: number | null; staff_limit: number | null }[]
      >`SELECT bed_capacity, property_limit, staff_limit FROM organizations WHERE id = ${row.id}::uuid FOR UPDATE`;
      const before = {
        beds: locked[0]?.bed_capacity ?? null,
        properties: locked[0]?.property_limit ?? null,
        staff: locked[0]?.staff_limit ?? null,
      };
      const next = {
        beds: wanted.beds === undefined ? before.beds : wanted.beds,
        properties: wanted.properties === undefined ? before.properties : wanted.properties,
        staff: wanted.staff === undefined ? before.staff : wanted.staff,
      };
      if (
        next.beds === before.beds &&
        next.properties === before.properties &&
        next.staff === before.staff
      )
        return;
      // Lowering a limit below current use changes nothing that exists: it only stops NEW beds, properties and accounts.
      await tx.organization.update({
        where: { id: row.id },
        data: { bedCapacity: next.beds, propertyLimit: next.properties, staffLimit: next.staff },
      });
      await this.audit(
        tx,
        context,
        'platform.control.limits',
        row.id,
        { type: 'hostel', id: row.id },
        { control: 'limits', previous: before, next, reason },
      );
    });
  }

  async features() {
    const [states, counts] = await Promise.all([
      this.globalStates(),
      this.prisma.db.organization.findMany({ select: { featureOverrides: true } }),
    ]);
    return FEATURES.map((f) => {
      const overrides = counts.map((o) => readOverrides(o.featureOverrides)[f.key]);
      return {
        key: f.key,
        name: f.name,
        description: f.description,
        defaultState: f.defaultState,
        state: states.get(f.key)!,
        hostelsOn: overrides.filter((v) => v === true).length,
        hostelsOff: overrides.filter((v) => v === false).length,
      };
    });
  }

  async setFeature(context: PlatformContext, key: string, body: Body) {
    const definition = featureDefinition(key);
    if (!definition) throw notFound();
    const state = typeof body?.state === 'string' ? body.state : '';
    if (!(FLAG_STATES as readonly string[]).includes(state))
      throw bad('Choose Off, Pilot, Beta or On.');
    const reason = parseReason(body);
    await this.prisma.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { state: string }[]
      >`SELECT state FROM platform_feature_flags WHERE key = ${key} FOR UPDATE`;
      const before = rows[0]?.state ?? definition.defaultState;
      if (before === state) return;
      await tx.platformFeatureFlag.upsert({
        where: { key },
        create: { key, state, updatedByAdminId: context.adminId },
        update: { state, updatedAt: new Date(), updatedByAdminId: context.adminId },
      });
      await this.audit(
        tx,
        context,
        'platform.control.feature',
        null,
        { type: 'feature', id: key },
        { control: 'feature', key, previous: before, next: state, reason },
      );
    });
  }

  /** A hostel's own setting for a flag: true or false, or null to remove it and follow the global state again. */
  async setOverride(context: PlatformContext, id: string, key: string, body: Body) {
    const row = await this.hostel(id);
    if (!featureDefinition(key)) throw notFound();
    const enabled = body?.enabled;
    if (enabled !== true && enabled !== false && enabled !== null)
      throw bad('Choose on, off or follow the global setting.');
    const reason = parseReason(body);
    await this.prisma.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        { feature_overrides: unknown }[]
      >`SELECT feature_overrides FROM organizations WHERE id = ${row.id}::uuid FOR UPDATE`;
      const before = readOverrides(locked[0]?.feature_overrides);
      const next = { ...before };
      if (enabled === null) delete next[key];
      else next[key] = enabled;
      if (before[key] === next[key]) return;
      await tx.organization.update({ where: { id: row.id }, data: { featureOverrides: next } });
      await this.audit(
        tx,
        context,
        'platform.control.override',
        row.id,
        { type: 'hostel', id: row.id },
        {
          control: 'override',
          key,
          previous: before[key] ?? null,
          next: next[key] ?? null,
          reason,
        },
      );
    });
  }

  /** Every hostel's limits against current use, for the Capacity limits page. */
  async limitsTable() {
    const db = this.prisma.db;
    const [orgs, beds, properties, staff] = await Promise.all([
      db.organization.findMany({
        select: {
          id: true,
          name: true,
          status: true,
          suspendedAt: true,
          pendingActivation: true,
          bedCapacity: true,
          propertyLimit: true,
          staffLimit: true,
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }),
      db.bed.groupBy({
        by: ['organizationId'],
        where: { archivedAt: null, room: { archivedAt: null, floor: { archivedAt: null } } },
        _count: { _all: true },
      }),
      db.property.groupBy({
        by: ['organizationId'],
        where: { archivedAt: null },
        _count: { _all: true },
      }),
      db.membership.groupBy({
        by: ['organizationId'],
        where: { status: 'ACTIVE', user: { status: 'ACTIVE' } },
        _count: { _all: true },
      }),
    ]);
    const by = (rows: { organizationId: string; _count: { _all: number } }[]) =>
      new Map(rows.map((r) => [r.organizationId, r._count._all]));
    const [b, p, s] = [by(beds), by(properties), by(staff)];
    return orgs.map((o) => ({
      id: o.id,
      name: o.name,
      state: stateOf(o),
      beds: { limit: o.bedCapacity, used: b.get(o.id) ?? 0 },
      properties: { limit: o.propertyLimit, used: p.get(o.id) ?? 0 },
      staff: { limit: o.staffLimit, used: s.get(o.id) ?? 0 },
    }));
  }
}
