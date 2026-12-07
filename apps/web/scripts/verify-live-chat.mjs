import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';
import { completeOverdueReviews } from '../../../functions/lib/reviewTimeout.js';

const projectId = 'demo-taskgo';
assert.equal(process.env.GCLOUD_PROJECT, projectId, 'Run with the demo-taskgo Firebase emulators.');
const authPort = Number(process.env.TALKGO_AUTH_EMULATOR_PORT ?? 9099);
const firestorePort = Number(process.env.TALKGO_FIRESTORE_EMULATOR_PORT ?? 8080);
const functionsPort = Number(process.env.TALKGO_FUNCTIONS_EMULATOR_PORT ?? 5001);
process.env.VITE_AUTH_EMULATOR_PORT = String(authPort);
process.env.VITE_FIRESTORE_EMULATOR_PORT = String(firestorePort);
process.env.VITE_FUNCTIONS_EMULATOR_PORT = String(functionsPort);
const root = resolve(process.cwd(), '../..');
const admin = initializeApp({ projectId }, 'live-chat-browser-test');
const db = getFirestore(admin);
let vite;
let browser;
let socketProcess;
let socketOutput = '';
const browserErrors = [];
let ownerPage;

async function availablePort() {
  const server = createServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

async function waitForHealth(url) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      if ((await fetch(url)).ok) return;
    } catch { /* Server is still starting. */ }
    if (socketProcess?.exitCode !== null) throw new Error(`Socket server exited: ${socketOutput}`);
    await delay(150);
  }
  throw new Error(`Socket server did not start: ${socketOutput}`);
}

async function login(page, origin, email) {
  page.on('pageerror', (error) => browserErrors.push(`${email}: ${error.message}`));
  await page.goto(`${origin}/workspace`);
  await page.getByLabel('이메일', { exact: true }).waitFor();
  if (process.env.TALKGO_CAPTURE_UI && email === 'live-owner@example.com') await page.screenshot({ path: resolve(root, '.tmp-ui-auth.png') });
  await page.getByLabel('이메일', { exact: true }).fill(email);
  await page.getByLabel('비밀번호').fill('StrongPass123!');
  await page.getByRole('button', { name: '이메일로 로그인' }).click();
  await page.getByRole('button', { name: '채팅', exact: true }).click();
  await page.getByText('실시간 연결됨').waitFor({ timeout: 20000 });
}

async function send(page, content) {
  await page.getByRole('textbox', { name: '메시지 입력' }).fill(content);
  await page.getByRole('button', { name: '전송', exact: true }).click();
}

async function visibleOnce(page, content) {
  await page.getByText(content, { exact: true }).waitFor({ timeout: 10000 });
  assert.equal(await page.getByText(content, { exact: true }).count(), 1, `Duplicate message: ${content}`);
}

async function chooseDue(dialog, dueLocal, clickIcon = false) {
  const trigger = dialog.getByRole('button', { name: /마감 날짜·시간/ });
  await (clickIcon ? trigger.locator('svg') : trigger.locator('#due-value')).click();
  const picker = dialog.getByRole('dialog', { name: '마감 날짜와 시간 선택' });
  await picker.waitFor();
  const timeGrid = picker.locator('[class*="timeGrid"]');
  await timeGrid.evaluate((element) => new Promise((resolve) => requestAnimationFrame(resolve)));
  assert.equal(await timeGrid.evaluate((element) => element.scrollHeight > element.clientHeight), true, 'The available times must scroll within the picker.');
  if (process.env.TALKGO_CAPTURE_UI && !clickIcon) await dialog.screenshot({ path: resolve(root, '.tmp-ui-due-picker.png') });
  const [year, month, day] = dueLocal.slice(0, 10).split('-').map(Number);
  if (await picker.getByText(`${year}년 ${month}월`).count() === 0) await picker.getByRole('button', { name: '다음 달' }).click();
  await picker.getByRole('button', { name: `${year}년 ${month}월 ${day}일` }).click();
  assert.equal(await picker.getByRole('button', { name: '오후 9:00' }).count(), 1);
  assert.equal(await picker.getByRole('button', { name: '오전 8:30' }).count(), 0);
  await picker.getByRole('button', { name: '오전 10:00' }).click();
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
}

