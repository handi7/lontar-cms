import { createContext, useContext, useMemo, type ReactNode } from 'react'

/**
 * Which saved document the form is editing. Internal: field components from the host app get
 * `useDocumentForm()` instead.
 */
export interface DocumentRef {
  collection: string
  /** Undefined while the document is being created. */
  id?: string
  /** Whether the form loads drafts, so what it lists alongside the document should too. */
  draft: boolean
}

const DocumentRefContext = createContext<DocumentRef | null>(null)

export interface DocumentRefProviderProps extends DocumentRef {
  children: ReactNode
}

export function DocumentRefProvider({ collection, id, draft, children }: DocumentRefProviderProps) {
  const value = useMemo<DocumentRef>(() => ({ collection, id, draft }), [collection, id, draft])
  return <DocumentRefContext.Provider value={value}>{children}</DocumentRefContext.Provider>
}

export function useDocumentRef(): DocumentRef | null {
  return useContext(DocumentRefContext)
}
