import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Request, Response} from 'express';
import {StatusCodes} from 'http-status-codes';
import {inject, injectable} from 'inversify';
import {Config} from '../config/config.interface.js';
import {Logger} from '../logger/logger.interface.js';
import {AnonymousOnlyMiddleware} from '../rest/anonymous-only.middleware.js';
import {Controller} from '../rest/controller.js';
import {HttpError} from '../rest/http-error.js';
import {PrivateRouteMiddleware} from '../rest/private-route.middleware.js';
import {requireUser} from '../rest/request-helpers.js';
import {HttpMethod} from '../rest/route.interface.js';
import {ValidateDtoMiddleware} from '../rest/validate-dto.middleware.js';
import {UploadFileMiddleware} from '../rest/upload-file.middleware.js';
import {Component} from '../types/component.enum.js';
import {RegisterUserDto} from './dto/register-user.dto.js';
import {toUserRdo} from './rdo/user.rdo.js';
import {UserService} from './user-service.interface.js';
import {validateAvatar} from './validate-avatar.js';

@injectable()
export class UserController extends Controller {
  constructor(
    @inject(Component.Logger) logger: Logger,
    @inject(Component.UserService) private readonly users: UserService,
    @inject(Component.Config) private readonly config: Config
  ) {
    super(logger, users);
    this.addRoute({path: '/', method: HttpMethod.Post, handler: this.create,
      middlewares: [new AnonymousOnlyMiddleware(), new ValidateDtoMiddleware(RegisterUserDto)]});
    this.addRoute({path: '/avatar', method: HttpMethod.Post, handler: this.uploadAvatar, middlewares: [
      new PrivateRouteMiddleware(),
      new UploadFileMiddleware(config.get('uploadDirectory'), 'avatar', ['image/jpeg', 'image/png'], logger)
    ]});
  }

  public async uploadAvatar(request: Request, response: Response): Promise<void> {
    const file = request.file as Express.Multer.File;
    const user = await this.users.updateAvatar(requireUser(response).id, `/uploads/${file.filename}`);
    // Документ может быть удалён параллельно, уже после middleware.
    if (!user) {
      throw new HttpError(StatusCodes.NOT_FOUND, 'Пользователь не найден');
    }
    this.ok(response, toUserRdo(user));
  }

  public async create(request: Request<Record<string, string>, unknown, RegisterUserDto>, response: Response): Promise<void> {
    const dto = request.body;
    if (dto.avatar !== undefined) {
      const match = /^\/(images|uploads)\/([\w.-]+\.([jJ][pP][gG]|[pP][nN][gG]))(?:[?#].*)?$/.exec(dto.avatar);
      if (!match) {
        throw new HttpError(StatusCodes.UNPROCESSABLE_ENTITY, 'Укажите существующий локальный JPG или PNG из /images или /uploads');
      }
      const directory = match[1] === 'images'
        ? fileURLToPath(new URL('../../markup/img/', import.meta.url)) : this.config.get('uploadDirectory');
      try {
        await validateAvatar(resolve(directory, match[2]));
      } catch {
        throw new HttpError(StatusCodes.UNPROCESSABLE_ENTITY, 'Аватар должен быть существующим изображением JPG или PNG');
      }
    }
    if (await this.users.findByEmail(dto.email)) {
      throw new HttpError(StatusCodes.CONFLICT, 'Пользователь с таким email уже существует');
    }
    try {
      const user = await this.users.create(dto);
      this.created(response, toUserRdo(user));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 11000) {
        throw new HttpError(StatusCodes.CONFLICT, 'Пользователь с таким email уже существует');
      }
      throw error;
    }
  }
}
