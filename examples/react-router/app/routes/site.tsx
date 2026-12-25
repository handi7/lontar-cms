import { Link, Outlet } from 'react-router'
import '../site.css'

export default function SiteLayout() {
  return (
    <div className="site">
      <header>
        <Link to="/">Lontar and React Router</Link>
        <a href="/admin">Admin</a>
      </header>
      <main>
        <Outlet />
      </main>
    </div>
  )
}
