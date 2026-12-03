import { IsBoolean, IsEmail, IsOptional, IsString, IsUUID, Length, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RegisterIdentityDto { @ApiProperty({ example: 'traveler@example.com' }) @IsEmail() email!: string; @ApiProperty({ minLength: 8, format: 'password' }) @IsString() @MinLength(8) password!: string; @ApiPropertyOptional() @IsOptional() @IsString() firstName?: string; @ApiPropertyOptional() @IsOptional() @IsString() lastName?: string; @ApiPropertyOptional({ description: 'The calling product verified that the person owns this email' }) @IsOptional() @IsBoolean() emailVerified?: boolean; }
export class LoginIdentityDto { @ApiProperty({ example: 'traveler@example.com' }) @IsEmail() email!: string; @ApiProperty({ format: 'password' }) @IsString() password!: string; @ApiPropertyOptional({ description: 'The calling product verified that the person owns this email; with the correct password this marks the identity verified' }) @IsOptional() @IsBoolean() emailVerified?: boolean; }
export class RefreshIdentityDto { @ApiProperty() @IsString() refreshToken!: string; }
export class ValidateIdentityDto { @ApiProperty() @IsString() accessToken!: string; }
export class CreateMobileHandoffDto { @ApiProperty({ format: 'uuid', description: 'TravelerCore subject of the source product\'s authenticated user. Sent only by that product backend.' }) @IsUUID() subject!: string; @ApiProperty({ example: 'smarttravel', description: 'Registered TravelerCore client that will consume this code.' }) @IsString() @MaxLength(64) targetClient!: string; }
export class ExchangeMobileHandoffDto { @ApiProperty({ description: 'Single-use code received through the verified App/Universal Link.' }) @IsString() @MaxLength(200) code!: string; }
export class IssueIdentityDto { @ApiProperty({ example: 'traveler@example.com' }) @IsEmail() email!: string; }
/** The calling backend has already verified the upstream token. Never expose this endpoint to browsers. */
export class IssueProviderIdentityDto {
  @ApiProperty({ example: 'firebase' }) @IsString() @Matches(/^(firebase|google|facebook)$/) provider!: 'firebase' | 'google' | 'facebook';
  @ApiProperty({ example: 'firebase-uid-or-provider-subject' }) @IsString() @MaxLength(255) providerSubject!: string;
  @ApiProperty({ example: 'traveler@example.com' }) @IsEmail() email!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) firstName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) lastName?: string;
  @ApiPropertyOptional({ description: 'The upstream provider asserted that the email is verified' }) @IsOptional() @IsBoolean() emailVerified?: boolean;
}
export class IdentityTokensDto { @ApiProperty({ format: 'uuid' }) subject!: string; @ApiProperty() email!: string; @ApiProperty() accessToken!: string; @ApiProperty() refreshToken!: string; @ApiProperty({ example: 900 }) expiresIn!: number; }
export class IdentityProfileDto {
  @ApiProperty({ format: 'uuid', description: 'Stable traveler subject' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ description: 'Only link an existing local account to this traveler by email when true' }) emailVerified!: boolean;
  @ApiPropertyOptional({ nullable: true }) firstName?: string | null;
  @ApiPropertyOptional({ nullable: true }) lastName?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Absolute image URL' }) photoUrl?: string | null;
  @ApiPropertyOptional({ nullable: true }) phone?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'en' }) language?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'USD' }) currency?: string | null;
  @ApiProperty({ example: 3, description: 'Increases on every shared-profile change' }) profileVersion!: number;
}
export class GetProfileDto { @ApiProperty({ format: 'uuid' }) @IsUUID() subject!: string; }
/** Omit a field to keep it; send null to clear it. */
export class UpdateProfileDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() subject!: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(100) firstName?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(100) lastName?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Absolute http(s) image URL' }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(1024) @Matches(/^https?:\/\//) photoUrl?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(30) phone?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'en' }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @Length(2, 10) language?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'USD' }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @Length(3, 3) currency?: string | null;
}
