import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableCors({ origin: (process.env.TRAVELER_CORE_WEB_ORIGINS ?? 'http://localhost:5173,http://localhost:5175').split(','), credentials: true });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('TravelerCore Identity API')
      .setDescription('Private shared-identity API used only by GoCity and SmartTravel backends.')
      .setVersion('1.0')
      .addApiKey({ type: 'apiKey', name: 'x-traveler-client', in: 'header' }, 'traveler-client')
      .build(),
  );
  SwaggerModule.setup('docs', app, document, { useGlobalPrefix: true });
  await app.listen(process.env.PORT ?? 3002);
}
void bootstrap();
