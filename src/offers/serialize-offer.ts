import {OfferInput} from '../types/offer.type.js';

export function serializeOffer(offer: OfferInput): string {
  return [
    offer.title,
    offer.description,
    offer.publicationDate.toISOString(),
    offer.city,
    offer.previewImage,
    JSON.stringify(offer.images),
    offer.isPremium,
    offer.isFavorite,
    offer.rating,
    offer.housingType,
    offer.rooms,
    offer.guests,
    offer.price,
    offer.amenities.join(';'),
    offer.author.name,
    offer.author.email,
    offer.author.avatar ?? '',
    offer.author.password,
    offer.author.type,
    offer.coordinates.latitude,
    offer.coordinates.longitude,
  ].map((value) => String(value).replace(/\\/g, '\\\\').replace(/\t/g, '\\t')
    .replace(/\r/g, '\\r').replace(/\n/g, '\\n')).join('\t');
}
