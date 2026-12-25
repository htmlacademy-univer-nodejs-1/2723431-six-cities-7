import {createWriteStream} from 'node:fs';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import got from 'got';
import chalk from 'chalk';
import {MockServerData} from '../types/mock-server-data.type.js';
import {generateOffer} from './generate-offer.js';
import {parseOffer} from './parse-offer.js';
import {serializeOffer} from './serialize-offer.js';

function* generateRows(count: number, data: MockServerData): Generator<string> {
  for (let i = 0; i < count; i++) {
    yield `${serializeOffer(generateOffer(data))}\n`;
  }
}

export async function generateOffers(count: number, filepath: string, url: string): Promise<void> {
  const request = got.stream(url);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1024 * 1024) {
      request.destroy();
      throw new Error('JSON с шаблонами не должен превышать 1 МиБ');
    }
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as MockServerData;
  if (!data || !Array.isArray(data.offers) || !data.offers.length) {
    throw new Error('Источник должен содержать непустой массив offers');
  }
  for (const template of data.offers) {
    parseOffer(serializeOffer({...generateOffer({offers: [template]}), amenities: template.amenities}));
  }
  await pipeline(Readable.from(generateRows(count, data)), createWriteStream(filepath));
  console.log(chalk.green(`Сгенерировано предложений: ${count}. Файл: ${filepath}`));
}
