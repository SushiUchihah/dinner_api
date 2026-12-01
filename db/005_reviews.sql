-- Ratings and comments. One review per user per meal (they can edit it).
CREATE TABLE IF NOT EXISTS reviews (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  recipe_id INT NOT NULL,
  user_id INT NOT NULL,
  rating TINYINT NOT NULL,            -- 1 to 5 stars
  comment TEXT NULL,                  -- optional
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_review_user_recipe (recipe_id, user_id),
  KEY idx_reviews_user (user_id)
);
