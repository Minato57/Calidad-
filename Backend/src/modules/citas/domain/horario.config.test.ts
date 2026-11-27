/// <reference types="node" />
import test from 'node:test';
import assert from 'node:assert/strict';

import { HORARIO_CONFIG, fechaEsReservable, generarSlotsDelDia, esHoraPasada } from './horario.config';

function fechaStr(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function diasDesdeHoy(n: number): Date {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + n);
    return d;
}

/** Primer día laborable (lunes a sábado) a partir de n días desde hoy. */
function laborableDesde(n: number): Date {
    const d = diasDesdeHoy(n);
    while (!HORARIO_CONFIG.diasLaborables.includes(d.getDay())) d.setDate(d.getDate() + 1);
    return d;
}

test('slots del día: de 08:00 a 17:30 cada 30 min, sin el refrigerio de 12:00 a 13:00', () => {
    const slots = generarSlotsDelDia();
    assert.equal(slots[0], '08:00:00');
    assert.equal(slots[slots.length - 1], '17:30:00');
    assert.equal(slots.includes('12:00:00'), false);
    assert.equal(slots.includes('12:30:00'), false);
    assert.equal(slots.includes('13:00:00'), true);
    assert.equal(slots.length, 18); // 20 slots de 30 min en 10 h, menos 2 del refrigerio
});

test('fecha inválida o pasada no es reservable', () => {
    assert.deepEqual(fechaEsReservable('no-es-fecha'), { ok: false, motivo: 'Fecha inválida' });
    assert.equal(fechaEsReservable(fechaStr(diasDesdeHoy(-1))).ok, false);
});

test('fecha fuera de la ventana de reserva no es reservable', () => {
    const r = fechaEsReservable(fechaStr(diasDesdeHoy(HORARIO_CONFIG.ventanaDias + 7)));
    assert.equal(r.ok, false);
});

test('domingo no es laborable; un día laborable dentro de la ventana sí es reservable', () => {
    const domingo = diasDesdeHoy(1);
    while (domingo.getDay() !== 0) domingo.setDate(domingo.getDate() + 1);
    assert.equal(fechaEsReservable(fechaStr(domingo)).ok, false);
    assert.equal(fechaEsReservable(fechaStr(laborableDesde(1))).ok, true);
});

test('esHoraPasada: fechas futuras nunca están bloqueadas', () => {
    assert.equal(esHoraPasada(fechaStr(diasDesdeHoy(3)), '08:00'), false);
});

test('esHoraPasada: hoy bloquea las horas dentro de las próximas 2 h', () => {
    const hoy = fechaStr(new Date());
    assert.equal(esHoraPasada(hoy, '00:00'), true);
    // Hora que está claramente fuera de la ventana de 2 h solo existe si aún no son las 21:59
    if (new Date().getHours() < 21) {
        assert.equal(esHoraPasada(hoy, '23:59'), false);
    }
});
