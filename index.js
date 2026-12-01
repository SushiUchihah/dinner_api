const express = require('express')
const cors = require('cors')
const mysql = require('mysql2')
const bcrypt = require('bcryptjs')
const jwt = require('jsonwebtoken')
const multer = require('multer')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const { put, del } = require('@vercel/blob')
require('dotenv').config({ quiet: true })

const app = express()
app.use(cors())
app.use(express.json())

// TiDB Cloud closes connections that sit idle. Without these settings the pool keeps
// dead connections and the next query hangs or fails with ECONNRESET.
const pool = mysql
  .createPool({
    uri: process.env.DATABASE_URL,
    connectionLimit: 5,
    maxIdle: 2,
    idleTimeout: 60 * 1000, // close our idle connections after 1 min, before TiDB drops them
    enableKeepAlive: true,
    keepAliveInitialDelay: 10 * 1000,
    connectTimeout: 10 * 1000,
    timezone: 'Z', // TiDB stores DATETIME in UTC; without this, times came back 7 hours off
  })
  .promise()

// Retry once when the connection was already dead (the pool then opens a fresh one)
// (a stuck connection never answers, so each query also gets a 10 s time limit)
const RETRY_CODES = ['ECONNRESET', 'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_SEQUENCE_TIMEOUT', 'EPIPE', 'ETIMEDOUT']
const db = {
  async query(sql, params) {
    const run = () => pool.query({ sql, timeout: 10 * 1000 }, params)
    try {
      return await run()
    } catch (err) {
      if (!RETRY_CODES.includes(err.code)) throw err
      console.warn('DB connection was closed (' + err.code + '), retrying once')
      return run()
    }
  },
}

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    console.error(err)
    res.status(500).json({ error: 'Server error' })
  })

// ---------- Login tokens ----------
// /login returns a signed token. The app sends it back as "Authorization: Bearer <token>".
// Who you are comes from the token, never from a user_id in the request body.
const JWT_SECRET = process.env.JWT_SECRET
if (!JWT_SECRET) throw new Error('JWT_SECRET is missing in .env (or in Vercel environment variables)')

app.use((req, res, next) => {
  const h = req.headers.authorization || ''
  if (h.startsWith('Bearer ')) {
    try {
      req.user = jwt.verify(h.slice(7), JWT_SECRET) // { id, role }
    } catch {
      // expired or fake token: treated as not logged in
    }
  }
  next()
})

const requireUser = (req, res, next) =>
  req.user ? next() : res.status(401).json({ error: 'Please log in again' })

// Role is checked in the database, so a removed admin loses access at once
async function isAdmin(userId) {
  const [rows] = await db.query('SELECT role FROM users WHERE id = ?', [userId])
  return rows.length > 0 && rows[0].role === 'admin'
}
const requireAdmin = async (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Please log in again' })
  if (!(await isAdmin(req.user.id))) return res.status(403).json({ error: 'Admins only' })
  next()
}

