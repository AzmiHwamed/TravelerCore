import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Checks an `x-traveler-client` credential ("<name>:<secret>") against TRAVELER_CORE_CLIENTS
 * and returns the client name (e.g. "gocity"). The name is what Core records as the source of
 * wallet entries and identity links, so a platform can never act as another one.
 */
export function authorizeClient(config: ConfigService, credential?: string): string {
  const allowed = (config.get<string>('TRAVELER_CORE_CLIENTS') ?? '').split(',').map((value) => value.trim()).filter(Boolean);
  if (!credential || !allowed.includes(credential)) {
    throw new UnauthorizedException({ code: 'INVALID_SERVICE_CREDENTIAL', message: 'This app is not configured to use TravelerCore. Check its TravelerCore URL and client credential.' });
  }
  return credential.split(':', 1)[0];
}
