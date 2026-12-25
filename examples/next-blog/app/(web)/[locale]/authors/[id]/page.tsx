import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import config from '@/lontar.config'
import { getLontar } from '@lontar/core'
import type { Author, Locale } from '@/lontar-types'
import { PostCard } from '@/app/components/PostCard'

export const dynamic = 'force-dynamic'

function isValidLocale(loc: string): loc is Locale {
  return loc === 'en' || loc === 'id'
}

interface LocaleAuthorPageProps {
  params: Promise<{ locale: string; id: string }>
}

async function getAuthor(id: string, locale: Locale): Promise<Author | null> {
  const numericId = Number(id)
  if (!Number.isInteger(numericId) || numericId <= 0) return null
  const lontar = await getLontar(config)
  try {
    // Depth 1 fills the `posts` join, depth 2 the cover and categories each post card shows.
    return await lontar.findByID('authors', numericId, { depth: 2, overrideAccess: false, locale })
  } catch {
    return null
  }
}

export async function generateMetadata({ params }: LocaleAuthorPageProps): Promise<Metadata> {
  const { locale, id } = await params
  const author = isValidLocale(locale) ? await getAuthor(id, locale) : null
  if (!author) {
    return { title: 'Author Not Found' }
  }
  return {
    title: `${author.name} | Lontar Blog`,
    description: author.bio || `Articles by ${author.name}`,
  }
}

function AuthorLocation({ location }: { location: Author['location'] }) {
  if (!location) return null
  const [lng, lat] = location
  return (
    <a
      data-testid="author-location"
      href={`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=11/${lat}/${lng}`}
      rel="noopener noreferrer"
      style={{ color: '#2563eb', fontSize: '0.9375rem' }}
    >
      {lat.toFixed(4)}, {lng.toFixed(4)}
    </a>
  )
}

export default async function LocaleAuthorPage({ params }: LocaleAuthorPageProps) {
  const { locale, id } = await params
  const author = isValidLocale(locale) ? await getAuthor(id, locale) : null
  if (!author) {
    notFound()
  }

  const posts = author.posts?.docs ?? []
  const totalPosts = author.posts?.totalDocs ?? 0

  return (
    <main style={{ maxWidth: '1040px', margin: '0 auto', padding: '2.5rem 1.5rem' }}>
      <Link
        href={`/${locale}`}
        style={{ color: '#64748b', textDecoration: 'none', fontSize: '0.875rem' }}
      >
        &larr; Back to all articles
      </Link>

      <header style={{ margin: '2rem 0 3rem' }}>
        <h1
          data-testid="author-name"
          style={{
            fontSize: '2.5rem',
            fontWeight: 800,
            letterSpacing: '-0.025em',
            margin: '0 0 0.5rem',
            color: '#0f172a',
          }}
        >
          {author.name}
        </h1>
        {author.bio && (
          <p style={{ color: '#475569', margin: '0 0 0.75rem', maxWidth: '640px' }}>{author.bio}</p>
        )}
        <AuthorLocation location={author.location} />
        <p data-testid="author-post-count" style={{ color: '#64748b', margin: '0.75rem 0 0' }}>
          {totalPosts} {totalPosts === 1 ? 'article' : 'articles'}
        </p>
      </header>

      <div
        data-testid="author-posts"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
          gap: '2rem',
        }}
      >
        {posts.map((post) => (
          <PostCard key={post.id} post={post} locale={locale} />
        ))}
      </div>
    </main>
  )
}
