import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCb)

/**
 * Cuentas: un nombre ("¿Cómo te llamas?") y una contraseña.
 *
 * El nombre se compara por su clave: sin tildes, en minúsculas y con los espacios normalizados, así que "Julen",
 * "JULEN" y " julén " son la misma cuenta. Se guarda además tal como se escribió, para mostrarlo.
 * Las contraseñas se guardan con scrypt y sal; los tokens de sesión, solo por su SHA-256.
 */

export const NOMBRE_MIN = 2
export const NOMBRE_MAX = 40
export const CONTRASENA_MIN = 8
export const CONTRASENA_MAX = 200
export const SESION_MS = 180 * 24 * 3600_000

export class ErrorPeticion extends Error {
  constructor(estado, codigo, mensaje) {
    super(mensaje)
    this.estado = estado
    this.codigo = codigo
  }
}

/** El nombre tal como se mostrará: sin espacios de más. */
export const nombreVisible = (nombre) => String(nombre ?? '').replace(/\s+/g, ' ').trim()

/** La clave con la que se busca la cuenta: da igual mayúsculas, minúsculas, tildes o espacios. */
export const claveNombre = (nombre) =>
  nombreVisible(nombre).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

export function validarNombre(nombre) {
  const visible = nombreVisible(nombre)
  const largo = [...visible].length
  // La clave (sin tildes, con algunos signos descompuestos) tiene que caber en su columna, nombreClave VARCHAR(80).
  if (largo < NOMBRE_MIN || largo > NOMBRE_MAX || !/[\p{L}\p{N}]/u.test(visible) || [...claveNombre(visible)].length > 80) {
    throw new ErrorPeticion(400, 'nombre', `Escribe tu nombre (de ${NOMBRE_MIN} a ${NOMBRE_MAX} letras)`)
  }
  return visible
}

export function validarContrasena(contrasena) {
  if (typeof contrasena !== 'string' || contrasena.length < CONTRASENA_MIN || contrasena.length > CONTRASENA_MAX) {
    throw new ErrorPeticion(400, 'contrasena', `La contraseña tiene que tener al menos ${CONTRASENA_MIN} caracteres`)
  }
  return contrasena
}

/** Cuántos «fallo» (contraseña mal) guarda como mucho la actividad de una cuenta. */
export const MAX_FALLOS = 20

// N=32768 y r=8: 32 MiB por cálculo. Las guardadas con otros parámetros siguen valiendo y, al entrar, se vuelven a
// cifrar con estos (necesitaMejora).
const N = 32768
const R = 8
const P = 1
const LARGO = 32
const MAXMEM = 64 * 1024 * 1024
const PREFIJO = `scrypt$${N}$${R}$${P}$`

export async function cifrarContrasena(contrasena) {
  const sal = randomBytes(16)
  const hash = await scrypt(contrasena.normalize('NFC'), sal, LARGO, { N, r: R, p: P, maxmem: MAXMEM })
  return `${PREFIJO}${sal.toString('base64url')}$${hash.toString('base64url')}`
}

/** Si una contraseña guardada usa parámetros de scrypt más flojos que los de ahora. */
export const necesitaMejora = (guardada) => !String(guardada).startsWith(PREFIJO)

// Con una cuenta que no existe se hace la misma cuenta, para que el tiempo de respuesta no lo delate.
const FALSO = `${PREFIJO}${randomBytes(16).toString('base64url')}$${randomBytes(LARGO).toString('base64url')}`

export async function comprobarContrasena(contrasena, guardada = FALSO) {
  const [tipo, n, r, p, sal, hash] = String(guardada).split('$')
  if (tipo !== 'scrypt' || !sal || !hash) return false
  const esperado = Buffer.from(hash, 'base64url')
  const calculado = await scrypt(String(contrasena).normalize('NFC'), Buffer.from(sal, 'base64url'), esperado.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: MAXMEM,
  })
  // Una guardada con un N más bajo (de antes de subirlo) tarda menos que una cuenta que no existe (FALSO, con el N de
  // ahora), y eso diría que la cuenta existe. Se completa el coste hasta el de ahora (scrypt cuesta en proporción a N).
  const resto = N - Number(n)
  if (resto > 0) await scrypt('relleno', 'relleno', LARGO, { N: 2 ** Math.floor(Math.log2(resto)), r: R, p: P, maxmem: MAXMEM })
  return timingSafeEqual(calculado, esperado) && guardada !== FALSO
}

/** Compara la contraseña de registro sin delatar por el tiempo en qué carácter falla. */
export function esClaveRegistro(escrita, correcta) {
  if (!correcta || typeof escrita !== 'string') return false
  const a = createHash('sha256').update(escrita.normalize('NFC')).digest()
  const b = createHash('sha256').update(String(correcta).normalize('NFC')).digest()
  return timingSafeEqual(a, b)
}

export const nuevoToken = () => randomBytes(32).toString('base64url')
export const nuevoId = () => randomBytes(12).toString('base64url')
export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex')
export const esToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{40,64}$/.test(t)
