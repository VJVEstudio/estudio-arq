const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000/api';

let accessToken = null;
let renovando   = null;

export function setAccessToken(token) { accessToken = token; }
export function clearAccessToken() { accessToken = null; }
export function getAccessToken() { return accessToken; }

// Una sola renovación a la vez: si llegan varias juntas, comparten la misma.
// (El backend invalida el refresh token usado, así que dos renovaciones en paralelo
// hacían que la segunda fallara y cerrara la sesión.)
export async function renovarToken() {
  if (renovando) return renovando;
  renovando = (async () => {
    // Pequeño margen para agrupar renovaciones que lleguen casi al mismo tiempo
    await new Promise(r => setTimeout(r, 50));
    const res = await fetch(`${BASE_URL}/auth/refresh`, {
      method: 'POST', credentials: 'include',
    });
    if (!res.ok) throw new Error('No se pudo renovar el token');
    const data = await res.json();
    accessToken = data.accessToken;
    return accessToken;
  })();
  try {
    return await renovando;
  } finally {
    renovando = null;
  }
}

export async function api(endpoint, opts = {}) {
  const hacerPeticion = async (token) => {
    // Con FormData (archivos) el navegador arma el Content-Type; no se convierte a JSON
    const esForm = typeof FormData !== 'undefined' && opts.body instanceof FormData;
    const headers = {
      ...(esForm ? {} : { 'Content-Type': 'application/json' }),
      ...(opts.headers || {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
    return fetch(`${BASE_URL}${endpoint}`, {
      ...opts, credentials: 'include', headers,
      body: opts.body ? (esForm ? opts.body : JSON.stringify(opts.body)) : undefined,
    });
  };

let res = await hacerPeticion(accessToken);
  if (res.status === 401) {
    // Intentamos renovar ante cualquier 401 (token expirado, ausente, o inválido),
    // no solo cuando el backend marca explícitamente TOKEN_EXPIRED.
    try {
      const nuevoToken = await renovarToken();
      res = await hacerPeticion(nuevoToken);
    } catch {
      clearAccessToken();
      window.dispatchEvent(new Event('auth:logout'));
      throw new Error('Sesión expirada. Por favor, iniciá sesión nuevamente.');
    }
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Error del servidor' }));
    throw new Error(err.error || 'Error desconocido');
  }

  if (res.status === 204) return null;
  if (opts.crudo) return res;
  return res.json();
}

export const get   = (url, opts) => api(url, { ...opts, method: 'GET' });
export const post  = (url, body) => api(url, { method: 'POST',  body });
export const put   = (url, body) => api(url, { method: 'PUT',   body });
export const patch = (url, body) => api(url, { method: 'PATCH', body });
export const del   = (url)       => api(url, { method: 'DELETE' });
// Envía un FormData (por ejemplo, un mensaje con fotos)
export const enviarForm = (url, formData) => api(url, { method: 'POST', body: formData });

// Pide un archivo (por ejemplo, un PDF) con la sesión actual y lo descarga
export async function descargarPost(url, body, nombre) {
  return descargar(url, { method: 'POST', body }, nombre);
}
export async function descargarGet(url, nombre) {
  return descargar(url, { method: 'GET' }, nombre);
}
async function descargar(url, opciones, nombre) {
  const res = await api(url, { ...opciones, crudo: true });
  const blob = await res.blob();
  const enlace = document.createElement('a');
  enlace.href = URL.createObjectURL(blob);
  enlace.download = nombre;
  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();
  setTimeout(() => URL.revokeObjectURL(enlace.href), 10000);
}
