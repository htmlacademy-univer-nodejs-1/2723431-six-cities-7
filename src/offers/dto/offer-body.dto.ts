import {ArrayNotEmpty, ArrayUnique, ArrayMinSize, ArrayMaxSize, IsArray, IsBoolean, IsDate, isISO8601, IsDefined, IsObject, IsIn, IsInt, IsNumber, IsString, Length, Max, Min, ValidateNested} from 'class-validator';
import {Expose, Transform, Type} from 'class-transformer';
import {IsHttpUri} from '../../rest/is-http-uri.js';
import {Amenity, City, HousingType, OfferImages} from '../../types/offer.type.js';

export class CoordinatesDto {
  @Expose()
  @IsNumber()
  @Min(-90)
  @Max(90)
  public latitude!: number;

  @Expose()
  @IsNumber()
  @Min(-180)
  @Max(180)
  public longitude!: number;
}

export class OfferBodyDto {
  @Expose()
  @IsString()
  @Length(10, 100)
  public title!: string;

  @Expose()
  @IsString()
  @Length(20, 1024)
  public description!: string;

  @Expose()
  @Transform(({value}) => typeof value === 'string'
    && /T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.test(value)
    && isISO8601(value.toUpperCase(), {strict: true, strictSeparator: true}) ? new Date(value) : value)
  @IsDate()
  public publicationDate!: Date;

  @Expose()
  @IsIn(['Paris', 'Cologne', 'Brussels', 'Amsterdam', 'Hamburg', 'Dusseldorf'])
  public city!: City;

  @Expose()
  @IsHttpUri()
  public previewImage!: string;

  @Expose()
  @IsArray()
  @ArrayMinSize(6)
  @ArrayMaxSize(6)
  @IsHttpUri({each: true})
  public images!: OfferImages;

  @Expose()
  @IsBoolean()
  public isPremium!: boolean;

  @Expose()
  @IsBoolean()
  public isFavorite!: boolean;

  @Expose()
  @IsNumber({maxDecimalPlaces: 1})
  @Min(1)
  @Max(5)
  public rating!: number;

  @Expose()
  @IsIn(['apartment', 'house', 'room', 'hotel'])
  public housingType!: HousingType;

  @Expose()
  @IsInt()
  @Min(1)
  @Max(8)
  public rooms!: number;

  @Expose()
  @IsInt()
  @Min(1)
  @Max(10)
  public guests!: number;

  @Expose()
  @IsNumber()
  @Min(100)
  @Max(100000)
  public price!: number;

  @Expose()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(['Breakfast', 'Air conditioning', 'Laptop friendly workspace', 'Baby seat', 'Washer', 'Towels', 'Fridge'], {each: true})
  public amenities!: Amenity[];

  @Expose()
  @Type(() => CoordinatesDto)
  @IsDefined()
  @IsObject()
  @ValidateNested()
  public coordinates!: CoordinatesDto;
}
