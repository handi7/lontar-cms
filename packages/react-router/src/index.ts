import { createLontar, type Config, type CreateLontarOptions } from '@lontar/core'

export type RouteHandlerOptions = CreateLontarOptions

/** Takes the arguments of a React Router `loader` or `action`, of which it needs the request. */
export type RouteHandler = (args: { request: Request }) => Promise<Response>

export interface RouteHandlers {
  /** Answers `GET` and `HEAD`. */
  loader: RouteHandler
  /** Answers every other method. */
  action: RouteHandler
}

/**
 * Serves the Lontar API from a resource route such as `route('api/*', 'routes/api.ts')`. Export
 * `loader` and `action` one by one: React Router's build rejects a destructured export.
 */
export function createRouteHandlers(
  config: Config,
  options: RouteHandlerOptions = {},
): RouteHandlers {
  const app = createLontar(config, options)
  const handler: RouteHandler = async ({ request }) => app.fetch(request)
  return { loader: handler, action: handler }
}
