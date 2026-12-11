// Where this machine and this install put things, read from the engine at run
// time and never written into the code.
import type { EngineInterface } from 'claude-code'

import { t } from './i18n'

// ---- one spelling per path ----
// Windows writes one folder many ways (`C:\dev\app`, `c:/dev/app/`). A path
// counts as Windows' with a drive, a UNC start, or a backslash and no leading
// `/` (macOS and Linux allow a backslash inside a name).
const isWindowsPath = (p: string) => /^[A-Za-z]:([\\/]|$)/.test(p) || /^(\\\\|\/\/)[^\\/]/.test(p) || (!p.startsWith('/') && p.includes('\\'))

// The spelling to show and build on: `/` alone, the drive in upper case, no
// trailing `/` but a root's (`/`, `C:/`).
export function normPath(p: string): string {
  if (!isWindowsPath(p)) return p.length > 1 ? p.replace(/\/+$/, '') || '/' : p
  const s = p.replaceAll('\\', '/').replace(/^[a-z]:/, d => d.toUpperCase())
  const cut = s.replace(/\/+$/, '')

  return /^[A-Z]:$/.test(cut) ? `${cut}/` : cut || '/'
}

// The spelling to compare by: Windows paths ignore case, the others keep it.
export const pathKey = (p: string) => (isWindowsPath(p) ? normPath(p).toLowerCase() : normPath(p))

export const baseName = (p: string) => normPath(p).split('/').pop() || normPath(p)
export function dirName(p: string): string {
  const n = normPath(p)
  const cut = n.lastIndexOf('/')
  if (/^[A-Z]:\/[^/]*$/.test(n)) return n.slice(0, 3)

  return cut <= 0 ? '/' : n.slice(0, cut)
}

// `path` is `dir` or inside it.
export function isUnder(path: string, dir: string): boolean {
  const p = pathKey(path)
  const d = pathKey(dir)

  return p === d || p.startsWith(/^[a-z]:\/$/.test(d) ? d : `${d}/`)
}

// `~`, `~/x` and Windows' `~\x` under the home folder.
export function expandHome(p: string, home: string): string {
  if (p === '~') return normPath(home)
  if (p.startsWith('~/')) return normPath(`${home}${p.slice(1)}`)
  if (p.startsWith('~\\')) return normPath(`${home}${p.slice(1).replaceAll('\\', '/')}`)

  return normPath(p)
}

// The user's home: HOME, else USERPROFILE (Windows), else ''. Backslashes
// become `/`, so every path built on it uses one separator.
export async function homeDir($: EngineInterface): Promise<string> {
  const unix = await $.env.get('HOME').catch(() => undefined)
  const windows = await $.env.get('USERPROFILE').catch(() => undefined)
  // Git Bash may spell HOME `/c/Users/me`, which Windows itself cannot open
  const home = (unix && windows && /^\/[A-Za-z](\/|$)/.test(unix) ? windows : unix) || windows || ''

  return home === '' ? '' : normPath(home)
}

// The engine's config folder: CLAUDE_CONFIG_DIR, else <home>/.claude.
export async function configDir($: EngineInterface): Promise<string> {
  const set = await $.env.get('CLAUDE_CONFIG_DIR').catch(() => undefined)
  if (set) return normPath(set)

  return `${await homeDir($)}/.claude`
}

// `<plugin>@<marketplace>`, read off the data folder the engine names
// `<plugin>-<marketplace>`; undefined when that folder is not of that form.
export async function pluginId($: EngineInterface): Promise<string | undefined> {
  const data = await $.process.hookEnv().then(env => env.CLAUDE_PLUGIN_DATA, () => undefined)
  if (!data) return undefined
  const base = baseName(data)
  const prefix = `${$.plugin.name}-`
  const market = base.startsWith(prefix) ? base.slice(prefix.length) : ''

  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(market) ? `${$.plugin.name}@${market}` : undefined
}

// How to set the status folder, for this install; with no id, the menu.
export const configureHint = (id: string | undefined) =>
  id ? t().configureWith(id) : t().configureMenu
