import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { obtenerIp, permitir } from "@/lib/rate-limit";
import { registrarEnGoogleSheets } from "@/lib/integrations/google-sheets";
import { notificarNuevaSolicitud } from "@/lib/integrations/correo";

const VERSION_AUTORIZACION = "web-consent-v1.0";

const TEXTO_AUTORIZACION =
  "Declaro que he leído la Política de Tratamiento de Datos Personales de Dato Seguro Digital y autorizo, de manera libre, previa, expresa e informada, el tratamiento de mis datos personales para las finalidades allí informadas.";

const MAX_BODY_BYTES = 10_000;

// Máximo 5 solicitudes por IP cada 60 minutos.
const LIMITE_SOLICITUDES = 5;
const VENTANA_LIMITE_MS = 60 * 60 * 1000;

// Si Supabase no responde en este tiempo, se aborta y se usa el respaldo.
const TIMEOUT_SUPABASE_MS = 6000;

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SECRET_KEY;

const supabase =
  supabaseUrl && supabaseKey
    ? createClient(supabaseUrl, supabaseKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
        global: {
          fetch: (input, init) =>
            fetch(input, {
              ...init,
              signal: AbortSignal.timeout(TIMEOUT_SUPABASE_MS),
            }),
        },
      })
    : null;

function textoValido(
  value: unknown,
  minimo: number,
  maximo: number,
): value is string {
  return (
    typeof value === "string" &&
    value.trim().length >= minimo &&
    value.trim().length <= maximo
  );
}

interface DatosSolicitud {
  nombre: string;
  contacto: string;
  descripcion: string | null;
  version_autorizacion: string;
  consentimiento: true;
  consentimiento_registrado_en: string;
}

/**
 * Plan B cuando Supabase no responde: guarda la solicitud en el Google Sheets
 * de Dato Seguro y avisa por correo. Devuelve true si funcionó al menos uno de
 * los dos (fila en Sheets o correo enviado). El id lleva el prefijo "respaldo-"
 * para poder identificar después qué solicitudes no pasaron por Supabase y
 * cargarlas cuando se recupere.
 */
async function guardarEnRespaldo(datos: DatosSolicitud): Promise<boolean> {
  const registro = {
    id: `respaldo-${randomUUID()}`,
    nombre: datos.nombre,
    contacto: datos.contacto,
    descripcion: datos.descripcion,
    fecha: new Date().toISOString(),
    version_autorizacion: datos.version_autorizacion,
    consentimiento: datos.consentimiento,
    consentimiento_registrado_en: datos.consentimiento_registrado_en,
  };

  const [sheets, correo] = await Promise.allSettled([
    registrarEnGoogleSheets(registro),
    notificarNuevaSolicitud(registro),
  ]);

  return (
    (sheets.status === "fulfilled" && sheets.value) ||
    (correo.status === "fulfilled" && correo.value)
  );
}

function respuestaExito() {
  return NextResponse.json(
    { ok: true, mensaje: "Tu solicitud fue recibida correctamente." },
    { status: 201 },
  );
}

