/// <reference types="node" />
import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import { AppDataSource } from '../../../../config/datasource';

// Sin BD: ReporteRepository pide un repositorio al instanciarse.
const getRepositoryOriginal = AppDataSource.getRepository;
(AppDataSource as any).getRepository = () => ({});
after(() => { (AppDataSource as any).getRepository = getRepositoryOriginal; });

import { ReporteService } from './reporte.service';

function crearServicio(repo: Record<string, any>) {
    const svc = new ReporteService();
    (svc as any).repo = repo;
    return svc;
}

// Fecha de nacimiento (YYYY-MM-DD) para alguien que tiene exactamente `anios` años hoy,
// desplazada `diasDesplazamiento` días (positivo = cumple más tarde).
function nacimiento(anios: number, diasDesplazamiento = 0): string {
    const d = new Date();
    d.setFullYear(d.getFullYear() - anios);
    d.setDate(d.getDate() + diasDesplazamiento);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T12:00:00`;
}

test('reporteCitas: cuenta totales por estado y pasa los filtros al repositorio', async () => {
    let filtrosRecibidos: any;
    const citas = [
        { estado: 'COMPLETADA' }, { estado: 'COMPLETADA' }, { estado: 'CANCELADA' },
        { estado: 'FALTA' }, { estado: 'RESERVADA' }, { estado: 'OTRO' },
    ];
    const svc = crearServicio({ reporteCitas: async (f: any) => { filtrosRecibidos = f; return citas; } });
    const filtros = { desde: '2026-01-01', hasta: '2026-01-31' } as any;
    const r = await svc.reporteCitas(filtros);
    assert.equal(filtrosRecibidos, filtros);
    assert.equal(r.citas, citas);
    assert.deepEqual(r.totales, { total: 6, completadas: 2, canceladas: 1, faltas: 1, reservadas: 1 });
});

test('reporteCitas: sin citas todos los totales son cero', async () => {
    const svc = crearServicio({ reporteCitas: async () => [] });
    const r = await svc.reporteCitas({} as any);
    assert.deepEqual(r.totales, { total: 0, completadas: 0, canceladas: 0, faltas: 0, reservadas: 0 });
});

test('reporteEquidad: sin datos devuelve total 0, brecha 0 y grupos vacíos', async () => {
    const svc = crearServicio({ datosEquidad: async () => [] });
    const r = await svc.reporteEquidad({});
    assert.deepEqual(r, {
        total: 0, brecha_inasistencia_pp: 0,
        por_grupo_etario: [], por_genero: [], por_tipo_reserva: [], por_especialidad: [],
    });
});

test('reporteEquidad: clasifica grupos etarios en los valores límite 17/18 y 59/60', async () => {
    const rows = [
        { fecha_nacimiento: nacimiento(17), estado: 'COMPLETADA', genero: 'F', especialidad: 'Pediatría' },
        { fecha_nacimiento: nacimiento(18), estado: 'FALTA', genero: 'M', especialidad: 'Medicina' },
        { fecha_nacimiento: nacimiento(59), estado: 'CANCELADA', genero: 'F', especialidad: 'Medicina' },
        { fecha_nacimiento: nacimiento(60), estado: 'COMPLETADA', genero: 'M', especialidad: 'Medicina' },
    ];
    const svc = crearServicio({ datosEquidad: async () => rows });
    const r = await svc.reporteEquidad({});
    const grupos = Object.fromEntries(r.por_grupo_etario.map(g => [g.grupo, g.total]));
    assert.deepEqual(grupos, { 'Menores (0-17)': 1, 'Adultos (18-59)': 2, 'Adultos mayores (60+)': 1 });
});

test('reporteEquidad: quien cumple 18 mañana sigue siendo menor (cumpleaños aún no llegado)', async () => {
    const rows = [
        { fecha_nacimiento: nacimiento(18, 1), estado: 'COMPLETADA', especialidad: 'X' },
        { fecha_nacimiento: nacimiento(18, 40), estado: 'COMPLETADA', especialidad: 'X' },
    ];
    const svc = crearServicio({ datosEquidad: async () => rows });
    const r = await svc.reporteEquidad({});
    assert.equal(r.por_grupo_etario.length, 1);
    assert.equal(r.por_grupo_etario[0].grupo, 'Menores (0-17)');
    assert.equal(r.por_grupo_etario[0].total, 2);
});

test('reporteEquidad: fechas nulas o inválidas y género ausente caen en "Sin dato"', async () => {
    const rows = [
        { fecha_nacimiento: null, estado: 'FALTA', genero: null, especialidad: 'X' },
        { fecha_nacimiento: 'no-es-fecha', estado: 'COMPLETADA', especialidad: 'X' },
    ];
    const svc = crearServicio({ datosEquidad: async () => rows });
    const r = await svc.reporteEquidad({});
    assert.deepEqual(r.por_grupo_etario.map(g => [g.grupo, g.total]), [['Sin dato', 2]]);
    assert.deepEqual(r.por_genero.map(g => [g.grupo, g.total]), [['Sin dato', 2]]);
    // Solo hay grupo "Sin dato": no se calcula brecha
    assert.equal(r.brecha_inasistencia_pp, 0);
});

test('reporteEquidad: calcula porcentajes, tipo de reserva, orden y brecha de inasistencia', async () => {
    const adulto = nacimiento(30);
    const mayor = nacimiento(70);
    const rows = [
        { fecha_nacimiento: adulto, estado: 'FALTA', genero: 'F', id_dependiente: null, especialidad: 'A' },
        { fecha_nacimiento: adulto, estado: 'COMPLETADA', genero: 'F', id_dependiente: null, especialidad: 'A' },
        { fecha_nacimiento: adulto, estado: 'CANCELADA', genero: 'M', id_dependiente: 3, especialidad: 'B' },
        { fecha_nacimiento: mayor, estado: 'COMPLETADA', genero: 'M', id_dependiente: 5, especialidad: 'A' },
    ];
    const svc = crearServicio({ datosEquidad: async () => rows });
    const r = await svc.reporteEquidad({ desde: '2026-01-01' } as any);

    assert.equal(r.total, 4);
    const [primero, segundo] = r.por_grupo_etario;
    assert.equal(primero.grupo, 'Adultos (18-59)'); // ordenado por total desc
    assert.equal(primero.total, 3);
    assert.equal(primero.participacion_pct, 75);
    assert.equal(primero.tasa_inasistencia_pct, 33.3);
    assert.equal(primero.tasa_cancelacion_pct, 33.3);
    assert.equal(primero.completadas, 1);
    assert.equal(segundo.grupo, 'Adultos mayores (60+)');
    assert.equal(segundo.tasa_inasistencia_pct, 0);
    assert.equal(r.brecha_inasistencia_pp, 33.3);

    const reservas = Object.fromEntries(r.por_tipo_reserva.map(g => [g.grupo, g.total]));
    assert.deepEqual(reservas, { 'Reservada para sí mismo': 2, 'Reservada para un familiar/dependiente': 2 });
    assert.deepEqual(r.por_especialidad.map(g => [g.grupo, g.total]), [['A', 3], ['B', 1]]);
    assert.deepEqual(r.por_genero.map(g => g.grupo).sort(), ['F', 'M']);
});
