// Admin-only API: search, add, edit and delete everything.
// Every route here is behind requireAdmin (checked against the database on each request).
const bcrypt = require('bcryptjs')

const ROLES = ['main', 'required', 'optional']
const DIFFICULTIES = ['Easy', 'Medium', 'Hard']
const like = (q) => '%' + String(q || '').trim() + '%'
const int = (v) => (Number.isInteger(Number(v)) ? Number(v) : null)

module.exports = function adminRoutes(app, { db, wrap, requireAdmin, withDetails, deletePhotoFile, deleteRecipe, deletePost, cleanVideo }) {
  const r = (method, path, fn) => app[method]('/admin' + path, requireAdmin, wrap(fn))

  // ---------------- Meals (recipes) ----------------
  function cleanMeal(b) {
    const name = String(b.name || '').trim()
    const steps = String(b.steps || '').trim()
    const minutes = parseInt(b.cook_minutes)
    if (!name || name.length > 100) return 'Name is required (max 100 characters)'
    if (!steps || steps.length > 8000) return 'Steps are required'
    if (!(minutes > 0 && minutes <= 600)) return 'Cooking time must be 1-600 minutes'
    const items = []
    const seen = new Set()
    for (const it of Array.isArray(b.items) ? b.items : []) {
      const id = int(it.ingredient_id)
      if (!id || seen.has(id)) continue
      seen.add(id)
      const group = int(it.swap_group)
      items.push({
        id,
        role: ROLES.includes(it.role) ? it.role : 'required',
        group: group && group > 0 && group < 10 ? group : null,
        sub: String(it.substitute || '').trim().slice(0, 100) || null,
      })
    }
    if (items.length === 0) return 'Add at least one ingredient'
    const video = cleanVideo(b.video_url)
    if (video === null) return 'Video must be a YouTube link (youtube.com/watch?v=… or youtu.be/…)'
    return {
      name,
      steps,
      minutes,
      items,
      video,
      difficulty: DIFFICULTIES.includes(b.difficulty) ? b.difficulty : 'Easy',
      image: String(b.image_url || '').trim().slice(0, 500),
      source: b.source === 'user' ? 'user' : 'system',
      categoryIds: (Array.isArray(b.category_ids) ? b.category_ids : []).map(int).filter(Boolean),
    }
  }

  async function saveMealParts(id, m) {
    await db.query('DELETE FROM recipe_ingredients WHERE recipe_id = ?', [id])
    await db.query('DELETE FROM recipe_categories WHERE recipe_id = ?', [id])
    await db.query(
      'INSERT INTO recipe_ingredients (recipe_id, ingredient_id, role, swap_group, substitute) VALUES ?',
      [m.items.map((i) => [id, i.id, i.role, i.group, i.sub])]
    )
    if (m.categoryIds.length) {
      await db.query('INSERT IGNORE INTO recipe_categories (recipe_id, category_id) VALUES ?', [
        m.categoryIds.map((c) => [id, c]),
      ])
    }
    // main_ingredient = first main ingredient (used by the user recipe form)
    await db.query(
      `UPDATE recipes SET main_ingredient = (
         SELECT CONCAT(UPPER(LEFT(i.name, 1)), SUBSTRING(i.name, 2)) FROM recipe_ingredients ri
         JOIN ingredients i ON i.id = ri.ingredient_id
         WHERE ri.recipe_id = ? AND ri.role = 'main' ORDER BY i.name LIMIT 1)
       WHERE id = ?`,
      [id, id]
    )
  }

  r('get', '/recipes', async (req, res) => {
    const source = ['system', 'user'].includes(req.query.source) ? req.query.source : null
    const [rows] = await db.query(
      `SELECT r.*, CONCAT(u.fname, ' ', u.lname) AS author FROM recipes r
       LEFT JOIN users u ON u.id = r.created_by
       WHERE r.name LIKE ? ${source ? 'AND r.source = ?' : ''}
       ORDER BY r.source, r.name LIMIT 500`,
      source ? [like(req.query.q), source] : [like(req.query.q)]
    )
    res.json(await withDetails(rows))
  })

  r('post', '/recipes', async (req, res) => {
    const m = cleanMeal(req.body)
    if (typeof m === 'string') return res.status(400).json({ error: m })
    const [result] = await db.query(
      `INSERT INTO recipes (name, image_url, video_url, cook_minutes, difficulty, steps, source, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [m.name, m.image, m.video, m.minutes, m.difficulty, m.steps, m.source, m.source === 'user' ? req.user.id : null]
    )
    await saveMealParts(result.insertId, m)
    res.json({ status: 'ok', id: result.insertId })
  })

  r('put', '/recipes/:id', async (req, res) => {
    const id = int(req.params.id)
    const m = cleanMeal(req.body)
    if (typeof m === 'string') return res.status(400).json({ error: m })
    const [old] = await db.query('SELECT image_url FROM recipes WHERE id = ?', [id])
    if (!old.length) return res.status(404).json({ error: 'Not found' })
    await db.query(
      'UPDATE recipes SET name=?, image_url=?, video_url=?, cook_minutes=?, difficulty=?, steps=?, source=? WHERE id=?',
      [m.name, m.image, m.video, m.minutes, m.difficulty, m.steps, m.source, id]
    )
    await saveMealParts(id, m)
    if (old[0].image_url && old[0].image_url !== m.image) await deletePhotoFile(old[0].image_url)
    res.json({ status: 'ok' })
  })

  r('delete', '/recipes/:id', async (req, res) => {
    if (!(await deleteRecipe(int(req.params.id)))) return res.status(404).json({ error: 'Not found' })
    res.json({ status: 'ok' })
  })

  // ---------------- Ingredients ----------------
  function cleanIngredient(b) {
    const name = String(b.name || '').trim().toLowerCase()
    if (!name || name.length > 100) return 'Name is required'
    return {
      name,
      parent: int(b.parent_id) || null, // "type of" family, e.g. chicken breast -> chicken
      category: String(b.category || '').trim().toLowerCase().slice(0, 50) || 'other',
      staple: b.is_staple === true || b.is_staple === 1 || b.is_staple === '1' ? 1 : 0,
      aliases: String(b.aliases || '')
        .split(',').map((a) => a.trim().toLowerCase()).filter(Boolean).join(',').slice(0, 255),
    }
  }

  r('get', '/ingredients', async (req, res) => {
    const [rows] = await db.query(
      `SELECT i.*, p.name AS parent_name, COUNT(ri.recipe_id) AS used_in FROM ingredients i
       LEFT JOIN ingredients p ON p.id = i.parent_id
       LEFT JOIN recipe_ingredients ri ON ri.ingredient_id = i.id
       WHERE i.name LIKE ? OR i.aliases LIKE ? OR i.category LIKE ? OR p.name LIKE ?
       GROUP BY i.id ORDER BY i.is_staple, i.category, COALESCE(p.name, i.name), i.parent_id IS NOT NULL, i.name`,
      [like(req.query.q), like(req.query.q), like(req.query.q), like(req.query.q)]
    )
    res.json(rows)
  })

  // Families are one level deep: "chicken breast" -> "chicken", never "breast" -> "chicken breast" -> "chicken"
  async function checkParent(id, parent) {
    if (!parent) return null
    if (parent === id) return 'An ingredient cannot be a type of itself'
    const [p] = await db.query('SELECT parent_id FROM ingredients WHERE id = ?', [parent])
    if (!p.length) return 'That family ingredient does not exist'
    if (p[0].parent_id) return 'Pick a main ingredient as the family (e.g. chicken), not another type'
    if (id) {
      const [kids] = await db.query('SELECT id FROM ingredients WHERE parent_id = ? LIMIT 1', [id])
      if (kids.length) return 'This ingredient has its own types, so it cannot be a type of something else'
    }
    return null
  }

  r('post', '/ingredients', async (req, res) => {
    const i = cleanIngredient(req.body)
    if (typeof i === 'string') return res.status(400).json({ error: i })
    const bad = await checkParent(null, i.parent)
    if (bad) return res.status(400).json({ error: bad })
    const [dup] = await db.query('SELECT id FROM ingredients WHERE name = ?', [i.name])
    if (dup.length) return res.status(409).json({ error: 'This ingredient already exists' })
    const [result] = await db.query(
      'INSERT INTO ingredients (name, category, is_staple, aliases, parent_id) VALUES (?, ?, ?, ?, ?)',
      [i.name, i.category, i.staple, i.aliases, i.parent]
    )
    res.json({ status: 'ok', id: result.insertId })
  })

  r('put', '/ingredients/:id', async (req, res) => {
    const id = int(req.params.id)
    const i = cleanIngredient(req.body)
    if (typeof i === 'string') return res.status(400).json({ error: i })
    const bad = await checkParent(id, i.parent)
    if (bad) return res.status(400).json({ error: bad })
    const [dup] = await db.query('SELECT id FROM ingredients WHERE name = ? AND id <> ?', [i.name, id])
    if (dup.length) return res.status(409).json({ error: 'Another ingredient has this name' })
    const [result] = await db.query(
      'UPDATE ingredients SET name=?, category=?, is_staple=?, aliases=?, parent_id=? WHERE id=?',
      [i.name, i.category, i.staple, i.aliases, i.parent, id]
    )
    if (!result.affectedRows) return res.status(404).json({ error: 'Not found' })
    res.json({ status: 'ok' })
  })

  // Also removes it from every meal that uses it (its types become normal ingredients)
  r('delete', '/ingredients/:id', async (req, res) => {
    const id = int(req.params.id)
    await db.query('UPDATE ingredients SET parent_id = NULL WHERE parent_id = ?', [id])
    const [used] = await db.query('DELETE FROM recipe_ingredients WHERE ingredient_id = ?', [id])
    const [result] = await db.query('DELETE FROM ingredients WHERE id = ?', [id])
    if (!result.affectedRows) return res.status(404).json({ error: 'Not found' })
    res.json({ status: 'ok', removed_from_meals: used.affectedRows })
  })

  // ---------------- Categories ----------------
  r('get', '/categories', async (req, res) => {
    const [rows] = await db.query(
      `SELECT c.*, COUNT(rc.recipe_id) AS meals FROM categories c
       LEFT JOIN recipe_categories rc ON rc.category_id = c.id
       WHERE c.name LIKE ? GROUP BY c.id ORDER BY c.sort_order, c.name`,
      [like(req.query.q)]
    )
    res.json(rows)
  })

  async function saveCategory(req, res, id) {
    const name = String(req.body.name || '').trim().slice(0, 50)
    const order = int(req.body.sort_order) ?? 0
    if (!name) return res.status(400).json({ error: 'Name is required' })
    const [dup] = await db.query('SELECT id FROM categories WHERE name = ? AND id <> ?', [name, id || 0])
    if (dup.length) return res.status(409).json({ error: 'This category already exists' })
    if (id) {
      const [result] = await db.query('UPDATE categories SET name=?, sort_order=? WHERE id=?', [name, order, id])
      if (!result.affectedRows) return res.status(404).json({ error: 'Not found' })
      return res.json({ status: 'ok' })
    }
    const [result] = await db.query('INSERT INTO categories (name, sort_order) VALUES (?, ?)', [name, order])
    res.json({ status: 'ok', id: result.insertId })
  }
  r('post', '/categories', (req, res) => saveCategory(req, res, null))
  r('put', '/categories/:id', (req, res) => saveCategory(req, res, int(req.params.id)))

  r('delete', '/categories/:id', async (req, res) => {
    const id = int(req.params.id)
    await db.query('DELETE FROM recipe_categories WHERE category_id = ?', [id])
    const [result] = await db.query('DELETE FROM categories WHERE id = ?', [id])
    if (!result.affectedRows) return res.status(404).json({ error: 'Not found' })
    res.json({ status: 'ok' })
  })

  // ---------------- Users ----------------
  r('get', '/users', async (req, res) => {
    const [rows] = await db.query(
      `SELECT u.id, u.fname, u.lname, u.username, u.role, u.avatar,
              (SELECT COUNT(*) FROM posts p WHERE p.user_id = u.id) AS posts
       FROM users u
       WHERE u.username LIKE ? OR CONCAT(u.fname, ' ', u.lname) LIKE ?
       ORDER BY u.role, u.fname`,
      [like(req.query.q), like(req.query.q)]
    )
    res.json(rows)
  })

  async function saveUser(req, res, id) {
    const b = req.body
    const fname = String(b.fname || '').trim()
    const lname = String(b.lname || '').trim()
    const username = String(b.username || '').trim()
    const role = b.role === 'admin' ? 'admin' : 'user'
    const password = String(b.password || '')
    if (!fname || !lname || !username) return res.status(400).json({ error: 'Name and username are required' })
    if ((!id || password) && password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' })
    if (id === req.user.id && role !== 'admin') return res.status(400).json({ error: 'You cannot remove your own admin role' })
    const [dup] = await db.query('SELECT id FROM users WHERE username = ? AND id <> ?', [username, id || 0])
    if (dup.length) return res.status(409).json({ error: 'Username already used' })

    if (!id) {
      const [result] = await db.query(
        'INSERT INTO users (fname, lname, username, password, avatar, role) VALUES (?, ?, ?, ?, \'\', ?)',
        [fname, lname, username, await bcrypt.hash(password, 10), role]
      )
      return res.json({ status: 'ok', id: result.insertId })
    }
    const [result] = await db.query('UPDATE users SET fname=?, lname=?, username=?, role=? WHERE id=?', [
      fname, lname, username, role, id,
    ])
    if (!result.affectedRows) return res.status(404).json({ error: 'Not found' })
    if (password) await db.query('UPDATE users SET password=? WHERE id=?', [await bcrypt.hash(password, 10), id])
    res.json({ status: 'ok' })
  }
  r('post', '/users', (req, res) => saveUser(req, res, null))
  r('put', '/users/:id', (req, res) => saveUser(req, res, int(req.params.id)))

  // Deletes the user, their posts (with photos) and their favorites
  r('delete', '/users/:id', async (req, res) => {
    const id = int(req.params.id)
    if (id === req.user.id) return res.status(400).json({ error: 'You cannot delete your own account here' })
    const [recipes] = await db.query('SELECT id FROM recipes WHERE created_by = ?', [id])
    for (const p of recipes) await deleteRecipe(p.id)
    const [posts] = await db.query('SELECT id FROM posts WHERE user_id = ?', [id])
    for (const p of posts) await deletePost(p.id)
    await db.query('DELETE FROM favorites WHERE user_id = ?', [id])
    await db.query('DELETE FROM reviews WHERE user_id = ?', [id])
    await db.query('DELETE FROM post_likes WHERE user_id = ?', [id])
    await db.query('DELETE FROM post_comments WHERE user_id = ?', [id])
    const [result] = await db.query('DELETE FROM users WHERE id = ?', [id])
    if (!result.affectedRows) return res.status(404).json({ error: 'Not found' })
    res.json({ status: 'ok', deleted_posts: posts.length })
  })

  // ---------------- Photos ----------------
  r('get', '/photos', async (req, res) => {
    const [rows] = await db.query(
      `SELECT r.id, r.name, r.image_url, r.source, CONCAT(u.fname, ' ', u.lname) AS author
       FROM recipes r LEFT JOIN users u ON u.id = r.created_by
       WHERE r.image_url IS NOT NULL AND r.image_url <> '' AND r.name LIKE ?
       ORDER BY r.id DESC`,
      [like(req.query.q)]
    )
    res.json(rows)
  })

  // Removes a meal's photo (deletes the stored file too)
  r('delete', '/photos/:recipeId', async (req, res) => {
    const id = int(req.params.recipeId)
    const [rows] = await db.query('SELECT image_url FROM recipes WHERE id = ?', [id])
    if (!rows.length) return res.status(404).json({ error: 'Not found' })
    await db.query("UPDATE recipes SET image_url = '' WHERE id = ?", [id])
    await deletePhotoFile(rows[0].image_url)
    res.json({ status: 'ok' })
  })
}
