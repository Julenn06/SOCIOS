import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { connect } from 'node:net'

process.env.NODE_ENV = 'test'
process.env.CLAVE_REGISTRO = 'clave de prueba'
process.env.MYSQL_DATABASE = ''
process.env.DB_NAME = ''
process.env.ALLOWED_ORIGIN = 'https://socios.jfl06studio.com'
const { server } = await import('../server.js')

let base
before(async () => {
  await new Promise((r) => server.listen(0, r))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())

const pedir = async (metodo, ruta, cuerpo, { token, ip = '10.0.0.1', origen, cookie } = {}) => {
  const r = await fetch(base + ruta, {
    method: metodo,
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-For': ip,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(origen ? { Origin: origen } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  })
  const texto = await r.text()
  return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers }
}

test('sin la contraseña de registro no se puede crear una cuenta', async () => {
  assert.equal((await pedir('POST', '/api/registro/comprobar', { claveRegistro: 'mala' }, { ip: '10.0.1.1' })).estado, 403)
  assert.equal((await pedir('POST', '/api/registro/comprobar', { claveRegistro: 'clave de prueba' }, { ip: '10.0.1.1' })).estado, 204)
  const r = await pedir('POST', '/api/registro', { claveRegistro: 'otra', nombre: 'Pirata', contrasena: '12345678' }, { ip: '10.0.1.1' })
  assert.equal(r.estado, 403)
  assert.equal(r.cuerpo.mensaje, 'La contraseña de registro no es correcta')
})

test('registrarse, entrar con el nombre escrito de cualquier forma y sincronizar', async () => {
  const reg = await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: ' Julén ', contrasena: 'una contraseña', dispositivo: 'Web' }, { ip: '10.0.2.1' })
  assert.equal(reg.estado, 201)
  assert.equal(reg.cuerpo.nombre, 'Julén')
  // El mismo nombre en otra forma ya está cogido.
  const repe = await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'JULEN', contrasena: 'otra contraseña' }, { ip: '10.0.2.1' })
  assert.equal(repe.estado, 409)

  const entrar = await pedir('POST', '/api/sesion', { nombre: 'julen', contrasena: 'una contraseña', dispositivo: 'Android' }, { ip: '10.0.2.2' })
  assert.equal(entrar.estado, 200)
  assert.equal(entrar.cuerpo.nombre, 'Julén')
  const mal = await pedir('POST', '/api/sesion', { nombre: 'julen', contrasena: 'no es esta' }, { ip: '10.0.2.2' })
  assert.equal(mal.estado, 401)
  assert.equal((await pedir('POST', '/api/sesion', { nombre: 'nadie', contrasena: 'una contraseña' }, { ip: '10.0.2.2' })).estado, 401)

  // Lo que sube la web lo recibe el móvil.
  const web = reg.cuerpo.token
  const movil = entrar.cuerpo.token
  const subida = await pedir('POST', '/api/sincronizar', {
    desde: 0,
    cambios: { socios: [{ id: 'a1', colaboracionCentimos: 1800, hecho: true, diaSemanaId: 3, semanaKey: '2026-W47', nombreSocio: 'Ane', notas: '', timestamp: 5, modificado: 5 }] },
  }, { token: web })
  assert.equal(subida.estado, 200)
  const bajada = await pedir('POST', '/api/sincronizar', { desde: 0 }, { token: movil })
  assert.equal(bajada.cuerpo.cambios.socios[0].nombreSocio, 'Ane')
  assert.equal((await pedir('GET', '/api/cuenta', undefined, { token: movil })).cuerpo.nombre, 'Julén')

  // Cerrar sesión en el móvil no cierra la de la web.
  assert.equal((await pedir('DELETE', '/api/sesion', undefined, { token: movil })).estado, 204)
  assert.equal((await pedir('POST', '/api/sincronizar', { desde: 0 }, { token: movil })).estado, 401)
  assert.equal((await pedir('GET', '/api/cuenta', undefined, { token: web })).estado, 200)

  // Borrar la cuenta pide la contraseña y se lleva los datos y las sesiones.
  assert.equal((await pedir('DELETE', '/api/cuenta', { contrasena: 'mala mala' }, { token: web, ip: '10.0.2.3' })).estado, 403)
  assert.equal((await pedir('DELETE', '/api/cuenta', { contrasena: 'una contraseña' }, { token: web, ip: '10.0.2.3' })).estado, 204)
  assert.equal((await pedir('GET', '/api/cuenta', undefined, { token: web })).estado, 401)
  assert.equal((await pedir('POST', '/api/sesion', { nombre: 'julen', contrasena: 'una contraseña' }, { ip: '10.0.2.4' })).estado, 401)
})

