#!/usr/bin/env node

import { copyFile, mkdir, readFile, rm, writeFile } from 'fs/promises'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { buildRecentFromCompact, buildVolatileOverlay } from './lib/compact-posts.mjs'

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

const [metaRaw, compactRaw] = await Promise.all([
  readFile(resolve(sourceDir, 'meta.json'), 'utf8'),
  readFile(resolve(sourceDir, 'posts.min.json'), 'utf8'),
])
const meta = JSON.parse(metaRaw)
const compact = JSON.parse(compactRaw)

// Always derive public/data/posts.recent.json directly from data/posts.min.json
// during build so likes/text/translations/prefixHash stay 100% in sync even when
// totalPosts did not change. The generation stamp of the archive (its top-level
// postsChangedAt, written by the scraper) is copied into the slice; an archive
// that has none yet gets none here either: it is never invented from meta.json.
const recent = buildRecentFromCompact(compact)
if (compact.postsChangedAt && compact.postsChangedAt !== meta.postsChangedAt) {
  console.warn(`WARNING data/posts.min.json is stamped ${compact.postsChangedAt} but data/meta.json says ${meta.postsChangedAt}: the two files come from different scraper runs`)
}
await writeFile(resolve(targetDir, 'posts.recent.json'), JSON.stringify(recent))

// Derived from the same archive as the slice, never copied from data/.
await writeFile(resolve(targetDir, 'posts.vol.json'), JSON.stringify(buildVolatileOverlay(compact)))

if (meta.recentCount !== recent.posts.length) {
  meta.recentCount = recent.posts.length
  await writeFile(resolve(targetDir, 'meta.json'), JSON.stringify(meta, null, 2))
} else {
  await writeFile(resolve(targetDir, 'meta.json'), metaRaw)
}

console.log(`Synced 4 data file(s) to public/data (recent=${recent.posts.length}, prefixHash=${recent.prefixHash}, generation=${recent.postsChangedAt || 'not stamped'})`)
