# Guía de Prueba Manual — Acceso Público de Solo Lectura

Esta guía describe cómo probar en local la rama `feature/acceso-publico` contra una **rama TEMPORAL de Neon** copiada de producción, sin exponer secretos, sin enviar correos reales ni tocar Cloudflare R2 real.

> [!CAUTION]
> **Reglas obligatorias de seguridad:**
> - **Nunca** uses las cadenas de conexión de la base de producción ni leas o compartas `server/.env`.
> - Creá una rama **temporal** en Neon con **vencimiento automático de al menos 7 días** para evitar que quede activa por olvido.
> - **Compará el hostname (`ep-...`)** de la rama temporal contra producción antes de levantar el backend: si coincide o dudás, abortá de inmediato.
> - **Omití** toda variable de correo real (`EMAIL_PROVIDER`, `RESEND_API_KEY`, `BREVO_API_KEY`, `ADMIN_NOTIFICATION_EMAIL`) y de almacenamiento R2 (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`).
> - Al terminar la prueba, **borrá la rama temporal en Neon**.

> [!NOTE]
> **Esta funcionalidad NO agrega migraciones SQL:** `server/drizzle/` no tiene archivos nuevos respecto de `origin/master` (`a5e21cf`). Si la rama temporal parte de producción actualizada, no requiere correr `db:migrate`.

---

## 1. Preparar la rama temporal en Neon y `server/.env` local

1. En el panel de **Neon**, creá una rama desde `production` (por ejemplo `test-acceso-publico`) configurando **Expires in: 7 days** (mínimo 7 días).
2. Copiá las dos URLs de esa rama temporal:
   - **Pooled (`-pooler`)** -> `DATABASE_URL`
   - **Direct (sin `-pooler`)** -> `DIRECT_URL`
3. Verificá que el endpoint `ep-...` de ambas URLs pertenezca a la rama temporal y **no** a producción.
4. En `server/.env` (ignorado por Git; crealo manualmente en tu máquina sin versionarlo), usá únicamente credenciales locales ficticias + las URLs de la rama temporal:

```env
NODE_ENV=development
PORT=4000
CLIENT_ORIGIN=http://localhost:5173

# Exclusivamente de la rama TEMPORAL de Neon (nunca producción)
DATABASE_URL=postgresql://usuario:clave@ep-rama-temporal-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require
DIRECT_URL=postgresql://usuario:clave@ep-rama-temporal.us-east-2.aws.neon.tech/neondb?sslmode=require

# Secretos locales ficticios (>= 16 caracteres)
JWT_SECRET=dev_local_jwt_secret_key_minimo_16_chars
REFRESH_SECRET=dev_local_refresh_secret_minimo_16_chars
VERIFICATION_CODE_PEPPER=dev_local_pepper_secret_minimo_16_chars
CONTACT_EMAIL=contacto@stack.local
```

> [!WARNING]
> Con `NODE_ENV=development` y sin `EMAIL_PROVIDER` / `R2_*`, los mails se muestran solo en consola (`dev-console`) sin enviarse a usuarios copiados en la rama, y R2 corre sobre `MemoryMockR2Service` en memoria sin tocar el bucket real.

---

## 2. Levantar Backend y Frontend en PowerShell (uno por paso)

Ejecutá cada comando por separado (o en dos terminales distintas de PowerShell):

```powershell
# Paso 1: confirmar rama actual en feature/acceso-publico
git --no-pager branch --show-current
```

```powershell
# Paso 2: compilar el backend
npm --prefix server run build
```

```powershell
# Paso 3 (Terminal 1): levantar el backend en desarrollo (puerto 4000)
npm --prefix server run dev
```

```powershell
# Paso 4 (Terminal 2): levantar el frontend Vite (puerto 5173 con proxy /api -> 4000)
npm run dev
```

---

## 3. Verificación rápida de endpoints HTTP desde PowerShell

Con Terminal 1 levantada, ejecutá paso a paso para comprobar respuestas públicas, aislamiento de `draft` y protección de horarios:

```powershell
# 1. Salud del servidor
Invoke-RestMethod -Uri "http://localhost:4000/api/health"
```

```powershell
# 2. Versión pública y listado de carreras/planes publicados (200 sin cookies)
Invoke-RestMethod -Uri "http://localhost:4000/api/public/catalog/version"
Invoke-RestMethod -Uri "http://localhost:4000/api/public/catalog/careers" | ConvertTo-Json -Depth 5
```

```powershell
# 3. Directorio público de profesores y Biblioteca pública
Invoke-RestMethod -Uri "http://localhost:4000/api/public/professors" | ConvertTo-Json -Depth 4
Invoke-RestMethod -Uri "http://localhost:4000/api/public/library/subjects" | ConvertTo-Json -Depth 4
```

```powershell
# 4. /api/catalog/schedule sin sesión debe responder 401
Invoke-WebRequest -Uri "http://localhost:4000/api/catalog/schedule" -SkipHttpErrorCheck | Select-Object StatusCode, Content
```

```powershell
# 5. Mutación sobre ruta pública debe responder 405 y Allow: GET
Invoke-WebRequest -Uri "http://localhost:4000/api/public/professors" -Method POST -SkipHttpErrorCheck | Select-Object StatusCode, Headers
```

---

## 4. Checklist de verificación en navegador

Probar en un navegador limpio o ventana de incógnito abriendo `http://localhost:5173` con las **DevTools (Pestaña Network + Console)** abiertas:

### A. Navegación anónima (Escritorio y Mobile a `390 px`)
- [ ] **Arranque anónimo sin bucles:** no aparece pantalla de login bloqueante al entrar; entra directo al Mapa en modo solo lectura.
- [ ] **Red (`Network`) estrictamente pública:** filtrar por `Fetch/XHR` y confirmar que **100%** de las consultas salen hacia `/api/public/*` (`GET`, sin `X-Requested-With`, sin cookies), con **0 respuestas `401`** y **0** llamadas a `/api/me`, `/api/auth/refresh`, `/api/professors/ratings`, `/api/me/reviewable`, `/api/library/*` o `/api/catalog/schedule`.
- [ ] **LocalStorage limpio:** en Application -> Local Storage, confirmar `stack_auth_hint = "0"` tras el primer sondeo (y solo claves públicas `mi_carrera_public_*`), con **0** claves de progreso, ajustes, `ui_mobile_graph_view` ni `stack:library-welcome-seen:*`.
- [ ] **Escritorio y móvil (`390 px`):**
  - **Mapa (`#graph`) y Vista Lista:** tarjetas en estilo neutro sin badges de estado/nota ni barras de progreso `0%`; al tocar una materia abre `SubjectDrawer` con carga horaria, modalidad, correlativas informativas y conteo de material; `SearchModal` sin filtro de estado.
  - **Selector de plan:** desde la barra superior permite cambiar de carrera/plan publicado (si hay más de uno) recargando Mapa, Profesores y Biblioteca sin llamar `PUT /api/me/plan`.
  - **Profesores (`#professors`) y ficha:** lista y ordena docentes; al abrir un docente muestra estadísticas, filtro por materia y comentarios paginados de a `10` con botón **"Ver más"**; cuando `academicYear`/`term` es `null` (docente con `< 5` reseñas) **no** muestra texto de período ni etiquetas de alumno (`studentLabel`).
  - **Comentarios estrictamente en texto plano:** cualquier etiqueta `<img ...>`, URL `https://...` o `**markdown**` en una reseña se ve como texto literal escapado (sin imágenes embebidas ni links clickeables automáticos).
  - **Biblioteca (`#library`), carpeta y términos:** muestra materias y listado paginado (`<= 30`) con badges, resolución, cátedra, formato, tamaño y conteos, **sin** mostrar `originalFilename` ni autoría personal; `#library/terms` muestra términos completos **sin** el bloque/botón de aceptar términos.
- [ ] **Acciones bloqueadas abren aviso de login sin red:**
  - Ícono candado en nodo / menú contextual / buscador / CTA de `SubjectDrawer` -> `"Iniciá sesión para guardar tus estados..."` (0 requests).
  - `"Mis reseñas"`, `"Dejar una reseña"`, `"Dejar reseña"`, `"Útil"`, `"Reportar"` -> aviso de login (0 requests).
  - `"Subir Material"`, `"Mis Aportes"`, `#library/my-uploads`, `"Descargar"`, `"Es útil"`, `"Reportar material"` -> aviso de login o pantalla `LoginPromptScreen` (0 requests).
  - Vistas `#kanban`, `#planner`, `#schedule`, `#electives`, `#stats`, `#admin` -> muestran pantalla de invitación a iniciar sesión o vuelven a `#graph`.

### B. Login, retorno de ruta, Logout y recarga
- [ ] Estando en `#library/my-uploads` o `#stats` como visitante, hacer clic en **Iniciar sesión**, ingresar con usuario de prueba de la rama temporal y confirmar retorno automático a esa vista (`returnToHash`) con restauración de datos y vistas personales completas (estados en Mapa, `SubjectDrawer` con cursadas/finales, botones reales en Profesores y descarga en Biblioteca).
- [ ] **Logout:** cerrar sesión desde el menú de usuario; confirmar que vuelve al shell público, `stack_auth_hint` pasa a `"0"`, se limpia el estado de sesión sin borrar ni sobrescribir datos de la cuenta, y una **recarga (`F5`)** posterior realiza **0** llamadas a `/api/me` y `/api/auth/refresh` (cero bucles `401`).

---

## 5. Cierre obligatorio tras la prueba

1. Detener ambos procesos (`Ctrl + C` en Terminal 1 y Terminal 2).
2. En la consola de **Neon**, **eliminar manualmente la rama temporal** (`test-acceso-publico`) para no dejar una copia temporal abierta ni consumir cómputo extra.
3. No dejar secretos ni cadenas reales en ningún archivo trackeado (`git --no-pager status`).
