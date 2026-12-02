// Explore: social posts with #hashtags, likes and comments.
// Anyone can read. Logged-in users post/like/comment. Owners (or admins) edit/delete.

// #hashtags in any language (Thai too), lowercase, without '#', max 20 per post
function findTags(text) {
  const tags = new Set()
  // \p{M} keeps Thai vowel/tone marks (ไข่ not ไข)
  for (const m of String(text || '').matchAll(/#([\p{L}\p{M}\p{N}_]+)/gu)) {
    const t = m[1].toLowerCase().slice(0, 50)
    if (t) tags.add(t)
    if (tags.size >= 20) break
  }
  return [...tags]
}

const int = (v) => (Number.isInteger(Number(v)) ? Number(v) : null)

module.exports = function postRoutes(app, { db, wrap, requireUser, isAdmin, deletePhotoFile }) {
  async function canChange(req, table, id) {
    const [rows] = await db.query(`SELECT user_id FROM ${table} WHERE id = ?`, [id])
    if (!rows.length) return 'missing'
    return rows[0].user_id === req.user.id || (await isAdmin(req.user.id))
  }

  async function saveTags(postId, body) {
    await db.query('DELETE FROM post_tags WHERE post_id = ?', [postId])
    const tags = findTags(body)
    if (tags.length) {
      await db.query('INSERT IGNORE INTO post_tags (post_id, tag) VALUES ?', [tags.map((t) => [postId, t])])
    }
  }

  function cleanPost(b) {
    const body = String(b.body || '').trim()
    const image = String(b.image_url || '').trim().slice(0, 500)
    if (!body && !image) return 'Write something or add a photo'
    if (body.length > 3000) return 'Post is too long (max 3000 characters)'
    return { body, image }
  }

  // Feed. Filters (all optional):
  //   q=text      text or author search; q=#egg searches tags starting with "egg"
  //   tag=egg     exact hashtag
  //   tags=egg,mama   posts with ANY of these tags, best matches first (Home suggestions)
  //   user=me     only my posts;  user=123  someone's posts (their profile)
  //   page=0,1,2… 30 posts per page
  app.get('/posts', wrap(async (req, res) => {
    const where = []
    const params = []
    let order = 'p.created_at DESC'
    const q = String(req.query.q || '').trim()
    if (q.startsWith('#') && q.length > 1) {
      where.push('EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND t.tag LIKE ?)')
      params.push(q.slice(1).toLowerCase() + '%')
    } else if (q) {
      where.push("(p.body LIKE ? OR CONCAT(u.fname, ' ', u.lname) LIKE ?)")
      params.push('%' + q + '%', '%' + q + '%')
    }
    if (req.query.tag) {
      where.push('EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND t.tag = ?)')
      params.push(String(req.query.tag).toLowerCase().replace(/^#/, ''))
    }
    let matchSelect = ''
    const tagList = String(req.query.tags || '')
      .split(',').map((t) => t.trim().toLowerCase().replace(/^#/, '')).filter(Boolean).slice(0, 50)
    if (tagList.length) {
      where.push('EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND t.tag IN (?))')
      params.push(tagList)
      matchSelect = ', (SELECT COUNT(*) FROM post_tags t WHERE t.post_id = p.id AND t.tag IN (?)) AS matches'
      order = 'matches DESC, p.created_at DESC'
    }
    if (req.query.user === 'me' && req.user) {
      where.push('p.user_id = ?')
      params.push(req.user.id)
    } else if (int(req.query.user)) {
      // one person's posts (their public profile)
      where.push('p.user_id = ?')
      params.push(int(req.query.user))
    }
    const page = Math.max(0, int(req.query.page) || 0)
    const me = req.user ? req.user.id : 0

    const [rows] = await db.query(
      `SELECT p.id, p.user_id, p.body, p.image_url, p.created_at, p.updated_at,
              CONCAT(u.fname, ' ', LEFT(u.lname, 1), '.') AS author,
              (SELECT COUNT(*) FROM post_likes l WHERE l.post_id = p.id) AS like_count,
              (SELECT COUNT(*) FROM post_comments c WHERE c.post_id = p.id) AS comment_count,
              EXISTS (SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = ?) AS liked
              ${matchSelect}
       FROM posts p JOIN users u ON u.id = p.user_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY ${order} LIMIT 30 OFFSET ?`,
      [me, ...(matchSelect ? [tagList] : []), ...params, page * 30]
    )
    if (rows.length) {
      const [tags] = await db.query('SELECT post_id, tag FROM post_tags WHERE post_id IN (?)', [rows.map((r) => r.id)])
      for (const r of rows) {
        r.tags = tags.filter((t) => t.post_id === r.id).map((t) => t.tag)
        r.like_count = Number(r.like_count)
        r.comment_count = Number(r.comment_count)
        r.liked = r.liked === 1
      }
    }
    res.json(rows)
  }))

  // Popular hashtags (for suggestions in the post composer and Explore)
  app.get('/posts/tags', wrap(async (req, res) => {
    const [rows] = await db.query(
      'SELECT tag, COUNT(*) AS posts FROM post_tags GROUP BY tag ORDER BY posts DESC, tag LIMIT 30'
    )
    res.json(rows)
  }))

  app.post('/posts', requireUser, wrap(async (req, res) => {
    const p = cleanPost(req.body)
    if (typeof p === 'string') return res.status(400).json({ error: p })
    const [result] = await db.query('INSERT INTO posts (user_id, body, image_url) VALUES (?, ?, ?)', [
      req.user.id, p.body, p.image || null,
    ])
    await saveTags(result.insertId, p.body)
    res.json({ status: 'ok', id: result.insertId })
  }))

  app.put('/posts/:id', requireUser, wrap(async (req, res) => {
    const id = int(req.params.id)
    const p = cleanPost(req.body)
    if (typeof p === 'string') return res.status(400).json({ error: p })
    const allowed = await canChange(req, 'posts', id)
    if (allowed === 'missing') return res.status(404).json({ error: 'Not found' })
    if (!allowed) return res.status(403).json({ error: 'Not your post' })
    const [old] = await db.query('SELECT image_url FROM posts WHERE id = ?', [id])
    await db.query('UPDATE posts SET body = ?, image_url = ? WHERE id = ?', [p.body, p.image || null, id])
    await saveTags(id, p.body)
    if (old[0].image_url && old[0].image_url !== p.image) await deletePhotoFile(old[0].image_url)
    res.json({ status: 'ok' })
  }))

  async function deletePost(id) {
    const [rows] = await db.query('SELECT image_url FROM posts WHERE id = ?', [id])
    if (!rows.length) return false
    await db.query('DELETE FROM post_tags WHERE post_id = ?', [id])
    await db.query('DELETE FROM post_likes WHERE post_id = ?', [id])
    await db.query('DELETE FROM post_comments WHERE post_id = ?', [id])
    await db.query('DELETE FROM posts WHERE id = ?', [id])
    await deletePhotoFile(rows[0].image_url)
    return true
  }

  app.delete('/posts/:id', requireUser, wrap(async (req, res) => {
    const id = int(req.params.id)
    const allowed = await canChange(req, 'posts', id)
    if (allowed === 'missing') return res.status(404).json({ error: 'Not found' })
    if (!allowed) return res.status(403).json({ error: 'Not your post' })
    await deletePost(id)
    res.json({ status: 'ok' })
  }))

  // Like / unlike (toggle)
  app.post('/posts/:id/like', requireUser, wrap(async (req, res) => {
    const id = int(req.params.id)
    const [exists] = await db.query('SELECT id FROM posts WHERE id = ?', [id])
    if (!exists.length) return res.status(404).json({ error: 'Not found' })
    const [removed] = await db.query('DELETE FROM post_likes WHERE post_id = ? AND user_id = ?', [id, req.user.id])
    if (!removed.affectedRows) {
      await db.query('INSERT IGNORE INTO post_likes (post_id, user_id) VALUES (?, ?)', [id, req.user.id])
    }
    const [[c]] = await db.query('SELECT COUNT(*) AS n FROM post_likes WHERE post_id = ?', [id])
    res.json({ status: 'ok', liked: !removed.affectedRows, like_count: Number(c.n) })
  }))

  // Comments
  app.get('/posts/:id/comments', wrap(async (req, res) => {
    const [rows] = await db.query(
      `SELECT c.id, c.user_id, c.body, c.created_at, c.updated_at, CONCAT(u.fname, ' ', LEFT(u.lname, 1), '.') AS author
       FROM post_comments c JOIN users u ON u.id = c.user_id
       WHERE c.post_id = ? ORDER BY c.created_at ASC LIMIT 500`,
      [req.params.id]
    )
    res.json(rows)
  }))

  app.post('/posts/:id/comments', requireUser, wrap(async (req, res) => {
    const id = int(req.params.id)
    const body = String(req.body.body || '').trim()
    if (!body) return res.status(400).json({ error: 'Write a comment first' })
    if (body.length > 1000) return res.status(400).json({ error: 'Comment is too long (max 1000)' })
    const [exists] = await db.query('SELECT id FROM posts WHERE id = ?', [id])
    if (!exists.length) return res.status(404).json({ error: 'Not found' })
    const [result] = await db.query('INSERT INTO post_comments (post_id, user_id, body) VALUES (?, ?, ?)', [
      id, req.user.id, body,
    ])
    res.json({ status: 'ok', id: result.insertId })
  }))

  // Only the writer can edit their comment
  app.put('/post-comments/:id', requireUser, wrap(async (req, res) => {
    const body = String(req.body.body || '').trim()
    if (!body) return res.status(400).json({ error: 'Write a comment first' })
    if (body.length > 1000) return res.status(400).json({ error: 'Comment is too long (max 1000)' })
    const [rows] = await db.query('SELECT user_id FROM post_comments WHERE id = ?', [req.params.id])
    if (!rows.length) return res.status(404).json({ error: 'Not found' })
    if (rows[0].user_id !== req.user.id) return res.status(403).json({ error: 'Not your comment' })
    await db.query('UPDATE post_comments SET body = ?, updated_at = NOW() WHERE id = ?', [body, req.params.id])
    res.json({ status: 'ok' })
  }))

  // The comment's writer, the post's owner, or an admin can remove a comment
  app.delete('/post-comments/:id', requireUser, wrap(async (req, res) => {
    const [rows] = await db.query(
      'SELECT c.user_id, p.user_id AS post_owner FROM post_comments c JOIN posts p ON p.id = c.post_id WHERE c.id = ?',
      [req.params.id]
    )
    if (!rows.length) return res.status(404).json({ error: 'Not found' })
    const ok = rows[0].user_id === req.user.id || rows[0].post_owner === req.user.id || (await isAdmin(req.user.id))
    if (!ok) return res.status(403).json({ error: 'Not your comment' })
    await db.query('DELETE FROM post_comments WHERE id = ?', [req.params.id])
    res.json({ status: 'ok' })
  }))

  return { deletePost, findTags }
}
