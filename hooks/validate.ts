// A small JSON Schema (draft 2020-12) checker for the keywords that
// schema/helm-status.schema.json uses, and no others. A mod cannot load npm
// packages or JSON files, so the schema is read from the plugin's own folder
// at run time and walked here.
//
// Lenient mode (a file whose minor version is newer than Helm's, same major)
// lets unknown fields and unknown enum values through, as schema/README.md §7
// says; everything else is checked as usual.

import { t as tr } from './i18n'

export type Schema = { [key: string]: unknown }
type Root = { $defs?: Record<string, Schema> }

export type Check = { root: Root & Schema; isLenient: boolean }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const typeOf = (v: unknown) =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v

const hasType = (v: unknown, t: string) => {
  const actual = typeOf(v)

  return actual === t || (t === 'number' && actual === 'integer')
}

const typeWord = (type: string): string => {
  const w = tr()
  const words: Record<string, string> = {
    string: w.typeString,
    integer: w.typeInteger,
    number: w.typeNumber,
    boolean: w.typeBoolean,
    object: w.typeObject,
    array: w.typeArray,
    null: 'null',
  }

  return words[type] ?? type
}

// RFC 3339 with a time zone, and a real calendar date.
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/
const isDate = (y: string, m: string, d: string) => {
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)))

  return date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d)
}
const FORMATS: Record<string, (s: string) => boolean> = {
  date: s => {
    const m = DATE.exec(s)

    return m !== null && isDate(m[1]!, m[2]!, m[3]!)
  },
  'date-time': s => {
    const m = DATE_TIME.exec(s)

    return m !== null && isDate(m[1]!, m[2]!, m[3]!) && Number(m[4]) < 24 && Number(m[5]) < 60 && Number(m[6]) < 61
  },
  uri: s => /^[a-zA-Z][a-zA-Z0-9+.-]*:[^\s]*$/.test(s),
}

const at = (path: string) => (path === '' ? tr().root : path)
// `<path><sep><what is wrong>`; the path part is what oneOf weighs below.
const fail = (path: string, what: string) => `${at(path)}${tr().sep}${what}`
const show = (v: unknown) => (typeof v === 'string' ? `"${v}"` : JSON.stringify(v))

// The first error found at `path`, in words; undefined when the value fits.
function first(c: Check, s: Schema | boolean, v: unknown, path: string): string | undefined {
  if (s === true) return undefined
  if (s === false) return fail(path, tr().vNotAllowed)

  if (typeof s.$ref === 'string') {
    const name = /^#\/\$defs\/(.+)$/.exec(s.$ref)?.[1]
    const target = name ? c.root.$defs?.[name] : undefined
    if (!target) return tr().vNoRef(s.$ref)
    const e = first(c, target, v, path)
    if (e) return e
  }

  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? (s.type as string[]) : [s.type as string]
    if (!types.some(t => hasType(v, t))) return fail(path, tr().vType(types.map(typeWord).join(tr().or)))
  }
  if ('const' in s && JSON.stringify(v) !== JSON.stringify(s.const)) return fail(path, tr().vConst(show(s.const)))
  if (Array.isArray(s.enum) && !s.enum.some(x => JSON.stringify(x) === JSON.stringify(v)) && !c.isLenient)
    return fail(path, tr().vEnum(show(v), s.enum.map(show).join(tr().listSep)))

  if (typeof v === 'string') {
    const length = [...v].length
    if (typeof s.minLength === 'number' && length < s.minLength) return fail(path, tr().vTooShort)
    if (typeof s.maxLength === 'number' && length > s.maxLength) return fail(path, tr().vTooLong(s.maxLength))
    if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v)) return fail(path, tr().vPattern)
    if (typeof s.format === 'string' && FORMATS[s.format] && !FORMATS[s.format]!(v))
      return fail(path, s.format === 'uri' ? tr().vUri : tr().vDate)
  }
  if (typeof v === 'number') {
    if (typeof s.minimum === 'number' && v < s.minimum) return fail(path, tr().vMin(s.minimum))
    if (typeof s.maximum === 'number' && v > s.maximum) return fail(path, tr().vMax(s.maximum))
  }

  if (isObj(v)) {
    for (const key of (s.required as string[] | undefined) ?? [])
      if (!(key in v)) return fail(path, tr().vRequired(key))
    const props = (s.properties as Record<string, Schema> | undefined) ?? {}
    for (const [key, sub] of Object.entries(props)) {
      if (!(key in v)) continue
      const e = first(c, sub, v[key], path ? `${path}.${key}` : key)
      if (e) return e
    }
    if (s.additionalProperties === false && !c.isLenient) {
      const extra = Object.keys(v).find(k => !(k in props))
      if (extra !== undefined) return fail(path, tr().vExtra(extra))
    }
  }
  if (Array.isArray(v)) {
    if (typeof s.minItems === 'number' && v.length < s.minItems) return fail(path, tr().vMinItems(s.minItems))
    if (typeof s.maxItems === 'number' && v.length > s.maxItems) return fail(path, tr().vMaxItems(s.maxItems))
  }
  if (Array.isArray(v) && s.items !== undefined) {
    for (let i = 0; i < v.length; i++) {
      const e = first(c, s.items as Schema, v[i], `${path}[${i}]`)
      if (e) return e
    }
  }

  for (const sub of (s.allOf as Schema[] | undefined) ?? []) {
    const e = first(c, sub, v, path)
    if (e) return e
  }
  if (Array.isArray(s.oneOf)) {
    const errors = (s.oneOf as Schema[]).map(sub => first(c, sub, v, path))
    const passed = errors.filter(e => e === undefined).length
    if (passed === 0) {
      // the alternative that got deepest into the value names the problem best
      const depth = (e?: string) => (e ?? '').split(tr().sep)[0]!.length
      return errors.reduce((a, b) => (depth(b) > depth(a) ? b : a)) ?? fail(path, tr().vNoneMatch)
    }
    if (passed > 1) return fail(path, tr().vManyMatch)
  }
  if (s.not !== undefined && first(c, s.not as Schema, v, path) === undefined) {
    const banned = isObj(s.not) && Array.isArray(s.not.required) ? (s.not.required as string[]) : []

    return banned.length > 0 ? fail(path, tr().vBanned(banned.join(tr().listSep))) : fail(path, tr().vNotForm)
  }
  if (s.if !== undefined) {
    const holds = first(c, s.if as Schema, v, path) === undefined
    const branch = holds ? s.then : s.else
    if (branch !== undefined) {
      const e = first(c, branch as Schema, v, path)
      if (e) return e
    }
  }

  return undefined
}

// The first schema error in a file, or undefined when it fits.
export function firstError(schema: Schema, value: unknown, isLenient = false): string | undefined {
  return first({ root: schema as Root & Schema, isLenient }, schema, value, '')
}
