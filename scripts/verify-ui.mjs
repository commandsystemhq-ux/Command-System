import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, relative, resolve, sep } from 'node:path'
import { chromium } from 'playwright'

const root = process.cwd()
const dist = resolve(root, 'dist')
const output = resolve(root, 'tmp-qa')
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
}
const failures = []
const browserErrors = []
let server
let browser

function assert(condition, message) {
  if (!condition) failures.push(message)
}

function overlaps(a, b) {
  return a.left < b.right - 0.5 && a.right > b.left + 0.5
    && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5
}

function toRect(box) {
  return box && {
    left: box.x,
    top: box.y,
    right: box.x + box.width,
    bottom: box.y + box.height,
  }
}

async function capture(page, name) {
  await page.screenshot({ path: resolve(output, name), fullPage: false })
}

async function verifyHeader(page, width) {
  const header = page.locator('.airtable-topbar')
  const box = await header.boundingBox()
  assert(Boolean(box) && box.height <= 56, `${width}px: header exceeds 56px`)
  const dimensions = await header.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }))
  assert(dimensions.scrollHeight <= dimensions.clientHeight + 2, `${width}px: header has vertical overflow`)
  const tabButtons = page.locator('.airtable-tabs button')
  assert(await tabButtons.count() === 4, `${width}px: expected exactly 4 top tabs`)
  const tabBoxes = await tabButtons.evaluateAll((buttons) => buttons.map((button) => {
    const rect = button.getBoundingClientRect()
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, centerY: (rect.top + rect.bottom) / 2 }
  }))
  if (tabBoxes.length === 4) {
    assert(tabBoxes.every((tab) => tab.left >= -1 && tab.right <= width + 1), `${width}px: top tab is outside the viewport`)
    assert(Math.max(...tabBoxes.map((tab) => tab.centerY)) - Math.min(...tabBoxes.map((tab) => tab.centerY)) <= 2, `${width}px: top tabs are vertically misaligned`)
    for (let index = 0; index < tabBoxes.length; index += 1) {
      for (let next = index + 1; next < tabBoxes.length; next += 1) {
        assert(!overlaps(tabBoxes[index], tabBoxes[next]), `${width}px: top tabs overlap`)
      }
    }
  }
}

async function verifyWorkspace(page, width) {
  await verifyHeader(page, width)
  const selectors = ['.airtable-topbar', '.airtable-table-tabs', '.airtable-view-toolbar', '.airtable-grid-layout']
  const boxes = []
  for (const selector of selectors) boxes.push(await page.locator(selector).boundingBox())
  const rects = boxes.map(toRect)
  for (let index = 0; index < rects.length - 1; index += 1) {
    assert(Boolean(rects[index]) && Boolean(rects[index + 1]) && rects[index].bottom <= rects[index + 1].top + 1, `${width}px: workspace rows overlap or are out of order`)
  }
  const sidebar = page.locator('.airtable-views-panel')
  if (await sidebar.isVisible()) {
    const sidebarBox = toRect(await sidebar.boundingBox())
    const gridBox = toRect(await page.locator('.airtable-grid-wrap').boundingBox())
    assert(Boolean(sidebarBox) && Boolean(gridBox) && !overlaps(sidebarBox, gridBox), `${width}px: views panel overlaps the grid canvas`)
  }
  const checkboxes = page.locator('.airtable-grid-row input[type="checkbox"]')
  for (const checkbox of await checkboxes.all()) {
    const box = await checkbox.boundingBox()
    if (box) assert(Math.abs(box.width - box.height) <= 2 && box.width <= 22, `${width}px: a grid checkbox is not square and compact`)
  }
  const ltrInputs = page.locator('.airtable-cell input[dir="ltr"]')
  assert(await ltrInputs.count() >= 2, `${width}px: phone and currency cells are missing LTR direction`)
  for (const input of await ltrInputs.all()) {
    assert(await input.getAttribute('dir') === 'ltr', `${width}px: an LTR cell is missing dir=ltr`)
  }
  const footer = toRect(await page.locator('.airtable-summary-row').boundingBox())
  const dataRows = await page.locator('.airtable-grid-row[role="row"]:not(.airtable-grid-header)').all()
  if (footer && dataRows.length) {
    const lastRow = toRect(await dataRows[dataRows.length - 1].boundingBox())
    assert(Boolean(lastRow) && lastRow.bottom <= footer.top + 1, `${width}px: summary footer overlaps the last grid row`)
  }
  const addPill = page.locator('.airtable-bottom-actions')
  if (await addPill.isVisible() && footer) {
    const pillBox = toRect(await addPill.boundingBox())
    assert(Boolean(pillBox) && !overlaps(pillBox, footer), `${width}px: add-actions pill overlaps the summary footer`)
    assert(Boolean(pillBox) && pillBox.left >= -1 && pillBox.right <= width + 1, `${width}px: add-actions pill is clipped by viewport`)
  }
}

