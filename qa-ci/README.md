# Comprobación de una vista protegida en Vercel

El empaquetado copia solo el menú, los estilos, los scripts y la licencia a public. El endpoint api/config se despliega como función independiente. Los tests, las migraciones y los archivos de operación quedan fuera del directorio público.

La comprobación es opcional. Requiere la rama de auditoría y una compilación de tipo preview. Un marcador local versionado llamado qa-ci/verify-once habilita la comprobación para la revisión que lo incluye. El marcador se retira después de recoger las evidencias. No se fija una dependencia de la disponibilidad de una URL histórica para todas las compilaciones futuras.

Para una nueva ejecución, validar en Vercel el proyecto, la rama, el commit y el destino del despliegue de referencia. Actualizar la URL inmutable revisada en verify.cjs si corresponde. Nunca tomar esa dirección de parámetros del visitante. El proceso usa la identidad OIDC del mismo proyecto exclusivamente contra las rutas permitidas de ese origen, sin redirecciones. La identidad no se reenvía a Supabase, a proveedores de recursos ni al navegador.

Chromium renderiza las respuestas originales del despliegue con su política de contenido. Las peticiones de negocio van a Supabase QA. El ensayo compara los recursos, verifica los catálogos, conserva el carrito tras recargar, comprueba el bloqueo del pedido sin QR y abre los tres formularios de acceso. No crea operadores ni confirma pedidos. Las pruebas de servicio con identidades ficticias se encuentran en tests/integration.cjs y utilizan exclusivamente un entorno local desechable.
