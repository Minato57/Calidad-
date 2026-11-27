/// <reference types="node" />
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { AppDataSource } from '../../../../config/datasource';
import { NotificacionService } from './notificacion.service';

const ds = AppDataSource as any;
const originalGetRepository = ds.getRepository;
before(() => { ds.getRepository = () => ({}); });
after(() => { ds.getRepository = originalGetRepository; });

function crearServicio(over: Record<string, any> = {}) {
    const creados: any[] = [];
    const repo = {
        listarPorUsuario: async () => [{ id_notificacion: 1 }, { id_notificacion: 2 }],
        contarNoLeidas: async () => 1,
        marcarLeida: async () => true,
        obtenerCitasParaRecordatorio: async () => [] as any[],
        yaExisteRecordatorio: async () => false,
        crearRecordatorio: async (...a: any[]) => { creados.push(a); },
        ...over,
    };
    const svc = new NotificacionService();
    (svc as any).repo = repo;
    return { svc, creados };
}

test('obtenerBuzon devuelve total, no leídas y la lista', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.obtenerBuzon(5), { ok: true, total: 2, no_leidas: 1, notificaciones: [{ id_notificacion: 1 }, { id_notificacion: 2 }] });
});

test('obtenerBuzon vacío', async () => {
    const { svc } = crearServicio({ listarPorUsuario: async () => [], contarNoLeidas: async () => 0 });
    assert.deepEqual(await svc.obtenerBuzon(5), { ok: true, total: 0, no_leidas: 0, notificaciones: [] });
});

test('marcarLeida exitosa devuelve el id', async () => {
    const { svc } = crearServicio();
    assert.deepEqual(await svc.marcarLeida(9, 5), { ok: true, mensaje: 'Notificación marcada como leída', id_notificacion: 9 });
});

test('marcarLeida de una notificación ajena o inexistente falla', async () => {
    const { svc } = crearServicio({ marcarLeida: async () => false });
    assert.deepEqual(await svc.marcarLeida(9, 5), { ok: false, mensaje: 'No se encontró la notificación o no te pertenece' });
});

test('generarRecordatorios24h sin citas no crea nada', async () => {
    const { svc, creados } = crearServicio();
    assert.deepEqual(await svc.generarRecordatorios24h(), { citas_encontradas: 0, recordatorios_creados: 0 });
    assert.equal(creados.length, 0);
});

test('generarRecordatorios24h crea mensajes con formato y omite duplicados', async () => {
    const { svc, creados } = crearServicio({
        obtenerCitasParaRecordatorio: async () => [
            { id_cita: 1, id_usuario: 10, nombres: 'Ana', fecha: '2026-12-01T12:00:00', hora: '09:30:00', especialidad: 'Pediatría' },
            { id_cita: 2, id_usuario: 11, nombres: 'Luis', fecha: '2026-12-01T12:00:00', hora: '10:00:00', especialidad: 'Medicina' },
        ],
        yaExisteRecordatorio: async (id: number) => id === 2,
    });
    assert.deepEqual(await svc.generarRecordatorios24h(), { citas_encontradas: 2, recordatorios_creados: 1 });
    assert.equal(creados.length, 1);
    const [idCita, idUsuario, mensaje] = creados[0];
    assert.equal(idCita, 1);
    assert.equal(idUsuario, 10);
    assert.match(mensaje, /^¡Ana, tienes una cita programada para el .*2026 a las 09:30 en la especialidad de Pediatría!$/);
});