test('cambiar el nombre y la contraseña, y restablecerla con la contraseña de registro', async () => {
  const reg = await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Aitor', contrasena: 'primera-1234' }, { ip: '10.0.6.1' })
  const otro = await pedir('POST', '/api/sesion', { nombre: 'aitor', contrasena: 'primera-1234' }, { ip: '10.0.6.2' })
  await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Maite', contrasena: 'de-maite-123' }, { ip: '10.0.6.1' })
  const t = reg.cuerpo.token

  // El nombre: libre sí, el de otra cuenta no; el mismo con otras mayúsculas también vale.
  assert.equal((await pedir('POST', '/api/cuenta/nombre', { nombre: 'MAITE', contrasena: 'primera-1234' }, { token: t })).estado, 409)
  // Sin la contraseña (o con otra), no: el nombre es con lo que se entra.
  assert.equal((await pedir('POST', '/api/cuenta/nombre', { nombre: 'Otro' }, { token: t })).estado, 400) // sin ella: una web de antes, que no cuenta como intento
  assert.equal((await pedir('POST', '/api/cuenta/nombre', { nombre: 'Otro', contrasena: 'no-es' }, { token: t })).estado, 403)
  assert.equal((await pedir('POST', '/api/cuenta/nombre', { nombre: 'x', contrasena: 'primera-1234' }, { token: t })).estado, 400)
  assert.equal((await pedir('POST', '/api/cuenta/nombre', { nombre: 'AITOR', contrasena: 'primera-1234' }, { token: t })).cuerpo.nombre, 'AITOR')
  const cambio = await pedir('POST', '/api/cuenta/nombre', { nombre: ' Aitor Pérez ', contrasena: 'primera-1234' }, { token: t })
  assert.equal(cambio.cuerpo.nombre, 'Aitor Pérez')
  assert.equal((await pedir('POST', '/api/sesion', { nombre: 'aitor perez', contrasena: 'primera-1234' }, { ip: '10.0.6.3' })).estado, 200)
  assert.equal((await pedir('POST', '/api/sesion', { nombre: 'aitor', contrasena: 'primera-1234' }, { ip: '10.0.6.3' })).estado, 401)

  // La contraseña: con la actual mal, no; bien, sí, y las demás sesiones se cierran.
  assert.equal((await pedir('POST', '/api/cuenta/contrasena', { actual: 'no-es-esta', nueva: 'segunda-1234' }, { token: t, ip: '10.0.6.4' })).estado, 403)
  assert.equal((await pedir('POST', '/api/cuenta/contrasena', { actual: 'primera-1234', nueva: 'corta' }, { token: t, ip: '10.0.6.4' })).estado, 400)
  assert.equal((await pedir('POST', '/api/cuenta/contrasena', { actual: 'primera-1234', nueva: 'segunda-1234' }, { token: t, ip: '10.0.6.4' })).estado, 200)
  assert.equal((await pedir('GET', '/api/cuenta', undefined, { token: otro.cuerpo.token })).estado, 401)
  assert.equal((await pedir('GET', '/api/cuenta', undefined, { token: t })).estado, 200)
  assert.equal((await pedir('POST', '/api/sesion', { nombre: 'aitor pérez', contrasena: 'segunda-1234' }, { ip: '10.0.6.5' })).estado, 200)

  // Restablecerla sin recordar la actual: solo con la contraseña de registro buena.
  assert.equal((await pedir('POST', '/api/cuenta/contrasena', { claveRegistro: 'mala', nueva: 'tercera-1234' }, { token: t, ip: '10.0.6.6' })).estado, 403)
  assert.equal((await pedir('POST', '/api/cuenta/contrasena', { claveRegistro: 'clave de prueba', nueva: 'tercera-1234' }, { token: t, ip: '10.0.6.6' })).estado, 200)
  assert.equal((await pedir('POST', '/api/sesion', { nombre: 'Aitor Perez', contrasena: 'tercera-1234' }, { ip: '10.0.6.7' })).estado, 200)
  // Sin sesión no se puede.
  assert.equal((await pedir('POST', '/api/cuenta/contrasena', { claveRegistro: 'clave de prueba', nueva: 'cuarta-1234' })).estado, 401)
})

