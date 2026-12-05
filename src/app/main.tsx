import { render } from 'solid-js/web'
import TerminalApp from './TerminalApp'
import './app.less'

const root = document.getElementById('chart-root')
if (root) {
  render(() => <TerminalApp />, root)
}
