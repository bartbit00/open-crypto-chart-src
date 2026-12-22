import { describe, expect, it } from 'vitest'
import { getAppConfig, PUBLIC_DEMO_SHARE_BASE, watermarkHtml } from '../src/app/config'
import { buildShareUrl } from '../src/plugins/shareChartHelpers'

const fork = { origin: 'https://someone.github.io', pathname: '/chart/', hostname: 'someone.github.io' }

describe('getAppConfig', () => {
  it('공개 기본값은 리퍼럴을 끄고 현재 접속 주소를 공유 기준으로 쓴다', () => {
    expect(getAppConfig({}, fork)).toEqual({
      appTitle: 'OPEN CRYPTO',
      watermark: 'OPEN CRYPTO TERMINAL',
      enableReferral: false,
      shareBaseUrl: 'https://someone.github.io/chart/'
    })
    expect(buildShareUrl('u.abc', fork)).toBe('https://someone.github.io/chart/#share=u.abc')
  })

  it('환경변수로 덮어쓴다', () => {
    const config = getAppConfig({
      VITE_APP_TITLE: 'MY DESK',
      VITE_WATERMARK: 'MY MARK',
      VITE_ENABLE_REFERRAL: 'true',
      VITE_SHARE_BASE_URL: 'https://charts.example.com/#old'
    }, fork)
    expect(config).toEqual({
      appTitle: 'MY DESK',
      watermark: 'MY MARK',
      enableReferral: true,
      shareBaseUrl: 'https://charts.example.com/'
    })
  })

  it("리퍼럴은 'true' 문자열일 때만 켠다", () => {
    for (const value of ['', 'TRUE', '1', 'false']) {
      expect(getAppConfig({ VITE_ENABLE_REFERRAL: value }, fork).enableReferral).toBe(false)
    }
  })

  it('localhost와 비브라우저는 공개 데모 주소로 폴백한다', () => {
    const local = { origin: 'http://localhost:5173', pathname: '/', hostname: 'localhost' }
    expect(getAppConfig({}, local).shareBaseUrl).toBe(PUBLIC_DEMO_SHARE_BASE)
    expect(getAppConfig({}, undefined).shareBaseUrl).toBe(PUBLIC_DEMO_SHARE_BASE)
  })

  it('워터마크 문구는 HTML로 해석되지 않는다', () => {
    expect(watermarkHtml('<img src=x>', 'oc-watermark')).toBe('<span class="oc-watermark">&lt;img src=x&gt;</span>')
  })
})
