import Link from 'next/link'
import type { SiteSettings } from '@/lontar-types'

export interface FeaturedBannerProps {
  featured: SiteSettings['featured']
  locale: string
}

/** The link for a populated reference, or null while the document is missing or unpublished. */
function getFeaturedLink(
  featured: SiteSettings['featured'],
  locale: string,
): { href: string; title: string } | null {
  if (!featured || typeof featured.value !== 'object' || featured.value === null) return null
  const doc = featured.value
  if (doc._status !== 'published') return null
  const path = featured.relationTo === 'posts' ? `/${locale}/posts` : `/${locale}`
  return { href: `${path}/${doc.slug || doc.id}`, title: doc.title }
}

export function FeaturedBanner({ featured, locale }: FeaturedBannerProps) {
  const link = getFeaturedLink(featured, locale)
  if (!link) return null
  return (
    <aside
      data-testid="featured-banner"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        gap: '0.75rem',
        marginBottom: '2.5rem',
        padding: '1.25rem 1.5rem',
        borderRadius: '12px',
        backgroundColor: '#ffffff',
        border: '1px solid #e2e8f0',
      }}
    >
      <span style={{ color: '#64748b', fontSize: '0.875rem' }}>
        {locale === 'id' ? 'Pilihan' : 'Featured'}
      </span>
      <Link href={link.href} style={{ color: '#0f172a', fontSize: '1.125rem', fontWeight: 700 }}>
        {link.title}
      </Link>
    </aside>
  )
}