export async function POST(request: Request) {
  const ip = obtenerIp(request);
  const limite = permitir(ip, LIMITE_SOLICITUDES, VENTANA_LIMITE_MS);

  if (!limite.ok) {
    const segundos = Math.max(1, Math.ceil(limite.reintentarEnMs / 1000));
    return NextResponse.json(
      {
        ok: false,
        mensaje: "Has enviado demasiadas solicitudes. Inténtalo más tarde.",
      },
      {
        status: 429,
        headers: { "Retry-After": String(segundos) },
      },
    );
  }

  // Limitar el tamaño del cuerpo de la solicitud.
  const contentLength = Number(request.headers.get("content-length") ?? 0);

  if (contentLength > MAX_BODY_BYTES) {
    return NextResponse.json(
      { ok: false, mensaje: "La solicitud supera el tamaño permitido." },
      { status: 413 },
    );
  }

  let rawBody: string;

  try {
    rawBody = await request.text();
  } catch {
    return NextResponse.json(
      { ok: false, mensaje: "No fue posible leer la solicitud." },
      { status: 400 },
    );
  }

  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return NextResponse.json(
      { ok: false, mensaje: "La solicitud supera el tamaño permitido." },
      { status: 413 },
    );
  }

  let body: unknown;

  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json(
      { ok: false, mensaje: "La solicitud no tiene un formato válido." },
      { status: 400 },
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { ok: false, mensaje: "Datos inválidos." },
      { status: 400 },
    );
  }

  const data = body as Record<string, unknown>;

  if (
    !textoValido(data.nombre, 2, 100) ||
    !textoValido(data.contacto, 5, 150) ||
    (data.descripcion !== undefined &&
      data.descripcion !== null &&
      data.descripcion !== "" &&
      !textoValido(data.descripcion, 1, 1500))
  ) {
    return NextResponse.json(
      {
        ok: false,
        mensaje: "Revisa el nombre, el contacto y la descripción.",
      },
      { status: 400 },
    );
  }

  if (
    data.consentimiento !== true ||
    data.version_autorizacion !== VERSION_AUTORIZACION
  ) {
    return NextResponse.json(
      {
        ok: false,
        mensaje: "Debes aceptar la autorización vigente para continuar.",
      },
      { status: 400 },
    );
  }

  const datos: DatosSolicitud = {
    nombre: data.nombre.trim(),
    contacto: data.contacto.trim(),
    descripcion:
      typeof data.descripcion === "string" && data.descripcion.trim()
        ? data.descripcion.trim()
        : null,
    version_autorizacion: VERSION_AUTORIZACION,
    consentimiento: true,
    consentimiento_registrado_en: new Date().toISOString(),
  };

  // Error genérico: solo se muestra si fallan Supabase, Sheets Y el correo.
  const errorServicio = () =>
    NextResponse.json(
      {
        ok: false,
        mensaje: "No pudimos registrar la solicitud. Inténtalo más tarde.",
      },
      { status: 503 },
    );

  if (!supabase) {
    console.error("Supabase no está configurado; usando respaldo.");
    return (await guardarEnRespaldo(datos)) ? respuestaExito() : errorServicio();
  }

  let solicitudGuardada: { id: string; fecha_registro: string | null } | null =
    null;

  try {
    const { data: inserted, error } = await supabase
      .from("solicitudes_dsd")
      .insert({
        nombre: datos.nombre,
        contacto: datos.contacto,
        descripcion: datos.descripcion,
        version_autorizacion: datos.version_autorizacion,
        consentimiento: datos.consentimiento,
        texto_autorizacion: TEXTO_AUTORIZACION,
        consentimiento_registrado_en: datos.consentimiento_registrado_en,
      })
      .select("id, fecha_registro")
      .single();

    if (error) {
      // No registrar datos personales ni mensajes internos del proveedor.
      console.error("Error al registrar solicitud en Supabase:", error.code);
    } else {
      solicitudGuardada = inserted;
    }
  } catch {
    console.error("Supabase no respondió; usando respaldo.");
  }

  // Supabase falló: Sheets + correo son el plan B. El usuario ve éxito si
  // funcionó al menos uno de los dos; error solo si fallaron ambos.
  if (!solicitudGuardada) {
    return (await guardarEnRespaldo(datos)) ? respuestaExito() : errorServicio();
  }

  // Flujo normal: guardada en Supabase; Sheets y correo son copia y aviso.
  const fecha = solicitudGuardada.fecha_registro ?? new Date().toISOString();

  await Promise.allSettled([
    registrarEnGoogleSheets({ id: solicitudGuardada.id, ...datos, fecha }),
    notificarNuevaSolicitud({ id: solicitudGuardada.id, ...datos, fecha }),
  ]);

  return respuestaExito();
}
