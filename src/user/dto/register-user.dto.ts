import {IsEmail, IsIn, ValidateIf, IsString, Length, Matches} from 'class-validator';
import {Expose} from 'class-transformer';
import {UserType} from '../../types/user.type.js';

export class RegisterUserDto {
  @Expose()
  @IsString()
  @Length(1, 15)
  public name!: string;

  @Expose()
  @IsEmail()
  public email!: string;

  @Expose()
  @IsString()
  @Length(6, 12)
  public password!: string;

  @Expose()
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Matches(/^[^?#]+\.(jpg|png)(?:[?#].*)?$/i)
  public avatar?: string;

  @Expose()
  @IsIn(['ordinary', 'pro'])
  public type!: UserType;
}
