import {NextFunction, Request, Response} from 'express';
import {StatusCodes} from 'http-status-codes';
import {inject, injectable} from 'inversify';
import {Logger} from '../logger/logger.interface.js';
import {Component} from '../types/component.enum.js';
import {ExceptionFilter} from './exception-filter.interface.js';
import {HttpError} from './http-error.js';

@injectable()
export class AppExceptionFilter implements ExceptionFilter {
  constructor(@inject(Component.Logger) private readonly logger: Logger) {}

  public catch(error: unknown, request: Request, response: Response, next: NextFunction): void {
    const exception = this.normalize(error);
    const context = `${request.method} ${request.path}`;
    if (exception instanceof HttpError) {
      this.logger.error(`[HTTP ${exception.statusCode}] ${context}: ${exception.message}`);
    } else {
      this.logger.error(`[Server] ${context}: ${exception instanceof Error ? exception.stack ?? exception.message : String(exception)}`);
    }

    if (response.headersSent) {
      next(error);
      return;
    }

    const code = exception instanceof HttpError ? exception.statusCode : StatusCodes.INTERNAL_SERVER_ERROR;
    const message = exception instanceof HttpError ? exception.message : 'Внутренняя ошибка сервера';
    response.status(code).json({code, message});
  }

  private normalize(error: unknown): unknown {
    if (error instanceof URIError && 'status' in error && error.status === StatusCodes.BAD_REQUEST) {
      return new HttpError(StatusCodes.BAD_REQUEST, 'Некорректное кодирование URL');
    }
    // express.json() передаёт типизированные ошибки парсера с HTTP-статусом.
    if (error instanceof Error && 'type' in error && 'status' in error &&
      typeof error.type === 'string' && typeof error.status === 'number' &&
      error.status >= 400 && error.status < 500) {
      return new HttpError(error.status, error.type === 'entity.parse.failed' ? 'Некорректный JSON' : 'Не удалось прочитать тело запроса');
    }
    return error;
  }
}