try {
  const owner = await getAuth(admin).createUser({ email: 'live-owner@example.com', password: 'StrongPass123!', emailVerified: true, displayName: '테스트 방장' });
  const member = await getAuth(admin).createUser({ email: 'live-member@example.com', password: 'StrongPass123!', emailVerified: true, displayName: '테스트 멤버' });
  const workspaceId = 'live-team';
  const batch = db.batch();
  batch.set(db.doc(`workspaces/${workspaceId}`), { name: 'Live Team', ownerId: owner.uid, createdAt: Timestamp.now() });
  for (const [user, role] of [[owner, 'owner'], [member, 'member']]) {
    batch.set(db.doc(`users/${user.uid}`), { displayName: user.displayName, setupComplete: true, createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
    batch.set(db.doc(`workspaces/${workspaceId}/members/${user.uid}`), { uid: user.uid, email: user.email, displayName: user.displayName, role, joinedAt: Timestamp.now() });
    batch.set(db.doc(`users/${user.uid}/workspaces/${workspaceId}`), { workspaceId, name: 'Live Team', role, joinedAt: Timestamp.now() });
  }
  batch.set(db.doc('dmRooms/live-dm'), { workspaceId, participantIds: [owner.uid, member.uid] });
  const historyStart = Date.now() - 120000;
  for (let index = 0; index < 65; index += 1) {
    batch.set(db.doc(`messages/history-channel-${index}`), {
      workspaceId, sourceType: 'channel', channelId: `general_${workspaceId}`,
      senderId: owner.uid, clientMessageId: `history-${index}`,
      content: `history channel ${index}`, createdAt: Timestamp.fromMillis(historyStart + index * 1000),
    });
  }
  batch.set(db.doc('messages/history-dm'), {
    workspaceId, sourceType: 'dm', dmRoomId: 'live-dm',
    senderId: member.uid, clientMessageId: 'history-dm',
    content: 'earlier direct message', createdAt: Timestamp.fromMillis(historyStart),
  });
  await batch.commit();

  const [socketPort, vitePort] = await Promise.all([availablePort(), availablePort()]);
  const origin = `http://127.0.0.1:${vitePort}`;
  process.env.VITE_SOCKET_URL = `http://127.0.0.1:${socketPort}`;
  socketProcess = spawn(process.execPath, ['apps/socket-server/dist/index.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(socketPort), SOCKET_HOST: '127.0.0.1', SOCKET_ALLOWED_ORIGINS: origin, FIREBASE_PROJECT_ID: projectId },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  socketProcess.stdout.on('data', (chunk) => { socketOutput += chunk; });
  socketProcess.stderr.on('data', (chunk) => { socketOutput += chunk; });
  await waitForHealth(`http://127.0.0.1:${socketPort}/healthz`);

  vite = await createViteServer({ root: process.cwd(), mode: 'emulator', server: { host: '127.0.0.1', port: vitePort, strictPort: true, hmr: false } });
  await vite.listen();
  browser = await chromium.launch({ headless: true, executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', args: ['--no-sandbox'] });
  ownerPage = await (await browser.newContext()).newPage();
  const memberPage = await (await browser.newContext()).newPage();
  await login(ownerPage, origin, owner.email);
  await login(memberPage, origin, member.email);
  await ownerPage.getByRole('button', { name: '워크스페이스 관리' }).click();
  if (process.env.TALKGO_CAPTURE_UI) await ownerPage.screenshot({ path: resolve(root, '.tmp-ui-management.png') });
  let releaseInvite;
  let notifyInviteStarted;
  const inviteHeld = new Promise((resolve) => { releaseInvite = resolve; });
  const inviteStarted = new Promise((resolve) => { notifyInviteStarted = resolve; });
  await ownerPage.route('**/inviteMember', async (route) => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    notifyInviteStarted();
    await inviteHeld;
    await route.continue();
  });
  await ownerPage.getByLabel('이메일 주소').fill('invite-check@example.com');
  await ownerPage.getByRole('button', { name: '초대 메일 보내기' }).click();
  try {
    await Promise.race([inviteStarted, delay(10000).then(() => { throw new Error('Invite request did not start.'); })]);
    assert.equal(await ownerPage.getByRole('button', { name: '새 공간 만들기' }).isEnabled(), true, 'Workspace creation must stay available while inviting.');
  } finally { releaseInvite(); }
  await ownerPage.getByRole('button', { name: '채팅' }).click();
  assert.equal((await db.doc(`channels/general_${workspaceId}`).get()).get('name'), '전체');
  await visibleOnce(ownerPage, 'history channel 64');
  await ownerPage.getByRole('listitem').filter({ hasText: 'history channel 64' }).getByText('읽음 1명').waitFor();
  await ownerPage.locator('section[aria-labelledby="members-heading"]').getByRole('button', { name: '테스트 멤버' }).click();
  await ownerPage.getByText('● 온라인').waitFor();
  await ownerPage.getByRole('button', { name: '프로필 닫기' }).click();
  await visibleOnce(memberPage, 'history channel 64');
  const reportItem = memberPage.getByRole('listitem').filter({ hasText: 'history channel 64' });
  await reportItem.hover();
  await reportItem.getByRole('button', { name: '신고' }).click();
  const reportDialog = memberPage.getByRole('dialog', { name: '메시지 신고' });
  await reportDialog.getByLabel('신고 사유').selectOption('spam');
  await reportDialog.getByRole('button', { name: '신고하기' }).click();
  await reportDialog.waitFor({ state: 'hidden' });
  await ownerPage.getByRole('button', { name: '워크스페이스 관리' }).click();
  await ownerPage.getByRole('heading', { name: '메시지 신고' }).waitFor();
  const ownerReport = ownerPage.getByRole('listitem').filter({ hasText: 'history channel 64' });
  await ownerReport.getByRole('button', { name: '검토 완료' }).click();
  await ownerReport.getByText('검토 완료').waitFor();
  await ownerPage.getByRole('button', { name: '채팅', exact: true }).click();
  await visibleOnce(ownerPage, 'history channel 64');
  if (process.env.TALKGO_CAPTURE_UI) {
    await ownerPage.screenshot({ path: resolve(root, '.tmp-ui-chat.png') });
    await ownerPage.setViewportSize({ width: 390, height: 844 });
    await ownerPage.screenshot({ path: resolve(root, '.tmp-ui-mobile.png') });
    assert.equal(await ownerPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'Mobile layout must fit the viewport width.');
    await ownerPage.setViewportSize({ width: 1280, height: 720 });
  }
  assert.equal(await ownerPage.getByText('history channel 34', { exact: true }).count(), 0);
  const messageList = ownerPage.getByLabel('메시지 목록');
  await messageList.evaluate((element) => { element.scrollTop = 0; });
  const initialHeight = await messageList.evaluate((element) => element.scrollHeight);
  await ownerPage.getByRole('button', { name: '이전 대화 불러오기' }).click();
  await visibleOnce(ownerPage, 'history channel 34');
  const afterOlder = await messageList.evaluate((element) => ({ top: element.scrollTop, height: element.scrollHeight }));
  assert.ok(afterOlder.height > initialHeight && afterOlder.top > 0, 'Loading older messages should preserve scroll position.');
  await ownerPage.getByRole('button', { name: '이전 대화 불러오기' }).click();
  await visibleOnce(ownerPage, 'history channel 0');
  assert.equal(await ownerPage.getByRole('button', { name: '이전 대화 불러오기' }).count(), 0);

  const channelSource = ownerPage.getByRole('listitem').filter({ hasText: 'history channel 64' });
  await channelSource.getByRole('button', { name: '업무 요청' }).click();
  await ownerPage.getByRole('dialog', { name: '업무 요청 만들기' }).waitFor();
  await ownerPage.keyboard.press('Escape');
  await ownerPage.getByRole('dialog', { name: '업무 요청 만들기' }).waitFor({ state: 'hidden' });
  assert.equal((await db.collection('tasks').get()).size, 0, 'Closing the draft must not create a task.');
  await channelSource.getByRole('button', { name: '업무 요청' }).click();
  await ownerPage.mouse.click(5, 5);
  await ownerPage.getByRole('dialog', { name: '업무 요청 만들기' }).waitFor({ state: 'hidden' });
  assert.equal((await db.collection('tasks').get()).size, 0, 'Clicking outside the dialog must not create a task.');
  await channelSource.getByRole('button', { name: '업무 요청' }).click();
  let taskDialog = ownerPage.getByRole('dialog', { name: '업무 요청 만들기' });
  if (process.env.TALKGO_CAPTURE_UI) await ownerPage.screenshot({ path: resolve(root, '.tmp-ui-modal.png') });
  const dialogBounds = await taskDialog.boundingBox();
  const submitBounds = await taskDialog.getByRole('button', { name: '업무 요청 저장' }).boundingBox();
  assert.ok(dialogBounds && submitBounds && submitBounds.y + submitBounds.height <= dialogBounds.y + dialogBounds.height - 4, 'Task submit action must remain visible in a short dialog.');
  assert.equal(await taskDialog.getByLabel('업무 제목').inputValue(), '');
  assert.equal(await taskDialog.getByLabel('요청자').inputValue(), owner.uid);
  await taskDialog.getByLabel('요청자').selectOption(member.uid);
  assert.equal(await taskDialog.getByLabel('요청자').inputValue(), member.uid);
  await taskDialog.getByLabel('요청자').selectOption(owner.uid);
  assert.equal(await taskDialog.getByLabel('완료 후 검수').inputValue(), '');
  assert.equal(await taskDialog.getByText('로컬 문장 기반 초안입니다. AI 생성 결과는 아닙니다.').count(), 0);
  await taskDialog.getByRole('button', { name: /history channel 64.*AI 사용 없음/ }).click();
  assert.equal(await taskDialog.getByLabel('업무 제목').inputValue(), 'history channel 64');
  await taskDialog.getByLabel('업무 제목').fill('');
  await taskDialog.getByRole('button', { name: 'AI 제목 제안받기' }).click();
  await taskDialog.getByText('로컬 문장 기반 초안입니다. AI 생성 결과는 아닙니다.').waitFor({ timeout: 60000 });
  await taskDialog.getByRole('button', { name: /history channel 64.*선택한 메시지에서 가져온 초안/ }).click();
  assert.equal(await taskDialog.getByLabel('업무 제목').inputValue(), 'history channel 64');
  assert.equal((await db.collection('tasks').get()).size, 0, 'Choosing a suggestion must not create a task.');
  if (process.env.TALKGO_CAPTURE_TASK_DIALOG) {
    await taskDialog.screenshot({ path: resolve(root, '.tmp-day18-dialog.png') });
    await ownerPage.setViewportSize({ width: 390, height: 844 });
    await taskDialog.screenshot({ path: resolve(root, '.tmp-day18-dialog-mobile.png') });
    await ownerPage.setViewportSize({ width: 1280, height: 720 });
  }
  const dueLocal = await ownerPage.evaluate(() => {
    const now = new Date();
    const nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 10);
    return new Date(nextDay.getTime() - nextDay.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  await taskDialog.getByLabel('업무 제목').fill('고객 요청 정리');
  await taskDialog.getByLabel('설명').fill('디자인 확인 항목을 정리합니다.');
  await taskDialog.getByLabel('담당자').selectOption({ label: member.displayName });
  await chooseDue(taskDialog, dueLocal);
  await taskDialog.getByLabel('예상 작업 시간').selectOption('90');
  await taskDialog.getByRole('button', { name: '업무 요청 저장' }).click();
  await ownerPage.getByText('업무 요청이 저장되었습니다.').waitFor({ timeout: 60000 });
  const channelTasks = await db.collection('tasks').get();
  assert.equal(channelTasks.size, 1);
  assert.equal(channelTasks.docs[0].get('sourceMessageId'), 'history-channel-64');
  assert.equal(channelTasks.docs[0].get('requesterId'), owner.uid);
  assert.equal(channelTasks.docs[0].get('assigneeId'), member.uid);
  assert.equal(channelTasks.docs[0].get('title'), '고객 요청 정리');
  assert.equal(channelTasks.docs[0].get('description'), '디자인 확인 항목을 정리합니다.');
  assert.equal(channelTasks.docs[0].get('status'), 'REQUESTED');
  assert.equal(channelTasks.docs[0].get('estimatedMinutes'), 90);
  assert.equal(channelTasks.docs[0].get('reviewRequired'), false);

  await ownerPage.getByRole('button', { name: '캘린더' }).click();
  const requestedEvent = ownerPage.getByTitle(/^고객 요청 정리 ·/).first();
  await requestedEvent.waitFor();
  assert.equal(await requestedEvent.evaluate((element) => getComputedStyle(element).borderTopStyle), 'dashed');
  await ownerPage.getByRole('button', { name: '내 담당 업무' }).click();
  assert.equal(await ownerPage.getByTitle(/^고객 요청 정리 ·/).count(), 0);
  await ownerPage.getByRole('button', { name: '팀 전체 일정' }).click();
  await requestedEvent.waitFor();
  if (process.env.TALKGO_CAPTURE_UI) await ownerPage.screenshot({ path: resolve(root, '.tmp-ui-calendar.png') });
  await ownerPage.getByRole('button', { name: '채팅' }).click();

  await memberPage.getByRole('button', { name: '업무 보드' }).click();
  if (process.env.TALKGO_CAPTURE_UI) await memberPage.screenshot({ path: resolve(root, '.tmp-ui-board.png') });
  const memberTaskCard = memberPage.getByRole('article').filter({ hasText: '고객 요청 정리' });
  await memberTaskCard.getByText('요청 테스트 방장').waitFor();
  await memberTaskCard.getByText('담당 테스트 멤버').waitFor();
  await memberTaskCard.getByText('등록 테스트 방장').waitFor();
  await memberPage.getByRole('region', { name: '요청 대기' }).getByRole('article').filter({ hasText: '고객 요청 정리' }).waitFor();
  await memberPage.getByRole('button', { name: '내 담당 업무' }).click();
  await memberTaskCard.waitFor();
  await memberPage.getByRole('button', { name: '내가 요청한 업무' }).click();
  await memberPage.getByText('조건에 맞는 업무가 없습니다. 범위나 검색어를 바꿔 보세요.').waitFor();
  await memberPage.getByRole('button', { name: '팀 전체' }).click();
  await memberPage.getByRole('searchbox', { name: '업무 제목 검색' }).fill('없는 제목');
  await memberTaskCard.waitFor({ state: 'hidden' });
  await memberPage.getByRole('searchbox', { name: '업무 제목 검색' }).fill('고객 요청');
  await memberTaskCard.waitFor();
  await memberPage.getByRole('searchbox', { name: '업무 제목 검색' }).fill('');
  assert.equal(await memberTaskCard.getByText(/@example\.com/).count(), 0);
  await memberTaskCard.getByRole('button', { name: '마감 변경 제안' }).click();
  const proposedLocal = await memberPage.evaluate(() => {
    const nextDate = new Date(Date.now() + 2 * 86400000);
    return new Date(nextDate.getTime() - nextDate.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  await memberTaskCard.getByLabel('새 마감 날짜·시간').fill(proposedLocal);
  await memberTaskCard.getByRole('button', { name: '제안 보내기' }).click();
  await memberTaskCard.getByText('제안된 마감').waitFor();
  assert.equal((await db.doc(`tasks/${channelTasks.docs[0].id}`).get()).get('dueDate').toDate().toISOString(), channelTasks.docs[0].get('dueDate').toDate().toISOString(), 'Proposing must preserve the original due date.');
  await ownerPage.getByRole('button', { name: '업무 보드' }).click();
  const ownerTaskCard = ownerPage.getByRole('article').filter({ hasText: '고객 요청 정리' });
  await ownerTaskCard.waitFor();
  await ownerPage.getByRole('button', { name: '내 담당 업무' }).click();
  await ownerTaskCard.waitFor({ state: 'hidden' });
  await ownerPage.getByRole('button', { name: '내가 요청한 업무' }).click();
  await ownerTaskCard.waitFor();
  await ownerPage.getByRole('button', { name: '팀 전체' }).click();
  await ownerTaskCard.getByRole('button', { name: '변경 승인' }).click();
  await ownerTaskCard.getByText('제안된 마감').waitFor({ state: 'hidden' });
  await memberTaskCard.getByRole('button', { name: '수락', exact: true }).click();
  await memberTaskCard.getByText('수락됨', { exact: true }).waitFor();
  await memberPage.getByRole('region', { name: '수락·진행' }).getByRole('article').filter({ hasText: '고객 요청 정리' }).waitFor();
  assert.equal((await db.doc(`tasks/${channelTasks.docs[0].id}`).get()).get('status'), 'ACCEPTED');
  await memberTaskCard.getByRole('button', { name: '진행 시작' }).click();
  await memberTaskCard.getByText('진행 중', { exact: true }).waitFor();
  await memberTaskCard.getByRole('button', { name: '마감 변경 제안' }).click();
  const progressLocal = await memberPage.evaluate(() => {
    const nextDate = new Date(Date.now() + 3 * 86400000);
    return new Date(nextDate.getTime() - nextDate.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  await memberTaskCard.getByLabel('새 마감 날짜·시간').fill(progressLocal);
  await memberTaskCard.getByRole('button', { name: '제안 보내기' }).click();
  await memberTaskCard.getByText('제안된 마감').waitFor();
  assert.equal((await db.doc(`tasks/${channelTasks.docs[0].id}`).get()).get('dueDate').toDate().toISOString(), new Date(proposedLocal).toISOString(), 'In-progress proposal must preserve the confirmed date.');
  await ownerTaskCard.getByRole('button', { name: '변경 승인' }).click();
  await ownerTaskCard.getByText('제안된 마감').waitFor({ state: 'hidden' });
  assert.equal((await db.doc(`tasks/${channelTasks.docs[0].id}`).get()).get('status'), 'IN_PROGRESS');
  assert.equal((await db.doc(`tasks/${channelTasks.docs[0].id}`).get()).get('dueDate').toDate().toISOString(), new Date(progressLocal).toISOString());
  await memberTaskCard.getByRole('button', { name: '이력 보기' }).click();
  await memberTaskCard.getByText('업무 요청 생성', { exact: true }).waitFor();
  await memberTaskCard.getByText('업무 진행 시작', { exact: true }).waitFor();
  assert.equal(await memberTaskCard.getByText('마감 변경 승인', { exact: true }).count(), 2);
  await ownerPage.getByRole('button', { name: '캘린더' }).click();
  const acceptedEvent = ownerPage.getByTitle(/^고객 요청 정리 ·/).first();
  await acceptedEvent.waitFor();
  assert.equal(await acceptedEvent.evaluate((element) => getComputedStyle(element).borderTopStyle), 'solid');
  await ownerPage.getByRole('button', { name: '채팅' }).click();
  await memberPage.getByRole('button', { name: '채팅' }).click();

  await send(ownerPage, 'owner channel message');
  await visibleOnce(ownerPage, 'owner channel message');
  await visibleOnce(memberPage, 'owner channel message');
  await send(memberPage, 'member channel reply');
  await visibleOnce(ownerPage, 'member channel reply');
  await ownerPage.getByRole('textbox', { name: '메시지 입력' }).fill('typing in channel');
  await memberPage.getByText('테스트 방장님이 입력 중…').waitFor();
  await ownerPage.getByRole('textbox', { name: '메시지 입력' }).fill('');
  await memberPage.getByText('테스트 방장님이 입력 중…').waitFor({ state: 'hidden' });
  await ownerPage.getByRole('textbox', { name: '메시지 입력' }).fill('typing before outage');
  await memberPage.getByText('테스트 방장님이 입력 중…').waitFor();
  await ownerPage.context().setOffline(true);
  await ownerPage.getByText('오프라인').waitFor({ timeout: 10000 });
  await memberPage.getByText('테스트 방장님이 입력 중…').waitFor({ state: 'hidden', timeout: 10000 });
  await ownerPage.getByRole('textbox', { name: '메시지 입력' }).fill('owner draft after outage');
  assert.equal(await ownerPage.getByRole('button', { name: '전송', exact: true }).isDisabled(), true);
  for (let index = 0; index < 35; index += 1) {
    const content = `offline gap ${index}`;
    await send(memberPage, content);
    await memberPage.getByRole('listitem').filter({ hasText: content }).getByText('전송됨').waitFor();
  }
  await ownerPage.context().setOffline(false);
  await ownerPage.getByText('실시간 연결됨').waitFor({ timeout: 30000 });
  await visibleOnce(ownerPage, 'offline gap 0');
  await visibleOnce(ownerPage, 'offline gap 34');
  assert.equal(await ownerPage.getByText(/^offline gap \d+$/).count(), 35, 'All missed messages should be restored exactly once.');
  assert.equal(await ownerPage.getByRole('textbox', { name: '메시지 입력' }).inputValue(), 'owner draft after outage');
  await ownerPage.getByRole('button', { name: '전송', exact: true }).click();
  await visibleOnce(memberPage, 'owner draft after outage');
  await ownerPage.goto('about:blank');
  await send(memberPage, 'message while owner away');
  await ownerPage.goto(`${origin}/workspace`);
  await ownerPage.getByRole('button', { name: '채팅', exact: true }).click();
  await visibleOnce(ownerPage, 'message while owner away');

  await ownerPage.locator('section[aria-labelledby="dm-heading"]').getByRole('button', { name: member.displayName }).click();
  await memberPage.locator('section[aria-labelledby="dm-heading"]').getByRole('button', { name: owner.displayName }).click();
  await visibleOnce(ownerPage, 'earlier direct message');
  await visibleOnce(memberPage, 'earlier direct message');
  await ownerPage.getByRole('listitem').filter({ hasText: 'earlier direct message' }).getByRole('button', { name: '업무 요청' }).click();
  taskDialog = ownerPage.getByRole('dialog', { name: '업무 요청 만들기' });
  assert.equal(await taskDialog.getByLabel('업무 제목').inputValue(), '', 'DM text must not become a public task title.');
  await taskDialog.getByText('earlier direct message', { exact: true }).first().waitFor();
  await taskDialog.getByRole('button', { name: /earlier direct message.*AI 사용 없음/ }).click();
  assert.equal(await taskDialog.getByLabel('업무 제목').inputValue(), 'earlier direct message');
  await taskDialog.getByLabel('업무 제목').fill('비공개 대화 후속 업무');
  await taskDialog.getByLabel('담당자').selectOption({ label: member.displayName });
  await chooseDue(taskDialog, dueLocal, true);
  await taskDialog.getByLabel('완료 후 검수').selectOption('2');
  await taskDialog.getByRole('button', { name: '업무 요청 저장' }).click();
  await ownerPage.getByText('업무 요청이 저장되었습니다.').waitFor({ timeout: 60000 });
  const dmTask = (await db.collection('tasks').where('sourceMessageId', '==', 'history-dm').get()).docs[0];
  assert.ok(dmTask);
  assert.equal(dmTask.get('sourceType'), 'dm');
  assert.equal(dmTask.get('reviewRequired'), true);
  assert.equal(dmTask.get('reviewWorkingDays'), 2);
  assert.equal('content' in dmTask.data(), false);
  await memberPage.getByRole('button', { name: '업무 보드' }).click();
  const dmTaskCard = memberPage.getByRole('article').filter({ hasText: '비공개 대화 후속 업무' });
  await dmTaskCard.getByRole('button', { name: '거절', exact: true }).click();
  await dmTaskCard.getByText('거절됨', { exact: true }).waitFor();
  assert.equal((await db.doc(`tasks/${dmTask.id}`).get()).get('status'), 'DECLINED');
  await ownerPage.getByRole('listitem').filter({ hasText: 'earlier direct message' }).getByRole('button', { name: '업무 요청' }).click();
  taskDialog = ownerPage.getByRole('dialog', { name: '업무 요청 만들기' });
  await taskDialog.getByLabel('업무 제목').fill('검수 요청 업무');
  await taskDialog.getByLabel('담당자').selectOption({ label: member.displayName });
  await chooseDue(taskDialog, dueLocal);
  await taskDialog.getByLabel('완료 후 검수').selectOption('2');
  await taskDialog.getByRole('button', { name: '업무 요청 저장' }).click();
  const reviewTaskCard = memberPage.getByRole('article').filter({ hasText: '검수 요청 업무' });
  await reviewTaskCard.getByRole('button', { name: '수락', exact: true }).click();
  await reviewTaskCard.getByRole('button', { name: '진행 시작' }).click();
  await reviewTaskCard.getByRole('button', { name: '검수 요청' }).click();
  await reviewTaskCard.getByText('검수 요청됨', { exact: true }).waitFor();
  assert.equal(await reviewTaskCard.getByRole('button', { name: '검수 요청' }).count(), 0);
  const reviewTask = (await db.collection('tasks').where('title', '==', '검수 요청 업무').get()).docs[0];
  assert.equal(reviewTask.get('status'), 'REVIEW_PENDING');
  assert.equal(reviewTask.get('reviewCycle'), 1);
  assert.equal(reviewTask.get('reviewWorkingDays'), 2);
  assert.ok(reviewTask.get('reviewSubmittedAt'));
  assert.ok(reviewTask.get('reviewDeadlineAt'));
  assert.ok(reviewTask.get('reviewDeadlineAt').toMillis() > reviewTask.get('reviewSubmittedAt').toMillis());
  await ownerPage.getByRole('button', { name: '캘린더' }).click();
  await ownerPage.getByRole('button', { name: '내가 검수할 업무' }).click();
  const seoulMonth = (date) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric' }).formatToParts(date);
    return Number(parts.find((part) => part.type === 'year').value) * 12 + Number(parts.find((part) => part.type === 'month').value);
  };
  const monthShift = seoulMonth(reviewTask.get('reviewDeadlineAt').toDate()) - seoulMonth(new Date());
  for (let index = 0; index < Math.abs(monthShift); index += 1) await ownerPage.getByRole('button', { name: monthShift > 0 ? '다음 달' : '이전 달' }).click();
  await ownerPage.getByTitle(/^검수 · 검수 요청 업무 ·/).first().waitFor();
  await ownerPage.getByRole('button', { name: '업무 보드' }).click();
  const requesterReviewCard = ownerPage.getByRole('article').filter({ hasText: '검수 요청 업무' });
  await requesterReviewCard.getByText('담당자가 검수를 요청했습니다.').waitFor();
  await ownerPage.getByRole('button', { name: /^알림/ }).click();
  await ownerPage.getByRole('dialog', { name: '알림 센터' }).getByText('검수 요청이 도착했습니다.').click();
  await ownerPage.getByRole('dialog', { name: '알림 센터' }).waitFor({ state: 'hidden' });
  const submissionNotice = (await db.collection('notifications').where('taskId', '==', reviewTask.id).where('type', '==', 'REVIEW_SUBMITTED').get()).docs[0];
  assert.ok(submissionNotice.get('readAt'), 'Opening a notification must mark it read.');
  await requesterReviewCard.getByText(/검수 기한/).first().waitFor();
  await requesterReviewCard.getByRole('button', { name: '이력 보기' }).click();
  await requesterReviewCard.getByText('검수 요청 제출', { exact: true }).waitFor();
  await requesterReviewCard.getByText('검수 기간 2근무일 · 1회차').waitFor();
  await requesterReviewCard.getByRole('button', { name: '반려하기' }).click();
  await requesterReviewCard.getByLabel('반려 사유').fill('검수 항목을 다시 확인해 주세요.');
  await requesterReviewCard.getByRole('button', { name: '반려 사유 보내기' }).click();
  await requesterReviewCard.getByText('재작업 요청됨').waitFor();
  await reviewTaskCard.getByText('검수 항목을 다시 확인해 주세요.').waitFor();
  assert.equal((await db.doc(`tasks/${reviewTask.id}`).get()).get('status'), 'REWORK');
  await reviewTaskCard.getByRole('button', { name: '재제출' }).click();
  await requesterReviewCard.getByText('검수 요청됨').waitFor();
  await requesterReviewCard.getByText('검수 재제출', { exact: true }).waitFor();
  const resubmittedReview = await db.doc(`tasks/${reviewTask.id}`).get();
  assert.equal(resubmittedReview.get('reviewCycle'), 2);
  assert.ok(resubmittedReview.get('reviewDeadlineAt').toMillis() > reviewTask.get('reviewDeadlineAt').toMillis());
  await requesterReviewCard.getByRole('button', { name: '검수 승인' }).click();
  await requesterReviewCard.getByText('요청자가 검수를 승인했습니다.').waitFor();
  assert.equal((await db.doc(`tasks/${reviewTask.id}`).get()).get('completionReason'), 'APPROVED');
  const timeoutRef = db.collection('tasks').doc();
  await timeoutRef.set({ ...reviewTask.data(), title: '검수 자동 완료 화면 확인', reviewSubmittedAt: Timestamp.fromMillis(Date.now() - 120000), reviewDeadlineAt: Timestamp.fromMillis(Date.now() - 60000), updatedAt: Timestamp.now() });
  const timeoutCard = ownerPage.getByRole('article').filter({ hasText: '검수 자동 완료 화면 확인' });
  await timeoutCard.getByText('검수 요청됨', { exact: true }).waitFor();
  assert.equal((await completeOverdueReviews(db)).completed, 1);
  await timeoutCard.getByText('검수 기한이 지나 자동 완료되었습니다.').waitFor();
  await timeoutCard.getByRole('button', { name: '이력 보기' }).click();
  await timeoutCard.getByText('검수 기한 경과 자동 완료').waitFor();
  await timeoutCard.getByText(/^시스템 ·/).waitFor();
  await memberPage.getByRole('article').filter({ hasText: '검수 자동 완료 화면 확인' }).getByText('검수 기한이 지나 자동 완료되었습니다.').waitFor();
  await memberPage.getByRole('button', { name: /^알림/ }).click();
  await memberPage.getByRole('dialog', { name: '알림 센터' }).getByText('검수 기한이 지나 업무가 자동 완료되었습니다.').click();
  await memberPage.getByRole('dialog', { name: '알림 센터' }).waitFor({ state: 'hidden' });
  const completionNotice = (await db.collection('notifications').where('taskId', '==', timeoutRef.id).where('recipientId', '==', member.uid).get()).docs[0];
  assert.ok(completionNotice.get('readAt'), 'The assignee must receive and read timeout completion.');
  const noReviewTaskCard = memberPage.getByRole('article').filter({ hasText: '고객 요청 정리' });
  await noReviewTaskCard.getByRole('button', { name: '완료하기' }).click();
  await noReviewTaskCard.getByText('검수 없이 완료한 업무입니다.').waitFor();
  assert.equal((await db.doc(`tasks/${channelTasks.docs[0].id}`).get()).get('completionReason'), 'NO_REVIEW');
  await ownerPage.getByRole('button', { name: '채팅' }).click();
  await memberPage.getByRole('button', { name: '채팅' }).click();
  await ownerPage.getByText('실시간 연결됨').waitFor();
  await memberPage.getByText('실시간 연결됨').waitFor();
  await ownerPage.getByRole('textbox', { name: '메시지 입력' }).fill('typing in DM');
  await memberPage.getByText('테스트 방장님이 입력 중…').waitFor();
  await ownerPage.getByRole('textbox', { name: '메시지 입력' }).fill('');
  await memberPage.getByText('테스트 방장님이 입력 중…').waitFor({ state: 'hidden' });
  await send(ownerPage, 'owner direct message');
  await visibleOnce(memberPage, 'owner direct message');
  await ownerPage.getByRole('button', { name: '전체' }).click();
  await ownerPage.getByText('실시간 연결됨').waitFor();
  await send(memberPage, 'member direct reply');
  await visibleOnce(memberPage, 'member direct reply');
  assert.equal(await ownerPage.getByText('member direct reply', { exact: true }).count(), 0, 'DM leaked into channel view.');
  await ownerPage.locator('section[aria-labelledby="dm-heading"]').getByRole('button', { name: member.displayName }).click();
  await visibleOnce(ownerPage, 'owner direct message');
  await ownerPage.getByText('실시간 연결됨').waitFor();
  await ownerPage.reload();
  await ownerPage.getByRole('button', { name: '채팅', exact: true }).click();
  await ownerPage.getByText('실시간 연결됨').waitFor();
  await visibleOnce(ownerPage, 'offline gap 34');
  assert.ok((await db.collection('messages').get()).size >= 70);

  const untilNextMinute = 60000 - (Date.now() % 60000);
  if (untilNextMinute < 10000) await delay(untilNextMinute + 50);
  const quotaRef = db.doc(`chatRateLimits/${owner.uid}`);
  const quotaWindow = Math.floor(Date.now() / 60000) * 60000;
  await quotaRef.set({ windowStart: quotaWindow, count: 60 });
  const beforeLimitedSend = (await db.collection('messages').get()).size;
  await ownerPage.getByRole('textbox', { name: '메시지 입력' }).fill('rate limit retry sample');
  await ownerPage.getByRole('button', { name: '전송', exact: true }).click();
  const limitedMessage = ownerPage.getByRole('listitem').filter({ hasText: 'rate limit retry sample' });
  await limitedMessage.getByText('전송 실패').waitFor();
  await ownerPage.getByText(/1분에 최대 60개까지 보낼 수 있습니다/).waitFor();
  assert.equal((await db.collection('messages').get()).size, beforeLimitedSend);
  await quotaRef.set({ windowStart: quotaWindow - 60000, count: 60 });
  await limitedMessage.getByRole('button', { name: '다시 시도' }).click();
  await limitedMessage.getByText('전송됨').waitFor();
  assert.equal((await db.collection('messages').get()).size, beforeLimitedSend + 1);

  const calendarNow = Timestamp.now();
  const calendarDue = Timestamp.fromMillis(calendarNow.toMillis() + 2 * 86400000);
  const calendarBatch = db.batch();
  for (let index = 0; index < 6; index += 1) {
    calendarBatch.set(db.doc(`tasks/calendar-crowded-${index}`), {
      workspaceId, title: `캘린더 혼잡 ${index + 1}`, status: 'ACCEPTED',
      requesterId: owner.uid, assigneeId: member.uid, reviewRequired: false,
      createdAt: calendarNow, dueDate: calendarDue,
    });
  }
  await calendarBatch.commit();
  await ownerPage.getByRole('button', { name: '캘린더' }).click();
  await ownerPage.getByText(/\+\d+개 더보기/).first().click();
  const dayDialog = ownerPage.locator('[role="dialog"][data-date]');
  await dayDialog.waitFor();
  if (process.env.TALKGO_CAPTURE_UI) await ownerPage.screenshot({ path: resolve(root, '.tmp-ui-calendar-more.png') });
  for (let index = 0; index < 6; index += 1) await dayDialog.getByText(`캘린더 혼잡 ${index + 1}`, { exact: true }).waitFor();
  await dayDialog.getByRole('button').first().click();
  await dayDialog.waitFor({ state: 'hidden' });
  assert.deepEqual(browserErrors, []);
  console.log('PASS: two Chrome sessions verified board scopes, search, task progress, review notifications, live messages, rate limit retry, and calendar overflow.');
} catch (error) {
  console.error('Live chat browser state:', { url: ownerPage?.url(), browserErrors, body: (await ownerPage?.locator('body').innerText().catch(() => ''))?.slice(0, 1400) });
  throw error;
} finally {
  await browser?.close();
  await vite?.close();
  if (socketProcess && socketProcess.exitCode === null) socketProcess.kill();
  await deleteApp(admin);
}