// ---------- Recipe helpers ----------
// Adds to each recipe:
//   items      [{ ingredient_id, name, role: main|required|optional, swap_group, substitute, is_seasoning }]
//   categories ['Egg', 'Tomato']
//   ingredients 'egg,tomato,...'  (plain list, kept for older screens)
//   like_count, liked  ❤️ likes (stored in favorites; liked = by the logged-in user)
async function withDetails(rows, userId = 0) {
  if (rows.length === 0) return rows
  const ids = rows.map((r) => r.id)
  const [likes] = await db.query(
    `SELECT recipe_id, COUNT(*) AS n, MAX(user_id = ?) AS mine FROM favorites
     WHERE recipe_id IN (?) GROUP BY recipe_id`,
    [userId, ids]
  )
  const likeOf = new Map(likes.map((x) => [x.recipe_id, x]))
  const [items] = await db.query(
    `SELECT ri.recipe_id, i.id, i.name, i.is_staple, ri.role, ri.swap_group, ri.substitute
     FROM recipe_ingredients ri JOIN ingredients i ON i.id = ri.ingredient_id
     WHERE ri.recipe_id IN (?)
     ORDER BY FIELD(ri.role, 'main', 'required', 'optional'), i.name`,
    [ids]
  )
  const [cats] = await db.query(
    `SELECT rc.recipe_id, c.name FROM recipe_categories rc JOIN categories c ON c.id = rc.category_id
     WHERE rc.recipe_id IN (?) ORDER BY c.sort_order`,
    [ids]
  )
  const [ratings] = await db.query(
    `SELECT recipe_id, ROUND(AVG(rating), 1) AS avg_rating, COUNT(*) AS rating_count
     FROM reviews WHERE recipe_id IN (?) GROUP BY recipe_id`,
    [ids]
  )
  const ratingOf = new Map(ratings.map((x) => [x.recipe_id, x]))
  for (const r of rows) {
    const lk = likeOf.get(r.id)
    r.like_count = lk ? Number(lk.n) : 0
    r.liked = lk ? Number(lk.mine) === 1 : false
    const rt = ratingOf.get(r.id)
    r.avg_rating = rt ? Number(rt.avg_rating) : null // e.g. 4.5, null = no ratings yet
    r.rating_count = rt ? Number(rt.rating_count) : 0
    r.items = items
      .filter((x) => x.recipe_id === r.id)
      .map((x) => ({
        ingredient_id: x.id,
        name: x.name,
        role: x.role,
        swap_group: x.swap_group,
        substitute: x.substitute,
        is_seasoning: x.is_staple === 1,
      }))
    r.ingredients = r.items.map((x) => x.name).join(',')
    r.categories = cats.filter((c) => c.recipe_id === r.id).map((c) => c.name)
  }
  return rows
}

// Saves a user recipe's ingredients. The one matching main_ingredient becomes 'main'.
async function saveItems(recipeId, r) {
  const [ings] = await db.query('SELECT id, name FROM ingredients WHERE id IN (?)', [r.ids])
  if (ings.length === 0) return false
  const main = (r.main || '').toLowerCase()
  await db.query('DELETE FROM recipe_ingredients WHERE recipe_id = ?', [recipeId])
  await db.query('INSERT INTO recipe_ingredients (recipe_id, ingredient_id, role) VALUES ?', [
    ings.map((i) => [recipeId, i.id, i.name === main ? 'main' : 'required']),
  ])
  return true
}

// Accepts YouTube links (youtube.com/watch?v=, youtu.be/, /shorts/, /embed/, m.youtube.com).
// Returns '' for empty, the cleaned link if valid, or null if it's not a YouTube video link.
function cleanVideo(v) {
  const url = String(v || '').trim()
  if (!url) return ''
  const ok = /^https?:\/\/(www\.|m\.)?(youtube\.com\/(watch\?.*v=|shorts\/|embed\/|live\/)|youtu\.be\/)[\w-]{11}/.test(url)
  return ok && url.length <= 500 ? url : null
}

function cleanRecipe(b) {
  const name = String(b.name || '').trim()
  const steps = String(b.steps || '').trim()
  const minutes = parseInt(b.cook_minutes)
  const ids = Array.isArray(b.ingredient_ids)
    ? b.ingredient_ids.map(Number).filter(Number.isInteger)
    : []
  if (!name || name.length > 100) return null
  if (!steps || steps.length > 5000) return null
  if (!(minutes > 0 && minutes <= 600)) return null
  if (ids.length === 0) return null
  const video = cleanVideo(b.video_url)
  if (video === null) return null
  return {
    name,
    steps,
    minutes,
    ids,
    video,
    image: String(b.image_url || '').slice(0, 500),
    difficulty: ['Easy', 'Medium', 'Hard'].includes(b.difficulty) ? b.difficulty : 'Easy',
    main: String(b.main_ingredient || '').trim().slice(0, 50) || null,
  }
}

// ---------- Photo storage ----------
// On Vercel (BLOB_READ_WRITE_TOKEN is set): saves to Vercel Blob, returns a full https:// link.
// On your PC (no token): saves to ./uploads, returns /uploads/abc.jpg (the app adds the server address).
// Vercel has no permanent disk, so the ./uploads fallback must never be used there.
const USE_BLOB = !!process.env.BLOB_READ_WRITE_TOKEN
const UPLOAD_DIR = path.join(__dirname, 'uploads')
if (!USE_BLOB && !process.env.VERCEL) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true })
  app.use('/uploads', express.static(UPLOAD_DIR))
}

