ALTER TABLE "User" ADD COLUMN "username" VARCHAR(32);

WITH ranked_users AS (
  SELECT
    "id",
    COALESCE(
      NULLIF(trim(both '_' from regexp_replace(lower("name"), '[^a-z0-9]+', '_', 'g')), ''),
      'learner'
    ) AS base_name,
    row_number() OVER (ORDER BY "id")::text AS unique_suffix
  FROM "User"
)
UPDATE "User" AS users
SET "username" = left(ranked_users.base_name, GREATEST(1, 31 - length(ranked_users.unique_suffix))) || '_' || ranked_users.unique_suffix
FROM ranked_users
WHERE users."id" = ranked_users."id";

ALTER TABLE "User" ALTER COLUMN "username" SET NOT NULL;
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");
