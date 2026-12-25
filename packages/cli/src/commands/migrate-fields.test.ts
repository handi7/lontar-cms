import { describe, expect, it } from 'vitest'
import type { Config } from '@lontar/core'
import {
  applyFieldMigrationStatements,
  detectFieldTransitions,
  inspectFieldTransitions,
  patchSnapshotForFieldTransitions,
} from './migrate-fields'
import type { DrizzleSnapshot } from './migrate-shared'

type Columns = Record<string, string>

function createSnapshot(tables: Record<string, Columns>): DrizzleSnapshot {
  return {
    version: '5',
    dialect: 'mysql',
    id: 'id',
    prevId: 'prev',
    tables: Object.fromEntries(
      Object.entries(tables).map(([name, columns]) => [
        name,
        {
          name,
          columns: Object.fromEntries(
            Object.entries(columns).map(([column, type]) => [
              column,
              {
                name: column,
                type: type.replace(' NOT NULL', ''),
                primaryKey: false,
                notNull: type.endsWith('NOT NULL'),
              },
            ]),
          ),
        },
      ]),
    ),
  }
}

function createConfig(
  fields: Record<string, unknown>,
  options: { versions?: boolean; locales?: string[] } = {},
): Config {
  return {
    secret: 'test-secret',
    db: { name: 'mock' },
    ...(options.locales
      ? { localization: { locales: options.locales, defaultLocale: options.locales[0] } }
      : {}),
    collections: [
      { slug: 'posts', fields, ...(options.versions ? { versions: { drafts: true } } : {}) },
    ],
  } as unknown as Config
}

const POLYMORPHIC = { type: 'relationship', relationTo: ['authors', 'teams'] }
const SINGLE = { type: 'relationship', relationTo: 'authors' }

