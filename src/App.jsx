import { useRef, useState } from 'react'
import './App.css'

const REQUIRED_FIELDS = ['title', 'description', 'owner', 'category', 'status']
const ALLOWED = {
  category: ['hardware', 'software', 'access', 'other'],
  status: ['new', 'in_review', 'approved', 'fulfilled', 'rejected'],
}

function parseCSV(text) {
  const rows = []
  let fields = []
  let field = ''
  let quoted = false
  let closedQuote = false
  let line = 1
  let startLine = 1

  const finishRow = () => {
    fields.push(field)
    rows.push({ fields: [...fields], line: startLine })
    fields = []
    field = ''
    closedQuote = false
  }

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"'
        i += 1
      } else if (char === '"') {
        quoted = false
        closedQuote = true
      } else {
        field += char
      }
      continue
    }
    if (char === '"' && field === '' && !closedQuote) {
      quoted = true
    } else if (char === ',') {
      fields.push(field)
      field = ''
      closedQuote = false
    } else if (char === '\n' || char === '\r') {
      finishRow()
      if (char === '\r' && text[i + 1] === '\n') i += 1
      line += 1
      startLine = line
    } else {
      if (char === '"' || closedQuote) throw new Error(`Invalid quote on line ${line}`)
      field += char
    }
  }
  if (quoted) throw new Error(`Unclosed quote beginning on line ${startLine}`)
  if (field !== '' || fields.length) finishRow()
  return rows
}

function csvEscape(value) {
  const text = String(value ?? '')
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function rowsToCSV(rows) {
  return rows.map((row) => row.map(csvEscape).join(',')).join('\n')
}

function delay(ms = 180) {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3v12m0 0 4-4m-4 4-4-4M5 15v5h14v-5" />
    </svg>
  )
}

function UploadIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 16V4m0 0 4 4m-4-4-4 4M5 14v6h14v-6" />
    </svg>
  )
}

