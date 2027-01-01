import { serve } from '@hono/node-server'
import { createApiApp } from './app'

const port = Number(process.env.PORT ?? process.env.API_PORT ?? 3000)
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error('INVALID_API_PORT')
}

const server = serve({
  fetch: createApiApp().fetch,
  hostname: '0.0.0.0',
  port,
}, (info) => {
  console.info(JSON.stringify({ event: 'api_started', port: info.port }))
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close())
}
