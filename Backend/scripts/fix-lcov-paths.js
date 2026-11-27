// Normaliza las rutas SF: del reporte lcov generado por `node --test`
// para que SonarQube/SonarCloud (que analiza desde la raíz del repo)
// encuentre los archivos: "src\\modules\\x.ts" -> "Backend/src/modules/x.ts".
const fs = require('fs');
const path = require('path');

const archivo = path.join(__dirname, '..', 'coverage', 'lcov.info');
if (!fs.existsSync(archivo)) {
    console.error('No existe coverage/lcov.info. Ejecuta primero "npm run test:coverage".');
    process.exit(1);
}

const backendDir = path.join(__dirname, '..');
const contenido = fs.readFileSync(archivo, 'utf8').replace(/^SF:(.+)$/gm, (_m, ruta) => {
    const absoluta = path.isAbsolute(ruta) ? ruta : path.join(backendDir, ruta);
    const relativa = path.relative(path.join(backendDir, '..'), absoluta).split(path.sep).join('/');
    return `SF:${relativa}`;
});

fs.writeFileSync(archivo, contenido);
console.log('lcov.info normalizado para SonarQube:', archivo);