// Deletes a stored photo file. Links to other websites are left alone.
async function deletePhotoFile(url) {
  try {
    if (!url) return
    if (USE_BLOB && url.includes('.blob.vercel-storage.com/')) await del(url)
    else if (url.startsWith('/uploads/')) await fs.promises.unlink(path.join(UPLOAD_DIR, path.basename(url)))
  } catch (e) {
    console.error('Could not delete photo', url, e.message)
  }
}

// Deletes a recipe with everything that points to it. Returns false if it doesn't exist.
async function deleteRecipe(id) {
  const [rows] = await db.query('SELECT image_url FROM recipes WHERE id = ?', [id])
  if (rows.length === 0) return false
  await db.query('DELETE FROM recipe_ingredients WHERE recipe_id = ?', [id])
  await db.query('DELETE FROM recipe_categories WHERE recipe_id = ?', [id])
  await db.query('DELETE FROM favorites WHERE recipe_id = ?', [id])
  await db.query('DELETE FROM reviews WHERE recipe_id = ?', [id])
  await db.query('DELETE FROM recipes WHERE id = ?', [id])
  await deletePhotoFile(rows[0].image_url)
  return true
}

// A user may change a recipe if they posted it, or if they are an admin
async function canChange(req, recipeId) {
  const [rows] = await db.query('SELECT created_by FROM recipes WHERE id = ?', [recipeId])
  if (rows.length === 0) return 'missing'
  return rows[0].created_by === req.user.id || (await isAdmin(req.user.id))
}

app.get('/', (req, res) => res.send('Dinner API is running'))

// ---------- Ingredients ----------
app.get('/ingredients', wrap(async (req, res) => {
  const [rows] = await db.query('SELECT * FROM ingredients ORDER BY category, name')
  res.json(rows)
}))

// ---------- Categories ----------
app.get('/categories', wrap(async (req, res) => {
  const [rows] = await db.query('SELECT * FROM categories ORDER BY sort_order, name')
  res.json(rows)
}))

// ---------- Recipes (CRUD) ----------
// ?source=system|user   ?liked=me (the meals I ❤️, needs login)
app.get('/recipes', wrap(async (req, res) => {
  const { source } = req.query
  const where = []
  const params = []
  if (source === 'system' || source === 'user') {
    where.push('source = ?')
    params.push(source)
  }
  if (req.query.liked === 'me') {
    if (!req.user) return res.status(401).json({ error: 'Please log in again' })
    where.push('id IN (SELECT recipe_id FROM favorites WHERE user_id = ?)')
    params.push(req.user.id)
  }
  const [rows] = await db.query(
    'SELECT * FROM recipes' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY id',
    params
  )
  res.json(await withDetails(rows, req.user ? req.user.id : 0))
}))

app.get('/recipes/:id', wrap(async (req, res) => {
  const [rows] = await db.query('SELECT * FROM recipes WHERE id = ?', [req.params.id])
  if (rows.length === 0) return res.status(404).json({ error: 'Not found' })
  res.json((await withDetails(rows, req.user ? req.user.id : 0))[0])
}))

// ❤️ Like / unlike a meal (toggle). One like per account; liked meals show in Favorites.
app.post('/recipes/:id/like', requireUser, wrap(async (req, res) => {
  const id = parseInt(req.params.id)
  const [exists] = await db.query('SELECT id FROM recipes WHERE id = ?', [id])
  if (!exists.length) return res.status(404).json({ error: 'Not found' })
  const [removed] = await db.query('DELETE FROM favorites WHERE user_id = ? AND recipe_id = ?', [req.user.id, id])
  if (!removed.affectedRows) {
    await db.query('INSERT IGNORE INTO favorites (user_id, recipe_id) VALUES (?, ?)', [req.user.id, id])
  }
  const [[c]] = await db.query('SELECT COUNT(*) AS n FROM favorites WHERE recipe_id = ?', [id])
  res.json({ status: 'ok', liked: !removed.affectedRows, like_count: Number(c.n) })
}))

// Normal users post to Explore (source = 'user'), as themselves
app.post('/recipes', requireUser, wrap(async (req, res) => {
  const r = cleanRecipe(req.body)
  if (!r) return res.status(400).json({ error: 'Invalid data' })
  const [result] = await db.query(
    'INSERT INTO recipes (name, image_url, video_url, cook_minutes, difficulty, steps, main_ingredient, created_by, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, \'user\')',
    [r.name, r.image, r.video, r.minutes, r.difficulty, r.steps, r.main, req.user.id]
  )
  if (!(await saveItems(result.insertId, r))) {
    await db.query('DELETE FROM recipes WHERE id = ?', [result.insertId])
    return res.status(400).json({ error: 'Unknown ingredients' })
  }
  res.json({ status: 'ok', id: result.insertId })
}))

