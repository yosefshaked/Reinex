#!/usr/bin/env node
/**
 * runner.js — Reinex Automatic Tester
 *
 * CLI entry point.  Reads script sheets from ./scripts/, validates them
 * against the live codebase, then drives a real browser via Playwright.
 *
 * Usage:
 *   node runner.js --all
 *   node runner.js --script student-lifecycle
 *   node runner.js --validate
 *   node runner.js --all --headed --browser firefox
 *   node runner.js --all --timeout 20000
 *
 * Options:
 *   --all              Run every script in ./scripts/
 *   --script <id>      Run a single script by its meta.id
 *   --validate         Validate scripts against the repo; do NOT open a browser
 *   --headed           Show the browser window while running
 *   --browser <name>   chromium (default) | firefox | webkit
 *   --timeout <ms>     Override per-step timeout
 *   --no-stop-on-fail  Continue running remaining scripts even if one fails
 *   --keep-data        With --all: keep the test organisation's data from earlier runs
 *
 * A full run (--all) starts from a clean test organisation: it runs `setup.js --reset` first, so
 * data left by earlier runs (hundreds of employees and lessons) cannot slow or break a scenario.
 * A single --script run keeps the data.
 */

import { readFileSync, readdirSync } from 'fs';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import {
  addDays,
  addMonths,
  dateKeyFromUtcCalendarDate,
  findClockChanges,
  firstDayOfMonth,
  localDateTimeToUtc,
  todayKey,
} from '../../api/_shared/local-time.js';

// dotenv (optional — silently skip if not installed)
try {
  const { config } = await import('dotenv');
  config({ path: join(dirname(fileURLToPath(import.meta.url)), '.env') });
} catch { /* dotenv not installed — rely on real env vars */ }

const __dirname = dirname(fileURLToPath(import.meta.url));

import { validateScript }              from './engine/validator.js';
import { runWorkflow }                 from './engine/executor.js';
import { generateReport }              from './engine/reporter.js';
import { observeErrorNotices }          from './engine/error-notices.js';
import { preflightCheck, diagnoseFailure } from './engine/diagnostics.js';

// ─── CLI argument parsing ─────────────────────────────────────────────────

const args = process.argv.slice(2);

function flag(name)       { return args.includes(name); }
function arg(name, dflt)  {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : dflt;
}

const opts = {
  all:          flag('--all'),
  validateOnly: flag('--validate'),
  headed:       flag('--headed'),
  noStopOnFail: flag('--no-stop-on-fail'),
  keepData:     flag('--keep-data'),
  scriptId:     arg('--script', null),
  browser:      arg('--browser', process.env.DEFAULT_BROWSER || 'chromium'),
  timeout:      arg('--timeout', null) ? parseInt(arg('--timeout', null), 10) : null,
};

if (!opts.all && !opts.scriptId && !opts.validateOnly) {
  console.log(`
  Reinex Automatic Tester
  ════════════════════════════════════════════════

  Usage:
    node runner.js --all
    node runner.js --script <id>
    node runner.js --validate

  Options:
    --all               Run every script in ./scripts/
    --script <id>       Run one script by its meta.id
    --validate          Validate scripts only (no browser launched)
    --headed            Show the browser window
    --browser <name>    chromium (default) | firefox | webkit
    --timeout <ms>      Override per-step timeout (default: 12000)
    --no-stop-on-fail   Continue running remaining scripts on failure
    --keep-data         With --all: do not reset the test organisation first

  First time setup:
    npm install
    npm run setup      (installs Playwright browser binaries)
    cp .env.example .env && nano .env
  `);
  process.exit(0);
}

// ─── Environment / credentials ────────────────────────────────────────────

const env = {
  BASE_URL:           process.env.BASE_URL           || 'http://localhost:5173',
  ADMIN_EMAIL:        process.env.ADMIN_EMAIL        || '',
  ADMIN_PASSWORD:     process.env.ADMIN_PASSWORD     || '',
  OFFICE_EMAIL:       process.env.OFFICE_EMAIL       || '',
  OFFICE_PASSWORD:    process.env.OFFICE_PASSWORD    || '',
  INSTRUCTOR_EMAIL:   process.env.INSTRUCTOR_EMAIL   || '',
  INSTRUCTOR_PASSWORD:process.env.INSTRUCTOR_PASSWORD|| '',
  TEST_ORG_ID:          process.env.TEST_ORG_ID          || '',
  SUPABASE_URL:         process.env.SUPABASE_URL         || '',
  SERVICE_ROLE_KEY:     process.env.SERVICE_ROLE_KEY     || '',
  BACKUP_SERVICE_KEY:   process.env.BACKUP_SERVICE_KEY   || '',
};

