# Pruebas de regresión aisladas

Los archivos `regression-storage.test.mjs` y `regression-indexeddb.test.mjs` usan registros ficticios y almacenamiento simulado. No acceden al almacenamiento del navegador del usuario ni modifican los archivos funcionales de Mi Agenda.

Ejecutar con Node.js 22:

```sh
node --test scripts/regression-storage.test.mjs scripts/regression-indexeddb.test.mjs
```
