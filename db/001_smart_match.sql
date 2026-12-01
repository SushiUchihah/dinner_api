-- CookWhat: smart matching schema
-- Safe to run more than once (uses IF [NOT] EXISTS).
-- Run in DBeaver (Alt+X) or:  node db/apply.js db/001_smart_match.sql

-- Other names students type for the same ingredient, comma-separated (e.g. "mama,ramen")
ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS aliases VARCHAR(255) NOT NULL DEFAULT '';

-- Role of an ingredient inside one recipe:
--   main      = what the dish is about (tomato in Tomato Pasta)
--   required  = needed, but not the star (tomato in Tomato Egg Stir-fry)
--   optional  = nice to have, can skip (tomato in Tom Yum)
-- swap_group: rows with the same number in one recipe mean "any one of these" (chicken / pork / shrimp)
-- substitute: what to use instead if the student doesn't have it (mostly for seasonings)
ALTER TABLE recipe_ingredients ADD COLUMN IF NOT EXISTS role VARCHAR(10) NOT NULL DEFAULT 'required';
ALTER TABLE recipe_ingredients ADD COLUMN IF NOT EXISTS swap_group TINYINT NULL;
ALTER TABLE recipe_ingredients ADD COLUMN IF NOT EXISTS substitute VARCHAR(100) NULL;
ALTER TABLE recipe_ingredients DROP COLUMN IF EXISTS is_optional;

-- Mark existing main ingredients (for recipes posted by users)
UPDATE recipe_ingredients ri
  JOIN recipes r ON r.id = ri.recipe_id
  JOIN ingredients i ON i.id = ri.ingredient_id
SET ri.role = 'main'
WHERE LOWER(r.main_ingredient) = i.name AND ri.role = 'required';

-- Stable key for system recipes, so the seed file can update them without changing their id
ALTER TABLE recipes ADD COLUMN IF NOT EXISTS slug VARCHAR(120) NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_recipes_slug ON recipes (slug);
UPDATE recipes SET slug = LOWER(REPLACE(name, ' ', '-')) WHERE source = 'system' AND slug IS NULL;

-- Categories shown as filter chips ("I don't know what to eat")
CREATE TABLE IF NOT EXISTS categories (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(50) NOT NULL UNIQUE,
  sort_order INT NOT NULL DEFAULT 0
);

-- One recipe can be in many categories (Tuna Egg Sandwich -> Sandwich, Tuna, Egg, Bread)
CREATE TABLE IF NOT EXISTS recipe_categories (
  recipe_id INT NOT NULL,
  category_id INT NOT NULL,
  PRIMARY KEY (recipe_id, category_id)
);
