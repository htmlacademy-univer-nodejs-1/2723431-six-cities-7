import {ClassConstructor} from 'class-transformer';
import {validate, ValidationError} from 'class-validator';
import {NextFunction, Request, Response} from 'express';
import {StatusCodes} from 'http-status-codes';
import {HttpError} from './http-error.js';
import {Middleware} from './middleware.interface.js';
import {transformDto} from './transform-dto.js';

function messages(errors: ValidationError[], prefix = ''): string[] {
  return errors.flatMap((error) => [
    ...Object.values(error.constraints ?? {}).map((message) => `${prefix}${error.property}: ${message}`),
    ...messages(error.children ?? [], `${prefix}${error.property}.`)
  ]);
}

export class ValidateDtoMiddleware<T extends object> implements Middleware {
  constructor(private readonly dto: ClassConstructor<T>, private readonly partial = false) {}

  public async execute(request: Request, _response: Response, next: NextFunction): Promise<void> {
    if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) {
      throw new HttpError(StatusCodes.BAD_REQUEST, 'Тело запроса должно быть объектом');
    }
    let dto: T;
    try {
      dto = transformDto(this.dto, request.body);
    } catch {
      throw new HttpError(StatusCodes.UNPROCESSABLE_ENTITY, 'Некорректные типы полей запроса');
    }
    const errors = await validate(dto, {whitelist: true,
      forbidUnknownValues: true, validationError: {target: false, value: false}});
    if (errors.length || (this.partial && Object.keys(dto).length === 0)) {
      throw new HttpError(StatusCodes.UNPROCESSABLE_ENTITY, messages(errors).join('; ') || 'Нет полей для обновления');
    }
    request.body = dto;
    next();
  }
}
