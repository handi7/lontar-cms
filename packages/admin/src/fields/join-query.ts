import {
  flattenClientFields,
  type ClientCollection,
  type ClientField,
  type ClientJoinField,
} from '@lontar/core/client'
import type { FetchCollectionDocsOptions } from '../api/client'

type Where = NonNullable<FetchCollectionDocsOptions['where']>

function resolveOnField(fields: readonly ClientField[], on: string): ClientField | undefined {
  const [head, ...rest] = on.split('.')
  const field = flattenClientFields(fields).find((f) => f.name === head)
  if (rest.length === 0) return field
  return field?.type === 'group' ? resolveOnField(field.fields, rest.join('.')) : undefined
}

/**
 * The filter that makes the target collection's list endpoint return what the join returns: the
 * documents pointing at this one, narrowed by the join's own `where`.
 */
export function buildJoinWhere(
  field: ClientJoinField,
  target: ClientCollection | undefined,
  source: { collection: string; id: string },
): Where {
  const onField = target ? resolveOnField(target.fields, field.on) : undefined
  const isPolymorphic = onField?.type === 'relationship' && Array.isArray(onField.relationTo)
  const id = Number(source.id)
  // One object, not two subpath filters: on a hasMany field those could match different entries.
  const link: Where = {
    [field.on]: isPolymorphic ? { relationTo: source.collection, value: id } : { equals: id },
  }
  return field.where ? { and: [link, field.where] } : link
}
