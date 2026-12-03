import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { IdentityController, ProfileImagesController } from './identity.controller';
import { IdentityService } from './identity.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CoreAccount } from './entities/core-account.entity';
import { CoreAccountLink } from './entities/core-account-link.entity';
import { CoreProviderLink } from './entities/core-provider-link.entity';
import { CoreRefreshToken } from './entities/core-refresh-token.entity';
import { CoreMobileHandoff } from './entities/core-mobile-handoff.entity';
import { SsoController } from './sso.controller';

@Module({
  imports: [TypeOrmModule.forFeature([CoreAccount, CoreAccountLink, CoreProviderLink, CoreRefreshToken, CoreMobileHandoff]), JwtModule.registerAsync({ inject: [ConfigService], useFactory: (config: ConfigService) => ({ secret: config.get<string>('TRAVELER_CORE_JWT_SECRET') }) })],
  controllers: [IdentityController, ProfileImagesController, SsoController], providers: [IdentityService], exports: [IdentityService],
})
export class IdentityModule {}
