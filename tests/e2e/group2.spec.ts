import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';

function address(prefix: string): string {
  return `${prefix}-${randomUUID()}@example.com`;
}

async function codeFor(request: APIRequestContext, email: string): Promise<string> {
  const response = await request.get(`/test/emails?to=${encodeURIComponent(email)}`);
  expect(response.status()).toBe(200);
  const mails = (await response.json()) as { text: string }[];
  expect(mails.length).toBeGreaterThan(0);
  const match = /\b(\d{6})\b/.exec(mails[mails.length - 1].text);
  expect(match).toBeTruthy();
  return match![1];
}

async function apiAccount(request: APIRequestContext, name: string): Promise<{ email: string; userId: string; token: string }> {
  const email = address(name.toLowerCase());
  const signup = await request.post('/api/signup', {
    data: { email, password: 'password1', displayName: name },
  });
  expect(signup.status()).toBe(201);
  const { userId } = (await signup.json()) as { userId: string };
  const code = await codeFor(request, email);
  const confirmed = await request.post('/api/signup/confirm', { data: { email, code } });
  expect(confirmed.status()).toBe(200);
  const signin = await request.post('/api/signin', { data: { email, password: 'password1' } });
  expect(signin.status()).toBe(200);
  const { token } = (await signin.json()) as { token: string };
  return { email, userId, token };
}

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/signin');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('password1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/$/);
}

test.skip(!process.env.DATABASE_URL, 'group 2 needs Postgres');

test('a signed-in person creates a private table, fills it with AI players and plays', async ({ page, request }) => {
  const email = address('browser');
  await page.goto('/signup');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('password1');
  await page.getByLabel('Display name').fill('Browser');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page.getByLabel('Code')).toBeVisible();
  const code = await codeFor(request, email);
  await page.getByLabel('Code').fill(code);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.waitForURL(/signin/);
  await signIn(page, email);

  await page.getByRole('button', { name: 'Create private table' }).click();
  await page.waitForURL(/\/tables\/t\d+/);
  await expect(page.getByRole('heading', { name: 'Private table' })).toBeVisible();
  for (let i = 0; i < 3; i++) {
    await page.getByRole('button', { name: 'Add AI player' }).click();
  }
  await expect(page.getByRole('list', { name: 'seats' }).getByText('AI player', { exact: true })).toHaveCount(3);
  await page.getByRole('button', { name: 'Start match' }).click();
  await page.waitForURL(/\/play\/t\d+\?token=/);
  await expect(page.locator('.hand-card')).toHaveCount(27);

  const deadline = Date.now() + 150_000;
  let status = '';
  while (Date.now() < deadline) {
    status = (await page.getByRole('status', { name: 'turn' }).textContent()) || '';
    if (status === 'Hand over' || status === 'Match over') break;
    if (status === 'Your turn') {
      await page.getByRole('button', { name: 'Hint' }).click();
      const selected = await page.locator('.hand-card[aria-pressed="true"]').count();
      if (selected > 0) await page.getByRole('button', { name: 'Play' }).click();
      else await page.getByRole('button', { name: 'Pass' }).click();
      await page.waitForTimeout(180);
    } else {
      await page.waitForTimeout(120);
    }
  }
  expect(['Hand over', 'Match over']).toContain(status);
  await expect(page.locator('.seat-place').filter({ hasText: '1st' })).toHaveCount(1);
});

test('invitations arrive and disappear on the signed-in home page without a reload', async ({ page, request }) => {
  const creator = await apiAccount(request, 'Creator');
  const invitee = await apiAccount(request, 'Invitee');
  await signIn(page, invitee.email);
  await expect(page.getByRole('list', { name: 'Invitations' })).toBeVisible();
  await expect(page.getByText('No invitations.')).toBeVisible();

  const created = await request.post('/api/tables', {
    headers: { authorization: `Bearer ${creator.token}` },
    data: { private: true },
  });
  expect(created.status()).toBe(201);
  const table = (await created.json()) as { tableId: string };
  const invited = await request.post(`/api/tables/${table.tableId}/invite`, {
    headers: { authorization: `Bearer ${creator.token}` },
    data: { email: invitee.email },
  });
  expect(invited.status()).toBe(200);
  const invitationLink = page.getByRole('list', { name: 'Invitations' }).getByRole('link', { name: 'Creator' });
  await expect(invitationLink).toBeVisible({ timeout: 10_000 });

  await invitationLink.click();
  await page.waitForURL(new RegExp(`/tables/${table.tableId}`));
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.getByRole('list', { name: 'seats' }).getByText('Invitee', { exact: true })).toBeVisible();

  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Creator' })).toBeVisible();

  for (let seat = 1; seat <= 2; seat++) {
    const response = await request.post(`/api/tables/${table.tableId}/seats/${seat + 1}/ai`, {
      headers: { authorization: `Bearer ${creator.token}` },
      data: { kind: 'model' },
    });
    expect(response.status()).toBe(200);
  }
  // Seat 2 is the lowest free seat after the invitee joined in seat 1.
  const started = await request.post(`/api/tables/${table.tableId}/start`, {
    headers: { authorization: `Bearer ${creator.token}` },
    data: {},
  });
  expect(started.status()).toBe(200);
  await expect(page.getByText('No invitations.')).toBeVisible({ timeout: 10_000 });
});