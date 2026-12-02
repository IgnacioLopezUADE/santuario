# Santuario

Tabla del SoloQ challenge: elo, winrate, victorias y derrotas de cada cuenta, ordenadas de mayor a menor, **quién está en partida ahora** (con campeón, cola y cronómetro) y el campeón más jugado de cada uno.

Es una página estática en **GitHub Pages**: carga al instante, no se duerme y no necesita servidor ni base de datos.

## Cómo funciona

```
cada ~5 min                                         siempre
GitHub Action ──► API de Riot ──► data.json ──► página (GitHub Pages)
     ▲                                                │
     └──── data/accounts.json ◄── modo administrador ─┘
```

- La **GitHub Action** (`.github/workflows/actualizar.yml`) corre cada ~5 minutos. Usa tu API key de Riot, guardada como *secret* (nunca llega al navegador), consulta rango y partida en curso de cada cuenta, y publica la página con un `data.json` nuevo.
- Las cuentas viven en **`data/accounts.json`** dentro del repo. Reemplaza a Turso.
- El **modo administrador** agrega y quita cuentas editando ese archivo a través de la API de GitHub. Cada cambio dispara una actualización, y la cuenta aparece en uno o dos minutos.

> **Sobre "en partida":** GitHub corre las tareas programadas cada 5 minutos *como mínimo* y, en horarios cargados, a veces tarda 10–15. Como una partida dura 25–35 min, casi siempre se detecta, pero el aviso puede aparecer unos minutos tarde o quedar unos minutos después de que termina. La página muestra "Actualizado hace X min" para que se sepa.

## Puesta en marcha (una sola vez)

### 1. Subir el repo
Creá un repositorio **público** en GitHub (por ejemplo `santuario`) y subí estos archivos a la rama `main`.

> Tiene que ser público: GitHub Pages es gratis en repos públicos y las Actions también son ilimitadas ahí. La API key queda protegida igual, porque los *secrets* no se ven.

### 2. Guardar la API key de Riot
En el repo: **Settings → Secrets and variables → Actions → New repository secret**
- Nombre: `RIOT_API_KEY`
- Valor: tu key (`RGAPI-…`)

La Development Key vence cada 24 h. Para el challenge conviene pedir una **Personal API Key** en https://developer.riotgames.com (no vence).

### 3. Activar Pages
**Settings → Pages → Build and deployment → Source: GitHub Actions**.

### 4. Primera corrida
Pestaña **Actions → "Actualizar y publicar" → Run workflow**. En un minuto la página queda en `https://TU-USUARIO.github.io/santuario/`.

### 5. Pasar las cuentas que tenían en Turso
La forma más rápida: con el sitio viejo de Render todavía andando, abrí `https://tu-app.onrender.com/api/accounts` en el navegador, copiá todo el JSON y pegalo en `data/accounts.json` (podés editarlo desde la web de GitHub con el lápiz). Los campos extra no molestan; solo se usan `gameName`, `tagLine` y `platform`.

Si no, podés agregarlas de nuevo desde el modo administrador.

## Modo administrador

1. Creá un token en https://github.com/settings/personal-access-tokens/new
   - **Fine-grained**, *Repository access: Only select repositories* → tu repo
   - *Permissions → Repository permissions → Contents: Read and write*
2. En la página, tocá **Modo administrador** y pegá el token. Queda guardado solo en ese navegador.
3. **Agregar cuenta**: Riot ID (`Nombre#TAG`) + servidor. Mientras se procesa aparece como "Procesando". Si el Riot ID no existe, te avisa arriba de la tabla con un botón para quitarla.
4. **✕** en cada fila para quitar una cuenta.

Cada amigo que quiera administrar puede crear su propio token, si lo agregás como colaborador del repo.

> Antes había usuario y contraseña (admin/admin). En una página estática eso no protege nada, porque cualquiera puede leer el código. El token de GitHub sí: solo quien tiene permiso de escritura en el repo puede cambiar las cuentas.

## Íconos de elo

Son los emblemas oficiales del juego. Para bajarlos (una sola vez): **Actions → "Bajar emblemas de elo" → Run workflow**. Los baja de CommunityDragon, los recorta, los achica y los guarda en `img/ranks/`.

## Detalle de cada cuenta

Tocando una fila se despliega qué campeón está jugando (si está en partida) y su campeón más jugado, que es el de más puntos de maestría. Por ahora los campeones se muestran con sus iniciales. Para usar fotos, cambiá `USE_CHAMPION_PHOTOS` a `true` al principio de `app.js`.

## Logros

Debajo de la tabla, en cuatro grupos: **La escalada** (primeros en Diamante, Maestro, Gran Maestro y Retador; más partidas con Aegis of Valor y más victorias con Aegis; rachas de victorias y derrotas), **Hazañas** (primera pentakill, más pentakills, racha de kills más larga, más daño en una partida, más first bloods, first blood más rápida, más solo kills, más torres destruidas), **Constancia** (más partidas, más partidas con un campeón, más campeones distintos, partida más larga, victoria más rápida) y **Rendimiento** (más MVPs, mejor y peor KDA, más súbditos por minuto, mejor visión).

- Cuentan las partidas de Solo/Duo desde la fecha `"inicio"` de `data/challenge.json`. **Si cambiás la fecha, los logros arrancan de cero.**
- `"reinicio"`: el día que empieza la temporada. Ese día los logros se borran solos y empiezan a contar desde cero (puesto en el 7 de enero de 2027; si Riot confirma otra fecha, cambiala ahí).
- El estado se guarda en `data/logros.json`; lo actualiza la Action sola, no hace falta tocarlo.
- MVP: Riot no da ese dato, así que es el de mejor KDA del equipo ganador.

## Si usás dominio propio

Escribí el repo a mano al principio de `app.js`: `const CONFIG = { repo: 'usuario/santuario' };`

## Bueno saber

- **Orden:** tier + división + LP de Solo/Duo. Si alguien no tiene Solo/Duo se usa Flex (y se indica), y sin ranked va al final.
- **Si Riot falla un rato** (límite de peticiones, caída), se muestra el último dato conocido de esa cuenta marcado "sin actualizar".
- **Si la key vence**, el modo administrador muestra un aviso arriba de la tabla.
- **Inactividad:** GitHub pausa las tareas programadas de un repo público si pasan 60 días sin commits. Agregar o quitar una cuenta cuenta como actividad; si se pausa, se reactiva en la pestaña Actions.
- **Ya no hacen falta** Render, Turso, `server.js` ni `npm install`.

## Estructura

```
├── index.html / style.css / app.js   # la página
├── data/accounts.json                # lista de cuentas
├── img/ranks/                        # emblemas de elo (opcional)
├── scripts/actualizar.mjs            # consulta Riot y genera data.json (sin dependencias)
└── .github/workflows/actualizar.yml  # corre cada ~5 min y publica en Pages
```

Para probar el script en tu compu: `RIOT_API_KEY=RGAPI-… node scripts/actualizar.mjs data.json` (Node 18+).

---

Santuario no está respaldado por Riot Games y no refleja las opiniones de Riot Games ni de nadie involucrado oficialmente en la producción o gestión de sus propiedades. Riot Games y League of Legends son marcas registradas de Riot Games, Inc.
