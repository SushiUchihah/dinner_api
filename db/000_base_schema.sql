-- Base schema for CookWhat API.
-- Creates the core tables. Apply this first, then 001 to 007 in order.
-- Safe to run on an existing database: every statement uses IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS users (
  id INT NOT NULL AUTO_INCREMENT,
  fname VARCHAR(255) NOT NULL,
  lname VARCHAR(255) NOT NULL,
  username VARCHAR(255) NOT NULL,
  password VARCHAR(255) NOT NULL,
  avatar TEXT DEFAULT NULL,
  role VARCHAR(10) NOT NULL DEFAULT 'user',
  PRIMARY KEY (id),
  UNIQUE KEY username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS ingredients (
  id INT NOT NULL AUTO_INCREMENT,
  name VARCHAR(100) NOT NULL,
  category VARCHAR(50) DEFAULT NULL,
  is_staple TINYINT(1) NOT NULL DEFAULT 0,
  aliases VARCHAR(255) NOT NULL DEFAULT '',
  parent_id INT DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS recipes (
  id INT NOT NULL AUTO_INCREMENT,
  name VARCHAR(255) NOT NULL,
  image_url TEXT DEFAULT NULL,
  cook_minutes INT NOT NULL,
  difficulty VARCHAR(20) NOT NULL DEFAULT 'Easy',
  steps TEXT NOT NULL,
  created_by INT DEFAULT NULL,
  main_ingredient VARCHAR(50) DEFAULT NULL,
  source VARCHAR(10) NOT NULL DEFAULT 'user',
  slug VARCHAR(120) DEFAULT NULL,
  video_url VARCHAR(500) DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_recipes_slug (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS recipe_ingredients (
  recipe_id INT NOT NULL,
  ingredient_id INT NOT NULL,
  role VARCHAR(10) NOT NULL DEFAULT 'required',
  swap_group TINYINT DEFAULT NULL,
  substitute VARCHAR(100) DEFAULT NULL,
  PRIMARY KEY (recipe_id, ingredient_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE IF NOT EXISTS favorites (
  user_id INT NOT NULL,
  recipe_id INT NOT NULL,
  PRIMARY KEY (user_id, recipe_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
