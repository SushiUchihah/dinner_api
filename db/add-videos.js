// Attaches YouTube videos to meals in bulk from dinner_api/videos.csv.
//
//   node db/add-videos.js --template   create videos.csv listing every meal (won't overwrite an existing one)
//   node db/add-videos.js              check all links and save them
//   node db/add-videos.js --check      only check the file, change nothing
//
// videos.csv (open with Excel or Notepad), one meal per line:
//   meal,youtube_link,meal_name
//   egg-fried-rice,https://youtu.be/xxxxxxxxxxx,Egg Fried Rice
// - "meal" is the meal's short name (same as the photo names). meal_name is only there to help you read it.
// - Leave youtube_link empty to keep the meal as it is. Write REMOVE to delete a meal's video.
// - Lines starting with # are ignored.
const fs = require('fs')
const path = require('path')
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true })
const mysql = require('mysql2/promise')

const FILE = process.env.VIDEOS_CSV || path.join(__dirname, '..', 'videos.csv')
const CHECK_ONLY = process.argv.includes('--check')

// Same rule as the server: only YouTube video links
const isYoutube = (url) =>
  /^https?:\/\/(www\.|m\.)?(youtube\.com\/(watch\?.*v=|shorts\/|embed\/|live\/)|youtu\.be\/)[\w-]{11}/.test(url) &&
  url.length <= 500

// Closest meal name for a typo, e.g. "egg-fryed-rice" -> "egg-fried-rice"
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

// Splits one CSV line (handles "quoted, values" that Excel may write)
function cells(line) {
  const out = []
  let cur = '', quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '"' && quoted && line[i + 1] === '"') { cur += '"'; i++ }
    else if (c === '"') quoted = !quoted
    else if ((c === ',' || c === ';') && !quoted) { out.push(cur.trim()); cur = '' }
    else cur += c
  }
  out.push(cur.trim())
  return out
}

;(async () => {
  const db = await mysql.createConnection(process.env.DATABASE_URL)
  try {
    const [meals] = await db.query(
      "SELECT id, name, slug, video_url FROM recipes WHERE slug IS NOT NULL ORDER BY source, name"
    )
    const bySlug = new Map(meals.map((m) => [m.slug, m]))

    if (process.argv.includes('--template')) {
      if (fs.existsSync(FILE)) {
        console.log(`${path.basename(FILE)} already exists, not overwriting it. Delete it first to make a fresh one.`)
        return
      }
      const lines = [
        '# Paste a YouTube link in the 2nd column. Empty = no change. REMOVE = delete the video.',
        'meal,youtube_link,meal_name',
        ...meals.map((m) => `${m.slug},${m.video_url || ''},"${m.name.replace(/"/g, '""')}"`),
      ]
      fs.writeFileSync(FILE, lines.join('\r\n') + '\r\n')
      console.log(`Created ${FILE} with ${meals.length} meals. Fill in the links, save, then run: node db/add-videos.js`)
      return
    }

    if (!fs.existsSync(FILE)) {
      console.log('videos.csv not found. Create it with: node db/add-videos.js --template')
      return
    }

    let saved = 0, removed = 0, unchanged = 0, problems = 0
    const lines = fs.readFileSync(FILE, 'utf8').replace(/^﻿/, '').split(/\r?\n/)
    for (let n = 0; n < lines.length; n++) {
      const line = lines[n].trim()
      if (!line || line.startsWith('#')) continue
      const [slugRaw, linkRaw] = cells(line)
      const slug = (slugRaw || '').toLowerCase()
      const link = (linkRaw || '').trim()
      if (slug === 'meal') continue // header
      const where = `line ${n + 1} (${slug || 'empty'})`
      const meal = bySlug.get(slug)
      if (!meal) {
        const guess = closest(slug, [...bySlug.keys()])
        console.log(`?  ${where}: no meal with this name${guess ? ` -> did you mean ${guess} ?` : ''}`)
        problems++
        continue
      }
      if (!link || link === (meal.video_url || '')) { unchanged++; continue }
      if (link.toUpperCase() === 'REMOVE') {
        if (!CHECK_ONLY) await db.query('UPDATE recipes SET video_url = NULL WHERE id = ?', [meal.id])
        console.log(`-  ${meal.name}: video removed`)
        removed++
        continue
      }
      if (!isYoutube(link)) {
        console.log(`✗  ${where}: not a YouTube video link: ${link}`)
        problems++
        continue
      }
      if (!CHECK_ONLY) await db.query('UPDATE recipes SET video_url = ? WHERE id = ?', [link, meal.id])
      console.log(`✓  ${meal.name}`)
      saved++
    }
    console.log(
      `\n${CHECK_ONLY ? '[check only, nothing saved] ' : ''}${saved} added/changed, ${removed} removed, ` +
        `${unchanged} unchanged, ${problems} problems`
    )
  } finally {
    await db.end()
  }
})().catch((e) => {
  console.error(e.message)
  process.exit(1)
})
