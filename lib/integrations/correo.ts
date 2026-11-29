import nodemailer from "nodemailer";

const TIMEOUT_CORREO_MS = 8000;

interface DatosNotificacion {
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
    process.env.GMAIL_USER &&
      process.env.GMAIL_APP_PASSWORD &&
      process.env.ADMIN_EMAIL,
  );
}

/**
 * Envía un correo de notificación al admin cuando llega una solicitud nueva.
 * Devuelve `true` solo si Gmail aceptó el mensaje, y `false` si no (correo sin
 * configurar o error); nunca lanza. Si Supabase está caído, quien la llama usa
 * este resultado para decidir si la solicitud quedó respaldada.
 */
export async function notificarNuevaSolicitud(datos: DatosNotificacion): Promise<boolean> {
  if (!clienteConfigurado()) return false;

  try {
    const transporte = nodemailer.createTransport({
      service: "gmail",
      connectionTimeout: TIMEOUT_CORREO_MS,
      greetingTimeout: TIMEOUT_CORREO_MS,
      socketTimeout: TIMEOUT_CORREO_MS,
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD,
      },
    });

    const prefijoAsunto = datos.id.startsWith("respaldo-")
      ? "[RESPALDO - cargar a mano] "
      : "";

    await transporte.sendMail({
      from: `"Dato Seguro Digital" <${process.env.GMAIL_USER}>`,
      to: process.env.ADMIN_EMAIL,
      subject: `${prefijoAsunto}Nueva solicitud recibida — ${datos.nombre}`,
      text: [
        "Nueva solicitud recibida en datosegurodigital.com",
        "",
        `Nombre: ${datos.nombre}`,
        `Contacto: ${datos.contacto}`,
        `Descripción: ${datos.descripcion ?? "(sin descripción)"}`,
        `Fecha: ${datos.fecha}`,
        `ID: ${datos.id}`,
        "",
        "Evidencia de consentimiento:",
        `version_autorizacion: ${datos.version_autorizacion ?? "(sin dato)"}`,
        `consentimiento: ${datos.consentimiento ?? "(sin dato)"}`,
        `consentimiento_registrado_en: ${datos.consentimiento_registrado_en ?? "(sin dato)"}`,
        "",
        "Ingresa al panel administrativo para gestionarla: https://datosegurodigital.com/admin",
      ].join("\n"),
    });

    return true;
  } catch (error) {
    // Solo el código: el mensaje de error puede incluir direcciones de correo.
    const codigo =
      error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code
        : "desconocido";
    console.error("No se pudo enviar la notificación por correo:", codigo);
    return false;
  }
}
