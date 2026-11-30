# Plan de Deploy — Acceso Público de Solo Lectura

> **Alcance:** Despliegue a producción de `feature/acceso-publico` (`master` base `a5e21cf`).
> **Migraciones SQL:** **Ninguna** (`server/drizzle/` sin modificaciones respecto de `origin/master`). No requiere backfill ni cambios de esquema en Neon.
> **Servicios afectados:** Render (`mi-carrera-api`, `rootDir: server`) y Vercel (SPA raíz `.`, rewrite `/api/:path*` -> `https://corre-lbhv.onrender.com/api/:path*`).

---

## 1. Orden obligatorio de despliegue (Backend primero, Frontend después)

Aunque esta funcionalidad no tiene migraciones SQL, **no** se debe publicar todo de un solo push a `master`, porque Vercel publica el frontend en segundos mientras Render tarda varios minutos en compilar `server/` y levantar el servicio nuevo:

1. Si Vercel publicara primero el frontend nuevo contra el backend viejo (`a5e21cf`), los visitantes anónimos dispararían `GET /api/public/*` recibiendo `404` y errores de carga.
2. En sentido inverso (**backend nuevo contra frontend viejo `a5e21cf`**), el sistema es **100% compatible**: el frontend viejo exige sesión antes de renderizar la aplicación y solo llama a `GET /api/catalog/schedule` cuando el usuario ya está autenticado con cookie válida.

Por lo tanto, desplegar en **dos pushes sucesivos a `master`** (análogo a [`docs/deploy-etapa1.md`](deploy-etapa1.md)):
- **Push 1:** llevar a `master` únicamente los cambios bajo `server/` (y activar previamente `RATE_LIMIT_DEBUG=1` en Render). Verificar que Render quedó arriba y medir saltos de proxy.
- **Push 2:** mergear el resto de `feature/acceso-publico` (frontend, tests, docs) en `master` para que Vercel publique el SPA público contra un backend ya validado.

---

## 2. Variables de entorno en Render (antes del Push 1)

Revisar/cargar en **Render -> `mi-carrera-api` -> Environment** **antes** de disparar el Push 1:

| Variable | Valor inicial recomendado | Descripción |
|---|---|---|
| `RATE_LIMIT_DEBUG` | `1` *(temporal, solo para medición inicial)* | Imprime en consola **solo para las primeras 20 requests** de cada arranque `xffEntries=<n> clientEqualsLastHop=<bool>` (**nunca** imprime IPs). Apagar al finalizar el paso 4. |
| `PUBLIC_TRUSTED_HOPS` | **`4`** *(medido en producción; default de código `2`)* | Cantidad de saltos confiables desde la **derecha** de `X-Forwarded-For`. En producción la cadena es `Vercel -> Cloudflare -> Render`, por lo que `PUBLIC_TRUSTED_HOPS=4` extrae la IP real del cliente. |
| `PUBLIC_RATE_LIMIT_PER_MIN` | *(opcional; default `120`)* | Límite por `clientIp` en `/api/public/*` por minuto. |
| `PUBLIC_RATE_LIMIT_UMBRELLA_PER_MIN` | *(opcional; default `1500`)* | Tope paraguas por `lastHop` por minuto contra rotación de `X-Forwarded-For` directo a Render. |

> [!NOTE]
> Las variables tienen defaults validados en `server/src/config/env.ts`: valores inválidos o ausentes hacen fallback seguro sin caídas de arranque.

---

## 3. Despliegue Paso 1 (Solo Backend) y medición de saltos de proxy

### 3.1 Push 1 (solo `server/`)

Preparar una rama puente desde `origin/master` tomando exclusivamente `server/` de `feature/acceso-publico` (verificando antes con `git --no-pager diff --stat` que no entren cambios de `src/`, `package.json` raíz ni `docs/`), avanzar `master` y pushear:

```powershell
# En rama local puente creada desde master:
git --no-pager checkout -b deploy/backend-acceso-publico origin/master
git --no-pager checkout feature/acceso-publico -- server
git --no-pager commit -m "chore(deploy): backend acceso público previo al frontend"

# Llevar Push 1 a master
git --no-pager checkout master
git --no-pager merge --ff-only deploy/backend-acceso-publico
git --no-pager diff --stat origin/master..HEAD
git --no-pager push origin master
```

Esperar a que Render complete `npm install && npm run build && npm run db:migrate` (no aplicará nuevas migraciones) y pase el healthcheck `/api/health`.

### 3.2 Medición de saltos reales de proxy (`RATE_LIMIT_DEBUG=1`)

Con el backend nuevo levantado en Render (y `RATE_LIMIT_DEBUG=1` activo), disparar **3 pruebas puntuales** desde PowerShell y observar las líneas `[PublicRateLimitDebug i/20]` en los **Runtime Logs** de Render:

```powershell
# 1. Pedido pasando por Vercel -> Render (flujo normal del SPA en producción)
curl.exe -i https://corre-ten.vercel.app/api/public/catalog/version

# 2. Pedido directo al origen de Render (salteando Vercel)
curl.exe -i https://corre-lbhv.onrender.com/api/public/catalog/version

# 3. Pedido directo a Render inyectando X-Forwarded-For falso por la izquierda
curl.exe -i -H "X-Forwarded-For: 1.1.1.1, 2.2.2.2" https://corre-lbhv.onrender.com/api/public/catalog/version
```

