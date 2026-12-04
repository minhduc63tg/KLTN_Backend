import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';
import type { TrustProxySetting } from './config/trust-proxy.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const configService = app.get(ConfigService);
  // Behind a reverse proxy the socket address is the proxy's, so per-IP limits (OTP, password
  // reset) would be shared by every user. TRUST_PROXY tells Express which hops to skip.
  const trustProxy = configService.get<TrustProxySetting>('TRUST_PROXY', false);
  if (trustProxy !== false) {
    app.set('trust proxy', trustProxy);
  }
  const apiPrefix = configService.get<string>('API_PREFIX', 'api/v1');
  const port = configService.get<number>('PORT', 3000);
  const corsOrigins = configService
    .get<string>('CORS_ORIGINS', '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.setGlobalPrefix(apiPrefix);
  app.enableCors({
    origin: corsOrigins,
    credentials: true,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableShutdownHooks();

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Electronic Contract API')
    .setDescription('REST API for electronic contract management and integrity anchoring')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  const swaggerDocument = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup(`${apiPrefix}/docs`, app, swaggerDocument);

  await app.listen(port);
  Logger.log(`API is listening on http://localhost:${port}/${apiPrefix}`, 'Bootstrap');
  Logger.log(`Swagger is available at http://localhost:${port}/${apiPrefix}/docs`, 'Bootstrap');
}

void bootstrap();
