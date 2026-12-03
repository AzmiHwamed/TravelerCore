import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsNumber, IsOptional, IsString, Length, MaxLength, Min, ValidateNested } from 'class-validator';
import { authorizeClient } from '../common/client-credential';
import { WalletService } from './wallet.service';

export class WalletChangeDto {
  @ApiProperty({ example: 8, description: 'Positive whole number of tokens' }) @IsInt() @Min(1) amount!: number;
  @ApiProperty({ example: 'AI trip planning' }) @IsString() @MaxLength(200) reason!: string;
  @ApiPropertyOptional({ example: 'gocity:trip-plan:42:1732612345', description: 'Same key = applied once. Strongly recommended.' }) @IsOptional() @IsString() @MaxLength(150) idempotencyKey?: string;
}
export class WalletRefundDto {
  @ApiProperty({ description: 'Idempotency key of the spend being reversed' }) @IsString() @MaxLength(150) idempotencyKey!: string;
  @ApiPropertyOptional({ example: 'AI trip planning failed' }) @IsOptional() @IsString() @MaxLength(200) reason?: string;
}
export class WalletImportDto {
  @ApiProperty({ example: 30, description: 'Local balance being moved (0 allowed)' }) @IsInt() @Min(0) amount!: number;
  @ApiProperty({ example: 'smarttravel:import:<user id>' }) @IsString() @MaxLength(150) idempotencyKey!: string;
}
export class TokenPackageDto {
  @ApiProperty() @IsString() @MaxLength(64) id!: string;
  @ApiProperty({ example: '100 tokens' }) @IsString() @MaxLength(150) name!: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @MaxLength(500) description?: string | null;
  @ApiProperty({ example: 100 }) @IsInt() @Min(1) tokenCount!: number;
  @ApiProperty({ example: 9.99 }) @IsNumber() @Min(0.01) price!: number;
  @ApiProperty({ example: 'USD' }) @IsString() @Length(3, 3) currency!: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() active?: boolean;
}
export class SyncPackagesDto { @ApiProperty({ type: [TokenPackageDto] }) @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => TokenPackageDto) packages!: TokenPackageDto[]; }
export class SetPriceDto { @ApiProperty({ example: 8 }) @IsInt() @Min(0) tokenCost!: number; }

/**
 * Shared token wallet used by GoCity and SmartTravel. The calling platform is identified by its
 * credential; it may only use the wallet of travelers linked to it (signed in through Core).
 */
@ApiTags('Shared wallet') @ApiHeader({ name: 'x-traveler-client', required: true }) @ApiSecurity('traveler-client')
@Controller('internal/wallet')
export class WalletController {
  constructor(private readonly wallet: WalletService, private readonly config: ConfigService) {}

  @Get('prices/services') @ApiOperation({ summary: 'List centrally managed AI service costs' })
  prices(@Headers('x-traveler-client') c: string) { authorizeClient(this.config, c); return this.wallet.listPrices(); }
  @Post('prices/list') @HttpCode(200) @ApiOperation({ summary: 'List centrally managed AI service costs (service adapter)' })
  pricesPost(@Headers('x-traveler-client') c: string) { authorizeClient(this.config, c); return this.wallet.listPrices(); }
  @Post('prices/:service') @HttpCode(200) @ApiOperation({ summary: 'Set a centrally managed AI service cost' })
  price(@Headers('x-traveler-client') c: string, @Param('service') service: string, @Body() b: SetPriceDto) { authorizeClient(this.config, c); return this.wallet.setPrice(service, b.tokenCost); }

  @Get('packages/list') @ApiOperation({ summary: 'Token packages both apps sell (price in the package currency)' })
  packagesList(@Headers('x-traveler-client') c: string) { authorizeClient(this.config, c); return this.wallet.listPackages(); }
  @Post('packages/sync') @HttpCode(200) @ApiOperation({ summary: 'Replace the token packages managed by the calling app (SmartTravel admin)' })
  packagesSync(@Headers('x-traveler-client') c: string, @Body() b: SyncPackagesDto) { return this.wallet.syncPackages(authorizeClient(this.config, c), b.packages); }

  @Get(':subject') @ApiOperation({ summary: 'Get shared token balance' })
  balance(@Headers('x-traveler-client') c: string, @Param('subject', ParseUUIDPipe) s: string) { return this.wallet.balance(authorizeClient(this.config, c), s); }
  @Get(':subject/ledger') @ApiOperation({ summary: 'Get the latest shared wallet entries' })
  ledger(@Headers('x-traveler-client') c: string, @Param('subject', ParseUUIDPipe) s: string, @Query('limit') limit?: string) { return this.wallet.ledger(authorizeClient(this.config, c), s, Number(limit) || 50); }
  @Post(':subject/grant') @HttpCode(200) @ApiOperation({ summary: 'Credit tokens (e.g. a purchase)' })
  grant(@Headers('x-traveler-client') c: string, @Param('subject', ParseUUIDPipe) s: string, @Body() b: WalletChangeDto) { return this.wallet.grant(authorizeClient(this.config, c), s, b.amount, b.reason, b.idempotencyKey); }
  @Post(':subject/spend') @HttpCode(200) @ApiOperation({ summary: 'Debit tokens; 402 NOT_ENOUGH_TOKENS when the balance is too low' })
  spend(@Headers('x-traveler-client') c: string, @Param('subject', ParseUUIDPipe) s: string, @Body() b: WalletChangeDto) { return this.wallet.spend(authorizeClient(this.config, c), s, b.amount, b.reason, b.idempotencyKey); }
  @Post(':subject/refund') @HttpCode(200) @ApiOperation({ summary: 'Reverse an earlier spend (by its idempotency key), once' })
  refund(@Headers('x-traveler-client') c: string, @Param('subject', ParseUUIDPipe) s: string, @Body() b: WalletRefundDto) { return this.wallet.refund(authorizeClient(this.config, c), s, b.idempotencyKey, b.reason ?? 'Refund'); }
  @Post(':subject/import') @HttpCode(200) @ApiOperation({ summary: 'One-time move of a platform\'s local balance into the shared wallet' })
  import(@Headers('x-traveler-client') c: string, @Param('subject', ParseUUIDPipe) s: string, @Body() b: WalletImportDto) { return this.wallet.import(authorizeClient(this.config, c), s, b.amount, b.idempotencyKey); }
}
