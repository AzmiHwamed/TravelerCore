import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsNumber, IsOptional, IsString, IsUUID, Length, MaxLength, Min, ValidateIf } from 'class-validator';
import { authorizeClient } from '../common/client-credential';
import { ExpensesService } from './expenses.service';

class SubjectDto { @ApiProperty({ format: 'uuid' }) @IsUUID() subject!: string; }
class LocalExpenseDto extends SubjectDto { @ApiProperty({ description: "The app's own expense id" }) @IsString() @MaxLength(64) localId!: string; }
class TripRefDto extends SubjectDto {
  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'Shared trip id' }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() tripId?: string | null;
  @ApiPropertyOptional({ nullable: true, description: "The calling app's own trip id" }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(64) localTripId?: string | null;
}
const optText = (max: number) => [IsOptional(), ValidateIf((_: unknown, v: unknown) => v !== null), IsString(), MaxLength(max)];
const optNumber = () => [IsOptional(), ValidateIf((_: unknown, v: unknown) => v !== null), IsNumber()];
const optCode = () => [IsOptional(), ValidateIf((_: unknown, v: unknown) => v !== null), IsString(), Length(3, 3)];
const apply = (...decorators: PropertyDecorator[]): PropertyDecorator => (target, key) => decorators.forEach((d) => d(target, key));

export class UpsertExpenseDto extends LocalExpenseDto {
  @ApiPropertyOptional({ format: 'uuid', nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() tripId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @apply(...optText(64)) localTripId?: string | null;
  @ApiProperty({ example: 42.5 }) @IsNumber() @Min(0) amount!: number;
  @ApiPropertyOptional({ nullable: true, example: 'EUR' }) @apply(...optCode()) currency?: string | null;
  @ApiPropertyOptional({ nullable: true }) @apply(...optNumber()) tripAmount?: number | null;
  @ApiPropertyOptional({ nullable: true }) @apply(...optCode()) tripCurrency?: string | null;
  @ApiPropertyOptional({ nullable: true }) @apply(...optText(100)) category?: string | null;
  @ApiPropertyOptional({ nullable: true }) @apply(...optText(20)) categoryColor?: string | null;
  @ApiPropertyOptional({ nullable: true }) @apply(...optText(255)) shop?: string | null;
  @ApiPropertyOptional({ nullable: true }) @apply(...optText(500)) description?: string | null;
  @ApiProperty({ example: '2026-12-01T12:30:00Z' }) @IsDateString() spentAt!: string;
  @ApiPropertyOptional({ nullable: true }) @apply(...optText(255)) placeId?: string | null;
  @ApiPropertyOptional({ nullable: true }) @apply(...optText(500)) address?: string | null;
  @ApiPropertyOptional({ nullable: true }) @apply(...optNumber()) latitude?: number | null;
  @ApiPropertyOptional({ nullable: true }) @apply(...optNumber()) longitude?: number | null;
  @ApiPropertyOptional({ nullable: true }) @apply(...optText(1024)) mapsUri?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() scanned?: boolean;
}

/** Shared expenses: SmartTravel writes its expenses here; GoCity reads a trip's expenses. */
@ApiTags('Shared expenses') @ApiHeader({ name: 'x-traveler-client', required: true }) @ApiSecurity('traveler-client')
@Controller('internal/expenses')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService, private readonly config: ConfigService) {}

  @Post('upsert') @HttpCode(200) @ApiOperation({ summary: 'Create or update the shared copy of a local expense' })
  upsert(@Headers('x-traveler-client') c: string, @Body() { subject, localId, ...fields }: UpsertExpenseDto) {
    return this.expenses.upsert(authorizeClient(this.config, c), subject, localId, fields);
  }

  @Post('delete') @HttpCode(200) @ApiOperation({ summary: 'The local expense was deleted' })
  remove(@Headers('x-traveler-client') c: string, @Body() b: LocalExpenseDto) {
    return this.expenses.remove(authorizeClient(this.config, c), b.subject, b.localId);
  }

  @Post('trip') @HttpCode(200) @ApiOperation({ summary: "A trip's expenses (all members) with totals in the trip currency" })
  trip(@Headers('x-traveler-client') c: string, @Body() b: TripRefDto) {
    return this.expenses.forTrip(authorizeClient(this.config, c), b.subject, b.tripId, b.localTripId);
  }

  @Post('list') @HttpCode(200) @ApiOperation({ summary: "The traveler's own expenses" })
  list(@Headers('x-traveler-client') c: string, @Body() b: SubjectDto) {
    return this.expenses.list(authorizeClient(this.config, c), b.subject);
  }
}
