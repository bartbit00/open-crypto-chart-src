/**
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at

 * http://www.apache.org/licenses/LICENSE-2.0

 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { registerOverlay } from 'klinecharts'

import overlays from './extension'
import {
  registerCustomIndicators,
  CUSTOM_COIN_INDICATORS,
  DERIVATIVE_SUB_INDICATORS
} from './indicators'
import { registerIndicatorPlugin, listIndicatorPlugins } from './plugins/indicatorPlugin'
import type { IndicatorPlugin, IndicatorSettingField } from './plugins/indicatorPlugin'

import DefaultDatafeed from './DefaultDatafeed'
import BinanceDatafeed from './datafeed/BinanceDatafeed'
import MultiExchangeDatafeed, {
  DEFAULT_CRYPTO_SYMBOLS,
  fetchLiveMarketSummary,
  fetchUsdKrwRate
} from './datafeed/MultiExchangeDatafeed'
import type { FxSnapshot, LiveMarketSummary } from './datafeed/MultiExchangeDatafeed'
import { toMarketKey, parseMarketKey } from './datafeed/marketKey'
import { registerExchangeAdapter, getExchangeAdapter, listExchangeAdapters } from './datafeed/exchanges'
import type {
  ExchangeAdapter,
  ExchangeCatalogDeps,
  ExchangeHistoryRequest,
  ExchangeQuote,
  ExchangeScreener,
  ScreenerContext,
  MarketType
} from './datafeed/exchanges'
import type { MarketCapability } from './datafeed/marketCapabilities'
import KLineChartPro from './KLineChartPro'
import { calculatePayback, DEFAULT_REFERRAL_EXCHANGES } from './plugins/referralCalc'
import { calculateEventRealRoi, DEFAULT_EVENT_PRESETS } from './plugins/eventRoiCalc'
import {
  loadWorkspaceState,
  saveWorkspaceState,
  exportDrawingsJson,
  parseImportedDrawingsJson
} from './storage/drawingStorage'
import {
  GITHUB_SYNC_KEY,
  GIST_BACKUP_FILENAME,
  GIST_ALERT_STATE_FILENAME,
  GistConflictError,
  loadGithubSyncConfig,
  saveGithubSyncConfig,
  clearGithubSyncConfig,
  verifyGithubSync,
  pushBackupToGist,
  pullBackupFromGist
} from './storage/githubGistSync'
import type { GithubSyncConfig } from './storage/githubGistSync'
import type { BackupFile } from './storage/backup'

import { load } from './i18n'

import {
  Datafeed,
  ExtendedKLineData,
  SymbolInfo,
  Period,
  DatafeedSubscribeCallback,
  ChartProOptions,
  ChartPro,
  ReferralExchange,
  BonusEventPreset,
  PriceAlertItem,
  ReferralPluginOptions,
  SubscribeOptions,
  SymbolSearchOptions,
  FavoriteControls,
  ColorPreset,
  PriceAxisType,
  IndicatorState,
  IndicatorStateSet,
  CrosshairInput,
  ChartWorkspaceState
} from './types'

import './index.less'

overlays.forEach(o => { registerOverlay(o) })
registerCustomIndicators()

export {
  DefaultDatafeed,
  BinanceDatafeed,
  MultiExchangeDatafeed,
  DEFAULT_CRYPTO_SYMBOLS,
  DEFAULT_REFERRAL_EXCHANGES,
  DEFAULT_EVENT_PRESETS,
  CUSTOM_COIN_INDICATORS,
  DERIVATIVE_SUB_INDICATORS,
  KLineChartPro,
  registerCustomIndicators,
  registerIndicatorPlugin,
  listIndicatorPlugins,
  registerExchangeAdapter,
  getExchangeAdapter,
  listExchangeAdapters,
  calculatePayback,
  calculateEventRealRoi,
  fetchLiveMarketSummary,
  fetchUsdKrwRate,
  toMarketKey,
  parseMarketKey,
  loadWorkspaceState,
  saveWorkspaceState,
  exportDrawingsJson,
  parseImportedDrawingsJson,
  GITHUB_SYNC_KEY,
  GIST_BACKUP_FILENAME,
  GIST_ALERT_STATE_FILENAME,
  GistConflictError,
  loadGithubSyncConfig,
  saveGithubSyncConfig,
  clearGithubSyncConfig,
  verifyGithubSync,
  pushBackupToGist,
  pullBackupFromGist,
  load as loadLocales
}

export type {
  Datafeed,
  ExtendedKLineData,
  SymbolInfo,
  Period,
  DatafeedSubscribeCallback,
  ChartProOptions,
  ChartPro,
  ReferralExchange,
  BonusEventPreset,
  PriceAlertItem,
  ReferralPluginOptions,
  SubscribeOptions,
  SymbolSearchOptions,
  FavoriteControls,
  ColorPreset,
  PriceAxisType,
  IndicatorState,
  IndicatorStateSet,
  CrosshairInput,
  ChartWorkspaceState,
  FxSnapshot,
  LiveMarketSummary,
  IndicatorPlugin,
  IndicatorSettingField,
  ExchangeAdapter,
  ExchangeCatalogDeps,
  ExchangeHistoryRequest,
  ExchangeQuote,
  ExchangeScreener,
  ScreenerContext,
  MarketType,
  MarketCapability,
  GithubSyncConfig,
  BackupFile
}
