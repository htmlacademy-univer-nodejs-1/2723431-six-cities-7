import assert from 'node:assert/strict';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import 'reflect-metadata';
import mongoose from 'mongoose';
import yaml from 'js-yaml';
import Ajv from 'ajv';
import {createContainer} from '../dist/container.js';
import {Component} from '../dist/types/component.enum.js';
import {UserModel} from '../dist/user/user.model.js';
import {OfferModel} from '../dist/offers/offer.model.js';
import {FavoriteModel} from '../dist/favorites/favorite.model.js';
import {parseOffer} from '../dist/offers/parse-offer.js';

test('real HTTP and MongoDB follow the corrected request/response contract', async () => {
  const uri = new URL(process.env.TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017');
  uri.pathname = `/six-cities-api-test-${Date.now()}`;
  const directory = await mkdtemp(join(tmpdir(), 'six-cities-api-'));
  const container = createContainer();
  container.rebind(Component.Config).toConstantValue({get: (key) => ({uploadDirectory: directory, salt: 'temporary-api-test-secret'})[key]});
  container.rebind(Component.Logger).toConstantValue({info() {}, error() {}});
  const application = container.get(Component.Application);
  const specification = yaml.load(await readFile('specification/specification.yml', 'utf8'));
  function resolve(value) {
    if (Array.isArray(value)) { return value.map(resolve); }
    if (!value || typeof value !== 'object') { return value; }
    if (value.$ref) {
      const target = value.$ref.slice(2).split('/').reduce((node, key) => node?.[key], specification);
      assert.ok(target, value.$ref);
      return resolve(target);
    }
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolve(child)]));
  }
  resolve(specification);
  const ajv = new Ajv({format: 'full', unknownFormats: 'ignore', multipleOfPrecision: 10, formats: {float: true, double: true}});
  const validateCreate = ajv.compile(resolve(specification.components.schemas.OfferCreate));
  const validateOffer = ajv.compile(resolve(specification.components.schemas.Offer));
  const validateUpdate = ajv.compile(resolve(specification.components.schemas.OfferUpdate));
  const validateRegistration = ajv.compile(resolve(specification.components.schemas.UserRegister));
  assert.equal(validateUpdate({unknown: true}), false);
  assert.equal(validateUpdate({isFavorite: false, unknown: true}), true);
  let server;
  try {
    await mongoose.connect(uri.toString());
    await Promise.all([UserModel.init(), OfferModel.init(), FavoriteModel.init()]);
    application.initMiddleware();
    application.initControllers();
    application.initExceptionFilters();
    server = await new Promise((resolve) => {
      const listener = application.app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    async function request(path, {body, method = 'GET', token} = {}) {
      const response = await fetch(`${origin}/api/v1${path}`, {method, headers: {
        ...(body === undefined ? {} : {'Content-Type': 'application/json'}),
        ...(token ? {Authorization: `Bearer ${token}`} : {})
      }, body: body === undefined ? undefined : JSON.stringify(body)});
      const text = await response.text();
      return {status: response.status, body: text ? JSON.parse(text) : null};
    }
    const sample = parseOffer((await readFile('mocks/offers.tsv', 'utf8')).split('\n')[0]);
    sample.author.avatar = '/images/avatar-max.jpg';
    for (const avatar of ['/images/avatar.svg?extension=.jpg', '/images/avatar.svg#avatar.png']) {
      assert.equal(validateRegistration({...sample.author, avatar}), false);
      assert.equal((await request('/users', {method: 'POST', body: {...sample.author, avatar}})).status, 422);
    }
    assert.equal(await UserModel.countDocuments(), 0);
    assert.ok(validateRegistration(sample.author), JSON.stringify(validateRegistration.errors));
    assert.equal((await request('/users', {method: 'POST', body: sample.author})).status, 201);
    const credentials = {...sample.author, email: sample.author.email.replace('@example.com', '@EXAMPLE.COM')};
    assert.equal((await request('/users', {method: 'POST', body: credentials})).status, 409);
    const login = await request('/auth/login', {method: 'POST', body: credentials});
    assert.equal(login.status, 200);
    const token = login.body.token;
    const body = JSON.parse(JSON.stringify({...sample, price: 100.5, isFavorite: true,
      publicationDate: '2026-01-15t12:30:45z', previewImage: 'http://localhost/photo%20%25.jpg'}));
    assert.ok(validateCreate(body), JSON.stringify(validateCreate.errors));
    const created = await request('/offers', {method: 'POST', token, body});
    assert.equal(created.status, 201);
    assert.ok(validateOffer(created.body), JSON.stringify(validateOffer.errors));
    assert.equal(validateOffer({...created.body, images: Array(6).fill('ftp://example.com/a.jpg')}), false);
    assert.equal(created.body.rating, sample.rating);
    assert.equal(created.body.isFavorite, true);
    assert.equal(created.body.publicationDate, '2026-01-15T12:30:45.000Z');
    const path = `/offers/${created.body.id}`;
    assert.equal((await request(path, {token})).body.isFavorite, true);
    assert.equal((await request(path)).body.isFavorite, false);
    const before = await OfferModel.countDocuments();
    for (const patch of [{publicationDate: true}, {publicationDate: '2026-02-31T00:00:00Z'},
      {publicationDate: {valueOf: 0, toString: 0}}, {rating: 0}, {rating: 'invalid'},
      {isFavorite: 'true'}, {previewImage: 'example.com/photo.jpg'},
      ...['https://example.com/picture%ZZ.jpg', 'https://example.com/a|b.jpg',
        'https://example.com/a.jpg?x=a|b', 'https://example.com/a.jpg#a|b',
        'https://example.com/a[b].jpg', 'https://example.com/a.jpg?x=[1]',
        'https://example.com/a.jpg#first#second', 'https://example.com/фото.jpg',
        'https://[::1]@example.com/a.jpg', 'https://[::::]/a.jpg',
        'https://[12345::1]/a.jpg', 'https://example.com/a.jpg\n'].flatMap((url) => [
        {previewImage: url}, {images: [...sample.images.slice(0, 5), url]}
      ]),
      ...[{latitude: 90.0000001, longitude: 0}, {latitude: -90.0000001, longitude: 0},
        {latitude: 0, longitude: 180.0000001}, {latitude: 0, longitude: -180.0000001},
        {latitude: '1e-7', longitude: 10}, {latitude: 10, longitude: '1e-7'}]
        .map((coordinates) => ({coordinates}))]) {
      if (patch.previewImage || patch.images || patch.coordinates) {
        assert.equal(validateCreate({...body, ...patch}), false);
        assert.equal(validateUpdate(patch), false);
      }
      assert.equal((await request('/offers', {method: 'POST', token, body: {...body, ...patch}})).status, 422, JSON.stringify(patch));
      assert.equal((await request(path, {method: 'PATCH', token, body: patch})).status, 422, JSON.stringify(patch));
    }
    assert.equal(await OfferModel.countDocuments(), before);
    const saved = await OfferModel.findById(created.body.id);
    assert.equal(saved.previewImage, body.previewImage);
    assert.deepEqual([...saved.images], body.images);
    assert.deepEqual(saved.coordinates.toObject(), body.coordinates);
    const urls = ['https://example.com/a%7Cb.jpg', 'http://localhost/photo%FF.jpg?x=%7C#photo',
      'http://[::1]:8080/a.jpg', "https://user:pass@example.com/a!$&'()*+,;=:@~_-./b.jpg?x=/?:@#part/?",
      'https://example.com/a.jpg?x=%5B%5D#part%23two'];
    const coordinates = [{latitude: 1e-7, longitude: 10}, {latitude: 10, longitude: 1e-7},
      {latitude: -1e-7, longitude: -Number.MIN_VALUE}, {latitude: 90, longitude: 180},
      {latitude: -90, longitude: -180}];
    for (const [index, value] of coordinates.entries()) {
      const fields = {coordinates: value, previewImage: urls[index], images: Array(6).fill(urls[index])};
      assert.ok(validateCreate({...body, ...fields}), JSON.stringify(validateCreate.errors));
      assert.ok(validateUpdate(fields), JSON.stringify(validateUpdate.errors));
      const added = await request('/offers', {method: 'POST', token, body: {...body, ...fields}});
      assert.equal(added.status, 201, JSON.stringify(fields));
      assert.ok(validateOffer(added.body), JSON.stringify(validateOffer.errors));
      assert.deepEqual(added.body.coordinates, value);
      assert.equal(added.body.previewImage, fields.previewImage);
      assert.deepEqual(added.body.images, fields.images);
      const updated = await request(path, {method: 'PATCH', token, body: fields});
      assert.equal(updated.status, 200, JSON.stringify(fields));
      assert.ok(validateOffer(updated.body), JSON.stringify(validateOffer.errors));
      const stored = await OfferModel.findById(created.body.id);
      assert.deepEqual(stored.coordinates.toObject(), value);
      assert.equal(stored.previewImage, fields.previewImage);
      assert.deepEqual([...stored.images], fields.images);
      assert.equal((await request(`/offers/${added.body.id}`, {method: 'DELETE', token})).status, 204);
    }
    for (const url of ['https://%65xample.com/a.jpg', `https://example.com/a.jpg?token=${'x'.repeat(2100)}`,
      'https://foo_bar.example/a.jpg', 'https://example.com:65536/a.jpg',
      'http://[::ffff:192.0.2.1]/a.jpg', 'http://[v1.example]/a.jpg']) {
      const fields = {previewImage: url, images: Array(6).fill(url)};
      assert.ok(validateCreate({...body, ...fields}), JSON.stringify(validateCreate.errors));
      assert.ok(validateUpdate(fields), JSON.stringify(validateUpdate.errors));
      const added = await request('/offers', {method: 'POST', token, body: {...body, ...fields}});
      assert.equal(added.status, 201, url);
      const updated = await request(`/offers/${added.body.id}`, {method: 'PATCH', token, body: fields});
      assert.equal(updated.status, 200, url);
      for (const result of [added, updated, await request(`/offers/${added.body.id}`)]) {
        assert.ok(validateOffer(result.body), JSON.stringify(validateOffer.errors));
        assert.equal(result.body.previewImage, url);
        assert.deepEqual(result.body.images, fields.images);
      }
      const stored = await OfferModel.findById(added.body.id);
      assert.equal(stored.previewImage, url);
      assert.deepEqual([...stored.images], fields.images);
      assert.equal((await request(`/offers/${added.body.id}`, {method: 'DELETE', token})).status, 204);
    }
    const datePatch = {publicationDate: '2026-01-15t12:30:45z'};
    assert.ok(validateUpdate(datePatch), JSON.stringify(validateUpdate.errors));
    const updatedDate = await request(path, {method: 'PATCH', token, body: datePatch});
    assert.equal(updatedDate.status, 200);
    assert.equal(updatedDate.body.publicationDate, '2026-01-15T12:30:45.000Z');
    assert.ok(validateOffer(updatedDate.body), JSON.stringify(validateOffer.errors));
    assert.equal((await request(path, {method: 'PATCH', token, body: {isFavorite: false, rating: 4.2}})).body.rating, 4.2);
    assert.equal((await request('/favorites', {token})).body.length, 0);
    const comment = await request(`${path}/comments`, {method: 'POST', token, body: {text: 'Very pleasant stay', rating: 4.5}});
    assert.equal(comment.status, 201);
    assert.equal((await request(path)).body.rating, 4.5);
    const form = new FormData();
    form.append('avatar', new Blob(['plain text'], {type: 'image/png'}), 'fake.png');
    const upload = await fetch(`${origin}/api/v1/users/avatar`, {method: 'POST', headers: {Authorization: `Bearer ${token}`}, body: form});
    assert.equal(upload.status, 415);
    await upload.arrayBuffer();
    assert.equal((await request(path, {method: 'DELETE', token})).status, 204);
    assert.equal((await request(path)).status, 404);
  } finally {
    if (server) { await new Promise((resolve) => server.close(resolve)); }
    if (mongoose.connection.readyState === 1) { await mongoose.connection.dropDatabase(); }
    await mongoose.disconnect();
    await rm(directory, {recursive: true, force: true});
  }
});
