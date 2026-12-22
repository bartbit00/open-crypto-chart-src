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

import { Component, For, createSignal } from 'solid-js'

import { Modal, List, Checkbox } from '../../component'

import i18n from '../../i18n'

import { IndicatorStateSet } from '../../types'
import { indicatorPluginLabel, listIndicatorPlugins } from '../../plugins/indicatorPlugin'
import {
  deleteIndicatorTemplate, loadIndicatorTemplates, saveIndicatorTemplate
} from '../../storage/indicatorTemplates'

type OnIndicatorChange = (
  params: {
    name: string
    paneId: string
    added: boolean
  }
) => void

export interface IndicatorModalProps {
  locale: string
  mainIndicators: string[]
  subIndicators: object
  onMainIndicatorChange: OnIndicatorChange
  onSubIndicatorChange: OnIndicatorChange
  currentState: () => IndicatorStateSet
  onApplyTemplate: (state: IndicatorStateSet) => void
  onClose: () => void
}

const IndicatorModal: Component<IndicatorModalProps> = props => {
  const [templates, setTemplates] = createSignal(loadIndicatorTemplates())
  const [templateName, setTemplateName] = createSignal('')
  const [templateError, setTemplateError] = createSignal(false)

  const saveTemplate = () => {
    const next = saveIndicatorTemplate(templateName(), props.currentState())
    setTemplateError(next === null)
    if (!next) return
    setTemplates(next)
    setTemplateName('')
  }

  const pluginRows = (pane: 'main' | 'sub') => listIndicatorPlugins(pane).map(plugin => {
    const name = plugin.template.name
    const checked = () => pane === 'main' ? props.mainIndicators.includes(name) : name in props.subIndicators
    return (
      <li
        class="row"
        onClick={_ => {
          if (pane === 'main') {
            props.onMainIndicatorChange({ name, paneId: 'candle_pane', added: !checked() })
          } else {
            const paneId = (props.subIndicators as Record<string, string>)[name] ?? ''
            props.onSubIndicatorChange({ name, paneId, added: !checked() })
          }
        }}>
        <Checkbox checked={checked()} label={indicatorPluginLabel(name, props.locale)!}/>
      </li>
    )
  })

  return (
    <Modal
      title={i18n('indicator', props.locale)}
      width={400}
      onClose={props.onClose}>
      <List
        class="klinecharts-pro-indicator-modal-list">
        <li class="title">{i18n('indicator_template', props.locale)}</li>
        <li class="template-form">
          <input
            name="indicatorTemplateName"
            aria-label={i18n('indicator_template_name', props.locale)}
            type="text"
            maxLength={40}
            value={templateName()}
            placeholder={i18n('indicator_template_name', props.locale)}
            onInput={e => { setTemplateName(e.currentTarget.value) }}
            onKeyDown={e => { if (e.key === 'Enter' && !e.isComposing) saveTemplate() }}/>
          <button type="button" onClick={saveTemplate}>{i18n('save', props.locale)}</button>
        </li>
        {templateError() && <li class="template-error">{i18n('indicator_template_error', props.locale)}</li>}
        <For each={templates()}>
          {template => (
            <li class="row template-row">
              <span>{template.name}</span>
              <button type="button" onClick={() => { props.onApplyTemplate(template.state) }}>{i18n('apply', props.locale)}</button>
              <button type="button" onClick={() => { setTemplates(deleteIndicatorTemplate(template.id)) }}>{i18n('delete', props.locale)}</button>
            </li>
          )}
        </For>
        <li class="title">{i18n('trend_channel_indicator', props.locale)}</li>
        {pluginRows('main')}
        <li class="title">{i18n('custom_coin_indicator', props.locale)}</li>
        {
          [
            'SQZ4H_GUIDE', 'CISD_SWEEP', 'CISD_ENTRY', 'WYCKOFF_STRUCT', 'VRVP', 'SESSION_VWAP'
          ].map(name => {
            const checked = props.mainIndicators.includes(name)
            return (
              <li
                class="row"
                onClick={_ => {
                  props.onMainIndicatorChange({ name, paneId: 'candle_pane', added: !checked })
                }}>
                <Checkbox checked={checked} label={i18n(name.toLowerCase(), props.locale)}/>
              </li>
            )
          })
        }
        <li class="title">{i18n('derivative_sub_indicator', props.locale)}</li>
        {
          [
            'CVD_SUB', 'OI_HIST', 'FUNDING_HIST'
          ].map(name => {
            const checked = name in props.subIndicators
            return (
              <li
                class="row"
                onClick={_ => {
                  // @ts-expect-error
                  props.onSubIndicatorChange({ name, paneId: props.subIndicators[name] ?? '', added: !checked })
                }}>
                <Checkbox checked={checked} label={i18n(name.toLowerCase(), props.locale)}/>
              </li>
            )
          })
        }
        <li class="title">{i18n('main_indicator', props.locale)}</li>
        {
          [
            'MA', 'EMA', 'SMA', 'BOLL', 'SAR', 'BBI'
          ].map(name => {
            const checked = props.mainIndicators.includes(name)
            return (
              <li
                class="row"
                onClick={_ => {
                  props.onMainIndicatorChange({ name, paneId: 'candle_pane', added: !checked })
                }}>
                <Checkbox checked={checked} label={i18n(name.toLowerCase(), props.locale)}/>
              </li>
            )
          })
        }
        <li class="title">{i18n('sub_indicator', props.locale)}</li>
        {pluginRows('sub')}
        {
          [
            'MA', 'EMA', 'VOL', 'MACD', 'BOLL', 'KDJ',
            'RSI', 'BIAS', 'BRAR', 'CCI', 'DMI',
            'CR', 'PSY', 'DMA', 'TRIX', 'OBV',
            'VR', 'WR', 'MTM', 'EMV', 'SAR',
            'SMA', 'ROC', 'PVT', 'BBI', 'AO'
          ].map(name => {
            const checked = name in props.subIndicators
            return (
              <li
                class="row"
                onClick={_ => {
                  // @ts-expect-error
                  props.onSubIndicatorChange({ name, paneId: props.subIndicators[name] ?? '', added: !checked });
                }}>
                <Checkbox checked={checked} label={i18n(name.toLowerCase(), props.locale)}/>
              </li>
            )
          })
        }
      </List>
    </Modal>
  )
}

export default IndicatorModal
