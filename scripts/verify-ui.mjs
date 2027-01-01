import { createReadStream, existsSync, statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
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
let page
let diagnosticPage

function assert(condition, message) {
  if (!condition) failures.push(message)
}

function overlaps(a, b) {
  return a.left < b.right - 0.5 && a.right > b.left + 0.5
    && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5
}

function toRect(box) {
  return box && { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height }
}

async function capture(page, name) {
  await page.screenshot({ path: resolve(output, name), fullPage: false })
}

async function verifyHeader(page, width) {
  const header = page.locator('.airtable-topbar')
  const box = await header.boundingBox()
  assert(Boolean(box) && box.height <= 56, `${width}px: header exceeds 56px`)
  const buttons = page.locator('.airtable-tabs button')
  assert(await buttons.count() === 4, `${width}px: expected exactly four top tabs`)
  const tabBoxes = await buttons.evaluateAll((items) => items.map((item) => {
    const rect = item.getBoundingClientRect()
    return { left: rect.left, right: rect.right, centerY: (rect.top + rect.bottom) / 2 }
  }))
  if (tabBoxes.length === 4) {
    assert(tabBoxes.every((tab) => tab.left >= -1 && tab.right <= width + 1), `${width}px: tab outside viewport`)
    assert(Math.max(...tabBoxes.map((tab) => tab.centerY)) - Math.min(...tabBoxes.map((tab) => tab.centerY)) <= 2, `${width}px: tabs are not on one row`)
    for (let first = 0; first < tabBoxes.length; first += 1) {
      for (let second = first + 1; second < tabBoxes.length; second += 1) {
        assert(!overlaps({ ...tabBoxes[first], top: 0, bottom: 1 }, { ...tabBoxes[second], top: 0, bottom: 1 }), `${width}px: tabs overlap`)
      }
    }
  }
  const headerText = await header.innerText()
  for (const jargon of ['P0', 'P1', 'P2', 'P3', 'P4', 'Sandbox', 'RLS', 'E2B']) {
    assert(!headerText.includes(jargon), `${width}px: developer label ${jargon} is visible`)
  }
  assert((await page.locator('.airtable-tabs button').allTextContents()).join('|') === 'البيانات|الأتمتة|الواجهات|النماذج', `${width}px: tab labels changed`)
}

async function verifyGrid(page, width) {
  await verifyHeader(page, width)
  const selectors = ['.airtable-topbar', '.airtable-table-tabs', '.airtable-view-toolbar', '.airtable-grid-layout']
  const boxes = (await Promise.all(selectors.map((selector) => page.locator(selector).boundingBox()))).map(toRect)
  for (let index = 0; index < boxes.length - 1; index += 1) {
    assert(Boolean(boxes[index]) && Boolean(boxes[index + 1]) && boxes[index].bottom <= boxes[index + 1].top + 1, `${width}px: workspace rows overlap`)
  }
  const sidebar = page.locator('.airtable-views-panel')
  if (await sidebar.isVisible()) {
    const sidebarBox = toRect(await sidebar.boundingBox())
    const gridBox = toRect(await page.locator('.airtable-grid-wrap').boundingBox())
    assert(Boolean(sidebarBox) && Boolean(gridBox) && !overlaps(sidebarBox, gridBox), `${width}px: views sidebar overlaps the grid`)
  }
  for (const checkbox of await page.locator('.airtable-grid-row input[type="checkbox"]').all()) {
    const rect = await checkbox.boundingBox()
    if (rect) assert(Math.abs(rect.width - rect.height) <= 2 && rect.width <= 22, `${width}px: grid checkbox is not square`)
  }
  const phone = page.getByRole('textbox', { name: 'الهاتف 1' })
  assert(await phone.getAttribute('dir') === 'ltr', `${width}px: phone editor is not LTR`)
  const summary = toRect(await page.locator('.airtable-summary-row').boundingBox())
  const rows = await page.locator('.airtable-grid-row[role="row"]:not(.airtable-grid-header)').all()
  if (summary && rows.length) {
    const lastRow = toRect(await rows[rows.length - 1].boundingBox())
    assert(Boolean(lastRow) && lastRow.bottom <= summary.top + 1, `${width}px: summary overlaps the final record`)
  }
  const addPill = page.locator('.airtable-bottom-actions')
  if (await addPill.isVisible() && summary) {
    const pill = toRect(await addPill.boundingBox())
    assert(Boolean(pill) && !overlaps(pill, summary), `${width}px: quick-add pill overlaps the summary`)
  }
}

async function addField(page, name, typeLabel) {
  const anchor = page.getByRole('button', { name: 'إضافة عمود' })
  const anchorBox = toRect(await anchor.boundingBox())
  await anchor.click()
  const dialog = page.getByRole('dialog', { name: 'إضافة حقل' })
  await page.waitForTimeout(50)
  const popoverBox = toRect(await dialog.boundingBox())
  const headerBox = toRect(await page.locator('.airtable-topbar').boundingBox())
  assert(Boolean(anchorBox) && Boolean(popoverBox) && Boolean(headerBox), `Add-field popover was not positioned`)
  if (anchorBox && popoverBox && headerBox) {
    assert(popoverBox.left >= 0 && popoverBox.right <= page.viewportSize().width, `Add-field popover is clipped horizontally: ${JSON.stringify({ anchorBox, popoverBox })}`)
    assert(popoverBox.top >= headerBox.bottom, `Add-field popover overlaps the workspace header: ${JSON.stringify({ headerBox, popoverBox })}`)
    assert(Math.abs(popoverBox.left - anchorBox.left) < page.viewportSize().width / 2, `Add-field popover is not anchored near the column button: ${JSON.stringify({ anchorBox, popoverBox })}`)
    const verticalGap = popoverBox.top >= anchorBox.bottom
      ? popoverBox.top - anchorBox.bottom
      : anchorBox.top - popoverBox.bottom
    assert(verticalGap <= 16, `Add-field popover is not vertically adjacent to its anchor: ${JSON.stringify({ anchorBox, popoverBox })}`)
  }
  if (name === 'الاسم') await capture(page, 'anchored-field-popover.png')
  await dialog.getByLabel('ابحث عن نوع الحقل').fill(typeLabel)
  await dialog.getByLabel('اسم الحقل').fill(name)
  await dialog.locator('.airtable-field-types').getByRole('button', { name: typeLabel }).click()
  await dialog.getByRole('button', { name: 'إنشاء' }).click()
  await dialog.waitFor({ state: 'hidden' })
}

try {
  if (!existsSync(resolve(dist, 'index.html'))) throw new Error('Build the app first: dist/index.html was not found.')
  await mkdir(output, { recursive: true })
  server = createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname)
    const requested = resolve(dist, `.${pathname}`)
    const relativePath = relative(dist, requested)
    if (relativePath.startsWith(`..${sep}`) || relativePath === '..') {
      response.writeHead(403).end()
      return
    }
    const file = existsSync(requested) && statSync(requested).isFile() ? requested : resolve(dist, 'index.html')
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
  diagnosticPage = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  await diagnosticPage.addInitScript(() => {
    localStorage.setItem('command-system:airtable:store:v1', '{invalid snapshot')
  })
  await diagnosticPage.goto(baseUrl, { waitUntil: 'networkidle' })
  const diagnosticBlankChoice = diagnosticPage.locator('.airtable-blank-choice')
  if (await diagnosticBlankChoice.isVisible().catch(() => false)) await diagnosticBlankChoice.click()
  const diagnosticAlert = diagnosticPage.locator('.airtable-storage-error')
  await diagnosticAlert.waitFor()
  const alertBox = await diagnosticAlert.boundingBox()
  const headerBox = await diagnosticPage.locator('.airtable-topbar').boundingBox()
  assert(Boolean(alertBox) && alertBox.width >= 1364 && alertBox.height < 80,
    `Workspace error banner should be a compact full-width row: ${JSON.stringify(alertBox)}`)
  assert(Boolean(alertBox) && Boolean(headerBox) && alertBox.y >= headerBox.y + headerBox.height - 1,
    'Workspace error banner should sit below the top navigation')
  assert((await diagnosticPage.locator('.airtable-empty-table [role="status"]').innerText()).includes('تعذّر الاتصال'),
    'Empty state continued to show a loading message after workspace failure')
  let diagnosticCode = await diagnosticPage.locator('.airtable-storage-error code').textContent()
  assert(diagnosticCode === 'AIRTABLE_LOCAL_DATA_INVALID',
    `Workspace load failure did not expose a safe diagnostic code: ${diagnosticCode}`)
  assert(await diagnosticPage.getByRole('button', { name: 'إنشاء جدول' }).isDisabled(),
    'Table creation remained enabled without a loaded base')
  await diagnosticPage.getByRole('button', { name: 'إعادة المحاولة' }).click()
  await diagnosticPage.getByRole('button', { name: 'إعادة المحاولة' }).waitFor()
  diagnosticCode = await diagnosticPage.locator('.airtable-storage-error code').textContent()
  assert(diagnosticCode === 'AIRTABLE_LOCAL_DATA_INVALID',
    `Workspace retry did not retain the failure diagnostic: ${diagnosticCode}`)
  await diagnosticPage.close()
  diagnosticPage = undefined

  page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  page.on('console', (message) => { if (message.type() === 'error') browserErrors.push(`console: ${message.text()}`) })
  page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`))
  await page.goto(baseUrl, { waitUntil: 'networkidle' })
  const blankChoice = page.locator('.airtable-blank-choice')
  if (await blankChoice.isVisible().catch(() => false)) await blankChoice.click()
  await page.locator('.airtable-empty-table').waitFor()
  assert(await page.locator('.airtable-table-list').count() === 0, 'A new base should not contain pre-populated table tabs')
  assert(await page.locator('.airtable-grid-row').count() === 0, 'A new base should not contain sample grid rows')
  await capture(page, 'empty-base.png')
  await page.getByRole('button', { name: 'إنشاء جدول' }).click()
  await page.locator('.airtable-grid').waitFor()
  await addField(page, 'الاسم', 'نص بسطر واحد')
  await addField(page, 'الهاتف', 'رقم هاتف')
  await page.locator('.airtable-add-row button').click()
  await page.getByRole('textbox', { name: 'الاسم 1' }).fill('اختبار حفظ')
  await page.getByRole('textbox', { name: 'الهاتف 1' }).fill('+966 55 100 2000')
  await page.getByRole('textbox', { name: 'الهاتف 1' }).fill('+966 55 100 2001')
  await page.waitForTimeout(400)
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
  assert(await page.getByRole('button', { name: 'تراجع' }).isEnabled(), 'Undo button did not enable after a record edit')
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(400)
  assert(await page.getByRole('textbox', { name: 'الهاتف 1' }).inputValue() === '+966 55 100 2000', 'Undo did not restore the previous cell value')
  await page.keyboard.press('Control+Shift+z')
  await page.waitForTimeout(400)
  assert(await page.getByRole('textbox', { name: 'الهاتف 1' }).inputValue() === '+966 55 100 2001', 'Redo did not restore the edited cell value')
  await page.locator('.airtable-grid-header').getByRole('button', { name: 'قائمة الحقل' }).nth(1).click()
  await page.getByRole('button', { name: 'تعديل الحقل' }).click()
  const editFieldDialog = page.getByRole('dialog', { name: 'تعديل حقل' })
  await editFieldDialog.getByLabel('ابحث عن نوع الحقل').fill('رقم')
  await editFieldDialog.locator('.airtable-field-types').getByRole('button', { name: 'رقم', exact: true }).click()
  assert((await editFieldDialog.getByRole('status').innerText()).includes('قد تفقد'), 'Field conversion did not show a lossy-data preview')
  await editFieldDialog.getByRole('button', { name: 'إلغاء' }).click()
  await page.getByRole('textbox', { name: 'بحث' }).fill('اختبار حفظ')
  assert(await page.getByRole('textbox', { name: 'الاسم 1' }).inputValue() === 'اختبار حفظ', 'Inline cell edit did not appear in the grid')
  await page.getByRole('textbox', { name: 'بحث' }).fill('')
  await page.getByRole('button', { name: /فلتر/ }).click()
  await page.getByRole('button', { name: /إضافة شرط/ }).click()
  await page.getByRole('textbox', { name: 'قيمة الفلتر' }).fill('اختبار حفظ')
  await page.getByRole('button', { name: /تجميع/ }).click()
  await page.getByLabel('المستوى 1').selectOption({ label: 'الاسم' })
  await page.getByRole('button', { name: /ترتيب/ }).click()
  await page.getByRole('button', { name: /إضافة ترتيب/ }).click()
  await page.getByLabel('ارتفاع الصف').selectOption({ label: 'واسع' })
  await page.getByLabel('تجميع الهاتف').selectOption({ label: 'الممتلئ' })
  await page.waitForTimeout(800)
  const viewStorageKeys = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('command-system:airtable:views:v1:')))
  const viewStorageKey = viewStorageKeys.find((key) => key.slice(key.lastIndexOf(':') + 1).length > 0)
  const savedViews = await page.evaluate((key) => key ? localStorage.getItem(key) : null, viewStorageKey)
  const savedViewConfig = savedViews ? JSON.parse(savedViews).grid : null
  assert(Boolean(savedViewConfig?.fieldWidths && Object.keys(savedViewConfig.fieldWidths).length === 2
    && savedViewConfig.summaryByField && savedViewConfig.filters?.rules?.[0]?.value === 'اختبار حفظ'
    && savedViewConfig.sorts?.length === 1 && savedViewConfig.groups?.length === 1
    && savedViewConfig.rowHeight === 'واسع'), 'View configuration was not fully persisted')
  await page.getByRole('button', { name: 'ترتيب 1' }).click()

  await page.getByRole('button', { name: 'النماذج', exact: true }).click()
  await page.locator('.airtable-form-builder').waitFor()
  assert(await page.getByText('نموذج بيانات').count() >= 1, 'Form builder did not render')

  await page.getByRole('button', { name: 'الأتمتة', exact: true }).click()
  await page.locator('.airtable-automation-layout').waitFor()
  await page.getByRole('button', { name: /أتمتة جديدة/ }).click()
  await page.getByLabel('اسم الأتمتة الجديدة').fill('أتمتة تحقق')
  await page.getByRole('button', { name: 'إنشاء', exact: true }).click()
  await page.waitForTimeout(300)
  assert(await page.locator('.airtable-automation-layout').isVisible(), 'Automation builder is not visible')

  await page.getByRole('button', { name: 'البيانات', exact: true }).click()
  await page.locator('.airtable-grid').waitFor()
  await page.getByRole('button', { name: 'إضافة جدول', exact: true }).click()
  await page.getByRole('button', { name: 'سلة المحذوفات', exact: false }).click()
  await page.locator('.airtable-trash-drawer').waitFor()
  await page.locator('.airtable-trash-drawer').getByRole('button', { name: 'إغلاق', exact: true }).click()

  await page.getByRole('button', { name: 'فتح السجل 1', exact: true }).click()
  await page.getByRole('dialog', { name: 'تفاصيل السجل' }).waitFor()
  await page.getByLabel('ملاحظة جديدة').fill('@أحمد متابعة')
  await page.getByRole('button', { name: 'إضافة ملاحظة', exact: true }).click()
  await page.waitForTimeout(300)
  assert(await page.getByRole('dialog', { name: 'تفاصيل السجل' }).isVisible(), 'Expanded record comments panel is not visible')
  await page.getByRole('dialog', { name: 'تفاصيل السجل' }).getByRole('button', { name: 'إغلاق', exact: true }).click()

  for (const mode of ['dark', 'light']) {
    if (mode === 'light' && await page.locator('button[title="الوضع الفاتح"]').count()) {
      await page.locator('button[title="الوضع الفاتح"]').click()
    } else if (mode === 'dark' && await page.locator('button[title="الوضع الداكن"]').count()) {
      await page.locator('button[title="الوضع الداكن"]').click()
    }
    for (const [width, height, screenshot] of [
      [1366, 768, `${mode}-1366x768.png`],
      [1920, 1080, `${mode}-1920x1080.png`],
    ]) {
      await page.setViewportSize({ width, height })
      await verifyGrid(page, width)
      await capture(page, screenshot)
    }
  }

  await page.reload({ waitUntil: 'networkidle' })
  if (await page.locator('.airtable-blank-choice').isVisible().catch(() => false)) {
    await page.locator('.airtable-blank-choice').click()
  }
  await page.locator('.airtable-grid').waitFor()
  assert(await page.getByRole('textbox', { name: 'الاسم 1' }).inputValue() === 'اختبار حفظ', 'Record value did not persist across reload')
  assert(await page.getByRole('textbox', { name: 'الهاتف 1' }).inputValue() === '+966 55 100 2001', 'Phone value did not persist across reload')
  assert(await page.getByRole('button', { name: /فلتر 1/ }).count() === 1, 'Saved filter did not persist across reload')
  assert(await page.getByLabel('ارتفاع الصف').inputValue() === 'واسع', 'Saved row height did not persist across reload')
  const reloadedViews = await page.evaluate((key) => key ? localStorage.getItem(key) : null, viewStorageKey)
  assert(reloadedViews === savedViews, 'Saved view config changed unexpectedly during reload')

  await page.getByRole('button', { name: 'إضافة جدول', exact: true }).click()
  await page.getByRole('button', { name: 'جدول جديد فارغ', exact: true }).click()
  await page.getByRole('button', { name: 'الواجهات', exact: true }).click()
  const interfaceForm = page.locator('.airtable-interface-create')
  const interfaceTable = interfaceForm.getByLabel('الجدول المرتبط')
  const tableOptionCount = await interfaceTable.locator('option').count()
  await interfaceTable.selectOption({ index: tableOptionCount - 1 })
  await interfaceForm.getByLabel('اسم الواجهة').fill('لوحة اختبار فارغة')
  await interfaceForm.getByLabel('التخطيط').selectOption('dashboard')
  await interfaceForm.getByRole('button', { name: 'إنشاء مسودة' }).click()
  await page.getByRole('button', { name: /لوحة اختبار فارغة/ }).click()
  assert(await page.getByText('أضف سجلات فعلية إلى الجدول لعرض المؤشرات والرسوم.').isVisible(), 'Empty dashboard did not show a clean state')
  assert(await page.locator('.airtable-interface-kpi').count() === 0, 'Empty dashboard displayed fabricated KPI values')
  await page.getByRole('button', { name: 'نشر الواجهة', exact: true }).click()
  assert(await page.getByText('منشورة', { exact: true }).count() >= 1, 'Interface publish action did not update its state')

  await interfaceForm.getByLabel('اسم الواجهة').fill('لوحة كانبان فارغة')
  await interfaceForm.getByLabel('التخطيط').selectOption('kanban')
  await interfaceForm.getByLabel('معلّق').check()
  await interfaceForm.getByLabel('قراءة فقط').check()
  await interfaceForm.getByRole('button', { name: 'إنشاء مسودة' }).click()
  await page.getByRole('button', { name: /لوحة كانبان فارغة/ }).click()
  assert(await page.getByText('لا توجد سجلات لعرضها في اللوحة بعد.').isVisible(), 'Empty Kanban interface did not show a clean state')
  await page.getByRole('button', { name: 'نشر الواجهة', exact: true }).click()
  await page.waitForTimeout(100)
  assert((await page.locator('.airtable-interface-sidebar nav').innerText()).includes('منشورة'), 'Published interface status is not visible in the interface list')

  await page.goto(`${baseUrl}/#/admin`, { waitUntil: 'networkidle' })
  await page.getByText('العودة للتطبيق').waitFor({ state: 'visible' })
  for (const error of browserErrors) failures.push(error)
  if (failures.length) {
    console.error(`UI verification failed (${failures.length}):`)
    for (const failure of failures) console.error(`- ${failure}`)
    process.exitCode = 1
  } else {
    console.log('UI verification passed: workspace retry diagnostics, empty base, table/field/record creation, interface dashboard/kanban publish states, reload persistence, RTL header, dark/light 1366/1920 layouts, and admin route.')
    console.log(`Screenshots: ${output}`)
  }
} catch (error) {
  console.error(error)
  if (page) {
    await capture(page, 'failure-state.png').catch(() => undefined)
    console.error('Visible UI:', await page.locator('body').innerText().catch(() => 'unavailable'))
    console.error('Grid inputs:', await page.locator('.airtable-cell input').evaluateAll((items) => items.map((item) => item.outerHTML)).catch(() => []))
    console.error('Browser errors:', browserErrors)
  }
  process.exitCode = 1
} finally {
  if (browser) await browser.close()
  if (server?.listening) await new Promise((resolveClose, rejectClose) => {
    server.close((error) => error ? rejectClose(error) : resolveClose())
    server.closeAllConnections?.()
  })
}
