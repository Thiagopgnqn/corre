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
| `PUBLIC_TRUSTED_HOPS` | *(opcional; default `2`)* | Cantidad de saltos confiables desde la **derecha** de `X-Forwarded-For` (`Vercel -> Render` = `2` saltos típicos). Solo definir si el paso 3 muestra otro valor real. |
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

**Cómo leer el log en Render:**
- **`RATE_LIMIT_DEBUG=1`** registra líneas con formato:
  `[PublicRateLimitDebug X/20] xffEntries=<N> clientEqualsLastHop=<true|false>`
- **Prueba 1 (vía Vercel):** esperás `xffEntries >= 2` (cliente + proxy Vercel + edge Render) y `clientEqualsLastHop=false` con `PUBLIC_TRUSTED_HOPS=2`. Si `xffEntries` fuera `3` porque hay otro hop intermedio de Cloudflare/Vercel antes de Render y observás el salto correcto en la prueba comparada con Prueba 2, ajustar `PUBLIC_TRUSTED_HOPS` en Render al valor medido (`xffEntries` de Prueba 1 menos la cantidad de IPs externas que envía tu cliente si no usás proxy propio; típicamente `2` para `Vercel -> Render`, o `1` si llamaras directo a Render).
- **Prueba 2 (directo a Render):** sirve de referencia de cuántos hops agrega Render por sí solo (`xffEntries_directo`). Si Vercel agrega `K` entradas extra sobre el directo (`xffEntries_vercel - xffEntries_directo`), entonces `PUBLIC_TRUSTED_HOPS = xffEntries_directo + K` o el hop exacto de cliente `entries[entries.length - PUBLIC_TRUSTED_HOPS]`.
- **Prueba 3 (directo a Render con XFF falso `1.1.1.1, 2.2.2.2`):** con un `PUBLIC_TRUSTED_HOPS` bien calibrado (`<= xffEntries_directo + ...` según topología), la IP usada nunca toma el `1.1.1.1` del borde izquierdo; además `getLastHopIp` siempre cae dentro de los hops finales de plataforma.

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

5. **Propagación de moderación en pocos minutos:**
   - En un entorno/plan de prueba o sobre una reseña recién reportada/ocultada desde `/#admin`, consultar `GET https://corre-ten.vercel.app/api/public/professors/<PROFESSOR_ID>/reviews`.
   - Esperado: como la cabecera enviada es `Cache-Control: public, max-age=60` (sin `stale-while-revalidate`), tras esperar ~60–120 segundos el comentario ocultado o reportado como `open` deja de aparecer en la respuesta pública.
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
