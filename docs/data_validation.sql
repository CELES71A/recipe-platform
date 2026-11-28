-- Data validation for the full recipe platform SQLite database.
-- Open recipe_platform.db before running this file. All statements are read-only.
-- The checks follow the figure numbers in Data Validation.docx.

-- Figure A1. Recipe count
SELECT COUNT(*) AS recipe_count
FROM recipes;

-- Figure A2. Ingredient and review counts
SELECT 'ingredients' AS table_name, COUNT(*) AS row_count
FROM ingredients
UNION ALL
SELECT 'source_reviews', COUNT(*)
FROM source_reviews
UNION ALL
SELECT 'reviews', COUNT(*)
FROM reviews;

-- Figure A3. Quarantined reviews by reason
SELECT reason, COUNT(*) AS review_count
FROM quarantined_reviews
GROUP BY reason;

-- Figure A4. Treatment of original zero ratings
SELECT raw_rating, rating, COUNT(*) AS review_count
FROM source_reviews
WHERE raw_rating = 0
GROUP BY raw_rating, rating;

-- Figure A5. Ingredient rows and recipes with missing quantities
SELECT COUNT(*) AS missing_quantity_rows,
       COUNT(DISTINCT recipe_id) AS affected_recipes
FROM recipe_ingredients
WHERE quantity IS NULL;

-- Figure A6. SQLite integrity check
PRAGMA integrity_check;

-- Figure A7. Foreign key violation count
SELECT COUNT(*) AS foreign_key_violations
FROM pragma_foreign_key_check();

-- Figure A8. Ingredient list for recipe 38
SELECT ri.position, i.name
FROM recipe_ingredients AS ri
JOIN ingredients AS i ON i.id = ri.ingredient_id
WHERE ri.recipe_id = 38
ORDER BY ri.position;

-- Figure A9. Published Chicken recipes with a total time of 30 minutes or less
SELECT COUNT(*) AS matching_recipes
FROM recipes AS r
JOIN categories AS c ON c.id = r.category_id
WHERE c.name = 'Chicken'
  AND r.status = 'published'
  AND r.total_seconds <= 30 * 60;
