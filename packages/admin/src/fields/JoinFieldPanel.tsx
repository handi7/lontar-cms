import { useContext, useId, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { ClientCollection, ClientJoinField } from '@lontar/core/client'
import { fetchCollectionDocs, type PaginatedDocs } from '../api/client'
import { Badge } from '../components/ui/badge'
import { AdminContext } from '../context/AdminContext'
import { useDocumentRef, type DocumentRef } from '../context/DocumentRefContext'
import { PermissionsContext } from '../context/PermissionsContext'
import { useLocale } from '../hooks/useLocale'
import { ListPagination } from '../views/ListPagination'
import { buildJoinWhere } from './join-query'
import { PickerStatus } from './picker-parts'
import { getDocEditUrl, getDocTitle } from './RelationshipPicker'

interface JoinedDocsQueryOptions {
  field: ClientJoinField
  target: ClientCollection | undefined
  source: DocumentRef | null
  apiBase: string
  page: number
}

function useJoinedDocs({ field, target, source, apiBase, page }: JoinedDocsQueryOptions) {
  const { activeLocale, fallbackLocale } = useLocale()
  const id = source?.id
  return useQuery({
    // Starts with the target slug, so saving or deleting one of its documents refreshes the panel.
    queryKey: [
      field.collection,
      'join',
      source?.collection,
      id,
      field.name,
      page,
      source?.draft ? 'draft' : 'published',
      activeLocale,
    ],
    queryFn: () =>
      source && id
        ? fetchCollectionDocs(apiBase, field.collection, {
            page,
            limit: field.limit,
            sort: field.sort,
            where: buildJoinWhere(field, target, { collection: source.collection, id }),
            whereFormat: 'json',
            draft: source.draft,
            locale: activeLocale,
            fallbackLocale,
          })
        : null,
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
  })
}

interface JoinedDocsListProps {
  data: PaginatedDocs
  collection: string
  titleField: string
  basePath: string
  labelledBy: string
}

function JoinedDocsList(props: JoinedDocsListProps) {
  const { data, collection, titleField, basePath, labelledBy } = props
  if (data.docs.length === 0) {
    return <PickerStatus>No related documents</PickerStatus>
  }
  return (
    <ul aria-labelledby={labelledBy} className="lt:m-0 lt:list-none lt:p-0">
      {data.docs.map((doc) => {
        const id = String(doc.id)
        return (
          <li
            key={id}
            className="lt:flex lt:items-center lt:justify-between lt:gap-3 lt:border-b lt:border-border lt:px-3 lt:py-2 lt:text-sm lt:last:border-b-0"
          >
            {/* A new tab, like the pickers' View link, so unsaved edits here are kept. */}
            <a
              href={getDocEditUrl(basePath, collection, id)}
              target="_blank"
              rel="noopener noreferrer"
              className="lt:min-w-0 lt:truncate lt:font-medium lt:text-foreground lt:underline lt:underline-offset-2"
            >
              {getDocTitle(doc, titleField)}
            </a>
            <span className="lt:text-muted-foreground">#{id}</span>
          </li>
        )
      })}
    </ul>
  )
}

interface JoinPanelBodyProps extends Omit<JoinedDocsListProps, 'data'> {
  data?: PaginatedDocs | null
  isSaved: boolean
  isError: boolean
}

function JoinPanelBody({ data, isSaved, isError, ...listProps }: JoinPanelBodyProps) {
  if (!isSaved) return <PickerStatus>Save this document to see related documents</PickerStatus>
  if (isError) return <PickerStatus error>Failed to load related documents</PickerStatus>
  if (!data) return <PickerStatus>Loading...</PickerStatus>
  return <JoinedDocsList {...listProps} data={data} />
}

interface JoinPanelContentProps {
  field: ClientJoinField
  target: ClientCollection | undefined
  source: DocumentRef | null
  apiBase: string
  basePath: string
}

function JoinPanelContent({ field, target, source, apiBase, basePath }: JoinPanelContentProps) {
  const labelId = useId()
  const [page, setPage] = useState(1)
  const { data, isError } = useJoinedDocs({ field, target, source, apiBase, page })
  // Page 1 of 1 needs no controls, but a page left empty by a deletion still needs Previous.
  const pagedData = data && (data.totalPages > 1 || page > 1) ? data : undefined

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="lontar-field-group lt:flex lt:flex-col lt:gap-2"
      data-testid={`join-${field.name}`}
    >
      <div className="lt:flex lt:items-center lt:gap-2 lt:text-sm lt:font-medium">
        <span id={labelId}>{field.label}</span>
        {data && !isError && <Badge variant="secondary">{data.totalDocs}</Badge>}
      </div>
      <div className="lt:overflow-hidden lt:rounded-md lt:border lt:border-border lt:bg-card">
        <JoinPanelBody
          data={data}
          isSaved={Boolean(source?.id)}
          isError={isError}
          collection={field.collection}
          titleField={target?.admin.useAsTitle ?? 'title'}
          basePath={basePath}
          labelledBy={labelId}
        />
        {pagedData && <ListPagination data={pagedData} onPageChange={setPage} />}
      </div>
    </div>
  )
}

export interface JoinFieldPanelProps {
  field: ClientJoinField
}

/**
 * Lists the documents that point at this one. Read-only: a join stores nothing, so it is never
 * bound to the form (ADR 0033). Pages come from the target's list endpoint, which applies the
 * user's access to both the rows and the count.
 */
export function JoinFieldPanel({ field }: JoinFieldPanelProps) {
  const adminCtx = useContext(AdminContext)
  const permCtx = useContext(PermissionsContext)
  const source = useDocumentRef()

  if (permCtx && !permCtx.canReadCollection(field.collection)) return null

  return (
    <JoinPanelContent
      // Back to page 1 when the form moves to another document.
      key={`${source?.collection}/${source?.id}`}
      field={field}
      target={adminCtx?.config.collections.find((c) => c.slug === field.collection)}
      source={source}
      apiBase={adminCtx?.apiBase ?? '/api'}
      basePath={adminCtx?.basePath ?? '/admin'}
    />
  )
}
