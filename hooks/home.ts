// Where this machine and this install put things, read from the engine at run
// time and never written into the code.
import type { EngineInterface } from 'claude-code'

import { t } from './i18n'

const slashes = (p: string) => p.replaceAll('\\', '/')
const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)

// The user's home: HOME, else USERPROFILE (Windows), else ''. Backslashes
// become `/`, so every path built on it uses one separator.
export async function homeDir($: EngineInterface): Promise<string> {
  const home =
    (await $.env.get('HOME').catch(() => undefined)) || (await $.env.get('USERPROFILE').catch(() => undefined)) || ''

  return home === '' ? '' : trimSlash(slashes(home))
}

// The engine's config folder: CLAUDE_CONFIG_DIR, else <home>/.claude.
export async function configDir($: EngineInterface): Promise<string> {
  const set = await $.env.get('CLAUDE_CONFIG_DIR').catch(() => undefined)
  if (set) return trimSlash(slashes(set))

  return `${await homeDir($)}/.claude`
}

// `<plugin>@<marketplace>`, read off the data folder the engine names
// `<plugin>-<marketplace>`; undefined when that folder is not of that form.
export async function pluginId($: EngineInterface): Promise<string | undefined> {
  const data = await $.process.hookEnv().then(env => env.CLAUDE_PLUGIN_DATA, () => undefined)
  if (!data) return undefined
  const base = trimSlash(slashes(data)).split('/').pop() ?? ''
  const prefix = `${$.plugin.name}-`
  const market = base.startsWith(prefix) ? base.slice(prefix.length) : ''

  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(market) ? `${$.plugin.name}@${market}` : undefined
}

// How to set the status folder, for this install; with no id, the menu.
export const configureHint = (id: string | undefined) =>
  id ? t().configureWith(id) : t().configureMenu
