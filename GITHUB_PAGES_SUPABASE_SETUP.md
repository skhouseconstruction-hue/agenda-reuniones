# Configuración de GitHub Pages y Supabase Auth

URL prevista del sitio:
`https://skhouseconstruction-hue.github.io/agenda-reuniones/`

URL de acceso:
`https://skhouseconstruction-hue.github.io/agenda-reuniones/acceso.html`

Después de integrar esta rama en `main`, abre GitHub → Settings → Pages y selecciona **GitHub Actions** como método de publicación. La pantalla no se publica antes de integrar la PR.

En Supabase Dashboard → Authentication → URL Configuration configura:

- Site URL: `https://skhouseconstruction-hue.github.io/agenda-reuniones/`
- Redirect URLs: `https://skhouseconstruction-hue.github.io/agenda-reuniones/**`

Guarda la configuración. El enlace de recuperación regresará a la URL actual de `acceso.html`. La pantalla procesa el evento `PASSWORD_RECOVERY` y permite guardar una contraseña nueva.

La configuración de Pages y Auth requiere permisos de propietario y debe completarse desde los respectivos paneles. No se guardan contraseñas ni claves secretas en el repositorio.
