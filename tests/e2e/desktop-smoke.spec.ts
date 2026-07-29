import { _electron as electron, expect, test } from '@playwright/test'
import { join } from 'node:path'

test('450×450/512 自适应面板和潮汐球在真实 Electron 中可见且不重叠', async () => {
  const inheritedEnvironment = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
  const electronApp = await electron.launch({
    args: ['.'],
    cwd: process.cwd(),
    env: {
      ...inheritedEnvironment,
      CODEX_MONITOR_E2E: '1',
      CODEX_MONITOR_E2E_USER_DATA: join(
        process.cwd(),
        'test-results',
        'e2e-user-data',
        String(Date.now())
      )
    }
  })

  try {
    const page = await electronApp.firstWindow()
    await page.waitForFunction(() => Boolean(window.codexMonitor))
    await page.evaluate(() => window.codexMonitor.setWindowMode('panel'))
    await expect
      .poll(
        () =>
          page.evaluate(() => ({
            width: window.innerWidth,
            height: window.innerHeight
          })),
        { timeout: 5_000 }
      )
      .toEqual({ width: 450, height: 450 })

    if (process.env.CODEX_MONITOR_REAL_E2E === '1') {
      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              const snapshot = await window.codexMonitor.getSnapshot()
              return {
                quota: snapshot.quota.status,
                node: snapshot.node.status
              }
            }),
          { timeout: 15_000 }
        )
        .toEqual({ quota: 'ready', node: 'ready' })
    }

    const percentage = page.locator('.tide-core__value')
    await expect(page.locator('.quota-card__label').first()).toHaveText('5小时额度')
    await expect(page.getByRole('heading', { name: /PLUS/u })).toBeVisible()
    await expect(percentage).toBeVisible()
    const statusBadge = page.locator('.status-badge')
    await expect(statusBadge).toHaveText('实时')
    const statusBadgeLayout = await statusBadge.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return {
        width: bounds.width,
        height: bounds.height,
        whiteSpace: style.whiteSpace,
        writingMode: style.writingMode
      }
    })
    expect(statusBadgeLayout.width).toBeGreaterThan(statusBadgeLayout.height)
    expect(statusBadgeLayout.whiteSpace).toBe('nowrap')
    expect(statusBadgeLayout.writingMode).toBe('horizontal-tb')
    await expect(page.locator('.tide-core__caption')).toHaveCount(0)
    const renderedRings = await page.locator('.quota-ring').count()
    if (renderedRings > 0) {
      await expect(page.locator('.quota-ring-flow')).not.toHaveCount(0)
      await expect(page.locator('.quota-ring-comet')).not.toHaveCount(0)
    } else {
      await expect(page.getByText('暂缺').first()).toBeVisible()
    }
    await expect(page.locator('.micro-orbit')).toHaveCount(3)
    await expect(page.getByRole('button', { name: /仅测速排名/u })).toBeVisible()
    await expect(page.getByRole('button', { name: /测速并切换/u })).toBeVisible()
    await expect(page.locator('.panel__bottom-bar')).toBeInViewport()

    await page.screenshot({
      path: join(process.cwd(), 'test-results', 'visual', 'panel-450x450.png')
    })

    await page.evaluate(() => window.codexMonitor.updateSettings({ tiboFeedEnabled: true }))
    await expect
      .poll(
        () =>
          page.evaluate(() => ({
            width: window.innerWidth,
            height: window.innerHeight
          })),
        { timeout: 5_000 }
      )
      .toEqual({ width: 450, height: 512 })
    await expect(page.locator('.briefing-ticker')).toBeVisible()
    await expect(page.locator('.briefing-ticker')).toBeInViewport()
    await expect(page.locator('.panel__bottom-bar')).toBeInViewport()
    if (process.env.CODEX_MONITOR_REAL_FEED_E2E === '1') {
      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              const snapshot = await window.codexMonitor.getSnapshot()
              return {
                status: snapshot.tiboBriefing.status,
                posts: snapshot.tiboBriefing.posts.length
              }
            }),
          { timeout: 40_000 }
        )
        .toEqual(expect.objectContaining({ status: 'ready' }))
      const briefingPosts = await page.evaluate(async () => {
        const snapshot = await window.codexMonitor.getSnapshot()
        return snapshot.tiboBriefing.posts.length
      })
      expect(briefingPosts).toBeGreaterThan(0)
    }
    await page.screenshot({
      path: join(process.cwd(), 'test-results', 'visual', 'panel-tibo-free.png')
    })
    await page.getByRole('button', { name: '高级详情' }).click()
    await expect(page.locator('.advanced-details')).toBeVisible()
    await expect(page.locator('.briefing-list')).toBeVisible()
    if (process.env.CODEX_MONITOR_REAL_FEED_E2E === '1') {
      expect(await page.locator('.briefing-list li').count()).toBeGreaterThan(0)
    }
    await page.waitForTimeout(250)
    await page.screenshot({
      path: join(process.cwd(), 'test-results', 'visual', 'panel-tibo-details.png')
    })
    await page.getByRole('button', { name: '关闭高级详情' }).click()
    await page.evaluate(() => window.codexMonitor.updateSettings({ tiboFeedEnabled: false }))
    await expect
      .poll(() => page.evaluate(() => window.innerHeight), { timeout: 5_000 })
      .toBe(450)

    await page.getByRole('button', { name: '诊断' }).click()
    await expect(page.getByRole('dialog', { name: '状态诊断中心' })).toBeVisible()
    await expect(page.getByText('Codex App Server')).toBeVisible()
    await expect(page.getByText('Mihomo 本机控制器')).toBeVisible()
    await page.screenshot({
      path: join(process.cwd(), 'test-results', 'visual', 'panel-diagnostics.png')
    })
    await page.getByRole('button', { name: '关闭状态诊断中心' }).click()

    await page.getByRole('button', { name: '24h' }).click()
    await expect(page.getByRole('dialog', { name: '最近 24 小时历史' })).toBeVisible()
    await page.screenshot({
      path: join(process.cwd(), 'test-results', 'visual', 'panel-history-24h.png')
    })
    await page.getByRole('button', { name: '关闭 24 小时历史' }).click()

    await page.getByRole('button', { name: '设置' }).click()
    await expect(page.getByRole('dialog', { name: /让潮汐更适合你/u })).toBeVisible()
    await page.screenshot({
      path: join(process.cwd(), 'test-results', 'visual', 'panel-settings.png')
    })
    const toggleList = page.locator('.toggle-list')
    await toggleList.scrollIntoViewIfNeeded()
    await expect(toggleList).toBeVisible()
    const toggleLayout = await toggleList.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      childCount: element.children.length,
      display: getComputedStyle(element).display,
      children: Array.from(element.children).map((child) => ({
        height: child.getBoundingClientRect().height,
        display: getComputedStyle(child).display,
        text: child.textContent
      }))
    }))
    expect(toggleLayout.height).toBeGreaterThan(150)
    await expect(page.getByText('开机自动启动')).toBeVisible()
    await expect(page.getByText('始终置顶')).toBeVisible()
    await page.screenshot({
      path: join(process.cwd(), 'test-results', 'visual', 'panel-settings-system.png')
    })
    await page.getByRole('button', { name: '关闭设置' }).click()

    for (const variant of ['aurora', 'abyss', 'sunrise', 'paper']) {
      await page.evaluate((nextVariant) => {
        window.localStorage.setItem('codex-monitor-visual-variant', nextVariant)
      }, variant)
      await page.reload()
      await page.waitForFunction(() => Boolean(window.codexMonitor))
      await expect(page.locator('.panel')).toBeVisible()
      await page.screenshot({
        path: join(process.cwd(), 'test-results', 'visual', `panel-${variant}.png`)
      })
    }
    await page.evaluate(() => {
      window.localStorage.setItem('codex-monitor-visual-variant', 'aurora')
    })
    await page.reload()
    await page.waitForFunction(() => Boolean(window.codexMonitor))

    await page.evaluate(() => window.codexMonitor.updateSettings({ alwaysOnTop: false }))
    await expect
      .poll(() =>
        electronApp.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]?.isAlwaysOnTop()
        )
      )
      .toBe(false)
    await page.evaluate(() => window.codexMonitor.updateSettings({ alwaysOnTop: true }))
    await expect
      .poll(() =>
        electronApp.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]?.isAlwaysOnTop()
        )
      )
      .toBe(true)

    await page.evaluate(() => window.codexMonitor.setWindowMode('orb'))
    await expect
      .poll(
        () =>
          page.evaluate(() => ({
            width: window.innerWidth,
            height: window.innerHeight
          })),
        { timeout: 5_000 }
      )
      .toEqual({ width: 112, height: 112 })
    await expect
      .poll(() =>
        electronApp.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]?.isAlwaysOnTop()
        )
      )
      .toBe(true)
    await expect(page.locator('.tide-core__value')).toBeVisible()
    await expect(page.locator('.tide-core__surface-line')).toHaveCount(1)
    await expect(page.locator('.quota-ring.is-missing')).toHaveCount(0)

    const orbButton = page.locator('.orb-button')
    await orbButton.dispatchEvent('pointerdown', {
      button: 0,
      pointerId: 19,
      clientX: 48,
      clientY: 48,
      screenX: 500,
      screenY: 320
    })
    await orbButton.dispatchEvent('pointermove', {
      pointerId: 19,
      clientX: 68,
      clientY: 42,
      screenX: 530,
      screenY: 310
    })
    await expect
      .poll(() =>
        page.evaluate(() => ({
          dragging: document.documentElement.dataset.dragging,
          angle: document.documentElement.style.getPropertyValue('--slosh-angle')
        }))
      )
      .toMatchObject({ dragging: 'true' })
    await page.screenshot({
      path: join(process.cwd(), 'test-results', 'visual', 'orb-drag-slosh.png')
    })
    await orbButton.dispatchEvent('pointerup', {
      pointerId: 19,
      clientX: 68,
      clientY: 42,
      screenX: 530,
      screenY: 310
    })

    const workArea = await electronApp.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
    const target = {
      x: workArea.x + Math.round((workArea.width - 112) / 2),
      y: workArea.y + Math.round((workArea.height - 112) / 2)
    }
    await page.evaluate(async ({ x, y }) => {
      await window.codexMonitor.moveWindow(x, y, 0, 0)
      await window.codexMonitor.finishWindowDrag()
    }, target)
    const movedBounds = await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.getBounds()
    )
    expect(movedBounds?.x).toBe(target.x)
    expect(movedBounds?.y).toBe(target.y)

    await page.screenshot({
      path: join(process.cwd(), 'test-results', 'visual', 'orb-tide.png')
    })
  } finally {
    await electronApp.close()
  }
})
