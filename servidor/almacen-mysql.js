import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import mysql from 'mysql2/promise'
import { MAX_FALLOS } from './cuentas.js'
import { TABLAS } from './sincronizacion.js'

/**
 * Almacén MySQL (base de datos de Hostinger en 127.0.0.1), como el de Marea. Las migraciones de
 * `migraciones/NNN_*.sql` se aplican en orden al arrancar y quedan en `schema_migrations`.
 */
export async function crearAlmacenMysql(env) {
  const c = datosConexion(env)
  const pool = mysql.createPool({
    ...c,
    connectionLimit: 5,
    charset: 'utf8mb4',
  })
  await migrar(c)

  const uno = async (sql, params) => (await pool.execute(sql, params))[0][0] ?? null
  const ejecutar = async (sql, params) => (await pool.execute(sql, params))[0]
  const usuarioCampos = 'id, nombre, nombreClave, contrasena, rev, creado, ultimoAcceso'

  return {
    pool,
    usuarioPorClave: (nombreClave) => uno(`SELECT ${usuarioCampos} FROM usuarios WHERE nombreClave = ?`, [nombreClave]),
    usuario: (id) => uno(`SELECT ${usuarioCampos} FROM usuarios WHERE id = ?`, [id]),
    async crearUsuario(u) {
      try {
        await ejecutar('INSERT INTO usuarios (id, nombre, nombreClave, contrasena, rev, creado, ultimoAcceso) VALUES (?, ?, ?, ?, 0, ?, ?)', [
          u.id, u.nombre, u.nombreClave, u.contrasena, u.creado, u.ultimoAcceso,
        ])
        return true
      } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') return false
        throw e
      }
    },
    tocarAcceso: (id, t) => ejecutar('UPDATE usuarios SET ultimoAcceso = ? WHERE id = ?', [t, id]),
    /** Falso si otra cuenta ya usa ese nombre (el índice único de nombreClave). */
    async cambiarNombre(id, nombre, nombreClave) {
      try {
        await ejecutar('UPDATE usuarios SET nombre = ?, nombreClave = ? WHERE id = ?', [nombre, nombreClave, id])
        return true
      } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') return false
        throw e
      }
    },
    cambiarContrasena: (id, contrasena) => ejecutar('UPDATE usuarios SET contrasena = ? WHERE id = ?', [contrasena, id]),
    /** La misma contraseña con el cifrado de ahora; solo si nadie la ha cambiado mientras tanto. */
    mejorarContrasena: (id, anterior, contrasena) =>
      ejecutar('UPDATE usuarios SET contrasena = ? WHERE id = ? AND contrasena = ?', [contrasena, id, anterior]),
    cerrarOtrasSesiones: (usuarioId, hashActual) =>
      ejecutar('DELETE FROM sesiones WHERE usuarioId = ? AND tokenHash <> ?', [usuarioId, hashActual]),
    // Las sesiones, los datos y las llaves se borran con la cuenta (ON DELETE CASCADE).
    borrarUsuario: (id) => ejecutar('DELETE FROM usuarios WHERE id = ?', [id]),
    crearSesion: (s) =>
      ejecutar('INSERT INTO sesiones (tokenHash, usuarioId, dispositivo, creado, visto, caduca) VALUES (?, ?, ?, ?, ?, ?)', [
        s.tokenHash, s.usuarioId, s.dispositivo, s.creado, s.visto, s.caduca,
      ]),
    sesion: (hash) => uno('SELECT tokenHash, usuarioId, dispositivo, creado, visto, caduca FROM sesiones WHERE tokenHash = ?', [hash]),
    sesionesDe: (usuarioId) =>
      ejecutar('SELECT tokenHash, dispositivo, creado, visto, caduca FROM sesiones WHERE usuarioId = ? ORDER BY visto DESC', [usuarioId]),
    /**
     * Apunta algo en la actividad de la cuenta y deja solo las 100 últimas, de las que como mucho MAX_FALLOS son «fallo»:
     * quien prueba contraseñas no puede echar de la lista lo demás.
     */
    async anotar(usuarioId, tipo, dispositivo, momento) {
      await ejecutar('INSERT INTO actividad (usuarioId, momento, tipo, dispositivo) VALUES (?, ?, ?, ?)', [usuarioId, momento, tipo, dispositivo])
      if (tipo === 'fallo') {
        const viejo = await uno(`SELECT id FROM actividad WHERE usuarioId = ? AND tipo = 'fallo' ORDER BY id DESC LIMIT 1 OFFSET ${MAX_FALLOS}`, [usuarioId])
        if (viejo) await ejecutar(`DELETE FROM actividad WHERE usuarioId = ? AND tipo = 'fallo' AND id <= ?`, [usuarioId, viejo.id])
      }
      const corte = await uno('SELECT id FROM actividad WHERE usuarioId = ? ORDER BY id DESC LIMIT 1 OFFSET 100', [usuarioId])
      if (corte) await ejecutar('DELETE FROM actividad WHERE usuarioId = ? AND id <= ?', [usuarioId, corte.id])
    },
    /** La actividad de la cuenta, de la más reciente a la más antigua. */
    actividad: (usuarioId, limite) =>
      ejecutar(`SELECT momento, tipo, dispositivo FROM actividad WHERE usuarioId = ? ORDER BY id DESC LIMIT ${Math.max(1, Math.min(100, limite | 0))}`, [usuarioId]),
    // Las llaves se buscan por el SHA-256 de su id (los id pueden ser largos para un índice).
    guardarLlave: (l) =>
      ejecutar('INSERT INTO llaves (id, idHash, usuarioId, clavePublica, alg, contador, transportes, nombre, creada, usada) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)', [
        l.id, sha(l.id), l.usuarioId, l.clavePublica, l.alg, l.contador, l.transportes.join(','), l.nombre, l.creada,
      ]),
    llave: async (id) => conTransportes(await uno(`SELECT ${llaveCampos} FROM llaves WHERE idHash = ?`, [sha(id)])),
    llavesDe: async (usuarioId) =>
      (await ejecutar(`SELECT ${llaveCampos} FROM llaves WHERE usuarioId = ? ORDER BY creada DESC`, [usuarioId])).map(conTransportes),
    tocarLlave: (id, contador, usada) => ejecutar('UPDATE llaves SET contador = ?, usada = ? WHERE idHash = ?', [contador, usada, sha(id)]),
    async borrarLlave(usuarioId, id) {
      return (await ejecutar('DELETE FROM llaves WHERE idHash = ? AND usuarioId = ?', [sha(id), usuarioId])).affectedRows > 0
    },
    /** Borra todas las llaves de la cuenta y dice cuántas había. */
    borrarLlavesDe: async (usuarioId) => (await ejecutar('DELETE FROM llaves WHERE usuarioId = ?', [usuarioId])).affectedRows,
    /** Un error de la web: si ya estaba (misma firma), se cuenta una vez más. Quedan los 500 más recientes. */
    async anotarError(e) {
      await ejecutar(
        'INSERT INTO errores (firma, tipo, mensaje, fuente, version, navegador, veces, primero, ultimo) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?) ON DUPLICATE KEY UPDATE veces = veces + 1, ultimo = VALUES(ultimo)',
        [e.firma, e.tipo, e.mensaje, e.fuente, e.version, e.navegador, e.momento, e.momento],
      )
      const corte = await uno('SELECT ultimo FROM errores ORDER BY ultimo DESC LIMIT 1 OFFSET 500', [])
      if (corte) await ejecutar('DELETE FROM errores WHERE ultimo <= ?', [corte.ultimo])
    },
    errores: (desde, limite) =>
      ejecutar(`SELECT firma, tipo, mensaje, fuente, version, navegador, veces, primero, ultimo FROM errores WHERE ultimo > ? ORDER BY ultimo DESC LIMIT ${Math.max(1, Math.min(500, limite | 0))}`, [desde]),
    tocarSesion: (hash, visto, caduca) => ejecutar('UPDATE sesiones SET visto = ?, caduca = ? WHERE tokenHash = ?', [visto, caduca, hash]),
    borrarSesion: (hash) => ejecutar('DELETE FROM sesiones WHERE tokenHash = ?', [hash]),
    podar: (t) => ejecutar('DELETE FROM sesiones WHERE caduca < ?', [t]),

    /** Toda la sincronización de una cuenta en una transacción, con su fila de usuarios bloqueada. */
    async transaccion(usuarioId, fn) {
      const con = await pool.getConnection()
      try {
        await con.beginTransaction()
        const [[u]] = await con.query('SELECT rev FROM usuarios WHERE id = ? FOR UPDATE', [usuarioId])
        if (!u) throw new Error('No existe la cuenta')
        const resultado = await fn(transaccion(con, usuarioId, Number(u.rev)))
        await con.commit()
        return resultado
      } catch (e) {
        await con.rollback().catch(() => {})
        throw e
      } finally {
        con.release()
      }
    },
  }
}

