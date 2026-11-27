/// <reference types="node" />
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { AppDataSource } from '../../../../config/datasource';
import { AsistenciaService } from './asistencia.service';

const ds = AppDataSource as any;
const originales = { getRepository: ds.getRepository, transaction: ds.transaction };
const TX = { esTx: true };
before(() => {
    ds.getRepository = () => ({});
    ds.transaction = async (cb: any) => cb(TX);
});
after(() => {
    ds.getRepository = originales.getRepository;
    ds.transaction = originales.transaction;
});

const pad = (n: number) => String(n).padStart(2, '0');
const fechaStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const diaRelativo = (dias: number) => { const d = new Date(); d.setDate(d.getDate() + dias); return fechaStr(d); };
const HOY = diaRelativo(0);

function crearServicio(over: Record<string, any> = {}) {
    const llamadas: Record<string, any[]> = {};
    const reg = (n: string, ...a: any[]) => { (llamadas[n] ??= []).push(a); };
    const repo = {
        obtenerConfiguracion: async (_k: string) => null as any,
        listarCitasDelDia: async (f: string) => { reg('listar', f); return [{ id_cita: 1 }]; },
        obtenerCitaParaMarcar: async (_id: number) => null as any,
        cambiarEstadoCita: async (...a: any[]) => { reg('cambiarEstado', ...a); return true; },
        reiniciarInasistencias: async (...a: any[]) => reg('reiniciar', ...a),
        registrarHistorial: async (...a: any[]) => reg('historial', ...a),
        desbloquearSiSoloPorInasistencias: async () => false,
        crearNotificacion: async (...a: any[]) => reg('notificacion', ...a),
        incrementarInasistencias: async () => 1,
        bloquearCuenta: async (...a: any[]) => reg('bloquear', ...a),
        citasVencidasSinMarcar: async () => [] as number[],
        ...over,
    };
    const svc = new AsistenciaService();
    (svc as any).repo = repo;
    return { svc, llamadas };
}

const datosCita = (estado: string, fecha: string, hora = '08:00:00') => ({ cita: { id_cita: 7, id_usuario: 3, estado }, fecha, hora });

// ================= listarCitasDelDia =================
test('listarCitasDelDia usa la fecha válida recibida', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.listarCitasDelDia('2026-12-01'), { ok: true, fecha: '2026-12-01', total: 1, citas: [{ id_cita: 1 }] });
});

test('listarCitasDelDia usa HOY si no hay fecha o el formato es inválido', async () => {
    const { svc } = crearServicio();
    assert.equal((await svc.listarCitasDelDia()).fecha, HOY);
    assert.equal((await svc.listarCitasDelDia('01/12/2026')).fecha, HOY);
});

// ================= marcarAsistencia =================
test('marcarAsistencia: cita inexistente', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.marcarAsistencia(7), { ok: false, mensaje: 'La cita no existe' });
});

test('marcarAsistencia: no se permite en un día futuro ni sobre una cita completada', async () => {
    const { svc } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('RESERVADA', diaRelativo(1)) });
    assert.match((await svc.marcarAsistencia(7)).mensaje!, /día futuro/);
    const { svc: s2 } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('COMPLETADA', HOY) });
    assert.match((await s2.marcarAsistencia(7)).mensaje!, /ya fue marcada como completada/);
});

test('marcarAsistencia de una cita RESERVADA de hoy: completa y reinicia inasistencias', async () => {
    const { svc, llamadas } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('RESERVADA', HOY) });
    const r = await svc.marcarAsistencia(7);
    assert.deepEqual(r, { ok: true, mensaje: 'Asistencia registrada correctamente', id_cita: 7, nuevo_estado: 'COMPLETADA', correccion: false, cuenta_reactivada: false });
    assert.deepEqual(llamadas.cambiarEstado[0], [TX, 7, 'COMPLETADA', 'RESERVADA']);
    assert.deepEqual(llamadas.reiniciar[0], [TX, 3]);
    assert.equal(llamadas.notificacion, undefined);
});

test('marcarAsistencia corrige una FALTA de ayer y reactiva la cuenta', async () => {
    let limiteRecibido = 0;
    const { svc, llamadas } = crearServicio({
        obtenerCitaParaMarcar: async () => datosCita('FALTA', diaRelativo(-1)),
        obtenerConfiguracion: async () => ({ valor: '5' }),
        desbloquearSiSoloPorInasistencias: async (_tx: any, _id: number, lim: number) => { limiteRecibido = lim; return true; },
    });
    const r = await svc.marcarAsistencia(7);
    assert.equal(r.ok, true);
    assert.equal((r as any).correccion, true);
    assert.equal((r as any).cuenta_reactivada, true);
    assert.match(r.mensaje!, /cuenta del paciente fue reactivada/);
    assert.equal(limiteRecibido, 5);
    assert.match(llamadas.notificacion[0][3], /tu cuenta fue reactivada\./);
});