app.put('/recipes', requireUser, wrap(async (req, res) => {
  const r = cleanRecipe(req.body)
  const id = parseInt(req.body.id)
  if (!r || !id) return res.status(400).json({ error: 'Invalid data' })
  const allowed = await canChange(req, id)
  if (allowed === 'missing') return res.status(404).json({ error: 'Not found' })
  if (!allowed) return res.status(403).json({ error: 'Not your recipe' })
  const [old] = await db.query('SELECT image_url FROM recipes WHERE id = ?', [id])
  await db.query(
    'UPDATE recipes SET name=?, image_url=?, video_url=?, cook_minutes=?, difficulty=?, steps=?, main_ingredient=? WHERE id=?',
    [r.name, r.image, r.video, r.minutes, r.difficulty, r.steps, r.main, id]
  )
  if (!(await saveItems(id, r))) return res.status(400).json({ error: 'Unknown ingredients' })
  if (old[0].image_url && old[0].image_url !== r.image) await deletePhotoFile(old[0].image_url)
  res.json({ status: 'ok' })
}))

app.delete('/recipes', requireUser, wrap(async (req, res) => {
  const id = parseInt(req.body.id)
  if (!id) return res.status(400).json({ error: 'Invalid data' })
  const allowed = await canChange(req, id)
  if (allowed === 'missing') return res.status(404).json({ error: 'Not found' })
  if (!allowed) return res.status(403).json({ error: 'Not your recipe' })
  await deleteRecipe(id)
  res.json({ status: 'ok' })
}))

// ---------- Users ----------
app.post('/register', wrap(async (req, res) => {
  const { fname, lname, username, password } = req.body
  if (!fname || !lname || !username || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'Invalid data' })
  }
  const [exists] = await db.query('SELECT id FROM users WHERE username = ?', [username])
  if (exists.length > 0) return res.status(409).json({ error: 'Username already used' })
  const hash = await bcrypt.hash(String(password), 10)
  // role is always 'user' here; only an admin can make another admin
  const [result] = await db.query(
    'INSERT INTO users (fname, lname, username, password, avatar, role) VALUES (?, ?, ?, ?, ?, \'user\')',
    [fname, lname, username, hash, req.body.avatar || '']
  )
  res.json({ status: 'ok', id: result.insertId })
}))

app.post('/login', wrap(async (req, res) => {
  const [rows] = await db.query('SELECT * FROM users WHERE username = ?', [req.body.username])
  const bad = { status: 'error', message: 'Wrong username or password' }
  if (rows.length === 0) return res.status(401).json(bad)
  const ok = await bcrypt.compare(String(req.body.password || ''), rows[0].password)
  if (!ok) return res.status(401).json(bad)
  const { password, ...user } = rows[0]
  const token = jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '30d' })
  res.json({ status: 'ok', user, token })
}))

// Edit your own profile
app.put('/users', requireUser, wrap(async (req, res) => {
  if (!req.body.fname || !req.body.lname) return res.status(400).json({ error: 'Invalid data' })
  await db.query('UPDATE users SET fname=?, lname=?, avatar=? WHERE id=?', [
    req.body.fname, req.body.lname, req.body.avatar || '', req.user.id,
  ])
  res.json({ status: 'ok' })
}))

// ---------- Ratings & comments ----------
// Anyone can read. Logged-in users rate 1-5 with an optional comment; one review per meal (editable).
app.get('/recipes/:id/reviews', wrap(async (req, res) => {
  const [rows] = await db.query(
    `SELECT v.id, v.user_id, v.rating, v.comment, v.created_at, v.updated_at,
            CONCAT(u.fname, ' ', LEFT(u.lname, 1), '.') AS author
     FROM reviews v JOIN users u ON u.id = v.user_id
     WHERE v.recipe_id = ? ORDER BY v.updated_at DESC LIMIT 200`,
    [req.params.id]
  )
  res.json(rows)
}))