try {
  if (!existsSync(resolve(dist, 'index.html'))) throw new Error('Build the app first: dist/index.html was not found.')
  await (await import('node:fs/promises')).mkdir(output, { recursive: true })

  server = createServer((request, response) => {
    const requestPath = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname)
    const requestedFile = resolve(dist, `.${requestPath}`)
    const pathFromDist = relative(dist, requestedFile)
    if (pathFromDist.startsWith(`..${sep}`) || pathFromDist === '..') {
      response.writeHead(403).end()
      return
    }
    const file = existsSync(requestedFile) && statSync(requestedFile).isFile()
      ? requestedFile
      : resolve(dist, 'index.html')
    response.writeHead(200, { 'content-type': mimeTypes[extname(file)] ?? 'application/octet-stream' })
    createReadStream(file).pipe(response)
  })
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Could not determine local QA server address.')
  const baseUrl = `http://127.0.0.1:${address.port}`
  browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl })
  await page.addInitScript(() => {
    localStorage.removeItem('command-system:workspace:v2')
    localStorage.removeItem('command-system:airtable:grid:v1')
    localStorage.removeItem('command-system:airtable:tables:v1')
  })
  page.on('console', (message) => {
    if (message.type() === 'error') browserErrors.push(`console: ${message.text()}`)
  })
  page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`))

  await page.goto(baseUrl, { waitUntil: 'networkidle' })
  await page.locator('.airtable-blank-choice').click()
  await page.locator('.airtable-grid').waitFor()
  await verifyWorkspace(page, 1440)
  await capture(page, 'desktop-1440-dark.png')

  await page.locator('button[title="الوضع الفاتح"]').click()
  await verifyWorkspace(page, 1440)
  await capture(page, 'desktop-1440-light.png')

  await page.setViewportSize({ width: 1280, height: 720 })
  await verifyWorkspace(page, 1280)
  await capture(page, 'laptop-1280-light.png')

  await page.locator('button[title="الوضع الداكن"]').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await verifyWorkspace(page, 390)
  await capture(page, 'mobile-390-dark.png')

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'الأتمتة' }).click()
  await page.locator('.airtable-automation-layout').waitFor({ state: 'visible' })
  await capture(page, 'automations-tab.png')
  await page.getByRole('button', { name: 'التكاملات' }).click()
  await page.locator('.airtable-integration-grid').waitFor({ state: 'visible' })
  await page.locator('.airtable-integration').first().getByRole('button', { name: 'ربط' }).click()
  assert(await page.locator('.airtable-integration').first().getByRole('button').textContent() === 'مرتبط', 'Integration connect control did not update its state')
  await page.getByRole('button', { name: 'المحرّر البسيط' }).click()
  await page.getByRole('button', { name: '+ أتمتة جديدة' }).click()
  await page.getByRole('textbox', { name: 'اسم الأتمتة الجديدة' }).fill('متابعة مخصصة')
  await page.getByRole('button', { name: 'إنشاء', exact: true }).click()
  assert(await page.getByRole('button', { name: /متابعة مخصصة/ }).count() === 1, 'Creating an automation did not add it to the list')
  await page.getByRole('button', { name: 'الواجهات' }).click()
  await page.locator('.airtable-tab-panel:not([hidden]) .airtable-interface-switcher').waitFor({ state: 'visible' })
  await capture(page, 'interfaces-tab.png')
  await page.getByRole('button', { name: 'النماذج' }).click()
  await page.locator('.airtable-form-builder').waitFor({ state: 'visible' })
  await capture(page, 'forms-tab.png')
  await page.getByRole('textbox', { name: 'الاسم' }).fill('اختبار النموذج')
  await page.getByRole('textbox', { name: 'الهاتف' }).fill('+966 55 100 2000')
  await page.getByRole('button', { name: 'إرسال' }).click()
  await page.getByRole('button', { name: 'البيانات' }).click()
  await page.getByRole('textbox', { name: 'بحث' }).fill('اختبار النموذج')
  assert(await page.getByLabel('الاسم 1').inputValue() === 'اختبار النموذج', 'Form submission did not insert a row into the data grid')

  await page.getByRole('textbox', { name: 'بحث' }).fill('')
  await page.locator('.airtable-expand').first().click()
  await page.locator('.airtable-record-modal').waitFor()
  await capture(page, 'record-modal.png')
  await page.locator('.airtable-record-modal header button').click()
  await page.locator('.airtable-view-actions > .airtable-toolbar-popover-wrap').nth(1).getByRole('button', { name: /فلتر/ }).click()
  await page.locator('.filter-popover').waitFor()
  await capture(page, 'filter-popover.png')
  await page.locator('.filter-popover').getByRole('button', { name: /إضافة شرط/ }).click()
  await page.locator('.filter-popover select[aria-label="حقل الفلتر"]').first().selectOption('status')
  await page.locator('.filter-popover input[aria-label="قيمة الفلتر"]').fill('جديد')
  assert(await page.locator('.airtable-grid-row[role="row"]').count() < 8, 'Adding a filter rule did not filter grid rows')

  await page.locator('.airtable-view-actions > .airtable-toolbar-popover-wrap').nth(1).getByRole('button', { name: /فلتر/ }).click()
  await page.getByRole('button', { name: '✨ المساعد' }).click()
  await page.locator('.airtable-assistant-drawer').waitFor()
  await capture(page, 'assistant-open.png')
  const gridBounds = toRect(await page.locator('.airtable-grid-wrap').boundingBox())
  const assistantBounds = toRect(await page.locator('.airtable-assistant-drawer').boundingBox())
  assert(Boolean(gridBounds) && Boolean(assistantBounds) && !overlaps(gridBounds, assistantBounds), 'Assistant panel overlaps the data canvas')
  await page.getByRole('button', { name: '✨ المساعد' }).click()
  await page.locator('.airtable-table-list').getByRole('button', { name: '+ إضافة جدول' }).click()
  await page.getByRole('button', { name: 'جدول جديد فارغ' }).click()
  await page.getByRole('button', { name: 'النماذج' }).click()
  await page.locator('.airtable-form-builder').waitFor({ state: 'visible' })
  assert(await page.locator('.airtable-form-builder select option').evaluateAll((options) => options.some((option) => option.textContent === 'جدول 4')), 'New table was not offered to the form builder')
  await page.locator('.airtable-form-builder select').selectOption('جدول 4')
  await page.getByRole('button', { name: 'إرسال رد آخر' }).click()
  await page.getByRole('textbox', { name: 'الاسم' }).fill('سجل جدول جديد')
  await page.getByRole('textbox', { name: 'الهاتف' }).fill('+966 55 700 8000')
  await page.getByRole('button', { name: 'إرسال' }).click()
  await page.getByRole('button', { name: 'البيانات' }).click()
  await page.getByRole('textbox', { name: 'بحث' }).fill('سجل جدول جديد')
  assert(await page.getByRole('textbox', { name: 'الاسم 1' }).inputValue() === 'سجل جدول جديد', 'Form submission did not insert into the newly created table')
  await page.getByRole('button', { name: 'مشاركة' }).click()
  assert(await page.getByRole('button', { name: 'تم نسخ الرابط' }).count() === 1, 'Share control did not copy the workspace URL')

  for (const error of browserErrors) failures.push(error)
  if (failures.length) {
    console.error(`UI verification failed (${failures.length}):`)
    for (const failure of failures) console.error(`- ${failure}`)
    process.exitCode = 1
  } else {
    console.log('UI verification passed: 4 tabs aligned, responsive geometry, controls, forms write-through, LTR cells, and no browser errors.')
    console.log(`Screenshots: ${output}`)
  }
} finally {
  if (browser) await browser.close()
  if (server?.listening) await new Promise((resolveClose, rejectClose) => {
    server.close((error) => error ? rejectClose(error) : resolveClose())
    server.closeAllConnections?.()
  })
}
