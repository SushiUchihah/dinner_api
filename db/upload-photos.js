// Uploads meal photos to Vercel Blob and attaches them to the meals in the database.
//
// 1. Put photos in dinner_api/photos/, named after the meal: egg-fried-rice.jpg
//    (same names as `node db/check-photos.js` lists; .jpg .jpeg .png .webp all work)
// 2. Make sure dinner_api/.env has BLOB_READ_WRITE_TOKEN=... (from your Vercel Blob store)
// 3. Run from dinner_api:
//      node db/upload-photos.js            upload photos from ./photos (skips meals that already have a Blob photo)
//      node db/upload-photos.js --replace  also replace meals that already have a Blob photo
//      node db/upload-photos.js --local    also move photos uploaded earlier to ./uploads (on your PC) to Blob
const fs = require('fs')
const path = require('path')
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true })
const mysql = require('mysql2/promise')
const { put, del } = require('@vercel/blob')

const PHOTOS = path.join(__dirname, '..', 'photos')
const UPLOADS = path.join(__dirname, '..', 'uploads')
const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }
const REPLACE = process.argv.includes('--replace')
const LOCAL = process.argv.includes('--local')
const isBlob = (url) => /\.blob\.vercel-storage\.com\//.test(url || '')

// Closest meal name for a misspelled file (edit distance), e.g. "tom-yam-soup" -> "easy-tom-yum-soup"
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}
function closest(name, slugs) {
  let best = null, bestD = Infinity
  for (const s of slugs) {
    const dist = s.includes(name) || name.includes(s) ? 1 : distance(name, s)
    if (dist < bestD) [best, bestD] = [s, dist]
  }
  return bestD <= Math.max(5, name.length / 2) ? best : null
}

async function upload(file, name) {
  const ext = path.extname(file).toLowerCase()
  const size = fs.statSync(file).size
  if (size > 4 * 1024 * 1024) throw new Error(`too big (${(size / 1048576).toFixed(1)} MB, max 4 MB): resize it first`)
  const blob = await put(`recipes/${name}${ext}`, fs.readFileSync(file), {
    access: 'public',
    contentType: TYPES[ext],
    addRandomSuffix: true, // a new link each time, so phones never show an old cached photo
  })
  return blob.url
}

;(async () => {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    throw new Error('BLOB_READ_WRITE_TOKEN is missing in dinner_api/.env (copy it from your Vercel Blob store)')
  }
  const db = await mysql.createConnection(process.env.DATABASE_URL)
  const [meals] = await db.query('SELECT id, name, slug, image_url FROM recipes')
  const bySlug = new Map(meals.filter((m) => m.slug).map((m) => [m.slug, m]))
  let done = 0, skipped = 0, failed = 0

  // Photos from ./photos named after the meal
  const files = fs.existsSync(PHOTOS) ? fs.readdirSync(PHOTOS).filter((f) => TYPES[path.extname(f).toLowerCase()]) : []
  for (const f of files) {
    const slug = path.basename(f, path.extname(f)).toLowerCase()
    const meal = bySlug.get(slug)
    if (!meal) {
      const guess = closest(slug, [...bySlug.keys()])
      console.log(`?  ${f}: no meal with this name` +
        (guess ? ` -> did you mean ${guess}${path.extname(f)} ? Rename the file and run again.` : ''))
      failed++
      continue
    }
    if (isBlob(meal.image_url) && !REPLACE) {
      skipped++
      continue
    }
    try {
      const url = await upload(path.join(PHOTOS, f), slug)
      await db.query('UPDATE recipes SET image_url = ? WHERE id = ?', [url, meal.id])
      if (isBlob(meal.image_url)) await del(meal.image_url).catch(() => {})
      console.log(`✓  ${meal.name}`)
      done++
    } catch (e) {
      console.log(`✗  ${f}: ${e.message}`)
      failed++
    }
  }

  // Photos uploaded earlier through the app while the server saved to ./uploads
  if (LOCAL) {
    for (const meal of meals.filter((m) => (m.image_url || '').startsWith('/uploads/'))) {
      const file = path.join(UPLOADS, path.basename(meal.image_url))
      if (!fs.existsSync(file)) {
        console.log(`✗  ${meal.name}: ${meal.image_url} not found on this PC`)
        failed++
        continue
      }
      try {
        const url = await upload(file, meal.slug || `meal-${meal.id}`)
        await db.query('UPDATE recipes SET image_url = ? WHERE id = ?', [url, meal.id])
        console.log(`✓  ${meal.name} (moved from this PC)`)
        done++
      } catch (e) {
        console.log(`✗  ${meal.name}: ${e.message}`)
        failed++
      }
    }
  }

  await db.end()
  console.log(`\n${done} uploaded, ${skipped} skipped (already on Blob, use --replace), ${failed} problems`)
  if (!files.length && !LOCAL) console.log(`No photos found in ${PHOTOS}`)
})().catch((e) => {
  console.error(e.message)
  process.exit(1)
})
