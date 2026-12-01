// Runs a .sql file against the DATABASE_URL in .env, one statement at a time, on one connection.
// Usage: node db/apply.js db/001_smart_match.sql
const fs = require('fs')
const path = require('path')
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true })
const mysql = require('mysql2/promise')

;(async () => {
  const file = process.argv[2]
  if (!file) throw new Error('Usage: node db/apply.js <file.sql>')
  const statements = fs
    .readFileSync(file, 'utf8')
    .split(/;\s*\r?\n/)
    .map((s) => s.replace(/^\s*--.*$/gm, '').trim().replace(/;$/, ''))
    .filter(Boolean)
  const db = await mysql.createConnection(process.env.DATABASE_URL)
  try {
    for (const s of statements) {
      try {
        await db.query(s)
      } catch (e) {
        console.error('FAILED:\n' + s.slice(0, 300))
        throw e
      }
    }
    console.log(`OK: ${statements.length} statements from ${path.basename(file)}`)
  } finally {
    await db.end()
  }
})().catch((e) => {
  console.error(e.message)
  process.exit(1)
})
