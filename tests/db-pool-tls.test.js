const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const serverPath = path.join(ROOT, 'server.js');

function extrairBuildPgPoolConfig() {
  const src = fs.readFileSync(serverPath, 'utf8');
  const start = src.indexOf('function buildPgPoolConfig(');
  assert.ok(start >= 0, 'buildPgPoolConfig não encontrada em server.js');
  const end = src.indexOf('\nconst pool = new Pool(buildPgPoolConfig());', start);
  assert.ok(end > start, 'Bloco const pool = new Pool(buildPgPoolConfig()) não encontrado em server.js');
  const fnCode = src.slice(start, end);
  const ctx = { URL };
  vm.createContext(ctx);
  vm.runInContext(fnCode, ctx);
  return { buildPgPoolConfig: ctx.buildPgPoolConfig, src };
}

test('server.js: pool usa buildPgPoolConfig com max=10 e listener pool.on("error")', () => {
  const { buildPgPoolConfig, src } = extrairBuildPgPoolConfig();

  assert.equal(
    /pool\.on\(['"]error['"]\s*,/.test(src),
    true,
    'server.js deve registrar handler pool.on("error") para conexões ociosas encerradas pelo Neon'
  );

  const cfgRequire = buildPgPoolConfig('postgresql://user:pass@ep-demo.aws.neon.tech/neondb?sslmode=require', {});
  assert.equal(cfgRequire.max, 10);
  assert.equal(new URL(cfgRequire.connectionString).searchParams.get('sslmode'), 'verify-full');
  assert.equal(cfgRequire.ssl, undefined);

  const cfgNoMode = buildPgPoolConfig('postgresql://user:pass@ep-demo.aws.neon.tech/neondb', {});
  assert.equal(cfgNoMode.ssl?.rejectUnauthorized, true);

  const cfgLocal = buildPgPoolConfig('postgresql://user:pass@localhost:5432/testdb', {});
  assert.equal(cfgLocal.ssl, undefined);

  const cfgOverride = buildPgPoolConfig('postgresql://user:pass@ep-demo.aws.neon.tech/neondb?sslmode=require', {
    PG_SSL_REJECT_UNAUTHORIZED: 'false'
  });
  assert.equal(cfgOverride.ssl?.rejectUnauthorized, false);
});
