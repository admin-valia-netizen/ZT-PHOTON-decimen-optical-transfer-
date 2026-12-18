# ZT PHOTON · receptor experimental

Ruta de prueba: /receive-fast/. Requiere la autorización habitual del dispositivo.
El emisor y el protocolo de transferencia permanecen sin cambios.

La captura usa una zona cuadrada central del 82 % del lado menor de la imagen.
Cada cuarto fotograma enviado al decodificador usa la imagen completa. Si pasan
más de 1000 ms sin una trama válida se usa la imagen completa hasta recuperar
la señal. Se mantienen ZXing WASM, los procesos de lectura, la reconstrucción
y la verificación SHA-256 existentes.

## Prueba comparativa

Usar el mismo archivo, emisor, distancia, luz y ajustes de cámara en /receive/
y /receive-fast/. Registrar tiempo total, velocidad final y SHA-256. Repetir
tres veces por ruta. Esta variante puede ser más lenta si el QR queda fuera
del centro o si el coste dominante está en otra etapa. No hay medición física
de mejora todavía.

## Verificación de desarrollo

Pruebas de geometría y recuperación en tests/fast-region.test.ts. Se comprobó
la compilación aislada del receptor con Vite y ZXing. La compilación completa
debe comprobarse en el despliegue de vista previa.
