import { describe, expect, it } from 'vitest'
import {
  parseOnboardingHtml,
  resolveSafeRedirect,
  validatePublicHttpUrl,
} from '../../src/server/onboarding/urlFetcher'

describe('SSRF-safe onboarding URL validation', () => {
  it.each([
    'http://localhost/',
    'https://localhost.localdomain/',
    'http://127.0.0.1/',
    'http://10.1.2.3/',
    'http://172.16.0.1/',
    'http://172.31.255.254/',
    'http://192.168.1.10/',
    'http://169.254.169.254/',
    'http://[::1]/',
    'http://[fe80::1]/',
    'http://[fd00::1]/',
    'file:///etc/passwd',
  ])('blocks private or unsupported URL %s before making a request', async (url) => {
    await expect(validatePublicHttpUrl(url)).rejects.toThrow()
  })

  it('revalidates redirect destinations instead of allowing a private-network pivot', async () => {
    await expect(resolveSafeRedirect(
      'https://public.example/',
      'http://127.0.0.1/admin',
    )).rejects.toThrow('PRIVATE_URL_BLOCKED')
    await expect(resolveSafeRedirect(
      'https://public.example/',
      'file:///etc/passwd',
    )).rejects.toThrow('UNSUPPORTED_URL_SCHEME')
  })

  it('rejects credentials embedded in URL authority', async () => {
    await expect(validatePublicHttpUrl('https://user:pass@example.com/'))
      .rejects.toThrow('URL_CREDENTIALS_NOT_ALLOWED')
  })

  it('extracts page metadata and visible pricing and working-hours text', () => {
    const page = parseOnboardingHtml(`
      <html><head><title>Menu</title>
        <meta name="description" content="Fresh local menu">
        <meta property="og:title" content="Cafe menu">
        <meta property="og:description" content="Coffee and pastries">
        <script>Ignore private script text</script>
      </head><body><h1>Menu</h1>
        <p>Latte - 18 SAR</p><p>Working hours: 9 AM - 5 PM</p>
      </body></html>`,
    'https://public.example/menu')
    expect(page).toMatchObject({
      title: 'Menu',
      description: 'Fresh local menu',
      openGraphTitle: 'Cafe menu',
      openGraphDescription: 'Coffee and pastries',
    })
    expect(page.text).toContain('Latte - 18 SAR')
    expect(page.text).toContain('Working hours: 9 AM - 5 PM')
    expect(page.text).not.toContain('Ignore private script text')
  })
})
