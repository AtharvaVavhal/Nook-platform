import type { RuntimeConfig } from '../../config.js';
import { log } from '../../observability/json-logger.js';
import { MockSmsProvider } from './mock-sms.provider.js';
import { RENFLAIR_WHATSAPP_CONTRACT } from './renflair-whatsapp.contract.js';
import { RenflairWhatsappProvider } from './renflair-whatsapp.provider.js';
import { DisabledSmsProvider, type SmsProvider } from './sms.js';

/**
 * The only place a provider is chosen. Adapters that exist: `disabled` (the default; every send fails visibly), `mock` (tests and
 * non-production previews; refused in production) and `renflair-whatsapp` (a temporary live adapter: implemented with its response
 * contract from observed evidence 2026-11-27; see docs/resident-portal/RENFLAIR_WHATSAPP_ADAPTER.md).
 * Selecting a provider never falls back to another one: an unknown value yields `disabled`, never a working provider.
 */
export function createSmsProvider(
  config: Pick<RuntimeConfig, 'appEnv' | 'residentSmsProvider' | 'residentRenflairWhatsappApiKey'>,
): SmsProvider {
  const selected = config.residentSmsProvider ?? 'disabled';
  if (selected === 'mock') {
    if (config.appEnv === 'production') {
      throw new Error('The mock SMS provider cannot be used in production.');
    }
    // Development previews log only a marker, masked destination and expiry; no code enters the log sink.
    // APP_ENV=test stays silent; production is refused above.
    return new MockSmsProvider({
      appEnv: config.appEnv,
      ...(config.appEnv === 'development'
        ? { previewLog: (line: string) => log.warn(line, { context: 'resident-mock-sms' }) }
        : {}),
    });
  }
  if (selected === 'renflair-whatsapp') {
    // Second guard behind the config parser: automated runs never construct a live provider.
    if (config.appEnv === 'test') {
      throw new Error('The renflair-whatsapp provider cannot be used when APP_ENV=test.');
    }
    if (!config.residentRenflairWhatsappApiKey) {
      throw new Error('RESIDENT_RENFLAIR_WHATSAPP_API_KEY is required for renflair-whatsapp.');
    }
    if (!RENFLAIR_WHATSAPP_CONTRACT) {
      // Operators must be able to see why every code fails. No key, number or code is in this line.
      log.warn(
        'resident sms provider renflair-whatsapp is selected but its response contract is explicitly null: every send fails closed',
        { context: 'resident-sms' },
      );
    }
    return new RenflairWhatsappProvider(config.residentRenflairWhatsappApiKey);
  }
  return new DisabledSmsProvider();
}
