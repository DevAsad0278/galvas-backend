import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { RequestWithContext } from '../middleware/request-id.middleware';

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export function isPaginatedResult(val: unknown): val is PaginatedResult<unknown> {
  return (
    typeof val === 'object' &&
    val !== null &&
    'items' in val &&
    Array.isArray((val as PaginatedResult<unknown>).items) &&
    'page' in val &&
    'pageSize' in val &&
    'total' in val &&
    'totalPages' in val
  );
}

@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<RequestWithContext>();
    const requestId = req.requestId ?? 'unknown';

    return next.handle().pipe(
      map((payload: unknown) => {
        if (payload === undefined) {
          return undefined;
        }
        if (isPaginatedResult(payload)) {
          return {
            data: payload.items,
            page: payload.page,
            pageSize: payload.pageSize,
            total: payload.total,
            totalPages: payload.totalPages,
            meta: { requestId },
          };
        }
        return {
          data: payload,
          meta: { requestId },
        };
      }),
    );
  }
}
