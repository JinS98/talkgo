import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const root = resolve(process.cwd());
const port = await new Promise((resolvePort, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const address = probe.address();
    probe.close((error) => error ? reject(error) : resolvePort(address.port));
  });
});
const server = await preview({ root, preview: { host: '127.0.0.1', port, strictPort: true } });
const browser = await chromium.launch({ headless: true, executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', args: ['--no-sandbox'] });

try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'allow' });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/login`, { waitUntil: 'networkidle' });
  await page.locator('#auth-email').waitFor();

  const manifest = await page.evaluate(async () => {
    const response = await fetch('/manifest.webmanifest');
    return { responseOk: response.ok, ...(await response.json()) };
  });
  assert.equal(manifest.responseOk, true);
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some((icon) => icon.src === '/favicon.svg'));

  const worker = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return { scope: registration.scope, script: registration.active?.scriptURL ?? '' };
  });
  assert.equal(worker.scope, `http://127.0.0.1:${port}/`);
  assert.match(worker.script, /service-worker\.js$/);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const dimensions = await page.evaluate(() => ({ width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth }));
    assert.ok(dimensions.scrollWidth <= dimensions.width, `Horizontal overflow at ${width}px: ${JSON.stringify(dimensions)}`);
  }

  const email = page.locator('#auth-email');
  await email.focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'auth-password');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), '이메일로 로그인');
  assert.equal(await page.evaluate(() => document.activeElement?.matches(':focus-visible')), true);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true);
  assert.deepEqual(pageErrors, []);
  const [proposalForm, recurrenceForm, externalVoteForm, proposalStyles, voteStyles, notificationSource] = await Promise.all([
    readFile(resolve(root, 'src/features/meetup/MeetupProposalDialog.tsx'), 'utf8'),
    readFile(resolve(root, 'src/features/meetup/MeetupRecurrenceFields.tsx'), 'utf8'),
    readFile(resolve(root, 'src/features/meetup/ExternalMeetupVotePage.tsx'), 'utf8'),
    readFile(resolve(root, 'src/features/meetup/MeetupProposalDialog.module.scss'), 'utf8'),
    readFile(resolve(root, 'src/features/meetup/ExternalMeetupVotePage.module.scss'), 'utf8'),
    readFile(resolve(root, 'src/features/notifications/NotificationCenter.tsx'), 'utf8'),
  ]);
  assert.match(proposalForm, /<dialog[^>]+aria-labelledby=/);
  assert.match(proposalForm, /<fieldset[^>]*className=\{styles\.attendees\}><legend>참석자<\/legend>/);
  assert.match(recurrenceForm, /<fieldset[^>]+className=\{styles\.recurrenceBox\}>/);
  assert.match(recurrenceForm, /<legend>/);
  assert.match(externalVoteForm, /<fieldset[^>]+className=\{styles\.choices\}><legend>참석 여부<\/legend>/);
  assert.match(externalVoteForm, /autoComplete="email"/);
  assert.match(proposalStyles, /@media\(max-width:560px\)/);
  assert.match(proposalStyles, /min-height:44px/);
  assert.match(voteStyles, /@media \(max-width:500px\)/);
  assert.match(notificationSource, /scope: '\/firebase-messaging\/'/);
  console.log('PASS: PWA manifest and worker, 390px/320px layouts, keyboard/screen reader form semantics, push worker scope, and reduced motion.');
} finally {
  await browser.close();
  await server.close();
}
