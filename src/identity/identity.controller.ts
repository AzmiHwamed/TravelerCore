import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Redirect } from '@nestjs/common';
import { authorizeClient } from '../common/client-credential';
import { ConfigService } from '@nestjs/config';
import { ApiHeader, ApiOkResponse, ApiOperation, ApiSecurity, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { IdentityService } from './identity.service';
import { CreateMobileHandoffDto, ExchangeMobileHandoffDto, GetProfileDto, IdentityProfileDto, IdentityTokensDto, IssueIdentityDto, IssueProviderIdentityDto, LoginIdentityDto, RefreshIdentityDto, RegisterIdentityDto, UpdateProfileDto, ValidateIdentityDto } from './identity.dto';

@ApiTags('Internal identity')
@ApiHeader({ name: 'x-traveler-client', required: true, description: 'Service credential, e.g. gocity:secret. Never send from a mobile/web client.' })
@ApiSecurity('traveler-client')
@Controller('internal/identity')
export class IdentityController {
  constructor(private readonly identity: IdentityService, private readonly config: ConfigService) {}
  @Post('register') @ApiOperation({ summary: 'Create a shared traveler identity', description: 'Returns the centralized access and refresh token pair used by both products.' }) @ApiOkResponse({ type: IdentityTokensDto }) @ApiUnauthorizedResponse({ description: 'Invalid service credential' }) async register(@Headers('x-traveler-client') client: string, @Body() body: RegisterIdentityDto) { const name = this.authorize(client); return this.linked(name, await this.identity.register(body)); }
  @Post('login') @ApiOperation({ summary: 'Authenticate a shared traveler identity', description: 'Both GoCity and SmartTravel call this internally for email/password sign-in.' }) @ApiOkResponse({ type: IdentityTokensDto }) @ApiUnauthorizedResponse({ description: 'Invalid credentials or service credential' }) async login(@Headers('x-traveler-client') client: string, @Body() body: LoginIdentityDto) { const name = this.authorize(client); return this.linked(name, await this.identity.login(body)); }
  @Post('issue') @ApiOperation({ summary: 'Issue centralized tokens after product verification', description: 'Used after a product-owned step such as GoCity email verification. It is server-to-server only.' }) @ApiOkResponse({ type: IdentityTokensDto }) @ApiUnauthorizedResponse({ description: 'Identity unavailable or invalid service credential' }) async issue(@Headers('x-traveler-client') client: string, @Body() body: IssueIdentityDto) { const name = this.authorize(client); return this.linked(name, await this.identity.issueForEmail(body.email, name)); }
  @Post('provider/issue') @ApiOperation({ summary: 'Link a verified Firebase/Google/Facebook identity and issue a Core session' }) async issueProvider(@Headers('x-traveler-client') client: string, @Body() body: IssueProviderIdentityDto) { const name = this.authorize(client); return this.linked(name, await this.identity.issueForProvider(body, name)); }
  @Post('refresh') @ApiOperation({ summary: 'Rotate a centralized refresh token', description: 'The replacement pair is valid across both products.' }) @ApiOkResponse({ type: IdentityTokensDto }) @ApiUnauthorizedResponse({ description: 'Invalid or expired refresh token' }) async refresh(@Headers('x-traveler-client') client: string, @Body() body: RefreshIdentityDto) { const name = this.authorize(client); return this.linked(name, await this.identity.refresh(body.refreshToken)); }
  @Post('validate') @ApiOperation({ summary: 'Validate a centralized access token', description: 'Used by product guards to resolve the stable TravelerCore subject.' }) @ApiOkResponse({ type: IdentityProfileDto }) @ApiUnauthorizedResponse({ description: 'Invalid or expired access token' }) async validate(@Headers('x-traveler-client') client: string, @Body() body: ValidateIdentityDto) { const name = this.authorize(client); const profile = await this.identity.validate(body.accessToken); await this.identity.recordLink(profile.id, name); return profile; }
  @Post('mobile-handoff/create') @ApiOperation({ summary: 'Create a one-time native-app handoff code', description: 'The source backend supplies its authenticated user\'s linked Core subject and target product. Open only a verified App/Universal Link with the returned code; never put JWTs in links.' }) async createMobileHandoff(@Headers('x-traveler-client') client: string, @Body() body: CreateMobileHandoffDto) { const source = this.authorize(client); this.assertConfiguredClient(body.targetClient); return this.identity.createMobileHandoff(source, body.targetClient, body.subject); }
  @Post('mobile-handoff/exchange') @ApiOperation({ summary: 'Exchange a one-time native-app handoff code', description: 'Only the target product can redeem it. Returns that product\'s own Core token pair.' }) @ApiOkResponse({ type: IdentityTokensDto }) async exchangeMobileHandoff(@Headers('x-traveler-client') client: string, @Body() body: ExchangeMobileHandoffDto) { return this.identity.exchangeMobileHandoff(this.authorize(client), body.code); }
  @Post('profile') @HttpCode(200) @ApiOperation({ summary: 'Read the shared profile of a traveler', description: 'Products call this to pick up profile changes made in the other product (compare profileVersion).' }) @ApiOkResponse({ type: IdentityProfileDto }) async getProfile(@Headers('x-traveler-client') client: string, @Body() body: GetProfileDto) { await this.assertLinked(this.authorize(client), body.subject); return this.identity.getProfile(body.subject); }
  @Post('profile/update') @HttpCode(200) @ApiOperation({ summary: 'Update the shared profile of a traveler', description: 'Called after the traveler edits their profile in a product. Omitted fields are kept; null clears a field.' }) @ApiOkResponse({ type: IdentityProfileDto }) async updateProfile(@Headers('x-traveler-client') client: string, @Body() { subject, ...patch }: UpdateProfileDto) { await this.assertLinked(this.authorize(client), subject); return this.identity.updateProfile(subject, patch); }
  @Post('sessions/revoke') @HttpCode(200) @ApiOperation({ summary: 'Sign a traveler out everywhere', description: 'Revokes every access and refresh token of the traveler, e.g. after a password reset in a product.' }) async revokeSessions(@Headers('x-traveler-client') client: string, @Body() body: GetProfileDto) { await this.assertLinked(this.authorize(client), body.subject); await this.identity.revokeAllForSubject(body.subject); return { revoked: true }; }
  /** Validates the credential and returns the platform's client name. */
  private authorize(client?: string) { return authorizeClient(this.config, client); }
  private assertConfiguredClient(client: string) { const names = (this.config.get<string>('TRAVELER_CORE_CLIENTS') ?? '').split(',').map((value) => value.trim().split(':', 1)[0]).filter(Boolean); if (!names.includes(client)) throw new ForbiddenException({ code: 'HANDOFF_TARGET_INVALID', message: 'The destination app is not registered with TravelerCore.' }); }
  /** Tokens were issued to this platform for this traveler: remember the link (used by wallet/profile). */
  private async linked<T extends { subject: string }>(client: string, tokens: T) { await this.identity.recordLink(tokens.subject, client); return tokens; }
  private async assertLinked(client: string, subject: string) { if (!(await this.identity.isLinked(subject, client))) throw new ForbiddenException({ code: 'SUBJECT_NOT_LINKED', message: 'This traveler has not signed in to this app through TravelerCore yet.' }); }
}

/** Stable public image URL for the shared profile. Its source can move between products. */
@Controller('profile-images')
export class ProfileImagesController {
  constructor(private readonly identity: IdentityService) {}

  @Get(':subject')
  @Redirect(undefined, 302)
  async image(@Param('subject', new ParseUUIDPipe()) subject: string) {
    const source = await this.identity.getProfilePhotoSource(subject);
    if (!source) throw new NotFoundException({ code: 'PROFILE_IMAGE_NOT_FOUND', message: 'This traveler has no profile image.' });
    return { url: source };
  }
}
