import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import {decodeJwt, decodeProtectedHeader, SignJWT} from 'jose';
import 'reflect-metadata';
import {createContainer} from '../dist/container.js';
import {CommentModel} from '../dist/comments/comment.model.js';
import {OfferModel} from '../dist/offers/offer.model.js';
import {parseOffer} from '../dist/offers/parse-offer.js';
import {HttpMethod} from '../dist/rest/route.interface.js';
import {Component} from '../dist/types/component.enum.js';
import {UserModel} from '../dist/user/user.model.js';

// HTTP-слой проверяется с настоящими Mongoose-документами, но без внешней БД.
test('REST API handles resources, authorization, DTOs and exceptions', async (t) => {
  const container = createContainer();
  const users = new Map();
  const offers = new Map();
  const favorites = new Map();
  const comments = new Map();
  const logs = [];
  const connections = [];
  let failList = false;
  let failAvatarUpdate = false;
  let offerReads = 0;
  let userReads = 0;
  const uploadDirectory = await mkdtemp(join(tmpdir(), 'six-cities-uploads-'));
  t.after(() => rm(uploadDirectory, {recursive: true, force: true}));
  const config = {port: 0, dbHost: '127.0.0.1', dbPort: 37017, dbName: 'http-test', salt: 'http-test-secret', uploadDirectory};

  container.rebind(Component.Config).toConstantValue({get: (key) => config[key]});
  container.rebind(Component.Logger).toConstantValue({info() {}, error: (message) => logs.push(message)});
  container.rebind(Component.DatabaseClient).toConstantValue({
    async connect(uri) { connections.push(uri); },
    async disconnect() { connections.push('disconnected'); }
  });
  container.rebind(Component.UserModel).toConstantValue({
    findById: (id) => ({exec: async () => { userReads++; return users.get(id) ?? null; }}),
    findOne: ({email}) => ({exec: async () => [...users.values()].find((user) => user.email === email) ?? null}),
    findByIdAndUpdate: (id, {$set}) => ({exec: async () => {
      if (failAvatarUpdate) { throw new Error('Avatar update failed'); }
      const user = users.get(id);
      if (!user) { return null; }
      user.set($set);
      return user;
    }}),
    async create(dto) {
      const user = new UserModel(dto);
      users.set(user.id, user);
      return user;
    }
  });
  container.rebind(Component.OfferService).toConstantValue({
    async findMany(limit) {
      if (failList) {
        throw new Error('Database connection password must stay private');
      }
      return [...offers.values()].slice(0, limit);
    },
    async findPremiumByCity(city) { return [...offers.values()].filter((offer) => offer.city === city && offer.isPremium).slice(0, 3); },
    async findById(id) { offerReads++; return offers.get(id) ?? null; },
    async create(dto) {
      const offer = new OfferModel({...dto, commentCount: 0});
      offers.set(offer.id, offer);
      return offer;
    },
    async updateById(id, authorId, dto) {
      const offer = offers.get(id);
      if (!offer || offer.author.toString() !== authorId) { return null; }
      offer.set(dto);
      return offer;
    },
    async deleteById(id, authorId) {
      const offer = offers.get(id);
      if (!offer || offer.author.toString() !== authorId) { return false; }
      offers.delete(id);
      for (const [key, comment] of comments) { if (comment.offer.toString() === id) { comments.delete(key); } }
      for (const ids of favorites.values()) { ids.delete(id); }
      return true;
    }
  });
  container.rebind(Component.CommentService).toConstantValue({
    async findByOfferId(id) {
      return [...comments.values()].filter((comment) => comment.offer.toString() === id)
        .sort((a, b) => b.publicationDate - a.publicationDate).slice(0, 50);
    },
    async create(dto) {
      const comment = new CommentModel({...dto, publicationDate: new Date()});
      comments.set(comment.id, comment);
      const offer = offers.get(dto.offer.toString());
      offer.commentCount++;
      offer.ratingSum += dto.rating;
      offer.rating = Math.round(offer.ratingSum / offer.commentCount * 10) / 10;
      return comment;
    }
  });
  container.rebind(Component.FavoriteService).toConstantValue({
    async findByUserId(id) { return [...(favorites.get(id) ?? [])].map((offer) => offers.get(offer)); },
    async exists(userId, offerId) { return favorites.get(userId)?.has(offerId) ?? false; },
    async add({user, offer}) {
      const ids = favorites.get(user.toString()) ?? new Set();
      ids.add(offer.toString());
      favorites.set(user.toString(), ids);
    },
    async remove(userId, offerId) { return favorites.get(userId)?.delete(offerId) ?? false; }
  });

  container.get(Component.OfferController).addRoute({
    path: '/sync-error', method: HttpMethod.Post,
    handler() { throw new Error('Synchronous failure'); }
  });
  const application = container.get(Component.Application);
  const server = await application.init();
  t.after(() => application.close());
  assert.deepEqual(connections, ['mongodb://127.0.0.1:37017/http-test']);
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  async function request(path, {method = 'GET', body, token, raw, authorization} = {}) {
    const headers = {};
    if (body !== undefined || raw !== undefined) { headers['Content-Type'] = 'application/json'; }
    if (token) { headers.Authorization = `Bearer ${token}`; }
    if (authorization !== undefined) { headers.Authorization = authorization; }
    const response = await fetch(`${base}${path}`, {method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body))});
    const text = await response.text();
    return {status: response.status, headers: response.headers, body: text ? JSON.parse(text) : undefined};
  }

  const sample = parseOffer(readFileSync('mocks/offers.tsv', 'utf8').split('\n')[0]);
  sample.author.avatar = '/images/avatar-max.jpg';
  const credentials = {email: sample.author.email, password: sample.author.password};
  let owner;
  let other;
  let token;
  let otherToken;
  let offer;

  await t.test('global CORS handles preflight before authorization and applies to errors and static files', async () => {
    const origin = 'http://localhost:5173';
    const before = userReads + offerReads;
    for (const [path, method] of [['/offers', 'POST'], ['/offers/bad', 'PATCH'],
      ['/favorites/bad', 'PUT'], ['/users/avatar', 'POST']]) {
      const preflight = await fetch(`${base}${path}`, {method: 'OPTIONS', headers: {
        Origin: origin,
        Authorization: 'Bearer invalid',
        'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': 'authorization,content-type'
      }});
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
      assert.ok(preflight.headers.get('Access-Control-Allow-Methods').split(',').includes(method));
      assert.equal(preflight.headers.get('Access-Control-Allow-Headers'), 'authorization,content-type');
      assert.equal(await preflight.text(), '');
    }
    assert.equal(userReads + offerReads, before);
    for (const path of ['/offers', '/favorites', '/missing']) {
      const response = await fetch(`${base}${path}`, {headers: {Origin: origin}});
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
      assert.equal(response.headers.get('Access-Control-Expose-Headers'), 'Location');
      await response.text();
    }
    const invalid = await fetch(`${base}/offers`, {headers: {Origin: origin, Authorization: 'Bearer invalid'}});
    assert.equal(invalid.status, 401);
    assert.equal(invalid.headers.get('Access-Control-Allow-Origin'), '*');
    await invalid.text();
    const image = await fetch(new URL('/images/avatar.svg', base), {headers: {Origin: origin}});
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('Access-Control-Allow-Origin'), '*');
    await image.arrayBuffer();
  });

  await t.test('all private routes reject anonymous requests before validation or database reads', async () => {
    const before = userReads + offerReads;
    for (const [path, method] of [['/offers', 'POST'], ['/offers/bad', 'PATCH'],
      ['/offers/bad', 'DELETE'], ['/offers/bad/comments', 'POST'], ['/favorites', 'GET'],
      ['/favorites/bad', 'PUT'], ['/favorites/bad', 'DELETE'], ['/users/avatar', 'POST'], ['/auth/status', 'GET']]) {
      assert.equal((await request(path, {method})).status, 401, `${method} ${path}`);
    }
    assert.equal(userReads + offerReads, before);
    assert.equal((await request('/offers')).status, 200);
    assert.equal((await request('/offers/premium/Paris')).status, 200);
  });

  await t.test('registration and authentication never expose password hashes', async () => {
    const registered = await request('/users', {method: 'POST', body: {...sample.author, _id: 'forged'}});
    assert.equal(registered.status, 201);
    owner = registered.body;
    assert.deepEqual(Object.keys(owner).sort(), ['avatar', 'email', 'id', 'name', 'type']);
    assert.match(owner.id, /^[\da-f]{24}$/);
    assert.notEqual(users.get(owner.id).password, credentials.password);
    assert.equal((await request('/users', {method: 'POST', body: sample.author})).status, 409);
    const mixedDomain = {...sample.author, email: sample.author.email.replace('@example.com', '@EXAMPLE.COM')};
    assert.equal((await request('/users', {method: 'POST', body: mixedDomain})).status, 409);
    assert.equal((await request('/auth/login', {method: 'POST', body: {...credentials, email: mixedDomain.email}})).status, 200);
    assert.equal((await request('/auth/login', {method: 'POST', body: {...credentials, password: 'wrong123'}})).status, 401);
    const login = await request('/auth/login', {method: 'POST', body: credentials});
    assert.equal(login.status, 200);
    assert.deepEqual(Object.keys(login.body), ['token']);
    token = login.body.token;
    assert.deepEqual((await request('/auth/status', {token})).body, owner);
    assert.equal((await request('/auth/status')).status, 401);
    assert.equal((await request('/auth/status', {token: `${token}tampered`})).status, 401);
    assert.deepEqual(decodeProtectedHeader(token), {alg: 'HS256', typ: 'JWT'});
    const claims = decodeJwt(token);
    assert.equal(claims.sub, owner.id);
    assert.equal(claims.exp - claims.iat, 24 * 60 * 60);
    assert.equal('password' in claims, false);
    const key = new TextEncoder().encode(config.salt);
    async function sign(payload, {alg = 'HS256', secret = key} = {}) {
      return new SignJWT(payload).setProtectedHeader({alg, typ: 'JWT'}).sign(secret);
    }
    const expired = await sign({...claims, iat: 0, exp: 1});
    const {exp: _expiration, ...withoutExpiration} = claims;
    const invalidTokens = [expired, 'not-a-jwt', await sign(claims, {secret: new TextEncoder().encode('another-secret')}),
      await sign({...claims, sub: 'bad'}), await sign({...claims, iss: 'another-app'}),
      await sign({...claims, aud: 'another-app'}), await sign(withoutExpiration),
      await sign(claims, {alg: 'HS384'}), await sign({...claims, nbf: claims.exp + 1})];
    for (const invalidToken of invalidTokens) {
      assert.equal((await request('/auth/status', {token: invalidToken})).status, 401);
      assert.equal((await request('/offers', {token: invalidToken})).status, 401);
    }
    for (const authorization of ['Basic abc', 'Bearer', 'Bearer token extra', '']) {
      assert.equal((await request('/auth/status', {authorization})).status, 401);
    }
    const deletedToken = await container.get(Component.AuthService).createToken('000000000000000000000000');
    assert.equal((await request('/auth/status', {token: deletedToken})).status, 401);
    assert.equal((await request('/offers', {token: deletedToken})).status, 401);
    assert.equal((await request('/users', {method: 'POST', token: deletedToken, body: sample.author})).status, 401);
    assert.equal((await request('/users', {method: 'POST', token, body: {...sample.author, email: 'third@example.com'}})).status, 403);
    other = (await request('/users', {method: 'POST', body: {...sample.author, email: 'other@example.com'}})).body;
    otherToken = (await request('/auth/login', {method: 'POST', body: {...credentials, email: 'other@example.com'}})).body.token;
    assert.equal((await request('/auth/login', {method: 'POST', body: {...credentials, email: 'missing@example.com'}})).status, 401);
    assert.equal((await request('/auth/login', {method: 'POST', body: {...credentials, password: ''}})).status, 422);
    const {avatar: _avatar, ...withoutAvatar} = sample.author;
    const defaultAvatarUser = await request('/users', {method: 'POST', body: {...withoutAvatar, email: 'default@example.com'}});
    assert.equal(defaultAvatarUser.status, 201);
    assert.equal(defaultAvatarUser.body.avatar, '/images/avatar.svg');
  });

  await t.test('offer creation requires a token and always uses its user as author', async () => {
    assert.equal((await request('/offers', {method: 'POST', body: {...sample, author: owner.id}})).status, 401);
    const created = await request('/offers', {
      method: 'POST', token,
      body: {...sample, author: other.id, userId: other.id, rating: 5, commentCount: 99, isFavorite: true}
    });
    assert.equal(created.status, 201);
    offer = created.body;
    assert.equal(created.headers.get('Location'), `/api/v1/offers/${offer.id}`);
    assert.equal(offer.author.id, owner.id);
    assert.equal(offer.rating, 5);
    assert.equal(offer.commentCount, 0);
    assert.equal(offer.isFavorite, true);
    assert.equal('_id' in offer, false);
    assert.equal('ratingSum' in offer, false);
    assert.equal('password' in offer.author, false);
    assert.deepEqual((await request(`/offers/${offer.id}`, {token})).body, offer);
    assert.equal((await request(`/offers/${offer.id}`)).body.isFavorite, false);
    const list = await request('/offers?limit=1');
    assert.equal(list.status, 200);
    assert.equal(list.body.length, 1);
    assert.equal('author' in list.body[0], false);
    assert.equal('description' in list.body[0], false);
    assert.equal((await request(`/offers/premium/${offer.city}`)).body.length, sample.isPremium ? 1 : 0);
  });

  await t.test('favorites are idempotent and belong to the current user', async () => {
    assert.equal((await request('/favorites')).status, 401);
    assert.equal((await request(`/favorites/${offer.id}?userId=${owner.id}`, {method: 'PUT'})).status, 401);
    assert.equal((await request(`/favorites?userId=${owner.id}`)).status, 401);
    assert.equal((await request(`/favorites/${offer.id}?userId=${owner.id}`, {method: 'DELETE'})).status, 401);
    for (let index = 0; index < 2; index++) {
      const added = await request(`/favorites/${offer.id}?userId=${other.id}`, {method: 'PUT', token});
      assert.equal(added.status, 200);
      assert.equal(added.body.isFavorite, true);
    }
    assert.equal((await request('/favorites', {token})).body.length, 1);
    assert.equal((await request(`/favorites?userId=${other.id}`, {token})).body.length, 1);
    assert.deepEqual((await request('/favorites', {token: otherToken})).body, []);
    assert.equal((await request(`/favorites/${offer.id}?userId=${owner.id}`, {method: 'DELETE', token: otherToken})).status, 204);
    assert.equal((await request(`/offers/${offer.id}`, {token})).body.isFavorite, true);
    assert.equal((await request('/offers', {token})).body[0].isFavorite, true);
    assert.equal((await request(`/offers/${offer.id}`)).body.isFavorite, false);
    for (const path of ['/offers', `/offers/premium/${offer.city}`]) {
      assert.ok((await request(path, {token})).body.every((item) => item.isFavorite === true));
      assert.ok((await request(path, {token: otherToken})).body.every((item) => item.isFavorite === false));
      assert.ok((await request(`${path}?userId=${owner.id}`)).body.every((item) => item.isFavorite === false));
    }
    assert.equal((await request(`/offers/${offer.id}`, {token: otherToken})).body.isFavorite, false);
    for (let index = 0; index < 2; index++) {
      const removed = await request(`/favorites/${offer.id}`, {method: 'DELETE', token});
      assert.equal(removed.status, 204);
      assert.equal(removed.body, undefined);
    }
    assert.deepEqual((await request('/favorites', {token})).body, []);
  });

  await t.test('DTO validation rejects bad data before mutations', async () => {
    const userCount = users.size;
    for (const change of [{name: ''}, {name: 'x'.repeat(16)}, {email: 'invalid'}, {password: '12345'},
      {password: 'x'.repeat(13)}, {type: 'admin'}, {avatar: 'avatar.gif'}, {avatar: null},
      ...['/images/avatar.svg?extension=.jpg', '/images/avatar.svg#avatar.png',
        '/images/avatar.svg%3fextension=.jpg', '/images/missing.jpg',
        '/uploads/../images/avatar-max.jpg', 'https://example.com/avatar.jpg']
        .map((avatar) => ({avatar}))]) {
      assert.equal((await request('/users', {method: 'POST', body: {...sample.author, ...change}})).status, 422);
    }
    assert.equal(users.size, userCount);
    for (const body of [null, [], 'invalid']) {
      assert.equal((await request('/users', {method: 'POST', body})).status, 400);
    }
    const offerCount = offers.size;
    const invalid = [{title: 'short'}, {description: 'short'}, {publicationDate: 'invalid'}, {city: 'London'},
      {publicationDate: true}, {publicationDate: '2026-02-31T00:00:00Z'},
      {publicationDate: '2026-02-31t00:00:00z'}, {publicationDate: '2026-01-15 12:30:45Z'},
      {publicationDate: {valueOf: 0, toString: 0}}, {publicationDate: '2026-02-01'},
      {rating: 0}, {rating: 5.1}, {rating: 4.25}, {rating: '4.5'}, {isFavorite: 'true'},
      {previewImage: 'example.com/photo.jpg'},
      ...['%ZZ', '%', '%2', '%2G', '|', '{', '}', '^', '`', '"', '\\', '[', ']', 'é'].flatMap((escape) => [
        {previewImage: `https://example.com/picture${escape}.jpg`},
        {images: [...sample.images.slice(0, 5), `https://example.com/picture${escape}.jpg`]}
      ]),
      {previewImage: 'invalid'}, {images: sample.images.slice(1)}, {images: Array(6).fill('invalid')},
      {isPremium: 'true'}, {housingType: 'castle'}, {rooms: 0}, {rooms: 9}, {rooms: 1.5},
      {guests: 11}, {price: 99}, {price: 100001}, {amenities: []}, {amenities: ['Pool']},
      ...[{latitude: 90.0000001, longitude: 0}, {latitude: -90.0000001, longitude: 0},
        {latitude: 0, longitude: 180.0000001}, {latitude: 0, longitude: -180.0000001},
        {latitude: '1e-7', longitude: 10}, {latitude: 10, longitude: '1e-7'},
        {latitude: null, longitude: 10}].map((coordinates) => ({coordinates})),
      {coordinates: {latitude: 91, longitude: 0}}, {coordinates: {latitude: 0}}, {coordinates: []}, {coordinates: [{latitude: 0, longitude: 0}]}, {coordinates: null}];
    for (const change of invalid) {
      assert.equal((await request('/offers', {method: 'POST', token, body: {...sample, ...change}})).status, 422, JSON.stringify(change));
      assert.equal((await request(`/offers/${offer.id}`, {method: 'PATCH', token, body: change})).status, 422, JSON.stringify(change));
    }
    assert.equal(offers.size, offerCount);
    for (const field of ['rating', 'isFavorite']) {
      const body = {...sample};
      delete body[field];
      assert.equal((await request('/offers', {method: 'POST', token, body})).status, 422);
    }
    assert.equal((await request(`/offers/${offer.id}`, {method: 'PATCH', token, body: {}})).status, 422);
    assert.equal((await request(`/offers/${offer.id}`, {method: 'PATCH', token, body: {price: null}})).status, 422);
    const accepted = await request(`/offers/${offer.id}`, {method: 'PATCH', token, body: {
      price: 100.5, rating: 4.8, isFavorite: true, previewImage: 'http://localhost/photo.jpg',
      publicationDate: '2024-02-29T23:15:12+05:00', coordinates: {...sample.coordinates, extra: true}
    }});
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.rating, 4.8);
    assert.equal(accepted.body.price, 100.5);
    assert.equal(accepted.body.isFavorite, true);
    assert.equal(accepted.body.publicationDate, '2024-02-29T18:15:12.000Z');
    assert.equal('extra' in accepted.body.coordinates, false);
    assert.equal((await request(`/offers/${offer.id}`, {method: 'PATCH', token, body: {isFavorite: false}})).body.isFavorite, false);
    assert.equal((await request('/offers/premium/London')).status, 400);
    assert.equal((await request('/offers?limit[]=1')).status, 400);
    for (const method of ['GET', 'PATCH', 'DELETE']) {
      assert.equal((await request('/offers/bad', {method, token, body: method === 'PATCH' ? {price: 500} : undefined})).status, 400);
    }
    for (const method of ['PUT', 'DELETE']) {
      assert.equal((await request('/favorites/bad', {method, token})).status, 400);
    }
    assert.equal((await request('/favorites?userId=bad', {token})).status, 200);
  });

  await t.test('registration verifies local avatar bytes and preserves the default', async () => {
    await writeFile(join(uploadDirectory, 'fake.jpg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    await writeFile(join(uploadDirectory, 'fake.png'), 'not a PNG');
    const png = await sharp(readFileSync('markup/img/avatar-max.jpg')).png().toBuffer();
    await writeFile(join(uploadDirectory, 'valid.png'), png);
    const count = users.size;
    for (const avatar of ['/uploads/fake.jpg', '/uploads/fake.png']) {
      assert.equal((await request('/users', {method: 'POST', body: {...sample.author, avatar}})).status, 422);
    }
    assert.equal(users.size, count);
    for (const [index, avatar] of [undefined, '/images/avatar-max.jpg?size=small#profile', '/uploads/valid.png'].entries()) {
      const result = await request('/users', {method: 'POST', body: {...sample.author, email: `avatar-${index}@example.com`, avatar}});
      assert.equal(result.status, 201);
      assert.equal(result.body.avatar, avatar ?? '/images/avatar.svg');
    }
    await Promise.all(['fake.jpg', 'fake.png', 'valid.png'].map((file) => rm(join(uploadDirectory, file))));
  });

  await t.test('POST and PATCH accept RFC 3339 letter case and valid percent escapes', async () => {
    for (const publicationDate of ['2026-01-15t12:30:45z', '2026-01-15T12:30:45z', '2026-01-15t12:30:45Z']) {
      const fields = {publicationDate, previewImage: 'https://example.com/picture%20%25%FF.jpg',
        images: sample.images.map((image) => `${image}?part=%2F`)};
      const created = await request('/offers', {method: 'POST', token, body: {...sample, ...fields}});
      assert.equal(created.status, 201);
      const updated = await request(`/offers/${created.body.id}`, {method: 'PATCH', token, body: fields});
      assert.equal(updated.status, 200);
      assert.equal(updated.body.publicationDate, '2026-01-15T12:30:45.000Z');
      assert.equal(updated.body.previewImage, fields.previewImage);
      assert.deepEqual(updated.body.images, fields.images);
      assert.equal((await request(`/offers/${created.body.id}`, {method: 'DELETE', token})).status, 204);
    }
  });

  await t.test('POST and PATCH preserve encoded hosts and long image URLs', async () => {
    for (const url of ['https://%65xample.com/a.jpg', `https://example.com/a.jpg?token=${'x'.repeat(2100)}`]) {
      const fields = {previewImage: url, images: Array(6).fill(url)};
      const created = await request('/offers', {method: 'POST', token, body: {...sample, ...fields}});
      assert.equal(created.status, 201);
      const path = `/offers/${created.body.id}`;
      const updated = await request(path, {method: 'PATCH', token, body: fields});
      assert.equal(updated.status, 200);
      for (const result of [created, updated, await request(path)]) {
        assert.equal(result.body.previewImage, url);
        assert.deepEqual(result.body.images, fields.images);
      }
      assert.equal((await request(path, {method: 'DELETE', token})).status, 204);
    }
  });

  await t.test('POST and PATCH preserve small coordinates, boundaries and valid URI components', async () => {
    const urls = ['https://example.com/a%7Cb.jpg', 'http://localhost/photo%FF.jpg?x=%7C#photo',
      'http://[::1]:8080/a.jpg', "https://user:pass@example.com/a!$&'()*+,;=:@~_-./b.jpg?x=/?:@#part/?",
      'https://example.com/a.jpg?x=%5B%5D#part%23two'];
    const coordinates = [{latitude: 1e-7, longitude: 10}, {latitude: 10, longitude: 1e-7},
      {latitude: -1e-7, longitude: -Number.MIN_VALUE}, {latitude: 90, longitude: 180},
      {latitude: -90, longitude: -180}];
    for (const [index, value] of coordinates.entries()) {
      const fields = {coordinates: value, previewImage: urls[index], images: Array(6).fill(urls[index])};
      const created = await request('/offers', {method: 'POST', token, body: {...sample, ...fields}});
      assert.equal(created.status, 201, JSON.stringify(fields));
      assert.deepEqual(created.body.coordinates, value);
      const updated = await request(`/offers/${offer.id}`, {method: 'PATCH', token, body: fields});
      assert.equal(updated.status, 200, JSON.stringify(fields));
      assert.deepEqual(updated.body.coordinates, value);
      assert.equal(updated.body.previewImage, fields.previewImage);
      assert.deepEqual(updated.body.images, fields.images);
      const stored = await request(`/offers/${offer.id}`, {token});
      assert.deepEqual(stored.body.coordinates, value);
      assert.equal((await request(`/offers/${created.body.id}`, {method: 'DELETE', token})).status, 204);
    }
  });

  await t.test('creating resources does not require any user identifier from the client', async () => {
    const {author: _author, ...fields} = sample;
    const created = await request('/offers', {method: 'POST', token: otherToken, body: fields});
    assert.equal(created.status, 201);
    assert.equal(created.body.author.id, other.id);
    const comment = await request(`/offers/${created.body.id}/comments`, {
      method: 'POST', token, body: {text: 'A very pleasant stay', rating: 4}
    });
    assert.equal(comment.status, 201);
    assert.equal(comment.body.author.id, owner.id);
    assert.equal((await request(`/offers/${created.body.id}`, {method: 'DELETE', token: otherToken})).status, 204);
    assert.equal(comments.size, 0);
  });

  await t.test('comments require authorization to create and remain public to read', async () => {
    const path = `/offers/${offer.id}/comments`;
    assert.equal((await request(path, {method: 'POST', body: {text: 'Excellent stay', rating: 5, author: owner.id}})).status, 401);
    for (const body of [{text: 'tiny', rating: 5}, {text: 'Valid text', rating: 0},
      {text: 'Valid text', rating: 6}, {text: 'Valid text', rating: '4.5'}, {text: 'x'.repeat(1025), rating: 5}]) {
      assert.equal((await request(path, {method: 'POST', token, body})).status, 422);
    }
    assert.equal(comments.size, 0);
    const created = await request(path, {method: 'POST', token, body: {text: 'Excellent stay', rating: 4.5,
      author: other.id, publicationDate: '2000-01-01', offer: 'forged'}});
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.author, owner);
    assert.ok(new Date(created.body.publicationDate).getFullYear() > 2000);
    assert.equal('offer' in created.body, false);
    assert.equal((await request(path)).body[0].id, created.body.id);
    assert.equal((await request(`/offers/${offer.id}`)).body.commentCount, 1);
    assert.equal((await request(`/offers/${offer.id}`)).body.rating, 4.5);
    for (const method of ['PATCH', 'DELETE']) {
      assert.equal((await request(path, {method})).status, 404);
    }
    assert.equal((await request('/offers/bad/comments')).status, 400);
    assert.equal((await request('/offers/bad/comments', {method: 'POST', token, body: {}})).status, 400);
    assert.equal((await request('/offers/000000000000000000000000/comments')).status, 404);
  });

  await t.test('only the owner can update or delete offers and cannot transfer authorship', async () => {
    for (const method of ['PATCH', 'DELETE']) {
      const body = method === 'PATCH' ? {price: 500, author: other.id} : undefined;
      assert.equal((await request(`/offers/${offer.id}?userId=${owner.id}`, {method, body})).status, 401);
      assert.equal((await request(`/offers/${offer.id}`, {method, token: otherToken, body})).status, 403);
      assert.equal((await request(`/offers/${offer.id}`)).body.author.id, owner.id);
    }
    const updated = await request(`/offers/${offer.id}`, {
      method: 'PATCH', token, body: {price: 500, rating: 5, author: '000000000000000000000000', $set: {rating: 5}}
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.price, 500);
    assert.equal(updated.body.title, offer.title);
    assert.equal(updated.body.rating, 5);
    assert.equal(updated.body.author.id, owner.id);
    assert.equal((await request(`/offers/${offer.id}`, {method: 'DELETE', token})).status, 204);
    assert.equal((await request(`/offers/${offer.id}`)).status, 404);
    assert.equal(comments.size, 0);
    assert.equal((await request(`/favorites/${offer.id}`, {method: 'PUT', token})).status, 404);
  });

  await t.test('HTTP and server failures have JSON responses and separate logs', async () => {
    assert.equal((await request('/offers/not-an-id')).status, 400);
    for (const path of ['/offers/%ZZ', '/offers/%E0%A4%A', '/offers/%ZZ/comments', '/favorites/%ZZ']) {
      const result = await request(path);
      assert.equal(result.status, 400, path);
      assert.deepEqual(result.body, {code: 400, message: 'Некорректное кодирование URL'});
      assert.ok(logs.some((log) => log.startsWith('[HTTP 400]') && log.includes(path)));
    }
    assert.equal((await request('/offers?limit=-1')).status, 400);
    assert.equal((await request('/users', {method: 'POST', raw: '{invalid json'})).status, 400);
    assert.equal((await request('/missing')).status, 404);
    assert.equal((await request('/offers/000000000000000000000000/comments')).status, 404);
    const sync = await request('/offers/sync-error', {method: 'POST'});
    assert.equal(sync.status, 500);
    failList = true;
    const failure = await request('/offers');
    assert.equal(failure.status, 500);
    assert.deepEqual(failure.body, {code: 500, message: 'Внутренняя ошибка сервера'});
    assert.ok(logs.some((log) => log.startsWith('[HTTP 400]')));
    assert.ok(logs.some((log) => log.startsWith('[Server]') && log.includes('Database connection password must stay private')));
    failList = false;
    assert.equal((await request('/offers')).status, 200);
  });

  await t.test('document middleware validates first and returns 404 for missing resources', async () => {
    const missing = '000000000000000000000000';
    const before = offerReads;
    assert.equal((await request(`/offers/${missing}`, {method: 'PATCH', token, body: {price: 0}})).status, 422);
    assert.equal((await request('/offers/bad')).status, 400);
    assert.equal(offerReads, before);
    const beforeUsers = userReads;
    assert.equal((await request(`/offers/${missing}`, {method: 'PATCH', token, body: {price: 0}})).status, 422);
    assert.equal((await request('/offers/bad', {token})).status, 400);
    assert.equal(userReads, beforeUsers);
    for (const method of ['GET', 'PATCH', 'DELETE']) {
      assert.equal((await request(`/offers/${missing}`, {method, token, body: method === 'PATCH' ? {price: 500} : undefined})).status, 404);
    }
    for (const method of ['GET', 'POST']) {
      assert.equal((await request(`/offers/${missing}/comments`, {method, token,
        body: method === 'POST' ? {text: 'Valid comment', rating: 5} : undefined})).status, 404);
    }
    for (const method of ['PUT', 'DELETE']) {
      assert.equal((await request(`/favorites/${missing}`, {method, token})).status, 404);
    }
    assert.equal((await request(`/favorites?userId=${missing}`)).status, 401);
  });

  await t.test('avatar upload saves unique files, updates the user and serves static bytes', async () => {
    const jpeg = readFileSync('markup/img/avatar-max.jpg');
    const png = await sharp({create: {width: 1, height: 1, channels: 3, background: '#ffffff'}}).png().toBuffer();
    async function upload({data = jpeg, type = 'image/jpeg', field = 'avatar',
      authToken = token, filename = 'untrusted.png', extraFile = false} = {}) {
      const form = new FormData();
      if (data !== null) { form.append(field, new Blob([data], {type}), filename); }
      if (extraFile) { form.append(field, new Blob([jpeg], {type: 'image/jpeg'}), filename); }
      return fetch(`${base}/users/avatar`, {
        method: 'POST', headers: authToken ? {Authorization: `Bearer ${authToken}`} : {}, body: form
      });
    }

    const first = await upload();
    assert.equal(first.status, 200);
    const updated = await first.json();
    assert.deepEqual(Object.keys(updated).sort(), ['avatar', 'email', 'id', 'name', 'type']);
    assert.match(updated.avatar, /^\/uploads\/[\w-]{21}\.jpg$/);
    assert.equal(users.get(owner.id).avatar, updated.avatar);
    assert.deepEqual(await readFile(join(uploadDirectory, updated.avatar.split('/').pop())), jpeg);
    const download = await fetch(new URL(updated.avatar, base));
    assert.equal(download.status, 200);
    assert.match(download.headers.get('Content-Type'), /^image\/jpeg/);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), jpeg);
    assert.equal((await request('/auth/status', {token})).body.avatar, updated.avatar);

    const second = await upload({data: png, type: 'image/png', filename: 'same-name.jpg'});
    assert.equal(second.status, 200);
    const secondUser = await second.json();
    assert.match(secondUser.avatar, /^\/uploads\/[\w-]{21}\.png$/);
    assert.notEqual(secondUser.avatar, updated.avatar);
    const secondDownload = await fetch(new URL(secondUser.avatar, base));
    assert.equal(secondDownload.headers.get('Content-Type'), 'image/png');
    assert.deepEqual(Buffer.from(await secondDownload.arrayBuffer()), png);

    const saved = await readdir(uploadDirectory);
    const beforeInvalidUploads = userReads;
    assert.equal((await upload({authToken: ''})).status, 401);
    assert.equal((await upload({type: 'image/gif'})).status, 415);
    assert.equal((await upload({data: Buffer.from('plain text'), type: 'image/png'})).status, 415);
    assert.equal((await upload({data: png.subarray(0, 40), type: 'image/png'})).status, 415);
    assert.equal((await upload({data: jpeg.subarray(0, 64)})).status, 415);
    assert.equal((await upload({data: jpeg, type: 'image/png'})).status, 415);
    const largeImage = await sharp({create: {width: 4001, height: 4000, channels: 3, background: '#ffffff'}}).png().toBuffer();
    assert.equal((await upload({data: largeImage, type: 'image/png'})).status, 415);
    assert.equal((await upload({field: 'file'})).status, 400);
    assert.equal((await upload({data: null})).status, 400);
    assert.equal((await upload({extraFile: true})).status, 400);
    assert.equal((await upload({data: Buffer.alloc(5 * 1024 * 1024 + 1)})).status, 413);
    assert.equal((await request('/users/avatar', {method: 'POST', token, body: {}})).status, 400);
    assert.equal(userReads, beforeInvalidUploads);
    assert.deepEqual(await readdir(uploadDirectory), saved);
    const beforeFailure = saved;
    failAvatarUpdate = true;
    assert.equal((await upload()).status, 500);
    failAvatarUpdate = false;
    // Ошибки после записи также не должны оставлять файл на диске.
    for (let attempt = 0; attempt < 20; attempt++) {
      if ((await readdir(uploadDirectory)).length === beforeFailure.length) { break; }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(await readdir(uploadDirectory), beforeFailure);
    const deletedId = '000000000000000000000000';
    const deletedToken = await container.get(Component.AuthService).createToken(deletedId);
    assert.equal((await upload({authToken: deletedToken})).status, 401);
    for (let attempt = 0; attempt < 20; attempt++) {
      if ((await readdir(uploadDirectory)).length === saved.length) { break; }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(await readdir(uploadDirectory), saved);
    const otherUpload = await upload({authToken: otherToken});
    assert.equal(otherUpload.status, 200);
    assert.equal((await otherUpload.json()).id, other.id);
    assert.equal((await request('/auth/status', {token})).body.avatar, secondUser.avatar);
  });
});
