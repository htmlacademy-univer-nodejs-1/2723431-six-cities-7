import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import 'reflect-metadata';
import {parseOffer} from '../dist/offers/parse-offer.js';
import {serializeOffer} from '../dist/offers/serialize-offer.js';

const execute = promisify(execFile);
const cli = (...args) => execute(process.execPath, [resolve('dist/cli-main.js'), ...args]);

test('CLI exposes help/version and rejects invalid arguments', async () => {
  const {version} = JSON.parse(await readFile('package.json', 'utf8'));
  assert.equal((await cli('--version')).stdout.trim(), version);
  assert.equal((await cli()).stdout, (await cli('--help')).stdout);
  assert.match((await cli('--help')).stdout, /--import <filepath>\s+Импортировать/);
  for (const args of [['--generate'], ['--generate', '0', 'x', 'http://localhost'], ['--import']]) {
    await assert.rejects(cli(...args));
  }
});

test('TSV round trips escaped strings and rejects malformed rows', async () => {
  const sample = parseOffer((await readFile('mocks/offers.tsv', 'utf8')).split('\n')[0]);
  sample.coordinates.latitude = 1e-7;
  sample.coordinates.longitude = -1e-7;
  const modified = {...sample, title: 'Sunny\tapartment near the Seine',
    previewImage: `https://%65xample.com/a.jpg?token=${'x'.repeat(2100)}`,
    description: 'First line\nSecond line\r\nA literal \\n and a tab\t',
    images: sample.images.map((image) => `${image}?part=1;other=%7C`),
    author: {...sample.author, password: 'a\tb\nc\\d'}};
  const row = serializeOffer(modified);
  assert.equal(row.split('\n').length, 1);
  assert.equal(row.split('\t').length, 21);
  assert.deepEqual(parseOffer(row), modified);
  for (const row of ['bad', serializeOffer({...sample, city: 'London'}),
    serializeOffer({...sample, previewImage: 'https://example.com/a|b.jpg'}),
    serializeOffer({...sample, images: [...sample.images.slice(0, 5), 'https://example.com/a|b.jpg']}),
    serializeOffer({...sample, rating: 0}), serializeOffer(sample).replace('\tfalse\t', '\tinvalid\t')]) {
    assert.throws(() => parseOffer(row));
  }
});

test('generator validates every template before writing and generates importable rows', async () => {
  let source = JSON.parse(await readFile('mocks/mock-server-data.json', 'utf8')).data;
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(source));
  });
  const directory = await mkdtemp(join(tmpdir(), 'six-cities-cli-'));
  const file = join(directory, 'generated.tsv');
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/data`;
    source.offers[0].title = 'Sunny\tapartment near the Seine';
    source.offers[0].description += '\nSecond line';
    await cli('--generate', '1000', file, url);
    const rows = (await readFile(file, 'utf8')).trimEnd().split('\n');
    assert.equal(rows.length, 1000);
    rows.forEach((row) => parseOffer(row));
    const valid = structuredClone(source);
    for (const invalid of [{offers: []}, null, {offers: [...valid.offers, {...valid.offers[0], city: 'London'}]},
      {offers: [{...valid.offers[0], amenities: ['Breakfast', 'invalid']}]},
      {offers: [{...valid.offers[0], amenities: ['Breakfast', 'Breakfast']}]},
      {offers: valid.offers, padding: 'x'.repeat(1024 * 1024)}]) {
      source = invalid;
      await writeFile(file, 'preserve existing file');
      await assert.rejects(cli('--generate', '1', file, url));
      assert.equal(await readFile(file, 'utf8'), 'preserve existing file');
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, {recursive: true, force: true});
  }
});

function runCLIProcess(args, options = {}) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [resolve('dist/cli-main.js'), ...args], options);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.on('data', (data) => { stderr += data; });
    child.once('error', reject);
    child.once('close', (code) => resolveResult({code, stdout, stderr}));
  });
}

test('CLI provides help and the version from package.json without service configuration', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'six-cities-cli-help-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const help = await runCLIProcess([], {cwd: directory});
  assert.equal(help.code, 0, help.stderr);
  for (const command of ['--help', '--version', '--generate', '--import']) {
    assert.ok(help.stdout.includes(command));
  }
  const version = await runCLIProcess(['--version'], {cwd: directory});
  assert.equal(version.code, 0, version.stderr);
  assert.equal(version.stdout.trim(), JSON.parse(readFileSync('package.json', 'utf8')).version);
});

test('TSV parsing rejects invalid data before import', () => {
  const row = readFileSync('mocks/offers.tsv', 'utf8').split('\n')[0];
  const sample = parseOffer(row);
  assert.deepEqual(parseOffer(serializeOffer(sample)), sample);
  assert.throws(() => parseOffer('invalid\trow'), /21/);
  for (const [index, value] of [[0, 'short'], [1, 'short'], [2, 'invalid'], [3, 'London'],
    [5, 'https://example.com/one.jpg'], [6, 'yes'], [7, '1'], [8, '5.1'], [8, '1.25'],
    [8, 'invalid'], [10, '9'], [12, '99'], [14, 'x'.repeat(16)], [15, 'bad-email'],
    [16, 'avatar.gif'], [17, '12345'], [18, 'admin'], [19, '91'], [19, '']]) {
    const fields = row.split('\t');
    fields[index] = value;
    assert.throws(() => parseOffer(fields.join('\t')), undefined, `field ${index}: ${value}`);
  }
});

test('CLI streams generated TSV and reports source and output errors', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'six-cities-cli-generate-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const data = JSON.parse(readFileSync('mocks/mock-server-data.json', 'utf8')).data;
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(request.url === '/invalid' ? 'invalid json' : JSON.stringify(data));
  });
  await new Promise((resolveReady, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveReady);
  });
  t.after(() => new Promise((resolveClosed) => server.close(resolveClosed)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const output = join(directory, 'offers.tsv');
  const generated = await runCLIProcess(['--generate', '1000', output, url]);
  assert.equal(generated.code, 0, generated.stderr);
  const rows = (await readFile(output, 'utf8')).trimEnd().split('\n');
  assert.equal(rows.length, 1000);
  rows.forEach((row) => parseOffer(row));
  assert.equal((await runCLIProcess(['--generate', '1', output, `${url}/invalid`])).code, 1);
  assert.equal((await runCLIProcess(['--generate', '1', join(directory, 'missing', 'offers.tsv'), url])).code, 1);
  assert.equal((await runCLIProcess(['--generate', '-1', output, url])).code, 1);
});
