import type { Hono } from 'hono'
import { accessDenied, checkAccess } from '../../access'
import type { LontarVariables } from '../../auth/types'
import type { Config } from '../../config/types'
import { toOpenApiDocument, type OpenApiDocumentOptions } from '../../openapi/document'
import type { OpenApiDocument } from '../../openapi/types'

/** `GET /_lontar/openapi.json`, for any signed-in user unless the config says otherwise. */
export function registerOpenApiRoute(
  router: Hono<{ Variables: LontarVariables }>,
  config: Config,
  options: OpenApiDocumentOptions,
): void {
  const openapi = config.openapi
  if (openapi === false) return

  // The config does not change while the app runs, so one document serves every request.
  let document: OpenApiDocument | undefined
  router.get('/_lontar/openapi.json', async (c) => {
    const user = c.get('user') ?? null
    const allowed = await checkAccess(openapi?.access, { user, req: c.req.raw })
    if (!allowed) return accessDenied(c, user)
    document ??= toOpenApiDocument(config, options)
    return c.json(document)
  })
}