// ─── Pre-flight checks ────────────────────────────────────────────────────

async function runPreflight(env) {
  console.log(C.bold('\n── Pre-flight Checks ───────────────────────────────────\n'));

  const { issues, warnings, hints } = await preflightCheck(env);

  for (const w of warnings) {
    console.log(`  ${C.yellow('⚠')} ${w}`);
  }
  for (const i of issues) {
    console.log(`  ${C.red('✗')} ${i}`);
  }
  if (hints.length > 0 && (issues.length > 0 || warnings.length > 0)) {
    console.log('');
    for (const h of hints) {
      console.log(`  ${C.grey(h)}`);
    }
  }

  if (issues.length > 0) {
    console.log(C.red(`\n  ${issues.length} critical issue(s) detected — aborting.\n`));
    process.exit(1);
  }
  if (warnings.length === 0 && issues.length === 0) {
    console.log(`  ${C.green('✓')} Environment looks good.`);
  }
  return warnings.length;
}

// ─── Script loading ───────────────────────────────────────────────────────

const scriptsDir = join(__dirname, 'scripts');
const repoRoot   = join(__dirname, '..', '..');

function loadAllScripts() {
  return readdirSync(scriptsDir)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      const path = join(scriptsDir, f);
      try {
        return { path, script: JSON.parse(readFileSync(path, 'utf8')) };
      } catch (err) {
        console.error(`Failed to parse ${f}: ${err.message}`);
        return null;
      }
    })
    .filter(Boolean);
}

// ─── Dynamic runtime variables ────────────────────────────────────────────

/**
 * Returns variables that are computed fresh at the start of every test run.
 * Scripts can reference these as {{CURRENT_MONTH_START}} / {{PREV_MONTH_START}}.
 * A script's own `variables` block can override them for debugging purposes.
 */
// The next night the org's clock skips forward (from the zone, never a fixed year): a wall time
// inside the skipped interval and the same distance after it, with the instants a browser in the
// org's zone would send for them. Empty strings when the zone has no such change ahead.
function buildClockChangeVars() {
  const today = todayKey();
  const next = findClockChanges(today, addDays(today, 800)).find((change) => change.kind === 'skipped');
  if (!next) {
    return { CLOCK_SKIPPED_DATE: '', CLOCK_SKIPPED_TIME: '', CLOCK_SKIPPED_INSTANT: '', CLOCK_AFTER_SKIPPED_TIME: '', CLOCK_AFTER_SKIPPED_INSTANT: '' };
  }
  const toMinutes = (clock) => (Number(clock.slice(0, 2)) * 60) + Number(clock.slice(3, 5));
  const toClock = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const gap = next.offsetAfterMinutes - next.offsetBeforeMinutes;
  const inside = toClock(toMinutes(next.startTime) + Math.floor(gap / 2));
  const after = toClock(toMinutes(inside) + gap);
  return {
    CLOCK_SKIPPED_DATE: next.dateKey,
    CLOCK_SKIPPED_TIME: inside,
    CLOCK_SKIPPED_INSTANT: localDateTimeToUtc(next.dateKey, inside),
    CLOCK_AFTER_SKIPPED_TIME: after,
    CLOCK_AFTER_SKIPPED_INSTANT: localDateTimeToUtc(next.dateKey, after),
  };
}

