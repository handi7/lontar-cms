import { index, layout, route, type RouteConfig } from '@react-router/dev/routes'

export default [
  route('api/*', 'routes/api.ts'),
  route('admin/*', 'routes/admin.tsx'),
  // The site has its own layout, so that its styles do not wrap the admin.
  layout('routes/site.tsx', [index('routes/home.tsx'), route('posts/:slug', 'routes/post.tsx')]),
] satisfies RouteConfig
