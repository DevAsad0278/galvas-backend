import { HttpStatus, ValidationError, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import express, { Express, Request, Response } from 'express';
import helmet from 'helmet';
import { AppModule } from '../src/app.module';
import { AppError } from '../src/common/errors/app-error';
import { StructuredLoggerService } from '../src/common/logging/structured-logger.service';

function formatValidationErrors(
  errors: ValidationError[],
  parentPath = '',
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const err of errors) {
    const path = parentPath ? `${parentPath}.${err.property}` : err.property;
    if (err.constraints) {
      out[path] = Object.values(err.constraints);
    }
    if (err.children && err.children.length > 0) {
      Object.assign(out, formatValidationErrors(err.children, path));
    }
  }
  return out;
}

let cachedServer: Express | null = null;

async function bootstrapServer(): Promise<Express> {
  if (cachedServer) return cachedServer;

  const expressApp = express();
  const logger = new StructuredLoggerService();
  const app = await NestFactory.create(AppModule, new ExpressAdapter(expressApp), {
    logger,
  });

  const configService = app.get(ConfigService);
  const apiPrefix = configService.get<string>('apiPrefix') ?? 'api/v1';
  const webOrigin = configService.get<string>('webOrigin') ?? 'http://localhost:3000';

  app.use(helmet());
  app.use(cookieParser());

  const allowedOrigins = webOrigin
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'Idempotency-Key'],
  });

  app.setGlobalPrefix(apiPrefix);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors: ValidationError[]) =>
        new AppError(
          'VALIDATION_ERROR',
          'Validation failed for one or more fields.',
          HttpStatus.BAD_REQUEST,
          formatValidationErrors(errors),
        ),
    }),
  );

  await app.init();
  cachedServer = expressApp;
  return cachedServer;
}

export default async function handler(req: Request, res: Response): Promise<void> {
  const server = await bootstrapServer();
  server(req, res);
}
