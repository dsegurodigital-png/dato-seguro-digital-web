import { JWT } from "google-auth-library";

// Plazo máximo de cada llamada a Google (token, nombre de la hoja y append).
const TIMEOUT_SHEETS_MS = 8000;

export interface FilaSolicitud {
  id: string;
  nombre: string;
  contacto: string;
  descripcion: string | null;
  fecha: string;
  version_autorizacion?: string;
  consentimiento?: boolean;
  consentimiento_registrado_en?: string;
}

function clienteConfigurado(): boolean {
  return Boolean(
    process.env.GOOGLE_SHEETS_CLIENT_EMAIL &&
      process.env.GOOGLE_SHEETS_PRIVATE_KEY &&
      process.env.GOOGLE_SHEETS_SPREADSHEET_ID,
  );
}

/**
 * Determina el nombre real de la pestaña a usar. Si GOOGLE_SHEETS_SHEET_NAME
 * está configurado, se respeta tal cual. Si no, se detecta automáticamente
 * leyendo la primera pestaña de la hoja de cálculo.
 */
async function obtenerNombreHoja(
  spreadsheetId: string,
  token: string,
): Promise<string> {
  const configurado = process.env.GOOGLE_SHEETS_SHEET_NAME?.trim();
  if (configurado) return configurado;

  const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties.title`;

  const respuesta = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TIMEOUT_SHEETS_MS),
  });

  if (!respuesta.ok) {
    throw new Error(`No se pudo leer la hoja de cálculo (${respuesta.status}).`);
  }

  const datos = (await respuesta.json()) as {
    sheets?: Array<{ properties?: { title?: string } }>;
  };

  const primera = datos.sheets?.[0]?.properties?.title;

  if (!primera) {
    throw new Error("La hoja de cálculo no tiene ninguna pestaña.");
  }

  return primera;
}

/**
 * Agrega una fila a la hoja de cálculo de Dato Seguro con los datos de la
 * solicitud. Sirve como respaldo cuando Supabase está caído: devuelve `true`
 * solo si la fila quedó realmente guardada, y `false` si no (Sheets sin
 * configurar o error), para que quien la llama pueda decidir qué responder.
 *
 * Los valores se escriben con `RAW` para que nada de lo que escriba el
 * usuario (por ejemplo, un texto que empiece por "=") se interprete como
 * fórmula en la hoja.
 */
export async function registrarEnGoogleSheets(
  fila: FilaSolicitud,
): Promise<boolean> {
  if (!clienteConfigurado()) return false;

  try {
    const auth = new JWT({
      email: process.env.GOOGLE_SHEETS_CLIENT_EMAIL,
      key: process.env.GOOGLE_SHEETS_PRIVATE_KEY?.replace(/\\n/g, "\n"),
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
      // `signal` y no `timeout`: la librería reintenta y reinicia `timeout` en
      // cada intento; la señal es un único plazo para todos.
      transporterOptions: { signal: AbortSignal.timeout(TIMEOUT_SHEETS_MS) },
    });

    const { token } = await auth.getAccessToken();

    if (!token) {
      throw new Error("No se obtuvo token de acceso para Google Sheets.");
    }

    const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID as string;
    const nombreHoja = await obtenerNombreHoja(spreadsheetId, token);

    const rango = encodeURIComponent(`'${nombreHoja}'!A:H`);
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${rango}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;

    const respuesta = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(TIMEOUT_SHEETS_MS),
      body: JSON.stringify({
        values: [
          [
            fila.fecha,
            fila.nombre,
            fila.contacto,
            fila.descripcion ?? "",
            fila.id,
            fila.version_autorizacion ?? "",
            fila.consentimiento ?? "",
            fila.consentimiento_registrado_en ?? "",
          ],
        ],
      }),
    });

    if (!respuesta.ok) {
      // Solo el código: el detalle puede incluir datos de la solicitud.
      throw new Error(`Sheets API respondió ${respuesta.status}.`);
    }

    return true;
  } catch (error) {
    console.error(
      "No se pudo registrar la solicitud en Google Sheets:",
      error instanceof Error ? error.message : "error desconocido",
    );
    return false;
  }
}
