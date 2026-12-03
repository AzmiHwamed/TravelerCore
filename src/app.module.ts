import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { join } from 'path';
import { IdentityModule } from './identity/identity.module';
import { WalletModule } from './wallet/wallet.module';
import { TripsModule } from './trips/trips.module';

@Module({ imports: [
  ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env', '../smarttravel-new/.env'] }),
  TypeOrmModule.forRootAsync({ inject: [ConfigService], useFactory: (config: ConfigService) => {
    const localSchemaSync = config.get<string>('TYPEORM_SYNCHRONIZE');
    return {
      type: 'mysql' as const,
      host: config.get<string>('TRAVELER_CORE_DB_HOST') ?? config.get<string>('DB_HOST') ?? 'localhost',
      port: Number(config.get<string>('TRAVELER_CORE_DB_PORT') ?? config.get<string>('DB_PORT') ?? 3306),
      username: config.get<string>('TRAVELER_CORE_DB_USERNAME') ?? config.get<string>('DB_USERNAME'),
      password: config.get<string>('TRAVELER_CORE_DB_PASSWORD') ?? config.get<string>('DB_PASSWORD'),
      database: config.get<string>('TRAVELER_CORE_DB_NAME') ?? config.get<string>('DB_NAME'),
      autoLoadEntities: true,
      // Auto-sync is convenient locally but must never mutate a production schema.
      synchronize: localSchemaSync === 'true' || (config.get<string>('NODE_ENV') !== 'production' && localSchemaSync !== 'false'),
      migrations: [join(__dirname, 'migrations/*{.js,.ts}')],
      migrationsRun: config.get<string>('TYPEORM_RUN_MIGRATIONS') === 'true',
    };
  } }),
  IdentityModule, WalletModule, TripsModule,
] })
export class AppModule {}
