/// <reference types="vite/client" />

import escape from 'lodash/escape'

/** localhost·비브라우저에서 만든 공유 링크는 남이 열 수 없어 공개 배포본을 가리킨다 */
export const PUBLIC_DEMO_SHARE_BASE = 'https://bartbit00.github.io/crypto-chart/'

export interface AppConfig {
  appTitle: string
  watermark: string
  enableReferral: boolean
  shareBaseUrl: string
}

export interface AppConfigEnv {
  [key: string]: unknown
  VITE_APP_TITLE?: string
  VITE_WATERMARK?: string
  VITE_ENABLE_REFERRAL?: string
  VITE_SHARE_BASE_URL?: string
}

export interface AppConfigLocation {
  origin: string
  pathname: string
  hostname: string
}

const LOCAL_HOSTNAMES = ['', 'localhost', '127.0.0.1']

export function getAppConfig (
  env: AppConfigEnv = import.meta.env ?? {},
  loc: AppConfigLocation | undefined = typeof window !== 'undefined' ? window.location : undefined
): AppConfig {
  const current = loc && !LOCAL_HOSTNAMES.includes(loc.hostname) ? `${loc.origin}${loc.pathname}` : undefined
  return {
    appTitle: env.VITE_APP_TITLE?.trim() || 'OPEN CRYPTO',
    watermark: env.VITE_WATERMARK?.trim() || 'OPEN CRYPTO TERMINAL',
    enableReferral: env.VITE_ENABLE_REFERRAL === 'true',
    shareBaseUrl: env.VITE_SHARE_BASE_URL?.trim().replace(/#.*$/, '') || current || PUBLIC_DEMO_SHARE_BASE
  }
}

/** 차트는 워터마크 문자열을 innerHTML로 넣으므로 이스케이프한다 */
export const watermarkHtml = (text: string, className: string): string => `<span class="${className}">${escape(text)}</span>`
