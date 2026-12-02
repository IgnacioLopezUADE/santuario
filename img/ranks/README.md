# Íconos de elo (Hierro, Bronce, ... Maestro, Retador)

Esta carpeta debe contener un PNG por tier, en minúsculas y sin tildes:

```
img/ranks/
├── unranked.png
├── iron.png
├── bronze.png
├── silver.png
├── gold.png
├── platinum.png
├── emerald.png
├── diamond.png
├── master.png
├── grandmaster.png
└── challenger.png
```

## Por qué no vienen incluidos

Riot no permite redistribuir sus assets dentro de paquetes de terceros, pero **sí** los pone a disposición de cualquier desarrollador para descargar y usar directamente en su propio proyecto. El paquete pesa varios MB (demasiado para incluirlo en este entorno), así que tenés que bajarlo una vez, vos mismo, desde la fuente oficial.

## Cómo conseguirlos (2 minutos)

1. Entrá a la página oficial de docs de Riot: https://developer.riotgames.com/docs/lol
2. Buscá la sección **"Ranked Info" → "Icons and Emblems"** (cerca del final de la página).
3. Descargá **`ranked-emblems-latest.zip`** (este link directo también funciona): https://static.developer.riotgames.com/docs/lol/ranked-emblems-latest.zip
4. Descomprimilo. Vas a encontrar una imagen por cada tier (Hierro, Bronce, Plata, Oro, Platino, Esmeralda, Diamante, Maestro, Gran Maestro, Retador).
5. Copiá cada imagen a esta carpeta (`img/ranks/`) y renombrala en minúsculas según la lista de arriba (por ejemplo, la imagen de Maestro pasa a llamarse `master.png`).
6. Para la fila "Sin clasificar" podés usar cualquier ícono gris simple, o simplemente no agregar `unranked.png` — la app sigue funcionando igual, solo no muestra ícono en esa fila (ver más abajo).

## Si todavía no las agregaste

No pasa nada: el código está hecho para no romperse. Si falta una imagen, el `<img>` simplemente queda oculto y la fila se ve igual que antes (sin ícono), por lo que podés desplegar la app ya mismo y agregar los íconos después.
