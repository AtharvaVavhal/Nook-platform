import { BadRequestException } from '@nestjs/common';
import { todayIst, istDateOf } from '../common/time.js';

export const NOTICE_PERIOD_DAYS = 30;

export const ACTIVE_NOTICE_STATUSES = [
  'PENDING',
  'APPROVED',
  'INSUFFICIENT_NOTICE',
  'WAIVED',
] as const;
export const TERMINAL_NOTICE_STATUSES = ['WITHDRAWN', 'COMPLETED'] as const;
export const ALL_NOTICE_STATUSES = [
  ...ACTIVE_NOTICE_STATUSES,
  ...TERMINAL_NOTICE_STATUSES,
] as const;

export type NoticeStatus = (typeof ALL_NOTICE_STATUSES)[number];
export type ActiveNoticeStatus = (typeof ACTIVE_NOTICE_STATUSES)[number];
export type TerminalNoticeStatus = (typeof TERMINAL_NOTICE_STATUSES)[number];

export function assertNoticePeriodDays(days: number) {
  if (days !== NOTICE_PERIOD_DAYS) {
    throw new BadRequestException(`Notice period must be exactly ${NOTICE_PERIOD_DAYS} days`);
  }
}

export function assertIntendedDepartureAfterSubmission(
  intendedDeparture: string | Date,
  submittedAt: Date,
) {
  const intended =
    typeof intendedDeparture === 'string' ? new Date(intendedDeparture) : intendedDeparture;
  const submissionDate = istDateOf(submittedAt);
  if (intended <= submissionDate) {
    throw new BadRequestException(
      'Intended departure date must be after the notice submission date',
    );
  }
}

export function calculateNoticeCompletionDate(
  submittedAt: Date,
  noticePeriodDays = NOTICE_PERIOD_DAYS,
): Date {
  const submissionDate = istDateOf(submittedAt);
  const completion = new Date(submissionDate);
  completion.setUTCDate(completion.getUTCDate() + noticePeriodDays);
  return completion;
}

export function calculateNoticeStatus(
  intendedDeparture: Date,
  noticeCompletionDate: Date,
  currentStatus: NoticeStatus,
): ActiveNoticeStatus {
  if (currentStatus === 'WAIVED') return 'WAIVED';
  if (TERMINAL_NOTICE_STATUSES.includes(currentStatus as TerminalNoticeStatus)) {
    throw new BadRequestException('Notice is no longer active');
  }
  return intendedDeparture < noticeCompletionDate ? 'INSUFFICIENT_NOTICE' : 'APPROVED';
}

export function calculateRemainingDays(noticeCompletionDate: Date, now: Date = new Date()): number {
  const today = todayIst(now);
  const completion = istDateOf(noticeCompletionDate);
  const diffMs = completion.getTime() - today.getTime();
  return Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
}

export function isNoticeActive(status: NoticeStatus): boolean {
  return ACTIVE_NOTICE_STATUSES.includes(status as ActiveNoticeStatus);
}

export function isNoticeTerminal(status: NoticeStatus): boolean {
  return TERMINAL_NOTICE_STATUSES.includes(status as TerminalNoticeStatus);
}

export function validateOfflineEntry(
  receivedAt: Date | undefined,
  enteredAt: Date | undefined,
  offlineReason: string | undefined,
  actorUserId: string,
) {
  if (receivedAt && !actorUserId)
    throw new BadRequestException('Offline entry requires a staff actor');
  if (receivedAt && !enteredAt) {
    throw new BadRequestException('Offline entry requires the staff member who recorded it');
  }
  if (receivedAt && receivedAt > new Date()) {
    throw new BadRequestException('Received date cannot be in the future');
  }

  if (
    receivedAt &&
    enteredAt &&
    receivedAt.getTime() !== enteredAt.getTime() &&
    !offlineReason?.trim()
  ) {
    throw new BadRequestException('Retrospective offline entry requires an audit reason');
  }
}

export function assertOwnerRole(role: string) {
  if (role !== 'OWNER') {
    throw new BadRequestException('Only owners may authorize notice waivers');
  }
}

export function assertValidStatusTransition(
  currentStatus: NoticeStatus,
  newStatus: NoticeStatus,
  actorRole: string,
): void {
  const validTransitions: Record<NoticeStatus, NoticeStatus[]> = {
    PENDING: ['APPROVED', 'INSUFFICIENT_NOTICE', 'WITHDRAWN'],
    APPROVED: ['WAIVED', 'WITHDRAWN', 'COMPLETED'],
    INSUFFICIENT_NOTICE: ['WAIVED', 'WITHDRAWN', 'COMPLETED'],
    WAIVED: ['WITHDRAWN', 'COMPLETED'],
    WITHDRAWN: [],
    COMPLETED: [],
  };

  if (!validTransitions[currentStatus]?.includes(newStatus)) {
    throw new BadRequestException(`Cannot transition from ${currentStatus} to ${newStatus}`);
  }

  if (newStatus === 'WAIVED' && actorRole !== 'OWNER') {
    throw new BadRequestException('Only owners may waive insufficient notice');
  }
}

export function noticeText(value: unknown, required: boolean, maxLength: number): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) throw new BadRequestException('This field is required');
    return null;
  }
  if (typeof value !== 'string') throw new BadRequestException('Must be a string');
  const trimmed = value.trim();
  if (required && trimmed.length < 3) throw new BadRequestException('Enter at least 3 characters');
  if (trimmed.length > maxLength) throw new BadRequestException(`At most ${maxLength} characters`);
  return trimmed || null;
}

export function noticeBody(value: unknown, requiredFields: string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Invalid request body');
  }
  const body = value as Record<string, unknown>;
  for (const field of requiredFields) {
    if (!(field in body)) throw new BadRequestException(`Missing required field: ${field}`);
  }
  return body;
}
export function noticeDate(value: unknown): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BadRequestException('Date must use YYYY-MM-DD');
  const date = new Date(value + 'T00:00:00.000Z');
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    throw new BadRequestException('Invalid calendar date');
  return date;
}
export function noticeReceivedAt(value: unknown): Date {
  const date = noticeDate(value);
  // Offline date is a calendar date in India; midnight in India is the receipt instant.
  return new Date(date.getTime() - 330 * 60000);
}
