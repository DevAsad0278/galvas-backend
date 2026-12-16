import { HttpException, HttpStatus } from '@nestjs/common';

export class AppError extends HttpException {
  public readonly code: string;
  public readonly fieldErrors?: Record<string, string[]>;

  constructor(
    code: string,
    message: string,
    status: HttpStatus = HttpStatus.BAD_REQUEST,
    fieldErrors?: Record<string, string[]>,
  ) {
    super({ code, message, fieldErrors }, status);
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}