function buildDynamicVars() {
  const now = new Date();
  const y   = now.getUTCFullYear();
  const m   = now.getUTCMonth(); // 0-based; Date.UTC handles m=-1 → December correctly
  const runNumericId = String(Date.now() % 1000000).padStart(6, '0');
  return {
    CURRENT_MONTH_START: new Date(Date.UTC(y, m,     1, 8, 0, 0)).toISOString(),
    PREV_MONTH_START:    new Date(Date.UTC(y, m - 1, 1, 8, 0, 0)).toISOString(),
    PREV_MONTH_SECOND_DAY_START: new Date(Date.UTC(y, m - 1, 2, 8, 0, 0)).toISOString(),
    PREV_MONTH_FIFTH_DAY: dateKeyFromUtcCalendarDate(new Date(Date.UTC(y, m - 1, 5))),
    PREV_MONTH_SIXTH_DAY: dateKeyFromUtcCalendarDate(new Date(Date.UTC(y, m - 1, 6))),
    PREV_MONTH_THIRD_DAY_START: new Date(Date.UTC(y, m - 1, 3, 8, 0, 0)).toISOString(),
    PREV_MONTH_THIRD_DAY: dateKeyFromUtcCalendarDate(new Date(Date.UTC(y, m - 1, 3))),
    PREV_MONTH_FOURTH_DAY_START: new Date(Date.UTC(y, m - 1, 4, 8, 0, 0)).toISOString(),
    PREV_MONTH_FIRST_DAY: dateKeyFromUtcCalendarDate(new Date(Date.UTC(y, m - 1, 1))),
    // The first week of the previous month ends on its 7th: a past range for generating from templates.
    PREV_MONTH_SEVENTH_DAY: dateKeyFromUtcCalendarDate(new Date(Date.UTC(y, m - 1, 7))),
    CURRENT_MONTH_FIRST_DAY: `${y}-${String(m + 1).padStart(2, '0')}-01`,
    // The previous month as 'YYYY-MM' (a month query, e.g. the HMO pipeline's month).
    PREV_MONTH_KEY: dateKeyFromUtcCalendarDate(new Date(Date.UTC(y, m - 1, 1))).slice(0, 7),
    // Today and the first day of next month in the org's zone, as date keys (dated settings).
    TODAY: todayKey(),
    CURRENT_YEAR: todayKey().slice(0, 4),
    TODAY_DISPLAY: todayKey().split('-').reverse().join('.'),
    // Today as the HMO screen shows a day: 'DD.MM'.
    TODAY_DAY_MONTH: todayKey().slice(5).split('-').reverse().join('.'),
    CURRENT_MONTH_KEY: todayKey().slice(0, 7),
    NEXT_MONTH_FIRST_DAY: addMonths(firstDayOfMonth(todayKey()), 1),
    NEXT_MONTH_FIRST_DAY_DISPLAY: addMonths(firstDayOfMonth(todayKey()), 1).split('-').reverse().join('.'),
    // The first of next month as the HMO screen shows a day ('DD.MM'), and its month key.
    NEXT_MONTH_FIRST_DAY_MONTH: addMonths(firstDayOfMonth(todayKey()), 1).slice(5).split('-').reverse().join('.'),
    NEXT_MONTH_KEY: addMonths(firstDayOfMonth(todayKey()), 1).slice(0, 7),
    // A future range for a scheduled suspension and its return date (dated client status).
    MONTH_AFTER_NEXT_FIRST_DAY: addMonths(firstDayOfMonth(todayKey()), 2),
    MONTH_AFTER_NEXT_FIRST_DAY_DISPLAY: addMonths(firstDayOfMonth(todayKey()), 2).split('-').reverse().join('.'),
    RUN_ID:              `run-${runNumericId}`,
    RUN_UUID:            randomUUID(),
    RUN_NUMERIC_ID:      runNumericId,
    ...buildClockChangeVars(),
  };
}

// ─── Colour helpers ───────────────────────────────────────────────────────

const C = {
  green:  s => `\x1b[32m${s}\x1b[0m`,
  red:    s => `\x1b[31m${s}\x1b[0m`,
  yellow: s => `\x1b[33m${s}\x1b[0m`,
  grey:   s => `\x1b[90m${s}\x1b[0m`,
  bold:   s => `\x1b[1m${s}\x1b[0m`,
};

// ─── Main ────────────────────────────────────────────────────────────────

