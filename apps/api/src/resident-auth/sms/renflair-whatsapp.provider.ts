import { RESIDENT_RENFLAIR_API_KEY_MIN_LENGTH } from '../../config.js';
import {
  MAX_RESPONSE_BYTES,
  RENFLAIR_WHATSAPP_CONTRACT,
  type RenflairResponseContract,
} from './renflair-whatsapp.contract.js';
import { SmsDeliveryError, type SmsMessage, type SmsProvider } from './sms.js';

export type FetchLike = (input: URL | string, init?: RequestInit) => Promise<Response>;

export interface RenflairWhatsappOptions {
  readonly fetchImpl?: FetchLike;
  /** Defaults to RENFLAIR_WHATSAPP_CONTRACT. Tests inject a clearly labelled test double; production never passes this. */
  readonly contract?: RenflairResponseContract | null;
}

/**
 * Temporary WhatsApp OTP adapter.
 *
 * Sends ONE request per attempt and never logs: nothing in this file writes to a log, and every failure is reported as a
 * provider-neutral kind and code only. The API key, the phone number, the code and the request URL never appear in an error.
 *
 * Retry and duplicate delivery: a timeout cannot tell "never accepted" from "accepted, answer lost", and the provider takes no
 * verified idempotency key, so a retry after a timeout, network failure or server error could deliver the same code twice.
 * Both retry policies are false until provider evidence establishes when a retry cannot duplicate an accepted request.
 */
export class RenflairWhatsappProvider implements SmsProvider {
  readonly name = 'renflair-whatsapp';
  readonly retryOnTimeout = false;
  readonly retryOnTransient = false;
  private readonly fetchImpl: FetchLike;
  private readonly contract: RenflairResponseContract | null;

  constructor(
    private readonly apiKey: string,
    options: RenflairWhatsappOptions = {},
  ) {
    // Defence in depth behind the configuration parser: a provider can never exist without a real-looking key. The message never echoes it.
    if (typeof apiKey !== 'string' || apiKey.trim().length < RESIDENT_RENFLAIR_API_KEY_MIN_LENGTH) {
      throw new Error(
        `RESIDENT_RENFLAIR_WHATSAPP_API_KEY is required (at least ${RESIDENT_RENFLAIR_API_KEY_MIN_LENGTH} characters).`,
      );
    }
    // An injected fixture must never silently select the real transport. Production uses only the module's verified contract.
    if (options.contract != null && (!options.fetchImpl || options.fetchImpl === fetch)) {
      throw new Error('An injected response contract requires an explicit test transport.');
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.contract = options.contract === undefined ? RENFLAIR_WHATSAPP_CONTRACT : options.contract;
  }

  async send(
    message: SmsMessage,
    options: { readonly signal: AbortSignal },
  ): Promise<Record<string, never>> {
    const phone = /^\+91([6-9]\d{9})$/.exec(message.to)?.[1];
    const codes = message.body.match(/\b\d{6}\b/g) ?? [];
    if (!phone || codes.length !== 1) {
      throw new SmsDeliveryError('permanent', 'MESSAGE_INVALID');
    }
    // Fail closed BEFORE any request: with no documented success response, a sent message could not be confirmed, and recording it
    // as failed would invalidate a code the resident has in fact received.
    const contract = this.contract;
    if (!contract) {
      throw new SmsDeliveryError('permanent', 'PROVIDER_CONTRACT_UNVERIFIED');
    }
    if (options.signal.aborted) throw providerTimeout();

    const url = new URL('https://whatsapp.renflair.in/V1.php');
    url.searchParams.set('API', this.apiKey);
    url.searchParams.set('PHONE', phone);
    url.searchParams.set('OTP', codes[0] as string);
    url.searchParams.set('COUNTRY', '91');

    let response: Response;
    try {
      const pending = this.fetchImpl(url, {
        method: 'GET',
        redirect: 'error',
        signal: options.signal,
      });
      // A transport that ignores abort may resolve later. Never leave its response body open.
      void pending.then(
        (late) => {
          if (options.signal.aborted) discardBody(late);
        },
        () => undefined,
      );
      response = await withAbort(pending, options.signal);
    } catch {
      // The caught error can embed the full URL (key, number, code): it is dropped, never wrapped or logged.
      if (options.signal.aborted) {
        throw new SmsDeliveryError('timeout', 'PROVIDER_TIMEOUT');
      }
      throw new SmsDeliveryError('transient', 'PROVIDER_UNAVAILABLE');
    }

    if (!response.ok) {
      discardBody(response);
      const kind = response.status >= 500 || response.status === 429 ? 'transient' : 'permanent';
      throw new SmsDeliveryError(kind, 'PROVIDER_REJECTED');
    }

    let text: string;
    try {
      text = await readBounded(response, MAX_RESPONSE_BYTES, options.signal);
    } catch {
      discardBody(response);
      if (options.signal.aborted) throw new SmsDeliveryError('timeout', 'PROVIDER_TIMEOUT');
      // A 2xx whose body cannot be read: acceptance is unknown, and a retry could send twice, so it is not retried.
      throw new SmsDeliveryError('permanent', 'PROVIDER_RESPONSE_UNCONFIRMED');
    }
    if (options.signal.aborted) throw providerTimeout();
    if (!text.trim()) {
      throw new SmsDeliveryError('permanent', 'PROVIDER_RESPONSE_UNCONFIRMED');
    }
    let accepted = false;
    try {
      accepted = contract.isAccepted(response.status, text) === true;
    } catch {
      accepted = false;
    }
    if (options.signal.aborted) throw providerTimeout();
    if (!accepted) {
      // Empty, malformed, unexpected or documented-error body behind a 2xx: never recorded as delivered, never retried.
      throw new SmsDeliveryError('permanent', 'PROVIDER_RESPONSE_UNCONFIRMED');
    }
    return {};
  }
}

/** Reads at most `max` bytes as text and cancels the rest, so a connection is never left holding an unread (or endless) body. */
async function readBounded(response: Response, max: number, signal: AbortSignal): Promise<string> {
  const body = response.body;
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await withAbort(reader.read(), signal);
      if (done) break;
      total += value.byteLength;
      chunks.push(value);
      if (total > max) {
        throw new Error('response too large');
      }
    }
  } catch (error) {
    // Cancel promptly, but an uncooperative stream must not hold the failure path open.
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  // Never silently replace malformed bytes before the contract sees them.
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/** Releases the connection for a response whose body is not needed. Never throws. */
function discardBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // nothing to release
  }
}

function providerTimeout(): SmsDeliveryError {
  return new SmsDeliveryError('timeout', 'PROVIDER_TIMEOUT');
}

/** Bound the adapter's own work even when a transport/stream ignores the supplied signal. */
async function withAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(providerTimeout());
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    return await Promise.race([operation, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}