test('tras muchos fallos con una cuenta, espera aunque cambie de IP', async () => {
  await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Miren', contrasena: 'la buena 123' }, { ip: '10.0.3.1' })
  for (let i = 0; i < 10; i++) await pedir('POST', '/api/sesion', { nombre: 'miren', contrasena: 'fallo' }, { ip: `10.0.4.${i}` })
  const r = await pedir('POST', '/api/sesion', { nombre: 'MIREN', contrasena: 'la buena 123' }, { ip: '10.0.5.1' })
  assert.equal(r.estado, 429)
  assert.match(r.cuerpo.mensaje, /Espera unos minutos/)
})

test('muchos fallos a la vez contra una cuenta no se cuelan: pasan 10 y los demás esperan', async () => {
  await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Rafaga', contrasena: 'la buena 123' }, { ip: '10.0.13.1' })
  const respuestas = await Promise.all(
    Array.from({ length: 30 }, (_, i) => pedir('POST', '/api/sesion', { nombre: 'rafaga', contrasena: `mala ${i}` }, { ip: `10.0.14.${i}` })),
  )
  assert.equal(respuestas.filter((r) => r.estado === 401).length, 10)
  assert.equal(respuestas.filter((r) => r.estado === 429).length, 20)
  // Y desde una sola IP, como mucho 20 aunque lleguen todas a la vez.
  const unaIp = await Promise.all(
    Array.from({ length: 30 }, (_, i) => pedir('POST', '/api/sesion', { nombre: `nadie ${i}`, contrasena: 'x' }, { ip: '10.0.15.1' })),
  )
  assert.equal(unaIp.filter((r) => r.estado === 401).length, 20)
})

