// A person's own tool connecting to the Data Silo through Silo's proxy (ENG-693, D-19 2A), as mysql2 connects to any
// MySQL server: over TLS (the proxy's certificate in a test is its own for this machine, so not checked).
import mysql from 'mysql2/promise';

export type ToolConnection = mysql.Connection;

export function connectTool(port: number, user: string, password: string, extra: mysql.ConnectionOptions = {}): Promise<ToolConnection> {
  return mysql.createConnection({ host: '127.0.0.1', port, user, password, ssl: { rejectUnauthorized: false }, connectTimeout: 10_000, ...extra });
}
