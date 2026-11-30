import './setupTestEnv.js';

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRootDir = path.resolve(__dirname, '..');

function buildIsolatedSubprocessEnv(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const baseEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    PATHEXT: process.env.PATHEXT,
    ComSpec: process.env.ComSpec,
    // Todas las variables requeridas con valores ficticios explícitos (sin leer .env ni conectar DB)
    DATABASE_URL: 'postgresql://ficticio:ficticio@127.0.0.1:5432/ficticio_no_connect',
    DIRECT_URL: 'postgresql://ficticio:ficticio@127.0.0.1:5432/ficticio_no_connect',
    JWT_SECRET: 'ficticio_jwt_secret_solo_para_test_min_32_chars',
    REFRESH_SECRET: 'ficticio_refresh_secret_solo_para_test_min_32_chars',
    GOOGLE_CLIENT_ID: 'ficticio-google-client-id.apps.googleusercontent.com',
    VERIFICATION_CODE_PEPPER: 'ficticio_pepper_solo_para_test_min_16_chars',
    EMAIL_PROVIDER: 'brevo',
    BREVO_API_KEY: 'ficticio_brevo_key_test',
    R2_ACCOUNT_ID: 'ficticio_r2_account',
    R2_ACCESS_KEY_ID: 'ficticio_r2_access_key',
    R2_SECRET_ACCESS_KEY: 'ficticio_r2_secret_key',
    R2_BUCKET: 'ficticio-r2-bucket',
    NODE_ENV: 'production',
  };

  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete baseEnv[key];
    } else {
      baseEnv[key] = value;
    }
  }

  return baseEnv;
}

