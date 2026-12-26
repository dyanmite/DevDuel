import { startPg } from './pg.ts'

const { url } = await startPg('.pgdata', 5433)
console.log(`Postgres is ready. DATABASE_URL=${url}`)
