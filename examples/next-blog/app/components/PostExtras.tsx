import type { Post } from '@/lontar-types'

export interface PostTagsProps {
  tags: Post['tags']
}

export function PostTags({ tags }: PostTagsProps) {
  if (!tags || tags.length === 0) return null
  return (
    <ul
      data-testid="post-tags"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: '0.5rem',
        listStyle: 'none',
        margin: '2.5rem 0 0',
        padding: 0,
      }}
    >
      {tags.map((tag) => (
        <li
          key={tag}
          style={{
            fontSize: '0.8125rem',
            color: '#475569',
            backgroundColor: '#f1f5f9',
            padding: '0.25rem 0.625rem',
            borderRadius: '9999px',
          }}
        >
          #{tag}
        </li>
      ))}
    </ul>
  )
}

export interface PostEmbedProps {
  code: Post['embedCode']
  title: string
}

/**
 * Any signed-in author can write `embedCode`, so it never runs in the page itself. Without
 * `allow-same-origin` the frame has an opaque origin and cannot reach the visitor's session.
 */
export function PostEmbed({ code, title }: PostEmbedProps) {
  if (!code) return null
  return (
    <iframe
      data-testid="post-embed"
      title={`Embed for ${title}`}
      sandbox="allow-scripts"
      srcDoc={code}
      style={{
        boxSizing: 'border-box',
        width: '100%',
        height: '320px',
        marginTop: '2.5rem',
        border: '1px solid #e2e8f0',
        borderRadius: '12px',
        backgroundColor: '#ffffff',
      }}
    />
  )
}

export interface PostStructuredDataProps {
  data: Post['structuredData']
}

export function PostStructuredData({ data }: PostStructuredDataProps) {
  if (!data || typeof data !== 'object') return null
  // `<` is escaped so a value holding `</script>` cannot close the tag.
  const json = JSON.stringify(data).replace(/</g, '\\u003c')
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />
}