function runIsolatedTsxScript(
  scriptSource: string,
  envOverrides: Record<string, string | undefined>
): { status: number | null; stdout: string; stderr: string } {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-origin-test-'));
  const scriptPath = path.join(tempDir, 'probe.ts');
  const tsxCliPath = path.resolve(serverRootDir, 'node_modules/tsx/dist/cli.mjs');

  try {
    fs.writeFileSync(scriptPath, scriptSource, 'utf8');
    const result = spawnSync(process.execPath, [tsxCliPath, scriptPath], {
      cwd: tempDir,
      env: buildIsolatedSubprocessEnv(envOverrides),
      encoding: 'utf8',
    });
    return {
      status: result.status,
      stdout: result.stdout || '',
      stderr: result.stderr || '',
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function httpRequest(
  baseUrl: string,
  method: string,
  routePath: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const targetUrl = new URL(routePath, baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port,
        path: targetUrl.pathname + targetUrl.search,
        method,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  const { parseAllowedOrigins } = await import('../src/config/origins.js');
  const { createCsrfProtection } = await import('../src/middlewares/csrf.middleware.js');
  const { createApp } = await import('../src/app.js');
  const {
    buildAdminNewMaterialEmail,
    buildAdminBatchSummaryEmail,
    buildUploaderApprovedEmail,
    buildUploaderGroupedApprovedEmail,
    buildUploaderRejectedEmail,
    buildUploaderGroupedRejectedEmail,
  } = await import('../src/modules/library/library.mailer.js');

  console.log('======================================================================');
  console.log(' 🧪 TESTS MULTI-ORIGEN: PARSER, FAIL-FAST ENV, CORS, CSRF Y MAILER');
  console.log('======================================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, name: string, detail?: string) {
    if (condition) {
      console.log(`  ✅ ${name}`);
      passed++;
    } else {
      console.error(`  ❌ ${name}${detail ? ` -> ${detail}` : ''}`);
      failed++;
    }
  }

  function assertThrows(fn: () => unknown, name: string, expectedSubstr?: string) {
    try {
      fn();
      console.error(`  ❌ ${name} -> no lanzó error`);
      failed++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const matches = !expectedSubstr || msg.toLowerCase().includes(expectedSubstr.toLowerCase());
      if (matches) {
        console.log(`  ✅ ${name}`);
        passed++;
      } else {
        console.error(`  ❌ ${name} -> mensaje inesperado: "${msg}"`);
        failed++;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 1. parseAllowedOrigins (función pura)
  // ---------------------------------------------------------------------------
  console.log('📌 1. parseAllowedOrigins (función pura)');

  assert(
    JSON.stringify(parseAllowedOrigins('https://corre-ten.vercel.app')) ===
      JSON.stringify(['https://corre-ten.vercel.app']),
    'Acepta un solo origen válido'
  );

  assert(
    JSON.stringify(parseAllowedOrigins('https://stackapp.lat,https://corre-ten.vercel.app')) ===
      JSON.stringify(['https://stackapp.lat', 'https://corre-ten.vercel.app']),
    'Acepta varios orígenes separados por coma'
  );

  assert(
    JSON.stringify(
      parseAllowedOrigins('  https://stackapp.lat , , https://corre-ten.vercel.app  ')
    ) === JSON.stringify(['https://stackapp.lat', 'https://corre-ten.vercel.app']),
    'Hace trim de espacios y descarta segmentos vacíos entre comas'
  );

  assert(
    JSON.stringify(parseAllowedOrigins('https://stackapp.lat/, https://corre-ten.vercel.app/')) ===
      JSON.stringify(['https://stackapp.lat', 'https://corre-ten.vercel.app']),
    'Normaliza quitando la barra final'
  );

  assert(
    JSON.stringify(
      parseAllowedOrigins(
        'https://stackapp.lat, https://corre-ten.vercel.app, https://stackapp.lat/, HTTPS://CORRE-TEN.VERCEL.APP'
      )
    ) === JSON.stringify(['https://stackapp.lat', 'https://corre-ten.vercel.app']),
    'Deduplica entradas repetidas conservando el orden original'
  );

  assert(
    JSON.stringify(parseAllowedOrigins('http://stackapp.lat,https://stackapp.lat')) ===
      JSON.stringify(['http://stackapp.lat', 'https://stackapp.lat']),
    'Distingue http y https como orígenes diferentes'
  );

  assert(
    JSON.stringify(parseAllowedOrigins('HTTPS://STACKAPP.LAT/')) ===
      JSON.stringify(['https://stackapp.lat']),
    'Normaliza mayúsculas en el host manteniendo el esquema'
  );

  assert(
    JSON.stringify(parseAllowedOrigins('http://localhost:5173,http://localhost:4173')) ===
      JSON.stringify(['http://localhost:5173', 'http://localhost:4173']),
    'Preserva puertos distintos como orígenes independientes'
  );

  assertThrows(() => parseAllowedOrigins(''), 'Rechaza string vacío', 'vacío');
  assertThrows(() => parseAllowedOrigins('   , ,  '), 'Rechaza lista solo con espacios/comas', 'vacío');
  assertThrows(() => parseAllowedOrigins('not-a-url'), 'Rechaza URL inválida', 'inválida');
  assertThrows(
    () => parseAllowedOrigins('https://stackapp.lat,no-es-url'),
    'Rechaza lista mixta si una entrada es inválida',
    'inválida'
  );
  assertThrows(() => parseAllowedOrigins('ftp://stackapp.lat'), 'Rechaza protocolo ftp://', 'http');
  assertThrows(
    () => parseAllowedOrigins('javascript:alert(1)'),
    'Rechaza protocolo javascript:',
    'http'
  );
  assertThrows(
    () => parseAllowedOrigins('https://*.stackapp.lat'),
    'Rechaza comodines en subdominio',
    'comodines'
  );
  assertThrows(() => parseAllowedOrigins('*'), 'Rechaza comodín "*"', 'comodines');

  // ---------------------------------------------------------------------------
  // 2. Fail-fast de CLIENT_ORIGIN en env.ts (subproceso aislado sin .env ni DB)
  // ---------------------------------------------------------------------------
  console.log('\n📌 2. Fail-fast de CLIENT_ORIGIN en env.ts (subproceso aislado sin .env ni DB)');

  const envModuleUrl = pathToFileURL(path.resolve(serverRootDir, 'src/config/env.ts')).href;
  const probeEnvScript = `
    import { allowedClientOrigins, primaryClientOrigin } from ${JSON.stringify(envModuleUrl)};
    console.log(JSON.stringify({ allowedClientOrigins, primaryClientOrigin }));
  `;

  const prodInvalidRes = runIsolatedTsxScript(probeEnvScript, {
    NODE_ENV: 'production',
    CLIENT_ORIGIN: 'not-a-url',
  });
  assert(
    prodInvalidRes.status === 1 && prodInvalidRes.stderr.includes('CLIENT_ORIGIN'),
    'En production, CLIENT_ORIGIN inválido corta el arranque con exit code 1',
    `status=${prodInvalidRes.status}`
  );

  const prodEmptyRes = runIsolatedTsxScript(probeEnvScript, {
    NODE_ENV: 'production',
    CLIENT_ORIGIN: '',
  });
  assert(
    prodEmptyRes.status === 1 && prodEmptyRes.stderr.includes('CLIENT_ORIGIN'),
    'En production, CLIENT_ORIGIN vacío ("") corta el arranque con exit code 1',
    `status=${prodEmptyRes.status}`
  );

  const prodWildcardRes = runIsolatedTsxScript(probeEnvScript, {
    NODE_ENV: 'production',
    CLIENT_ORIGIN: 'https://*.stackapp.lat',
  });
  assert(
    prodWildcardRes.status === 1 && prodWildcardRes.stderr.includes('comodines'),
    'En production, CLIENT_ORIGIN con comodín corta el arranque con exit code 1',
    `status=${prodWildcardRes.status}`
  );

  // Rama de respaldo (!parsed.success en env.ts al omitir DATABASE_URL en development)
  const fallbackInvalidRes = runIsolatedTsxScript(probeEnvScript, {
    NODE_ENV: 'development',
    DATABASE_URL: undefined,
    CLIENT_ORIGIN: 'ftp://bad.example',
  });
  assert(
    fallbackInvalidRes.status !== 0 && fallbackInvalidRes.stderr.includes('CLIENT_ORIGIN'),
    'En rama de respaldo de env.ts, CLIENT_ORIGIN inválido falla rápido al arrancar',
    `status=${fallbackInvalidRes.status}`
  );

  const fallbackEmptyRes = runIsolatedTsxScript(probeEnvScript, {
    NODE_ENV: 'development',
    DATABASE_URL: undefined,
    CLIENT_ORIGIN: '',
  });
  assert(
    fallbackEmptyRes.status !== 0 && fallbackEmptyRes.stderr.includes('CLIENT_ORIGIN'),
    'En rama de respaldo de env.ts, CLIENT_ORIGIN="" falla rápido sin ocultarse con default',
    `status=${fallbackEmptyRes.status}`
  );

  const prodValidMultiRes = runIsolatedTsxScript(probeEnvScript, {
    NODE_ENV: 'production',
    CLIENT_ORIGIN: 'https://stackapp.lat/, https://corre-ten.vercel.app',
  });
  const parsedMultiOut = prodValidMultiRes.status === 0 ? JSON.parse(prodValidMultiRes.stdout.trim()) : null;
  assert(
    prodValidMultiRes.status === 0 &&
      JSON.stringify(parsedMultiOut?.allowedClientOrigins) ===
        JSON.stringify(['https://stackapp.lat', 'https://corre-ten.vercel.app']) &&
      parsedMultiOut?.primaryClientOrigin === 'https://stackapp.lat',
    'En production, CLIENT_ORIGIN multi-origen válido arranca con exit 0 y expone lista y primario normalizados'
  );

  const prodValidSingleRes = runIsolatedTsxScript(probeEnvScript, {
    NODE_ENV: 'production',
    CLIENT_ORIGIN: 'https://corre-ten.vercel.app',
  });
  const parsedSingleOut =
    prodValidSingleRes.status === 0 ? JSON.parse(prodValidSingleRes.stdout.trim()) : null;
  assert(
    prodValidSingleRes.status === 0 &&
      JSON.stringify(parsedSingleOut?.allowedClientOrigins) ===
        JSON.stringify(['https://corre-ten.vercel.app']) &&
      parsedSingleOut?.primaryClientOrigin === 'https://corre-ten.vercel.app',
    'En production, un solo CLIENT_ORIGIN válido arranca con exit 0 y comportamiento equivalente'
  );

  // ---------------------------------------------------------------------------
  // 3. CSRF en modo production (multi-origen y single-origin)
  // ---------------------------------------------------------------------------
  console.log('\n📌 3. Middleware CSRF en modo production');

  const csrfApp = express();
  const multiCsrf = createCsrfProtection({
    allowedOrigins: ['https://stackapp.lat', 'https://corre-ten.vercel.app'],
    nodeEnv: 'production',
  });
  const singleCsrf = createCsrfProtection({
    allowedOrigins: ['https://corre-ten.vercel.app'],
    nodeEnv: 'production',
  });

  csrfApp.post('/multi', multiCsrf, (_req, res) => res.json({ ok: true }));
  csrfApp.get('/multi', multiCsrf, (_req, res) => res.json({ ok: true }));
  csrfApp.post('/single', singleCsrf, (_req, res) => res.json({ ok: true }));
  csrfApp.get('/single', singleCsrf, (_req, res) => res.json({ ok: true }));

  const csrfServer = http.createServer(csrfApp);
  await new Promise<void>((resolve) => csrfServer.listen(0, '127.0.0.1', resolve));
  const csrfPort = (csrfServer.address() as { port: number }).port;
  const csrfBaseUrl = `http://127.0.0.1:${csrfPort}`;

  try {
    const r1 = await httpRequest(csrfBaseUrl, 'POST', '/multi', {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: 'https://stackapp.lat',
    });
    assert(r1.status === 200, 'CSRF multi-origen acepta el primer origen (https://stackapp.lat)');

    const r2 = await httpRequest(csrfBaseUrl, 'POST', '/multi', {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: 'https://corre-ten.vercel.app',
    });
    assert(
      r2.status === 200,
      'CSRF multi-origen acepta el segundo origen (https://corre-ten.vercel.app)'
    );

    const rUnlisted = await httpRequest(csrfBaseUrl, 'POST', '/multi', {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: 'https://otro.com',
    });
    assert(
      rUnlisted.status === 403 && rUnlisted.body.includes('origen no permitido'),
      'CSRF rechaza origen no listado con 403'
    );

    const rHttp = await httpRequest(csrfBaseUrl, 'POST', '/multi', {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: 'http://stackapp.lat',
    });
    assert(rHttp.status === 403, 'CSRF rechaza http://stackapp.lat cuando solo se lista https://');

    const rWww = await httpRequest(csrfBaseUrl, 'POST', '/multi', {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: 'https://www.stackapp.lat',
    });
    assert(rWww.status === 403, 'CSRF rechaza www cuando solo está listado el apex');

    const rSuffix = await httpRequest(csrfBaseUrl, 'POST', '/multi', {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: 'https://stackapp.lat.evil.com',
    });
    assert(rSuffix.status === 403, 'CSRF rechaza https://stackapp.lat.evil.com (sin match por sufijo)');

    const rNullOrigin = await httpRequest(csrfBaseUrl, 'POST', '/multi', {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: 'null',
    });
    assert(
      rNullOrigin.status === 403 && rNullOrigin.body.includes('origen inválido'),
      'CSRF rechaza Origin "null" con 403'
    );

    // Comportamiento fijado de Origin vacío (""): cae a Referer o no evalúa si no hay ninguno
    const rEmptyNoRef = await httpRequest(csrfBaseUrl, 'POST', '/multi', {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: '',
    });
    assert(
      rEmptyNoRef.status === 200,
      'CSRF mantiene comportamiento actual: Origin "" sin Referer no evalúa origen (200)'
    );

    const rEmptyBadRef = await httpRequest(csrfBaseUrl, 'POST', '/multi', {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: '',
      Referer: 'https://evil.com/path',
    });
    assert(
      rEmptyBadRef.status === 403,
      'CSRF mantiene comportamiento actual: Origin "" cae a Referer y rechaza Referer no listado (403)'
    );

    const rEmptyGoodRef = await httpRequest(csrfBaseUrl, 'POST', '/multi', {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: '',
      Referer: 'https://stackapp.lat/app',
    });
    assert(
      rEmptyGoodRef.status === 200,
      'CSRF mantiene comportamiento actual: Origin "" cae a Referer y acepta Referer permitido (200)'
    );

    // Fallback a Referer sin Origin
    const rRefGood = await httpRequest(csrfBaseUrl, 'POST', '/multi', {
      'X-Requested-With': 'XMLHttpRequest',
      Referer: 'https://corre-ten.vercel.app/#library',
    });
    assert(rRefGood.status === 200, 'CSRF fallback a Referer acepta origen permitido');

    const rRefBad = await httpRequest(csrfBaseUrl, 'POST', '/multi', {
      'X-Requested-With': 'XMLHttpRequest',
      Referer: 'https://evil.com/x',
    });
    assert(rRefBad.status === 403, 'CSRF fallback a Referer rechaza origen no permitido');

    // Paridad single-origin
    const rSingleOk = await httpRequest(csrfBaseUrl, 'POST', '/single', {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: 'https://corre-ten.vercel.app',
    });
    const rSingleOther = await httpRequest(csrfBaseUrl, 'POST', '/single', {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: 'https://stackapp.lat',
    });
    const rSingleGet = await httpRequest(csrfBaseUrl, 'GET', '/single');
    assert(
      rSingleOk.status === 200 && rSingleOther.status === 403 && rSingleGet.status === 200,
      'CSRF con un solo origen mantiene comportamiento idéntico al previo'
    );
  } finally {
    await new Promise<void>((resolve) => csrfServer.close(() => resolve()));
  }

  // ---------------------------------------------------------------------------
  // 4. CORS en modo production (multi-origen y single-origin)
  // ---------------------------------------------------------------------------
  console.log('\n📌 4. CORS en createApp (modo production)');

  const multiCorsApp = createApp({
    allowedOrigins: ['https://stackapp.lat', 'https://corre-ten.vercel.app'],
    nodeEnv: 'production',
  });
  const singleCorsApp = createApp({
    allowedOrigins: ['https://corre-ten.vercel.app'],
    nodeEnv: 'production',
  });

  const multiCorsServer = http.createServer(multiCorsApp);
  const singleCorsServer = http.createServer(singleCorsApp);
  await new Promise<void>((resolve) => multiCorsServer.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => singleCorsServer.listen(0, '127.0.0.1', resolve));

  const multiCorsBase = `http://127.0.0.1:${(multiCorsServer.address() as { port: number }).port}`;
  const singleCorsBase = `http://127.0.0.1:${(singleCorsServer.address() as { port: number }).port}`;

  try {
    const c1 = await httpRequest(multiCorsBase, 'GET', '/api/health', {
      Origin: 'https://stackapp.lat',
    });
    assert(
      c1.status === 200 &&
        c1.headers['access-control-allow-origin'] === 'https://stackapp.lat' &&
        c1.headers['access-control-allow-credentials'] === 'true',
      'CORS multi-origen devuelve exactamente Origin 1 (no "*") y credentials=true'
    );

    const c2 = await httpRequest(multiCorsBase, 'GET', '/api/health', {
      Origin: 'https://corre-ten.vercel.app',
    });
    assert(
      c2.status === 200 &&
        c2.headers['access-control-allow-origin'] === 'https://corre-ten.vercel.app' &&
        c2.headers['access-control-allow-credentials'] === 'true',
      'CORS multi-origen devuelve exactamente Origin 2 (no "*") y credentials=true'
    );

    const cOpt = await httpRequest(multiCorsBase, 'OPTIONS', '/api/health', {
      Origin: 'https://stackapp.lat',
      'Access-Control-Request-Method': 'POST',
    });
    assert(
      cOpt.status === 204 &&
        cOpt.headers['access-control-allow-origin'] === 'https://stackapp.lat' &&
        cOpt.headers['access-control-allow-credentials'] === 'true',
      'CORS preflight OPTIONS devuelve Origin exacto y credentials=true'
    );

    for (const [label, badOrigin] of [
      ['origen no listado', 'https://evil.com'],
      ['http en vez de https', 'http://stackapp.lat'],
      ['www vs apex', 'https://www.stackapp.lat'],
      ['sufijo malicioso', 'https://stackapp.lat.evil.com'],
      ['Origin "null"', 'null'],
    ] as const) {
      const cBad = await httpRequest(multiCorsBase, 'GET', '/api/health', {
        Origin: badOrigin,
      });
      assert(
        cBad.status === 500 && !cBad.headers['access-control-allow-origin'],
        `CORS rechaza ${label} (${badOrigin}) sin Access-Control-Allow-Origin`
      );
    }

    const cNoOrigin = await httpRequest(multiCorsBase, 'GET', '/api/health');
    const cEmptyOrigin = await httpRequest(multiCorsBase, 'GET', '/api/health', { Origin: '' });
    assert(
      cNoOrigin.status === 200 &&
        !cNoOrigin.headers['access-control-allow-origin'] &&
        cEmptyOrigin.status === 200 &&
        !cEmptyOrigin.headers['access-control-allow-origin'],
      'CORS mantiene permiso para requests sin Origin o con Origin vacío'
    );

    // Paridad single-origin
    const csOk = await httpRequest(singleCorsBase, 'GET', '/api/health', {
      Origin: 'https://corre-ten.vercel.app',
    });
    const csBad = await httpRequest(singleCorsBase, 'GET', '/api/health', {
      Origin: 'https://stackapp.lat',
    });
    assert(
      csOk.status === 200 &&
        csOk.headers['access-control-allow-origin'] === 'https://corre-ten.vercel.app' &&
        csOk.headers['access-control-allow-credentials'] === 'true' &&
        csBad.status === 500 &&
        !csBad.headers['access-control-allow-origin'],
      'CORS con un solo origen mantiene comportamiento idéntico al previo'
    );
  } finally {
    await new Promise<void>((resolve) => multiCorsServer.close(() => resolve()));
    await new Promise<void>((resolve) => singleCorsServer.close(() => resolve()));
  }

  // ---------------------------------------------------------------------------
  // 5. Links en los 6 templates de library.mailer.ts
  // ---------------------------------------------------------------------------
  console.log('\n📌 5. Links en las 6 plantillas de library.mailer.ts');

  const mailerModuleUrl = pathToFileURL(
    path.resolve(serverRootDir, 'src/modules/library/library.mailer.ts')
  ).href;

  const probeMailerScript = `
    import {
      buildAdminNewMaterialEmail,
      buildAdminBatchSummaryEmail,
      buildUploaderApprovedEmail,
      buildUploaderGroupedApprovedEmail,
      buildUploaderRejectedEmail,
      buildUploaderGroupedRejectedEmail,
    } from ${JSON.stringify(mailerModuleUrl)};

    const now = new Date('2026-11-30T12:00:00.000Z');
    const item1 = {
      id: 'f1',
      title: 'Parcial 1',
      subjectName: 'Algoritmos',
      kind: 'parcial',
      sizeBytes: 2048,
      mimeType: 'application/pdf',
      createdAt: now,
    };
    const item2 = {
      id: 'f2',
      title: 'Parcial 2',
      subjectName: 'Sistemas Operativos',
      kind: 'parcial',
      sizeBytes: 4096,
      mimeType: 'application/pdf',
      createdAt: now,
    };

    const emails = {
      adminSingle: buildAdminNewMaterialEmail(item1),
      adminBatch: buildAdminBatchSummaryEmail([item1, item2]),
      approvedSingle: buildUploaderApprovedEmail({ title: 'Parcial 1', subjectName: 'Algoritmos' }),
      approvedGrouped: buildUploaderGroupedApprovedEmail([
        { title: 'Parcial 1', subjectName: 'Algoritmos' },
        { title: 'Parcial 2', subjectName: 'Sistemas Operativos' },
      ]),
      rejectedSingle: buildUploaderRejectedEmail({
        title: 'Parcial 1',
        subjectName: 'Algoritmos',
        rejectionReason: 'Ilegible',
      }),
      rejectedGrouped: buildUploaderGroupedRejectedEmail([
        { title: 'Parcial 1', subjectName: 'Algoritmos', rejectionReason: 'Ilegible' },
        { title: 'Parcial 2', subjectName: 'Sistemas Operativos', rejectionReason: 'Incompleto' },
      ]),
    };

    console.log(JSON.stringify(emails));
  `;

  const mailerMultiRes = runIsolatedTsxScript(probeMailerScript, {
    NODE_ENV: 'test',
    CLIENT_ORIGIN: 'https://stackapp.lat/, https://corre-ten.vercel.app',
  });
  const multiEmails = mailerMultiRes.status === 0 ? JSON.parse(mailerMultiRes.stdout.trim()) : null;

  const expectedMultiUrls: Record<string, string> = {
    adminSingle: 'https://stackapp.lat/#admin',
    adminBatch: 'https://stackapp.lat/#admin',
    approvedSingle: 'https://stackapp.lat/#library',
    approvedGrouped: 'https://stackapp.lat/#library',
    rejectedSingle: 'https://stackapp.lat/#library/my-uploads',
    rejectedGrouped: 'https://stackapp.lat/#library/my-uploads',
  };

  for (const [key, expectedUrl] of Object.entries(expectedMultiUrls)) {
    const mail = multiEmails?.[key];
    const ok =
      mailerMultiRes.status === 0 &&
      Boolean(mail) &&
      mail.text.includes(expectedUrl) &&
      mail.html.includes(expectedUrl) &&
      !mail.text.includes('corre-ten.vercel.app') &&
      !mail.html.includes('corre-ten.vercel.app') &&
      !mail.text.includes('//#') &&
      !mail.html.includes('//#') &&
      !mail.text.includes(',https://') &&
      !mail.html.includes(',https://');
    assert(
      ok,
      `Template ${key} con CLIENT_ORIGIN multi-origen usa ${expectedUrl} sin comas ni "//#"`
    );
  }

  const mailerSingleRes = runIsolatedTsxScript(probeMailerScript, {
    NODE_ENV: 'test',
    CLIENT_ORIGIN: 'https://corre-ten.vercel.app',
  });
  const singleEmails = mailerSingleRes.status === 0 ? JSON.parse(mailerSingleRes.stdout.trim()) : null;

  const now = new Date('2026-11-30T12:00:00.000Z');
  const directItem1 = {
    id: 'f1',
    title: 'Parcial 1',
    subjectName: 'Algoritmos',
    kind: 'parcial',
    sizeBytes: 2048,
    mimeType: 'application/pdf',
    createdAt: now,
  };
  const directItem2 = {
    id: 'f2',
    title: 'Parcial 2',
    subjectName: 'Sistemas Operativos',
    kind: 'parcial',
    sizeBytes: 4096,
    mimeType: 'application/pdf',
    createdAt: now,
  };
  const legacySingleExpected: Record<string, { text: string; html: string; url: string }> = {
    adminSingle: {
      ...buildAdminNewMaterialEmail(directItem1, 'https://corre-ten.vercel.app'),
      url: 'https://corre-ten.vercel.app/#admin',
    },
    adminBatch: {
      ...buildAdminBatchSummaryEmail([directItem1, directItem2], 'https://corre-ten.vercel.app'),
      url: 'https://corre-ten.vercel.app/#admin',
    },
    approvedSingle: {
      ...buildUploaderApprovedEmail(
        { title: 'Parcial 1', subjectName: 'Algoritmos' },
        'https://corre-ten.vercel.app'
      ),
      url: 'https://corre-ten.vercel.app/#library',
    },
    approvedGrouped: {
      ...buildUploaderGroupedApprovedEmail(
        [
          { title: 'Parcial 1', subjectName: 'Algoritmos' },
          { title: 'Parcial 2', subjectName: 'Sistemas Operativos' },
        ],
        'https://corre-ten.vercel.app'
      ),
      url: 'https://corre-ten.vercel.app/#library',
    },
    rejectedSingle: {
      ...buildUploaderRejectedEmail(
        { title: 'Parcial 1', subjectName: 'Algoritmos', rejectionReason: 'Ilegible' },
        'https://corre-ten.vercel.app'
      ),
      url: 'https://corre-ten.vercel.app/#library/my-uploads',
    },
    rejectedGrouped: {
      ...buildUploaderGroupedRejectedEmail(
        [
          { title: 'Parcial 1', subjectName: 'Algoritmos', rejectionReason: 'Ilegible' },
          { title: 'Parcial 2', subjectName: 'Sistemas Operativos', rejectionReason: 'Incompleto' },
        ],
        'https://corre-ten.vercel.app'
      ),
      url: 'https://corre-ten.vercel.app/#library/my-uploads',
    },
  };

  for (const [key, expected] of Object.entries(legacySingleExpected)) {
    const mail = singleEmails?.[key];
    const ok =
      mailerSingleRes.status === 0 &&
      Boolean(mail) &&
      mail.text.includes(expected.url) &&
      mail.html.includes(expected.url) &&
      mail.text === expected.text &&
      mail.html === expected.html;
    assert(
      ok,
      `Template ${key} con un solo CLIENT_ORIGIN es idéntico al actual (${expected.url})`
    );
  }

  // ---------------------------------------------------------------------------
  // 6. Configuración por defecto en producción (createApp() y csrfProtection sin opciones)
  // ---------------------------------------------------------------------------
  console.log('\n📌 6. Configuración por defecto en producción (createApp() y csrfProtection sin opciones)');

  const csrfModuleUrl = pathToFileURL(
    path.resolve(serverRootDir, 'src/middlewares/csrf.middleware.ts')
  ).href;
  const appModuleUrl = pathToFileURL(path.resolve(serverRootDir, 'src/app.ts')).href;

  const probeDefaultProdScript = `
    import http from 'node:http';
    import { allowedClientOrigins, primaryClientOrigin } from ${JSON.stringify(envModuleUrl)};
    import { csrfProtection } from ${JSON.stringify(csrfModuleUrl)};
    import { createApp } from ${JSON.stringify(appModuleUrl)};

    function invokeDefaultCsrf(originHeader: string) {
      let nextCalled = false;
      let statusCode = 200;
      let body: unknown = null;

      const req = {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          origin: originHeader,
        },
      } as any;

      const res = {
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(payload: unknown) {
          body = payload;
          return this;
        },
      } as any;

      csrfProtection(req, res, () => {
        nextCalled = true;
      });

      return { nextCalled, statusCode, body };
    }

    async function httpGetHealth(baseUrl: string, originHeader: string) {
      const targetUrl = new URL('/api/health', baseUrl);
      return new Promise<{
        status: number;
        allowOrigin: string | undefined;
        allowCredentials: string | undefined;
      }>((resolve, reject) => {
        const req = http.request(
          {
            hostname: targetUrl.hostname,
            port: targetUrl.port,
            path: targetUrl.pathname,
            method: 'GET',
            headers: { Origin: originHeader },
          },
          (res) => {
            res.resume();
            res.on('end', () => {
              resolve({
                status: res.statusCode ?? 0,
                allowOrigin: res.headers['access-control-allow-origin'] as string | undefined,
                allowCredentials: res.headers['access-control-allow-credentials'] as string | undefined,
              });
            });
          }
        );
        req.on('error', reject);
        req.end();
      });
    }

    async function run() {
      const app = createApp();
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;
      const baseUrl = \`http://127.0.0.1:\${port}\`;

      try {
        const csrfA = invokeDefaultCsrf('https://a.example');
        const csrfB = invokeDefaultCsrf('https://b.example');
        const csrfEvil = invokeDefaultCsrf('https://evil.example');
        const csrfNull = invokeDefaultCsrf('null');

        const corsA = await httpGetHealth(baseUrl, 'https://a.example');
        const corsB = await httpGetHealth(baseUrl, 'https://b.example');
        const corsEvil = await httpGetHealth(baseUrl, 'https://evil.example');

        console.log(
          JSON.stringify({
            allowedClientOrigins,
            primaryClientOrigin,
            csrf: { a: csrfA, b: csrfB, evil: csrfEvil, nullOrigin: csrfNull },
            cors: { a: corsA, b: corsB, evil: corsEvil },
          })
        );
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }

    run().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  `;

  const defaultMultiRes = runIsolatedTsxScript(probeDefaultProdScript, {
    NODE_ENV: 'production',
    CLIENT_ORIGIN: 'https://a.example,https://b.example',
  });
  const defaultMultiOut =
    defaultMultiRes.status === 0 ? JSON.parse(defaultMultiRes.stdout.trim()) : null;

  assert(
    defaultMultiRes.status === 0 &&
      JSON.stringify(defaultMultiOut?.allowedClientOrigins) ===
        JSON.stringify(['https://a.example', 'https://b.example']) &&
      defaultMultiOut?.primaryClientOrigin === 'https://a.example',
    'Default production (multi-origen): allowedClientOrigins y primaryClientOrigin leen ambos orígenes en orden'
  );

  assert(
    defaultMultiOut?.csrf?.a?.nextCalled === true && defaultMultiOut?.csrf?.a?.statusCode === 200,
    'Default production (multi-origen): csrfProtection sin opciones acepta https://a.example (next())'
  );

  assert(
    defaultMultiOut?.csrf?.b?.nextCalled === true && defaultMultiOut?.csrf?.b?.statusCode === 200,
    'Default production (multi-origen): csrfProtection sin opciones acepta https://b.example (next())'
  );

  assert(
    defaultMultiOut?.csrf?.evil?.nextCalled === false &&
      defaultMultiOut?.csrf?.evil?.statusCode === 403,
    'Default production (multi-origen): csrfProtection sin opciones rechaza https://evil.example (403)'
  );

  assert(
    defaultMultiOut?.csrf?.nullOrigin?.nextCalled === false &&
      defaultMultiOut?.csrf?.nullOrigin?.statusCode === 403,
    'Default production (multi-origen): csrfProtection sin opciones rechaza Origin "null" (403)'
  );

  assert(
    defaultMultiOut?.cors?.b?.status === 200 &&
      defaultMultiOut?.cors?.b?.allowOrigin === 'https://b.example' &&
      defaultMultiOut?.cors?.b?.allowCredentials === 'true',
    'Default production (multi-origen): createApp() sin opciones acepta https://b.example con Origin exacto y credentials=true'
  );

  assert(
    defaultMultiOut?.cors?.evil?.status === 500 && !defaultMultiOut?.cors?.evil?.allowOrigin,
    'Default production (multi-origen): createApp() sin opciones rechaza https://evil.example sin Access-Control-Allow-Origin'
  );

  const defaultSingleRes = runIsolatedTsxScript(probeDefaultProdScript, {
    NODE_ENV: 'production',
    CLIENT_ORIGIN: 'https://a.example',
  });
  const defaultSingleOut =
    defaultSingleRes.status === 0 ? JSON.parse(defaultSingleRes.stdout.trim()) : null;

  assert(
    defaultSingleRes.status === 0 &&
      JSON.stringify(defaultSingleOut?.allowedClientOrigins) ===
        JSON.stringify(['https://a.example']) &&
      defaultSingleOut?.primaryClientOrigin === 'https://a.example',
    'Default production (un solo origen): allowedClientOrigins y primaryClientOrigin leen solo https://a.example'
  );

  assert(
    defaultSingleOut?.csrf?.a?.nextCalled === true &&
      defaultSingleOut?.csrf?.b?.nextCalled === false &&
      defaultSingleOut?.csrf?.b?.statusCode === 403,
    'Default production (un solo origen): csrfProtection sin opciones acepta https://a.example y rechaza https://b.example (403)'
  );

  assert(
    defaultSingleOut?.cors?.a?.status === 200 &&
      defaultSingleOut?.cors?.a?.allowOrigin === 'https://a.example' &&
      defaultSingleOut?.cors?.a?.allowCredentials === 'true' &&
      defaultSingleOut?.cors?.b?.status === 500 &&
      !defaultSingleOut?.cors?.b?.allowOrigin,
    'Default production (un solo origen): createApp() sin opciones acepta https://a.example y rechaza https://b.example'
  );

  console.log('\n======================================================================');
  console.log(` 📊 RESULTADO TESTS CLIENT ORIGINS (MULTI-ORIGEN): ${passed} pasaron, ${failed} fallaron`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('❌ Error inesperado en clientOrigins.test.ts:', err);
  process.exit(1);
});
