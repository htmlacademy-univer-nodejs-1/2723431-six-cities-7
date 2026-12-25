import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import test from 'node:test';

test('all REST settings are mandatory and validated at startup', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'six-cities-config-'));
  const configModule = pathToFileURL(resolve('dist/config/convict.config.js')).href;
  const metadataModule = pathToFileURL(resolve('node_modules/reflect-metadata/Reflect.js')).href;
  const script = `import ${JSON.stringify(metadataModule)}; import {ConvictConfig} from ${JSON.stringify(configModule)}; new ConvictConfig();`;
  const valid = {PORT: '4000', DB_HOST: '127.0.0.1', DB_PORT: '27017', DB_NAME: 'test', SALT: 'test-secret', UPLOAD_DIRECTORY: './uploads'};
  function run(changes = {}) {
    const env = {...process.env, ...valid, ...changes};
    for (const [key, value] of Object.entries(env)) { if (value === undefined) { delete env[key]; } }
    return spawnSync(process.execPath, ['--input-type=module', '-e', script], {cwd: directory, env, encoding: 'utf8'});
  }
  try {
    assert.equal(run().status, 0);
    for (const key of Object.keys(valid)) {
      for (const value of [undefined, '']) {
        const result = run({[key]: value});
        assert.notEqual(result.status, 0, key);
        assert.match(result.stderr, /Error:/);
      }
    }
    for (const change of [{PORT: '0'}, {PORT: '65536'}, {PORT: 'abc'}, {DB_PORT: '1.5'}, {DB_HOST: 'invalid'}]) {
      assert.notEqual(run(change).status, 0, JSON.stringify(change));
    }
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

test('import configuration uses only database settings and supports IPv6', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'six-cities-import-config-'));
  const configModule = pathToFileURL(resolve('dist/config/convict.config.js')).href;
  const metadataModule = pathToFileURL(resolve('node_modules/reflect-metadata/Reflect.js')).href;
  const script = `import ${JSON.stringify(metadataModule)}; import {loadDatabaseUri} from ${JSON.stringify(configModule)}; console.log(loadDatabaseUri());`;
  function run(changes = {}) {
    const env = {...process.env, DB_HOST: '127.0.0.1', DB_PORT: '37017', DB_NAME: 'import-test', ...changes};
    for (const key of ['PORT', 'SALT', 'UPLOAD_DIRECTORY']) { delete env[key]; }
    for (const [key, value] of Object.entries(env)) { if (value === undefined) { delete env[key]; } }
    return spawnSync(process.execPath, ['--input-type=module', '-e', script], {cwd: directory, env, encoding: 'utf8'});
  }
  try {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'mongodb://127.0.0.1:37017/import-test');
    assert.equal(run({DB_HOST: '::1'}).stdout.trim(), 'mongodb://[::1]:37017/import-test');
    for (const change of [{DB_HOST: undefined}, {DB_PORT: undefined}, {DB_NAME: undefined},
      {DB_HOST: 'invalid'}, {DB_PORT: '0'}, {DB_NAME: ''}]) {
      assert.notEqual(run(change).status, 0, JSON.stringify(change));
    }
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

test('configuration requires every service setting and validates values before startup', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'six-cities-config-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const moduleUrl = pathToFileURL(resolve('dist/config/convict.config.js')).href;
  const script = `import 'reflect-metadata';
    const {ConvictConfig} = await import(${JSON.stringify(moduleUrl)});
    const config = new ConvictConfig();
    console.log(config.get('port'), config.get('dbPort'), config.get('dbName'));`;
  // Запускаем из временной директории: локальный .env не должен влиять на проверки.
  const metadataUrl = pathToFileURL(resolve('node_modules/reflect-metadata/Reflect.js')).href;
  const source = script.replace("'reflect-metadata'", JSON.stringify(metadataUrl));
  const settings = {PORT: '4000', DB_HOST: '127.0.0.1', DB_PORT: '27017', DB_NAME: 'six-cities-test',
    SALT: 'test-secret', UPLOAD_DIRECTORY: './uploads'};
  function run(changes = {}) {
    return spawnSync(process.execPath, ['--input-type=module', '-e', source], {
      cwd: directory, env: {...process.env, ...settings, ...changes}, encoding: 'utf8'
    });
  }
  const valid = run();
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /4000 27017 six-cities-test/);
  for (const key of Object.keys(settings)) {
    const missing = run({[key]: undefined});
    assert.notEqual(missing.status, 0, key);
    assert.match(missing.stderr, new RegExp(key.replaceAll('_', ''), 'i'));
    assert.notEqual(run({[key]: ''}).status, 0, `${key} must not be empty`);
  }
  for (const changes of [{PORT: '0'}, {PORT: '65536'}, {PORT: '1.5'}, {DB_PORT: '-1'},
    {DB_HOST: 'invalid host'}, {DB_NAME: ' '}, {UPLOAD_DIRECTORY: ' '}, {SALT: ' '}]) {
    assert.notEqual(run(changes).status, 0, JSON.stringify(changes));
  }
});
