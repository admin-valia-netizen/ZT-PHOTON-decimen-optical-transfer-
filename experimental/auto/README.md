# ZT PHOTON · Ajuste automático experimental

Esta prueba vive en /experimental/auto/ y conserva sin cambios los motores y las páginas comerciales originales. Solo se añade una entrada de compilación de Vite.

## Uso en dos dispositivos

1. Abre la página experimental HTTPS en ambos teléfonos y elige Emisor en uno y Receptor en el otro.
2. Activa primero la cámara del receptor. Coloca el QR completo en su campo de visión y apoya ambos teléfonos.
3. Inicia la calibración del emisor. Recorre siete perfiles, aproximadamente 49 segundos. Mantén la pestaña visible.
4. El receptor presenta los resultados y un QR de respuesta. Gira el emisor hacia ese QR y pulsa «Escanear respuesta del receptor».
5. El emisor aplica el perfil elegido a la herramienta habitual. En el receptor pulsa «Abrir herramienta habitual». Las herramientas conservan el control de acceso existente; inicia sesión si se solicita.
6. Selecciona el archivo en el emisor y activa la recepción habitual. Comprueba SHA-256 y mide el tiempo total.

El QR de respuesta contiene únicamente un identificador de prueba y un índice de perfil. No contiene archivos ni credenciales. Si no hay lecturas suficientes, se pide repetir la prueba. La respuesta debe corresponder a la sesión del emisor.

## Alcance

Se prueban bytes por fotograma y FPS de emisión, con corrección L y tamaño 900 al aplicar el perfil. El receptor de calibración solicita 1280, 30 FPS y dos lectores; el navegador puede negociar otros valores. El perfil ganador maximiza la tasa estimada de fotogramas distintos decodificados entre los perfiles con cobertura suficiente. La medida es aproximada, no una garantía de máximo global. La transferencia real puede variar.

La calibración usa QR sintéticos de tamaño equivalente. No modifica el protocolo de archivos ni sustituye la verificación de integridad. Para comparar resultados, repite con el mismo archivo y posición. La cámara exige HTTPS o localhost. La primera carga requiere acceso a la página; la disponibilidad sin conexión de esta ruta depende de la caché del navegador.

## Verificación de lógica

Desde la raíz: `node --test experimental/auto/tuning.test.mjs`. Compila con `npm run build`. La prueba física con dos teléfonos queda pendiente de validar.