describe('detectFieldTransitions (#515)', () => {
  it('finds nothing when the stored shape matches the config', () => {
    const snapshot = createSnapshot({
      posts: {
        title: 'varchar(255)',
        tags: 'json',
        embed: 'json',
        owner__relation_to: 'varchar(255)',
        owner__id: 'int',
        reviewer: 'int',
      },
      posts_links: { target_id: 'int' },
    })
    const config = createConfig({
      title: { type: 'text' },
      tags: { type: 'text', hasMany: true },
      embed: { type: 'json' },
      owner: POLYMORPHIC,
      reviewer: SINGLE,
      links: { ...SINGLE, hasMany: true },
    })
    expect(detectFieldTransitions(snapshot, config)).toEqual({
      lists: [],
      polymorphic: [],
      junctions: [],
      versions: [],
    })
  })

  it('finds changed fields inside groups and layouts, on both snapshot table names', () => {
    const fields = {
      layout: {
        type: 'row',
        fields: {
          seo: { type: 'group', fields: { keywords: { type: 'text', hasMany: true } } },
        },
      },
      rating: { type: 'number', required: true },
      owner: POLYMORPHIC,
    }
    const columns = { seo__keywords: 'varchar(255)', rating: 'jsonb', owner: 'integer NOT NULL' }
    for (const prefix of ['', 'public.']) {
      const found = detectFieldTransitions(
        createSnapshot({ [`${prefix}posts`]: columns }),
        createConfig(fields),
      )
      expect(found.lists).toEqual([
        {
          type: 'to-list',
          table: 'posts',
          column: 'seo__keywords',
          valueType: 'text',
          integer: false,
          required: false,
        },
        {
          type: 'from-list',
          table: 'posts',
          column: 'rating',
          valueType: 'number',
          integer: false,
          required: true,
        },
      ])
      expect(found.polymorphic).toMatchObject([
        { type: 'to-polymorphic', idColumn: 'owner__id', target: 'authors', idWasNotNull: true },
      ])
    }
  })

  it('covers every stored locale and every place a version snapshot can hold the value', () => {
    const snapshot = createSnapshot({
      posts: { seo__keywords_en: 'varchar(255)', seo__keywords_id: 'varchar(255)' },
      posts_versions: { snapshot: 'json' },
    })
    const config = createConfig(
      {
        seo: {
          type: 'group',
          localized: true,
          fields: { keywords: { type: 'text', hasMany: true } },
        },
      },
      { versions: true, locales: ['en', 'id'] },
    )
    const found = detectFieldTransitions(snapshot, config)
    expect(found.lists.map((t) => t.column)).toEqual(['seo__keywords_en', 'seo__keywords_id'])
    expect(found.versions[0]?.paths).toEqual([
      ['seo', 'keywords'],
      ['seo', 'keywords', 'en'],
      ['seo', 'en', 'keywords'],
      ['seo', 'keywords', 'id'],
      ['seo', 'id', 'keywords'],
    ])
  })

  it('does not turn a text column into a list of numbers', () => {
    const snapshot = createSnapshot({ posts: { rating: 'varchar(255)' } })
    const config = createConfig({ rating: { type: 'number', hasMany: true } })
    expect(detectFieldTransitions(snapshot, config).lists).toEqual([])
  })

  it('does not take unrelated columns for locales of a changed field', () => {
    const owner = { owner__id: 'int', owner__relation_to: 'varchar(255)' }
    const cases: Array<[Columns, Record<string, unknown>, string[]?]> = [
      [{ author_id: 'int' }, { author: POLYMORPHIC }],
      [{ author_id: 'int' }, { author: POLYMORPHIC }, ['en', 'id']],
      [{ ...owner, owner_url: 'varchar(255)' }, { owner: POLYMORPHIC }],
      [{ ...owner, owner_id: 'int', owner_ref: 'int' }, { owner: POLYMORPHIC }],
      [{ level_id: 'int' }, { level: { type: 'number', hasMany: true } }],
    ]
    for (const [columns, fields, locales] of cases) {
      const found = detectFieldTransitions(
        createSnapshot({ posts: columns }),
        createConfig(fields, { locales }),
      )
      expect(found).toEqual({ lists: [], polymorphic: [], junctions: [], versions: [] })
    }
  })

  it('rejects a shape change when localization is removed at the same time', () => {
    const snapshot = createSnapshot({ posts: { owner_en: 'int', owner_id: 'int' } })
    expect(() => detectFieldTransitions(snapshot, createConfig({ owner: POLYMORPHIC }))).toThrow(
      'changes both "localized" and',
    )
  })

  it('rejects changing localized and the shape together, in both directions', () => {
    const locales = ['en', 'id']
    const cases: Array<[Record<string, Columns>, Record<string, unknown>]> = [
      [
        { posts: { tags: 'varchar(255)' } },
        { tags: { type: 'text', hasMany: true, localized: true } },
      ],
      [{ posts: { tags_en: 'json', tags_id: 'json' } }, { tags: { type: 'text' } }],
      [{ posts: { owner: 'int' } }, { owner: { ...POLYMORPHIC, localized: true } }],
      [
        {
          posts: {
            owner__id_en: 'int',
            owner__id_id: 'int',
            owner__relation_to_en: 'varchar(255)',
          },
        },
        { owner: SINGLE },
      ],
      [
        { posts: {}, posts_links: { target_id: 'int' } },
        { links: { ...POLYMORPHIC, hasMany: true, localized: true } },
      ],
    ]
    for (const [tables, fields] of cases) {
      expect(() =>
        detectFieldTransitions(createSnapshot(tables), createConfig(fields, { locales })),
      ).toThrow('changes both "localized" and')
    }
  })
})

describe('patchSnapshotForFieldTransitions (#515)', () => {
  it('renames id columns and hides a dropped relation column next to an added one', () => {
    const snapshot = createSnapshot({
      posts: {
        owner: 'int NOT NULL',
        reviewer__id: 'int NOT NULL',
        reviewer__relation_to: 'varchar(255) NOT NULL',
      },
    })
    const config = createConfig({ owner: POLYMORPHIC, reviewer: SINGLE })
    patchSnapshotForFieldTransitions(snapshot, detectFieldTransitions(snapshot, config))
    const columns = snapshot.tables['posts']!.columns
    expect(Object.keys(columns).sort()).toEqual(['owner__id', 'reviewer'])
    expect(columns['owner__id']).toMatchObject({ name: 'owner__id', notNull: true })
    expect(columns['reviewer']).toMatchObject({ name: 'reviewer', notNull: false })
  })
})

