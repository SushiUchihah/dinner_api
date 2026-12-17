# CookWhat API

**REST backend for CookWhat?**

CookWhat API is the server side of [CookWhat?](https://github.com/SushiUchihah/cookwhat), a Flutter application that suggests quick, easy meals to students from the ingredients they already have. The API provides user accounts, the meal catalogue, ratings, favorites, the community feed and a role-protected administration interface. It is built with Express and stores its data in TiDB.

| Resource | Address |
|---|---|
| Deployed API | <https://dinner-api-lake.vercel.app> |
| Client application (source) | <https://github.com/SushiUchihah/cookwhat> |
| Client application (web) | <https://cookwhat-ten.vercel.app> |

## Table of Contents

1. [Key Features](#key-features)
2. [Architecture and Technology](#architecture-and-technology)
3. [Security](#security)
4. [API Reference](#api-reference)
5. [Database](#database)
6. [Getting Started](#getting-started)
7. [Configuration Reference](#configuration-reference)
8. [Scripts](#scripts)
9. [Deployment](#deployment)
10. [Project Structure](#project-structure)
11. [Team](#team)

## Key Features

- Registration and login with hashed passwords and signed tokens
- Meal catalogue with categories, ingredient roles (main, required, optional), interchangeable swap groups, substitutes and ingredient aliases
- Ratings and reviews, favorites and likes
- Community feed: posts, hashtags, likes and editable comments
- Photo upload with cloud storage
- Administration endpoints for meals, ingredients, categories, users and photos, with post moderation for administrators
- Seed tooling that loads the 50 starter meals, photos and video links into the database

## Architecture and Technology

| Layer | Technology |
|---|---|
| Runtime and framework | Node.js, Express 5 |
| Database | TiDB Cloud (MySQL-compatible) through `mysql2` with a connection pool |
| Authentication | `bcryptjs` for password hashing, `jsonwebtoken` for tokens |
| File upload | `multer` (memory storage, 4 MB limit) and Vercel Blob |
| Cross-origin access | `cors` |
| Configuration | `dotenv` |
| Hosting | Vercel (`@vercel/node`, configured in `vercel.json`) |

The database connection is configured for serverless use: keep-alive, idle timeout, UTC time zone and automatic retry of queries after transient connection errors such as `ECONNRESET`.

## Security

- Passwords are hashed with bcrypt before storage and are never returned by the API.
- Login returns a JSON Web Token with a 30-day lifetime, sent by clients in the `Authorization: Bearer` header.
- Protected routes verify the token on every request.
- Administrator routes under `/admin` additionally read the user's role from the database on every request, so a role change takes effect immediately.
- Edits and deletions of meals, posts and reviews are restricted to the owner or an administrator.
- All queries use parameter placeholders, which prevents SQL injection.
- Uploads are limited to 4 MB per file.
- Secrets are read from environment variables. `.env` files are excluded from version control.

## API Reference

Routes marked "User" require a valid token. Routes marked "Admin" require a token belonging to an administrator.

### Account

| Method | Route | Access | Description |
|---|---|---|---|
| POST | `/register` | Public | Create an account |
| POST | `/login` | Public | Authenticate and receive a token |
| PUT | `/users` | User | Update the current user's name |

### Meals, ratings and favorites

| Method | Route | Access | Description |
|---|---|---|---|
| GET | `/recipes` | Public | List meals |
| GET | `/recipes/:id` | Public | Meal detail with ingredients |
| POST, PUT, DELETE | `/recipes` | User | Create, update or delete a meal (owner or admin) |
| POST | `/recipes/:id/like` | User | Like or unlike a meal |
| GET | `/recipes/:id/reviews` | Public | List ratings and comments |
| POST | `/recipes/:id/reviews` | User | Add a rating and comment |
| DELETE | `/reviews/:id` | User | Delete a review (owner or admin) |
| GET, POST, DELETE | `/favorites` | User | List, add and remove favorites |
| GET | `/ingredients` | Public | Ingredient catalogue |
| GET | `/categories` | Public | Meal categories |

### Community feed

| Method | Route | Access | Description |
|---|---|---|---|
| GET | `/posts` | Public | List posts, with search and hashtag filter |
| GET | `/posts/tags` | Public | Popular hashtags |
| POST | `/posts` | User | Create a post |
| PUT, DELETE | `/posts/:id` | User | Edit or delete a post (owner or admin) |
| POST | `/posts/:id/like` | User | Like or unlike a post |
| GET, POST | `/posts/:id/comments` | Public, User | List or add comments |
| PUT, DELETE | `/post-comments/:id` | User | Edit or delete a comment |

### Media

| Method | Route | Access | Description |
|---|---|---|---|
| POST | `/upload` | User | Upload a photo (`multipart/form-data`, field `photo`) |

### Administration

| Route prefix | Access | Manages |
|---|---|---|
| `/admin/recipes` | Admin | Meals |
| `/admin/ingredients` | Admin | Ingredients, aliases and types |
| `/admin/categories` | Admin | Categories and ordering |
| `/admin/users` | Admin | User accounts |
| `/admin/photos` | Admin | Meal photos (list and remove) |

Administrators moderate community posts through the regular `DELETE /posts/:id` route. A health check is available at `GET /`.

## Database

Schema changes are numbered files in `db/`:

| File | Content |
|---|---|
| `000_base_schema.sql` | Core tables: users, ingredients, recipes, recipe_ingredients, favorites |
| `001_smart_match.sql` | Ingredient aliases and roles, swap groups, substitutes, categories |
| `002_admin.sql` | Initial administrator role assignment |
| `003_video.sql` | Meal video links |
| `004_ingredient_types.sql` | Ingredient types and parent grouping |
| `005_reviews.sql` | Ratings and reviews |
| `006_posts.sql` | Posts, hashtags, likes and comments |
| `007_comment_edits.sql` | Comment edit timestamps |

Main tables: `users`, `recipes`, `ingredients`, `recipe_ingredients`, `categories`, `recipe_categories`, `reviews`, `favorites`, `posts`, `post_tags`, `post_likes` and `post_comments`.

The starter data is defined in `db/recipes.js` (50 meals). `db/build-seed.js` generates `db/seed.sql` from it as add-only statements, and `db/apply.js` runs a SQL file against the configured database.

## Getting Started

### Prerequisites

- Node.js 18 or later
- A TiDB Cloud cluster, or another MySQL 8-compatible database

### Installation

```bash
git clone https://github.com/SushiUchihah/dinner_api.git
cd dinner_api
npm install
```

### Configuration

Create a `.env` file in the project root. See the [Configuration Reference](#configuration-reference).

```
DATABASE_URL=mysql://USER:PASSWORD@HOST:4000/DATABASE?ssl={"rejectUnauthorized":true}
JWT_SECRET=a-long-random-string
```

### Database

Apply the base schema and the migrations in order, then load the starter meals:

```bash
node db/apply.js db/000_base_schema.sql
node db/apply.js db/001_smart_match.sql
# repeat for 002 to 007
npm run seed
```

### Run

```bash
npm run dev
```

The API is served at <http://localhost:3000>.

## Configuration Reference

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes | MySQL connection string for TiDB |
| `JWT_SECRET` | Yes | Secret used to sign tokens |
| `BLOB_READ_WRITE_TOKEN` | In production | Vercel Blob access token. Without it, uploads are saved to the local `uploads/` folder |
| `PORT` | No | Local port (default 3000) |
| `VIDEOS_CSV` | No | Path to the CSV read by `db/add-videos.js` |

## Scripts

| Command | Description |
|---|---|
| `npm start` | Start the server |
| `npm run dev` | Start with automatic restart on file changes |
| `npm run seed` | Generate the seed file from `db/recipes.js` and apply it |
| `npm run check-photos` | Verify that meal photo links are reachable |

## Deployment

The API is deployed on Vercel. The repository is imported into a Vercel project, which builds `index.js` with `@vercel/node` and routes all requests to it. The environment variables `DATABASE_URL` and `JWT_SECRET` are set in the project settings, and a Blob store is connected to provide `BLOB_READ_WRITE_TOKEN`.

## Project Structure

```
index.js          Server setup, database pool, authentication, meals, ratings, favorites, upload
admin.js          Administration routes
posts.js          Community feed: posts, hashtags, likes, comments
db/               Migrations, seed data and database utilities
  recipes.js      Starter meals
  build-seed.js   Seed generator
  apply.js        SQL runner
  upload-photos.js, add-videos.js, check-photos.js   Bulk media tools
videos.csv        YouTube links for meals
vercel.json       Vercel configuration
```

## Team

Developed at Rangsit University as the backend of the CookWhat? project.

| Name | Student ID | Role |
|---|---|---|
| Pan Thu Zaw | 6704913 | API and Database: CRUD |
| Zaw Bo Bo Myint | 6703928 | Backend and Deployment: Server, Security, Data and Hosting |
| Phone Myat Thar | 6702884 | Frontend: Flutter Screens and UI/UX (see the [client repository](https://github.com/SushiUchihah/cookwhat)) |
