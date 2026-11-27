/// <reference types="node" />
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    estaDisponibleEnFecha,
    debeMostrarseParaReservar,
    restarDias,
    DIAS_ANTICIPACION_HABILITACION,
} from './disponibilidad';

const HOY = '2026-11-20';

test('restarDias: resta días cruzando meses y años', () => {
    assert.equal(restarDias('2026-03-01', 1), '2026-02-28');
    assert.equal(restarDias('2026-01-03', 5), '2025-12-29');
});

test('sin fechas programadas: depende solo del estado activo', () => {
    assert.equal(estaDisponibleEnFecha({ activo: true, fecha_inhabilitacion: null, fecha_habilitacion: null }, '2026-11-25', HOY), true);
    assert.equal(estaDisponibleEnFecha({ activo: false, fecha_inhabilitacion: null, fecha_habilitacion: null }, '2026-11-25', HOY), false);
});

test('cierre sin reapertura: disponible antes del cierre, no disponible desde el cierre', () => {
    const datos = { activo: true, fecha_inhabilitacion: '2026-12-01', fecha_habilitacion: null };
    assert.equal(estaDisponibleEnFecha(datos, '2026-11-30', HOY), true);
    assert.equal(estaDisponibleEnFecha(datos, '2026-12-01', HOY), false);  // valor límite
    assert.equal(estaDisponibleEnFecha(datos, '2027-01-15', HOY), false);
});

test('cierre con reapertura: cerrado en [inhabilitación, habilitación) y abierto desde la reapertura', () => {
    const datos = { activo: false, fecha_inhabilitacion: '2026-12-01', fecha_habilitacion: '2026-12-10' };
    assert.equal(estaDisponibleEnFecha(datos, '2026-12-09', HOY), false);
    assert.equal(estaDisponibleEnFecha(datos, '2026-12-10', HOY), true);   // valor límite
    assert.equal(estaDisponibleEnFecha(datos, '2026-11-30', HOY), false);  // antes del cierre: estado base (inactivo)
});

test('solo reapertura (cierre manual): disponible desde la fecha de habilitación', () => {
    const datos = { activo: false, fecha_inhabilitacion: null, fecha_habilitacion: '2026-12-05' };
    assert.equal(estaDisponibleEnFecha(datos, '2026-12-04', HOY), false);
    assert.equal(estaDisponibleEnFecha(datos, '2026-12-05', HOY), true);
});

test('lista: se muestra según estado si el cierre aún no empieza', () => {
    assert.equal(debeMostrarseParaReservar({ activo: true, fecha_inhabilitacion: '2026-12-01', fecha_habilitacion: null }, HOY), true);
    assert.equal(debeMostrarseParaReservar({ activo: false, fecha_inhabilitacion: null, fecha_habilitacion: null }, HOY), false);
});

test('lista: cierre vigente sin reapertura queda oculto', () => {
    assert.equal(debeMostrarseParaReservar({ activo: false, fecha_inhabilitacion: '2026-11-01', fecha_habilitacion: null }, HOY), false);
});

test(`lista: con reapertura reaparece ${DIAS_ANTICIPACION_HABILITACION} días antes`, () => {
    const datos = { activo: false, fecha_inhabilitacion: '2026-11-01', fecha_habilitacion: '2026-11-25' };
    assert.equal(debeMostrarseParaReservar(datos, '2026-11-19'), false);
    assert.equal(debeMostrarseParaReservar(datos, '2026-11-20'), true);    // 25 - 5 = 20 (valor límite)
});
