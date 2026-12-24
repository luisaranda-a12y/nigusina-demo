# Comprobación de una vista protegida en Vercel

El empaquetado copia solo el menú, los estilos, los scripts y la licencia a public. El endpoint api/config se despliega como función independiente. Los tests, las migraciones y los archivos de operación quedan fuera del directorio público.

La comprobación es opcional. Requiere la rama de auditoría y una compilación de tipo preview. Un marcador local versionado llamado qa-ci/verify-once habilita la comprobación para la revisión que lo incluye. El marcador se retira después de recoger las evidencias. No se fija una dependencia de la disponibilidad de una URL histórica para todas las compilaciones futuras.

Para una nueva ejecución, validar en Vercel el proyecto, la rama, el commit y el destino del despliegue de referencia. Actualizar la URL inmutable revisada en verify.cjs si corresponde. Nunca tomar esa dirección de parámetros del visitante. El proceso usa la identidad OIDC del mismo proyecto exclusivamente contra las rutas permitidas de ese origen, sin redirecciones. La identidad no se reenvía a Supabase, a proveedores de recursos ni al navegador.

Chromium renderiza las respuestas originales del despliegue con su política de contenido. Las peticiones de negocio van a Supabase QA. El ensayo compara los recursos, verifica los catálogos, conserva el carrito tras recargar, comprueba el bloqueo del pedido sin QR y abre los tres formularios de acceso. Sin perfiles temporales, el ensayo termina en los formularios.

## Recorrido con perfiles de prueba

Solo para una comprobación autorizada en QA, se pueden utilizar tres cuentas desechables con permisos de comercial, propietario y cocina. El archivo orders.cjs espera el menú ficticio de NIGUSINA, la mesa 5 libre y un total de 46,55. Decodifica el QR que genera Administración, verifica su destino y realiza dos rondas, el servicio y el cierre simulado. Se debe preparar únicamente para este ensayo la variable sensible QA_E2E_PROFILES, limitada al preview de la rama de auditoría. Nunca publicar ni registrar las contraseñas, los códigos de mesa ni los tokens.

Al terminar o cancelar, retirar el marcador, revocar las tres membresías de prueba, invalidar el acceso a sus cuentas, cerrar las sesiones, comprobar los tokens de renovación y sobrescribir la variable con DISABLED. Confirmar que los permisos de los perfiles originales quedan intactos. No reutilizar las cuentas temporales.

## Pruebas locales

Con jsqr disponible, ejecutar `node tests/qr.cjs` en la raíz del repositorio para comprobar la lectura en las diez versiones admitidas y en los tamaños de pantalla y descarga. El recorrido de servicio de tests/integration.cjs utiliza exclusivamente un entorno desechable local.