test('marcarAsistencia corrige una FALTA de hoy sin reactivar la cuenta (config no numérica → 3)', async () => {
    let limiteRecibido = 0;
    const { svc, llamadas } = crearServicio({
        obtenerCitaParaMarcar: async () => datosCita('FALTA', HOY),
        obtenerConfiguracion: async () => ({ valor: 'abc' }),
        desbloquearSiSoloPorInasistencias: async (_tx: any, _id: number, lim: number) => { limiteRecibido = lim; return false; },
    });
    const r = await svc.marcarAsistencia(7);
    assert.equal(r.mensaje, 'Falta corregida: la cita quedó como completada');
    assert.equal(limiteRecibido, 3);
    assert.match(llamadas.notificacion[0][3], /Se retiró la inasistencia\.$/);
});

test('marcarAsistencia: una FALTA de hace 2 días ya no se puede corregir (valor límite)', async () => {
    const { svc } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('FALTA', diaRelativo(-2)) });
    assert.match((await svc.marcarAsistencia(7)).mensaje!, /Solo se puede corregir una falta/);
});

test('marcarAsistencia: si la cita cambió de estado concurrentemente devuelve error; otros errores se relanzan', async () => {
    const { svc } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('RESERVADA', HOY), cambiarEstadoCita: async () => false });
    assert.deepEqual(await svc.marcarAsistencia(7), { ok: false, mensaje: 'La cita cambió de estado; actualiza la lista' });
    const { svc: s2 } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('RESERVADA', HOY), reiniciarInasistencias: async () => { throw new Error('BD'); } });
    await assert.rejects(s2.marcarAsistencia(7), /BD/);
});

// ================= marcarInasistencia =================
test('marcarInasistencia: inexistente, ya en FALTA, cancelada o aún no empieza', async () => {
    const { svc } = crearServicio();
    assert.equal((await svc.marcarInasistencia(7)).mensaje, 'La cita no existe');
    const { svc: s2 } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('FALTA', HOY) });
    assert.match((await s2.marcarInasistencia(7)).mensaje!, /ya fue marcada como inasistencia/);
    const { svc: s3 } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('CANCELADA', HOY) });
    assert.match((await s3.marcarInasistencia(7)).mensaje!, /estado CANCELADA/);
    const { svc: s4 } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('RESERVADA', diaRelativo(1)) });
    assert.match((await s4.marcarInasistencia(7)).mensaje!, /aún no empieza/);
});

test('marcarInasistencia manual por debajo del límite: sanción con faltas restantes', async () => {
    const { svc, llamadas } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('RESERVADA', diaRelativo(-1)) });
    const r = await svc.marcarInasistencia(7);
    assert.deepEqual(r, { ok: true, mensaje: 'Inasistencia registrada correctamente', id_cita: 7, nuevo_estado: 'FALTA', inasistencias_totales: 1, limite_configurado: 3, cuenta_bloqueada: false });
    const [, , tipo, msg] = llamadas.notificacion[0];
    assert.equal(tipo, 'SANCION');
    assert.match(msg, /^Registramos una inasistencia/);
    assert.match(msg, /quedan 2 faltas/);
});

test('marcarInasistencia automática con 1 falta restante', async () => {
    const { svc, llamadas } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('RESERVADA', diaRelativo(-1)), incrementarInasistencias: async () => 2 });
    await svc.marcarInasistencia(7, true);
    assert.match(llamadas.notificacion[0][3], /no se marcó tu asistencia.*queda 1 falta/);
});

test('marcarInasistencia que alcanza el límite bloquea la cuenta', async () => {
    const { svc, llamadas } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('RESERVADA', diaRelativo(-1)), incrementarInasistencias: async () => 3 });
    const r = await svc.marcarInasistencia(7);
    assert.equal((r as any).cuenta_bloqueada, true);
    assert.deepEqual(llamadas.bloquear[0], [TX, 3]);
    assert.equal(llamadas.notificacion[0][2], 'BLOQUEO_CUENTA');
});

test('marcarInasistencia: conflicto concurrente devuelve error; error técnico se relanza', async () => {
    const { svc } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('RESERVADA', diaRelativo(-1)), cambiarEstadoCita: async () => false });
    assert.deepEqual(await svc.marcarInasistencia(7), { ok: false, mensaje: 'La cita cambió de estado; actualiza la lista' });
    const { svc: s2 } = crearServicio({ obtenerCitaParaMarcar: async () => datosCita('RESERVADA', diaRelativo(-1)), incrementarInasistencias: async () => { throw new Error('BD'); } });
    await assert.rejects(s2.marcarInasistencia(7), /BD/);
});

// ================= cerrarCitasVencidas =================
test('cerrarCitasVencidas sin citas pendientes', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.cerrarCitasVencidas(), { revisadas: 0, marcadas: 0 });
});

test('cerrarCitasVencidas cuenta solo las marcadas y tolera errores individuales', async () => {
    const errorOriginal = console.error;
    console.error = () => {};
    try {
        const { svc } = crearServicio({
            citasVencidasSinMarcar: async () => [1, 2, 3],
            obtenerCitaParaMarcar: async (id: number) => {
                if (id === 2) return null;                       // no ok
                if (id === 3) throw new Error('fallo');          // error capturado
                return datosCita('RESERVADA', diaRelativo(-1));  // ok
            },
        });
        assert.deepEqual(await svc.cerrarCitasVencidas(), { revisadas: 3, marcadas: 1 });
    } finally {
        console.error = errorOriginal;
    }
});
