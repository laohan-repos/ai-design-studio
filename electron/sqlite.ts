import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite'

// Positional projections keep small queries lightweight. Larger result sets use
// named columns. Each SQLite connection owns its prepared statements.
export class Database extends DatabaseSync {
  rows(sql: string, values: SQLInputValue[] = []) {
    const statement = this.prepare(sql)
    statement.setReturnArrays(true)
    return statement.all(...values) as unknown as SQLOutputValue[][]
  }

  all(sql: string, values: SQLInputValue[] = []) {
    return this.prepare(sql).all(...values)
  }

  get(sql: string, values: SQLInputValue[] = []) {
    return this.prepare(sql).get(...values)
  }

  run(sql: string, values: SQLInputValue[] = []) {
    return this.prepare(sql).run(...values)
  }
}