async function main() {
  const allScripts = loadAllScripts();

  let targetScripts = allScripts;
  if (opts.scriptId) {
    targetScripts = allScripts.filter(s => s.script.meta?.id === opts.scriptId);
    if (targetScripts.length === 0) {
      console.error(C.red(`\nScript not found: "${opts.scriptId}"`));
      console.log(`Available script IDs:\n  ${allScripts.map(s => s.script.meta?.id).join('\n  ')}`);
      process.exit(1);
    }
  }

  // ── Phase 0: Pre-flight ───────────────────────────────────────────────

  const preflightWarnings = opts.validateOnly ? 0 : await runPreflight(env);

  // ── Phase 1: Validation ───────────────────────────────────────────────

  console.log(C.bold('\n── Validation ──────────────────────────────────────────\n'));

  const validationResults = [];
  for (const { path, script } of targetScripts) {
    const result = await validateScript(path, script, repoRoot);
    validationResults.push({ script: script.meta, ...result });

    const icon = result.valid ? C.green('✓') : C.red('✗');
    console.log(`${icon} ${script.meta?.name ?? path}`);

    for (const issue of result.issues) {
      console.log(`    ${C.red('✗')} ${issue}`);
    }
    for (const warn of result.warnings) {
      console.log(`    ${C.yellow('⚠')} ${warn}`);
    }
  }

  const invalidCount = validationResults.filter(r => !r.valid).length;
  const warnCount    = validationResults.reduce((n, r) => n + r.warnings.length, 0);

  if (invalidCount > 0) {
    console.log(C.red(`\n${invalidCount} script(s) have integrity issues.`));
  }
  if (warnCount > 0) {
    console.log(C.yellow(`${warnCount} warning(s) — scripts may be stale.`));
  }
  if (invalidCount === 0 && warnCount === 0) {
    console.log(C.green('All scripts passed validation.'));
  }

  if (opts.validateOnly) {
    console.log('');
    process.exit(invalidCount > 0 ? 1 : 0);
  }

  // ── Phase 1b: A full run starts from a clean test organisation ───────

  if (opts.all && !opts.keepData) {
    console.log(C.bold('\n── Resetting the test organisation (setup.js --reset) ──\n'));
    const reset = spawnSync(process.execPath, [join(__dirname, 'setup.js'), '--reset'], { stdio: 'inherit' });
    if (reset.status !== 0) {
      console.error(C.red('\nThe reset failed; nothing was run. Use --keep-data to run on the existing data.\n'));
      process.exit(1);
    }
  }

  // ── Phase 2: Prepare report directory ────────────────────────────────

  const timestamp  = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  // Reports are local output, ignored by Git (local/README.md).
  const reportDir  = join(__dirname, '..', '..', 'local', 'reports', 'automatic-tester', `run-${timestamp}`);
  await mkdir(join(reportDir, 'screenshots'), { recursive: true });

  // ── Phase 3: Launch browser ───────────────────────────────────────────

  let playwright;
  try {
    playwright = await import('playwright');
  } catch {
    console.error(C.red('\nPlaywright is not installed. Run:  npm install && npm run setup\n'));
    process.exit(1);
  }

  const browserEngines = {
    chromium: playwright.chromium,
    firefox:  playwright.firefox,
    webkit:   playwright.webkit,
  };
  const browserEngine = browserEngines[opts.browser] || playwright.chromium;

  console.log(C.bold(`\n── Running Tests (${opts.browser}) ─────────────────────────────\n`));
  console.log(C.grey(`  App:    ${env.BASE_URL}`));
  console.log(C.grey(`  Report: ${reportDir}\n`));

  const browser = await browserEngine.launch({ headless: !opts.headed });

  // ── Phase 4: Execute scripts ──────────────────────────────────────────

  const runResults = [];
  let hasAnyFailure = invalidCount > 0;

  for (const { script } of targetScripts) {
    console.log(C.bold(`▶ ${script.meta.name}`));

    const scriptResult = {
      script:    script.meta,
      workflows: [],
      startTime: Date.now(),
      duration:  0,
    };

    // Each script gets its own browser context (isolated cookies / storage)
    // but all workflows within a script share variables.
    const browserCtx  = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await browserCtx.newPage();
    let errorNotices = [];
    await page.exposeBinding('recordTesterErrorNotice', ({ frame }, text) => {
      if (frame === page.mainFrame() && typeof text === 'string') {
        errorNotices.push({ time: new Date().toISOString(), text: text.slice(0, 1200) });
      }
    });
    await page.addInitScript(observeErrorNotices);

    // Shared variable map: dynamic date helpers < script variables < env credentials
    // Scripts can override dynamic vars (e.g. to pin a date while debugging).
    const sharedVars = {
      ...buildDynamicVars(),
      ...(script.variables || {}),
      ...env,
    };

    let scriptFailed = false;

    for (const workflow of (script.workflows || [])) {
      errorNotices = [];
      // Check if we should reset the browser context between workflows
      if (workflow.resetSession) {
        await browserCtx.clearCookies();
        await page.evaluate(() => {
          try { localStorage.clear(); } catch { /* ignore storage access errors */ }
          try { sessionStorage.clear(); } catch { /* ignore storage access errors */ }
        }).catch(() => {});
        // Force a full page reload so the Supabase client reinitialises without a session
        const baseUrl = sharedVars.BASE_URL || opts.baseUrl || 'http://localhost:5173';
        await page.goto(baseUrl + '/', { waitUntil: 'load' }).catch(() => {});
      }

      process.stdout.write(`  ${workflow.name.padEnd(50, ' ')}`);

      const wfResult = await runWorkflow(
        page,
        workflow,
        script,
        sharedVars,   // mutations are visible across workflows
        reportDir,
        opts.timeout
      );

      wfResult.errorNotices = errorNotices;
      scriptResult.workflows.push(wfResult);

      const passed  = wfResult.steps.filter(s => s.status === 'pass').length;
      const failed  = wfResult.steps.filter(s => s.status === 'fail').length;
      const skipped = wfResult.steps.filter(s => s.status === 'skip').length;

      const statusStr = wfResult.status === 'pass'
        ? C.green('PASS')
        : C.red('FAIL');

      console.log(
        `${statusStr}  ${C.grey(`${passed}✓ ${failed}✗ ${skipped}– · ${(wfResult.duration / 1000).toFixed(1)}s`)}`
      );

      if (errorNotices.length) console.log(C.yellow(`    UI error notices: ${errorNotices.length} (see report)`));
      if (wfResult.status === 'fail') {
        scriptFailed = true;
        hasAnyFailure = true;
        const failStep = wfResult.steps.find(s => s.status === 'fail');
        if (failStep) {
          const errLines = (failStep.error || '').split('\n').slice(0, 3).join('\n    ');
          console.log(`    ${C.red('↳')} ${failStep.description}: ${C.red(errLines)}`);

          // Self-diagnosis: print actionable hints
          const diagLines = diagnoseFailure(failStep, wfResult, env);
          if (diagLines.length > 0) {
            console.log(`\n    ${C.yellow('What to do:')}`);
            for (const line of diagLines) {
              console.log(C.yellow(line));
            }
            console.log('');
          }
        }
      }
    }

    await browserCtx.close();

    scriptResult.duration = Date.now() - scriptResult.startTime;
    runResults.push(scriptResult);

    if (scriptFailed && !opts.noStopOnFail && targetScripts.length > 1) {
      console.log(C.yellow('\n  Script failed — use --no-stop-on-fail to continue.\n'));
      break;
    }
  }

  await browser.close();

  // ── Phase 5: Report ───────────────────────────────────────────────────

  const reportPath = generateReport(runResults, validationResults, reportDir, new Date().toISOString());

  // ── Summary ───────────────────────────────────────────────────────────

  let passWf = 0, failWf = 0;
  for (const sr of runResults) {
    for (const wf of sr.workflows) {
      if (wf.status === 'pass') passWf++; else failWf++;
    }
  }

  console.log(C.bold('\n── Summary ──────────────────────────────────────────────\n'));
  console.log(`  Workflows : ${C.green(passWf + ' passed')}  ${failWf > 0 ? C.red(failWf + ' failed') : C.grey('0 failed')}`);
  console.log(`  Warnings  : ${preflightWarnings} environment, ${warnCount} script validation`);
  if (invalidCount) console.log(C.red(`  Invalid scripts: ${invalidCount} (see report)`));
  console.log(`  Report    : ${reportPath}\n`);

  process.exit(hasAnyFailure ? 1 : 0);
}

main().catch(err => {
  console.error(`\n${C.red('Fatal error:')} ${err.message}`);
  if (process.env.DEBUG) console.error(err.stack);
  process.exit(1);
});