/**
 * Los datos de conexión: los DB_* que pone Hostinger al crear la base de datos del sitio (hosting_databases_setup-website)
 * o, si no, MYSQL_*. "localhost" se cambia por 127.0.0.1: en Hostinger puede resolverse a IPv6 y el usuario de la base
 * de datos no tiene permiso por ahí.
 */
export function datosConexion(env) {
  const host = env.DB_HOST || env.MYSQL_HOST || '127.0.0.1'
  return {
    host: host === 'localhost' ? '127.0.0.1' : host,
    port: Number(env.DB_PORT || env.MYSQL_PORT || 3306),
    user: env.DB_USER || env.MYSQL_USER,
    password: env.DB_PASSWORD || env.MYSQL_PASSWORD,
    database: env.DB_NAME || env.MYSQL_DATABASE,
  }
}

const sha = (texto) => createHash('sha256').update(texto).digest('hex')
const llaveCampos = 'id, usuarioId, clavePublica, alg, contador, transportes, nombre, creada, usada'
const conTransportes = (l) => (l ? { ...l, transportes: l.transportes ? l.transportes.split(',') : [] } : null)
const id = (nombre) => `\`${nombre}\``
const columnas = (tabla) => [TABLAS[tabla].clave, ...Object.keys(TABLAS[tabla].campos), 'modificado', 'borrado', 'rev', 'campos']
/** Cómo se guarda cada valor: los booleanos como 0/1 y las horas de cada campo como JSON. */
const aColumna = (v) => (typeof v === 'boolean' ? Number(v) : v && typeof v === 'object' ? JSON.stringify(v) : v)

