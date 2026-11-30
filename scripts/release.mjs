import { readFile, writeFile, mkdir, readdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { loadEnv } from '../frontend/node_modules/vite/dist/node/index.js';
import { validateWebEnvironment, hostingHeaders, environmentFor } from '../frontend/src/config/environments.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = value => createHash('sha256').update(value).digest('hex');
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const json = async path => JSON.parse(await readFile(resolve(root, path), 'utf8'));
const predeploy = (action, name, filename, scope) =>
  [`node scripts/release.mjs ${action} --env ${name} --config ${filename}${scope ? ' --scope ' + scope : ''}`];
const firebaseCli = 'node_modules/firebase-tools/lib/bin/firebase.js';
const ciRepository = 'saintdeyb321/Mig';
const ciRunUrl = id => `https://github.com/${ciRepository}/actions/runs/${id}`;
export function sourceFileHash(bytes) {
  // CI uses LF on Linux; a clean Windows checkout commonly uses CRLF.
  const value = bytes.toString('utf8');
  return sha(!bytes.includes(0) && Buffer.from(value).equals(bytes) ? value.replaceAll('\r\n', '\n') : bytes);
}
export async function sourceFingerprint() {
  const files = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean).sort();
  const hashes = await Promise.all(files.map(async path => {
    try { return path + ':' + sourceFileHash(await readFile(resolve(root, path))); } catch (error) { if (error.code === 'ENOENT') return path + ':deleted'; throw error; }
  }));
  return sha(hashes.join('\n'));
}
async function buildFingerprint() {
  const walk = async path => (await Promise.all((await readdir(resolve(root, 'frontend/dist', path), { withFileTypes: true })).map(async entry => {
    const child = path ? path + '/' + entry.name : entry.name;
    if (entry.isDirectory()) return walk(child);
    if (!entry.isFile()) throw new Error('Build contiene un recurso que no es un archivo regular.');
    return child + ':' + sha(await readFile(resolve(root, 'frontend/dist', child)));
  }))).flat();
  return sha((await walk('')).sort().join('\n'));
}
export function releaseConfig(base, profile, appCheck = false) {
  const result = { firestore: { database: '(default)', rules: base.firestore.rules, indexes: base.firestore.indexes },
    hosting: { public: base.hosting.public, ignore: base.hosting.ignore, rewrites: [{ source: '**', destination: '/index.html' }] } };
  if (profile.emulator) result.emulators = { auth: { host: '127.0.0.1', port: 9099 }, firestore: { host: '127.0.0.1', port: 8080 }, ui: { enabled: false }, singleProjectMode: true };
  for (const resource of ['firestore', 'hosting']) result[resource].predeploy = predeploy('guard', profile.name, `firebase.${profile.name}.generated.json`, resource);
  result.hosting.site = profile.emulator ? profile.projectId : profile.hostingSite;
  result.hosting.headers = [{ source: '**', headers: hostingHeaders(profile, { appCheck }) }];
  return result;
}
export function assertSparkConfig(config, profile) {
  if (Object.keys(config).some(key => !['firestore', 'hosting', ...(profile.emulator ? ['emulators'] : [])].includes(key))) throw new Error('El release Spark solo admite Hosting y Firestore.');
  if (config.firestore.database !== '(default)' || config.firestore.rules !== 'firestore.rules' || config.firestore.indexes !== 'firestore.indexes.json'
    || config.hosting.site !== (profile.emulator ? 'demo-migapos' : 'migapos-peru') || profile.projectId !== (profile.emulator ? 'demo-migapos' : 'migapos')) throw new Error('Destino o archivos de publicación incorrectos.');
  if (config.hosting.public !== 'frontend/dist' || config.hosting.target || JSON.stringify(config.hosting.rewrites) !== JSON.stringify([{ source: '**', destination: '/index.html' }])
    || Object.keys(config.firestore).some(key => !['database', 'rules', 'indexes', 'predeploy'].includes(key))
    || Object.keys(config.hosting).some(key => !['public', 'ignore', 'rewrites', 'site', 'headers', 'predeploy'].includes(key))) throw new Error('Recursos o rutas fuera del release estático Spark.');
  if (!profile.emulator && /127\.0\.0\.1|localhost|cloudfunctions\.net|firebasestorage|storage\.googleapis/.test(JSON.stringify(config))) throw new Error('El release contiene endpoints ajenos a Spark producción.');
  for (const resource of ['firestore', 'hosting']) if (JSON.stringify(config[resource].predeploy) !== JSON.stringify(predeploy('guard', profile.name, `firebase.${profile.name}.generated.json`, resource))) throw new Error('Falta la guarda de publicación Spark.');
  if (JSON.stringify(config.hosting.headers) !== JSON.stringify([{ source: '**', headers: hostingHeaders(profile, { appCheck: JSON.stringify(config.hosting.headers).includes('recaptcha') }) }])) throw new Error('CSP/headers de release inesperados.');
}
async function archivePolicy(profile, commit) {
  const rules = await readFile(resolve(root, 'firestore.rules')), indexes = await readFile(resolve(root, 'firestore.indexes.json'));
  const archive = `.release/policy/${profile.projectId}/${commit}`;
  await mkdir(resolve(root, archive), { recursive: true });
  const manifest = { source: 'repository-build', publicationVerified: false, commit, projectId: profile.projectId, database: '(default)', rulesHash: sha(rules), indexesHash: sha(indexes), policyHash: sha(Buffer.concat([rules, indexes])) };
  await writeFile(resolve(root, archive, 'firestore.rules'), rules);
  await writeFile(resolve(root, archive, 'firestore.indexes.json'), indexes);
  await writeFile(resolve(root, archive, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}
async function readPolicy(commit, profile) {
  if (!/^[a-f0-9]{40}$/.test(commit || '')) throw new Error('Selecciona el SHA completo de una política archivada, sin rutas externas.');
  const archive = `.release/policy/${profile.projectId}/${commit}`, manifest = await json(`${archive}/manifest.json`);
  const rules = await readFile(resolve(root, archive, 'firestore.rules')), indexes = await readFile(resolve(root, archive, 'firestore.indexes.json'));
  if (manifest.commit !== commit || manifest.projectId !== profile.projectId || manifest.database !== '(default)' || manifest.rulesHash !== sha(rules)
    || manifest.indexesHash !== sha(indexes) || manifest.policyHash !== sha(Buffer.concat([rules, indexes]))) throw new Error('Archivo de política alterado o de otro proyecto.');
  return { ...manifest, rules: `${archive}/firestore.rules` };
}
export function publishedRulesRecord(rules, { version, reviewer, confirmation }) {
  if (confirmation !== 'migapos/(default)' || !version?.trim() || !reviewer?.trim()
    || !/service\s+cloud\.firestore/.test(rules.toString('utf8'))) throw new Error('Requiere copia de Rules publicadas en Console, versión/fecha, revisor y --confirm-console "migapos/(default)".');
  return { source: 'firebase-console-manual', publicationVerified: 'manual', projectId: 'migapos', database: '(default)',
    publishedVersion: version.trim(), reviewedBy: reviewer.trim(), capturedAt: new Date().toISOString(), rulesHash: sha(rules), policyHash: sha(rules) };
}
async function readPublishedPolicy(id, profile) {
  if (profile.projectId !== 'migapos' || !/^[a-f0-9]{64}$/.test(id || '')) throw new Error('Selecciona el SHA-256 de una copia publicada registrada; un commit Git no demuestra el estado de Firebase.');
  const archive = `.release/published-policy/migapos/${id}`, manifest = await json(`${archive}/manifest.json`);
  const rules = await readFile(resolve(root, archive, 'firestore.rules'));
  if (manifest.source !== 'firebase-console-manual' || manifest.publicationVerified !== 'manual' || manifest.projectId !== profile.projectId
    || manifest.database !== '(default)' || !manifest.publishedVersion || !manifest.reviewedBy || !manifest.capturedAt
    || manifest.rulesHash !== id || manifest.policyHash !== id || sha(rules) !== id) throw new Error('Copia publicada alterada o sin procedencia/revisión manual declarada.');
  return { ...manifest, rules: `${archive}/firestore.rules` };
}
export function assertIndexReview(profile, indexesHash, acknowledgement) {
  if (acknowledgement !== `${profile.projectId}/(default)/${indexesHash}`) throw new Error('Falta revisión del conjunto de índices activo: conserva los existentes y reconoce MIGAPOS_REVIEWED_INDEXES con el hash actual.');
}
export function assertReleaseGuard({ profile, project, acknowledgement, receipt, fingerprint, commit, configHash, publicEnvHash, artifactHash, ci }) {
  if (profile.emulator || project !== profile.projectId) throw new Error('Proyecto de despliegue incorrecto o demo.');
  if (acknowledgement !== `${profile.projectId}/${profile.hostingSite}`) throw new Error('Falta confirmación explícita proyecto/site para release.');
  if (receipt.projectId !== project || receipt.site !== profile.hostingSite || receipt.environment !== profile.name
    || receipt.fingerprint !== fingerprint || receipt.commit !== commit || receipt.configHash !== configHash
    || receipt.publicEnvHash !== publicEnvHash || receipt.artifactHash !== artifactHash) throw new Error('Build/configuración de release desactualizados o de otro entorno.');
  assertCiEvidence(ci, commit, fingerprint);
}
function assertCiEvidence(ci, commit, fingerprint, run) {
  if (ci?.commit !== commit || ci?.fingerprint !== fingerprint || ci?.result !== 'passed'
    || !/^https:\/\/github\.com\/saintdeyb321\/Mig\/actions\/runs\/\d+$/.test(ci?.run || '')
    || (run && ci.run !== run)) throw new Error('El artefacto CI no acredita el commit, la huella del código o la ejecución esperada.');
}
function runGh(args) {
  const parameters = [...args, '--repo', `github.com/${ciRepository}`];
  const options = {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 60000,
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
  };
  let result = spawnSync('gh', parameters, options);
  if (result.error?.code === 'ENOENT' && process.platform === 'win32' && process.env.ProgramFiles) {
    result = spawnSync(resolve(process.env.ProgramFiles, 'GitHub CLI', 'gh.exe'), parameters, options);
  }
  if (result.error?.code === 'ENOENT') throw new Error('No se encontró GitHub CLI. Comprueba que gh esté instalado y en PATH.');
  if (result.error) throw new Error(`No se pudo ejecutar gh: ${result.error.code || result.error.message}.`);
  if (result.status !== 0) throw new Error(`gh ${args[0]} ${args[1]} falló: ${result.stderr.trim() || 'comprueba gh auth status y el acceso al repositorio'}.`);
  return result.stdout;
}
export async function ensureHostingCi({ commit, fingerprint, releaseDir = resolve(root, '.release'), gh = runGh }) {
  const runs = JSON.parse(gh(['run', 'list', '--workflow', 'verify.yml', '--commit', commit, '--limit', '1',
    '--json', 'databaseId,headSha,status,conclusion']));
  if (!Array.isArray(runs)) throw new Error('gh devolvió una respuesta CI inválida.');
  const [run] = runs;
  if (!run) throw new Error(`No hay ejecución de Verify MigaPOS para el HEAD ${commit}.`);
  if (run.headSha !== commit || !Number.isSafeInteger(run.databaseId) || run.databaseId < 1) {
    throw new Error('La ejecución CI devuelta no corresponde al HEAD local.');
  }
  const url = ciRunUrl(run.databaseId);
  if (run.status !== 'completed') throw new Error(`CI pendiente (${run.status}) para el HEAD local. ${url}`);
  if (run.conclusion !== 'success') throw new Error(`CI no aprobada (${run.conclusion}) para el HEAD local. ${url}`);
  const name = 'ci-verification.json';
  const path = resolve(releaseDir, name);
  const cached = await readFile(path, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return null;
  });
  if (cached?.commit === commit && cached.fingerprint === fingerprint && cached.result === 'passed' && cached.run === url) return cached;

  await mkdir(releaseDir, { recursive: true });
  const temporary = await mkdtemp(resolve(releaseDir, 'hosting-ci-'));
  try {
    gh(['run', 'download', String(run.databaseId), '--name', 'release-verification', '--dir', temporary]);
    const downloaded = resolve(temporary, name);
    const ci = JSON.parse(await readFile(downloaded, 'utf8').catch(error => {
      if (error.code === 'ENOENT') throw new Error('El artefacto release-verification no contiene ci-verification.json.');
      throw error;
    }));
    assertCiEvidence(ci, commit, fingerprint, url);
    await rename(downloaded, path);
    return ci;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
export function assertPolicyRollback({ config, policy, receipt, acknowledgement, profile }) {
  const filename = `firebase.${profile.name}.rollback.generated.json`;
  if (policy.source !== 'firebase-console-manual' || policy.publicationVerified !== 'manual'
    || acknowledgement !== `${profile.projectId}/(default)/${policy.policyHash}` || receipt.policyHash !== policy.policyHash
    || Object.keys(config).join() !== 'firestore' || config.firestore.database !== '(default)' || config.firestore.rules !== policy.rules
    || Object.keys(config.firestore).some(key => !['database', 'rules', 'predeploy'].includes(key))
    || JSON.stringify(config.firestore.predeploy) !== JSON.stringify(predeploy('guard-rollback', profile.name, filename))) throw new Error('Rollback Rules requiere revisión y autorización exacta del hash; no incluye índices ni datos.');
}
export function assertSmokeTarget(url, profile) {
  const target = new URL(url);
  if (profile.name !== 'staging' || !['https:'].includes(target.protocol) || target.hostname !== `${profile.hostingSite}.web.app` || target.port || target.username || target.password || target.pathname !== '/') throw new Error('Smoke remoto permitido únicamente en staging independiente.');
  return target;
}
export function releasePlan(profile, commit) {
  if (profile.emulator) throw new Error('Un proyecto demo no tiene plan de publicación.');
  const tag = commit.slice(0, 12), project = profile.projectId, site = profile.hostingSite, filename = `firebase.${profile.name}.generated.json`;
  return [
    `node ${firebaseCli} hosting:clone ${site}:live ${site}:rollback-${tag} --project ${project}`,
    `node ${firebaseCli} deploy --only "firestore:rules,firestore:indexes" --project ${project} --config ${filename}`,
    `node ${firebaseCli} deploy --only hosting --project ${project} --config ${filename}`,
    `node ${firebaseCli} hosting:clone ${site}:rollback-${tag} ${site}:live --project ${project}`,
  ];
}
async function run(args) {
  const [action, ...flags] = args;
  const option = name => { const index = flags.indexOf('--' + name); return index < 0 ? undefined : flags[index + 1]; };
  if (!['check', 'build', 'prepare', 'plan', 'guard', 'attest', 'smoke', 'record-published-rules', 'rollback-plan', 'guard-rollback', 'deploy-hosting'].includes(action)) throw new Error('Acción de release no admitida.');
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) throw new Error('Este procedimiento no admite cuentas de servicio.');
  const name = option('env') || process.env.MIGAPOS_RELEASE_ENV;
  if (!['production', 'emulator', 'staging'].includes(name)) throw new Error('Selecciona explícitamente --env production|emulator|staging.');
  if (action === 'guard' && option('config') === 'firebase.json') {
    throw new Error('firebase.json base no permite deploy. Usa release:build y la configuración generada.');
  }
  if (action === 'plan') {
    console.log('Solo comandos para revisión manual (sin ejecución):\n' + releasePlan(environmentFor(name), git(['rev-parse', 'HEAD'])).join('\n'));
    console.log('Hosting y Firestore requieren build/CI del mismo commit y MIGAPOS_ALLOW_RELEASE=migapos/migapos-peru. Para Firestore, revisar el conjunto de índices activo y definir MIGAPOS_REVIEWED_INDEXES=migapos/(default)/SHA256_INDICES. Guardar las Rules publicadas desde Console con record-published-rules y definir su SHA-256 en MIGAPOS_PREVIOUS_RULES. Rules: rollback-plan --published-policy SHA256_COPIA_PUBLICADA, revisión y autorización separadas.'); return;
  }
  const env = { ...loadEnv(name, resolve(root, 'frontend'), 'VITE_'), ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('VITE_'))) };
  const profile = validateWebEnvironment(env, name);
  const publicEnvHash = sha(JSON.stringify(Object.fromEntries(Object.entries({ ...env, VITE_APP_ENV: name }).sort(([a], [b]) => a.localeCompare(b)))));
  const base = await json('firebase.json');
  if (action === 'check') { console.log(`Configuración ${name} válida: ${profile.projectId}; ${profile.hostingSite || 'emuladores locales'}.`); return; }
  const filename = `firebase.${name}.generated.json`;
  if (action === 'deploy-hosting') {
    if (name !== 'production' || flags.length !== 2 || flags[0] !== '--env' || profile.projectId !== 'migapos' || profile.hostingSite !== 'migapos-peru') {
      throw new Error('Usa npm run release:hosting para publicar exclusivamente Hosting de migapos.');
    }
    assertSparkConfig(await json(filename), profile);
    if (process.env.MIGAPOS_ALLOW_RELEASE !== `${profile.projectId}/${profile.hostingSite}`) throw new Error('Falta MIGAPOS_ALLOW_RELEASE=migapos/migapos-peru.');
    if (git(['status', '--porcelain']).length) throw new Error('Release requiere un checkout limpio del commit aprobado.');
    const commit = git(['rev-parse', 'HEAD']);
    const ci = await ensureHostingCi({ commit, fingerprint: await sourceFingerprint() });
    if (git(['rev-parse', 'HEAD']) !== commit) throw new Error('HEAD cambió durante la verificación de CI.');
    console.log(`CI aprobada para Hosting: ${ci.run}`);
    const result = spawnSync(process.execPath, [resolve(root, firebaseCli), 'deploy', '--only', 'hosting', '--project', profile.projectId,
      '--config', filename, '--non-interactive'], { cwd: root, stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
    return;
  }
  if (action === 'smoke') {
    const url = assertSmokeTarget(option('url'), profile);
    for (const path of ['', 'manifest.webmanifest', 'sw.js']) {
      const response = await fetch(new URL(path, url), { signal: AbortSignal.timeout(15000), redirect: 'error' });
      if (!response.ok || response.headers.get('x-content-type-options') !== 'nosniff') throw new Error(`Smoke falló: ${path || '/'}`);
      if (response.headers.get('content-security-policy') !== hostingHeaders(profile, { appCheck: env.VITE_APP_CHECK_MODE === 'monitor' })[0].value) throw new Error('CSP del entorno remoto no coincide.');
    }
    console.log('Smoke de Hosting/PWA aprobado; no sustituye QA autenticado de staging.'); return;
  }
  const fingerprint = await sourceFingerprint(), commit = git(['rev-parse', 'HEAD']);
  await mkdir(resolve(root, '.release'), { recursive: true });
  if (action === 'attest') {
    if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY !== 'saintdeyb321/Mig' || process.env.GITHUB_SHA !== commit) throw new Error('La atestación solo se genera al final del job CI del mismo commit.');
    await writeFile(resolve(root, '.release/ci-verification.json'), JSON.stringify({ commit, fingerprint, result: 'passed', run: `https://github.com/saintdeyb321/Mig/actions/runs/${process.env.GITHUB_RUN_ID}` }, null, 2)); return;
  }
  if (action === 'guard' || action === 'guard-rollback') {
    const rollback = action === 'guard-rollback', expected = rollback ? `firebase.${name}.rollback.generated.json` : filename;
    if (option('config') !== expected) throw new Error('Usa la configuración generada; firebase.json base no permite deploy.');
    const scope = option('scope');
    if (!rollback && !['hosting', 'firestore'].includes(scope)) throw new Error('La guarda requiere --scope hosting|firestore.');
    const config = await json(expected);
    if (!rollback) assertSparkConfig(config, profile);
    const receipt = await json(`.release/${name}${rollback ? '-rollback' : ''}.json`).catch(error => {
      if (error.code === 'ENOENT') throw new Error('Falta el comprobante del build de release. Ejecuta release:build para este entorno.');
      throw error;
    });
    const ci = await json('.release/ci-verification.json').catch(error => {
      if (error.code === 'ENOENT') throw new Error('Falta .release/ci-verification.json. Usa el artefacto CI aprobado del mismo commit.');
      throw error;
    });
    assertReleaseGuard({ profile, project: process.env.GCLOUD_PROJECT, acknowledgement: process.env.MIGAPOS_ALLOW_RELEASE,
      receipt, fingerprint, commit, configHash: sha(await readFile(resolve(root, expected))), publicEnvHash, artifactHash: await buildFingerprint(), ci });
    if (rollback) {
      const policy = await readPublishedPolicy(receipt.publishedPolicy, profile);
      assertPolicyRollback({ config, policy, receipt, acknowledgement: process.env.MIGAPOS_ALLOW_POLICY_ROLLBACK, profile });
    } else if (scope === 'firestore') {
      const policy = await readPolicy(commit, profile);
      if (receipt.policyHash !== policy.policyHash || policy.rulesHash !== sha(await readFile(resolve(root, 'firestore.rules')))
        || policy.indexesHash !== sha(await readFile(resolve(root, 'firestore.indexes.json')))) throw new Error('Política archivada no coincide con el build/código aprobado.');
      assertIndexReview(profile, policy.indexesHash, process.env.MIGAPOS_REVIEWED_INDEXES);
      await readPublishedPolicy(process.env.MIGAPOS_PREVIOUS_RULES, profile);
    }
    if (git(['status', '--porcelain']).length) throw new Error('Release requiere un checkout limpio del commit aprobado.');
    const index = await readFile(resolve(root, 'frontend/dist/index.html'));
    if (receipt.indexHash !== sha(index)) throw new Error('Build reemplazado después de validar release.');
    console.log('Guardas de proyecto, código, CI y build aprobadas.'); return;
  }
  if (action === 'record-published-rules') {
    if (profile.name !== 'production') throw new Error('Registro de copia publicada solo para migapos/(default).');
    const path = option('file');
    if (!path || !/^\.release[\\/][^\r\n]+\.rules$/.test(path) || path.split(/[\\/]/).includes('..')) throw new Error('Copia las Rules publicadas a un archivo .rules dentro de .release; no se lee ningún archivo externo.');
    const rules = await readFile(resolve(root, path));
    const manifest = publishedRulesRecord(rules, { version: option('version'), reviewer: option('reviewer'), confirmation: option('confirm-console') });
    const archive = `.release/published-policy/migapos/${manifest.rulesHash}`;
    await mkdir(resolve(root, archive), { recursive: true });
    await writeFile(resolve(root, archive, 'firestore.rules'), rules);
    await writeFile(resolve(root, archive, 'manifest.json'), JSON.stringify(manifest, null, 2));
    console.log(`Copia declarada desde Firebase Console: ${archive}. SHA-256: ${manifest.rulesHash}. Procedencia verificada MANUALMENTE por el operador; este comando no consultó Firebase ni prueba publicación automáticamente.`); return;
  }
  if (action === 'rollback-plan') {
    if (profile.emulator || profile.projectId !== 'migapos') throw new Error('Rollback solo se prepara para migapos.');
    if (option('snapshot')) throw new Error('Un archivo Git no es snapshot de producción. Registra la copia publicada de Console y usa --published-policy SHA256.');
    const policy = await readPublishedPolicy(option('published-policy'), profile), filename = `firebase.${name}.rollback.generated.json`;
    const config = { firestore: { database: '(default)', rules: policy.rules, predeploy: predeploy('guard-rollback', name, filename) } };
    const serialized = JSON.stringify(config, null, 2) + '\n';
    await writeFile(resolve(root, filename), serialized);
    await writeFile(resolve(root, `.release/${name}-rollback.json`), JSON.stringify({ environment: name, projectId: profile.projectId, site: profile.hostingSite,
      fingerprint, commit, configHash: sha(serialized), publicEnvHash, artifactHash: await buildFingerprint(), indexHash: sha(await readFile(resolve(root, 'frontend/dist/index.html'))), publishedPolicy: policy.rulesHash, policyHash: policy.policyHash }, null, 2));
    console.log(`Preparado, NO ejecutado. Revisar diff con ${policy.rules}. Requiere MIGAPOS_ALLOW_RELEASE=migapos/migapos-peru y MIGAPOS_ALLOW_POLICY_ROLLBACK=migapos/(default)/${policy.policyHash}`);
    console.log(`node ${firebaseCli} deploy --only firestore:rules --project migapos --config ${filename}`); return;
  }
  if (action === 'build' || action === 'prepare') {
    if (action === 'prepare' && !profile.emulator) throw new Error('prepare solo admite artefactos locales demo. Producción exige release:build para vincular entorno y build.');
    const config = releaseConfig(base, profile, env.VITE_APP_CHECK_MODE === 'monitor');
    assertSparkConfig(config, profile);
    // Emulator builds are local artifacts and cannot be published by the guard.
    const serialized = JSON.stringify(config, null, 2) + '\n';
    await writeFile(resolve(root, filename), serialized);
    const build = action === 'prepare' ? { status: 0 } : spawnSync(process.execPath, [resolve(root, 'frontend/node_modules/vite/bin/vite.js'), 'build', '--mode', name], {
      cwd: resolve(root, 'frontend'), env: { ...process.env, ...env, VITE_APP_ENV: name }, stdio: 'inherit', windowsHide: true,
    });
    if (build.status !== 0) throw new Error('Falló el build de release.');
    const policy = await archivePolicy(profile, commit);
    await writeFile(resolve(root, `.release/${name}.json`), JSON.stringify({ environment: name, projectId: profile.projectId, site: profile.hostingSite,
      fingerprint, commit, configHash: sha(serialized), publicEnvHash, artifactHash: await buildFingerprint(), policyHash: policy.policyHash, indexHash: sha(await readFile(resolve(root, 'frontend/dist/index.html'))) }, null, 2));
    console.log(`Build ${name} preparado. No se ejecutó deploy.`); return;
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  // On Windows cross-spawn can misreport a hook's exit 1 as ENOENT.
  process.exitCode = ['guard', 'guard-rollback'].includes(process.argv[2]) ? 2 : 1;
});
