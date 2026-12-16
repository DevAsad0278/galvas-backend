import { Injectable, LoggerService } from '@nestjs/common';

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'token',
  'accesstoken',
  'refreshtoken',
  'refreshtokenhash',
  'secret',
  'apikey',
  'api_key',
  'authorization',
  'cookie',
  'database_url',
  'direct_url',
]);

export function redactSensitive(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(redactSensitive);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitive(v);
      }
    }
    return out;
  }
  return value;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

@Injectable()
export class StructuredLoggerService implements LoggerService {
  private readonly service = 'gloves-erp-api';
  private readonly environment = process.env.NODE_ENV ?? 'development';
  private readonly minLevel: LogLevel =
    (process.env.LOG_LEVEL as LogLevel) ?? 'info';

  private shouldLog(level: LogLevel): boolean {
    return LEVEL_PRIORITY[level] >= (LEVEL_PRIORITY[this.minLevel] ?? 20);
  }

  private emit(level: LogLevel, message: string, context?: Record<string, unknown>): void {
    if (!this.shouldLog(level)) return;
    const sanitized = context ? (redactSensitive(context) as Record<string, unknown>) : {};
    const entry = {
      timestamp: new Date().toISOString(),
      level,
      service: this.service,
      environment: this.environment,
      message,
      ...sanitized,
    };
    const line = JSON.stringify(entry);
    if (level === 'error' || level === 'warn') {
      process.stderr.write(line + '\n');
    } else {
      process.stdout.write(line + '\n');
    }
  }

  log(message: unknown, context?: string | Record<string, unknown>): void {
    const ctx = typeof context === 'string' ? { context } : context;
    this.emit('info', String(message), ctx);
  }

  info(event: string, context?: Record<string, unknown>): void {
    this.emit('info', event, context);
  }

  error(message: unknown, traceOrContext?: string | Record<string, unknown>, context?: string): void {
    const ctx: Record<string, unknown> =
      typeof traceOrContext === 'object' && traceOrContext !== null
        ? traceOrContext
        : { context, stack: typeof traceOrContext === 'string' ? traceOrContext : undefined };
    this.emit('error', String(message), ctx);
  }

  warn(message: unknown, context?: string | Record<string, unknown>): void {
    const ctx = typeof context === 'string' ? { context } : context;
    this.emit('warn', String(message), ctx);
  }

  debug(message: unknown, context?: string | Record<string, unknown>): void {
    const ctx = typeof context === 'string' ? { context } : context;
    this.emit('debug', String(message), ctx);
  }
}
