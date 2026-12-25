import type { Config } from '../config/types'
import type { Paths, SharedNames } from './operations'
import { jsonContent, schemaRef, type JsonSchema, type OpenApiOperation } from './types'

const string = { type: 'string' }
const timestamp = { type: 'string', format: 'date-time' }
const TAG = 'auth'

export function authSchemas(config: Config, names: SharedNames): Record<string, JsonSchema> {
  return {
    [names.user]: {
      type: 'object',
      properties: {
        id: string,
        name: string,
        email: string,
        emailVerified: { type: 'boolean' },
        image: { type: ['string', 'null'] },
        role: { type: 'string', enum: [...(config.auth?.roles ?? ['admin', 'editor'])] },
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      required: ['id', 'name', 'email', 'emailVerified', 'createdAt', 'updatedAt'],
      additionalProperties: true,
    },
    [names.session]: {
      type: 'object',
      properties: { id: string, userId: string, expiresAt: timestamp },
      required: ['id', 'userId', 'expiresAt'],
      additionalProperties: true,
    },
    [names.authError]: {
      type: 'object',
      description: 'The error format of the sign-in routes.',
      properties: { message: string, code: string },
      additionalProperties: true,
    },
  }
}

function operation(
  parts: Omit<OpenApiOperation, 'tags' | 'operationId'> & { id: string },
): OpenApiOperation {
  const { id, ...rest } = parts
  return { operationId: `auth_${id}`, tags: [TAG], ...rest }
}

/** The routes a client needs to sign in. The others serve the admin (ADR 0034 §2). */
export function authPaths(names: SharedNames): Paths {
  const authError = (description: string) => ({
    description,
    content: jsonContent(schemaRef(names.authError)),
  })
  const nullable = (name: string) => ({ anyOf: [schemaRef(name), { type: 'null' }] })
  const tooMany = { 429: { $ref: '#/components/responses/TooManyRequests' } }
  return {
    '/auth/sign-in/email': {
      post: operation({
        id: 'signIn',
        summary: 'Sign in with email and password',
        description: 'Sets the session cookie.',
        security: [{}],
        requestBody: {
          required: true,
          content: jsonContent({
            type: 'object',
            properties: {
              email: string,
              password: string,
              rememberMe: { type: 'boolean', default: true },
            },
            required: ['email', 'password'],
          }),
        },
        responses: {
          200: {
            description: 'Signed in.',
            content: jsonContent({
              type: 'object',
              properties: { token: string, user: schemaRef(names.user) },
              required: ['token', 'user'],
              additionalProperties: true,
            }),
          },
          400: authError('The request is not valid.'),
          401: authError('The email or password is wrong.'),
          403: authError('The user is disabled, or the email is not verified.'),
          ...tooMany,
        },
      }),
    },
    '/auth/sign-out': {
      post: operation({
        id: 'signOut',
        summary: 'Sign out',
        description: 'Ends the session and removes the cookie.',
        security: [{ session: [] }],
        responses: {
          200: {
            description: 'Signed out.',
            content: jsonContent({
              type: 'object',
              properties: { success: { type: 'boolean' } },
              required: ['success'],
            }),
          },
          ...tooMany,
        },
      }),
    },
    '/auth/get-session': {
      get: operation({
        id: 'getSession',
        summary: 'Get the session of the cookie',
        security: [{ session: [] }, {}],
        responses: {
          200: {
            description: 'The session, or `null`.',
            content: jsonContent({
              anyOf: [
                {
                  type: 'object',
                  properties: { session: schemaRef(names.session), user: schemaRef(names.user) },
                  required: ['session', 'user'],
                },
                { type: 'null' },
              ],
            }),
          },
          ...tooMany,
        },
      }),
    },
    '/_lontar/me': {
      get: operation({
        id: 'me',
        summary: 'Get the current user',
        description: 'Also works with an API key, for which `session` is `null`.',
        security: [{ session: [] }, { apiKey: [] }, {}],
        responses: {
          200: {
            description: 'The user, or `null` when not signed in.',
            content: jsonContent({
              type: 'object',
              properties: { user: nullable(names.user), session: nullable(names.session) },
              required: ['user', 'session'],
            }),
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          ...tooMany,
        },
      }),
    },
  }
}

export const SECURITY_SCHEMES = {
  session: {
    type: 'apiKey',
    in: 'cookie',
    name: 'better-auth.session_token',
    description:
      'Set by signing in. Over HTTPS the name of the cookie starts with `__Secure-`. A browser sends it by itself.',
  },
  apiKey: {
    type: 'apiKey',
    in: 'header',
    name: 'x-api-key',
    description:
      'A key from the Account page of the admin. `Authorization: Bearer <key>` works as well.',
  },
}
