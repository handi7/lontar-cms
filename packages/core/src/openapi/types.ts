/** A JSON Schema 2020-12 object, as OpenAPI 3.1 uses it. */
export type JsonSchema = Record<string, unknown>

export interface OpenApiInfo {
  /** Default: `Lontar API`. */
  title?: string
  /** The version of your API, not of Lontar. Default: `1.0.0`. */
  version?: string
  description?: string
}

export interface OpenApiParameter {
  name: string
  in: 'query' | 'path'
  required?: boolean
  description?: string
  schema?: JsonSchema
  content?: Record<string, { schema: JsonSchema }>
}

export interface OpenApiResponse {
  description: string
  headers?: Record<string, { description?: string; schema: JsonSchema }>
  content?: Record<string, { schema: JsonSchema }>
}

export interface OpenApiReference {
  $ref: string
}

export interface OpenApiOperation {
  operationId: string
  summary: string
  description?: string
  tags: string[]
  security: Record<string, string[]>[]
  parameters?: (OpenApiParameter | OpenApiReference)[]
  requestBody?: { required: boolean; content: Record<string, { schema: JsonSchema }> }
  responses: Record<string, OpenApiResponse | OpenApiReference>
}

export type OpenApiMethod = 'get' | 'post' | 'put' | 'patch' | 'delete'
export type OpenApiPathItem = Partial<Record<OpenApiMethod, OpenApiOperation>>

export interface OpenApiDocument {
  openapi: '3.1.0'
  info: { title: string; version: string; description: string }
  servers: { url: string }[]
  tags: { name: string; description?: string }[]
  paths: Record<string, OpenApiPathItem>
  components: {
    schemas: Record<string, JsonSchema>
    responses: Record<string, OpenApiResponse>
    parameters: Record<string, OpenApiParameter>
    securitySchemes: Record<string, Record<string, unknown>>
  }
}

export const schemaRef = (name: string): JsonSchema => ({ $ref: `#/components/schemas/${name}` })
export const jsonContent = (schema: JsonSchema) => ({ 'application/json': { schema } })
