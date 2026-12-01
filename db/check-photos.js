// Shows which system meals still need a photo in cookwhat/assets/recipes/.
// Usage (from dinner_api):  node db/check-photos.js
const fs = require('fs')
const path = require('path')
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true })
const mysql = require('mysql2/promise')

const ASSETS = path.join(__dirname, '..', '..', 'cookwhat', 'assets', 'recipes')

;(async () => {
  const db = await mysql.createConnection(process.env.DATABASE_URL)
  const [rows] = await db.query(
    "SELECT name, slug, image_url FROM recipes WHERE source = 'system' ORDER BY name"
  )
  await db.end()

  const files = new Set(fs.existsSync(ASSETS) ? fs.readdirSync(ASSETS) : [])
  const missing = []
  let inApp = 0, uploaded = 0
  for (const r of rows) {
    if (files.has(`${r.slug}.jpg`)) inApp++
    else if (r.image_url) uploaded++
    else missing.push(`${r.slug}.jpg   (${r.name})`)
  }
  // Files that don't match any meal (usually a typo in the name, or .jpeg/.png instead of .jpg)
  const slugs = new Set(rows.map((r) => `${r.slug}.jpg`))
  const unknown = [...files].filter((f) => !slugs.has(f))

  console.log(`${rows.length} meals: ${inApp} photos in the app, ${uploaded} uploaded via Admin, ${missing.length} missing\n`)
  if (missing.length) console.log('Still missing:\n  ' + missing.join('\n  '))
  if (unknown.length) console.log('\nThese files match no meal (check the name / use .jpg):\n  ' + unknown.join('\n  '))
})().catch((e) => {
  console.error(e.message)
  process.exit(1)
})
