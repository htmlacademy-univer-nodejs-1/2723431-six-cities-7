import {Expose} from 'class-transformer';
import {IsNumber, IsString, Length, Max, Min} from 'class-validator';

export class CommentBodyDto {
  @Expose()
  @IsString()
  @Length(5, 1024)
  public text!: string;

  @Expose()
  @IsNumber()
  @Min(1)
  @Max(5)
  public rating!: number;
}