function transaccion(con, usuarioId, revInicial) {
  return {
    rev: async () => revInicial,
    /** Las filas guardadas de esas claves (para juntarlas campo a campo con lo que llega). */
    async actuales(tabla, claves) {
      const clave = TABLAS[tabla].clave
      const mapa = new Map()
      for (let i = 0; i < claves.length; i += 500) {
        const trozo = claves.slice(i, i + 500)
        const [filas] = await con.query(
          `SELECT ${columnas(tabla).map(id).join(', ')} FROM ${id(tabla)} WHERE usuarioId = ? AND ${id(clave)} IN (?) FOR UPDATE`,
          [usuarioId, trozo],
        )
        for (const f of filas) mapa.set(f[clave], f)
      }
      return mapa
    },
    async guardar(tabla, filas) {
      const cols = columnas(tabla)
      const actualizar = cols.slice(1).map((c) => `${id(c)} = VALUES(${id(c)})`).join(', ')
      for (let i = 0; i < filas.length; i += 200) {
        const valores = filas.slice(i, i + 200).map((f) => [usuarioId, ...cols.map((c) => aColumna(f[c]))])
        await con.query(
          `INSERT INTO ${id(tabla)} (usuarioId, ${cols.map(id).join(', ')}) VALUES ? ON DUPLICATE KEY UPDATE ${actualizar}`,
          [valores],
        )
      }
    },
    fijarRev: (rev) => con.query('UPDATE usuarios SET rev = ? WHERE id = ?', [rev, usuarioId]),
    contar: async (tabla) => Number((await con.query(`SELECT COUNT(*) AS n FROM ${id(tabla)} WHERE usuarioId = ?`, [usuarioId]))[0][0].n),
    async leer(tabla, desde, hasta) {
      const [filas] = await con.query(
        `SELECT ${columnas(tabla).map(id).join(', ')} FROM ${id(tabla)} WHERE usuarioId = ? AND rev > ? AND rev <= ? ORDER BY rev`,
        [usuarioId, desde, hasta],
      )
      return filas
    },
  }
}

/** Las migraciones van por una conexión aparte, la única que admite varias sentencias seguidas (los .sql las tienen). */
async function migrar(datos) {
  const con = await mysql.createConnection({ ...datos, multipleStatements: true, charset: 'utf8mb4' })
  try {
    await aplicarMigraciones(con)
  } finally {
    await con.end()
  }
}

async function aplicarMigraciones(con) {
  await con.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(64) NOT NULL PRIMARY KEY, applied_at BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
  )
  const [filas] = await con.query('SELECT version FROM schema_migrations')
  const hechas = new Set(filas.map((f) => f.version))
  const carpeta = join(dirname(fileURLToPath(import.meta.url)), 'migraciones')
  for (const archivo of readdirSync(carpeta).filter((f) => f.endsWith('.sql')).sort()) {
    if (hechas.has(archivo)) continue
    await con.query(readFileSync(join(carpeta, archivo), 'utf8'))
    await con.query('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [archivo, Date.now()])
    console.log(`Migración aplicada: ${archivo}`)
  }
}
