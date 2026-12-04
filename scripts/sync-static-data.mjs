#!/usr/bin/env node

import { copyFile, mkdir, readFile, rm, writeFile } from 'fs/promises'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { buildRecentFromCompact } from './lib/compact-posts.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const sourceDir = resolve(root, 'data')
const targetDir = resolve(root, 'public', 'data')

// Start clean so a previously-synced file (e.g. an old posts.json) can't linger.
await rm(targetDir, { recursive: true, force: true })
await mkdir(targetDir, { recursive: true })

// posts.json (full payload) is NOT baked into the deploy: the client loads the
// compact posts.min.json (and posts.recent.json for instant first paint), while
// raw.githubusercontent still serves posts.json as a fallback.
await copyFile(resolve(sourceDir, 'posts.min.json'), resolve(targetDir, 'posts.min.json'))

const metaRaw = await readFile(resolve(sourceDir, 'meta.json'), 'utf8')
const meta = JSON.parse(metaRaw)

let recentRaw = null
try {
  recentRaw = await readFile(resolve(sourceDir, 'posts.recent.json'), 'utf8')
} catch {
  // Derived from posts.min.json below when the scraper hasn't written it yet.
}

let recent = null
if (recentRaw) {
  try {
    const parsed = JSON.parse(recentRaw)
    if (parsed && Array.isArray(parsed.posts) && parsed.totalPosts === meta.totalPosts) {
      recent = parsed
    }
  } catch {
    recent = null
  }
}

if (!recent) {
  const compact = JSON.parse(await readFile(resolve(sourceDir, 'posts.min.json'), 'utf8'))
  recent = buildRecentFromCompact(compact)
  recentRaw = JSON.stringify(recent)
}

await writeFile(resolve(targetDir, 'posts.recent.json'), recentRaw)

if (meta.recentCount !== recent.posts.length) {
  meta.recentCount = recent.posts.length
  await writeFile(resolve(targetDir, 'meta.json'), JSON.stringify(meta, null, 2))
} else {
  await writeFile(resolve(targetDir, 'meta.json'), metaRaw)
}

console.log(`Synced 3 data file(s) to public/data (recent=${recent.posts.length})`)
