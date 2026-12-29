# Santuario

Tabla del SoloQ challenge: elo, winrate, victorias y derrotas de cada cuenta, ordenadas de mayor a menor, **quién está en partida ahora** (con campeón, cola y cronómetro) y el campeón más jugado de cada uno.

Es una página estática en **GitHub Pages**: carga al instante, no se duerme y no necesita servidor ni base de datos.

## Cómo funciona

```
cada 2 a 5 min                                      siempre
GitHub Action ──► API de Riot ──► data.json ──► página (GitHub Pages)
     ▲                                                │
     └──── data/accounts.json ◄── modo administrador ─┘
```

- La **GitHub Action** (`.github/workflows/actualizar.yml`) corre cada 5 minutos, y cada 2 mientras alguien está jugando. Usa tu API key de Riot, guardada como *secret* (nunca llega al navegador), consulta rango y partida en curso de cada cuenta, y publica la página con un `data.json` nuevo.
- Las cuentas viven en **`data/accounts.json`** dentro del repo. Reemplaza a Turso.
- El **modo administrador** agrega y quita cuentas editando ese archivo a través de la API de GitHub. Cada cambio dispara una actualización, y la cuenta aparece en uno o dos minutos.

> **Sobre "en partida":** como una partida dura 25–35 min, casi siempre se detecta, pero el aviso puede aparecer unos minutos tarde o quedar unos minutos después de que termina. La página muestra "Actualizado hace X min" para que se sepa.

### Cada cuánto se actualiza

El horario programado de GitHub no alcanza: aunque se le pida cada 5 minutos, en la práctica corre cada 4 a 11 horas. Por eso cada corrida, al terminar, espera unos minutos y lanza la siguiente. El horario queda de respaldo: si la cadena se corta, la vuelve a arrancar.

La página abierta busca datos nuevos cada 30 segundos, sin recargar. Entre que pasa algo en el LoL y se ve en la página deberían pasar unos 2 a 4 minutos si alguien está jugando, y hasta 6 si no (es lo esperado, depende de cuánto tarden Riot y GitHub ese día). Al segundo no se puede: haría falta un servidor prendido con la key de Riot, y GitHub Pages solo publica archivos.

Se configura en `data/challenge.json`:

- `"cadaMinutos"`: cada cuántos minutos se actualiza (de 3 a 60). Antes del `"inicio"` va cada 15 como mínimo. Con `0` se apaga la cadena y queda solo el horario de GitHub.
- `"cadaMinutosEnPartida"`: lo mismo, pero mientras alguien está en partida o terminó una hace menos de 20 minutos (de 2 en adelante; si no está, 2).
- `"fin"` (opcional): fecha del último día del challenge, por ejemplo `"2027-04-30"`. Al día siguiente la cadena se apaga sola, y las partidas que se jueguen después no cuentan para los logros ni las estadísticas (la tabla sigue mostrando el elo del momento).

Mientras la cadena está prendida hay casi siempre una corrida esperando en la pestaña Actions: es normal. En un repo público no tiene costo.

### Cuántas consultas se le hacen a Riot

Una key personal permite 100 consultas cada 2 minutos. Con 11 cuentas, una corrida común usa unas 20: solo se pide lo que cambia. **Las visitas no suman**: la página lee un archivo ya armado y nunca le pregunta nada a Riot.

- **En cada corrida:** el elo y si está en partida (2 por cuenta).
- **Una vez por hora:** nombre, ícono, nivel y maestría.
- **Cuando alguien jugó:** su lista de partidas y las partidas nuevas, cada una una sola vez. Se la busca durante 20 minutos, porque Riot puede tardar en publicarla, y además una vez por hora se revisan todas las cuentas para que no falte ninguna.

