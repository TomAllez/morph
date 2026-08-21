import { spawn } from 'node:child_process'
import { startLibraryServer } from './libraryServer.mts'

/**
 * `npm run dev` — the library and the app together.
 *
 * The library runs *in this process* rather than as a second child, for one
 * reason that matters: the port is chosen by the OS and has to reach the app as
 * `LAYERS_LIBRARY_URL` before Electron starts. Two sibling processes would have
 * to agree a port in advance and collide with whatever else is using it; here
 * the app is spawned only once the server is listening and its real address is
 * known.
 *
 * The app is the child that owns the session: when Electron exits, so does this.
 */

const { url, close } = await startLibraryServer()
console.log(`[library] listening on ${url}`)

const app = spawn('npx', ['electron-vite', 'dev'], {
  stdio: 'inherit',
  env: { ...process.env, LAYERS_LIBRARY_URL: url },
})

app.on('exit', (code, signal) => {
  close()
  // Mirror the child's fate rather than always reporting success, so a crashed
  // Electron fails `npm run dev` instead of looking like a clean quit.
  if (signal !== null) process.kill(process.pid, signal)
  process.exit(code ?? 0)
})

// Ctrl-C reaches both: the child gets the signal from the terminal's process
// group, and this closes the server rather than leaving the port held.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    close()
    app.kill(signal)
  })
}
