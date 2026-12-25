import {Types} from 'mongoose';
import {OfferEntity} from '../offer.model.js';

export type CreateOfferDto = Omit<OfferEntity, 'ratingSum' | 'commentCount' | 'createdAt' | 'updatedAt'> & {
  author: Types.ObjectId;
};
