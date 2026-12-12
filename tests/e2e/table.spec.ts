import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { deckWith } from '../helpers/deck.js';

async function startTable(page: Page, name = 'Alice'): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Display name').fill(name);
  await page.getByRole('button', { name: 'Start a table with three bots' }).click();
  await page.waitForURL(/\/play\/t\d+\?token=/);
  await expect(page.locator('.hand-card')).toHaveCount(27);
}

test('a person plays a whole hand against three built-in bots', async ({ page }) => {
  await startTable(page);
  await expect(page.getByRole('region', { name: 'you', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'partner' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'next opponent' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'previous opponent' })).toBeVisible();
  await expect(page.getByRole('status', { name: 'levels' })).toHaveText('Your team: 2. Other team: 2.');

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
  await expect(page.locator('.seat-place').filter({ hasText: '4th' })).toHaveCount(1);
});

test('seats, cards and buttons keep their places on desktop and phone', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await startTable(page);

  const centers = await page.getByRole('region').evaluateAll((elements) =>
    Object.fromEntries(
      elements
        .filter((element) => ['you', 'partner', 'next opponent', 'previous opponent'].includes(element.getAttribute('aria-label') || ''))
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return [element.getAttribute('aria-label'), { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }];
        }),
    ),
  );
  expect(centers.partner.y).toBeLessThan(centers['previous opponent'].y);
  expect(centers.partner.y).toBeLessThan(centers['next opponent'].y);
  expect(centers.you.y).toBeGreaterThan(centers['previous opponent'].y);
  expect(centers.you.y).toBeGreaterThan(centers['next opponent'].y);
  expect(centers['next opponent'].x).toBeGreaterThan(640);
  expect(centers['previous opponent'].x).toBeLessThan(640);
  expect(centers.partner.x).toBeGreaterThan(centers['previous opponent'].x);
  expect(centers.partner.x).toBeLessThan(centers['next opponent'].x);

  const actionBox = await page.locator('.actions').boundingBox();
  expect(actionBox).toBeTruthy();
  expect(Math.abs(actionBox!.x + actionBox!.width / 2 - 640)).toBeLessThanOrEqual(10);

  const before = await Promise.all(
    ['you', 'partner', 'next opponent', 'previous opponent'].map((name) =>
      page.getByRole('region', { name, exact: true }).boundingBox(),
    ),
  );
  const handBefore = await page.getByRole('region', { name: 'your hand', exact: true }).boundingBox();
  const actionsBefore = await page.locator('.actions').boundingBox();

  // Let the table move through a few states while the layout must stay still.
  const turn = await page.getByRole('status', { name: 'turn' }).textContent();
  if (turn === 'Your turn') {
    await page.getByRole('button', { name: 'Hint' }).click();
    await page.getByRole('button', { name: 'Play' }).click();
  }
  await page.waitForTimeout(1500);
  const after = await Promise.all(
    ['you', 'partner', 'next opponent', 'previous opponent'].map((name) =>
      page.getByRole('region', { name, exact: true }).boundingBox(),
    ),
  );
  for (let i = 0; i < before.length; i++) {
    expect(Math.abs(before[i]!.x - after[i]!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(before[i]!.y - after[i]!.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(before[i]!.width - after[i]!.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(before[i]!.height - after[i]!.height)).toBeLessThanOrEqual(2);
  }
  const handAfter = await page.getByRole('region', { name: 'your hand', exact: true }).boundingBox();
  const actionsAfter = await page.locator('.actions').boundingBox();
  expect(Math.abs(handBefore!.y - handAfter!.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(actionsBefore!.y - actionsAfter!.y)).toBeLessThanOrEqual(2);

  await page.setViewportSize({ width: 390, height: 844 });
  const cardsBeforeReload = await page.locator('.hand-card').count();
  await page.reload();
  await expect(page.locator('.hand-card')).toHaveCount(cardsBeforeReload);
  const phoneRegions = await page.getByRole('region').evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { name: element.getAttribute('aria-label'), left: rect.left, right: rect.right };
    }),
  );
  expect(Math.min(...phoneRegions.map((region) => region.left))).toBeLessThanOrEqual(12);
  expect(Math.max(...phoneRegions.map((region) => region.right))).toBeGreaterThanOrEqual(390 - 12);
  const gaps = await page.locator('.hand-card').evaluateAll((elements) => {
    const rows = new Map<number, DOMRect[]>();
    for (const element of elements) {
      const rect = element.getBoundingClientRect();
      const key = Math.round(rect.top);
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key)!.push(rect);
    }
    let smallest = Infinity;
    for (const rects of rows.values()) {
      rects.sort((a, b) => a.left - b.left);
      for (let i = 1; i < rects.length; i++) smallest = Math.min(smallest, rects[i].left - rects[i - 1].right);
    }
    return smallest;
  });
  expect(gaps).toBeGreaterThanOrEqual(8);
});

