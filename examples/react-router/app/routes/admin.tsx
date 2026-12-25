import { Admin } from '@lontar/admin'
import '@lontar/admin/styles.css'

export function meta() {
  return [{ title: 'Lontar Admin' }]
}

export default function AdminPage() {
  return <Admin apiBase="/api" basePath="/admin" />
}