test('con una sesión, probar la contraseña actual también tiene límite por cuenta aunque cambie la IP', async () => {
  const t = (await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Robada', contrasena: 'la buena 123' }, { ip: '10.0.17.1' })).cuerpo.token
  for (let i = 0; i < 10; i++) {
    assert.equal((await pedir('POST', '/api/cuenta/contrasena', { actual: `mala ${i}`, nueva: 'otra buena 123' }, { token: t, ip: `10.0.18.${i}` })).estado, 403)
  }
  assert.equal((await pedir('DELETE', '/api/cuenta', { contrasena: 'la buena 123' }, { token: t, ip: '10.0.19.1' })).estado, 429)
  assert.equal((await pedir('POST', '/api/cuenta/contrasena', { actual: 'la buena 123', nueva: 'otra buena 123' }, { token: t, ip: '10.0.19.2' })).estado, 429)
})

test('los fallos al confirmar con la contraseña se ven en la actividad y bloquean aunque el servidor se reinicie', async () => {
  const { almacenListo } = await import('../server.js')
  const almacen = await almacenListo
  const t = (await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Confirma', contrasena: 'la buena 456' }, { ip: '10.0.21.1' })).cuerpo.token
  assert.equal((await pedir('POST', '/api/cuenta/nombre', { nombre: 'Otro', contrasena: 'mala' }, { token: t, ip: '10.0.21.2' })).estado, 403)
  assert.equal((await pedir('POST', '/api/cuenta/contrasena', { actual: 'mala', nueva: 'otra buena 456' }, { token: t, ip: '10.0.21.3' })).estado, 403)
  const { id } = await almacen.usuarioPorClave('confirma')
  assert.equal((await almacen.actividad(id, 10)).filter((a) => a.tipo === 'fallo').length, 2)
  // Con 10 fallos guardados (como si fueran de antes de un reinicio), ni con la buena.
  for (let i = 0; i < 8; i++) await almacen.anotar(id, 'fallo', 'Firefox en Windows', Date.now())
  assert.equal((await pedir('POST', '/api/sesiones/cerrar', { otras: true, contrasena: 'la buena 456' }, { token: t, ip: '10.0.21.4' })).estado, 429)
  // Restablecerla con la de registro sí deja: es la salida del dueño.
  assert.equal((await pedir('POST', '/api/cuenta/contrasena', { claveRegistro: 'clave de prueba', nueva: 'otra buena 456' }, { token: t, ip: '10.0.21.5' })).estado, 200)
})

test('entrar bien no gasta intentos, y un nombre enorme no se guarda como cuenta bloqueada', async () => {
  await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Constante', contrasena: 'la buena 123' }, { ip: '10.0.16.1' })
  for (let i = 0; i < 25; i++) {
    assert.equal((await pedir('POST', '/api/sesion', { nombre: 'constante', contrasena: 'la buena 123' }, { ip: '10.0.16.2' })).estado, 200)
  }
  const enorme = await pedir('POST', '/api/sesion', { nombre: 'ﷺ'.repeat(2000), contrasena: 'x' }, { ip: '10.0.16.3' })
  assert.equal(enorme.estado, 401)
})

test('sin sesión no hay datos, y solo la web propia puede llamar desde el navegador', async () => {
  assert.equal((await pedir('POST', '/api/sincronizar', { desde: 0 })).estado, 401)
  assert.equal((await pedir('POST', '/api/sincronizar', { desde: 0 }, { token: 'x'.repeat(43) })).estado, 401)
  const propia = await pedir('GET', '/api/salud', undefined, { origen: 'https://socios.jfl06studio.com' })
  assert.equal(propia.cabeceras.get('access-control-allow-origin'), 'https://socios.jfl06studio.com')
  const ajena = await pedir('GET', '/api/salud', undefined, { origen: 'https://malvada.example' })
  assert.equal(ajena.cabeceras.get('access-control-allow-origin'), null)
  assert.equal((await pedir('GET', '/api/no-existe')).estado, 404)
  assert.equal((await pedir('POST', '/api/sesion', undefined)).estado, 401)
})

const WEB = 'https://socios.jfl06studio.com'
/** "nombre=valor" de la cookie que pone la respuesta. */
const cookieDe = (r) => r.cabeceras.get('set-cookie')?.split(';')[0]

test('la web lleva la sesión en una cookie HttpOnly que su código no ve', async () => {
  const reg = await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Leire', contrasena: 'de-leire-123', modo: 'cookie' }, { ip: '10.0.7.1', origen: WEB })
  assert.equal(reg.estado, 201)
  assert.equal(reg.cuerpo.token, undefined)
  assert.equal(reg.cuerpo.nombre, 'Leire')
  const puesta = reg.cabeceras.get('set-cookie')
  assert.match(puesta, /^__Host-socios_sesion=[\w-]{43};/)
  for (const atributo of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(puesta.includes(atributo), atributo)
  assert.ok(!/Domain=/i.test(puesta))
  assert.equal(reg.cabeceras.get('access-control-allow-credentials'), 'true')

  const cookie = cookieDe(reg)
  assert.equal((await pedir('GET', '/api/cuenta', undefined, { cookie, origen: WEB })).cuerpo.nombre, 'Leire')
  const salir = await pedir('DELETE', '/api/sesion', undefined, { cookie, origen: WEB })
  assert.equal(salir.estado, 204)
  assert.match(salir.cabeceras.get('set-cookie'), /^__Host-socios_sesion=; Max-Age=0/)
  assert.equal((await pedir('GET', '/api/cuenta', undefined, { cookie })).estado, 401)

  // Una sesión de antes, con token, pasa a la cookie.
  const entrar = await pedir('POST', '/api/sesion', { nombre: 'leire', contrasena: 'de-leire-123' }, { ip: '10.0.7.2' })
  const paso = await pedir('POST', '/api/sesion/cookie', undefined, { token: entrar.cuerpo.token, origen: WEB })
  assert.equal(paso.estado, 204)
  assert.equal((await pedir('GET', '/api/cuenta', undefined, { cookie: cookieDe(paso) })).estado, 200)
})

test('lo que cambia algo solo se acepta desde la web, y las respuestas llevan cabeceras de seguridad', async () => {
  const reg = await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Unai', contrasena: 'de-unai-1234', modo: 'cookie' }, { ip: '10.0.8.1' })
  const cookie = cookieDe(reg)
  const ajena = await pedir('POST', '/api/cuenta/nombre', { nombre: 'Robado' }, { cookie, origen: 'https://malvada.example' })
  assert.equal(ajena.estado, 403)
  assert.equal(ajena.cuerpo.error, 'origen')
  assert.equal((await pedir('DELETE', '/api/sesion', undefined, { cookie, origen: 'https://jfl06studio.com' })).estado, 403)
  assert.equal((await pedir('GET', '/api/cuenta', undefined, { cookie })).cuerpo.nombre, 'Unai')

  const r = await pedir('GET', '/api/salud')
  assert.match(r.cabeceras.get('strict-transport-security'), /max-age=31536000/)
  assert.match(r.cabeceras.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.equal(r.cabeceras.get('x-frame-options'), 'DENY')
  assert.equal(r.cabeceras.get('cross-origin-resource-policy'), 'same-origin')
  assert.equal(r.cabeceras.get('referrer-policy'), 'no-referrer')
})

test('ver los dispositivos con sesión abierta y cerrarlos, y la actividad de la cuenta', async () => {
  const reg = await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Nerea', contrasena: 'de-nerea-123', dispositivo: 'Chrome en Android' }, { ip: '10.0.9.1' })
  const t = reg.cuerpo.token
  // Dos fallos de alguien que no sabe la contraseña: al entrar después, se avisa.
  await pedir('POST', '/api/sesion', { nombre: 'nerea', contrasena: 'no-es-esta', dispositivo: 'Firefox en Windows' }, { ip: '10.0.9.2' })
  await pedir('POST', '/api/sesion', { nombre: 'nerea', contrasena: 'tampoco-es', dispositivo: 'Firefox en Windows' }, { ip: '10.0.9.2' })
  const pc = await pedir('POST', '/api/sesion', { nombre: 'nerea', contrasena: 'de-nerea-123', dispositivo: 'Edge en Windows' }, { ip: '10.0.9.3' })
  assert.equal(pc.cuerpo.fallos, 2)
  const tablet = await pedir('POST', '/api/sesion', { nombre: 'nerea', contrasena: 'de-nerea-123', dispositivo: 'Safari en iPad' }, { ip: '10.0.9.4' })
  assert.equal(tablet.cuerpo.fallos, 0)

  const { sesiones } = (await pedir('GET', '/api/sesiones', undefined, { token: t })).cuerpo
  assert.equal(sesiones.length, 3)
  assert.equal(sesiones.filter((s) => s.actual).length, 1)
  assert.equal(sesiones.find((s) => s.actual).dispositivo, 'Chrome en Android')
  for (const s of sesiones) assert.match(s.id, /^[0-9a-f]{16}$/)

  // Cerrar una: esa queda fuera y las demás siguen.
  const delPc = sesiones.find((s) => s.dispositivo === 'Edge en Windows')
  assert.equal((await pedir('POST', '/api/sesiones/cerrar', { id: delPc.id }, { token: t })).estado, 400) // sin la contraseña
  assert.equal((await pedir('POST', '/api/sesiones/cerrar', { id: delPc.id, contrasena: 'de-nerea-123' }, { token: t })).estado, 204)
  assert.equal((await pedir('GET', '/api/cuenta', undefined, { token: pc.cuerpo.token })).estado, 401)
  assert.equal((await pedir('GET', '/api/cuenta', undefined, { token: tablet.cuerpo.token })).estado, 200)
  assert.equal((await pedir('POST', '/api/sesiones/cerrar', { id: delPc.id, contrasena: 'de-nerea-123' }, { token: t })).estado, 404)
  assert.equal((await pedir('POST', '/api/sesiones/cerrar', { id: sesiones.find((s) => s.actual).id, contrasena: 'de-nerea-123' }, { token: t })).estado, 400)
  // La de otra cuenta no se puede cerrar.
  const ajena = await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Ajeno', contrasena: 'de-ajeno-123' }, { ip: '10.0.9.5' })
  assert.equal((await pedir('POST', '/api/sesiones/cerrar', { id: sesiones.find((s) => s.dispositivo === 'Safari en iPad').id, contrasena: 'de-ajeno-123' }, { token: ajena.cuerpo.token })).estado, 404)

  // Todas las demás.
  assert.equal((await pedir('POST', '/api/sesiones/cerrar', { otras: true, contrasena: 'de-nerea-123' }, { token: t })).estado, 204)
  assert.equal((await pedir('GET', '/api/cuenta', undefined, { token: tablet.cuerpo.token })).estado, 401)
  assert.equal((await pedir('GET', '/api/sesiones', undefined, { token: t })).cuerpo.sesiones.length, 1)

  const { actividad } = (await pedir('GET', '/api/actividad', undefined, { token: t })).cuerpo
  assert.deepEqual(actividad.map((a) => a.tipo), ['cierre_otras', 'cierre_remoto', 'entrada', 'entrada', 'fallo', 'fallo', 'registro'])
  assert.equal(actividad[1].dispositivo, 'Edge en Windows')
  assert.equal(actividad[4].dispositivo, 'Firefox en Windows')
  assert.equal((await pedir('GET', '/api/actividad')).estado, 401)
})

// Hostinger (LiteSpeed lsnode) carga el punto de entrada con require(): un await de nivel superior lo tumbaría.
test('server.js se puede cargar con require(), como en Hostinger', () => {
  const r = spawnSync(process.execPath, ['-e', "require('./server.js'); process.exit(0)"], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PORT: '0', MYSQL_DATABASE: '', NODE_ENV: 'test' },
    encoding: 'utf8',
    timeout: 20_000,
  })
  assert.equal(r.status, 0, r.stderr)
})

// Un destino como «//» no es una URL: antes se lanzaba fuera del try y Node cerraba el proceso.
test('una dirección que no es una URL recibe un 400 y el servidor sigue en pie', async () => {
  const { port } = server.address()
  for (const destino of ['//', '/\\', '//:', '//[']) {
    const respuesta = await new Promise((resolver, fallar) => {
      let datos = ''
      const peticion = `GET ${destino} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`
      const s = connect(port, '127.0.0.1', () => s.write(peticion))
      s.on('data', (d) => (datos += d))
      s.on('end', () => resolver(datos))
      s.on('error', fallar)
    })
    assert.match(respuesta, /^HTTP\/1\.1 400 /, destino)
    assert.match(respuesta, /"error":"ruta"/, destino)
  }
  assert.equal((await pedir('GET', '/api/salud')).estado, 200)
})

// Los límites en memoria se pierden al reiniciar: los fallos guardados en la actividad de la cuenta siguen contando.
test('una cuenta con 10 fallos recientes guardados no deja entrar aunque el servidor se haya reiniciado', async () => {
  const { almacenListo } = await import('../server.js')
  const almacen = await almacenListo
  await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Iker', contrasena: 'de-iker-1234' }, { ip: '10.0.11.1' })
  const { id } = await almacen.usuarioPorClave('iker')
  // Como si fueran de antes del reinicio: en la actividad, pero no en el limitador en memoria.
  for (let i = 0; i < 10; i++) await almacen.anotar(id, 'fallo', 'Firefox en Windows', Date.now())
  assert.equal((await pedir('POST', '/api/sesion', { nombre: 'iker', contrasena: 'de-iker-1234' }, { ip: '10.0.11.2' })).estado, 429)
  // Bloqueada, no se apuntan más fallos; y aunque se apunten, no pasan de 20 ni echan lo demás.
  assert.equal((await pedir('POST', '/api/sesion', { nombre: 'iker', contrasena: 'otra-1234' }, { ip: '10.0.11.3' })).estado, 429)
  assert.equal((await almacen.actividad(id, 100)).filter((a) => a.tipo === 'fallo').length, 10)
  for (let i = 0; i < 30; i++) await almacen.anotar(id, 'fallo', 'Firefox en Windows', Date.now())
  const tipos = (await almacen.actividad(id, 100)).map((a) => a.tipo)
  assert.equal(tipos.filter((t) => t === 'fallo').length, 20)
  assert.ok(tipos.includes('registro'))
})

test('una contraseña cifrada con el scrypt de antes se vuelve a cifrar con el de ahora al entrar', async () => {
  const { scryptSync, randomBytes } = await import('node:crypto')
  const { almacenListo } = await import('../server.js')
  const almacen = await almacenListo
  await pedir('POST', '/api/registro', { claveRegistro: 'clave de prueba', nombre: 'Leire', contrasena: 'de-leire-1234' }, { ip: '10.0.12.1' })
  const u = await almacen.usuarioPorClave('leire')
  const sal = randomBytes(16)
  const hash = scryptSync('de-leire-1234', sal, 32, { N: 16384, r: 8, p: 1 })
  const vieja = ['scrypt', 16384, 8, 1, sal.toString('base64url'), hash.toString('base64url')].join('$')
  await almacen.cambiarContrasena(u.id, vieja)
  assert.equal((await pedir('POST', '/api/sesion', { nombre: 'leire', contrasena: 'de-leire-1234' }, { ip: '10.0.12.2' })).estado, 200)
  const nueva = (await almacen.usuarioPorClave('leire')).contrasena
  assert.match(nueva, /^scrypt\$32768\$8\$1\$/)
  assert.equal((await pedir('POST', '/api/sesion', { nombre: 'leire', contrasena: 'de-leire-1234' }, { ip: '10.0.12.2' })).estado, 200)
  // Si la han cambiado mientras tanto, la mejora no pisa la nueva.
  await almacen.mejorarContrasena(u.id, vieja, 'otra')
  assert.equal((await almacen.usuarioPorClave('leire')).contrasena, nueva)
})

test('pedir retos para entrar con llave tiene su propio límite por IP', async () => {
  for (let i = 0; i < 60; i++) assert.equal((await pedir('POST', '/api/sesion/llave/opciones', {}, { ip: '10.0.13.1' })).estado, 200)
  assert.equal((await pedir('POST', '/api/sesion/llave/opciones', {}, { ip: '10.0.13.1' })).estado, 429)
  assert.equal((await pedir('POST', '/api/sesion/llave/opciones', {}, { ip: '10.0.13.2' })).estado, 200)
})
