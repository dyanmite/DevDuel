// A real Postgres for development and tests, no Docker needed.
import { existsSync } from 'node:fs'
import EmbeddedPostgres from 'embedded-postgres'
import pg from 'pg'
import { migrate } from './migrate.ts'

export async function startPg(dir: string, port: number, fresh = false) {
  const server = new EmbeddedPostgres({
    databaseDir: dir, port, user: 'baton', password: 'baton', persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: fresh ? ['-c', 'fsync=off', '-c', 'synchronous_commit=off'] : [], // tests only
    onLog: () => {}, onError: () => {},
  })
  if (!existsSync(`${dir}/PG_VERSION`)) await server.initialise()
  await server.start()
  const at = (name: string) => `postgres://baton:baton@localhost:${port}/${name}`
  const url = at(fresh ? 'test' : 'postgres')
  if (fresh) {
    const db = new pg.Client({ connectionString: at('postgres') })
    await db.connect()
    await db.query('drop database if exists test')
    await db.query('create database test')
    await db.end()
  }
  await migrate(url)
  return { url, stop: () => server.stop() }
}
