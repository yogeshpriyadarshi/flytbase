// Run the same checks against disposable copies. No mutation flags reach Vitest.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const mutations = {
  banner: ['pages/Incidents.tsx', '{urgent && <section', '{urgent && chatOpen && <section'],
  pin: ['components/mapShapes.ts', 'fromDegrees(p.longitude, p.latitude, 1)',
    'fromDegrees(Number(p.longitude.toFixed(2)), p.latitude, 1)'],
  freeze: ['components/IncidentVideo.tsx', "const health = freshness(last,", "const health = freshness(transport === 'playing' && last ? Date.now() : last,"],
  receipt: ['../../backend/src/incidents/store.ts', 'changed.has(m.sequence)', 'm.sequence > after'],
  replay: ['pages/useLiveRoom.ts', '      merge(history);', '      setMessages(history);'],
};
const requested = process.argv.slice(2);
const variants = !requested.length ? ['clean'] : requested[0] === 'all' ? ['clean', ...Object.keys(mutations)] : requested;
if (variants.some(key => key !== 'clean' && !Object.hasOwn(mutations, key))) {
  throw new Error('Choose clean, banner, pin, freeze, replay, receipt or all');
}
const out = join(root, 'qa-results');
mkdirSync(out, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), 'incident-drill-'));
try {
  for (const dir of ['frontend', 'backend']) {
    cpSync(join(root, dir), join(scratch, dir), { recursive: true,
      filter: src => !['node_modules', 'dist', 'data', '.env'].includes(src.split(/[\\/]/).at(-1)) });
    const deps = join(root, dir, 'node_modules');
    if (existsSync(deps)) symlinkSync(deps, join(scratch, dir, 'node_modules'), 'junction');
  }
  symlinkSync(join(root, 'node_modules'), join(scratch, 'node_modules'), 'junction');
  const cwd = join(scratch, 'frontend');
  const report = join(scratch, 'run.json');
  const outcomes = [];
  for (const variant of variants) {
    if (variant !== 'clean') {
      const [file, before, after] = mutations[variant];
      const path = join(cwd, 'src', file);
      const source = readFileSync(path, 'utf8');
      if (source.split(before).length !== 2) throw new Error('Injection site changed in ' + file);
      writeFileSync(path, source.replace(before, after));
    }
    rmSync(report, { force: true });
    console.log('\nRunning incident checks…');
    const run = spawnSync(process.execPath, [resolve(root, 'node_modules/vitest/vitest.mjs'), 'run',
      '--reporter=json', '--outputFile=' + report], { cwd, encoding: 'utf8', timeout: 60000 });
    if (run.error || !existsSync(report)) throw run.error ?? new Error(run.stderr + run.stdout);
    const result = JSON.parse(readFileSync(report, 'utf8'));
    const checks = result.testResults.flatMap(suite => suite.assertionResults.map(test => ({
      name: test.fullName.trim(), status: test.status, ms: Math.round(test.duration),
      evidence: test.failureMessages.map(message => message.split('\n    at ')[0].split('\n').slice(0, 8).join('\n').replaceAll(root, '').replaceAll(scratch, '<run>')),
    })));
    const failures = checks.filter(t => t.status === 'failed');
    const valid = checks.length > 0 && result.testResults.every(s => s.assertionResults.length &&
      (s.status === 'passed' || s.assertionResults.some(t => t.status === 'failed'))) &&
      checks.every(t => ['passed', 'failed'].includes(t.status)) && run.status === (failures.length ? 1 : 0);
    if (!valid) throw new Error('Incomplete run. Inspect the test environment. ' + run.stderr +
      result.testResults.filter(t => !t.assertionResults.length).map(t => t.message).join('\n'));
    const verdict = failures.length ? 'FAIL' : 'PASS';
    console.log(verdict, checks.length - failures.length + '/' + checks.length);
    for (const failure of failures) console.log('  ' + failure.name + '\n  ' + failure.evidence.join('\n'));
    writeFileSync(join(out, variant + '.json'), JSON.stringify({
      startedAt: new Date(result.startTime).toISOString(), verdict, checks,
    }, null, 2) + '\n');
    console.log('Evidence saved in qa-results/' + variant + '.json');
    outcomes.push({ variant, verdict, failed: failures.map(t => t.name).join(' | ') });
    if (variant !== 'clean') {
      const [file] = mutations[variant];
      cpSync(join(root, 'frontend/src', file), join(cwd, 'src', file));
    }
  }
  // Assess the experiment only after the independent test process has finished.
  if (outcomes.length > 1) console.table(outcomes);
  if (requested[0] === 'all') {
    if (outcomes.some(o => (o.variant === 'clean') !== (o.verdict === 'PASS'))) process.exitCode = 1;
  } else if (outcomes.some(o => o.verdict === 'FAIL')) process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
