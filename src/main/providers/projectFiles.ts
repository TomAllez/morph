import { readFile, readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
// The same set the document rail and the builder's orientation listing hide,
// rather than a third copy: what a project is "really" made of is one fact.
import { NOISE } from '../documentTree.ts'
import { defineTool } from './tool.ts'
import type { AgentTool } from './types.ts'

/**
 * Reading the project, for a provider that has no file tools of its own.
 *
 * Claude Code arrives with Read, Glob and Grep already confined to a working
 * directory. A chat API arrives with nothing, so these are the same three tools
 * implemented here — same names, same shapes, so one system prompt describes
 * both providers truthfully.
 *
 * DESIGN §11 wanted this anyway: a builder's confinement should be a mechanism
 * rather than a sentence in a prompt. Every path an agent names is resolved
 * against the project root and refused if it lands outside, which is the only
 * implementation of "inside the project" that cannot be talked out of.
 */

/** Caps. A project can be any folder, and an agent that asks for all of it should not get all of it. */
const MAX_READ_BYTES = 400_000
const MAX_READ_LINES = 2_000
const MAX_MATCHES = 200
const MAX_WALK_ENTRIES = 20_000
const MAX_GREP_BYTES = 2_000_000

/**
 * The one door (DESIGN §12). Returns the absolute path, or null when the path
 * escapes the project — including by `..`, which is why the check is on the
 * resolved form rather than on the text.
 */
export function insideProject(root: string, path: string): string | null {
  const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path)
  const rooted = resolve(root)
  if (absolute !== rooted && !absolute.startsWith(rooted + sep)) return null
  return absolute
}

function refusal(root: string, path: string): string {
  return `Refused: "${path}" is outside the project (${root}). Paths are relative to the project root.`
}

/* ------------------------------------------------------------------ glob -- */

/**
 * A glob, as a regular expression. `**` crosses directories, `*` and `?` do
 * not, and everything else is literal — the subset that covers what an agent
 * actually types, without pulling in a dependency for it.
 */
export function globToRegExp(pattern: string): RegExp {
  let source = ''
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i] ?? ''
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        // `**/` has to match zero directories as well, so `**/*.ts` finds a
        // file at the root — the case an agent hits first and is baffled by.
        if (pattern[i + 2] === '/') {
          source += '(?:.*/)?'
          i += 2
        } else {
          source += '.*'
          i += 1
        }
      } else {
        source += '[^/]*'
      }
    } else if (char === '?') source += '[^/]'
    else if ('\\^$.|+()[]{}'.includes(char)) source += `\\${char}`
    else source += char
  }
  return new RegExp(`^${source}$`)
}

/** Every file under `from`, project-relative, noise excluded. */
async function walkFiles(root: string, from: string): Promise<string[]> {
  const found: string[] = []
  const queue = [from]
  let seen = 0
  while (queue.length > 0) {
    const directory = queue.shift()
    if (directory === undefined) break
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (NOISE.has(entry.name)) continue
      if (++seen > MAX_WALK_ENTRIES) return found
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) queue.push(absolute)
      else if (entry.isFile()) found.push(relative(root, absolute).split(sep).join('/'))
    }
  }
  return found
}

/* ----------------------------------------------------------------- tools -- */