describe('applyFieldMigrationStatements (#515)', () => {
  const before = createSnapshot({
    posts: {
      tags: 'varchar(255)',
      rating: 'json',
      owner: 'int',
      reviewer__id: 'int NOT NULL',
      reviewer__relation_to: 'varchar(255) NOT NULL',
    },
    posts_links: { target_id: 'int' },
    posts_editors: { target_id: 'int', relation_to: 'varchar(255)' },
    posts_versions: { snapshot: 'json' },
  })
  const config = createConfig(
    {
      tags: { type: 'text', hasMany: true },
      rating: { type: 'number', required: true },
      owner: { ...POLYMORPHIC, required: true },
      reviewer: SINGLE,
      links: { ...POLYMORPHIC, hasMany: true },
      editors: { ...SINGLE, hasMany: true },
    },
    { versions: true },
  )
  const transitions = detectFieldTransitions(before, config)

  it('leaves the SQL alone when no field changed shape', () => {
    const none = { lists: [], polymorphic: [], junctions: [], versions: [] }
    expect(applyFieldMigrationStatements('SELECT 1;', none)).toEqual({
      sql: 'SELECT 1;',
      applied: false,
    })
  })

  it('writes data-preserving MySQL', () => {
    const generated = [
      'ALTER TABLE `posts` MODIFY COLUMN `tags` json;',
      'ALTER TABLE `posts` MODIFY COLUMN `rating` double NOT NULL;',
      'ALTER TABLE `posts` ADD `owner__relation_to` varchar(255) NOT NULL;',
      'ALTER TABLE `posts_links` ADD `relation_to` varchar(255) NOT NULL;',
      'ALTER TABLE `posts_editors` DROP COLUMN `relation_to`;',
    ].join('--> statement-breakpoint\n')
    expect(applyFieldMigrationStatements(generated, transitions, 'mysql').sql)
      .toMatchInlineSnapshot(`
        "DROP TABLE IF EXISTS \`_lontar_check\`;
        --> statement-breakpoint
        CREATE TABLE \`_lontar_check\` (\`missing\` int, CONSTRAINT \`_lontar_required_values_missing\` CHECK (\`missing\` = 0));
        --> statement-breakpoint
        INSERT INTO \`_lontar_check\` SELECT COUNT(*) FROM \`posts\` WHERE CASE WHEN JSON_TYPE(\`rating\`) = 'NULL' OR (JSON_TYPE(\`rating\`) = 'ARRAY' AND JSON_LENGTH(\`rating\`) = 0) THEN NULL WHEN JSON_TYPE(\`rating\`) = 'ARRAY' AND JSON_TYPE(JSON_EXTRACT(\`rating\`, '$[0]')) IN ('STRING', 'INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL') THEN JSON_UNQUOTE(JSON_EXTRACT(\`rating\`, '$[0]')) ELSE JSON_UNQUOTE(\`rating\`) END IS NULL;
        --> statement-breakpoint
        DROP TABLE \`_lontar_check\`;
        --> statement-breakpoint
        ALTER TABLE \`posts\` RENAME COLUMN \`owner\` TO \`owner__id\`;
        --> statement-breakpoint
        ALTER TABLE \`posts\` ADD \`owner__relation_to\` varchar(255);
        --> statement-breakpoint
        -- Assumes existing references point to 'authors', the first entry in relationTo.
        UPDATE \`posts\` SET \`owner__relation_to\` = 'authors', \`updatedAt\` = \`updatedAt\` WHERE \`owner__id\` IS NOT NULL;
        --> statement-breakpoint
        ALTER TABLE \`posts\` MODIFY COLUMN \`owner__relation_to\` varchar(255) NOT NULL;
        --> statement-breakpoint
        ALTER TABLE \`posts\` RENAME COLUMN \`reviewer__id\` TO \`reviewer\`;
        --> statement-breakpoint
        ALTER TABLE \`posts\` MODIFY COLUMN \`reviewer\` int NULL;
        --> statement-breakpoint
        UPDATE \`posts\` SET \`reviewer\` = NULL, \`updatedAt\` = \`updatedAt\` WHERE \`reviewer__relation_to\` <> 'authors';
        --> statement-breakpoint
        ALTER TABLE \`posts\` DROP COLUMN \`reviewer__relation_to\`;
        --> statement-breakpoint
        ALTER TABLE \`posts_links\` ADD \`relation_to\` varchar(255);
        --> statement-breakpoint
        -- Assumes existing references point to 'authors', the first entry in relationTo.
        UPDATE \`posts_links\` SET \`relation_to\` = 'authors';
        --> statement-breakpoint
        ALTER TABLE \`posts_links\` MODIFY COLUMN \`relation_to\` varchar(255) NOT NULL;
        --> statement-breakpoint
        DELETE FROM \`posts_editors\` WHERE \`relation_to\` <> 'authors';
        --> statement-breakpoint
        ALTER TABLE \`posts\` ADD \`_lontar_tmp_0\` json;
        --> statement-breakpoint
        UPDATE \`posts\` SET \`_lontar_tmp_0\` = IF(CAST(\`tags\` AS CHAR) = '', JSON_ARRAY(), JSON_ARRAY(CAST(\`tags\` AS CHAR))), \`updatedAt\` = \`updatedAt\` WHERE \`tags\` IS NOT NULL;
        --> statement-breakpoint
        ALTER TABLE \`posts\` DROP COLUMN \`tags\`;
        --> statement-breakpoint
        ALTER TABLE \`posts\` RENAME COLUMN \`_lontar_tmp_0\` TO \`tags\`;
        --> statement-breakpoint
        ALTER TABLE \`posts\` MODIFY COLUMN \`tags\` json;
        --> statement-breakpoint
        ALTER TABLE \`posts\` ADD \`_lontar_tmp_1\` double;
        --> statement-breakpoint
        UPDATE \`posts\` SET \`_lontar_tmp_1\` = CASE WHEN JSON_TYPE(\`rating\`) = 'NULL' OR (JSON_TYPE(\`rating\`) = 'ARRAY' AND JSON_LENGTH(\`rating\`) = 0) THEN NULL WHEN JSON_TYPE(\`rating\`) = 'ARRAY' AND JSON_TYPE(JSON_EXTRACT(\`rating\`, '$[0]')) IN ('STRING', 'INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL') THEN JSON_UNQUOTE(JSON_EXTRACT(\`rating\`, '$[0]')) ELSE JSON_UNQUOTE(\`rating\`) END, \`updatedAt\` = \`updatedAt\` WHERE \`rating\` IS NOT NULL;
        --> statement-breakpoint
        ALTER TABLE \`posts\` DROP COLUMN \`rating\`;
        --> statement-breakpoint
        ALTER TABLE \`posts\` RENAME COLUMN \`_lontar_tmp_1\` TO \`rating\`;
        --> statement-breakpoint
        ALTER TABLE \`posts\` MODIFY COLUMN \`rating\` double NOT NULL;
        --> statement-breakpoint
        ALTER TABLE \`posts_editors\` DROP COLUMN \`relation_to\`;
        --> statement-breakpoint
        UPDATE \`posts_versions\` SET \`snapshot\` = JSON_SET(\`snapshot\`, '$."tags"', IF(JSON_UNQUOTE(JSON_EXTRACT(\`snapshot\`, '$."tags"')) = '', JSON_ARRAY(), JSON_ARRAY(JSON_UNQUOTE(JSON_EXTRACT(\`snapshot\`, '$."tags"'))))) WHERE JSON_TYPE(JSON_EXTRACT(\`snapshot\`, '$."tags"')) IN ('STRING', 'INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL');
        --> statement-breakpoint
        UPDATE \`posts_versions\` SET \`snapshot\` = JSON_SET(\`snapshot\`, '$."rating"', IF(JSON_UNQUOTE(JSON_EXTRACT(\`snapshot\`, '$."rating"[0]')) REGEXP '^[-+]{0,1}[0-9]+([.][0-9]+){0,1}([eE][-+]{0,1}[0-9]+){0,1}$', CAST((JSON_UNQUOTE(JSON_EXTRACT(\`snapshot\`, '$."rating"[0]')) + 0e0) AS JSON), CAST('null' AS JSON))) WHERE JSON_TYPE(JSON_EXTRACT(\`snapshot\`, '$."rating"')) = 'ARRAY';
        --> statement-breakpoint
        UPDATE \`posts_versions\` SET \`snapshot\` = JSON_SET(\`snapshot\`, '$."owner"', JSON_OBJECT('relationTo', 'authors', 'value', JSON_EXTRACT(\`snapshot\`, '$."owner"'))) WHERE JSON_TYPE(JSON_EXTRACT(\`snapshot\`, '$."owner"')) IN ('INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL');
        --> statement-breakpoint
        UPDATE \`posts_versions\` SET \`snapshot\` = JSON_SET(\`snapshot\`, '$."reviewer"', IF(JSON_UNQUOTE(JSON_EXTRACT(\`snapshot\`, '$."reviewer"."relationTo"')) = 'authors', JSON_EXTRACT(\`snapshot\`, '$."reviewer"."value"'), CAST('null' AS JSON))) WHERE JSON_TYPE(JSON_EXTRACT(\`snapshot\`, '$."reviewer"."relationTo"')) = 'STRING';
        --> statement-breakpoint
        UPDATE /*+ SET_VAR(group_concat_max_len = 16777216) */ \`posts_versions\` SET \`snapshot\` = JSON_SET(\`snapshot\`, '$."links"', (SELECT CAST(CONCAT('[', COALESCE(GROUP_CONCAT(JSON_OBJECT('relationTo', 'authors', 'value', j.val) ORDER BY j.ord SEPARATOR ','), ''), ']') AS JSON) FROM JSON_TABLE(JSON_EXTRACT(\`snapshot\`, '$."links"'), '$[*]' COLUMNS (ord FOR ORDINALITY, val JSON PATH '$')) AS j)) WHERE JSON_TYPE(JSON_EXTRACT(\`snapshot\`, '$."links"')) = 'ARRAY' AND JSON_TYPE(JSON_EXTRACT(\`snapshot\`, '$."links"[0]')) IN ('INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL');
        --> statement-breakpoint
        UPDATE /*+ SET_VAR(group_concat_max_len = 16777216) */ \`posts_versions\` SET \`snapshot\` = JSON_SET(\`snapshot\`, '$."editors"', (SELECT CAST(CONCAT('[', COALESCE(GROUP_CONCAT(j.val ORDER BY j.ord SEPARATOR ','), ''), ']') AS JSON) FROM JSON_TABLE(JSON_EXTRACT(\`snapshot\`, '$."editors"'), '$[*]' COLUMNS (ord FOR ORDINALITY, rel VARCHAR(255) PATH '$.relationTo', val JSON PATH '$.value')) AS j WHERE j.rel = 'authors')) WHERE JSON_TYPE(JSON_EXTRACT(\`snapshot\`, '$."editors"')) = 'ARRAY' AND JSON_TYPE(JSON_EXTRACT(\`snapshot\`, '$."editors"[0]')) = 'OBJECT';
        "
      `)
    expect(inspectFieldTransitions(transitions, 'mysql')).toMatchInlineSnapshot(`
      [
        "Migration turns the list in "posts.rating" into a single value and keeps only the first entry. Other JSON content is kept as text. Rows that lose entries: SELECT COUNT(*) FROM \`posts\` WHERE JSON_EXTRACT(\`rating\`, '$[1]') IS NOT NULL AND JSON_TYPE(JSON_EXTRACT(\`rating\`, '$[0]')) IN ('STRING', 'INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL');",
        ""posts.rating" is required, so the migration fails if a list is empty. Rows to fix first: SELECT COUNT(*) FROM \`posts\` WHERE JSON_EXTRACT(\`rating\`, '$[0]') IS NULL;",
        "Migration makes "posts.owner" polymorphic and assumes existing references point to "authors", the first entry in relationTo. If they pointed to another collection, edit the SQL before applying it.",
        "Migration keeps only references to "authors" in "posts.reviewer". Other references are cleared: SELECT COUNT(*) FROM \`posts\` WHERE \`reviewer__relation_to\` <> 'authors';",
        "Migration makes "posts_links" polymorphic and assumes existing references point to "authors", the first entry in relationTo. If they pointed to another collection, edit the SQL before applying it.",
        "Migration keeps only references to "authors" in "posts_editors". Rows that will be deleted: SELECT COUNT(*) FROM \`posts_editors\` WHERE \`relation_to\` <> 'authors';",
      ]
    `)
  })

  it('writes data-preserving PostgreSQL', () => {
    const generated = [
      'ALTER TABLE "posts" ALTER COLUMN "tags" SET DATA TYPE jsonb;',
      'ALTER TABLE "posts" ALTER COLUMN "rating" SET DATA TYPE double precision;',
      'ALTER TABLE "posts" ALTER COLUMN "rating" SET NOT NULL;',
      'ALTER TABLE "posts" ADD COLUMN "owner__relation_to" varchar(255) NOT NULL;',
      'ALTER TABLE "posts_links" ADD COLUMN "relation_to" varchar(255) NOT NULL;',
      'ALTER TABLE "posts_editors" DROP COLUMN "relation_to";',
    ].join('--> statement-breakpoint\n')
    expect(applyFieldMigrationStatements(generated, transitions, 'postgresql').sql)
      .toMatchInlineSnapshot(`
        "ALTER TABLE "posts" RENAME COLUMN "owner" TO "owner__id";
        --> statement-breakpoint
        ALTER TABLE "posts" ADD COLUMN "owner__relation_to" varchar(255);
        --> statement-breakpoint
        -- Assumes existing references point to 'authors', the first entry in relationTo.
        UPDATE "posts" SET "owner__relation_to" = 'authors' WHERE "owner__id" IS NOT NULL;
        --> statement-breakpoint
        ALTER TABLE "posts" ALTER COLUMN "owner__relation_to" SET NOT NULL;
        --> statement-breakpoint
        ALTER TABLE "posts" RENAME COLUMN "reviewer__id" TO "reviewer";
        --> statement-breakpoint
        ALTER TABLE "posts" ALTER COLUMN "reviewer" DROP NOT NULL;
        --> statement-breakpoint
        UPDATE "posts" SET "reviewer" = NULL WHERE "reviewer__relation_to" <> 'authors';
        --> statement-breakpoint
        ALTER TABLE "posts" DROP COLUMN "reviewer__relation_to";
        --> statement-breakpoint
        ALTER TABLE "posts_links" ADD COLUMN "relation_to" varchar(255);
        --> statement-breakpoint
        -- Assumes existing references point to 'authors', the first entry in relationTo.
        UPDATE "posts_links" SET "relation_to" = 'authors';
        --> statement-breakpoint
        ALTER TABLE "posts_links" ALTER COLUMN "relation_to" SET NOT NULL;
        --> statement-breakpoint
        DELETE FROM "posts_editors" WHERE "relation_to" <> 'authors';
        --> statement-breakpoint
        ALTER TABLE "posts" ALTER COLUMN "tags" DROP DEFAULT;
        --> statement-breakpoint
        ALTER TABLE "posts" ALTER COLUMN "tags" SET DATA TYPE jsonb USING CASE WHEN "tags" IS NULL THEN NULL ELSE CASE WHEN "tags"::text = '' THEN '[]'::jsonb ELSE jsonb_build_array("tags"::text) END END;
        --> statement-breakpoint
        ALTER TABLE "posts" ALTER COLUMN "rating" DROP DEFAULT;
        --> statement-breakpoint
        ALTER TABLE "posts" ALTER COLUMN "rating" SET DATA TYPE double precision USING (CASE WHEN "rating" = '[]'::jsonb THEN NULL WHEN jsonb_typeof("rating") = 'array' AND jsonb_typeof("rating"->0) IN ('string', 'number') THEN "rating"->>0 ELSE "rating"#>>'{}' END)::double precision;
        --> statement-breakpoint
        ALTER TABLE "posts" ALTER COLUMN "rating" SET NOT NULL;
        --> statement-breakpoint
        ALTER TABLE "posts_editors" DROP COLUMN "relation_to";
        --> statement-breakpoint
        UPDATE "posts_versions" SET "snapshot" = jsonb_set("snapshot", ARRAY['tags'], CASE WHEN (("snapshot" #> ARRAY['tags']) #>> '{}') = '' THEN '[]'::jsonb ELSE jsonb_build_array((("snapshot" #> ARRAY['tags']) #>> '{}')) END) WHERE jsonb_typeof(("snapshot" #> ARRAY['tags'])) IN ('string', 'number');
        --> statement-breakpoint
        UPDATE "posts_versions" SET "snapshot" = jsonb_set("snapshot", ARRAY['rating'], CASE WHEN (("snapshot" #> ARRAY['rating'])->>0) ~ '^[-+]{0,1}[0-9]+([.][0-9]+){0,1}([eE][-+]{0,1}[0-9]+){0,1}$' THEN to_jsonb((("snapshot" #> ARRAY['rating'])->>0)::numeric) ELSE 'null'::jsonb END) WHERE jsonb_typeof(("snapshot" #> ARRAY['rating'])) = 'array';
        --> statement-breakpoint
        UPDATE "posts_versions" SET "snapshot" = jsonb_set("snapshot", ARRAY['owner'], jsonb_build_object('relationTo', 'authors', 'value', ("snapshot" #> ARRAY['owner']))) WHERE jsonb_typeof(("snapshot" #> ARRAY['owner'])) = 'number';
        --> statement-breakpoint
        UPDATE "posts_versions" SET "snapshot" = jsonb_set("snapshot", ARRAY['reviewer'], CASE WHEN ("snapshot" #> ARRAY['reviewer'])->>'relationTo' = 'authors' THEN COALESCE(("snapshot" #> ARRAY['reviewer'])->'value', 'null'::jsonb) ELSE 'null'::jsonb END) WHERE jsonb_typeof(("snapshot" #> ARRAY['reviewer'])->'relationTo') = 'string';
        --> statement-breakpoint
        UPDATE "posts_versions" SET "snapshot" = jsonb_set("snapshot", ARRAY['links'], (SELECT jsonb_agg(jsonb_build_object('relationTo', 'authors', 'value', j.val) ORDER BY j.ord) FROM jsonb_array_elements(("snapshot" #> ARRAY['links'])) WITH ORDINALITY AS j(val, ord))) WHERE jsonb_typeof(("snapshot" #> ARRAY['links'])) = 'array' AND jsonb_typeof(("snapshot" #> ARRAY['links'])->0) = 'number';
        --> statement-breakpoint
        UPDATE "posts_versions" SET "snapshot" = jsonb_set("snapshot", ARRAY['editors'], (SELECT COALESCE(jsonb_agg(j.val->'value' ORDER BY j.ord), '[]'::jsonb) FROM jsonb_array_elements(("snapshot" #> ARRAY['editors'])) WITH ORDINALITY AS j(val, ord) WHERE j.val->>'relationTo' = 'authors')) WHERE jsonb_typeof(("snapshot" #> ARRAY['editors'])) = 'array' AND jsonb_typeof(("snapshot" #> ARRAY['editors'])->0) = 'object';
        "
      `)
    expect(inspectFieldTransitions(transitions, 'postgresql')).toMatchInlineSnapshot(`
      [
        "Migration turns the list in "posts.rating" into a single value and keeps only the first entry. Other JSON content is kept as text. Rows that lose entries: SELECT COUNT(*) FROM "posts" WHERE "rating"->1 IS NOT NULL AND jsonb_typeof("rating"->0) IN ('string', 'number');",
        ""posts.rating" is required, so the migration fails if a list is empty. Rows to fix first: SELECT COUNT(*) FROM "posts" WHERE "rating"->0 IS NULL;",
        "Migration makes "posts.owner" polymorphic and assumes existing references point to "authors", the first entry in relationTo. If they pointed to another collection, edit the SQL before applying it.",
        "Migration keeps only references to "authors" in "posts.reviewer". Other references are cleared: SELECT COUNT(*) FROM "posts" WHERE "reviewer__relation_to" <> 'authors';",
        "Migration makes "posts_links" polymorphic and assumes existing references point to "authors", the first entry in relationTo. If they pointed to another collection, edit the SQL before applying it.",
        "Migration keeps only references to "authors" in "posts_editors". Rows that will be deleted: SELECT COUNT(*) FROM "posts_editors" WHERE "relation_to" <> 'authors';",
      ]
    `)
  })
})
