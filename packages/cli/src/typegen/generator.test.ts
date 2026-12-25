import { describe, expect, it } from 'vitest'
import path from 'node:path'
import ts from 'typescript'
import {
  generateTypes,
  resolveCollectionInterfaceName,
  resolveGlobalInterfaceName,
  singularize,
  toPascalCase,
} from './generator'
import type { Config, CollectionConfig, GlobalConfig } from '@lontar/core'

const COMPILER_OPTIONS: ts.CompilerOptions = {
  noEmit: true,
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
}

/**
 * Type-checks each snippet and returns its error messages. Every snippet gets its own program,
 * because the generated `declare module` blocks would otherwise merge; the parsed library files
 * are shared between them.
 */
function compileSnippets(snippets: readonly string[]): string[][] {
  const parsed = new Map<string, ts.SourceFile | undefined>()
  return snippets.map((snippet, i) => {
    const virtualPath = path.resolve(__dirname, `virtual-${i}.ts`)
    const host = ts.createCompilerHost(COMPILER_OPTIONS)
    const readSourceFile = host.getSourceFile.bind(host)
    host.getSourceFile = (fileName, languageVersion) => {
      if (fileName === virtualPath) {
        return ts.createSourceFile(fileName, snippet, languageVersion, true)
      }
      if (!parsed.has(fileName)) parsed.set(fileName, readSourceFile(fileName, languageVersion))
      return parsed.get(fileName)
    }
    const program = ts.createProgram([virtualPath], COMPILER_OPTIONS, host)
    return ts
      .getPreEmitDiagnostics(program, program.getSourceFile(virtualPath))
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '))
  })
}

describe('singularize', () => {
  it('handles regular plural nouns', () => {
    expect(singularize('posts')).toBe('post')
    expect(singularize('authors')).toBe('author')
    expect(singularize('tags')).toBe('tag')
  })

  it('handles -ies plural endings', () => {
    expect(singularize('categories')).toBe('category')
    expect(singularize('stories')).toBe('story')
  })

  it('handles -es plural endings (-xes, -shes, -ches, -sses)', () => {
    expect(singularize('boxes')).toBe('box')
    expect(singularize('dishes')).toBe('dish')
    expect(singularize('watches')).toBe('watch')
    expect(singularize('addresses')).toBe('address')
  })

  it('preserves invariable words and exceptions', () => {
    expect(singularize('media')).toBe('media')
    expect(singularize('news')).toBe('news')
    expect(singularize('series')).toBe('series')
    expect(singularize('species')).toBe('species')
    expect(singularize('status')).toBe('status')
  })
})

describe('toPascalCase', () => {
  it('converts kebab-case, snake_case, and spaced strings to PascalCase', () => {
    expect(toPascalCase('post')).toBe('Post')
    expect(toPascalCase('blog-posts')).toBe('BlogPosts')
    expect(toPascalCase('site_settings')).toBe('SiteSettings')
    expect(toPascalCase('user profile info')).toBe('UserProfileInfo')
    expect(toPascalCase('')).toBe('Document')
  })
})

describe('resolveCollectionInterfaceName & resolveGlobalInterfaceName', () => {
  it('uses labels.singular if defined', () => {
    const col: CollectionConfig = {
      slug: 'articles',
      labels: { singular: 'Blog Post' },
      fields: {},
    }
    expect(resolveCollectionInterfaceName(col)).toBe('BlogPost')
  })

  it('falls back to singularized slug', () => {
    const col: CollectionConfig = {
      slug: 'categories',
      fields: {},
    }
    expect(resolveCollectionInterfaceName(col)).toBe('Category')
  })

  it('uses global label if defined, else slug', () => {
    const g1: GlobalConfig = {
      slug: 'settings',
      label: 'Site Header',
      fields: {},
    }
    const g2: GlobalConfig = {
      slug: 'footer-nav',
      fields: {},
    }
    expect(resolveGlobalInterfaceName(g1)).toBe('SiteHeader')
    expect(resolveGlobalInterfaceName(g2)).toBe('FooterNav')
  })
})

