import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

interface ErrorPayload {
  statusCode: number;
  error: string;
  message: string | string[];
  code?: string;
  path: string;
  timestamp: string;
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<Request>();
    const isHttpException = exception instanceof HttpException;
    const status = isHttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const exceptionResponse = isHttpException ? exception.getResponse() : undefined;

    const payload: ErrorPayload = {
      statusCode: status,
      error: this.getErrorName(status, exceptionResponse),
      message: this.getMessage(exceptionResponse),
      path: request.originalUrl,
      timestamp: new Date().toISOString(),
    };

    const code = this.getCode(exceptionResponse);
    if (code) {
      payload.code = code;
    }

    if (!isHttpException) {
      this.logger.error(
        'Unhandled exception',
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    response.status(status).json(payload);
  }

  private getMessage(exceptionResponse: string | object | undefined): string | string[] {
    if (typeof exceptionResponse === 'string') {
      return exceptionResponse;
    }

    if (exceptionResponse && 'message' in exceptionResponse) {
      const message = (exceptionResponse as { message?: unknown }).message;
      if (typeof message === 'string' || this.isStringArray(message)) {
        return message;
      }
    }

    return 'Internal server error';
  }

  private getErrorName(status: number, exceptionResponse: string | object | undefined): string {
    if (
      exceptionResponse &&
      typeof exceptionResponse === 'object' &&
      'error' in exceptionResponse
    ) {
      const error = (exceptionResponse as { error?: unknown }).error;
      if (typeof error === 'string') {
        return error;
      }
    }

    return HttpStatus[status] ?? 'Error';
  }

  private getCode(exceptionResponse: string | object | undefined): string | undefined {
    if (exceptionResponse && typeof exceptionResponse === 'object' && 'code' in exceptionResponse) {
      const code = (exceptionResponse as { code?: unknown }).code;
      return typeof code === 'string' ? code : undefined;
    }

    return undefined;
  }

  private isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'string');
  }
}
