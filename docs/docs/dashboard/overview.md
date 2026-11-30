---
sidebar_position: 1
---

# Dashboard Overview

The NestLens dashboard provides a powerful, real-time interface for monitoring and debugging your NestJS application. Built with a modern, responsive design, it offers comprehensive insights into all aspects of your application's behavior.

<div style={{display: 'flex', gap: '1rem', marginTop: '1rem', marginBottom: '1rem'}}>
  <img src="/img/screenshots/lightMode_dashboard.png" alt="NestLens Dashboard - Light Mode" style={{flex: 1, maxWidth: '50%', borderRadius: '8px'}} />
  <img src="/img/screenshots/darkMode_dashboard.png" alt="NestLens Dashboard - Dark Mode" style={{flex: 1, maxWidth: '50%', borderRadius: '8px'}} />
</div>

## Key Features

### Real-Time Monitoring

New entries are pushed to the dashboard over Server-Sent Events the moment they
are collected — see [Live Tail](./live-tail.md). This gives you live visibility
into:

- HTTP requests and responses
- Database queries and performance
- Exceptions and errors
- Background jobs and scheduled tasks
- Cache operations
- Event dispatching
- And 21 entry types in all

### Entry Type Groups

The sidebar groups the entry types under **Overview**, **Core**, **Background**,
**Data**, **Communication** and **System** — which type sits where is in
[Navigation](./navigation.md#navigation-groups).

### Performance Insights

Track application performance with built-in metrics:

- Request response times
- Query execution duration
- Slow query detection (configurable threshold)
- Heap growth per request, when `watchers.request.captureMemory` is on (off by default)
- Job processing times
- Database operation metrics

### Data Visualization

Each entry type has a tailored display showing relevant information:

- **Requests** - Method, path, status code, duration, and response details
- **Queries** - SQL/query text, parameters, execution time, and slow query indicator
- **Exceptions** - Error type, message, stack trace, and context
- **Jobs** - Queue name, status, attempts, and processing duration
- **And more** - Each of the 21 entry types has optimized visualization

## Dashboard Layout

### Navigation Sidebar

The left sidebar provides quick access to all entry types, organized by category. Each navigation item shows:

- Entry type icon and name
- Active state indicator
- A live count badge on **Exceptions** when unresolved exceptions exist

### Main Content Area

The central area displays:

- **Filter Bar** - Shows active filters and lets you clear them
- **Entry List** - Paginated list of entries with key information
- **Detail View** - Full entry details when selected

### Header Controls

The sidebar header includes:

- **Recording toggle** - Pause or resume entry collection
- **Dark mode toggle** - Switch between light and dark themes
- **Clear all data** - Remove every stored entry
- **Documentation link** - Open these docs

Each entry-type page also has its own toolbar with an **Auto Refresh** toggle, a **Refresh** button, and an active-filter bar with **Clear All**.

## Auto-Refresh

The dashboard automatically polls for new entries every 3 seconds when viewing the latest entries. This ensures you always see the most recent activity without manual refreshing.

Auto-refresh is intelligent:
- Pauses when viewing older entries (historical browsing)
- Resumes when returning to the latest view
- Only fetches new data (not full reload)
- Minimal performance impact

## Entry Detail Views

Click any entry to view comprehensive details including:

### Common Fields
- **ID** - Unique sequence number
- **Created At** - Timestamp with millisecond precision
- **Request ID** - Correlation ID for related entries
- **Tags** - Custom and auto-generated tags, added and removed on the entry itself
- **Family Hash** - Groups similar entries (exceptions, errors)

### Type-Specific Fields
Each entry type displays relevant payload data:
- Request headers and body; a request that ran one statement over and over
  opens with an **N+1 Queries** callout naming each statement, how many times
  it ran and for how long, with **View the runs** — the queries list narrowed
  to that request's runs ([N+1 detection](../watchers/query.md#n1-detection))
- A query's statement, its parameters where they are recorded and its error;
  an **Explain** button on a query asks the database for its plan
  ([query plans](../watchers/query.md#query-plans-explain))
- Exception stack traces
- Job data and results
- And much more

## Keeping entries past their age

The overview's retention card lists the **monitored tags**. An entry carrying
one is not pruned, however old it is — monitoring a tag is how you say *do not
let these go*. Add one there, or through
`POST /__nestlens__/api/tags/monitored`, and remove it when the incident is
closed.

The store's `maxEntries` ceiling still applies; see
[Pruning](../configuration/pruning.md#keeping-entries-monitored-tags).

## Browser Support

The dashboard's stylesheet is built with Tailwind CSS 4, which depends on
cascade layers, `@property` and `color-mix()`. It needs:

- Chrome or Edge 111+
- Firefox 128+
- Safari 16.4+

An older browser opens the dashboard but does not style it correctly.

## Mobile Responsiveness

While optimized for desktop use, the dashboard is fully responsive and works on tablets and mobile devices with adapted layouts for smaller screens.

## Next Steps

- Learn about [Navigation Groups](./navigation.md)
- Explore [Filtering Options](./filtering.md)
- Master [Keyboard Shortcuts](./keyboard-shortcuts.md)