El script lleva la cuenta: si hay muchas partidas atrasadas lee las que entran y deja el resto para la corrida siguiente. Si igual se pasa del límite, espera lo que diga Riot y sigue.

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
5. **Iniciarlo ahora** (arriba de la tabla, mientras no haya empezado): arranca el challenge en ese momento, sin esperar a la fecha. Guarda la hora en `"inicio"` de `data/challenge.json` y todo cuenta desde ahí.

Cada amigo que quiera administrar puede crear su propio token, si lo agregás como colaborador del repo.

> Antes había usuario y contraseña (admin/admin). En una página estática eso no protege nada, porque cualquiera puede leer el código. El token de GitHub sí: solo quien tiene permiso de escritura en el repo puede cambiar las cuentas.

## Íconos de elo

Son los emblemas oficiales del juego. Para bajarlos (una sola vez): **Actions → "Bajar emblemas de elo" → Run workflow**. Los baja de CommunityDragon, los recorta, los achica y los guarda en `img/ranks/`.

## Detalle de cada cuenta

Tocando una fila se despliega qué campeón está jugando (si está en partida), sus campeones más jugados en SoloQ, su KDA y partidas en el challenge, y el campeón con más puntos de maestría. Las fotos de los campeones salen de Data Dragon; si alguna no carga, quedan las iniciales. Para mostrar siempre las iniciales, cambiá `USE_CHAMPION_PHOTOS` a `false` al principio de `app.js`.

La tabla también muestra la distancia en LP al líder (cada división son 100 LP) y, una vez que arranca el challenge, el rol que más juega cada cuenta, sus últimas 5 partidas de SoloQ y su racha.

Cada fila lleva de fondo la ilustración de un campeón de esa cuenta: el que está jugando en ese momento, el que más jugó en el challenge o, si todavía no hay partidas, el de más maestría. Los tres primeros puestos tienen la fila más alta. Los logros muestran la foto de perfil de quien los tiene y, de fondo, la misma skin que lleva en la tabla. Todas esas imágenes salen de Data Dragon; con `USE_CHAMPION_PHOTOS` en `false` no se muestran. Las ilustraciones usan una skin al azar de cada campeón, que se sortea cada vez que se abre la página; con `USE_SKINS` en `false` se usa siempre el aspecto base.

La portada usa `img/santuario.png` (el cielo) y el cartel de Logros usa `img/fondo-puerto.jpg`. Para cambiarlas, reemplazá esos archivos.

## Últimas partidas, detalle y cara a cara

- **Últimas partidas:** las 30 más nuevas de SoloQ entre todos (se ven 6 y el resto con un botón). Marca lo especial de cada una: pentakill, quadrakill, Aegis de Valor (cuando tocó autofill, que es lo que Riot informa), MVP, first blood y partidas sin muertes. Los LP de cada partida se muestran solo cuando se pueden saber: Riot no los da, se calculan con el elo anotado antes y después, y hace falta que en el medio haya habido una sola partida.
- **Detalle de cada cuenta** (al tocar su fila): cuánto jugó y ganó con sus 5 campeones más usados y en cada rol.
- **Cara a cara:** compara las estadísticas de dos cuentas, muestra el rol que más juega cada una y dice en cuántas va mejor.

Los tres salen de las partidas que ya se leen para los logros y aparecen cuando arranca el challenge.

## Reglas

La sección se arma sola con las fechas de `data/challenge.json`. Ahí también se pueden cargar el premio y reglas propias; lo que no esté no se muestra:

```json
{
  "inicio": "2027-01-07",
  "fin": "2027-04-30",
  "cadaMinutos": 5,
  "cadaMinutosEnPartida": 2,
  "premio": "Lo que gana el primero",
  "reglas": { "Título de la regla": "Qué dice" }
}
```

## La carrera

Debajo de los logros, una línea por cuenta con su elo de Solo/Duo desde el inicio del challenge. La del líder va en rosa; al señalar o tocar un nombre se enciende su línea, y al recorrer el gráfico se ve el elo de todos en ese momento. En la tabla, el número chiquito debajo del puesto dice cuántos puestos subió o bajó cada uno en las últimas 24 horas.

