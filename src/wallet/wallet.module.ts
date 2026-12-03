import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IdentityModule } from '../identity/identity.module';
import { WalletController } from './wallet.controller';
import { CoreAiPrice, CoreTokenPackage, CoreWallet, CoreWalletEntry } from './wallet.entities';
import { WalletService } from './wallet.service';

@Module({
  imports: [TypeOrmModule.forFeature([CoreWallet, CoreWalletEntry, CoreAiPrice, CoreTokenPackage]), IdentityModule],
  controllers: [WalletController],
  providers: [WalletService],
  exports: [WalletService],
})
export class WalletModule {}
