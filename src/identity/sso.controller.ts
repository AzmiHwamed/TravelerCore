import { Body, Controller, Get, HttpCode, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CookieOptions, Request, Response } from 'express';
import { IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IdentityService } from './identity.service';

const COOKIE_NAME = 'traveler_core_session';

export class SsoSessionDto { @ApiProperty() @IsString() refreshToken!: string; }

/** Browser SSO bridge. The refresh token is held in a Core httpOnly cookie, never shared through localStorage. */
@ApiTags('Browser SSO')
@Controller('sso')
export class SsoController {
  constructor(private readonly identity: IdentityService) {}

  @Post('session') @ApiOperation({ summary: 'Store a Core session after either product signs in' })
  async session(@Body() body: SsoSessionDto, @Res({ passthrough: true }) res: Response) {
    const tokens = await this.identity.refresh(body.refreshToken);
    this.setCookie(res, tokens.refreshToken);
    return { email: tokens.email, subject: tokens.subject };
  }

  @Get('continue') @ApiOperation({ summary: 'Resume a shared traveler session for either frontend' })
  async continue(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const refreshToken = this.readCookie(req);
    if (!refreshToken) throw new UnauthorizedException({ code: 'NO_SHARED_SESSION', message: 'No shared session' });
    try {
      const tokens = await this.identity.refresh(refreshToken);
      // Keep the cookie in step with the rotated token so an active user's shared session never silently expires.
      this.setCookie(res, tokens.refreshToken);
      return tokens;
    } catch (error) {
      this.clearCookie(res);
      throw error;
    }
  }

  @Get('available') @ApiOperation({ summary: 'Check whether a shared account card should be displayed' })
  async available(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const refreshToken = this.readCookie(req);
    const profile = refreshToken ? await this.identity.sessionProfile(refreshToken) : null;
    if (refreshToken && !profile) this.clearCookie(res);
    return { available: Boolean(profile), profile };
  }

  @Post('logout') @HttpCode(200) @ApiOperation({ summary: 'Forget the shared session in this browser (add ?everywhere=true to sign out of every device)' })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const refreshToken = this.readCookie(req);
    if (refreshToken) {
      // This browser only: revoke this session's token family. everywhere=true: every session of the traveler.
      if (req.query.everywhere === 'true') await this.identity.revokeAllSessions(refreshToken);
      else await this.identity.revokeSession(refreshToken);
    }
    this.clearCookie(res);
    return { loggedOut: true };
  }

  private cookieOptions(): CookieOptions {
    const sameSite = (process.env.TRAVELER_CORE_COOKIE_SAMESITE ?? 'lax') as 'lax' | 'strict' | 'none';
    return {
      httpOnly: true,
      sameSite,
      // Browsers reject SameSite=None cookies that are not Secure.
      secure: sameSite === 'none' || process.env.NODE_ENV === 'production',
      domain: process.env.TRAVELER_CORE_COOKIE_DOMAIN || undefined,
      path: '/',
    };
  }

  private setCookie(res: Response, refreshToken: string) {
    res.cookie(COOKIE_NAME, refreshToken, { ...this.cookieOptions(), maxAge: this.identity.refreshTtlDays * 24 * 60 * 60 * 1000 });
  }

  private clearCookie(res: Response) {
    res.clearCookie(COOKIE_NAME, this.cookieOptions());
  }

  private readCookie(req: Request) {
    const raw = req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1);
    if (!raw) return undefined;
    try { return decodeURIComponent(raw); } catch { return raw; }
  }
}
