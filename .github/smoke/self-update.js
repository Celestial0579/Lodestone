// Starts the installed app, points its update source at the local release
// server, and waits for what the self-update makes of the release there.
//
//   node self-update.js <playwright-core folder> <exe> <source> <expect> <version> <log folder> [<script>]
//
// <expect> is "updated" (Squirrel installed <version>) or a piece of the
// line the app logs when it refuses the release. Exits 0 when that came true.
// With a PowerShell script, that is run next, to take away what was in the way,
// and the same running app then has to update itself at its next check.

const path = require('path')
const fs = require('fs')
const { execFileSync } = require('child_process')

const [playwright, exe, source, expect, version, logs, script] =
  process.argv.slice(2)
const { _electron } = require(path.join(
  playwright,
  'node_modules',
  'playwright-core'
))

const versionFolder = path.join(path.dirname(exe), '..', `app-${version}`)

const logText = () =>
  fs.existsSync(logs)
    ? fs
        .readdirSync(logs)
        .filter(f => f.endsWith('.log'))
        .map(f => fs.readFileSync(path.join(logs, f), 'utf8'))
        .join('\n')
    : ''

const updateLines = () =>
  logText()
    .split('\n')
    .filter(l => l.includes('[updates]'))

/** Wait for what the app makes of the release, from the given log line on. */
async function waitFor(expected, from) {
  for (let i = 0; i < 150; i++) {
    await new Promise(r => setTimeout(r, 2000))
    const lines = updateLines().slice(from)

    if (expected === 'updated') {
      if (lines.some(l => l.includes('Squirrel applied the update'))) {
        return fs.existsSync(path.join(versionFolder, 'Lodestone.exe'))
      } else if (lines.some(l => /refused|could not|not updating/.test(l))) {
        return false
      }
    } else if (lines.some(l => l.includes(expected))) {
      return !fs.existsSync(versionFolder)
    } else if (lines.some(l => l.includes('handing it to Squirrel'))) {
      return false
    }
  }

  return false
}

async function main() {
  const before = updateLines().length
  const app = await _electron.launch({ executablePath: exe })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(
    url => localStorage.setItem('gitea-update-source-url', url),
    source
  )
  // The check runs when the main window starts, so start it again.
  await window.reload()

  let outcome = await waitFor(expect, before)

  if (outcome && script !== undefined) {
    // It throws if the app is no longer running.
    await window.evaluate(() => document.readyState)
    execFileSync('pwsh', ['-NoProfile', '-File', script], { stdio: 'inherit' })
    // The renderer logs its line last, after the main process gave its answer.
    await new Promise(r => setTimeout(r, 2000))
    const from = updateLines().length
    await window.reload()
    outcome = await waitFor('updated', from)
  }

  console.log('--- update lines in the app log')
  console.log(updateLines().slice(before).join('\n'))
  console.log(`--- ${versionFolder}: ${fs.existsSync(versionFolder)}`)
  await app.close().catch(() => {})

  if (!outcome) {
    console.log(`expected ${expect}, which did not come true`)
    process.exit(1)
  }
  console.log(`as expected: ${expect}`)
}

main().catch(e => {
  console.error(e)
  process.exit(1)
})
