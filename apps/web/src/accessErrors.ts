// What the user is told when the API refuses a request for access reasons. The API answers the global
// permission layer with a bare `{ code }` (no message), so without this the screens showed "Request failed (403)".
// This is wording only: the API stays the authority on who may do what.

export const SESSION_ENDED_MESSAGE = 'Your session has ended. Please sign in again.';

/** A friendly message for a 401 or an access-related 403, or null when the status/code is not one of those. */
export function accessFailureMessage(status: number, code?: string): string | null {
  if (status === 401) return SESSION_ENDED_MESSAGE;
  if (status !== 403) return null;
  switch (code) {
    case 'INSUFFICIENT_ROLE':
      return 'Your role does not allow this action. Ask an owner of your organization if you need access.';
    case 'ROUTE_NOT_DECLARED':
      return 'This action is not available.';
    case 'PASSWORD_CHANGE_REQUIRED':
      return 'Choose a new password before continuing.';
    default:
      return null;
  }
}

/** 403 codes that mean "the request was rejected by a browser-security check", not "you may not do this". */
export function isSecurityRefusal(status: number, code?: string): boolean {
  return status === 403 && (!code || code === 'INVALID_CSRF_TOKEN' || code === 'INVALID_ORIGIN');
}

export function isPasswordChangeRequired(status: number, code?: string): boolean {
  return status === 403 && code === 'PASSWORD_CHANGE_REQUIRED';
}

/** Plain wording for inventory conflicts. The API answers these with a bare `{ code }`. */
export function conflictMessage(status: number, code?: string): string | null {
  if (status !== 409) return null;
  switch (code) {
    case 'BED_OCCUPIED':
      return 'This cannot be archived because a bed in it is occupied, booked or has an admission in progress. Move or check out the resident first.';
    case 'DUPLICATE_ACTIVE_IDENTIFIER':
      return 'That name or number is already in use. Room names must be unique in a property, floor names and ordinals in a property, and bed names in a room.';
    default:
      return null;
  }
}
