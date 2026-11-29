import nodemailer from "nodemailer";

interface DatosNotificacion {
  id: string;
  nombre: string;
  contacto: string;
  descripcion: string | null;
  fecha: string;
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
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD,
      },
    });

    await transporte.sendMail({
      from: `"Dato Seguro Digital" <${process.env.GMAIL_USER}>`,
      to: process.env.ADMIN_EMAIL,
      subject: `Nueva solicitud recibida — ${datos.nombre}`,
      text: [
        "Nueva solicitud recibida en datosegurodigital.com",
        "",
        `Nombre: ${datos.nombre}`,
        `Contacto: ${datos.contacto}`,
        `Descripción: ${datos.descripcion ?? "(sin descripción)"}`,
        `Fecha: ${datos.fecha}`,
        `ID: ${datos.id}`,
        "",
        "Ingresa al panel administrativo para gestionarla: https://datosegurodigital.com/admin",
      ].join("\n"),
    });

    return true;
  } catch (error) {
    console.error("No se pudo enviar la notificación por correo:", error);
    return false;
  }
}