test('English and Chinese switch instantly and persist', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.getByRole('button', { name: '中文' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page.getByRole('button', { name: 'English' })).toBeVisible();
  await expect(page.getByRole('link', { name: '关于' })).toBeVisible();
  await expect(page.getByLabel('昵称')).toBeVisible();
  await expect(page.getByRole('button', { name: '和三个机器人开一桌' })).toBeVisible();

  await page.getByLabel('昵称').fill('小明');
  await page.getByRole('button', { name: '和三个机器人开一桌' }).click();
  await page.waitForURL(/\/play\//);
  await expect(page.locator('.hand-card')).toHaveCount(27);
  await expect(page.getByRole('button', { name: '出牌' })).toBeVisible();
  await expect(page.getByRole('button', { name: '过' })).toBeVisible();
  await expect(page.getByRole('button', { name: '提示' })).toBeVisible();
  await expect(page.getByRole('region', { name: '我的手牌' })).toBeVisible();
  await expect(page.getByRole('status', { name: '回合' })).toBeVisible();
  await expect(page.getByRole('status', { name: '级别' })).toHaveText('我方：2。对方：2。');
  const firstName = await page.locator('.hand-card').first().getAttribute('aria-label');
  expect(firstName).toMatch(/黑桃|红桃|梅花|方块|小王|大王/);

  await page.locator('.hand-card').first().click();
  await expect(page.locator('.hand-card').first()).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('.hand-card').first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('button', { name: '中文' })).toBeVisible();
});

test('ten-card plays fit in a seat on a phone', async ({ page, request }) => {
  const cards = ['9S', '9S', '9H', '9H', '9D', '9D', '9C', '9C', '2H', '2H'];
  const overrides: Record<number, string> = {};
  cards.forEach((card, index) => (overrides[index * 4 + 1] = card));
  const response = await request.post('/test/tables', {
    data: {
      seats: ['open', 'bot', 'bot', 'bot'],
      deck: deckWith(overrides),
      firstLeader: 1,
      botDelayMs: 5000,
      clockSeconds: 30,
    },
  });
  const body = await response.json();
  await request.post(`/test/tables/${body.tableId}/start`, { data: {} });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/play/${body.tableId}?token=${body.seatTokens[0]}`);
  await expect(page.locator('.hand-card')).toHaveCount(27);
  const next = page.getByRole('region', { name: 'next opponent', exact: true });
  await expect(next.locator('.card-face')).toHaveCount(10, { timeout: 10000 });
  const regionBox = (await next.boundingBox())!;
  const cards10 = await next.locator('.card-face').evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      const rank = element.querySelector('.rank, .joker-word')!.getBoundingClientRect();
      const suit = element.querySelector('.suit, .joker-star')!.getBoundingClientRect();
      return { left: rect.left, right: rect.right, rankRight: rank.right, suitRight: suit.right };
    }),
  );
  for (let i = 0; i < cards10.length; i++) {
    expect(cards10[i].left).toBeGreaterThanOrEqual(regionBox.x - 1);
    expect(cards10[i].right).toBeLessThanOrEqual(regionBox.x + regionBox.width + 1);
    if (i > 0) {
      expect(cards10[i].left).toBeGreaterThanOrEqual(cards10[i - 1].rankRight - 1);
      expect(cards10[i].left).toBeGreaterThanOrEqual(cards10[i - 1].suitRight - 1);
    }
  }
});

test('the page warns when time runs out and waits for a leader', async ({ page, request }) => {
  const response = await request.post('/test/tables', {
    data: { seats: ['open', 'open', 'open', 'open'], firstLeader: 0, clockSeconds: 1 },
  });
  const body = await response.json();
  await request.post(`/test/tables/${body.tableId}/start`, { data: {} });
  await page.goto(`/play/${body.tableId}?token=${body.seatTokens[0]}`);
  await expect(page.locator('.hand-card')).toHaveCount(27);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Time is up: the table is waiting for you to lead.', { timeout: 5000 });
  await expect(page.getByRole('timer', { name: 'time left' })).toHaveText('0');
  await page.getByRole('button', { name: 'Hint' }).click();
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(alert).not.toContainText('waiting for you to lead', { timeout: 4000 });
});

test('the About page explains the game in both languages', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'About' }).click();
  await page.waitForURL(/\/about$/);
  await expect(page.getByRole('heading', { name: 'About Guandan' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What is Guandan' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'How to play' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'The rules' })).toBeVisible();
  const body = (await page.locator('.about').textContent()) || '';
  for (const word of ['level cards', 'wild hearts', 'bomb', 'straight flush', 'four jokers', 'tribute', 'return tribute']) {
    expect(body.toLowerCase()).toContain(word);
  }
  await page.getByRole('button', { name: '中文' }).click();
  await expect(page.getByRole('heading', { name: '关于掼蛋' })).toBeVisible();
  const chinese = (await page.locator('.about').textContent()) || '';
  for (const word of ['级牌', '逢人配', '炸弹', '同花顺', '四大天王', '进贡', '还贡']) {
    expect(chinese).toContain(word);
  }
});

test('the nav bar and home panel follow the product look', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.build-label')).toHaveText('e2e');
  await expect(page.locator('.nav')).toHaveCSS('height', '64px');
  await expect(page.locator('.home-panel')).toHaveCSS('background-color', 'rgb(23, 75, 64)');
  await expect(page.locator('.home-title')).toHaveCSS('font-family', /Georgia/);
  await expect(page.locator('.home-cards')).toHaveAttribute('aria-hidden', 'true');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.nav')).toHaveCSS('height', '50px');
  const language = await page.getByRole('button', { name: '中文' }).boundingBox();
  expect(language!.y).toBeLessThanOrEqual(100);
  expect(language!.x + language!.width).toBeGreaterThanOrEqual(390 - 48);
});