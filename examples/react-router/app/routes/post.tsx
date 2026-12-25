import { getLontar } from '@lontar/core'
import { data, useLoaderData, type LoaderFunctionArgs } from 'react-router'
import config from '../../lontar.config'

export async function loader({ params }: LoaderFunctionArgs) {
  const lontar = await getLontar(config)
  const { docs } = await lontar.find('posts', {
    where: { slug: { equals: params.slug ?? '' } },
    depth: 1,
    limit: 1,
  })
  const post = docs[0]
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- how React Router answers 404
  if (!post) throw data('Post not found', { status: 404 })
  return { post }
}

export default function PostPage() {
  const { post } = useLoaderData<typeof loader>()
  // With `depth: 1` the upload is the document, unless the visitor may not read it.
  const cover = typeof post.cover === 'object' ? post.cover : null
  return (
    <article>
      <title>{post.title}</title>
      <h1>{post.title}</h1>
      {cover && <img src={cover.sizes?.card?.url ?? cover.url} alt={cover.alt} />}
      <p className="body">{post.body}</p>
    </article>
  )
}
