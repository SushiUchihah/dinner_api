-- Ingredient families: "chicken breast" is a type of "chicken".
-- A student who types "chicken" matches any chicken recipe; "chicken breast" matches
-- recipes that need chicken breast or just "chicken".
ALTER TABLE ingredients ADD COLUMN IF NOT EXISTS parent_id INT NULL;

INSERT IGNORE INTO ingredients (name, category, is_staple, aliases) VALUES
  ('chicken breast', 'meat', 0, 'breast,chicken fillet,chicken breast fillet,sous vide chicken'),
  ('chicken thigh', 'meat', 0, 'thigh,boneless thigh,chicken leg meat'),
  ('chicken drumstick', 'meat', 0, 'drumstick,drumsticks,chicken leg'),
  ('chicken wing', 'meat', 0, 'wing,wings,chicken wings'),
  ('minced chicken', 'meat', 0, 'ground chicken,chicken mince'),
  ('cooked chicken', 'meat', 0, 'grilled chicken,roast chicken,fried chicken,ready chicken');

UPDATE ingredients c JOIN ingredients p ON p.name = 'chicken'
SET c.parent_id = p.id
WHERE c.name IN ('chicken breast', 'chicken thigh', 'chicken drumstick', 'chicken wing', 'minced chicken', 'cooked chicken')
  AND c.parent_id IS NULL;

-- "chicken" no longer needs these as other names: they are real ingredients now
UPDATE ingredients SET aliases = '' WHERE name = 'chicken' AND aliases = 'chicken breast,chicken thigh,minced chicken';
