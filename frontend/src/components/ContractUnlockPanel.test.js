import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadJsxModule } from '../test/loadJsx.js'

const here = path.dirname(fileURLToPath(import.meta.url))

const base = {
  team: 'WRC',
  onTeam: () => {},
  busy: false,
  error: '',
  onRetry: () => {},
  configured: ['WRC', 'HRC'],
  isAdmin: false,
  masterSet: false,
  pin: '',
  onPin: () => {},
  onSubmit: () => {},
}

test('an exempt account does not see the contract PIN form', async () => {
  const { ContractUnlockPanel } = await loadJsxModule(path.join(here, 'ContractUnlockPanel.jsx'))
  const html = renderToStaticMarkup(createElement(ContractUnlockPanel, { ...base, exempt: true }))

  assert.match(html, /Opening contracts…/)
  assert.match(html, />WRC</)
  assert.match(html, />HRC</)
  assert.doesNotMatch(html, /type="password"/)
  assert.doesNotMatch(html, />Unlock</)
  assert.doesNotMatch(html, /Enter that team/)
  assert.doesNotMatch(html, /PIN or master PIN/)
})

test('access is not decided yet, so the PIN form stays hidden', async () => {
  const { ContractUnlockPanel } = await loadJsxModule(path.join(here, 'ContractUnlockPanel.jsx'))
  const html = renderToStaticMarkup(createElement(ContractUnlockPanel, { ...base, exempt: null }))

  assert.match(html, /Checking access…/)
  assert.doesNotMatch(html, /type="password"/)
  assert.doesNotMatch(html, />Unlock</)
  assert.doesNotMatch(html, /Opening contracts/)
})

test('a non-exempt account still has to enter the team PIN', async () => {
  const { ContractUnlockPanel } = await loadJsxModule(path.join(here, 'ContractUnlockPanel.jsx'))
  const html = renderToStaticMarkup(createElement(ContractUnlockPanel, { ...base, exempt: false }))

  assert.match(html, /Enter that team’s PIN to view or add files/)
  assert.match(html, /type="password"/)
  assert.match(html, /placeholder="WRC PIN"/)
  assert.match(html, />Unlock</)
  assert.doesNotMatch(html, /Opening contracts/)
  assert.doesNotMatch(html, /master PIN/)
})

test('a non-exempt admin with a master PIN still sees that prompt', async () => {
  const { ContractUnlockPanel } = await loadJsxModule(path.join(here, 'ContractUnlockPanel.jsx'))
  const html = renderToStaticMarkup(createElement(ContractUnlockPanel, {
    ...base,
    exempt: false,
    isAdmin: true,
    masterSet: true,
  }))

  assert.match(html, /type="password"/)
  assert.match(html, /placeholder="WRC PIN or master PIN"/)
  assert.match(html, /Your master PIN opens either team/)
  assert.match(html, />Unlock</)
})
