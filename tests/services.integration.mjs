import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {promisify} from 'node:util';
import test from 'node:test';
import 'reflect-metadata';
import mongoose from 'mongoose';
import {createContainer} from '../dist/container.js';
import {parseOffer} from '../dist/offers/parse-offer.js';
import {CommentModel} from '../dist/comments/comment.model.js';
import {Component} from '../dist/types/component.enum.js';
import {OfferModel} from '../dist/offers/offer.model.js';
import {UserModel} from '../dist/user/user.model.js';
import {FavoriteModel} from '../dist/favorites/favorite.model.js';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {serializeOffer} from '../dist/offers/serialize-offer.js';

test('database services calculate offer statistics and isolate favorites', async () => {
  const uri = new URL(process.env.TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017');
  uri.pathname = `/six-cities-service-test-${Date.now()}`;
  const container = createContainer();
  const database = container.get(Component.DatabaseClient);
  const users = container.get(Component.UserService);
  const offers = container.get(Component.OfferService);
  const comments = container.get(Component.CommentService);
  const favorites = container.get(Component.FavoriteService);

  await database.connect(uri.toString());
  try {
    await Promise.all([UserModel.init(), OfferModel.init(), FavoriteModel.init(), CommentModel.init()]);
    const sample = parseOffer(readFileSync('mocks/offers.tsv', 'utf8').split('\n')[0]);
    const owner = await users.create(sample.author);
    const mixedEmail = sample.author.email.replace('@example.com', '@EXAMPLE.COM');
    assert.equal((await users.findByEmail(mixedEmail)).id, owner.id);
    assert.equal((await users.verifyCredentials(mixedEmail, sample.author.password)).id, owner.id);
    await assert.rejects(users.create({...sample.author, email: mixedEmail}), {code: 11000});
    const distinctLocal = await users.create({...sample.author, email: 'CaseSensitive@EXAMPLE.COM'});
    assert.equal(distinctLocal.email, 'CaseSensitive@example.com');
    assert.equal(await users.findByEmail('casesensitive@example.com'), null);
    const other = await users.create({...sample.author, email: 'other@example.com'});
    assert.equal((await users.verifyCredentials(owner.email, sample.author.password))?._id.toString(), owner._id.toString());
    assert.equal(await users.verifyCredentials(owner.email, 'wrong-password'), null);
    const avatar = `/uploads/${owner.id}.png`;
    assert.equal((await users.updateAvatar(owner.id, avatar)).avatar, avatar);
    assert.equal((await users.findById(owner.id)).avatar, avatar);
    assert.equal(await users.updateAvatar('000000000000000000000000', avatar), null);

    const fields = {...sample};
    delete fields.author;
    delete fields.isFavorite;
    const offer = await offers.create({...fields, author: owner._id});
    const laterOffer = await offers.create({
      ...fields,
      title: 'Later non-premium offer',
      publicationDate: new Date(sample.publicationDate.getTime() + 1000),
      isPremium: false,
      author: owner._id
    });

    assert.equal(offer.rating, sample.rating);
    assert.equal(offer.commentCount, 0);
    assert.equal((await offers.findMany(1))[0].id, laterOffer.id);
    assert.equal((await offers.findPremiumByCity(sample.city)).length, 1);
    assert.equal((await offers.findById(offer.id)).author.name, owner.name);

    await comments.create({offer: offer._id, author: other._id, text: 'Excellent stay', rating: 5});
    assert.equal((await offers.findById(offer.id)).rating, 5);
    await comments.create({offer: offer._id, author: owner._id, text: 'Good stay', rating: 4});
    const rated = await offers.findById(offer.id);
    assert.equal(rated.commentCount, 2);
    assert.equal(rated.rating, 4.5);
    assert.equal((await comments.findByOfferId(offer.id)).length, 2);
    const seeded = await CommentModel.insertMany(Array.from({length: 51}, (_, index) => ({
      text: `Comment number ${index}`, rating: 4, author: owner._id, offer: offer._id,
      publicationDate: new Date(Date.now() + (index + 1) * 1000)
    })));
    const latest = await comments.findByOfferId(offer.id);
    assert.equal(latest.length, 50);
    assert.equal(latest[0].id, seeded[50].id);
    assert.equal(latest[49].id, seeded[1].id);
    assert.equal(latest[0].author.name, owner.name);


    await favorites.add({user: owner._id, offer: offer._id});
    await favorites.add({user: owner._id, offer: offer._id});
    assert.equal((await favorites.findByUserId(owner.id)).length, 1);
    assert.equal((await favorites.findByUserId(other.id)).length, 0);
    assert.equal(await favorites.exists(owner.id, offer.id), true);

    assert.equal(await offers.updateById(offer.id, other.id, {title: 'Changed by someone else'}), null);
    assert.equal((await offers.updateById(offer.id, owner.id, {title: 'Updated by owner'})).title, 'Updated by owner');
    assert.equal(await offers.deleteById(offer.id, other.id), false);
    assert.equal(await offers.deleteById(offer.id, owner.id), true);
    assert.equal(await offers.findById(offer.id), null);
    assert.equal((await comments.findByOfferId(offer.id)).length, 0);
    assert.equal(await favorites.exists(owner.id, offer.id), false);

    const laterOfferId = laterOffer.id;
    await offers.deleteById(laterOfferId, owner.id);
    // Проверяем предусмотренный ТЗ вызов без отдельного аргумента MongoDB URI.
    const imported = await promisify(execFile)(process.execPath, ['dist/cli-main.js', '--import', 'mocks/offers.tsv'], {
      env: {...process.env, PORT: '4000', DB_HOST: uri.hostname, DB_PORT: uri.port || '27017',
        DB_NAME: uri.pathname.slice(1), SALT: 'cli-test-secret', UPLOAD_DIRECTORY: './uploads'}
    });
    assert.match(imported.stdout, /Импортировано предложений:/);
    const importedOffers = await offers.findMany(100);
    assert.equal(importedOffers.length, readFileSync('mocks/offers.tsv', 'utf8').trim().split('\n').length);
    for (const importedOffer of importedOffers) {
      assert.equal(importedOffer.commentCount, 0);
      assert.equal(importedOffer.rating, parseOffer(readFileSync('mocks/offers.tsv', 'utf8')
        .split('\n').find((row) => row.startsWith(`${importedOffer.title}\t`))).rating);
      assert.ok(await users.findById(importedOffer.author.toString()));
    }

    const datedOffers = await Promise.all(Array.from({length: 65}, (_, index) => offers.create({
      ...fields, author: owner._id, city: 'Paris', isPremium: true,
      publicationDate: new Date(Date.now() + (index + 1) * 1000)
    })));
    const defaultList = await offers.findMany();
    assert.equal(defaultList.length, 60);
    assert.equal(defaultList[0].id, datedOffers[64].id);
    assert.equal(defaultList[59].id, datedOffers[5].id);
    assert.equal((await offers.findMany(100)).length, 65 + importedOffers.length);
    const premium = await offers.findPremiumByCity('Paris');
    assert.deepEqual(premium.map((item) => item.id), datedOffers.slice(-3).reverse().map((item) => item.id));
    for (const item of datedOffers) {
      await favorites.add({user: owner._id, offer: item._id});
    }
    assert.equal((await favorites.findByUserId(owner.id)).length, 65);
    assert.equal((await favorites.findByUserId(other.id)).length, 0);
    await assert.rejects(() => favorites.add({user: owner._id, offer: offer._id}),
      (error) => error.statusCode === 404);
  } finally {
    await mongoose.connection.dropDatabase();
    await database.disconnect();
  }
});

test('TSV import preserves ratings and favorites for the author', async () => {
  const container = createContainer();
  container.rebind(Component.Logger).toConstantValue({info() {}, error() {}});
  const uri = new URL(process.env.TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017');
  uri.pathname = `/six-cities-import-test-${Date.now()}`;
  const directory = await mkdtemp(join(tmpdir(), 'six-cities-import-'));
  const file = join(directory, 'offers.tsv');
  const samples = readFileSync('mocks/offers.tsv', 'utf8').trim().split('\n').map(parseOffer);
  try {
    const importer = container.get(Component.OfferImporter);
    const env = {...process.env, DB_HOST: uri.hostname.replace(/^\[|\]$/g, ''),
      DB_PORT: uri.port || '27017', DB_NAME: uri.pathname.slice(1)};
    for (const key of ['PORT', 'SALT', 'UPLOAD_DIRECTORY']) { delete env[key]; }
    const result = await promisify(execFile)(process.execPath,
      [resolve('dist/cli-main.js'), '--import', resolve('mocks/offers.tsv')], {cwd: directory, env});
    assert.match(result.stdout, new RegExp(`Импортировано предложений: ${samples.length}`));
    await mongoose.connect(uri.toString());
    for (const sample of samples) {
      const saved = await OfferModel.findOne({title: sample.title});
      assert.equal(saved.rating, sample.rating);
      assert.equal(saved.commentCount, 0);
      assert.equal(Boolean(await FavoriteModel.exists({user: saved.author, offer: saved._id})), sample.isFavorite);
    }
    await mongoose.disconnect();
    await writeFile(file, serializeOffer(samples[0]).replace('Paris', 'London'));
    await assert.rejects(importer.import(file, uri.toString()), /TSV/);
    assert.equal(mongoose.connection.readyState, 0);
    await mongoose.connect(uri.toString());
    assert.equal(await OfferModel.countDocuments(), samples.length);
  } finally {
    if (mongoose.connection.readyState === 0) { await mongoose.connect(uri.toString()); }
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    await rm(directory, {recursive: true, force: true});
  }
});
