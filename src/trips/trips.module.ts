import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IdentityModule } from '../identity/identity.module';
import { CoreExpense } from './expense.entity';
import { ExpensesController } from './expenses.controller';
import { ExpensesService } from './expenses.service';
import { CoreTrip, CoreTripLink, CoreTripMember } from './trip.entities';
import { TripsController } from './trips.controller';
import { TripsService } from './trips.service';

@Module({
  imports: [TypeOrmModule.forFeature([CoreTrip, CoreTripMember, CoreTripLink, CoreExpense]), IdentityModule],
  controllers: [TripsController, ExpensesController],
  providers: [TripsService, ExpensesService],
})
export class TripsModule {}
