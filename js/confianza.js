// Trusted Types (la CSP de .htaccess: require-trusted-types-for 'script'; trusted-types socios). Con ella, el navegador
// no deja meter HTML en la página (innerHTML y demás) ni cargar scripts por URL si no pasan por esta política, la
// única que puede existir. Así, aunque algún día se colara código, no tendría cómo inyectar HTML ni scripts.
//
// El HTML de la app sale de plantillas del propio código; lo que escribe el usuario (nombres, notas…) va siempre
// escapado con esc() (formato.js) antes de entrar en ellas. Regla: nunca asignar una cadena a innerHTML directamente;
// usar html() de componentes.js o htmlConfiable().
//
// Por si algún día faltara un esc(), la política no se fía a ciegas: revisa cada etiqueta y rechaza lo que podría
// ejecutar código (manejadores on…, javascript:, <script>, <iframe>, srcdoc…). Las plantillas de la app no usan nada
// de eso, así que con esc() nunca salta; sin él, el componente no se pinta (y el error llega a la vigilancia) en vez de
// ejecutar lo que se hubiera colado.
//
// En los navegadores sin Trusted Types (Firefox y Safari antiguos), las funciones devuelven la cadena tal cual.

// Etiquetas que cargan o ejecutan algo, o que en SVG pueden poner un atributo peligroso sin escribirlo (animate, set).
const ETIQUETAS_PROHIBIDAS =
  /^(script|iframe|frame|frameset|object|embed|base|meta|link|portal|template|math|animate|animatemotion|animatetransform|set|use|foreignobject|discard)$/i;
// Una etiqueta entera: los valores entre comillas pueden llevar `>` (esc() no deja que lo escrito por el usuario cierre
// las comillas, pero una plantilla sin esc() sí podría).
const ETIQUETA = /<\/?([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
// Dentro de una etiqueta, sin los valores entre comillas: un atributo on…, srcdoc, formaction o xlink:href (también
// pegado a las comillas del anterior, como en src="x"onerror=…), o javascript: en un valor sin comillas.
const ATRIBUTO_PELIGROSO = /[\s/"'](on[a-z]+|srcdoc|formaction|xlink:href)\s*=|javascript:/i;
// Los atributos que son una URL o la cambian: su valor no puede empezar por un esquema que ejecute código ni llevar
// entidades (&#106;avascript: es javascript: para el navegador). Las plantillas de la app no ponen ninguno con &.
const ATRIBUTO_URL = /[\s/"'](href|src|action|data|poster|background|ping|values|to|from|by)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const URL_PELIGROSA = /^\s*(javascript|vbscript|data:text\/html)|&/i;

/** Lanza un error si [texto] trae algo que podría ejecutar código; si no, lo devuelve igual. */
export function revisarHtml(texto) {
  const html = String(texto);
  for (const [etiqueta, nombre] of html.matchAll(ETIQUETA)) {
    if (ETIQUETAS_PROHIBIDAS.test(nombre)) throw new TypeError(`HTML bloqueado: <${nombre}>`);
    const sinValores = etiqueta.replace(/"[^"]*"|'[^']*'/g, '""');
    if (ATRIBUTO_PELIGROSO.test(sinValores)) throw new TypeError(`HTML bloqueado en <${nombre}>`);
    for (const [, , valor] of etiqueta.matchAll(ATRIBUTO_URL)) {
      if (URL_PELIGROSA.test(valor.replace(/^["']|["']$/g, ''))) throw new TypeError(`URL bloqueada en <${nombre}>`);
    }
  }
  // Un comentario o un <! puede esconder una etiqueta a la revisión de arriba.
  if (/<!/.test(html)) throw new TypeError('HTML bloqueado: comentario o declaración');
  return html;
}

const politica = globalThis.trustedTypes?.createPolicy('socios', {
  createHTML: revisarHtml,
  // Solo scripts de la propia web (el service worker).
  createScriptURL: (direccion) => {
    const url = new URL(direccion, location.href);
    if (url.origin !== location.origin) throw new TypeError(`Script de otro origen bloqueado: ${url.origin}`);
    return url.href;
  }
});

/** Para innerHTML: una plantilla del código, con lo del usuario ya escapado con esc(). */
export const htmlConfiable = (texto) => (politica ? politica.createHTML(texto) : texto);

/** Para registrar el service worker. */
export const urlScriptConfiable = (direccion) => (politica ? politica.createScriptURL(direccion) : direccion);