export function projectFileTools(root: string): readonly AgentTool[] {
  const rooted = resolve(root)

  return [
    defineTool(
      'Read',
      'Read a file from the project. Paths are relative to the project root. Returns the file with line numbers.',
      {
        file_path: z.string().describe('Path to the file, relative to the project root.'),
        offset: z.number().int().min(1).optional().describe('First line to read (1-based).'),
        limit: z.number().int().min(1).optional().describe('How many lines to read.'),
      },
      async ({ file_path, offset, limit }) => {
        const absolute = insideProject(rooted, file_path)
        if (absolute === null) return { text: refusal(rooted, file_path), isError: true }
        let contents: string
        try {
          const info = await stat(absolute)
          if (info.isDirectory()) {
            return {
              text: `"${file_path}" is a directory. Use Glob to list what is in it.`,
              isError: true,
            }
          }
          if (info.size > MAX_READ_BYTES) {
            return {
              text: `"${file_path}" is ${String(info.size)} bytes, over the ${String(MAX_READ_BYTES)}-byte read limit. Grep it, or read a range with offset and limit.`,
              isError: true,
            }
          }
          contents = await readFile(absolute, 'utf8')
        } catch (error) {
          return {
            text: `Could not read "${file_path}": ${error instanceof Error ? error.message : String(error)}`,
            isError: true,
          }
        }
        const lines = contents.split('\n')
        const start = (offset ?? 1) - 1
        const count = Math.min(limit ?? MAX_READ_LINES, MAX_READ_LINES)
        const slice = lines.slice(start, start + count)
        const numbered = slice.map((line, index) => `${String(start + index + 1)}\t${line}`)
        // Truncation is announced rather than silent: a cut-off file that looks
        // complete is how an agent concludes something is not there.
        if (start + count < lines.length) {
          numbered.push(
            `… ${String(lines.length - start - count)} more lines. Read again with offset ${String(start + count + 1)}.`,
          )
        }
        return { text: numbered.join('\n') }
      },
    ),

    defineTool(
      'Glob',
      'Find files in the project by glob pattern, e.g. "**/*.csv". Returns paths relative to the project root.',
      {
        pattern: z.string().describe('Glob pattern. "**" crosses directories, "*" does not.'),
        path: z
          .string()
          .optional()
          .describe('Directory to search in, relative to the project root. Defaults to all of it.'),
      },
      async ({ pattern, path }) => {
        const from = insideProject(rooted, path ?? '.')
        if (from === null) return { text: refusal(rooted, path ?? '.'), isError: true }
        const matcher = globToRegExp(pattern)
        const prefix = relative(rooted, from).split(sep).join('/')
        const files = await walkFiles(rooted, from)
        const matches = files
          .filter((file) => {
            // Matched against the path as given to the search *and* against the
            // project-relative one, so "*.csv" means what it looks like whether
            // or not a subdirectory was named.
            const local = prefix === '' ? file : file.slice(prefix.length + 1)
            return matcher.test(local) || matcher.test(file)
          })
          .sort()
        if (matches.length === 0) return { text: `No files match ${pattern}.` }
        const shown = matches.slice(0, MAX_MATCHES)
        return {
          text:
            shown.join('\n') +
            (matches.length > shown.length
              ? `\n… and ${String(matches.length - shown.length)} more. Narrow the pattern.`
              : ''),
        }
      },
    ),

    defineTool(
      'Grep',
      'Search the project for a regular expression. Returns matching lines as path:line: text.',
      {
        pattern: z.string().describe('Regular expression to search for.'),
        path: z
          .string()
          .optional()
          .describe('Directory or file to search, relative to the project root.'),
        glob: z.string().optional().describe('Only search files matching this glob, e.g. "*.ts".'),
        case_insensitive: z.boolean().optional().describe('Ignore case.'),
      },
      async ({ pattern, path, glob, case_insensitive }) => {
        const from = insideProject(rooted, path ?? '.')
        if (from === null) return { text: refusal(rooted, path ?? '.'), isError: true }
        let expression: RegExp
        try {
          expression = new RegExp(pattern, case_insensitive === true ? 'i' : '')
        } catch (error) {
          return {
            text: `Not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`,
            isError: true,
          }
        }
        const info = await stat(from).catch(() => null)
        if (info === null) return { text: `No such path: ${path ?? '.'}`, isError: true }
        let files = info.isFile()
          ? [relative(rooted, from).split(sep).join('/')]
          : await walkFiles(rooted, from)
        if (glob !== undefined) {
          const matcher = globToRegExp(glob)
          files = files.filter(
            (file) => matcher.test(file) || matcher.test(file.split('/').pop() ?? ''),
          )
        }

        const hits: string[] = []
        let budget = MAX_GREP_BYTES
        for (const file of files) {
          if (hits.length >= MAX_MATCHES || budget <= 0) break
          let contents: string
          try {
            contents = await readFile(join(rooted, file), 'utf8')
          } catch {
            continue
          }
          budget -= contents.length
          // A NUL byte means this is not text, and utf8 decoding does not fail
          // on binary — it yields plausible nonsense that prints as noise.
          if (contents.includes('\u0000')) continue
          const lines = contents.split('\n')
          for (let index = 0; index < lines.length; index++) {
            const line = lines[index] ?? ''
            if (!expression.test(line)) continue
            hits.push(`${file}:${String(index + 1)}: ${line.slice(0, 300)}`)
            if (hits.length >= MAX_MATCHES) break
          }
        }
        if (hits.length === 0) return { text: `No matches for ${pattern}.` }
        return {
          text:
            hits.join('\n') +
            (hits.length >= MAX_MATCHES ? `\n… stopped at ${String(MAX_MATCHES)} matches.` : ''),
        }
      },
    ),
  ]
}
