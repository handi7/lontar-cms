import { getLontar } from '@lontar/core'
import { Link, useLoaderData } from 'react-router'
import config from '../../lontar.config'

export function meta() {
  return [{ title: 'Lontar and React Router' }]
}

export async function loader() {
  const lontar = await getLontar(config)
  const { docs } = await lontar.find('posts', { sort: '-createdAt', limit: 20 })
  return { posts: docs.map(({ id, title, slug }) => ({ id, title, slug })) }
}

export default function Home() {
  const { posts } = useLoaderData<typeof loader>()
  if (posts.length === 0) {
    return (
      <p>
        No posts yet. Publish one in the <a href="/admin">admin</a>.
      </p>
    )
  }
  return (
    <ul>
      {posts.map((post) => (
        <li key={post.id}>
          <Link to={`/posts/${post.slug}`}>{post.title}</Link>
        </li>
      ))}
    </ul>
  )
}