- Riot no da el elo de días anteriores: se anota en `data/historial.json` cada vez que cambia. Ese archivo y `data/logros.json` viven en la rama **`datos`**, que tiene siempre un solo commit (la Action lo reemplaza), así `main` no se llena de commits automáticos. **No borres esa rama**: lo que se pierde no se puede recuperar.
- Aparece cuando arranca el challenge (la fecha `"inicio"` de `data/challenge.json`), aunque el elo se empieza a anotar antes.
- Cuando Riot reinicia la temporada, el elo anterior deja de mostrarse solo.

## Aviso de dúos

El dúo no está permitido en el challenge. Al final de la página, en **Dúos**, se avisa cuando dos cuentas están (o estuvieron) en el **mismo equipo** en una partida de SoloQ, con la lista de partidas:

- **Posible dúo:** pasó una vez, o está pasando ahora. Se muestra 3 días.
- **Dúo:** jugaron juntos al menos dos veces más de las que se enfrentaron. Queda toda la temporada y se marca también en la fila de cada uno.

Riot no informa quién entró a la cola con quién, así que es una deducción: dos que juegan solos a la misma hora y con elo parecido pueden caer juntos por casualidad, pero también caerían en contra. Conviene mirar las partidas antes de acusar a alguien. Las partidas en dúo siguen contando para el elo y los logros.

## Vista de demostración

Agregando `?demo` al final de la dirección (por ejemplo `https://usuario.github.io/santuario/?demo`) la página muestra datos inventados, con la temporada en curso y todos los logros ocupados, para ver cómo queda. Los datos están en `data/demo.json`; se pueden editar a mano. En esa vista no hay modo administrador y un cartel avisa que todo es inventado.

## Logros

Debajo de las últimas partidas, en cuatro grupos: **La escalada** (primeros en Diamante, Maestro, Gran Maestro y Retador; más partidas con Aegis of Valor y más victorias con Aegis; rachas de victorias y derrotas), **Hazañas** (primera pentakill, más pentakills, racha de kills más larga, más daño en una partida, más first bloods, first blood más rápida, más solo kills, más torres destruidas), **Constancia** (más partidas, más partidas con un campeón, más campeones distintos, partida más larga, victoria más rápida) y **Rendimiento** (más MVPs, mejor y peor KDA, más súbditos por minuto, mejor visión).

- Cuentan las partidas de Solo/Duo desde la fecha `"inicio"` de `data/challenge.json`. **Si cambiás la fecha, los logros arrancan de cero.**
- `"reinicio"`: el día que empieza la temporada. Ese día los logros se borran solos y empiezan a contar desde cero (puesto en el 7 de enero de 2027; si Riot confirma otra fecha, cambiala ahí).
- El estado se guarda en `data/logros.json`, en la rama `datos`; lo actualiza la Action sola, no hace falta tocarlo.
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
├── data/challenge.json               # fecha de inicio y cada cuánto se actualiza
├── data/historial.json               # elo de cada cuenta (en la rama datos; lo escribe la Action)
├── img/ranks/                        # emblemas de elo (opcional)
├── scripts/actualizar.mjs            # consulta Riot y genera data.json (sin dependencias)
├── scripts/logros.mjs                # lee las partidas y arma logros, estadísticas y dúos
├── scripts/historial.mjs             # anota el elo y arma los datos de La carrera
├── scripts/ritmo.mjs                 # decide en cuántos minutos es la próxima corrida
└── .github/workflows/actualizar.yml  # corre cada pocos minutos y publica en Pages
```

Para probar el script en tu compu: `RIOT_API_KEY=RGAPI-… node scripts/actualizar.mjs data.json` (Node 18+).

---

Santuario no está respaldado por Riot Games y no refleja las opiniones de Riot Games ni de nadie involucrado oficialmente en la producción o gestión de sus propiedades. Riot Games y League of Legends son marcas registradas de Riot Games, Inc.
