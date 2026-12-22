import { readFile } from 'node:fs/promises'
import { buildVolatileOverlay } from './lib/compact-posts.mjs'
import { validateMarathonIntegrity } from './lib/marathon-integrity.mjs'

const [postsRaw, metaRaw] = await Promise.all([
  readFile('data/posts.json', 'utf8'),
  readFile('data/meta.json', 'utf8'),
])

const posts = JSON.parse(postsRaw)
const meta = JSON.parse(metaRaw)
const { report, errors, warnings } = validateMarathonIntegrity({ posts, meta })

if (warnings.length) {
  for (const warning of warnings) console.log(`INFO data integrity: ${warning}`)
}

if (errors.length) {
  for (const error of errors) console.error(`FAIL data integrity: ${error}`)
  process.exit(1)
}

// Generation stamp: posts.min.json and posts.recent.json of one scraper run
// carry that run's meta.postsChangedAt (scripts/lib/compact-posts.mjs). Files
// written before the scraper stamped them have none and are only reported.
const generationErrors = []
const generations = []
for (const dir of ['data', 'public/data']) {
  const read = async (file) => {
    try { return JSON.parse(await readFile(`${dir}/${file}`, 'utf8')) } catch { return null }
  }
  const [dirMeta, compact, recent, overlay] = await Promise.all([read('meta.json'), read('posts.min.json'), read('posts.recent.json'), read('posts.vol.json')])
  if (!dirMeta || !compact) continue
  const stamps = { 'posts.min.json': compact.postsChangedAt, 'posts.recent.json': recent?.postsChangedAt }
  for (const [file, stamp] of Object.entries(stamps)) {
    if (stamp != null && stamp !== dirMeta.postsChangedAt) {
      generationErrors.push(`${dir}/${file} is stamped ${stamp} but ${dir}/meta.json says ${dirMeta.postsChangedAt}`)
    }
  }
  if (recent && (compact.postsChangedAt ?? null) !== (recent.postsChangedAt ?? null)) {
    generationErrors.push(`${dir}/posts.recent.json (${recent.postsChangedAt ?? 'no stamp'}) and ${dir}/posts.min.json (${compact.postsChangedAt ?? 'no stamp'}) differ`)
  }
  // Absent until the first scraper run that knows the file.
  if (overlay && JSON.stringify(overlay) !== JSON.stringify(buildVolatileOverlay(compact))) {
    generationErrors.push(`${dir}/posts.vol.json was not built from ${dir}/posts.min.json`)
  }
  generations.push(`${dir}: ${compact.postsChangedAt ?? 'not stamped yet'}`)
}
if (generationErrors.length) {
  for (const error of generationErrors) console.error(`FAIL data generation: ${error}`)
  process.exit(1)
}

console.log(
  `PASS data integrity: day ${report.metaDay}, ${report.brUpdateCount} BR updates, ${meta.totalTournaments} MTT; generation stamp ${generations.join(', ') || 'n/a'}`
)
