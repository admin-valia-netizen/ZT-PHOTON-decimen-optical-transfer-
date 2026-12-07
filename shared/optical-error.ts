import { MAX_FILE_LABEL } from "./protocol";
import { MAX_SNIPPET_LABEL } from "./snippet";

// Translate protocol errors at the UI boundary. The wire format, validation
// and original error messages remain available to the underlying engine.
const messages = new Map([
  ["Choose a non-empty file.", "Selecciona un archivo con contenido."],
  [`Files are limited to ${MAX_FILE_LABEL} in this browser build.`, `El límite por archivo es de ${MAX_FILE_LABEL}.`],
  ["The file name or media type is too long.", "El nombre o el tipo del archivo es demasiado largo."],
  ["The recovered file expands past its declared length.", "El archivo descomprimido supera el tamaño declarado."],
  ["The recovered file header is incomplete.", "La cabecera del archivo está incompleta."],
  ["The recovered file header is invalid.", "La cabecera del archivo no es válida."],
  ["The recovered file uses unsupported compression.", "El archivo usa un formato de compresión incompatible."],
  ["The recovered file length does not match its header.", "El tamaño recibido difiere del declarado en la cabecera."],
  ["The recovered gzip payload is incomplete.", "Los datos comprimidos están incompletos."],
  ["The gzip payload length does not match its file header.", "El tamaño gzip difiere del declarado en la cabecera."],
  ["The decompressed file length does not match its header.", "El tamaño descomprimido difiere del declarado en la cabecera."],
  ["Paste or type some text before sending.", "Pega o escribe texto para enviarlo."],
  [`Text snippets are limited to ${MAX_SNIPPET_LABEL}.`, `El límite de texto es de ${MAX_SNIPPET_LABEL}.`],
  ["This stream is not a text snippet.", "La transferencia no contiene texto."],
  ["The recovered snippet is not valid UTF-8.", "El texto recibido no es UTF-8 válido."],
]);

export function opticalError(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    const translation = messages.get(error.message);
    if (translation) return translation;
  }
  console.error(error);
  return fallback;
}
