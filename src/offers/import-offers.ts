import {createReadStream} from 'node:fs';
import {access} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {inject, injectable} from 'inversify';
import {DatabaseClient} from '../database/database-client.interface.js';
import {FavoriteService} from '../favorites/favorite-service.interface.js';
import {Logger} from '../logger/logger.interface.js';
import {Component} from '../types/component.enum.js';
import {UserService} from '../user/user-service.interface.js';
import {OfferService} from './offer-service.interface.js';
import {parseOffer} from './parse-offer.js';

@injectable()
export class OfferImporter {
  constructor(
    @inject(Component.DatabaseClient) private readonly database: DatabaseClient,
    @inject(Component.UserService) private readonly users: UserService,
    @inject(Component.OfferService) private readonly offers: OfferService,
    @inject(Component.FavoriteService) private readonly favorites: FavoriteService,
    @inject(Component.Logger) private readonly logger: Logger
  ) {}

  public async import(filepath: string, uri: string): Promise<number> {
    await access(filepath);
    await this.database.connect(uri);
    const input = createReadStream(filepath);
    const lines = createInterface({input, crlfDelay: Infinity});
    let count = 0;
    let lineNumber = 0;

    try {
      for await (const line of lines) {
        lineNumber++;
        if (!line.trim()) {
          continue;
        }

        const offer = this.parseLine(line, lineNumber);
        const user = await this.users.findByEmail(offer.author.email) ?? await this.users.create(offer.author);
        const created = await this.offers.create({
          title: offer.title,
          description: offer.description,
          publicationDate: offer.publicationDate,
          city: offer.city,
          previewImage: offer.previewImage,
          images: offer.images,
          isPremium: offer.isPremium,
          rating: offer.rating,
          housingType: offer.housingType,
          rooms: offer.rooms,
          guests: offer.guests,
          price: offer.price,
          amenities: offer.amenities,
          author: user._id,
          coordinates: offer.coordinates
        });
        if (offer.isFavorite) {
          await this.favorites.add({user: user._id, offer: created._id});
        }
        count++;
      }
      this.logger.info(`Импортировано предложений: ${count}`);
      return count;
    } finally {
      lines.close();
      input.destroy();
      await this.database.disconnect();
    }
  }

  private parseLine(line: string, lineNumber: number): ReturnType<typeof parseOffer> {
    try {
      return parseOffer(line);
    } catch (error) {
      throw new Error(`Строка ${lineNumber}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