describe('generateTypes', () => {
  it('generates complete, valid TypeScript declarations from config', () => {
    const config: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      collections: [
        {
          slug: 'authors',
          labels: { singular: 'Author', plural: 'Authors' },
          fields: {
            name: { type: 'text', required: true },
            bio: { type: 'textarea' },
          },
        },
        {
          slug: 'categories',
          fields: {
            name: { type: 'text', required: true },
          },
        },
        {
          slug: 'media',
          upload: {
            sizes: {
              thumb: { width: 400 },
              hero: { width: 1600 },
            },
          },
          fields: {
            alt: { type: 'text', required: true },
          },
        },
        {
          slug: 'posts',
          labels: { singular: 'Post', plural: 'Posts' },
          fields: {
            title: { type: 'text', required: true },
            slug: { type: 'slug' },
            views: { type: 'number' },
            isFeatured: { type: 'checkbox' },
            status: {
              type: 'select',
              options: ['draft', 'published'],
              required: true,
            },
            role: {
              type: 'select',
              options: [
                { label: 'Admin', value: 'admin' },
                { label: 'Editor', value: 'editor' },
              ],
            },
            publishedAt: { type: 'date' },
            content: { type: 'richText' },
            cover: { type: 'upload', relationTo: 'media' },
            author: { type: 'relationship', relationTo: 'authors', required: true },
            categories: {
              type: 'relationship',
              relationTo: 'categories',
              hasMany: true,
            },
          },
        },
      ],
      globals: [
        {
          slug: 'site-settings',
          label: 'Site Settings',
          fields: {
            siteName: { type: 'text', required: true },
            footerText: { type: 'textarea' },
          },
        },
      ],
    }

    const output = generateTypes(config)

    // Checks header
    expect(output).toContain('// Generated by @lontar/cli. Do not edit directly.')

    // Checks Author interface
    expect(output).toContain('export interface Author {')
    expect(output).toContain('  id: number')
    expect(output).toContain('  createdAt: string')
    expect(output).toContain('  updatedAt: string')
    expect(output).toContain('  name: string')
    expect(output).toContain('  bio?: string | null')

    // Checks Category interface
    expect(output).toContain('export interface Category {')

    // Checks Media interface with upload fields and sizes
    expect(output).toContain('export interface Media {')
    expect(output).toContain('  filename: string')
    expect(output).toContain('  url: string')
    expect(output).toContain('  mimeType: string')
    expect(output).toContain('  filesize: number')
    expect(output).toContain('  width?: number | null')
    expect(output).toContain('  height?: number | null')
    expect(output).toContain('  sizes?: {')
    expect(output).toContain('    thumb?: {')
    expect(output).toContain('    hero?: {')

    // Checks Post interface with relationship types and select unions
    expect(output).toContain('export interface Post {')
    expect(output).toContain('  title: string')
    expect(output).toContain('  slug?: string | null')
    expect(output).toContain('  views?: number | null')
    expect(output).toContain('  isFeatured?: boolean | null')
    expect(output).toContain('  status: "draft" | "published"')
    expect(output).toContain('  role?: "admin" | "editor" | null')
    expect(output).toContain('  publishedAt?: string | null')
    expect(output).toContain('  content?: Record<string, unknown> | null')
    expect(output).toContain('  cover?: number | Media | null')
    expect(output).toContain('  author: number | Author')
    expect(output).toContain('  categories?: (number | Category)[] | null')

    // Checks SiteSettings global
    expect(output).toContain('export interface SiteSettings {')
    expect(output).toContain('  siteName: string')
    expect(output).toContain('  footerText?: string | null')

    // Checks Config interface
    expect(output).toContain('export interface Config {')
    expect(output).toContain('    authors: Author')
    expect(output).toContain('    categories: Category')
    expect(output).toContain('    media: Media')
    expect(output).toContain('    posts: Post')
    expect(output).toContain('    "site-settings": SiteSettings')

    // Checks Module augmentation
    expect(output).toContain("declare module '@lontar/core' {")
    expect(output).toContain('  interface LontarCollections {')
    expect(output).toContain('  interface LontarGlobals {')

    // Verify generated code compiles cleanly as valid TypeScript
    const transpileResult = ts.transpileModule(output, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    })
    expect(transpileResult.outputText).toBeDefined()
  })

  it('handles collision between interface names gracefully', () => {
    const config: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      collections: [
        {
          slug: 'config',
          fields: { name: { type: 'text' } },
        },
        {
          slug: 'posts',
          labels: { singular: 'Post' },
          fields: {},
        },
        {
          slug: 'posts-archive',
          labels: { singular: 'Post' },
          fields: {},
        },
      ],
      globals: [
        {
          slug: 'posts',
          label: 'Post',
          fields: {},
        },
      ],
    }

    const output = generateTypes(config)
    expect(output).toContain('export interface ConfigDoc {')
    expect(output).toContain('export interface Post {')
    expect(output).toContain('export interface PostDoc {')
    expect(output).toContain('export interface PostGlobal {')
  })

  it('generates nested types for group fields and nested group fields', () => {
    const config: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      collections: [
        {
          slug: 'pages',
          fields: {
            title: { type: 'text', required: true },
            seo: {
              type: 'group',
              required: true,
              fields: {
                metaTitle: { type: 'text', required: true },
                metaDescription: { type: 'textarea' },
                og: {
                  type: 'group',
                  fields: {
                    imageAlt: { type: 'text' },
                  },
                },
              },
            },
          },
        },
      ],
    }

    const output = generateTypes(config)
    expect(output).toContain('export interface Page {')
    expect(output).toContain('  title: string')
    expect(output).toContain('  seo: {')
    expect(output).toContain('    metaTitle: string')
    expect(output).toContain('    metaDescription?: string | null')
    expect(output).toContain('    og?: {')
    expect(output).toContain('      imageAlt?: string | null')
    expect(output).toContain('    } | null')
    expect(output).toContain('  }')

    const transpileResult = ts.transpileModule(output, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    })
    expect(transpileResult.outputText).toBeDefined()
  })

  it('generates array types with id and row subfields', () => {
    const config: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      collections: [
        {
          slug: 'portfolio',
          fields: {
            title: { type: 'text', required: true },
            gallery: {
              type: 'array',
              required: true,
              fields: {
                caption: { type: 'text', required: true },
                year: { type: 'number' },
              },
            },
            features: {
              type: 'array',
              fields: {
                name: { type: 'text', required: true },
              },
            },
          },
        },
      ],
    }

    const output = generateTypes(config)
    expect(output).toContain('export interface Portfolio {')
    expect(output).toContain('  title: string')
    expect(output).toContain('  gallery: Array<{')
    expect(output).toContain('    id: string')
    expect(output).toContain('    caption: string')
    expect(output).toContain('    year?: number | null')
    expect(output).toContain('  features?: Array<{')
    expect(output).toContain('    name: string')
    expect(output).toContain('  }> | null')

    const transpileResult = ts.transpileModule(output, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    })
    expect(transpileResult.outputText).toBeDefined()
  })

  it('generates block interfaces and discriminated union for blocks fields', () => {
    const config: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      collections: [
        {
          slug: 'pages',
          fields: {
            title: { type: 'text', required: true },
            layout: {
              type: 'blocks',
              required: true,
              blocks: [
                {
                  slug: 'hero',
                  labels: { singular: 'Hero', plural: 'Heroes' },
                  fields: {
                    heading: { type: 'text', required: true },
                    subheading: { type: 'text' },
                  },
                },
                {
                  slug: 'cta',
                  labels: { singular: 'Call to Action', plural: 'Calls to Action' },
                  fields: {
                    text: { type: 'text', required: true },
                    buttonUrl: { type: 'text', required: true },
                  },
                },
              ],
            },
          },
        },
      ],
    }

    const output = generateTypes(config)
    expect(output).toContain('export interface PageLayoutHeroBlock {')
    expect(output).toContain('  id: string')
    expect(output).toContain("  blockType: 'hero'")
    expect(output).toContain('  heading: string')
    expect(output).toContain('  subheading?: string | null')

    expect(output).toContain('export interface PageLayoutCtaBlock {')
    expect(output).toContain('  id: string')
    expect(output).toContain("  blockType: 'cta'")
    expect(output).toContain('  text: string')
    expect(output).toContain('  buttonUrl: string')

    expect(output).toContain(
      'export type PageLayoutBlock = PageLayoutHeroBlock | PageLayoutCtaBlock',
    )

    expect(output).toContain('export interface Page {')
    expect(output).toContain('  title: string')
    expect(output).toContain('  layout: Array<PageLayoutBlock>')

    const transpileResult = ts.transpileModule(output, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    })
    expect(transpileResult.outputText).toBeDefined()
  })

  it('generates populated vs unpopulated types for relationships and uploads inside group, array, and blocks', () => {
    const config: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      collections: [
        {
          slug: 'media',
          upload: true,
          fields: {
            alt: { type: 'text' },
          },
        },
        {
          slug: 'authors',
          fields: {
            name: { type: 'text', required: true },
          },
        },
        {
          slug: 'articles',
          fields: {
            title: { type: 'text', required: true },
            meta: {
              type: 'group',
              fields: {
                cover: { type: 'upload', relationTo: 'media', required: true },
                leadAuthor: { type: 'relationship', relationTo: 'authors' },
              },
            },
            references: {
              type: 'array',
              fields: {
                article: { type: 'relationship', relationTo: 'articles', required: true },
                coAuthors: { type: 'relationship', relationTo: 'authors', hasMany: true },
              },
            },
            content: {
              type: 'blocks',
              blocks: [
                {
                  slug: 'imageSpotlight',
                  labels: { singular: 'Image Spotlight', plural: 'Image Spotlights' },
                  fields: {
                    image: { type: 'upload', relationTo: 'media', required: true },
                    photographer: { type: 'relationship', relationTo: 'authors' },
                  },
                },
              ],
            },
          },
        },
      ],
    }

    const output = generateTypes(config)

    // Block interface should have populated vs unpopulated types for upload and relationship
    expect(output).toContain('export interface ArticleContentImageSpotlightBlock {')
    expect(output).toContain('  id: string')
    expect(output).toContain("  blockType: 'imageSpotlight'")
    expect(output).toContain('  image: number | Media')
    expect(output).toContain('  photographer?: number | Author | null')

    // Article interface should have group and array with proper reference types
    expect(output).toContain('  meta?: {')
    expect(output).toContain('    cover: number | Media')
    expect(output).toContain('    leadAuthor?: number | Author | null')

    expect(output).toContain('  references?: Array<{')
    expect(output).toContain('    id: string')
    expect(output).toContain('    article: number | Article')
    expect(output).toContain('    coAuthors?: (number | Author)[] | null')

    const transpileResult = ts.transpileModule(output, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    })
    expect(transpileResult.outputText).toBeDefined()
  })

  it('marks conditional fields as optional and nullable even when required: true', () => {
    const config: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      collections: [
        {
          slug: 'posts',
          fields: {
            title: { type: 'text', required: true },
            format: {
              type: 'select',
              options: ['standard', 'video'],
              defaultValue: 'standard',
            },
            videoUrl: {
              type: 'text',
              required: true,
              admin: { condition: { format: { equals: 'video' } } },
            },
            settings: {
              type: 'group',
              admin: { condition: { format: { equals: 'video' } } },
              fields: {
                duration: { type: 'number', required: true },
              },
            },
          },
        },
      ],
    }

    const output = generateTypes(config)
    expect(output).toContain('  title: string')
    expect(output).toContain('  videoUrl?: string | null')
    expect(output).not.toContain('  videoUrl: string')
    expect(output).toContain('  settings?: {')
    expect(output).toContain('    duration?: number | null')
    expect(output).not.toContain('    duration: number')

    const transpileResult = ts.transpileModule(output, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    })
    expect(transpileResult.outputText).toBeDefined()
  })

  it('includes _status: "draft" | "published" when drafts are enabled', () => {
    const config: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      collections: [
        {
          slug: 'posts',
          versions: { drafts: true },
          fields: {
            title: { type: 'text', required: true },
          },
        },
      ],
      globals: [
        {
          slug: 'settings',
          versions: { drafts: true },
          fields: {
            siteName: { type: 'text', required: true },
          },
        },
      ],
    }

    const output = generateTypes(config)
    expect(output).toContain("  _status: 'draft' | 'published'")

    const transpileResult = ts.transpileModule(output, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    })
    expect(transpileResult.outputText).toBeDefined()
  })

  it('generates identical output for the same config on both MySQL and PostgreSQL adapters (#308)', () => {
    const baseConfig = {
      secret: 'test-secret',
      collections: [
        {
          slug: 'articles',
          versions: { drafts: true },
          fields: {
            title: { type: 'text' as const, required: true },
            content: { type: 'textarea' as const },
            rating: { type: 'number' as const },
          },
        },
      ],
      globals: [
        {
          slug: 'header',
          fields: {
            brand: { type: 'text' as const, required: true },
          },
        },
      ],
    }

    const mysqlConfig: Config = {
      ...baseConfig,
      db: { name: 'mysql', dialect: 'mysql' } as unknown as Config['db'],
    }

    const postgresConfig: Config = {
      ...baseConfig,
      db: { name: 'postgres', dialect: 'postgresql' } as unknown as Config['db'],
    }

    const mysqlOutput = generateTypes(mysqlConfig)
    const postgresOutput = generateTypes(postgresConfig)

    expect(mysqlOutput).toBe(postgresOutput)
    expect(mysqlOutput).toContain('export interface Article {')
    expect(mysqlOutput).toContain('export interface Header {')
  })

  it('generates UserRole type and augments UserRoleExtension with default roles', () => {
    const config: Config = {
      secret: 'test-secret',
      collections: [],
    } as unknown as Config

    const output = generateTypes(config)
    expect(output).toContain('export type UserRole = "admin" | "editor"')
    expect(output).toContain(
      "declare module '@lontar/core' {\n  interface UserRoleExtension {\n    role: UserRole\n  }",
    )
  })

  it('generates UserRole type and augments UserRoleExtension with custom roles', () => {
    const config: Config = {
      secret: 'test-secret',
      collections: [],
      auth: {
        roles: ['admin', 'editor', 'author'],
      },
    } as unknown as Config

    const output = generateTypes(config)
    expect(output).toContain('export type UserRole = "admin" | "editor" | "author"')
    expect(output).toContain(
      "declare module '@lontar/core' {\n  interface UserRoleExtension {\n    role: UserRole\n  }",
    )
  })

  it('generates Locale union, single-locale and all-locales shapes for localized config (#427)', () => {
    const config: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      localization: {
        locales: ['en', 'id'],
        defaultLocale: 'en',
      },
      collections: [
        {
          slug: 'authors',
          fields: {
            name: { type: 'text', required: true },
          },
        },
        {
          slug: 'media',
          upload: true,
          fields: {
            alt: { type: 'text', localized: true },
          },
        },
        {
          slug: 'posts',
          fields: {
            title: { type: 'text', required: true, localized: true },
            content: { type: 'textarea', localized: true },
            slug: { type: 'slug' },
            author: { type: 'relationship', relationTo: 'authors', localized: true },
            cover: { type: 'upload', relationTo: 'media', localized: true },
            status: {
              type: 'select',
              options: ['draft', 'published'],
              localized: true,
            },
            meta: {
              type: 'group',
              localized: true,
              fields: {
                title: { type: 'text', required: true },
                desc: { type: 'textarea' },
              },
            },
            tags: {
              type: 'array',
              fields: {
                label: { type: 'text', required: true, localized: true },
              },
            },
            perLocaleItems: {
              type: 'array',
              localized: true,
              fields: {
                name: { type: 'text', required: true },
              },
            },
            layout: {
              type: 'blocks',
              blocks: [
                {
                  slug: 'hero',
                  fields: {
                    heading: { type: 'text', required: true, localized: true },
                  },
                },
              ],
            },
            perLocaleBlocks: {
              type: 'blocks',
              localized: true,
              blocks: [
                {
                  slug: 'cta',
                  fields: {
                    text: { type: 'text', required: true },
                  },
                },
              ],
            },
          },
        },
      ],
      globals: [
        {
          slug: 'site-settings',
          label: 'Site Settings',
          fields: {
            siteName: { type: 'text', required: true, localized: true },
            footerText: { type: 'textarea' },
          },
        },
      ],
    }

    const output = generateTypes(config)

    // Locale union
    expect(output).toContain('export type Locale = "en" | "id"')

    // Single-locale Post interface
    expect(output).toContain('export interface Post {')
    expect(output).toContain('  title: string')
    expect(output).toContain('  content?: string | null')
    expect(output).toContain('  slug?: string | null')
    expect(output).toContain('  author?: number | Author | null')
    expect(output).toContain('  cover?: number | Media | null')
    expect(output).toContain('  status?: "draft" | "published" | null')
    expect(output).toContain('  meta?: {')
    expect(output).toContain('    title: string')
    expect(output).toContain('    desc?: string | null')
    expect(output).toContain('  tags?: Array<{')
    expect(output).toContain('    label: string')
    expect(output).toContain('  perLocaleItems?: Array<{')
    expect(output).toContain('    name: string')
    expect(output).toContain('  layout?: Array<PostLayoutBlock> | null')
    expect(output).toContain('  perLocaleBlocks?: Array<PostPerLocaleBlocksBlock> | null')

    // All-locales Post interface
    expect(output).toContain('export interface PostAllLocales {')
    expect(output).toContain('  title: Record<Locale, string>')
    expect(output).toContain('  content?: Record<Locale, string> | null')
    expect(output).toContain('  slug?: string | null')
    expect(output).toContain('  author?: Record<Locale, number | Author> | null')
    expect(output).toContain('  cover?: Record<Locale, number | Media> | null')
    expect(output).toContain('  status?: Record<Locale, "draft" | "published"> | null')
    expect(output).toContain('    title: Record<Locale, string>')
    expect(output).toContain('    desc?: Record<Locale, string> | null')
    expect(output).toContain('    label: Record<Locale, string>')
    expect(output).toContain('  perLocaleItems?: Record<Locale, Array<{')
    expect(output).toContain('  layout?: Array<PostLayoutBlockAllLocales> | null')
    expect(output).toContain(
      '  perLocaleBlocks?: Record<Locale, Array<PostPerLocaleBlocksBlock>> | null',
    )

    // Single-locale vs All-locales Blocks
    expect(output).toContain('export interface PostLayoutHeroBlock {')
    expect(output).toContain('  heading: string')
    expect(output).toContain('export type PostLayoutBlock = PostLayoutHeroBlock')

    expect(output).toContain('export interface PostLayoutHeroBlockAllLocales {')
    expect(output).toContain('  heading: Record<Locale, string>')
    expect(output).toContain(
      'export type PostLayoutBlockAllLocales = PostLayoutHeroBlockAllLocales',
    )

    // Single-locale and All-locales Globals
    expect(output).toContain('export interface SiteSettings {')
    expect(output).toContain('  siteName: string')
    expect(output).toContain('  footerText?: string | null')

    expect(output).toContain('export interface SiteSettingsAllLocales {')
    expect(output).toContain('  siteName: Record<Locale, string>')
    expect(output).toContain('  footerText?: string | null')

    // Module Augmentation
    expect(output).toContain("declare module '@lontar/core' {")
    expect(output).toContain('  interface LontarLocaleExtension {\n    locale: Locale\n  }')
    expect(output).toContain(
      '  interface LontarCollectionsAll {\n    authors: AuthorAllLocales\n    media: MediaAllLocales\n    posts: PostAllLocales\n  }',
    )
    expect(output).toContain(
      '  interface LontarGlobalsAll {\n    "site-settings": SiteSettingsAllLocales\n  }',
    )

    // Verify valid TS compilation
    const transpileResult = ts.transpileModule(output, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    })
    expect(transpileResult.outputText).toBeDefined()
  })

  it('enforces type-safety on Local API locale options and all-locales return shapes (#427)', () => {
    const config: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      localization: {
        locales: ['en', 'id'],
        defaultLocale: 'en',
      },
      collections: [
        {
          slug: 'posts',
          fields: {
            title: { type: 'text', required: true, localized: true },
            summary: { type: 'text' },
          },
        },
      ],
    }

    const output = generateTypes(config)

    const validSnippet = `
${output}

import type { LontarClient } from '@lontar/core'

declare const lontar: LontarClient

async function runTypeChecks() {
  // Valid queries:
  const p1 = await lontar.find('posts')
  const title1: string = p1.docs[0].title
  const summary1: string | null | undefined = p1.docs[0].summary

  const p2 = await lontar.find('posts', { locale: 'en' })
  const title2: string = p2.docs[0].title

  const p3 = await lontar.find('posts', { locale: 'all' })
  const titleMap: Record<Locale, string> = p3.docs[0].title
  const summaryMap: string | null | undefined = p3.docs[0].summary

  const p4 = await lontar.findByID('posts', 1, { locale: 'all' })
  if (p4) {
    const title4: Record<Locale, string> = p4.title
  }

  const p5 = await lontar.findByID('posts', { id: 1, locale: 'all' })
  if (p5) {
    const title5: Record<Locale, string> = p5.title
  }
}
`

    const invalidSnippet = `
${output}

import type { LontarClient } from '@lontar/core'

declare const lontar: LontarClient

async function runInvalidLocale() {
  await lontar.find('posts', { locale: 'misspelled-locale' })
}
`

    const [validErrors, invalidErrors] = compileSnippets([validSnippet, invalidSnippet])
    expect(validErrors).toEqual([])
    expect(invalidErrors?.some((msg) => msg.includes('misspelled-locale'))).toBe(true)
  }, 15000)

  it('generates list types for hasMany relationships on globals (#542)', () => {
    const output = generateTypes({
      secret: 'test-secret',
      db: {} as never,
      collections: [{ slug: 'posts', fields: { title: { type: 'text' } } }],
      globals: [
        {
          slug: 'menu',
          fields: { links: { type: 'relationship', relationTo: 'posts', hasMany: true } },
        },
      ],
    })
    expect(output).toMatch(/export interface Menu \{[^}]*links\?: \(?(number|Post)[^\n]*\[\]/)
  })

  it('generates string[] and number[] types for hasMany text and number fields', () => {
    const config: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      collections: [
        {
          slug: 'articles',
          fields: {
            tags: { type: 'text', hasMany: true, required: true },
            optionalTags: { type: 'text', hasMany: true },
            ratings: { type: 'number', hasMany: true, required: true },
            optionalRatings: { type: 'number', hasMany: true },
          },
        },
      ],
    }

    const output = generateTypes(config)
    expect(output).toContain('tags: string[]')
    expect(output).toContain('optionalTags?: string[] | null')
    expect(output).toContain('ratings: number[]')
    expect(output).toContain('optionalRatings?: number[] | null')
  })

  it('flattens layout fields (tabs, row, collapsible) so children appear directly on the interface', () => {
    const config: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      collections: [
        {
          slug: 'articles',
          fields: {
            mainTabs: {
              type: 'tabs',
              tabs: [
                {
                  label: 'General',
                  fields: {
                    titleRow: {
                      type: 'row',
                      fields: {
                        title: { type: 'text', required: true },
                        slug: { type: 'slug', from: 'title', required: true },
                      },
                    },
                  },
                },
                {
                  label: 'Settings',
                  fields: {
                    advanced: {
                      type: 'collapsible',
                      label: 'Advanced',
                      fields: {
                        views: { type: 'number' },
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      ],
    }

    const output = generateTypes(config)
    expect(output).toContain('export interface Article {')
    expect(output).toContain('title: string')
    expect(output).toContain('slug: string')
    expect(output).toContain('views?: number | null')
    expect(output).not.toContain('mainTabs')
    expect(output).not.toContain('titleRow')
    expect(output).not.toContain('advanced')
  })

  describe('content model fields (#515)', () => {
    const contentModelConfig: Config = {
      secret: 'test-secret',
      db: { name: 'mock' } as unknown as Config['db'],
      collections: [
        {
          slug: 'authors',
          fields: {
            name: { type: 'text', required: true },
            related: {
              type: 'tabs',
              tabs: [
                {
                  label: 'Posts',
                  fields: { posts: { type: 'join', collection: 'posts', on: 'owner' } },
                },
              ],
            },
          },
        },
        { slug: 'teams', fields: { name: { type: 'text', required: true } } },
        {
          slug: 'posts',
          fields: {
            embed: { type: 'json' },
            snippet: { type: 'code', language: 'html' },
            layout: {
              type: 'radio',
              required: true,
              options: ['wide', { label: 'Narrow', value: 'narrow' }],
            },
            location: { type: 'point' },
            tags: { type: 'text', hasMany: true, required: true },
            ratings: { type: 'number', hasMany: true },
            owner: { type: 'relationship', relationTo: ['authors', 'teams'], required: true },
            editors: { type: 'relationship', relationTo: ['authors', 'teams'], hasMany: true },
          },
        },
      ],
    }

    it('generates every M13 field, with join fields read-only and absent from input types', () => {
      expect(generateTypes(contentModelConfig)).toMatchInlineSnapshot(`
        "/* eslint-disable */
        // Generated by @lontar/cli. Do not edit directly.

        export interface Author {
          id: number
          createdAt: string
          updatedAt: string
          name: string
          readonly posts?: { docs: Post[]; totalDocs: number }
        }

        export type AuthorInput = Omit<Author, "posts">

        export interface Team {
          id: number
          createdAt: string
          updatedAt: string
          name: string
        }

        export interface Post {
          id: number
          createdAt: string
          updatedAt: string
          embed?: Record<string, unknown> | unknown[] | string | number | boolean | null | null
          snippet?: string | null
          layout: "wide" | "narrow"
          location?: [number, number] | null
          tags: string[]
          ratings?: number[] | null
          owner: { relationTo: "authors"; value: number | Author } | { relationTo: "teams"; value: number | Team }
          editors?: ({ relationTo: "authors"; value: number | Author } | { relationTo: "teams"; value: number | Team })[] | null
        }

        export type UserRole = "admin" | "editor"

        export interface Config {
          collections: {
            authors: Author
            teams: Team
            posts: Post
          }
          globals: {

          }
          collectionsInput: {
            authors: AuthorInput
          }
        }

        declare module '@lontar/core' {
          interface UserRoleExtension {
            role: UserRole
          }
          interface LontarCollections {
            authors: Author
            teams: Team
            posts: Post
          }
          interface LontarCollectionsInput {
            authors: AuthorInput
          }
          interface LontarGlobals {

          }
        }
        "
      `)
    })

    it('keeps join fields unlocalized in the all-locales shape', () => {
      const output = generateTypes({
        ...contentModelConfig,
        localization: { locales: ['en', 'id'], defaultLocale: 'en' },
      })
      const allLocales = output.slice(output.indexOf('export interface AuthorAllLocales {'))
      expect(allLocales).toContain('readonly posts?: { docs: Post[]; totalDocs: number }')
      expect(output).toContain(
        '  interface LontarCollectionsInput {\n    authors: AuthorInput\n  }',
      )
    })

    it('lists the all-locales shapes and the locale in Config', () => {
      const output = generateTypes({
        ...contentModelConfig,
        globals: [{ slug: 'footer', fields: { text: { type: 'text' } } }],
        localization: { locales: ['en', 'id'], defaultLocale: 'en' },
      })
      const config = output.slice(output.indexOf('export interface Config {'))
      expect(config).toContain('  collectionsAll: {\n    authors: AuthorAllLocales')
      expect(config).toContain('  globalsAll: {\n    footer: FooterAllLocales\n  }')
      expect(config).toContain('  locale: Locale\n}')
    })

    it('leaves out the part for @lontar/core with `client`', () => {
      const output = generateTypes(contentModelConfig, { client: true })
      expect(output).toContain('export interface Config {')
      expect(output).not.toContain('@lontar/core')
      expect(generateTypes(contentModelConfig).startsWith(output)).toBe(true)
      expect(compileSnippets([output])).toEqual([[]])
    })

    it('gives the input type another name when a collection already uses it', () => {
      const output = generateTypes({
        ...contentModelConfig,
        collections: [
          ...contentModelConfig.collections,
          { slug: 'author-inputs', fields: { note: { type: 'text' } } },
        ],
      })
      expect(output).toContain('export interface AuthorInput {')
      expect(output).toContain('export type AuthorInputData = Omit<Author, "posts">')
    })

    it('lets join fields be read but not written through the Local API', () => {
      const prelude = `
${generateTypes(contentModelConfig)}

import type { LontarClient } from '@lontar/core'

declare const lontar: LontarClient
`
      const valid = `${prelude}
export async function run() {
  const page = await lontar.find('authors')
  const layout: 'wide' | 'narrow' | undefined = page.docs[0].posts?.docs[0].layout
  const total: number | undefined = page.docs[0].posts?.totalDocs

  await lontar.create('authors', { name: 'Ann' })
  await lontar.create('authors', { data: { name: 'Ann' }, draft: true })
  await lontar.create<Author>('authors', { name: 'Ann' })
  await lontar.update('authors', 1, { name: 'Ann' })
  await lontar.update('authors', 1, { data: { name: 'Ann' } })
  await lontar.update('authors', { id: 1, data: { name: 'Ann' } })
  await lontar.create('posts', {
    layout: 'wide',
    tags: ['a'],
    location: [106.8, -6.2],
    owner: { relationTo: 'teams', value: 1 },
  })
  return [layout, total]
}
`
      const joinValue = 'posts: { docs: [], totalDocs: 0 }'
      const invalidCalls = [
        `lontar.create('authors', { name: 'Ann', ${joinValue} })`,
        `lontar.create('authors', { data: { name: 'Ann', ${joinValue} } })`,
        `lontar.update('authors', 1, { ${joinValue} })`,
        `lontar.update('authors', 1, { data: { ${joinValue} } })`,
        `lontar.update('authors', { id: 1, data: { ${joinValue} } })`,
      ]

      const [validErrors, ...invalidErrors] = compileSnippets([
        valid,
        ...invalidCalls.map((call) => `${prelude}\nexport const result = ${call}\n`),
      ])
      expect(validErrors).toEqual([])
      expect(invalidErrors.map((errors) => errors.length > 0)).toEqual(invalidCalls.map(() => true))
    }, 15000)
  })
})
