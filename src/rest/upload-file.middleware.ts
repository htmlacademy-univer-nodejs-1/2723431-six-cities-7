import {mkdir, unlink} from 'node:fs';
import {unlink as removeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {NextFunction, Request, RequestHandler, Response} from 'express';
import {StatusCodes} from 'http-status-codes';
import {extension} from 'mime-types';
import multer from 'multer';
import {nanoid} from 'nanoid';
import {validateAvatar} from '../user/validate-avatar.js';
import {Logger} from '../logger/logger.interface.js';
import {HttpError} from './http-error.js';
import {Middleware} from './middleware.interface.js';

export class UploadFileMiddleware implements Middleware {
  private readonly upload: RequestHandler;

  constructor(
    directory: string,
    private readonly field: string,
    allowedMimeTypes: readonly string[],
    private readonly logger: Logger,
    maxFileSize = 5 * 1024 * 1024
  ) {
    this.upload = multer({
      storage: multer.diskStorage({
        destination: (_request, _file, callback) => {
          const destination = resolve(directory);
          mkdir(destination, {recursive: true}, (error) => callback(error, destination));
        },
        filename: (_request, file, callback) => {
          const suffix = extension(file.mimetype);
          callback(suffix ? null : new HttpError(StatusCodes.BAD_REQUEST, 'Неизвестный тип файла'), `${nanoid()}.${suffix}`);
        }
      }),
      fileFilter: (_request, file, callback) => {
        if (!allowedMimeTypes.includes(file.mimetype)) {
          callback(new HttpError(StatusCodes.UNSUPPORTED_MEDIA_TYPE, 'Недопустимый тип файла'));
          return;
        }
        callback(null, true);
      },
      limits: {fileSize: maxFileSize, files: 1, fields: 0}
    }).single(field);
  }

  public execute(request: Request, response: Response, next: NextFunction): void {
    this.upload(request, response, async (error?: unknown) => {
      if (error) {
        if (error instanceof multer.MulterError) {
          next(new HttpError(error.code === 'LIMIT_FILE_SIZE' ? StatusCodes.REQUEST_TOO_LONG : StatusCodes.BAD_REQUEST,
            error.code === 'LIMIT_FILE_SIZE' ? 'Превышен допустимый размер файла' : 'Некорректная форма загрузки файла'));
          return;
        }
        next(error);
        return;
      }
      const file = request.file;
      if (!file) {
        next(new HttpError(StatusCodes.BAD_REQUEST, `Передайте файл в поле ${this.field}`));
        return;
      }
      try {
        await validateAvatar(file.path, file.mimetype);
      } catch {
        try {
          await removeFile(file.path);
        } catch (removeError) {
          this.logger.error(`Не удалось удалить файл ${file.filename}: ${String(removeError)}`);
        }
        next(new HttpError(StatusCodes.UNSUPPORTED_MEDIA_TYPE, 'Передайте корректное изображение JPG или PNG (до 16 мегапикселей)'));
        return;
      }
      // Если последующая проверка БД или сохранение завершатся ошибкой, удаляем файл.
      const cleanup = () => {
        if (!response.writableFinished || response.statusCode >= 400) {
          unlink(file.path, (unlinkError) => {
            if (unlinkError) {
              this.logger.error(`Не удалось удалить файл ${file.filename}: ${unlinkError.message}`);
            }
          });
        }
      };
      response.once('close', cleanup);
      next();
    });
  }
}
