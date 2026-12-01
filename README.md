# CookWhat API

Express + TiDB backend for **CookWhat**, a Flutter app that suggests quick, easy meals
for students from the ingredients they already have.

## Tech
- Node.js + Express, MySQL driver `mysql2` → TiDB Cloud
- Passwords hashed with bcrypt, login tokens (JWT), admin role checked on every request
- Photos stored in Vercel Blob
- Deployed on Vercel (`vercel.json`)

## Main routes
| Area | Routes |
|---|---|
| Users | `POST /register`, `POST /login`, `PUT /users` |
| Meals | `GET /recipes`, `GET /recipes/:id`, `POST/PUT/DELETE /recipes`, `POST /recipes/:id/like` |
| Ratings | `GET/POST /recipes/:id/reviews`, `DELETE /reviews/:id` |
| Explore posts | `GET/POST /posts`, `PUT/DELETE /posts/:id`, `POST /posts/:id/like`, comments |
| Lists | `GET /ingredients`, `GET /categories`, `GET /favorites` |
| Admin | `/admin/recipes`, `/admin/ingredients`, `/admin/categories`, `/admin/users`, `/admin/photos` |
| Photos | `POST /upload` |

## Database
Schema changes are in `db/001…007_*.sql`. Starter meals live in `db/recipes.js`:
```
node db/build-seed.js      # recipes.js -> db/seed.sql (add-only)
node db/apply.js db/seed.sql
```

## Run locally
Create `.env` (not committed):
```
DATABASE_URL=mysql://USER:PASSWORD@HOST:4000/test?ssl={"rejectUnauthorized":true}
JWT_SECRET=any-long-random-text
BLOB_READ_WRITE_TOKEN=...   # optional locally; without it photos are saved to ./uploads
```
Then `npm install` and `npm run dev` → http://localhost:3000

## Deploy (Vercel)
Import this repo in Vercel and set the environment variables `DATABASE_URL`, `JWT_SECRET`,
and connect the Blob store (adds `BLOB_READ_WRITE_TOKEN`).
