import { useMemo, useState } from '@layers/panel'
import { usePanelFile, usePanelState, useAction } from '@layers/panel'

// Point this at the project's file when adapting. Paths are relative to the
// project root, which is where the project's own files live.
const FILE = 'data.csv'

/** Sniffed from the header: whichever candidate splits it into the most fields. */
function delimiterOf(header) {
  return [',', '\t', ';', '|']
    .map((candidate) => ({ candidate, count: header.split(candidate).length }))
    .reduce((best, next) => (next.count > best.count ? next : best)).candidate
}

/** Handles quoted fields, embedded delimiters and doubled quotes. */
function parseRow(line, delimiter) {
  const cells = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"') quoted = true
    else if (char === delimiter) {
      cells.push(cell)
      cell = ''
    } else cell += char
  }
  cells.push(cell)
  return cells
}

function toNumber(value) {
  const trimmed = value.trim()
  if (trimmed === '') return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

function parse(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
  if (lines.length === 0) return { columns: [], rows: [], numeric: new Set() }

  const delimiter = delimiterOf(lines[0])
  const columns = parseRow(lines[0], delimiter).map((name) => name.trim())
  const rows = lines.slice(1).map((line) => parseRow(line, delimiter))

  // Sampled rather than exhaustive: a column is numeric if its first values are.
  const numeric = new Set()
  columns.forEach((_, index) => {
    const sample = rows.slice(0, 50).map((row) => row[index] ?? '')
    const seen = sample.filter((value) => value.trim() !== '')
    if (seen.length > 0 && seen.every((value) => toNumber(value) !== null)) numeric.add(index)
  })

  return { columns, rows, numeric }
}

export default function Panel() {
  const { text, error, loading } = usePanelFile(FILE)
  const [sort, setSort] = usePanelState('sort', { index: -1, descending: false })
  const [filter, setFilter] = useState('')

  const { columns, rows, numeric } = useMemo(() => (text === null ? parse('') : parse(text)), [text])

  useAction('clear_filter', () => setFilter(''))
  useAction('sort_by', ({ column }) => {
    const index = columns.indexOf(column)
    if (index !== -1) setSort({ index, descending: false })
  })

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    const matched =
      needle === ''
        ? rows
        : rows.filter((row) => row.some((cell) => cell.toLowerCase().includes(needle)))
    if (sort.index < 0) return matched

    const isNumeric = numeric.has(sort.index)
    return [...matched].sort((a, b) => {
      const left = a[sort.index] ?? ''
      const right = b[sort.index] ?? ''
      const order = isNumeric
        ? (toNumber(left) ?? 0) - (toNumber(right) ?? 0)
        : left.localeCompare(right)
      return sort.descending ? -order : order
    })
  }, [rows, filter, sort, numeric])

  if (loading) return <Note>Loading {FILE}…</Note>
  if (error !== null) return <Note>{error}</Note>
  if (columns.length === 0) return <Note>{FILE} has no rows.</Note>

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', fontSize: 12 }}>
      <div style={{ padding: 8, borderBottom: '1px solid light-dark(#0002, #fff2)' }}>
        <input
          value={filter}
          placeholder={`Filter ${String(rows.length)} rows…`}
          onChange={(event) => setFilter(event.target.value)}
          style={{
            width: '100%', padding: '4px 6px', font: 'inherit', color: 'inherit',
            background: 'transparent', borderRadius: 4,
            border: '1px solid light-dark(#0003, #fff3)',
          }}
        />
      </div>

      <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%' }}>
          <thead>
            <tr>
              {columns.map((name, index) => (
                <th
                  key={name + String(index)}
                  onClick={() =>
                    setSort({
                      index,
                      descending: sort.index === index ? !sort.descending : false,
                    })
                  }
                  style={{
                    position: 'sticky', top: 0, cursor: 'pointer', whiteSpace: 'nowrap',
                    padding: '4px 8px', textAlign: numeric.has(index) ? 'right' : 'left',
                    background: 'light-dark(#f6f6f7, #1c1c1f)',
                    borderBottom: '1px solid light-dark(#0002, #fff2)',
                  }}
                >
                  {name}
                  {sort.index === index ? (sort.descending ? ' ▾' : ' ▴') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {columns.map((_, index) => (
                  <td
                    key={index}
                    style={{
                      padding: '3px 8px', whiteSpace: 'nowrap',
                      textAlign: numeric.has(index) ? 'right' : 'left',
                      fontVariantNumeric: numeric.has(index) ? 'tabular-nums' : 'normal',
                      borderBottom: '1px solid light-dark(#0001, #fff1)',
                    }}
                  >
                    {row[index] ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div style={{ padding: '4px 8px', opacity: 0.6, borderTop: '1px solid light-dark(#0002, #fff2)' }}>
        {visible.length === rows.length
          ? `${String(rows.length)} rows`
          : `${String(visible.length)} of ${String(rows.length)} rows`}
      </div>
    </div>
  )
}

function Note({ children }) {
  return (
    <div style={{ padding: 12, opacity: 0.7, fontSize: 12 }}>{children}</div>
  )
}