app.post('/recipes/:id/reviews', requireUser, wrap(async (req, res) => {
  const recipeId = parseInt(req.params.id)
  const rating = parseInt(req.body.rating)
  const comment = String(req.body.comment || '').trim().slice(0, 1000) || null
  if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'Pick 1 to 5 stars' })
  const [meal] = await db.query('SELECT id FROM recipes WHERE id = ?', [recipeId])
  if (!meal.length) return res.status(404).json({ error: 'Not found' })
  await db.query(
    `INSERT INTO reviews (recipe_id, user_id, rating, comment) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE rating = VALUES(rating), comment = VALUES(comment)`,
    [recipeId, req.user.id, rating, comment]
  )
  res.json({ status: 'ok' })
}))

// Your own review, or any review if you are an admin
app.delete('/reviews/:id', requireUser, wrap(async (req, res) => {
  const [rows] = await db.query('SELECT user_id FROM reviews WHERE id = ?', [req.params.id])
  if (!rows.length) return res.status(404).json({ error: 'Not found' })
  if (rows[0].user_id !== req.user.id && !(await isAdmin(req.user.id))) {
    return res.status(403).json({ error: 'Not your review' })
  }
  await db.query('DELETE FROM reviews WHERE id = ?', [req.params.id])
  res.json({ status: 'ok' })
}))

// ---------- Favorites (your own) ----------
app.get('/favorites', requireUser, wrap(async (req, res) => {
  const [rows] = await db.query('SELECT recipe_id FROM favorites WHERE user_id = ?', [req.user.id])
  res.json(rows.map((r) => r.recipe_id))
}))

app.post('/favorites', requireUser, wrap(async (req, res) => {
  await db.query('INSERT IGNORE INTO favorites (user_id, recipe_id) VALUES (?, ?)', [
    req.user.id, req.body.recipe_id,
  ])
  res.json({ status: 'ok' })
}))

app.delete('/favorites', requireUser, wrap(async (req, res) => {
  await db.query('DELETE FROM favorites WHERE user_id = ? AND recipe_id = ?', [
    req.user.id, req.body.recipe_id,
  ])
  res.json({ status: 'ok' })
}))

// ---------- Photo upload ----------
const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp']
const upload = multer({
  storage: multer.memoryStorage(),
  // Vercel rejects request bodies over 4.5 MB; the app already resizes photos to ~200-500 KB
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (req, file, cb) =>
    cb(null, file.mimetype.startsWith('image/') ||
      IMAGE_EXT.includes(path.extname(file.originalname).toLowerCase())),
})

app.post('/upload', requireUser, upload.single('photo'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Send a JPG, PNG or WEBP photo (max 4 MB)' })
  const ext = path.extname(req.file.originalname).toLowerCase()
  const name = crypto.randomUUID() + (IMAGE_EXT.includes(ext) ? ext : '.jpg')

  if (USE_BLOB) {
    const blob = await put('recipes/' + name, req.file.buffer, {
      access: 'public',
      contentType: req.file.mimetype.startsWith('image/') ? req.file.mimetype : 'image/jpeg',
    })
    return res.json({ status: 'ok', url: blob.url })
  }
  if (process.env.VERCEL) {
    return res.status(500).json({ error: 'Photo storage is not set up (connect a Vercel Blob store)' })
  }
  await fs.promises.writeFile(path.join(UPLOAD_DIR, name), req.file.buffer)
  res.json({ status: 'ok', url: '/uploads/' + name })
}))

// ---------- Explore posts ----------
const { deletePost } = require('./posts')(app, { db, wrap, requireUser, isAdmin, deletePhotoFile })

// ---------- Admin ----------
require('./admin')(app, { db, wrap, requireAdmin, withDetails, deletePhotoFile, deleteRecipe, deletePost, cleanVideo })

// Turns errors (e.g. photo too big) into JSON instead of an HTML error page
app.use((err, req, res, next) => {
  console.error(err.message)
  res.status(err instanceof multer.MulterError ? 400 : 500).json({ error: err.message })
})

// On your PC (node index.js) start a server. On Vercel the exported app is used instead.
if (require.main === module) {
  app.listen(process.env.PORT || 3000, () => {
    console.log('Server listening on port ' + (process.env.PORT || 3000))
  })
}

// export the app for vercel serverless functions
module.exports = app
