import {ValidateIf} from 'class-validator';
import {Amenity, City, HousingType, OfferImages} from '../../types/offer.type.js';
import {CoordinatesDto, OfferBodyDto} from './offer-body.dto.js';

export class UpdateOfferBodyDto extends OfferBodyDto {
  @ValidateIf((_object, value) => value !== undefined)
  public title!: string;

  @ValidateIf((_object, value) => value !== undefined)
  public description!: string;

  @ValidateIf((_object, value) => value !== undefined)
  public publicationDate!: Date;

  @ValidateIf((_object, value) => value !== undefined)
  public city!: City;

  @ValidateIf((_object, value) => value !== undefined)
  public previewImage!: string;

  @ValidateIf((_object, value) => value !== undefined)
  public images!: OfferImages;

  @ValidateIf((_object, value) => value !== undefined)
  public isPremium!: boolean;

  @ValidateIf((_object, value) => value !== undefined)
  public isFavorite!: boolean;

  @ValidateIf((_object, value) => value !== undefined)
  public rating!: number;

  @ValidateIf((_object, value) => value !== undefined)
  public housingType!: HousingType;

  @ValidateIf((_object, value) => value !== undefined)
  public rooms!: number;

  @ValidateIf((_object, value) => value !== undefined)
  public guests!: number;

  @ValidateIf((_object, value) => value !== undefined)
  public price!: number;

  @ValidateIf((_object, value) => value !== undefined)
  public amenities!: Amenity[];

  @ValidateIf((_object, value) => value !== undefined)
  public coordinates!: CoordinatesDto;
}
