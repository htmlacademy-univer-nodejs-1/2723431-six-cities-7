import {validateSync} from 'class-validator';
import {transformDto} from '../rest/transform-dto.js';
import {OfferInput} from '../types/offer.type.js';
import {RegisterUserDto} from '../user/dto/register-user.dto.js';
import {OfferBodyDto} from './dto/offer-body.dto.js';

export function parseOffer(line: string): OfferInput {
  const fields = line.split('\t').map((field) => field.replace(/\\([\\tnr])/g,
    (_match, escaped: string) => ({t: '\t', n: '\n', r: '\r', '\\': '\\'}[escaped] as string)));
  if (fields.length !== 21) {
    throw new Error('Некорректные данные TSV: ожидается 21 поле');
  }
  const [title, description, date, city, previewImage, images, premium, favorite, rating,
    housingType, rooms, guests, price, amenities, authorName, authorEmail, authorAvatar,
    authorPassword, authorType, latitude, longitude] = fields;
  if (![premium, favorite].every((value) => value === 'true' || value === 'false')
    || [rating, rooms, guests, price, latitude, longitude].some((value) => !value.trim())) {
    throw new Error('Некорректные данные TSV: логическое или числовое поле');
  }

  const offer = transformDto(OfferBodyDto, {
    title,
    description,
    publicationDate: date,
    city,
    previewImage,
    images: images.startsWith('[') ? JSON.parse(images) : images.split(';'),
    isPremium: premium === 'true',
    isFavorite: favorite === 'true',
    rating: Number(rating.replace(',', '.')),
    housingType,
    rooms: Number(rooms),
    guests: Number(guests),
    price: Number(price),
    amenities: amenities.split(';'),
    coordinates: {
      latitude: Number(latitude),
      longitude: Number(longitude),
    },
  });
  const author = transformDto(RegisterUserDto, {
    name: authorName,
    email: authorEmail,
    ...(authorAvatar ? {avatar: authorAvatar} : {}),
    password: authorPassword,
    type: authorType,
  });
  const errors = [...validateSync(offer), ...validateSync(author)];
  if (errors.length) {
    throw new Error(`Некорректные данные TSV: ${errors.map((error) => error.property).join(', ')}`);
  }
  return {...offer, author: {...author}};
}
