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
  assert(!headerText.includes('عودة إلى التجربة'), `${width}px: confusing return-to-trial control is still visible`)
  assert((await page.locator('.airtable-tabs button').allTextContents()).join('|') === 'البيانات|الأتمتة|الواجهات|النماذج', `${width}px: tab labels changed`)
}

async function verifyGrid(page, width) {
  await verifyHeader(page, width)
  const selectors = ['.airtable-topbar', '.airtable-table-tabs', '.airtable-view-toolbar', '.airtable-grid-layout']
  const boxes = (await Promise.all(selectors.map((selector) => page.locator(selector).boundingBox()))).map(toRect)
  for (let index = 0; index < boxes.length - 1; index += 1) {
    assert(Boolean(boxes[index]) && Boolean(boxes[index + 1]) && boxes[index].bottom <= boxes[index + 1].top + 1, `${width}px: workspace rows overlap`)
  }
  const errorBanner = page.locator('.airtable-import-error')
  if (await errorBanner.isVisible()) {
    const bannerBox = toRect(await errorBanner.boundingBox())
    const toolbarBox = toRect(await page.locator('.airtable-view-toolbar').boundingBox())
    assert(Boolean(bannerBox) && Boolean(toolbarBox) && bannerBox.bottom <= toolbarBox.top + 1,
      `${width}px: workspace error banner overlaps the view toolbar`)
  }
  const sidebar = page.locator('.airtable-views-panel')
  if (await sidebar.isVisible()) {
    const sidebarBox = toRect(await sidebar.boundingBox())
    const gridBox = toRect(await page.locator('.airtable-grid-wrap').boundingBox())
    assert(Boolean(sidebarBox) && Boolean(gridBox) && !overlaps(sidebarBox, gridBox), `${width}px: views sidebar overlaps the grid`)
  }
  const controlHeader = toRect(await page.locator('.airtable-grid-header [role="columnheader"]').first().boundingBox())
  const firstRow = page.locator('.airtable-grid-row[role="row"]:not(.airtable-grid-header)').first()
  if (await firstRow.count()) {
    const controlCell = toRect(await firstRow.locator('.airtable-row-controls').boundingBox())
    assert(Boolean(controlHeader) && Math.abs(controlHeader.right - controlHeader.left - 64) <= 1,
      `${width}px: unified row-control header is not 64px`)
    assert(Boolean(controlCell) && Math.abs(controlCell.right - controlCell.left - 64) <= 1,
      `${width}px: unified row-control cell is not 64px`)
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
    assert(Math.abs(popoverBox.right - popoverBox.left - 320) <= 2, `Add-field popover should be 320px wide: ${JSON.stringify(popoverBox)}`)
    assert(popoverBox.left >= 0 && popoverBox.right <= page.viewportSize().width, `Add-field popover is clipped horizontally: ${JSON.stringify({ anchorBox, popoverBox })}`)
    assert(popoverBox.top >= headerBox.bottom, `Add-field popover overlaps the workspace header: ${JSON.stringify({ headerBox, popoverBox })}`)
    assert(Math.abs(popoverBox.left - anchorBox.left) < page.viewportSize().width / 2, `Add-field popover is not anchored near the column button: ${JSON.stringify({ anchorBox, popoverBox })}`)
    const verticalGap = popoverBox.top >= anchorBox.bottom
      ? popoverBox.top - anchorBox.bottom
      : anchorBox.top - popoverBox.bottom
    assert(verticalGap <= 16, `Add-field popover is not vertically adjacent to its anchor: ${JSON.stringify({ anchorBox, popoverBox })}`)
  }
  const typeGroups = dialog.locator('.airtable-field-groups')
  assert(await typeGroups.locator('h3').count() === 6, 'Add-field picker should show all six grouped categories')
  const scrollBehavior = await typeGroups.evaluate((element) => ({
    overflowY: getComputedStyle(element).overflowY,
    overflowX: getComputedStyle(element).overflowX,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }))
  assert(scrollBehavior.overflowY === 'auto' && scrollBehavior.overflowX !== 'auto'
    && scrollBehavior.scrollHeight > scrollBehavior.clientHeight,
  `Add-field type list should use one vertical scroller: ${JSON.stringify(scrollBehavior)}`)
  if (name === 'الهاتف') await capture(page, 'step3-add-field-picker.png')
  await dialog.getByLabel('البحث عن نوع الحقل').fill(typeLabel)
  await dialog.locator('.airtable-field-groups').getByRole('button', { name: typeLabel }).click()
  await dialog.getByLabel('اسم الحقل').fill(name)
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
  page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  page.setDefaultTimeout(10000)
  page.on('console', (message) => { if (message.type() === 'error') browserErrors.push(`console: ${message.text()}`) })
  page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`))
  await page.goto(baseUrl, { waitUntil: 'networkidle' })
  const welcomeChat = page.locator('.sw-welcome')
  if (await welcomeChat.isVisible().catch(() => false)) {
    await page.getByRole('button', { name: 'متجر إلكتروني', exact: true }).click()
    const journeyInput = page.getByLabel('اكتب رسالتك')
    await journeyInput.fill('متجر الاختبار')
    await journeyInput.press('Enter')
    await journeyInput.fill('من ٩ صباحًا إلى ١٠ مساءً')
    await journeyInput.press('Enter')
    await journeyInput.fill('استبدال خلال ٧ أيام')
    await journeyInput.press('Enter')
    await journeyInput.fill('فرع الرياض والمملكة')
    await journeyInput.press('Enter')
    await journeyInput.fill('مدى ونقد وتحويل')
    await journeyInput.press('Enter')
    await journeyInput.fill('لا يوجد حد أدنى')
    await journeyInput.press('Enter')
    await journeyInput.fill('أقصى خصم 10٪')
    await journeyInput.press('Enter')
    await journeyInput.fill('مصري')
    await journeyInput.press('Enter')
    await page.locator('.sw-split').waitFor({ state: 'visible', timeout: 15000 })
    assert(await page.getByRole('button', { name: 'تجربة المحادثة', exact: true }).isVisible(), 'Trial simulator tab is missing')
    assert(await page.getByRole('button', { name: 'العملاء', exact: true }).isVisible(), 'Trial CRM tab is missing')
    assert(await page.getByRole('button', { name: 'ربط واتساب', exact: true }).isVisible(), 'WhatsApp tab is missing')
    await capture(page, 'journey-trial-dark.png')

    const simulatorInput = page.locator('.simulator-chat form input')
    await simulatorInput.fill('هل يوجد خصم؟')
    await page.locator('.simulator-chat form').getByRole('button', { name: 'إرسال' }).click()
    await page.waitForTimeout(300)
    assert(await page.getByText(/محادثة تجريبية عبر واتساب/).count() >= 1, 'Trial simulator did not update the live CRM')

    await page.getByLabel('اكتب رسالتك').fill('أضف عمود للمدينة')
    await page.getByLabel('اكتب رسالتك').press('Enter')
    await page.waitForTimeout(500)
    assert(await page.getByText(/أضفت عمود|نفّذت التعديل|عدّلت لك التجربة/).count() >= 1, 'Persistent tweak loop was not confirmed')

    await page.getByRole('button', { name: 'ربط واتساب', exact: true }).click()
    await page.getByLabel('رقم واتساب').fill('+966500000000')
    await page.getByRole('button', { name: 'حفظ رقم النشاط', exact: true }).click()
    await capture(page, 'journey-whatsapp-dark.png')

    await page.getByRole('button', { name: 'اشترك وفعّل نظامك', exact: true }).click()
    await page.getByRole('dialog', { name: 'اشتراك وفعّل نظامك' }).waitFor()
    await page.getByRole('tab', { name: 'دفع يدوي', exact: true }).click()
    assert(await page.getByLabel('طريقة الدفع').isVisible(), 'Manual payment method selector is missing')
    await capture(page, 'journey-subscribe-dark.png')
    await page.getByRole('dialog', { name: 'اشتراك وفعّل نظامك' }).getByRole('button', { name: 'إغلاق' }).click()

    for (const mode of ['dark', 'light']) {
      if (mode === 'light' && await page.locator('button[title="الوضع الفاتح"]').count()) {
        await page.locator('button[title="الوضع الفاتح"]').click()
      } else if (mode === 'dark' && await page.locator('button[title="الوضع الداكن"]').count()) {
        await page.locator('button[title="الوضع الداكن"]').click()
      }
      for (const [width, height, screenshot] of [
        [1366, 768, `journey-${mode}-1366x768.png`],
        [1920, 1080, `journey-${mode}-1920x1080.png`],
      ]) {
        await page.setViewportSize({ width, height })
        const trialBar = page.locator('.sw-trial-bar')
        const trialBox = toRect(await trialBar.boundingBox())
        assert(Boolean(trialBox) && trialBox.left >= 0 && trialBox.right <= width,
          `${width}px: trial bar is clipped`)
        await capture(page, screenshot)
      }
    }

    await page.getByRole('button', { name: 'فتح لوحة البيانات الكاملة', exact: true }).click()
  }
  const blankChoice = page.locator('.airtable-blank-choice')
  if (await blankChoice.isVisible().catch(() => false)) await blankChoice.click()
  await page.locator('.airtable-empty-table').waitFor()
  assert(await page.locator('.airtable-table-list').count() === 0, 'A new base should not contain pre-populated table tabs')
  assert(await page.locator('.airtable-grid-row').count() === 0, 'A new base should not contain sample grid rows')
  await capture(page, 'empty-base.png')
  await page.getByRole('button', { name: 'إنشاء جدول' }).click()
  await page.locator('.airtable-grid').waitFor()
  const primaryHeader = page.locator('.airtable-grid-header [role="columnheader"]').nth(1)
  assert((await primaryHeader.innerText()).includes('الاسم'), 'New table did not create its primary الاسم field')
  await primaryHeader.getByRole('button', { name: /قائمة الحقل/ }).click()
  assert(await page.getByRole('menuitem', { name: 'إخفاء الحقل' }).isDisabled(), 'Primary field hide action was not disabled')
  assert(await page.getByRole('menuitem', { name: 'حذف الحقل' }).isDisabled(), 'Primary field delete action was not disabled')
  await page.keyboard.press('Escape')
  await addField(page, 'الهاتف', 'هاتف')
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
  const contextRow = page.locator('.airtable-grid-row[role="row"]:not(.airtable-grid-header)').first()
  const contextRowBox = toRect(await contextRow.boundingBox())
  if (contextRowBox) {
    const contextX = Math.min(page.viewportSize().width - 4, contextRowBox.right - 4)
    const contextY = Math.min(page.viewportSize().height - 4, contextRowBox.top + 4)
    await page.mouse.click(contextX, contextY, { button: 'right' })
    const contextMenu = page.locator('.airtable-row-context-menu')
    await contextMenu.waitFor({ state: 'visible' })
    const menuBox = toRect(await contextMenu.boundingBox())
    assert(Boolean(menuBox) && menuBox.left >= 0 && menuBox.top >= 0
      && menuBox.right <= page.viewportSize().width && menuBox.bottom <= page.viewportSize().height,
    `Row context menu escaped viewport bounds: ${JSON.stringify(menuBox)}`)
    for (const label of ['توسيع السجل', 'إدراج سجل قبله', 'إدراج سجل بعده', 'تكرار السجل', 'إضافة تعليق', 'نسخ رابط السجل', 'نسخ معرّف السجل', 'حذف السجل']) {
      const item = contextMenu.getByRole('menuitem', { name: label, exact: true })
      assert(await item.isVisible(), `Row context menu is missing ${label}`)
      assert(await item.locator('svg').count() === 1, `Row context action ${label} is missing its Lucide icon`)
    }
    assert(await contextMenu.getByRole('separator').count() === 3, 'Row context menu should contain three group separators')
    assert((await contextMenu.getByRole('menuitem', { name: 'حذف السجل', exact: true }).getAttribute('class'))?.includes('danger'),
      'Delete row action is not styled as destructive')
    await capture(page, 'level1-row-context-menu.png')
    await page.keyboard.press('Escape')
  }
  await page.locator('.airtable-grid-header').getByRole('button', { name: /قائمة الحقل/ }).nth(1).click()
  await capture(page, 'step3-column-menu.png')
  await page.getByRole('menuitem', { name: 'تعديل الحقل' }).click()
  const editFieldDialog = page.getByRole('dialog', { name: 'تعديل حقل' })
  assert(await editFieldDialog.getByLabel('اسم الحقل').inputValue() === 'الهاتف', 'Column menu did not open the selected field editor')
  await editFieldDialog.getByRole('button', { name: 'إلغاء' }).click()
  await page.getByRole('button', { name: 'بحث' }).click()
  await page.getByRole('searchbox', { name: 'بحث' }).fill('اختبار حفظ')
  assert(await page.getByRole('textbox', { name: 'الاسم 1' }).inputValue() === 'اختبار حفظ', 'Inline cell edit did not appear in the grid')
  await page.getByRole('searchbox', { name: 'بحث' }).fill('')
  await page.getByRole('button', { name: /فلتر/ }).click()
  await page.getByRole('button', { name: /إضافة شرط/ }).click()
  await page.getByRole('textbox', { name: 'قيمة الفلتر' }).fill('اختبار حفظ')
  await page.getByRole('button', { name: /تجميع/ }).click()
  await page.getByLabel('المستوى 1').selectOption({ label: 'الاسم' })
  await page.getByRole('button', { name: /ترتيب/ }).click()
  await page.getByRole('button', { name: /إضافة ترتيب/ }).click()
  await page.getByLabel('ارتفاع الصف').click()
  await page.getByRole('menuitem', { name: 'واسع' }).click()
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
  await page.getByRole('button', { name: /ترتيب/ }).click()

  await page.getByRole('tab', { name: 'النماذج', exact: true }).click()
  await page.locator('.airtable-form-builder').waitFor()
  assert(await page.getByText('نموذج بيانات').count() >= 1, 'Form builder did not render')

  await page.getByRole('tab', { name: 'الأتمتة', exact: true }).click()
  await page.locator('.airtable-automation-layout').waitFor()
  await page.getByRole('button', { name: /أتمتة جديدة/ }).click()
  await page.getByLabel('اسم الأتمتة الجديدة').fill('أتمتة تحقق')
  await page.getByRole('button', { name: 'إنشاء', exact: true }).click()
  await page.waitForTimeout(300)
  assert(await page.locator('.airtable-automation-layout').isVisible(), 'Automation builder is not visible')
  const automationRows = page.locator('.airtable-automation-row')
  assert(await page.locator('.switch.on').count() === 0, 'An automation without server activation was shown active')
  assert(await page.getByText('اجتاز الاختبار', { exact: true }).count() === 0,
    'Automation reported success without a persisted run result')
  if (await automationRows.count()) {
    assert(await automationRows.locator('.airtable-not-configured').count() === await automationRows.count(),
      'Unconfigured automation was not clearly labeled')
  }
  await page.getByRole('tab', { name: 'التكاملات', exact: true }).click()
  assert(await page.getByText('غير متصل / غير مهيأ', { exact: true }).count() === 5,
    'Unconfigured integrations must not appear connected')

  await page.getByRole('tab', { name: 'البيانات', exact: true }).click()
  await page.locator('.airtable-grid').waitFor()
  await page.getByRole('button', { name: 'المساعد', exact: true }).click()
  const assistantDrawer = page.locator('.airtable-assistant-drawer')
  await assistantDrawer.waitFor()
  const assistantHeader = assistantDrawer.locator(':scope > header')
  const headerBox = toRect(await assistantHeader.boundingBox())
  const closeBox = toRect(await assistantDrawer.getByRole('button', { name: 'إغلاق المساعد' }).boundingBox())
  const composer = assistantDrawer.locator('.airtable-assistant-composer')
  const input = composer.getByLabel('طلب إلى Omni')
  const send = composer.getByRole('button', { name: 'إنشاء معاينة' })
  const sendBox = toRect(await send.boundingBox())
  const sendIconBox = toRect(await send.locator('svg').boundingBox())
  assert(Boolean(headerBox) && Math.abs(headerBox.bottom - headerBox.top - 48) <= 1, 'Assistant drawer header is not 48px high')
  assert(Boolean(closeBox) && closeBox.right - closeBox.left === 28 && closeBox.bottom - closeBox.top === 28,
    'Assistant close button is not a 28px square')
  assert(Boolean(sendBox) && sendBox.right - sendBox.left === 32 && sendBox.bottom - sendBox.top === 32,
    'Assistant send button is not a 32px square')
  if (sendBox && sendIconBox) {
    assert(Math.abs((sendBox.left + sendBox.right) / 2 - (sendIconBox.left + sendIconBox.right) / 2) <= 1
      && Math.abs((sendBox.top + sendBox.bottom) / 2 - (sendIconBox.top + sendIconBox.bottom) / 2) <= 1,
    'Assistant send icon is not centered')
  }
  const composerStyle = await input.evaluate((element) => ({
    height: element.getBoundingClientRect().height,
    radius: getComputedStyle(element).borderRadius,
  }))
  assert(composerStyle.height === 40 && composerStyle.radius === '8px', 'Assistant composer is not a 40px, 8px-radius input')
  const assistantText = await assistantDrawer.innerText()
  for (const canned of ['ضيف عمود للمدينة', 'اعملي فاتورة', 'ابعت حملة تذكير', 'رجّعني لآخر تعديل']) {
    assert(!assistantText.includes(canned), `Assistant contains a canned prompt: ${canned}`)
  }
  await capture(page, 'step3-assistant.png')
  await page.getByRole('button', { name: 'إغلاق المساعد' }).click()
  await page.getByRole('button', { name: 'مشاركة', exact: true }).click()
  const shareDialog = page.getByRole('dialog', { name: 'مشاركة مساحة العمل' })
  await shareDialog.waitFor()
  await capture(page, 'step3-share-dialog.png')
  await shareDialog.getByRole('button', { name: 'إغلاق' }).click()
  await page.getByRole('button', { name: 'الإعدادات' }).click()
  await page.getByRole('menuitem', { name: 'API والمطوّرون' }).click()
  await page.locator('.airtable-api-docs-body').waitFor()
  await capture(page, 'step3-api-docs.png')
  await page.getByRole('button', { name: 'إغلاق' }).click()
  await page.getByRole('button', { name: 'إضافة جدول', exact: true }).click()
  await page.getByRole('button', { name: 'سلة المحذوفات', exact: false }).click()
  await page.locator('.airtable-trash-drawer').waitFor()
  await page.locator('.airtable-trash-drawer').getByRole('button', { name: 'إغلاق', exact: true }).click()

  const recordRow = page.locator('.airtable-grid-row[role="row"]:not(.airtable-grid-header)').first()
  await recordRow.hover()
  await recordRow.getByRole('button', { name: 'فتح السجل 1', exact: true }).click()
  const recordDialog = page.getByRole('dialog', { name: 'تفاصيل السجل' })
  await recordDialog.waitFor()
  const recordPanel = toRect(await recordDialog.boundingBox())
  assert(Boolean(recordPanel) && recordPanel.right - recordPanel.left <= 560,
    'Record details did not open as a split side panel')
  assert(await recordDialog.locator('.airtable-record-fields').count() === 1
    && await recordDialog.locator('.airtable-record-activity').count() === 1,
  'Split record panel must show fields and activity timeline side by side')
  await capture(page, 'step3-record-details.png')
  await page.getByLabel('ملاحظة جديدة').fill('@أحمد متابعة')
  await page.getByRole('button', { name: 'إضافة ملاحظة', exact: true }).click()
  await page.waitForTimeout(300)
  assert(await page.getByRole('dialog', { name: 'تفاصيل السجل' }).isVisible(), 'Expanded record comments panel is not visible')
  assert(await page.getByText('@أحمد متابعة', { exact: true }).count() === 1, 'Record activity did not show the persisted note')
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
  const fullWorkspaceToggle = page.getByRole('button', { name: 'فتح لوحة البيانات الكاملة', exact: true })
  if (await fullWorkspaceToggle.isVisible().catch(() => false)) {
    await fullWorkspaceToggle.click()
  }
  if (await page.locator('.airtable-blank-choice').isVisible().catch(() => false)) {
    await page.locator('.airtable-blank-choice').click()
  }
  await page.locator('.airtable-grid').waitFor()
  assert(await page.getByRole('textbox', { name: 'الاسم 1' }).inputValue() === 'اختبار حفظ', 'Record value did not persist across reload')
  assert(await page.getByRole('textbox', { name: 'الهاتف 1' }).inputValue() === '+966 55 100 2001', 'Phone value did not persist across reload')
  const reloadedRecord = page.locator('.airtable-grid-row[role="row"]:not(.airtable-grid-header)').first()
  await reloadedRecord.hover()
  await reloadedRecord.getByRole('button', { name: 'فتح السجل 1', exact: true }).click()
  await page.getByRole('dialog', { name: 'تفاصيل السجل' }).waitFor()
  assert(await page.getByText('@أحمد متابعة', { exact: true }).count() === 1, 'Record activity note did not persist across reload')
  await page.getByRole('dialog', { name: 'تفاصيل السجل' }).getByRole('button', { name: 'إغلاق', exact: true }).click()
  const reloadedFilterButtons = await page.getByRole('button', { name: /فلتر/ }).allTextContents()
  assert(reloadedFilterButtons.some((text) => text.includes('1')),
    `Saved filter did not persist across reload: buttons=${JSON.stringify(reloadedFilterButtons)}; storage=${await page.evaluate((key) => key ? localStorage.getItem(key) : null, viewStorageKey)}`)
  await page.getByLabel('ارتفاع الصف').click()
  assert(await page.getByRole('menuitem', { name: 'واسع (الحالي)' }).count() === 1, 'Saved row height did not persist across reload')
  await page.keyboard.press('Escape')
  const reloadedViews = await page.evaluate((key) => key ? localStorage.getItem(key) : null, viewStorageKey)
  assert(reloadedViews === savedViews, 'Saved view config changed unexpectedly during reload')

  await page.getByRole('button', { name: 'إضافة جدول', exact: true }).click()
  await page.getByRole('button', { name: 'جدول جديد فارغ', exact: true }).click()
  await page.getByRole('tab', { name: 'الواجهات', exact: true }).click()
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
  assert(await page.getByText('أضف سجلاً إلى الجدول لبدء استخدام العرض.').isVisible(), 'Empty Kanban interface did not show a clean state')
  await page.getByRole('button', { name: 'نشر الواجهة', exact: true }).click()
  await page.waitForTimeout(100)
  assert((await page.locator('.airtable-interface-sidebar nav').innerText()).includes('منشورة'), 'Published interface status is not visible in the interface list')

  const workspaceContext = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    storageState: await page.context().storageState(),
  })
  await page.close()
  page = await workspaceContext.newPage()
  page.setDefaultTimeout(10000)
  page.on('console', (message) => { if (message.type() === 'error') browserErrors.push(`console: ${message.text()}`) })
  page.on('pageerror', (error) => browserErrors.push(`pageerror: ${error.message}`))
  await page.goto(baseUrl, { waitUntil: 'networkidle' })
  const reopenWorkspace = page.getByRole('button', { name: 'فتح لوحة البيانات الكاملة', exact: true })
  if (await reopenWorkspace.isVisible().catch(() => false)) await reopenWorkspace.click()
  if (await page.locator('.airtable-blank-choice').isVisible().catch(() => false)) await page.locator('.airtable-blank-choice').click()
  await page.locator('.airtable-grid').waitFor()

  await page.getByRole('tab', { name: 'البيانات', exact: true }).click()
  await page.getByRole('button', { name: 'إضافة جدول', exact: true }).click()
  await page.getByRole('button', { name: /قالب جهات الاتصال والشركات والصفقات/ }).click()
  const dealsTableTab = page.locator('.airtable-table-tab button').filter({ hasText: 'الصفقات' })
  await dealsTableTab.waitFor()
  await dealsTableTab.click()
  await page.locator('.airtable-views-panel').getByRole('button', { name: 'جدول', exact: true }).click()
  await page.locator('.airtable-grid-header').waitFor()
  for (const field of ['الاسم', 'القيمة', 'المرحلة', 'النشاط التالي', 'المسؤول']) {
    assert(await page.getByRole('columnheader', { name: new RegExp(field) }).count() === 1, `CRM deals table is missing ${field}`)
  }
  assert(await page.locator('.airtable-grid-row[role="row"]:not(.airtable-grid-header)').count() === 0,
    'CRM template must start with no sample deal records')
  await page.locator('.airtable-views-panel').getByRole('button', { name: 'اليوم', exact: true }).click()
  await page.locator('.airtable-today-dashboard').waitFor()
  for (const card of await page.locator('.airtable-today-card').all()) {
    assert(await card.locator('header output').innerText() === '0', 'Empty Today dashboard should display a real zero count')
  }
  assert(await page.getByText('لا توجد متابعات متأخرة', { exact: true }).isVisible(),
    'Empty Today dashboard did not explain the zero overdue count')
  assert(await page.getByText('لا توجد صفقات بعد', { exact: true }).isVisible(),
    'Empty Today dashboard did not explain the zero deal count')
  assert(await page.getByText('لا توجد جهات اتصال جديدة اليوم', { exact: true }).isVisible(),
    'Empty Today dashboard did not explain the zero new-contact count')
  for (const mode of ['dark', 'light']) {
    const lightThemeButton = page.locator('button[title="الوضع الفاتح"]')
    const darkThemeButton = page.locator('button[title="الوضع الداكن"]')
    if (mode === 'light' && await lightThemeButton.count()) await lightThemeButton.click()
    if (mode === 'dark' && await darkThemeButton.count()) await darkThemeButton.click()
    for (const [width, height] of [[1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height })
      await capture(page, `crm-today-empty-${mode}-${width}x${height}.png`)
    }
  }
  await page.locator('.airtable-views-panel').getByRole('button', { name: 'جدول', exact: true }).click()
  await page.locator('.airtable-add-row button').click()
  const overdueDate = await page.evaluate(() => {
    const date = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    date.setMinutes(date.getMinutes() - date.getTimezoneOffset())
    return date.toISOString().slice(0, 16)
  })
  await page.getByRole('textbox', { name: 'الاسم 1' }).fill('صفقة تحقق')
  await page.getByLabel('القيمة 1').fill('2500')
  await page.getByLabel('النشاط التالي 1').fill(overdueDate)
  await page.getByLabel('المسؤول 1').fill('فريق الاختبار')
  await page.getByLabel('المرحلة 1').selectOption({ label: 'جديدة' })
  await page.waitForTimeout(500)
  await page.locator('.airtable-views-panel').getByRole('button', { name: 'كانبان', exact: true }).click()
  const kanbanCard = page.getByRole('button', { name: /صفقة تحقق/ })
  await kanbanCard.waitFor()
  assert((await kanbanCard.innerText()).includes('2,500'), 'Deals Kanban card did not show the live record value')
  assert((await kanbanCard.innerText()).includes('فريق الاختبار'), 'Deals Kanban card did not show the live record owner')
  await kanbanCard.dragTo(page.locator('.airtable-kanban > section').nth(1))
  await page.getByRole('button', { name: /صفقة تحقق/ }).getByText('مؤهلة', { exact: true }).waitFor()
  await capture(page, 'crm-deals-kanban.png')

  await page.locator('.airtable-table-tab button').filter({ hasText: 'جهات الاتصال' }).click()
  await page.waitForFunction(() => document.querySelector('.airtable-table-tab button.active')?.textContent?.trim() === 'جهات الاتصال')
  await page.locator('.airtable-add-row button').click()
  await page.getByRole('textbox', { name: 'الاسم 1' }).fill('جهة اتصال تحقق')
  await page.waitForTimeout(400)
  await page.locator('.airtable-views-panel').getByRole('button', { name: 'اليوم', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.airtable-views-panel button.active')?.textContent?.trim() === 'اليوم')
  await page.locator('.airtable-today-dashboard').waitFor()
  assert(await page.locator('.airtable-today-card').nth(0).locator('output').innerText() === '1',
    'Today dashboard did not count the real overdue deal')
  assert(await page.locator('.airtable-today-card').nth(1).getByText('مؤهلة', { exact: true }).count() === 1,
    'Today dashboard did not group the deal under its live stage')
  assert(await page.locator('.airtable-today-card').nth(2).locator('output').innerText() === '1',
    'Today dashboard did not count the real contact created today')
  await page.reload({ waitUntil: 'networkidle' })
  const fullWorkspaceAfterTodayReload = page.getByRole('button', { name: 'فتح لوحة البيانات الكاملة', exact: true })
  if (await fullWorkspaceAfterTodayReload.isVisible().catch(() => false)) await fullWorkspaceAfterTodayReload.click()
  await page.locator('.airtable-today-dashboard').waitFor()
  assert(await page.locator('.airtable-today-card').nth(0).locator('output').innerText() === '1',
    'Today dashboard overdue count did not persist across reload')
  assert(await page.locator('.airtable-today-card').nth(1).getByText('مؤهلة', { exact: true }).count() === 1,
    'Deals Kanban stage change did not persist across reload')
  assert(await page.locator('.airtable-today-card').nth(2).locator('output').innerText() === '1',
    'Today dashboard new-contact count did not persist across reload')
  for (const mode of ['dark', 'light']) {
    const lightThemeButton = page.locator('button[title="الوضع الفاتح"]')
    const darkThemeButton = page.locator('button[title="الوضع الداكن"]')
    if (mode === 'light' && await lightThemeButton.count()) await lightThemeButton.click()
    if (mode === 'dark' && await darkThemeButton.count()) await darkThemeButton.click()
    for (const [width, height] of [[1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height })
      await capture(page, `crm-today-${mode}-${width}x${height}.png`)
    }
  }

  await page.goto(`${baseUrl}/#/admin`, { waitUntil: 'networkidle' })
  await page.getByText('العودة للتطبيق').waitFor({ state: 'visible' })
  for (const error of browserErrors) failures.push(error)
  if (failures.length) {
    console.error(`UI verification failed (${failures.length}):`)
    for (const failure of failures) console.error(`- ${failure}`)
    process.exitCode = 1
  } else {
    console.log('UI verification passed: workspace setup, row context menu, persisted activity, empty CRM template, live Deals Kanban drag/reload, real Today metrics/reload, interface dashboard/kanban publishing, RTL layouts, and admin route.')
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
