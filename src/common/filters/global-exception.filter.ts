import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Response } from 'express';
import { AppError } from '../errors/app-error';
import { StructuredLoggerService } from '../logging/structured-logger.service';
import { RequestWithContext } from '../middleware/request-id.middleware';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  constructor(private readonly logger: StructuredLoggerService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<RequestWithContext>();
    const res = ctx.getResponse<Response>();
    const requestId = req.requestId ?? 'unknown';

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_SERVER_ERROR';
    let message = 'An unexpected error occurred.';
    let fieldErrors: Record<string, string[]> = {};
    let errorName = 'Error';
    let stack: string | undefined;

    if (exception instanceof AppError) {
      status = exception.getStatus();
      code = exception.code;
      message = exception.message;
      fieldErrors = exception.fieldErrors ?? {};
      errorName = exception.name;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      errorName = exception.name;
      const response = exception.getResponse();
      if (typeof response === 'string') {
        message = response;
        code = this.statusToCode(status);
      } else if (typeof response === 'object' && response !== null) {
        const respObj = response as Record<string, unknown>;
        code =
          typeof respObj.code === 'string' ? respObj.code : this.statusToCode(status);
        if (typeof respObj.fieldErrors === 'object' && respObj.fieldErrors !== null) {
          fieldErrors = respObj.fieldErrors as Record<string, string[]>;
        }
        if (Array.isArray(respObj.message)) {
          message = 'Validation failed.';
          fieldErrors = { ...fieldErrors, _general: respObj.message.map(String) };
        } else if (typeof respObj.message === 'string') {
          message = respObj.message;
        }
      }
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      errorName = exception.name;
      if (exception.code === 'P2002') {
        status = HttpStatus.CONFLICT;
        code = 'CONFLICT_DUPLICATE';
        message = 'A record with the same unique identifier already exists.';
      } else if (exception.code === 'P2025') {
        status = HttpStatus.NOT_FOUND;
        code = 'NOT_FOUND';
        message = 'Requested record was not found.';
      } else if (exception.code === 'P2003') {
        status = HttpStatus.BAD_REQUEST;
        code = 'INVALID_REFERENCE';
        message = 'Referenced record does not exist or cannot be removed.';
      } else {
        status = HttpStatus.BAD_REQUEST;
        code = 'DATABASE_CONSTRAINT_ERROR';
        message = 'The database rejected the operation due to a constraint.';
      }
    } else if (exception instanceof Error) {
      errorName = exception.name;
      stack = exception.stack;
    }

    const logLevel = status >= 500 ? 'error' : 'warn';
    const logPayload = {
      requestId,
      userId: req.user?.id ?? null,
      method: req.method,
      path: req.originalUrl ?? req.url,
      statusCode: status,
      errorName,
      errorCode: code,
      stack: status >= 500 ? stack : undefined,
    };
    if (logLevel === 'error') {
      this.logger.error('http_exception', logPayload);
    } else {
      this.logger.warn('http_exception', logPayload);
    }

    res.status(status).json({
      error: {
        code,
        message,
        fieldErrors,
        requestId,
      },
    });
  }

  private statusToCode(status: number): string {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return 'VALIDATION_ERROR';
      case HttpStatus.UNAUTHORIZED:
        return 'UNAUTHORIZED';
      case HttpStatus.FORBIDDEN:
        return 'FORBIDDEN';
      case HttpStatus.NOT_FOUND:
        return 'NOT_FOUND';
      case HttpStatus.CONFLICT:
        return 'CONFLICT';
      case HttpStatus.TOO_MANY_REQUESTS:
        return 'RATE_LIMIT_EXCEEDED';
      default:
        return 'INTERNAL_SERVER_ERROR';
    }
  }
}
