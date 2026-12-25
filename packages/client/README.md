# @lontar/client

Typed REST client for [Lontar CMS](https://github.com/handi7/lontar-cms#readme). It runs in browsers, Node and edge runtimes, and has no dependencies.

```bash
pnpm add @lontar/client
```

```ts
import { createClient } from '@lontar/client'
import type { Config } from './lontar-types' // from `lontar generate:types`

const client = createClient<Config>({ url: 'https://example.com/api' })

const { docs } = await client.find('posts', {
  where: { slug: { equals: 'hello' } },
  depth: 1,
})
```

Set `apiKey` to read or write as the owner of an API key. Only do that on a server.

See the [Lontar README](https://github.com/handi7/lontar-cms#typed-rest-client) for every option.