**Cómo leer el log en Render (con valores reales medidos en producción):**
- **`RATE_LIMIT_DEBUG=1`** registra líneas con formato:
  `[PublicRateLimitDebug X/20] xffEntries=<N> clientEqualsLastHop=<true|false>`

| Prueba | Origen del pedido | `xffEntries` medido | Lectura de saltos |
|---|---|---|---|
| **Prueba 1** | Por Vercel (`https://corre-ten.vercel.app/api/public/catalog/version`) | **4 entradas** | Cliente + proxy Vercel + Cloudflare + edge Render (`clientEqualsLastHop=false`). |
| **Prueba 2** | Directo a Render (`https://corre-lbhv.onrender.com/api/public/catalog/version`) | **3 entradas** | Hay un Cloudflare delante de Render (`client + Cloudflare + Render`), 1 hop menos que vía Vercel. |
| **Prueba 3** | Directo a Render con `X-Forwarded-For: 1.1.1.1, 2.2.2.2` falso | **5 entradas** | Las 2 IPs falsas quedan a la izquierda de la IP real + los saltos de plataforma a la derecha. |

- **Valor correcto en Render:** configurar **`PUBLIC_TRUSTED_HOPS=4`** (contando desde la derecha sobre los pedidos que llegan por Vercel, toma la IP real del cliente sin confiar en entradas falsificadas por la izquierda en tráfico directo a Render).

---

## 4. Despliegue Paso 2 (Frontend + Tests + Docs)

Confirmado que Push 1 respondió OK en Render y con `PUBLIC_TRUSTED_HOPS` ajustado (si hizo falta):

```powershell
git --no-pager checkout master
git --no-pager merge feature/acceso-publico
git --no-pager diff --stat feature/acceso-publico
git --no-pager push origin master
git --no-pager branch -d deploy/backend-acceso-publico
```

Vercel compila el SPA nuevo (`npm run build`) contra el backend ya en ejecución.

---

## 5. Verificaciones obligatorias post-deploy

Ejecutar desde PowerShell tras completarse ambos deploys:

```powershell
# 1. Healthcheck backend (esperado: 200)
curl.exe -fsS https://corre-lbhv.onrender.com/api/health
```

```powershell
# 2. Endpoint público de versión vía Vercel (esperado: 200 sin cookies)
curl.exe -fsS https://corre-ten.vercel.app/api/public/catalog/version
```

```powershell
# 3. Aislamiento de plan draft en endpoint público (esperado: 404)
# Reemplazar <DRAFT_PLAN_ID> por un UUID de plan en borrador o inexistente
curl.exe -i https://corre-ten.vercel.app/api/public/catalog/plans/<DRAFT_PLAN_ID>
```

```powershell
# 4. /api/catalog/schedule sin sesión (esperado: 401)
curl.exe -i https://corre-ten.vercel.app/api/catalog/schedule
```

5. **Propagación inmediata de moderación de reseñas y comportamiento real de caché:**
   - En un entorno/plan de prueba o sobre una reseña recién reportada/ocultada desde `/#admin`, consultar `GET https://corre-ten.vercel.app/api/public/professors/<PROFESSOR_ID>/reviews`.
   - Esperado: como `GET /api/public/professors/:id/reviews` envía **`Cache-Control: no-store`** (ninguna caché compartida ni de navegador puede guardarla), el comentario ocultado, reportado como `open` o dado de baja **deja de verse en el siguiente pedido** (de inmediato).
   - **Nota sobre los demás endpoints públicos:** en producción se verificó que Vercel puede servir copias más viejas que `max-age` (p. ej. `X-Vercel-Cache: STALE` con `Age` superior al `max-age` configurado). Por eso, los endpoints que conservan `max-age` y `stale-while-revalidate` —incluidos el listado/archivos de la Biblioteca y los puntajes agregados de profesores— pueden quedar desactualizados unos minutos.
6. **Navegador en producción (`https://corre-ten.vercel.app`):** abrir en incógnito y recorrer el checklist de pestaña Network, modo anónimo (`390 px` y escritorio), acciones bloqueadas abriendo login y regreso tras autenticar (`returnToHash`).

---

## 6. Plan de vuelta atrás (Rollback)

Como esta rama **no modifica la base de datos ni corre migraciones**, el rollback es inmediato y en orden inverso al deploy:

1. **Vercel primero (inmediato):** desde el panel de **Vercel -> Deployments**, ejecutar **Instant Rollback** sobre el deploy estable anterior a `feature/acceso-publico` (`a5e21cf`). De ese modo ningún visitante anónimo queda pidiendo `/api/public/*`.
2. **Render después:** en **Render -> `mi-carrera-api` -> Events/Deploys**, elegir el deploy previo de `a5e21cf` y ejecutar **Rollback / Redeploy**, o en Git revertir los commits en `master` y pushear.
3. No hace falta restaurar snapshots ni tocar tablas de Neon.

---

## 7. Limpieza final: apagar `RATE_LIMIT_DEBUG`

Una vez medidos los saltos de proxy y validado el deploy en producción:

1. Ir a **Render -> `mi-carrera-api` -> Environment**.
2. **Eliminar** la variable `RATE_LIMIT_DEBUG` (o cambiar su valor a `0`).
3. Guardar los cambios (Render reinicia la instancia con la configuración limpia).
4. Comprobar en los nuevos logs de arranque que ya **no** aparecen mensajes `[PublicRateLimitDebug ...]` al recibir tráfico en `/api/public/*`.
