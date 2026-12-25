import { at, atItem, issue, type ConfigIssue } from './issues'
import type { Config } from './types'

const WIDGET_WIDTHS = new Set(['full', 'half'])

function isNonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== ''
}

function validateWidget(widget: unknown, index: number): ConfigIssue[] {
  const where = at('admin.dashboard.widgets', index)
  if (typeof widget !== 'object' || widget === null)
    return [issue(where, 'each widget must be an object.')]
  const { component, width } = widget as { component?: unknown; width?: unknown }
  const issues: ConfigIssue[] = []
  if (!isNonEmptyString(component)) {
    issues.push(issue(`${where}.component`, `component must be a non-empty string.`))
  }
  if (width !== undefined && (typeof width !== 'string' || !WIDGET_WIDTHS.has(width))) {
    issues.push(issue(`${where}.width`, `width must be "full" or "half".`))
  }
  return issues
}

function validateDashboard(dashboard: unknown): ConfigIssue[] {
  if (dashboard === undefined) return []
  if (typeof dashboard !== 'object' || dashboard === null) {
    return [issue('admin.dashboard', 'admin.dashboard must be an object.')]
  }
  const { widgets } = dashboard as { widgets?: unknown }
  if (widgets === undefined) return []
  if (!Array.isArray(widgets))
    return [issue('admin.dashboard.widgets', 'admin.dashboard.widgets must be an array.')]
  return (widgets as unknown[]).flatMap((widget, index) => validateWidget(widget, index))
}

const VIEW_KEY = /^[a-z][a-z0-9-]*$/

function validateViewKey(where: string, key: unknown, seen: Set<string>): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  if (typeof key !== 'string' || !VIEW_KEY.test(key)) {
    issues.push(
      issue(
        where,
        `key must be kebab-case (lowercase letters, digits and hyphens, starting with a letter), since it becomes the last segment of the view's URL.`,
      ),
    )
  } else if (seen.has(key)) {
    issues.push(issue(where, `key "${key}" is used twice.`))
  } else {
    seen.add(key)
  }
  return issues
}

function validateView(view: unknown, index: number, seen: Set<string>): ConfigIssue[] {
  const where = atItem('admin.views', (view as { key?: unknown } | null | undefined)?.key, index)
  if (typeof view !== 'object' || view === null)
    return [issue(where, 'each view must be an object.')]
  const { key, label, component, access } = view as Record<string, unknown>
  const issues = validateViewKey(`${where}.key`, key, seen)
  if (!isNonEmptyString(label))
    issues.push(issue(`${where}.label`, `label must be a non-empty string.`))
  if (!isNonEmptyString(component))
    issues.push(issue(`${where}.component`, `component must be a non-empty string.`))
  if (access !== undefined && typeof access !== 'function') {
    issues.push(issue(`${where}.access`, `access must be a function.`))
  }
  return issues
}

function validateViews(views: unknown, collections: Config['collections']): ConfigIssue[] {
  if (views === undefined) return []
  if (!Array.isArray(views)) return [issue('admin.views', 'admin.views must be an array.')]
  if (views.length === 0) return []
  const seen = new Set<string>()
  const issues = (views as unknown[]).flatMap((view, index) => validateView(view, index, seen))
  // `/views/$key` would shadow the edit route `/$collection/$id` of a collection named "views".
  if ((collections ?? []).some((collection) => collection.slug === 'views')) {
    issues.push(
      issue(
        'collections.views.slug',
        'Collection slug "views" conflicts with admin.views: the admin serves custom views at "/views/<key>", which would shadow that collection\'s edit route. Rename the collection or remove admin.views.',
      ),
    )
  }
  return issues
}

/** The root `admin` block: dashboard widgets and custom views (ADR 0029). */
export function validateAdminConfig(config: Pick<Config, 'admin' | 'collections'>): ConfigIssue[] {
  const admin: unknown = config.admin
  if (admin === undefined) return []
  if (typeof admin !== 'object' || admin === null)
    return [issue('admin', 'admin must be an object.')]
  const { dashboard, views } = admin as { dashboard?: unknown; views?: unknown }
  return [...validateDashboard(dashboard), ...validateViews(views, config.collections)]
}