function App() {
  const inputRef = useRef(null)
  const [file, setFile] = useState(null)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [activeStep, setActiveStep] = useState(-1)
  const [message, setMessage] = useState('Select a CSV to begin')
  const [logs, setLogs] = useState([])
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')

  const steps = [
    { title: 'Reading file', detail: 'Loading CSV into your browser' },
    { title: 'Checking structure', detail: 'Validating required columns' },
    { title: 'Cleaning rows', detail: 'Trimming and validating data' },
    { title: 'Preparing downloads', detail: 'Separating clean and rejected rows' },
  ]

  const addLog = (text, tone = 'normal') => {
    setLogs((current) => [...current, { text, tone, time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) }])
  }

  const selectFile = (selected) => {
    if (!selected) return
    if (!selected.name.toLowerCase().endsWith('.csv')) {
      setError('Please choose a file with a .csv extension.')
      setFile(null)
      return
    }
    setError('')
    setResult(null)
    setLogs([])
    setProgress(0)
    setActiveStep(-1)
    setFile(selected)
    setMessage(`${selected.name} is ready to clean`)
  }

  const cleanFile = async () => {
    if (!file || busy) return
    setBusy(true)
    setError('')
    setResult(null)
    setLogs([])
    setProgress(4)
    setActiveStep(0)
    setMessage('Reading file...')

    try {
      addLog(`Opened ${file.name}`)
      const text = await file.text()
      setProgress(22)
      setActiveStep(1)
      setMessage('Checking CSV structure...')
      await delay()

      const parsed = parseCSV(text.replace(/^\uFEFF/, ''))
      if (!parsed.length) throw new Error('The CSV is empty.')
      const header = parsed[0].fields.map((value) => value.trim().toLowerCase())
      const missing = REQUIRED_FIELDS.filter((fieldName) => !header.includes(fieldName))
      if (missing.length) throw new Error(`Missing required columns: ${missing.join(', ')}`)
      if (new Set(header).size !== header.length) throw new Error('The CSV contains duplicate column names.')

      addLog(`Found ${parsed.length - 1} data rows`)
      addLog(`Required columns: ${REQUIRED_FIELDS.join(', ')}`)
      setProgress(38)
      setActiveStep(2)
      setMessage('Cleaning and validating rows...')
      await delay()

      const cleanRows = [[...header]]
      const rejectedRows = [['line', 'reason', ...header]]
      const seen = new Set()
      let rejectedCount = 0

      for (let index = 1; index < parsed.length; index += 1) {
        const row = parsed[index]
        const values = row.fields
        const issues = []
        const record = Object.fromEntries(header.map((name, i) => [name, (values[i] ?? '').trim()]))
        for (const fieldName of ['category', 'status']) {
          record[fieldName] = record[fieldName]?.toLowerCase() ?? ''
        }

        if (values.length !== header.length) {
          issues.push(`expected ${header.length} columns, got ${values.length}`)
        }
        for (const fieldName of REQUIRED_FIELDS) {
          if (!record[fieldName]) issues.push(`${fieldName} is required`)
          else if (ALLOWED[fieldName] && !ALLOWED[fieldName].includes(record[fieldName])) {
            issues.push(`${fieldName} must be one of ${ALLOWED[fieldName].join(', ')}`)
          }
        }
        const normalizedKey = JSON.stringify(REQUIRED_FIELDS.map((name) => record[name]?.toLowerCase() ?? ''))
        if (!issues.length && seen.has(normalizedKey)) issues.push('duplicate row')
        if (!issues.length) {
          seen.add(normalizedKey)
          cleanRows.push(header.map((name) => record[name]))
        } else {
          rejectedCount += 1
          rejectedRows.push([String(row.line), issues.join('; '), ...header.map((name) => record[name] ?? '')])
        }

        if (index % 25 === 0 || index === parsed.length - 1) {
          setProgress(38 + Math.round((index / Math.max(parsed.length - 1, 1)) * 42))
          await delay(10)
        }
      }

      setProgress(88)
      setActiveStep(3)
      setMessage('Preparing your cleaned files...')
      await delay()

      const cleanCSV = rowsToCSV(cleanRows)
      const rejectedCSV = rowsToCSV(rejectedRows)
      const baseName = file.name.replace(/\.csv$/i, '')
      setResult({
        cleanCount: cleanRows.length - 1,
        rejectedCount,
        cleanCSV,
        rejectedCSV,
        cleanName: `${baseName}.clean.csv`,
        rejectedName: `${baseName}.rejected.csv`,
      })
      setProgress(100)
      setActiveStep(4)
      setMessage('Cleaning complete')
      addLog(`Kept ${cleanRows.length - 1} rows`, 'success')
      addLog(`Rejected ${rejectedCount} rows`, rejectedCount ? 'warning' : 'success')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Something went wrong while cleaning the file.')
      setMessage('Cleaning stopped')
      addLog(caught instanceof Error ? caught.message : 'Unknown error', 'error')
      setProgress(0)
      setActiveStep(-1)
    } finally {
      setBusy(false)
    }
  }

  const download = (content, name) => {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="Luma home">
          <span className="brand-mark">L</span>
          <span>Luma <small>CSV Studio</small></span>
        </a>
        <span className="privacy-pill"><i /> Local &amp; private</span>
      </header>

      <section className="workspace">
        <div className="intro">
          <p className="eyebrow">CSV CLEANING WORKFLOW</p>
          <h1>Make every CSV <span>ready.</span></h1>
          <p className="lede">Upload a file, follow every cleaning step, and download your results. Your data never leaves this browser.</p>
        </div>

        <section className="upload-card" aria-labelledby="upload-title">
          <div
            className={`dropzone ${dragging ? 'dragging' : ''} ${file ? 'has-file' : ''}`}
            onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              selectFile(event.dataTransfer.files[0])
            }}
          >
            <input ref={inputRef} type="file" accept=".csv,text/csv" onChange={(event) => selectFile(event.target.files[0])} />
            <div className="upload-icon"><UploadIcon /></div>
            {file ? (
              <>
                <h2 id="upload-title">{file.name}</h2>
                <p>{(file.size / 1024).toFixed(1)} KB · CSV file ready</p>
                <button type="button" className="text-button" onClick={() => inputRef.current?.click()}>Choose a different file</button>
              </>
            ) : (
              <>
                <h2 id="upload-title">Drop your CSV here</h2>
                <p>or choose a file from your device</p>
                <button type="button" className="primary-button" onClick={() => inputRef.current?.click()}>Browse files</button>
              </>
            )}
          </div>

          {error && <div className="error-banner" role="alert">{error}</div>}

          <div className="file-footer">
            <span>Required columns: <code>title, description, owner, category, status</code></span>
            <button type="button" className="primary-button clean-button" onClick={cleanFile} disabled={!file || busy}>
              {busy ? 'Cleaning...' : 'Clean CSV'}
            </button>
          </div>
        </section>

        <section className="progress-card" aria-labelledby="progress-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">TRANSPARENT PROCESSING</p>
              <h2 id="progress-title">Cleaning progress</h2>
            </div>
            <strong>{progress}%</strong>
          </div>

          <div className="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={progress}>
            <span style={{ width: `${progress}%` }} />
          </div>
          <p className="status-line">{message}</p>

          <div className="steps">
            {steps.map((step, index) => (
              <div className={`step ${index < activeStep ? 'complete' : ''} ${index === activeStep ? 'active' : ''}`} key={step.title}>
                <span className="step-number">{index < activeStep ? '✓' : index + 1}</span>
                <div><strong>{step.title}</strong><small>{step.detail}</small></div>
              </div>
            ))}
          </div>

          {logs.length > 0 && (
            <div className="activity-log">
              <h3>Activity log</h3>
              {logs.map((log, index) => (
                <div className={`log-row ${log.tone}`} key={`${log.time}-${index}`}>
                  <span>{log.time}</span><p>{log.text}</p>
                </div>
              ))}
            </div>
          )}
        </section>

        {result && (
          <section className="results-card">
            <div>
              <p className="eyebrow">CLEANING COMPLETE</p>
              <h2>Your files are ready</h2>
            </div>
            <div className="result-stats">
              <div><strong>{result.cleanCount}</strong><span>Clean rows</span></div>
              <div><strong>{result.rejectedCount}</strong><span>Rejected rows</span></div>
            </div>
            <div className="download-actions">
              <button type="button" className="primary-button" onClick={() => download(result.cleanCSV, result.cleanName)}><DownloadIcon /> Download clean CSV</button>
              <button type="button" className="secondary-button" onClick={() => download(result.rejectedCSV, result.rejectedName)}><DownloadIcon /> Download rejected CSV</button>
            </div>
          </section>
        )}
      </section>

      <footer>
        <span>Built for reliable, readable data.</span>
        <span>Processing happens locally in your browser.</span>
      </footer>
    </main>
  )
}

export default App
