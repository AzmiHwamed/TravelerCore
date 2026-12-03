import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { IsDateString, IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { authorizeClient } from '../common/client-credential';
import { TripsService } from './trips.service';

class SubjectDto { @ApiProperty({ format: 'uuid' }) @IsUUID() subject!: string; }
class LocalTripDto extends SubjectDto { @ApiProperty({ example: '42', description: "The app's own trip id" }) @IsString() @MaxLength(64) localId!: string; }

export class UpsertTripDto extends LocalTripDto {
  @ApiProperty({ example: 'Lisbon weekend' }) @IsString() @MaxLength(150) title!: string;
  @ApiPropertyOptional({ nullable: true, example: 'Lisbon' }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(200) destination?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'Portugal' }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(100) country?: string | null;
  @ApiPropertyOptional({ nullable: true, example: '2026-12-01' }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString() startDate?: string | null;
  @ApiPropertyOptional({ nullable: true, example: '2026-12-04' }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString() endDate?: string | null;
  @ApiPropertyOptional({ example: 2 }) @IsOptional() @IsInt() @Min(1) @Max(1000) travelers?: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(1024) coverUrl?: string | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(5000) notes?: string | null;
  @ApiPropertyOptional({ nullable: true, example: 1200 }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsNumber() @Min(0) budgetTotal?: number | null;
  @ApiPropertyOptional({ nullable: true, example: 'EUR' }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @Length(3, 3) currency?: string | null;
}
export class LinkTripDto extends LocalTripDto { @ApiProperty({ format: 'uuid', description: 'Shared trip id from /list' }) @IsUUID() tripId!: string; }

/**
 * Shared trips between GoCity and SmartTravel. Each app keeps its own trip and mirrors the common
 * fields here, keyed by (calling app, local trip id). Only travelers linked to the calling app.
 */
@ApiTags('Shared trips') @ApiHeader({ name: 'x-traveler-client', required: true }) @ApiSecurity('traveler-client')
@Controller('internal/trips')
export class TripsController {
  constructor(private readonly trips: TripsService, private readonly config: ConfigService) {}

  @Post('upsert') @HttpCode(200) @ApiOperation({ summary: 'Create or update the shared copy of a local trip (bumps version)' })
  upsert(@Headers('x-traveler-client') c: string, @Body() { subject, localId, ...fields }: UpsertTripDto) {
    return this.trips.upsert(authorizeClient(this.config, c), subject, localId, fields);
  }

  @Post('link') @HttpCode(200) @ApiOperation({ summary: 'Link a shared trip to a local trip created from it (import)' })
  link(@Headers('x-traveler-client') c: string, @Body() b: LinkTripDto) {
    return this.trips.link(authorizeClient(this.config, c), b.subject, b.tripId, b.localId);
  }

  @Post('delete') @HttpCode(200) @ApiOperation({ summary: 'The local trip was deleted: the owner deletes the shared trip, a member only unlinks' })
  remove(@Headers('x-traveler-client') c: string, @Body() b: LocalTripDto) {
    return this.trips.remove(authorizeClient(this.config, c), b.subject, b.localId);
  }

  @Post('unlink') @HttpCode(200) @ApiOperation({ summary: 'Forget the link of a local trip (e.g. after the shared trip was deleted elsewhere)' })
  unlink(@Headers('x-traveler-client') c: string, @Body() b: LocalTripDto) {
    return this.trips.unlink(authorizeClient(this.config, c), b.subject, b.localId);
  }

  @Post('list') @HttpCode(200) @ApiOperation({ summary: "The traveler's shared trips, with this app's local id when it has them" })
  list(@Headers('x-traveler-client') c: string, @Body() b: SubjectDto) {
    return this.trips.list(authorizeClient(this.config, c), b.subject);
  }
}
